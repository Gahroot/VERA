/**
 * The synthetic enterprise, loaded from its raw source files into memory.
 * Nothing here interprets the business: it parses each source faithfully and
 * keeps the exact location of every record so any figure can cite it.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { dataRoot, explicitDataRoot, isV2Root, REPO_ROOT, setDataRoot, V1_ROOT, V2_ROOT, v2Variants } from "../data-root.js";
import { type CsvRow, csvObjects } from "./csv.js";
import { splitFrontMatter } from "./frontmatter.js";

export interface Table {
  name: string;
  /** Relative to the raw root, e.g. "accounting/rent_roll_2026-11.csv". */
  file: string;
  recordType: string;
  header: string[];
  rows: CsvRow[];
}

export interface BoardItem {
  id: string;
  name: string;
  group: string;
  updatedAt: string;
  /** Column title -> displayed text. */
  values: Record<string, string>;
  /** Column id -> displayed text. */
  byId: Record<string, string>;
}

export interface Board {
  name: string;
  file: string;
  boardId: string;
  title: string;
  updatedAt: string;
  exportedAt: string;
  items: BoardItem[];
}

export interface DocSection {
  /** "§2.5" */
  ref: string;
  text: string;
  /** 1-based line in the file. */
  line: number;
}

export interface Doc {
  id: string;
  file: string;
  title: string;
  docType: string;
  executed: boolean;
  signedDate: string | null;
  modified: string;
  parties: string[];
  related: string[];
  sharepointPath: string;
  body: string;
  sections: DocSection[];
}

export interface Dataset {
  variant: string;
  root: string;
  asOf: string;
  company: string;
  tables: Map<string, Table>;
  boards: Map<string, Board>;
  documents: Doc[];
  loadedAt: string;
  loadMs: number;
}

export { REPO_ROOT };

/** "base" is the shared data root (data-root.ts); other variants are v1 evidence sets. An explicit root wins. */
export function rawRootFor(variant: string): string {
  const v2 = v2Variants().find((v) => v.id === variant);
  if (v2) return v2.root;
  const explicit = explicitDataRoot();
  if (explicit) return explicit;
  return variant === "base" ? dataRoot() : join(REPO_ROOT, "data/synthetic/variants", variant, "raw");
}

function walk(dir: string): string[] {
  let out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out = out.concat(walk(p));
    else out.push(p);
  }
  return out.sort();
}

function recordTypeOf(name: string): string {
  return name.replace(/_\d{4}-\d{2}(-\d{2})?$/, "");
}

function loadDoc(root: string, path: string): Doc {
  const text = readFileSync(path, "utf8");
  const { meta, body, bodyStartLine } = splitFrontMatter(text);
  const sections: DocSection[] = [];
  body.split(/\r?\n/).forEach((line, i) => {
    const m = /^\s*(?:\*\*)?(§\s?\d+(?:\.\d+)*)(?:\*\*)?\.?\s+(.*)$/.exec(line);
    if (m) sections.push({ ref: m[1]!.replace(/\s/g, ""), text: m[2]!.trim(), line: bodyStartLine + i });
  });
  const list = (v: unknown) => (Array.isArray(v) ? v.map(String) : []);
  return {
    id: String(meta.id ?? relative(root, path)),
    file: relative(root, path),
    title: String(meta.title ?? ""),
    docType: String(meta.doc_type ?? "document"),
    executed: meta.executed === true,
    signedDate: meta.signed_date ? String(meta.signed_date) : null,
    modified: String(meta.modified ?? ""),
    parties: list(meta.parties),
    related: list(meta.related),
    sharepointPath: String(meta.sharepoint_path ?? ""),
    body,
    sections,
  };
}

function loadBoard(root: string, path: string, name: string): Board {
  const raw = JSON.parse(readFileSync(path, "utf8")) as {
    board?: { id?: string | number; name?: string; updated_at?: string };
    exported_at?: string;
    columns?: { id: string; title: string }[];
    items?: { id: string | number; name: string; group?: string | { title?: string }; updated_at?: string; column_values?: { id: string; text?: string | null }[] }[];
  };
  const titles = new Map((raw.columns ?? []).map((c) => [c.id, c.title]));
  return {
    name,
    file: relative(root, path),
    boardId: String(raw.board?.id ?? name),
    title: String(raw.board?.name ?? name),
    updatedAt: String(raw.board?.updated_at ?? raw.exported_at ?? ""),
    exportedAt: String(raw.exported_at ?? raw.board?.updated_at ?? ""),
    items: (raw.items ?? []).map((it) => {
      const values: Record<string, string> = {};
      const byId: Record<string, string> = {};
      for (const cv of it.column_values ?? []) {
        const text = cv.text ?? "";
        byId[cv.id] = text;
        values[titles.get(cv.id) ?? cv.id] = text;
      }
      return {
        id: String(it.id),
        name: it.name,
        group: typeof it.group === "string" ? it.group : String(it.group?.title ?? ""),
        updatedAt: String(it.updated_at ?? ""),
        values,
        byId,
      };
    }),
  };
}

