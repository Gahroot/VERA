/**
 * The `report` finalizer: the only way an investigation ends. The model submits its findings
 * with receipts; the server checks that every figure traces to a tool output from this run and
 * every finding cites receipts that exist, then turns the report into an InvestigationResult.
 */
import type {
  CalcTrace,
  Claim,
  ClaimKind,
  EvidenceRef,
  InvestigationReport,
  InvestigationResult,
  Issue,
  ReportFinding,
  ReportItemKind,
  SourceSystem,
  Visual,
} from "@vera/investigation";
import { type EntityIndex, findingEntities } from "./entities.js";
import type { RunLedger } from "./ledger.js";
import { mergeLimitations, serverLimitations } from "./limitations.js";
import { untracedWithHints } from "./numbers.js";

const UNITS = ["USD", "pct", "sf", "count", "days", "ratio", "date"] as const;
const KINDS: readonly ReportItemKind[] = ["fact", "computed", "estimate", "assumption", "recommendation", "legal-term"];
const VISUAL_TYPES = ["kpis", "bars", "trend", "waterfall", "network", "timeline", "compare", "table", "document", "diagram", "explainer", "share", "heatmap", "gauge", "scenario"];

const str = { type: "string" } as const;
const strList = { type: "array", items: str } as const;

/** JSON schema the model fills in (plain, non-strict: optional fields may be left out). */
export const REPORT_PARAMETERS: Record<string, unknown> = {
  type: "object",
  properties: {
    headline: { type: "string", description: "One line, the answer." },
    executiveSummary: { type: "string", description: "3-6 sentences for an executive: the answer, the biggest exposure, what to do." },
    spoken: { type: "string", description: "1-3 short sentences VERA will say aloud. Figures only from tool outputs." },
    findings: {
      type: "array",
      description: "The top findings (at most 5), ranked, most important first. Further exceptions go in alsoFound; controls checked and found fine go in cleared.",
      items: {
        type: "object",
        properties: {
          rank: { type: "integer" },
          title: str,
          text: str,
          kind: { type: "string", enum: KINDS },
          severity: { type: "string", enum: ["info", "watch", "material"] },
          values: {
            type: "array",
            items: {
              type: "object",
              properties: {
                label: str,
                figure: { type: "string", description: "Preferred: the figure id from a tool output (e.g. F12); the server fills the exact value and its evidence." },
                value: { type: "string", description: "Only when no figure id: copied exactly from a tool output." },
                unit: { type: "string", enum: UNITS },
              },
              required: ["label"],
            },
          },
          entities: {
            type: "array",
            description: "Optional: the server fills entities from the ids and names in the finding and its receipts. Add only one the text doesn't name.",
            items: { type: "object", properties: { id: str, label: str, kind: { type: "string", enum: ["property", "tenant", "lease", "loan", "entity", "person"] } }, required: ["id", "label"] },
          },
          evidence: { ...strList, description: "Receipt ids: evidence ids, claim/calc ids like t2:c1, or figure ids. Figures cited in the finding add their own receipts, so this may be empty when it cites figures." },
        },
        required: ["rank", "title", "text", "kind", "evidence"],
      },
    },
    methodology: { ...strList, description: "Optional: only definitions or judgement calls. The server already lists every read this run made." },
    coverage: {
      type: "object",
      properties: {
        asOf: str,
        period: str,
        state: { type: "string", enum: ["complete", "partial", "unavailable"] },
        note: { type: "string", description: "What was and wasn't covered (e.g. 12 of 14 properties)." },
        sources: { type: "array", items: { type: "string", enum: ["accounting", "tracker", "documents"] } },
      },
      required: ["asOf", "state", "note"],
    },
    confidence: {
      type: "object",
      properties: { level: { type: "string", enum: ["high", "medium", "low"] }, limitations: strList },
      required: ["level", "limitations"],
    },
    actions: {
      type: "array",
      description: "Required: at least one concrete action per material finding, prioritised.",
      items: { type: "object", properties: { priority: { type: "integer" }, text: str, owner: str, evidence: strList }, required: ["priority", "text"] },
    },
    openQuestions: strList,
    assumptions: { ...strList, description: "Every assumption a scenario or estimate rests on." },
    issues: {
      type: "array",
      description: "Conflicts (name the governing source), gaps, stale or missing data.",
      items: {
        type: "object",
        properties: {
          kind: { type: "string", enum: ["conflict", "risk", "anomaly", "stale", "missing", "partial", "ambiguous", "unverified"] },
          severity: { type: "string", enum: ["info", "watch", "material"] },
          text: str,
          evidence: strList,
        },
        required: ["kind", "severity", "text"],
      },
    },
    alsoFound: {
      type: "array",
      description: "Every other exception in scope beyond the top findings: one short line each, citing its figures by id, with receipts. Never drop an exception for lack of space.",
      items: {
        type: "object",
        properties: {
          title: { type: "string", description: "The item: property, tenant, loan or record id and what is wrong." },
          text: { type: "string", description: "One sentence with its figures as {F…} ids." },
          kind: { type: "string", enum: ["risk", "anomaly", "conflict", "stale", "missing"] },
          severity: { type: "string", enum: ["watch", "material"] },
          evidence: strList,
        },
        required: ["title", "text"],
      },
    },
    cleared: {
      type: "array",
      description: "Checked and cleared: items or controls you tested and found fine (e.g. a suspected duplicate that was reversed). Never put these in findings or alsoFound.",
      items: { type: "object", properties: { title: str, text: str, evidence: strList }, required: ["title", "text"] },
    },
    reuseVisuals: { ...strList, description: "Visual ids from tool outputs to show as they are (e.g. t1:r.v2). Preferred." },
    visuals: {
      type: "array",
      description: `Extra visuals you build from tool figures (types: ${VISUAL_TYPES.join(", ")}), same shape as the tool visuals. Every number must come from a tool output.`,
      items: { type: "object", properties: { type: { type: "string", enum: VISUAL_TYPES }, title: str }, required: ["type", "title"] },
    },
  },
  // headline, executiveSummary, spoken, findings, coverage and confidence are needed on the first
  // submission (readReport checks); a corrected submission sends only what it changes.
};

