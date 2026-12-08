/**
 * The governed read-only SQL tool. Guard: a single SELECT/WITH statement,
 * prepared under an SQLite authorizer that only allows reads of visible
 * governed views (raw tables are reachable only through views), plus SELECT,
 * FUNCTION and RECURSIVE. Every query runs twice: resolved globally (as_of
 * only) and authorized (as_of + role); the difference is reported as a
 * withheld count, never as content.
 */
import { constants } from "node:sqlite";
import type { EvidenceRef } from "@vera/investigation";
import type { Access, Store } from "./index.js";

export class SqlGuardError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SqlGuardError";
  }
}

export interface SqlResult {
  columns: string[];
  rows: Record<string, unknown>[];
  rowCount: number;
  truncated: boolean;
  /** Rows the role may not see (resolved globally, then withheld). Content never returned. */
  withheldCount: number;
  asOf: string;
  role: string;
  /** Evidence id per returned row (from its lineage columns: _lid or *_lid). */
  rowEvidence: string[][];
  evidence: EvidenceRef[];
  elapsedMs: number;
  note?: string;
}

const MAX_ROWS = 2000;
const DEFAULT_ROWS = 200;
const TIME_LIMIT_MS = 5000;
/** Per-row function calls (vera_ok row checks) one query may make: ~20M is several seconds of work. */
const MAX_UDF_CALLS = 20_000_000;
const DENY_WORDS = /\b(pragma|attach|detach|insert|update|delete|replace|create|drop|alter|vacuum|reindex|analyze|begin|commit|rollback|savepoint|release|load_extension|readfile|writefile)\b/i;

function stripLiteralsAndComments(sql: string): string {
  return sql
    .replace(/--[^\n]*/g, " ")
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/'(?:[^']|'')*'/g, "''")
    .replace(/"(?:[^"]|"")*"/g, '""');
}

/** Static guard (the authorizer is the real enforcement). */
export function guardSql(sql: string): string {
  const s = sql.trim().replace(/;\s*$/, "");
  const bare = stripLiteralsAndComments(s);
  if (!/^\s*(select|with)\b/i.test(bare)) throw new SqlGuardError("Only a single SELECT or WITH query is allowed.");
  if (bare.includes(";")) throw new SqlGuardError("Only one statement is allowed.");
  const w = DENY_WORDS.exec(bare);
  if (w) throw new SqlGuardError(`'${w[1]!.toUpperCase()}' is not allowed (read-only).`);
  return s;
}

const C = constants;
const ALLOWED_FUNCTIONS_DENY = new Set(["load_extension", "readfile", "writefile", "edit", "fts3_tokenizer"]);

function prepareGuarded(store: Store, sql: string, access: Access) {
  const visible = new Set(store.visibleViews(access).filter((v) => !v.source.startsWith("NOT")).map((v) => v.name));
  const hidden = new Set([...store.views.values()].filter((v) => !visible.has(v.name)).map((v) => v.name));
  let denied: string | null = null;
  store.db.setAuthorizer((action, a1, a2, _db, inner) => {
    switch (action) {
      case C.SQLITE_SELECT:
      case C.SQLITE_RECURSIVE:
        return C.SQLITE_OK;
      case C.SQLITE_FUNCTION:
        if (a2 && ALLOWED_FUNCTIONS_DENY.has(a2.toLowerCase())) {
          denied = `function ${a2}`;
          return C.SQLITE_DENY;
        }
        return C.SQLITE_OK;
      case C.SQLITE_READ:
        if ((a1 && hidden.has(a1)) || (inner && hidden.has(inner))) {
          denied = `view ${inner ?? a1} (not available to this role)`;
          return C.SQLITE_DENY;
        }
        if (inner) return C.SQLITE_OK; // read inside a governed view
        if (a1 && visible.has(a1)) return C.SQLITE_OK;
        denied = `table ${a1}`;
        return C.SQLITE_DENY;
      default:
        denied = `operation ${action}`;
        return C.SQLITE_DENY;
    }
  });
  try {
    return store.db.prepare(sql);
  } catch (e) {
    if (denied) throw new SqlGuardError(`Not allowed: ${denied}. Query governed views only (see catalog).`);
    throw new SqlGuardError(`SQL error: ${(e as Error).message}`);
  } finally {
    store.db.setAuthorizer(null);
  }
}

