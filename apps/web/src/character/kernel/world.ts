/**
 * The world reducer: real app events → WorldState. Pure; `now` (seconds)
 * is passed in. Nothing here invents progress: tasks come only from
 * `step.task` lanes, knowledge objects only from steps' source systems and
 * the result's evidence, and their states follow those events exactly.
 */
import type { EvidenceRef, InvestigationResult, InvestigationStep, KnowledgeObject, TaskView, VeraEvent, WorldState } from "./types";

export function initialWorld(): WorldState {
  return {
    session: "idle",
    micOn: false,
    userSpeaking: false,
    veraSpeaking: false,
    investigation: null,
    steps: [],
    tasks: [],
    knowledge: [],
    result: null,
    materialIssues: [],
    conflict: false,
    evidenceOpen: null,
    lastEventAt: 0,
  };
}

/** What kind of record a step is reading, from its plain-words label (for a stable knowledge id while reading). */
export function recordTypeOf(label: string): string {
  const l = label.toLowerCase();
  if (/rent roll/.test(l)) return "rent_roll";
  if (/aging|receivable|owe/.test(l)) return "ar_aging";
  if (/loan|debt|matur|lender/.test(l)) return "loan_master";
  if (/amendment/.test(l)) return "lease_amendment";
  if (/lease/.test(l)) return "lease";
  if (/general ledger|\bgl\b|ledger|journal/.test(l)) return "gl_detail";
  if (/budget|forecast/.test(l)) return "budget";
  if (/project|board|tracker|capex/.test(l)) return "board";
  return "records";
}

function kindOf(system: KnowledgeObject["system"], recordType: string): KnowledgeObject["kind"] {
  if (system === "documents") return "document";
  if (system === "tracker") return "board";
  if (/budget|forecast|trend/.test(recordType)) return "chart";
  if (/rent_roll|aging|loan_master/.test(recordType)) return "table";
  return "ledger";
}

const SYSTEM_WORD = { accounting: "Accounting", tracker: "Project tracker", documents: "Document library" } as const;

function upsertStep(steps: InvestigationStep[], s: InvestigationStep): InvestigationStep[] {
  const i = steps.findIndex((x) => x.investigationId === s.investigationId && x.seq === s.seq);
  if (i < 0) return [...steps, s];
  const out = steps.slice();
  out[i] = s;
  return out;
}

function upsertTask(tasks: TaskView[], s: InvestigationStep, now: number): TaskView[] {
  const ref = s.task!;
  const i = tasks.findIndex((t) => t.id === ref.id);
  const prev = i >= 0 ? tasks[i]! : undefined;
  const ended = ref.phase === "done" || ref.phase === "failed";
  const tool = ref.tool ?? prev?.tool;
  const system = s.system ?? prev?.system;
  const next: TaskView = {
    id: ref.id,
    label: ref.label,
    ...(tool ? { tool } : {}),
    phase: ref.phase,
    // Never estimated, never decreasing on a reordered event.
    stepsDone: Math.max(prev?.stepsDone ?? 0, ref.stepsDone),
    ...(ref.phase === "step" ? { currentStep: s.label } : prev?.currentStep && !ended ? { currentStep: prev.currentStep } : {}),
    ...(system ? { system } : {}),
    startedAt: prev?.startedAt ?? now,
    ...(ended ? { endedAt: prev?.endedAt ?? now } : {}),
  };
  // A finished task stays finished even if a late step arrives.
  if (prev && (prev.phase === "done" || prev.phase === "failed") && !ended) return tasks;
  if (i < 0) return [...tasks, next];
  const out = tasks.slice();
  out[i] = next;
  return out;
}

function readingFromStep(knowledge: KnowledgeObject[], s: InvestigationStep, now: number): KnowledgeObject[] {
  if (!s.system) return knowledge;
  const rt = recordTypeOf(s.label);
  const id = `${s.system}:${rt}`;
  const i = knowledge.findIndex((k) => k.id === id);
  const state: KnowledgeObject["state"] = s.state === "running" ? "reading" : "read";
  if (i >= 0) {
    const k = knowledge[i]!;
    if (k.state === "cited" || k.state === state) return knowledge;
    const out = knowledge.slice();
    out[i] = { ...k, state, since: now };
    return out;
  }
  if (s.state === "failed") return knowledge;
  return [...knowledge, { id, kind: kindOf(s.system, rt), system: s.system, label: `${SYSTEM_WORD[s.system]}: ${s.label}`, state, since: now }];
}