export interface RawReport {
  headline: string;
  executiveSummary: string;
  spoken: string;
  findings: RawFinding[];
  methodology: string[];
  coverage: { asOf: string; period: string; state: "complete" | "partial" | "unavailable"; note: string; sources: SourceSystem[] };
  confidence: { level: "high" | "medium" | "low"; limitations: string[] };
  actions: { priority: number; text: string; owner?: string; evidence: string[] }[];
  openQuestions: string[];
  assumptions: string[];
  issues: { kind: Issue["kind"]; severity: Issue["severity"]; text: string; evidence: string[] }[];
  /** Exceptions beyond the top findings (problems, with figures and receipts). */
  alsoFound: { title: string; text: string; kind: Issue["kind"]; severity: "watch" | "material"; evidence: string[] }[];
  /** Controls checked and found fine. */
  cleared: { title: string; text: string; evidence: string[] }[];
  reuseVisuals: string[];
  visuals: Record<string, unknown>[];
}

interface RawFinding {
  rank: number;
  title: string;
  text: string;
  kind: ReportItemKind;
  severity?: "info" | "watch" | "material";
  values: { label: string; value: string; unit?: Claim["unit"] }[];
  entities: { id: string; label: string; kind: string }[];
  evidence: string[];
}

const s = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : typeof v === "number" ? String(v) : fallback);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const strs = (v: unknown): string[] => list(v).map((x) => s(x)).filter(Boolean);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const oneOf = <T extends string>(v: unknown, options: readonly T[], fallback: T): T => (options.includes(v as T) ? (v as T) : fallback);