export function loadDataset(variant = "base", root = rawRootFor(variant)): Dataset {
  const started = performance.now();
  const manifest = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8")) as { as_of?: string; company?: string };
  const tables = new Map<string, Table>();
  const boards = new Map<string, Board>();
  const documents: Doc[] = [];
  for (const path of walk(root)) {
    const rel = relative(root, path);
    if (rel.startsWith("accounting/") && rel.endsWith(".csv")) {
      const name = rel.slice("accounting/".length, -4);
      const { header, rows } = csvObjects(readFileSync(path, "utf8"));
      tables.set(name, { name, file: rel, recordType: recordTypeOf(name), header, rows });
    } else if (rel.startsWith("tracker/") && rel.endsWith(".json")) {
      const name = rel.slice("tracker/".length, -5);
      boards.set(name, loadBoard(root, path, name));
    } else if (rel.startsWith("documents/") && rel.endsWith(".md") && !rel.endsWith("INDEX.md")) {
      documents.push(loadDoc(root, path));
    }
  }
  return {
    variant,
    root,
    asOf: manifest.as_of ?? "2026-11-30",
    company: manifest.company ?? "Synthetic company",
    tables,
    boards,
    documents,
    loadedAt: new Date().toISOString(),
    loadMs: Math.round(performance.now() - started),
  };
}

/** Rows of a table, or [] when the export doesn't exist (callers report that as missing coverage). */
export function rowsOf(ds: Dataset, table: string): CsvRow[] {
  return ds.tables.get(table)?.rows ?? [];
}

/** Month-stamped tables of one kind, oldest first: "rent_roll" -> rent_roll_2025-11 ... */
export function periodTables(ds: Dataset, recordType: string): Table[] {
  return [...ds.tables.values()].filter((t) => t.recordType === recordType && t.name !== recordType).sort((a, b) => a.name.localeCompare(b.name));
}

let active: Dataset | null = null;

/** The id of the root the app starts on: "base", or "v2"/"v2:<name>" when the environment points at v2. */
function startVariant(): string {
  const env = process.env.VERA_DATA_VARIANT;
  if (env) return env;
  const root = dataRoot();
  return v2Variants().find((v) => v.root === root)?.id ?? "base";
}

/** A v2 set chosen at runtime whose files haven't been parsed yet (parsed on first activeDataset()). */
let pendingVariant: string | null = null;

export function activeDataset(): Dataset {
  if (!active) {
    active = loadDataset(pendingVariant ?? startVariant());
    pendingVariant = null;
  }
  // the data root moved underneath (another switch): follow it
  else if (active.root !== rawRootFor(active.variant) && active.variant === "base") active = loadDataset("base");
  return active;
}

/**
 * Switch the running app's evidence set. v1 ids ("base", "corvane-paid", ...) read data/synthetic;
 * "v2" and "v2:<name>" move the shared data root (data-root.ts) to the v2 enterprise, so the store,
 * the routes and the tools all read the same dataset.
 */
export function switchDataset(variant: string): Dataset {
  const v2 = v2Variants().find((v) => v.id === variant);
  const root = v2?.root ?? explicitDataRoot() ?? (variant === "base" ? V1_ROOT : rawRootFor(variant));
  const next = loadDataset(variant, root);
  setDataRoot(root);
  pendingVariant = null;
  active = next;
  return active;
}

/** What the operator controls show about an evidence set: read from its manifest only. */
export interface DatasetInfo {
  variant: string;
  asOf: string;
  company: string;
  loadMs: number;
}

const manifestCache = new Map<string, { asOf: string; company: string }>();
function manifestInfo(root: string): { asOf: string; company: string } {
  let m = manifestCache.get(root);
  if (!m) {
    const raw = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8")) as { as_of?: string; company?: string };
    m = { asOf: raw.as_of ?? "2026-11-30", company: raw.company ?? "Synthetic company" };
    manifestCache.set(root, m);
  }
  return m;
}

/**
 * Switch evidence sets without parsing every file when the target is v2 (its routes and tools read
 * the canonical store; the legacy engine copy loads lazily if anything still asks for it). v1 sets
 * load as before.
 */
export function selectDataset(variant: string): DatasetInfo {
  const v2 = v2Variants().find((v) => v.id === variant);
  if (!v2) {
    const ds = switchDataset(variant);
    return { variant: ds.variant, asOf: ds.asOf, company: ds.company, loadMs: ds.loadMs };
  }
  const started = performance.now();
  setDataRoot(v2.root);
  active = null;
  pendingVariant = variant;
  return { variant, ...manifestInfo(v2.root), loadMs: Math.round(performance.now() - started) };
}

/** The active set's variant, as-of and company, without loading it when it is v2. */
export function activeDatasetInfo(): DatasetInfo {
  if (active || !isV2Root(dataRoot())) {
    const ds = activeDataset();
    return { variant: ds.variant, asOf: ds.asOf, company: ds.company, loadMs: ds.loadMs };
  }
  const root = dataRoot();
  return { variant: pendingVariant ?? v2Variants().find((v) => v.root === root)?.id ?? "base", ...manifestInfo(root), loadMs: 0 };
}

/** Whether the active dataset is the v2 enterprise (store-backed routes and tools). */
export function onV2(): boolean {
  return isV2Root(dataRoot());
}
export { V2_ROOT };

/** Evidence sets on disk: "base" plus each data/synthetic/variants/<name>. */
export function availableVariants(): string[] {
  const dir = join(REPO_ROOT, "data/synthetic/variants");
  let names: string[] = [];
  try {
    names = readdirSync(dir).filter((n) => statSync(join(dir, n, "raw")).isDirectory());
  } catch {
    names = [];
  }
  return ["base", ...names.sort(), ...v2Variants().map((v) => v.id)];
}