function collect(stmt: ReturnType<Store["db"]["prepare"]>, limit: number, deadline: number, limitMs: number): { rows: Record<string, unknown>[]; more: boolean } {
  const rows: Record<string, unknown>[] = [];
  let more = false;
  for (const r of stmt.iterate()) {
    if (rows.length >= limit) {
      more = true;
      break;
    }
    rows.push({ ...(r as Record<string, unknown>) });
    if (performance.now() > deadline) throw new SqlGuardError(`Query exceeded the ${limitMs} ms time limit.`);
  }
  return { rows, more };
}

/** Runs collect with the store's per-row guard set (vera_ok throws SqlGuardError past the deadline or the row-check budget). */
function guarded(store: Store, ctx: ReturnType<Store["authCtx"]>, stmt: ReturnType<Store["db"]["prepare"]>, limit: number, deadline: number, limitMs: number, maxCalls: number) {
  return store.withCtx({ ...ctx, guard: { deadline, limitMs, maxCalls } }, () => collect(stmt, limit, deadline, limitMs));
}

const lineageCols = (cols: string[]) => cols.filter((c) => c === "_lid" || c.endsWith("_lid"));

export function runSql(
  store: Store,
  args: {
    sql: string;
    as_of?: string | undefined;
    role?: string | undefined;
    person?: string | undefined;
    limit?: number | undefined;
    evidence?: boolean | undefined;
    /** Tests only: a tighter time limit / row-check budget than the defaults. */
    timeLimitMs?: number | undefined;
    maxRowChecks?: number | undefined;
  },
): SqlResult {
  const started = performance.now();
  const sql = guardSql(args.sql);
  const access = store.access({ asOf: args.as_of, role: args.role, person: args.person });
  const limit = Math.max(1, Math.min(MAX_ROWS, Math.floor(args.limit ?? DEFAULT_ROWS)));
  const stmt = prepareGuarded(store, sql, access);
  const limitMs = args.timeLimitMs ?? TIME_LIMIT_MS;
  const maxCalls = args.maxRowChecks ?? MAX_UDF_CALLS;
  const deadline = started + limitMs;
  const columns = stmt.columns().map((c) => c.name);
  const lcols = lineageCols(columns);
  const auth = guarded(store, store.authCtx(access), stmt, limit, deadline, limitMs, maxCalls);
  let withheld = 0;
  if (access.properties || !access.executive) {
    // resolve globally, then authorize: count what the role may not see
    const full = guarded(store, store.resolveCtx(access), stmt, MAX_ROWS * 50, performance.now() + limitMs, limitMs, maxCalls);
    if (lcols.length) {
      const seen = new Set(auth.rows.map((r) => lcols.map((c) => r[c]).join("|")));
      const authAll = auth.more ? null : seen;
      withheld = authAll ? full.rows.filter((r) => !authAll.has(lcols.map((c) => r[c]).join("|"))).length : Math.max(0, full.rows.length - auth.rows.length);
    } else {
      // no lineage (e.g. aggregates): result rows that differ once the role is applied
      const bag = new Map<string, number>();
      for (const r of auth.rows) bag.set(JSON.stringify(r), (bag.get(JSON.stringify(r)) ?? 0) + 1);
      for (const r of full.rows) {
        const k = JSON.stringify(r);
        const n = bag.get(k) ?? 0;
        if (n > 0) bag.set(k, n - 1);
        else withheld++;
      }
    }
  }
  const rowEvidence: string[][] = [];
  const evidence = new Map<string, EvidenceRef>();
  const wantEv = args.evidence !== false;
  for (const r of auth.rows) {
    const ids: string[] = [];
    for (const c of lcols) {
      const v = r[c];
      if (typeof v !== "number" && typeof v !== "bigint") continue;
      const ev = wantEv ? store.evidence(Number(v)) : null;
      if (ev) {
        ids.push(ev.id);
        evidence.set(ev.id, ev);
      }
    }
    rowEvidence.push(ids);
  }
  return {
    columns,
    rows: auth.rows,
    rowCount: auth.rows.length,
    truncated: auth.more,
    withheldCount: withheld,
    asOf: access.asOf,
    role: access.role + (access.person ? `:${access.person}` : ""),
    rowEvidence,
    evidence: [...evidence.values()],
    elapsedMs: Math.round(performance.now() - started),
    ...(lcols.length ? {} : { note: "No lineage column selected: include _lid (or <alias>_lid) to cite rows." }),
  };
}