/** Lenient read of the model's arguments; shape errors are reported, not thrown. */
export function readReport(args: Record<string, unknown>): { report: RawReport; errors: string[] } {
  const errors: string[] = [];
  const need = (key: string) => {
    if (args[key] === undefined || args[key] === "") errors.push(`Missing "${key}".`);
  };
  // confidence defaults to medium with no limitations: not worth a rejected round-trip.
  for (const key of ["headline", "executiveSummary", "spoken", "findings", "coverage"]) need(key);
  const coverage = obj(args.coverage);
  const confidence = obj(args.confidence);
  const findings = list(args.findings).map((raw, index): RawFinding => {
    const f = obj(raw);
    return {
      rank: typeof f.rank === "number" ? f.rank : index + 1,
      title: s(f.title),
      text: s(f.text),
      kind: oneOf(f.kind, KINDS, "fact"),
      ...(f.severity ? { severity: oneOf(f.severity, ["info", "watch", "material"] as const, "watch") } : {}),
      values: list(f.values).map((v) => {
        const o = obj(v);
        const unit = UNITS.includes(o.unit as (typeof UNITS)[number]) ? (o.unit as Claim["unit"]) : undefined;
        return { label: s(o.label), value: s(o.value, s(o.figure)), ...(unit ? { unit } : {}) };
      }),
      entities: list(f.entities).map((e) => {
        const o = obj(e);
        return { id: s(o.id, s(o.label)), label: s(o.label, s(o.id)), kind: s(o.kind, "entity") };
      }),
      evidence: strs(f.evidence ?? f.evidenceIds),
    };
  });
  findings.sort((a, b) => a.rank - b.rank);
  findings.forEach((f, i) => (f.rank = i + 1));
  return {
    errors,
    report: {
      headline: s(args.headline),
      executiveSummary: s(args.executiveSummary),
      spoken: s(args.spoken),
      findings,
      methodology: strs(args.methodology),
      coverage: {
        asOf: s(coverage.asOf),
        period: s(coverage.period),
        state: oneOf(coverage.state, ["complete", "partial", "unavailable"] as const, "partial"),
        note: s(coverage.note),
        sources: strs(coverage.sources).filter((x): x is SourceSystem => x === "accounting" || x === "tracker" || x === "documents"),
      },
      confidence: { level: oneOf(confidence.level, ["high", "medium", "low"] as const, "medium"), limitations: strs(confidence.limitations) },
      actions: list(args.actions).map((a, i) => {
        const o = obj(a);
        return { priority: typeof o.priority === "number" ? o.priority : i + 1, text: s(o.text), ...(o.owner ? { owner: s(o.owner) } : {}), evidence: strs(o.evidence) };
      }),
      openQuestions: strs(args.openQuestions),
      assumptions: strs(args.assumptions),
      issues: list(args.issues).map((x) => {
        const o = obj(x);
        return {
          kind: oneOf(o.kind, ["conflict", "risk", "anomaly", "stale", "missing", "partial", "ambiguous", "unverified"] as const, "risk"),
          severity: oneOf(o.severity, ["info", "watch", "material"] as const, "watch"),
          text: s(o.text),
          evidence: strs(o.evidence),
        };
      }),
      alsoFound: list(args.alsoFound).map((x) => {
        const o = obj(x);
        return {
          title: s(o.title),
          text: s(o.text),
          kind: oneOf(o.kind, ["risk", "anomaly", "conflict", "stale", "missing"] as const, "anomaly"),
          severity: oneOf(o.severity, ["watch", "material"] as const, "watch"),
          evidence: strs(o.evidence ?? o.evidenceIds),
        };
      }).filter((x) => x.title || x.text),
      cleared: list(args.cleared).map((x) => {
        const o = obj(x);
        return { title: s(o.title), text: s(o.text), evidence: strs(o.evidence ?? o.evidenceIds) };
      }).filter((x) => x.title || x.text),
      reuseVisuals: strs(args.reuseVisuals),
      visuals: list(args.visuals).map(obj).filter((v) => VISUAL_TYPES.includes(s(v.type))),
    },
  };
}

