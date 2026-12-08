/**
 * Assembling an InvestigationResult. Tools add claims, calculations, issues
 * and visuals as they compute; nothing here invents a figure.
 */
import type { CalcTrace, Claim, ClaimKind, InvestigationResult, Issue, IssueKind, Visual } from "@vera/investigation";
import type { Dataset } from "./dataset.js";
import { Receipts } from "./receipts.js";

export class ResultBuilder {
  readonly rx: Receipts;
  private claims: Claim[] = [];
  private calcs: CalcTrace[] = [];
  private issues: Issue[] = [];
  private visuals: Visual[] = [];
  private n = 0;
  private started = performance.now();

  constructor(
    readonly ds: Dataset,
    readonly tool: string,
    readonly investigationId: string,
  ) {
    this.rx = new Receipts(ds);
  }

  private id(prefix: string): string {
    return `${prefix}${++this.n}`;
  }

  claim(kind: ClaimKind, text: string, opts: { value?: string; unit?: Claim["unit"]; evidenceIds?: string[]; calcId?: string } = {}): string {
    const id = this.id("c");
    this.claims.push({ id, kind, text, evidenceIds: opts.evidenceIds ?? [], ...(opts.value !== undefined ? { value: opts.value } : {}), ...(opts.unit ? { unit: opts.unit } : {}), ...(opts.calcId ? { calcId: opts.calcId } : {}) });
    return id;
  }

  calc(trace: Omit<CalcTrace, "id">): string {
    const id = this.id("k");
    this.calcs.push({ id, ...trace });
    return id;
  }

  /** A computed claim with its calculation trace in one step. */
  computed(text: string, trace: Omit<CalcTrace, "id">, kind: ClaimKind = "computed"): string {
    const calcId = this.calc(trace);
    const evidenceIds = [...new Set(trace.inputs.flatMap((i) => i.evidenceIds))];
    return this.claim(kind, text, { value: trace.result, ...(trace.unit ? { unit: trace.unit } : {}), evidenceIds, calcId });
  }

  issue(kind: IssueKind, severity: Issue["severity"], text: string, evidenceIds: string[] = [], claimIds?: string[]): string {
    const id = this.id("i");
    this.issues.push({ id, kind, severity, text, evidenceIds, ...(claimIds ? { claimIds } : {}) });
    return id;
  }

  visual(v: Visual): void {
    this.visuals.push(v);
  }

  vid(): string {
    return this.id("v");
  }

  finish(r: {
    question: string;
    entities: { id: string; label: string; kind: string }[];
    period: string;
    asOf?: string;
    headline: string;
    spoken: string;
    followUps: string[];
    coverage?: InvestigationResult["coverage"];
  }): InvestigationResult {
    return {
      investigationId: this.investigationId,
      tool: this.tool,
      interpreted: { question: r.question, entities: r.entities, period: r.period, asOf: r.asOf ?? this.ds.asOf },
      headline: r.headline,
      spoken: r.spoken,
      claims: this.claims,
      calcs: this.calcs,
      evidence: this.rx.list(),
      issues: this.issues,
      visuals: this.visuals,
      followUps: r.followUps,
      coverage: r.coverage ?? (this.issues.some((i) => i.kind === "missing" || i.kind === "partial") ? { state: "partial", note: "Some inputs were missing; see the issues." } : { state: "complete", note: "Every input this answer needs was available." }),
      elapsedMs: Math.round(performance.now() - this.started),
    };
  }
}