function knowledgeFromResult(knowledge: KnowledgeObject[], r: InvestigationResult, now: number): KnowledgeObject[] {
  const cited = new Set<string>();
  for (const c of r.claims) for (const id of c.evidenceIds) cited.add(id);
  for (const i of r.issues) for (const id of i.evidenceIds) cited.add(id);
  const covered = new Set(r.evidence.map((e) => `${e.system}:${e.recordType}`));
  // Placeholders the evidence now stands for are replaced; anything else the steps read is "read".
  const out: KnowledgeObject[] = knowledge
    .filter((k) => k.evidenceId !== undefined || !covered.has(k.id))
    .map((k) => (k.state === "reading" ? { ...k, state: "read" as const, since: now } : k));
  for (const e of r.evidence) {
    const state = cited.has(e.id) ? "cited" : "read";
    const i = out.findIndex((k) => k.id === e.id);
    const obj: KnowledgeObject = { id: e.id, kind: kindOf(e.system, e.recordType), system: e.system, label: e.title, evidenceId: e.id, state, since: now };
    if (i >= 0) out[i] = { ...obj, since: out[i]!.state === state ? out[i]!.since : now };
    else out.push(obj);
  }
  return out;
}

function evidenceObject(knowledge: KnowledgeObject[], e: EvidenceRef, now: number): KnowledgeObject[] {
  if (knowledge.some((k) => k.id === e.id)) return knowledge;
  return [...knowledge, { id: e.id, kind: kindOf(e.system, e.recordType), system: e.system, label: e.title, evidenceId: e.id, state: "read", since: now }];
}

function fresh(w: WorldState, id: string, now: number, question?: string, tool?: string): WorldState {
  return {
    ...w,
    investigation: { id, ...(question ? { question } : {}), ...(tool ? { tool } : {}), startedAt: now },
    steps: [],
    tasks: [],
    knowledge: [],
    result: null,
    materialIssues: [],
    conflict: false,
    toolError: null,
  };
}

export function reduceWorld(w: WorldState, e: VeraEvent, now: number): WorldState {
  const base = { ...w, lastEventAt: now };
  switch (e.type) {
    case "session":
      return { ...base, session: e.state, ...(e.state === "live" ? {} : { userSpeaking: false, veraSpeaking: false }) };
    case "vera.thinking":
      return { ...base, veraThinking: e.on };
    case "tool.error":
      return { ...base, toolError: { ...(e.investigationId ? { investigationId: e.investigationId } : {}), message: e.message, at: now } };
    case "mic":
      return { ...base, micOn: e.on };
    case "user.speaking":
      return { ...base, userSpeaking: e.on };
    case "vera.speaking":
      return { ...base, veraSpeaking: e.on };
    case "investigation.start":
      if (w.investigation?.id === e.investigationId) return { ...base, investigation: { ...w.investigation, ...(e.question ? { question: e.question } : {}), ...(e.tool ? { tool: e.tool } : {}) } };
      return fresh(base, e.investigationId, now, e.question, e.tool);
    case "step": {
      const s = e.step;
      let next = w.investigation?.id === s.investigationId ? base : fresh(base, s.investigationId, now);
      next = { ...next, steps: upsertStep(next.steps, s), knowledge: readingFromStep(next.knowledge, s, now) };
      if (s.task) next.tasks = upsertTask(next.tasks, s, now);
      return next;
    }
    case "result": {
      const r = e.result;
      const next = w.investigation?.id === r.investigationId ? base : fresh(base, r.investigationId, now, r.interpreted.question, r.tool);
      return {
        ...next,
        result: r,
        materialIssues: r.issues.filter((i) => i.severity === "material"),
        conflict: r.issues.some((i) => i.kind === "conflict"),
        knowledge: knowledgeFromResult(next.knowledge, r, now),
      };
    }
    case "evidence.open":
      return { ...base, evidenceOpen: e.evidence, knowledge: w.investigation ? evidenceObject(w.knowledge, e.evidence, now) : w.knowledge };
    case "evidence.close":
      return { ...base, evidenceOpen: null };
    default:
      return base;
  }
}

/** Is any step of the current investigation running right now? */
export function investigating(w: WorldState): boolean {
  return !!w.investigation && !w.result && w.steps.some((s) => s.investigationId === w.investigation!.id && s.state === "running");
}

/** An investigation is open: started (by the app or its first step), no result yet, and no tool error for it. */
export function investigationOpen(w: WorldState): boolean {
  const inv = w.investigation;
  if (!inv || w.result) return false;
  const err = w.toolError;
  return !(err && (err.investigationId === undefined || err.investigationId === inv.id));
}

/** A result worth a worried look: a material issue, missing data, or a risk-toned headline figure (ported from the app). */
export function isConcerning(r: InvestigationResult | null): boolean {
  if (!r) return false;
  if (r.issues.some((i) => i.severity === "material")) return true;
  if (r.coverage.state === "unavailable") return true;
  const hero = r.visuals.find((v) => v.type === "kpis");
  return hero?.type === "kpis" && hero.tiles.some((t) => t.tone === "risk");
}