/** Keys inside a visual whose values are ids, dates or code, not figures. */
const NON_FIGURE_KEYS = new Set(["id", "type", "claimId", "evidenceId", "evidenceIds", "from", "to", "focusNodeId", "key", "kind", "tone", "unit", "op", "scenarioTool", "period", "date", "columns"]);

function visualText(value: unknown, key = "", depth = 0): string {
  if (depth > 12 || NON_FIGURE_KEYS.has(key)) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  if (Array.isArray(value)) return value.map((v) => visualText(v, "", depth + 1)).join(" \n ");
  if (value && typeof value === "object") return Object.entries(value).map(([k, v]) => visualText(v, k, depth + 1)).join(" \n ");
  return "";
}

export interface Validation {
  ok: boolean;
  errors: string[];
  /** Per finding (by rank): what failed. */
  findingProblems: Map<number, string[]>;
  /** Untraced figures outside findings. */
  untraced: string[];
  /** Model visuals (by index) with untraced figures. */
  badVisuals: Set<number>;
  badReuse: string[];
}

/**
 * Text that stops mid-sentence: ends on a comma, a connecting word, or a bare whole number with no
 * closing punctuation ("…$89.77M paid. 61", "Separately, 50"). Such a field was cut off before
 * the model finished it and goes back for the complete text.
 */
export function looksCutOff(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  return /(?:^|\s)\d+$/.test(t) || /[,;:(\u2013\u2014-]$/.test(t) || /\b(?:and|or|of|the|a|an|to|with|across|by|for|in|on|at|from|than|while|but|which|that)$/i.test(t);
}

/** The server's check: traced figures, real receipts. */
export function validateReport(report: RawReport, ledger: RunLedger): Validation {
  const errors: string[] = [];
  const findingProblems = new Map<number, string[]>();
  const untraced: string[] = [];
  const badVisuals = new Set<number>();
  const badReuse: string[] = [];
  // A number traces to a tool output (exactly or rounded) or to a tool's own parameters (a
  // 61-day cutoff, a $50,000 threshold); anything else was invented.
  const check = (where: string, text: string, sink: string[]) => {
    for (const u of untracedWithHints(text, ledger.pool)) {
      if (untracedWithHints(u.raw, ledger.argsPool).length === 0) continue;
      const line = `${where}: "${u.raw}" doesn't appear in any tool output or tool parameter from this run; ${u.hint}.`;
      if (!sink.includes(line)) sink.push(line);
    }
  };

  if (report.findings.length === 0) errors.push("At least one finding is required.");
  for (const f of report.findings) {
    const problems: string[] = [];
    check(`finding ${f.rank} "${f.title.slice(0, 40)}"`, [f.title, f.text, ...f.values.map((v) => `${v.label} ${v.value}`)].join("\n"), problems);
    if (f.evidence.length === 0) problems.push(`finding ${f.rank}: cites no evidence; add receipt ids from tool outputs.`);
    if (looksCutOff(f.text)) problems.push(`finding ${f.rank}: the text stops mid-sentence ("…${f.text.trim().slice(-40)}"); send the complete text.`);
    for (const id of f.evidence) if (!ledger.resolve(id)) problems.push(`finding ${f.rank}: receipt "${id}" doesn't exist in this run's tool outputs.`);
    if (problems.length) findingProblems.set(f.rank, problems);
    errors.push(...problems);
  }
  const loose: string[] = [];
  check("headline", report.headline, loose);
  check("executiveSummary", report.executiveSummary, loose);
  check("spoken", report.spoken, loose);
  for (const [where, text] of [["executiveSummary", report.executiveSummary], ["spoken", report.spoken]] as const)
    if (looksCutOff(text)) loose.push(`${where}: the text stops mid-sentence ("…${text.trim().slice(-40)}"); send the complete text.`);
  const sentences = report.spoken.split(/(?<=[.!?])\s+(?=[A-Z])/).filter((x) => x.trim()).length;
  if (sentences > 3 || report.spoken.length > 420) loose.push(`spoken: keep it to 1-3 short sentences for voice (it has ${sentences}).`);
  // Methodology may restate the reads' own parameters (a 61-day bucket, a $50,000 threshold).
  report.methodology.forEach((m, i) => check(`methodology ${i + 1}`, m, loose));
  check("coverage", `${report.coverage.note}\n${report.coverage.period}`, loose);
  report.confidence.limitations.forEach((m, i) => check(`limitation ${i + 1}`, m, loose));
  report.actions.forEach((a) => check(`action ${a.priority}`, a.text, loose));
  report.openQuestions.forEach((q, i) => check(`open question ${i + 1}`, q, loose));
  report.assumptions.forEach((q, i) => check(`assumption ${i + 1}`, q, loose));
  report.issues.forEach((q, i) => check(`issue ${i + 1}`, q.text, loose));
  report.alsoFound.forEach((q, i) => {
    check(`alsoFound ${i + 1}`, `${q.title}\n${q.text}`, loose);
    if (looksCutOff(q.text)) loose.push(`alsoFound ${i + 1}: the text stops mid-sentence; send the complete text.`);
    for (const id of q.evidence) if (!ledger.resolve(id)) loose.push(`alsoFound ${i + 1}: receipt "${id}" doesn't exist in this run's tool outputs.`);
  });
  report.cleared.forEach((q, i) => check(`cleared ${i + 1}`, `${q.title}\n${q.text}`, loose));
  untraced.push(...loose);
  errors.push(...loose);
  report.visuals.forEach((v, i) => {
    const sink: string[] = [];
    check(`visual ${i + 1} "${s(v.title).slice(0, 40)}"`, visualText(v), sink);
    if (sink.length) badVisuals.add(i);
    errors.push(...sink);
  });
  for (const id of report.reuseVisuals) {
    if (!ledger.resolveVisual(id)) {
      badReuse.push(id);
      errors.push(`reuseVisuals: "${id}" isn't a visual id from this run's tool outputs.`);
    }
  }
  return { ok: errors.length === 0, errors, findingProblems, untraced, badVisuals, badReuse };
}

/**
 * Actions are never empty: when the model gave none, one per material finding (or the top
 * finding when none is material), pointing at the finding and its receipts.
 */
export function fallbackActions(findings: readonly ReportFinding[]): InvestigationReport["actions"] {
  const material = findings.filter((f) => f.severity === "material");
  const picked = material.length ? material : findings.filter((f) => f.severity !== "info").slice(0, 1);
  return picked.slice(0, 5).map((f, i) => ({
    priority: i + 1,
    text: `Review and resolve: ${f.title.replace(/[.\s]+$/, "")}. Confirm the figures against the cited records and assign an owner.`,
    evidenceIds: f.evidenceIds.slice(0, 6),
  }));
}

const CLAIM_KIND: Record<ReportItemKind, ClaimKind> = {
  fact: "fact",
  computed: "computed",
  estimate: "estimate",
  assumption: "assumption",
  recommendation: "recommendation",
  "legal-term": "interpretation",
};

const MAX_SOURCE_TABLES = 3;

/**
 * Table visuals of the tool calls the findings cite most (by claim, calc, figure or evidence id),
 * at most MAX_SOURCE_TABLES, skipping ones already shown.
 */
export function sourceTables(report: RawReport, ledger: RunLedger, shown: ReadonlySet<string>): string[] {
  const evidenceCall = new Map<string, string>();
  for (const e of ledger.entries) for (const ev of e.result?.evidence ?? []) if (!evidenceCall.has(ev.id)) evidenceCall.set(ev.id, e.callId);
  const score = new Map<string, number>();
  const bump = (callId: string | undefined, w: number) => {
    if (callId) score.set(callId, (score.get(callId) ?? 0) + w);
  };
  for (const f of report.findings) {
    const calls = new Set<string>();
    for (const id of f.evidence) {
      const r = ledger.resolve(id);
      if (r && r.kind !== "evidence") calls.add(r.callId);
      else calls.add(evidenceCall.get(id) ?? "");
    }
    // calc results point back at the calls their inputs came from
    for (const c of [...calls]) {
      const entry = ledger.entries.find((e) => e.callId === c);
      if (entry?.tool === "calc") for (const ev of entry.result?.evidence ?? []) calls.add(evidenceCall.get(ev.id) ?? "");
    }
    for (const c of calls) bump(c || undefined, 1);
  }
  const out: string[] = [];
  for (const [callId] of [...score.entries()].sort((a, b) => b[1] - a[1])) {
    const entry = ledger.entries.find((e) => e.callId === callId);
    const table = entry?.result?.visuals.find((v) => v.type === "table" && v.rows.length > 0);
    if (!table) continue;
    const id = `${callId}:${table.id}`;
    if (shown.has(id)) continue;
    out.push(id);
    if (out.length >= MAX_SOURCE_TABLES) break;
  }
  return out;
}

const evText = (e: EvidenceRef) => `${e.title}\n${e.locator}\n${e.excerpt}`;
const isDecimal = (v: string) => /^-?\d+(?:\.\d+)?$/.test(v);

/** Rewrites claimId fields of a reused tool visual to the run-wide (namespaced) ids. */
function namespaceVisual(visual: Visual, callId: string, newId: string): Visual {
  const walk = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(walk);
    if (value && typeof value === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value)) out[k] = k === "claimId" && typeof v === "string" ? `${callId}:${v}` : walk(v);
      return out;
    }
    return value;
  };
  return { ...(walk(visual) as Visual), id: newId };
}

/** Build the InvestigationResult the stage, the voice and the API return. */
export function toInvestigationResult(input: {
  investigationId: string;
  question: string;
  report: RawReport;
  validation: Validation;
  attempts: number;
  ledger: RunLedger;
  model: string;
  elapsedMs: number;
  /** Known properties, tenants, leases and loans: fills each finding's entities from what it names and cites. */
  entityIndex?: EntityIndex | undefined;
}): InvestigationResult {
  const { report, validation, ledger } = input;
  const claims = new Map<string, Claim>();
  const calcs = new Map<string, CalcTrace>();
  const evidence = new Map<string, EvidenceRef>();
  const addEvidence = (ids: readonly string[]) => {
    for (const id of ids) {
      const ev = ledger.evidence.get(id);
      if (ev) evidence.set(id, ev);
    }
  };
  const addToolCalc = (id: string) => {
    const hit = ledger.calcs.get(id);
    if (!hit || calcs.has(id)) return;
    calcs.set(id, { ...hit.calc, id });
    for (const input of hit.calc.inputs) addEvidence(input.evidenceIds);
  };
  const addToolClaim = (id: string) => {
    const hit = ledger.claims.get(id);
    if (!hit || claims.has(id)) return;
    const calcId = hit.claim.calcId ? `${hit.callId}:${hit.claim.calcId}` : undefined;
    claims.set(id, { ...hit.claim, id, ...(calcId ? { calcId } : {}) });
    addEvidence(hit.claim.evidenceIds);
    if (calcId) addToolCalc(calcId);
  };
  /** Receipts -> evidence ids (claims and calcs expanded to the records behind them). */
  const receipts = (ids: readonly string[]) => {
    const out = new Set<string>();
    let calcId: string | undefined;
    const claimIds: string[] = [];
    for (const id of ids) {
      const r = ledger.resolve(id);
      if (!r) continue;
      if (r.kind === "evidence") {
        out.add(r.evidence.id);
        evidence.set(r.evidence.id, r.evidence);
      } else if (r.kind === "claim") {
        addToolClaim(r.id);
        claimIds.push(r.id);
        for (const e of r.claim.evidenceIds) out.add(e);
        if (r.claim.calcId) calcId ??= `${r.callId}:${r.claim.calcId}`;
      } else {
        addToolCalc(r.id);
        calcId ??= r.id;
        for (const input of r.calc.inputs) for (const e of input.evidenceIds) out.add(e);
      }
    }
    addEvidence([...out]);
    return { evidenceIds: [...out].filter((id) => evidence.has(id)), calcId, claimIds };
  };

  const findings: ReportFinding[] = [];
  const findingClaims: Claim[] = [];
  for (const f of report.findings) {
    const problems = validation.findingProblems.get(f.rank);
    const r = receipts(f.evidence);
    const id = `f${f.rank}`;
    const ownClaimIds: string[] = [];
    const values = f.values.length ? f.values : [undefined];
    values.forEach((v, i) => {
      const claimId = i === 0 ? id : `${id}.v${i}`;
      ownClaimIds.push(claimId);
      const claim: Claim = {
        id: claimId,
        kind: problems ? "estimate" : CLAIM_KIND[f.kind],
        text: v ? `${f.title}: ${v.label}` : `${f.title}: ${f.text}`,
        evidenceIds: r.evidenceIds.length ? r.evidenceIds : [],
        ...(v && isDecimal(v.value.replace(/,/g, "")) ? { value: v.value.replace(/,/g, "") } : {}),
        ...(v?.unit ? { unit: v.unit } : {}),
        ...(r.calcId ? { calcId: r.calcId } : {}),
      };
      findingClaims.push(claim);
    });
    findings.push({
      id,
      rank: f.rank,
      title: f.title,
      text: f.text,
      kind: f.kind,
      ...(f.severity ? { severity: f.severity } : {}),
      values: f.values,
      entities: findingEntities({
        index: input.entityIndex,
        given: f.entities,
        text: [f.title, f.text, ...f.values.map((v) => v.label)].join("\n"),
        directEvidence: f.evidence.map((id) => ledger.evidence.get(id)).filter((e): e is EvidenceRef => !!e).map(evText),
        expandedEvidence: r.evidenceIds.filter((id) => !f.evidence.includes(id)).map((id) => evidence.get(id)).filter((e): e is EvidenceRef => !!e).map(evText),
      }),
      evidenceIds: [...new Set([...r.evidenceIds, ...r.claimIds])],
      claimIds: ownClaimIds,
      verified: !problems,
      ...(problems ? { problems } : {}),
    });
  }

  const visuals: Visual[] = [];
  for (const id of report.reuseVisuals) {
    const hit = ledger.resolveVisual(id);
    if (!hit) continue;
    visuals.push(namespaceVisual(hit.visual, hit.callId, hit.id));
    const walk = (value: unknown): void => {
      if (Array.isArray(value)) value.forEach(walk);
      else if (value && typeof value === "object") {
        for (const [k, v] of Object.entries(value)) {
          if (k === "claimId" && typeof v === "string") addToolClaim(`${hit.callId}:${v}`);
          else if ((k === "evidenceIds" || k === "evidenceId") && v) addEvidence(Array.isArray(v) ? v.map(String) : [String(v)]);
          else walk(v);
        }
      }
    };
    walk(hit.visual);
  }
  // The tables the findings' figures came from, so the detail behind each number is on screen.
  for (const id of sourceTables(report, ledger, new Set(visuals.map((v) => v.id)))) {
    const hit = ledger.resolveVisual(id);
    if (hit) visuals.push(namespaceVisual(hit.visual, hit.callId, hit.id));
  }
  report.visuals.forEach((raw, i) => {
    const bad = validation.badVisuals.has(i);
    const visual = { ...raw, id: s(raw.id, `rv${i + 1}`), title: `${s(raw.title)}${bad ? " (unverified figures)" : ""}` } as unknown as Visual;
    visuals.push(visual);
  });

  const issues: Issue[] = report.issues.map((issue, i) => {
    const r = receipts(issue.evidence);
    return { id: `i${i + 1}`, kind: issue.kind, severity: issue.severity, text: issue.text, evidenceIds: r.evidenceIds };
  });
  // Exceptions beyond the top findings are problems with receipts; cleared controls are info only.
  report.alsoFound.forEach((x, i) => {
    const r = receipts(x.evidence);
    issues.push({ id: `x${i + 1}`, kind: x.kind, severity: x.severity, title: x.title, text: x.title && !x.text.startsWith(x.title) ? `${x.title}: ${x.text}` : x.text, evidenceIds: r.evidenceIds, ...(r.claimIds.length ? { claimIds: r.claimIds } : {}), group: "also-found" });
  });
  report.cleared.forEach((x, i) => {
    const r = receipts(x.evidence);
    issues.push({ id: `ok${i + 1}`, kind: "risk", severity: "info", title: x.title, text: x.title && !x.text.startsWith(x.title) ? `Checked and cleared: ${x.title}: ${x.text}` : `Checked and cleared: ${x.text}`, evidenceIds: r.evidenceIds, group: "cleared" });
  });
  const unverified = [...validation.findingProblems.values()].flat().concat(validation.untraced);
  if (unverified.length) {
    issues.push({
      id: "unverified",
      kind: "unverified",
      severity: "watch",
      text: `Some figures or receipts could not be traced to the sources and are marked unverified (${unverified.length}).`,
      evidenceIds: [],
    });
  }
  const actions = report.actions.filter((a) => a.text.trim()).map((a) => ({ priority: a.priority, text: a.text, ...(a.owner ? { owner: a.owner } : {}), evidenceIds: receipts(a.evidence).evidenceIds }));
  if (actions.length === 0) actions.push(...fallbackActions(findings));
  const sources = report.coverage.sources.length ? report.coverage.sources : [...new Set([...evidence.values()].map((e) => e.system))];
  const entities = new Map<string, { id: string; label: string; kind: string }>();
  for (const f of report.findings) for (const e of f.entities) if (!entities.has(e.id)) entities.set(e.id, e);

  const fullReport: InvestigationReport = {
    executiveSummary: report.executiveSummary,
    findings,
    methodology: [
      ...ledger.entries.map((e) => `${e.label}${e.ok ? (e.result ? `: ${e.result.headline}` : "") : " (failed)"}`),
      ...report.methodology,
    ],
    coverage: { asOf: report.coverage.asOf, period: report.coverage.period, note: report.coverage.note, sources },
    confidence: { level: report.confidence.level, limitations: mergeLimitations(report.confidence.limitations, serverLimitations(ledger, unverified.length), report.coverage.asOf) },
    actions: actions.sort((a, b) => a.priority - b.priority),
    openQuestions: report.openQuestions,
    assumptions: report.assumptions,
    run: {
      model: input.model,
      toolCalls: ledger.entries.map((e) => ({ id: e.callId, tool: e.tool, label: e.label, ok: e.ok, ms: e.ms })),
      validation: { passed: validation.ok, attempts: input.attempts, unverified },
    },
  };

  return {
    investigationId: input.investigationId,
    tool: "investigate",
    interpreted: { question: input.question, entities: [...entities.values()].slice(0, 40), period: report.coverage.period || "as reported", asOf: report.coverage.asOf },
    headline: report.headline,
    spoken: report.spoken,
    claims: [...findingClaims, ...claims.values()],
    calcs: [...calcs.values()],
    evidence: [...evidence.values()],
    issues,
    visuals,
    followUps: report.openQuestions.slice(0, 4),
    coverage: { state: report.coverage.state, note: report.coverage.note },
    elapsedMs: input.elapsedMs,
    report: fullReport,
  };
}
