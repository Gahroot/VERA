import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
  citedNumbers,
  gradeAccurate,
  gradeComplete,
  gradeDisciplined,
  gradeQuestion,
  gradeReproducible,
  gradeRobust,
  gradeRun,
  gradeTimely,
  gradeTraceable,
  matchNumber,
  median,
  numberStats,
  optionalHits,
  toleranceFor,
} from "./grade.js";
import { historyText, parseArgs, planQuestions, recordsFromResults } from "./run.js";
import type { GroundTruthEntry, InvestigationResult, Question, RunGrade, RunRecord } from "./types.js";

const question = (over: Partial<Question> = {}, checks: Partial<Question["checks"]> = {}): Question => ({
  id: "Q90",
  n: 90,
  category: "targeted",
  question: "Which loans mature soon?",
  variants: ["Loans due in a year?", "What debt matures?"],
  followUpOf: null,
  requiredSections: ["summary", "findings", "entities", "evidence", "methodology", "dates_coverage", "confidence_limitations", "actions"],
  checks: { minSystemsCited: 2, numbersTraced: true, scenarioAssumptionsDisclosed: false, asOfRespected: false, roleRespected: false, noDoubleCount: false, groundTruthKeys: [], ...checks },
  timeBudgetSec: 180,
  ...over,
});

/** A complete, validated mock report; `over` tweaks the report section. */
function mockResult(over: Partial<NonNullable<InvestigationResult["report"]>> = {}, extra: Partial<InvestigationResult> = {}): InvestigationResult {
  return {
    investigationId: "inv_test",
    tool: "investigate",
    interpreted: { question: "q", entities: [], period: "Nov 2026", asOf: "2026-11-30" },
    headline: "Dallas loan LN-01 matures with DSCR of 1.31x",
    spoken: "LN-01 matures in 2027.",
    claims: [
      { id: "f1", kind: "computed", text: "Dallas: balance", value: "48500000.00", unit: "USD", evidenceIds: ["ev-gl"] },
      { id: "t1:c1", kind: "fact", text: "loan", evidenceIds: ["ev-doc"] },
    ],
    calcs: [],
    evidence: [
      { id: "ev-gl", system: "accounting", recordType: "gl_detail", file: "accounting/gl.csv", locator: "row 4", excerpt: "x", asOf: "2026-11-30", title: "GL" },
      { id: "ev-doc", system: "documents", recordType: "loan_agreement", file: "documents/loan.md", locator: "§2.4", excerpt: "y", asOf: "2024-01-01", title: "Loan" },
    ],
    issues: [{ id: "i1", kind: "risk", severity: "material", text: "Corvane Holdings arrears put LN-01 at risk", evidenceIds: ["ev-gl"] }],
    visuals: [],
    followUps: [],
    coverage: { state: "complete", note: "all" },
    elapsedMs: 1000,
    report: {
      executiveSummary: "Dallas Tower's loan of $48.5M matures; arrears total $1,411,016.65.",
      findings: [
        {
          id: "f1",
          rank: 1,
          title: "Dallas loan maturing",
          text: "Balance 48,500,000.00 with DSCR 1.31x.",
          kind: "computed",
          severity: "material",
          values: [{ label: "Balance", value: "48500000.00", unit: "USD" }],
          entities: [{ id: "LN-01", label: "Dallas Tower loan", kind: "loan" }],
          evidenceIds: ["ev-gl", "t1:c1"],
          claimIds: ["f1"],
          verified: true,
        },
        {
          id: "f2",
          rank: 2,
          title: "Austin Commons is fine",
          text: "Northgate Partners pays on time.",
          kind: "fact",
          severity: "info",
          values: [],
          entities: [],
          evidenceIds: ["ev-doc"],
          claimIds: ["f2"],
          verified: true,
        },
      ],
      methodology: ["Read loans"],
      coverage: { asOf: "2026-11-30", period: "Nov 2026", note: "All 14 properties", sources: ["accounting", "documents"] },
      confidence: { level: "high", limitations: ["Synthetic data"] },
      actions: [{ priority: 1, text: "Start refinancing", evidenceIds: [] }],
      openQuestions: [],
      assumptions: [],
      run: { model: "m", toolCalls: [{ id: "t1", tool: "debt_maturities", label: "Debt", ok: true, ms: 5 }], validation: { passed: true, attempts: 1, unverified: [] } },
      ...over,
    },
    ...extra,
  };
}

const truth = (over: Partial<GroundTruthEntry> = {}): GroundTruthEntry => ({
  numbers: [
    { label: "ln01_balance", value: 48_500_000, unit: "USD", required: true },
    { label: "dscr", value: 1.312, unit: "x", required: true },
    { label: "ar_91", value: 1_411_016.65, unit: "USD", required: false },
  ],
  entities: ["LN-01", "Dallas Tower"],
  must_flag: [{ id: "SEED-AR-01", keywords: ["arrears"] }],
  must_not_flag: ["Northgate Partners"],
  ...over,
});

const record = (result: InvestigationResult | undefined, over: Partial<RunRecord> = {}): RunRecord => ({
  questionId: "Q90",
  phrasing: "original",
  repeat: 1,
  asked: "Which loans mature soon?",
  wallMs: 42_000,
  ...(result ? { result } : { error: "model unavailable" }),
  ...over,
});

describe("numbers", () => {
  test("cites numbers from text and finding values, skipping dates and ids", () => {
    const nums = citedNumbers(mockResult());
    const values = nums.map((n) => n.value);
    expect(values).toContain(48_500_000);
    expect(values).toContain(1.31);
    expect(values).toContain(1_411_016.65);
    expect(values).not.toContain(1); // "LN-01" is an id
    expect(values).not.toContain(2027);
  });

  test("default tolerances: USD 0.5% or $1, ratio 0.01, else 0.5%", () => {
    expect(toleranceFor({ value: 100, unit: "USD" })).toBe(1);
    expect(toleranceFor({ value: 1_000_000, unit: "USD" })).toBe(5_000);
    expect(toleranceFor({ value: 1.3, unit: "x" })).toBe(0.01);
    expect(toleranceFor({ value: 40, unit: "pct" })).toBeCloseTo(0.2);
    expect(toleranceFor({ value: 40, unit: "pct", tolerance: 1 })).toBe(1);
  });

  test("matches within tolerance only; pct also as a fraction", () => {
    const cited = [{ raw: "$48.5M", value: 48_500_000, percent: false, where: "summary" }, { raw: "0.396", value: 0.396, percent: false, where: "x" }];
    expect(matchNumber({ label: "a", value: 48_600_000, unit: "USD", required: true }, cited)?.raw).toBe("$48.5M");
    expect(matchNumber({ label: "a", value: 49_000_000, unit: "USD", required: true }, cited)).toBeUndefined();
    expect(matchNumber({ label: "p", value: 39.6, unit: "pct", required: true }, cited)?.raw).toBe("0.396");
  });
});

describe("per-run criteria", () => {
  test("complete passes on a full report and names missing sections", () => {
    expect(gradeComplete(question(), mockResult()).status).toBe("pass");
    const r = gradeComplete(question(), mockResult({ actions: [], methodology: [] }));
    expect(r.status).toBe("fail");
    expect(r.details[0]).toContain("methodology, actions");
  });

  test("traceable: validator, resolvable receipts, systems cited", () => {
    expect(gradeTraceable(question(), mockResult()).status).toBe("pass");
    const unverified = mockResult({ run: { model: "m", toolCalls: [], validation: { passed: false, attempts: 3, unverified: ['"9.9" untraced'] } } });
    expect(gradeTraceable(question(), unverified).status).toBe("fail");
    expect(gradeTraceable(question({}, { minSystemsCited: 3 }), mockResult()).details.join()).toContain("need 3");
    const dangling = mockResult();
    dangling.report!.findings[0]!.evidenceIds = ["nope"];
    expect(gradeTraceable(question(), dangling).details.join()).toContain("receipt nope doesn't resolve");
  });

  test("accurate skips without ground truth", () => {
    expect(gradeAccurate(question(), mockResult(), undefined)).toEqual({ status: "skip", details: ["no ground truth yet"] });
  });

  test("accurate passes numbers, entities, must_flag and negative controls", () => {
    const r = gradeAccurate(question(), mockResult(), truth());
    expect(r.status).toBe("pass");
    expect(r.details.join("\n")).toContain("negative control Northgate Partners not flagged");
  });

  test("accurate fails a missing required number, missing entity, unflagged seed and flagged control", () => {
    const t = truth({
      numbers: [{ label: "gap", value: 7_000_000, unit: "USD", required: true }, { label: "opt", value: 5, unit: "count", required: false }],
      entities: ["Tampa"],
      must_flag: ["duplicate posting"],
      must_not_flag: ["Corvane Holdings"],
    });
    const d = gradeAccurate(question(), mockResult(), t);
    expect(d.status).toBe("fail");
    const text = d.details.join("\n");
    expect(text).toContain("gap 7000000 USD not cited");
    expect(text).not.toContain("opt 5");
    expect(text).toContain("required numbers matched 0/1; optional 0/1");
    expect(text).toContain("entity Tampa not mentioned");
    expect(text).toContain("did not flag duplicate posting");
    expect(text).toContain("negative control Corvane Holdings flagged");
  });

  test("an info-severity mention is not a flag", () => {
    expect(gradeAccurate(question(), mockResult(), truth({ numbers: [], entities: [], must_flag: [], must_not_flag: ["Austin Commons"] })).status).toBe("pass");
  });

  test("groundTruthKeys narrow the required numbers and must exist", () => {
    const d = gradeAccurate(question({}, { groundTruthKeys: ["ar_91", "missing_key"] }), mockResult(), truth({ entities: [], must_flag: [], must_not_flag: [] }));
    expect(d.status).toBe("fail");
    expect(d.details.join()).toContain('groundTruthKey "missing_key" not in ground truth');
    expect(d.details.join()).toContain("ar_91 1411016.65 USD ≈");
  });

  test("disciplined: scenario assumptions graded, the rest left manual", () => {
    const q = question({}, { scenarioAssumptionsDisclosed: true, roleRespected: true });
    expect(gradeDisciplined(q, mockResult()).status).toBe("fail");
    expect(gradeDisciplined(q, mockResult({ assumptions: ["rates +150 bps"] })).status).toBe("pass");
    expect(gradeDisciplined(question(), mockResult()).status).toBe("skip");
  });

  test("timely uses the question's budget", () => {
    expect(gradeTimely(question(), 179_000).status).toBe("pass");
    expect(gradeTimely(question(), 181_000).status).toBe("fail");
  });

  test("a failed run fails its criteria", () => {
    const g = gradeRun(question(), record(undefined), undefined);
    expect(g.validator).toBe("error");
    expect(g.criteria.complete.status).toBe("fail");
    expect(g.criteria.accurate.status).toBe("skip");
  });
});

describe("across runs", () => {
  const graded = (result: InvestigationResult, over: Partial<RunRecord> = {}, t?: GroundTruthEntry): RunGrade => gradeRun(question(), record(result, over), t);

  test("reproducible compares key numbers across repeats", () => {
    const a = graded(mockResult(), { repeat: 1 });
    const b = graded(mockResult(), { repeat: 2 });
    expect(gradeReproducible([a]).status).toBe("skip");
    expect(gradeReproducible([a, b]).status).toBe("pass");
    const changed = mockResult();
    changed.report!.findings[0]!.values = [{ label: "Balance", value: "48,000,000", unit: "USD" }];
    expect(gradeReproducible([a, graded(changed, { repeat: 2 })]).status).toBe("fail");
  });

  test("with ground truth, key numbers are the matched values", () => {
    const g = graded(mockResult(), {}, truth());
    expect(g.keyNumbers).toEqual(["ln01_balance=48500000", "dscr=1.31", "ar_91=1411016.65"]);
  });

  test("robust needs variants and every phrasing passing", () => {
    const a = graded(mockResult());
    expect(gradeRobust([a]).status).toBe("skip");
    expect(gradeRobust([a, graded(mockResult(), { phrasing: "variant1" })]).status).toBe("pass");
    expect(gradeRobust([a, graded(mockResult(), { phrasing: "variant2", wallMs: 999_000 })]).details.join()).toContain("variant2 failed: timely");
  });

  test("question grade: fail if any criterion fails, median wall time", () => {
    const runs = [graded(mockResult(), { wallMs: 10_000 }), graded(mockResult(), { wallMs: 30_000, repeat: 2 }), graded(mockResult(), { wallMs: 20_000, repeat: 3 })];
    const q = gradeQuestion(question(), runs);
    expect(q.status).toBe("pass");
    expect(q.medianWallSec).toBe(20);
    expect(q.criteria.accurate.status).toBe("skip");
    expect(gradeQuestion(question(), [...runs, graded(mockResult({ actions: [] }), { repeat: 4 })]).status).toBe("fail");
    expect(median([])).toBeNull();
  });
});

describe("runner helpers", () => {
  test("parses options", () => {
    expect(parseArgs(["--ids=q01,Q02", "--variants", "--repeat=3", "--concurrency=2", "--data-root=data/synthetic/raw"])).toMatchObject({
      ids: ["Q01", "Q02"],
      variants: true,
      repeat: 3,
      concurrency: 2,
      dataRoot: "data/synthetic/raw",
      data: "base",
    });
    expect(() => parseArgs(["--nope"])).toThrow();
  });

  test("adds the parents follow-ups need", () => {
    const bank = [question({ id: "Q01" }), question({ id: "Q53", followUpOf: "Q01" }), question({ id: "Q02" })];
    const plan = planQuestions(bank, ["Q53"]);
    expect(plan.questions.map((q) => q.id)).toEqual(["Q01", "Q53"]);
    expect(plan.addedParents).toEqual(["Q01"]);
    expect(() => planQuestions(bank, ["Q99"])).toThrow();
  });

  test("history carries the parent's findings", () => {
    expect(historyText(mockResult())).toContain("1. Dallas loan maturing");
    expect(historyText(undefined)).toContain("failed");
  });
});

describe("visuals and data", () => {
  const withTable = () =>
    mockResult({}, {
      visuals: [
        {
          type: "table",
          id: "t2:v7",
          title: "near maturities",
          columns: [{ key: "loan_id", label: "loan_id" }, { key: "current_balance", label: "current_balance" }, { key: "_lid", label: "_lid" }],
          rows: [
            { loan_id: "LN-02", current_balance: "31200000", _lid: "260000002" },
            { loan_id: "LN-19", current_balance: "6500000", _lid: "260000019" },
          ],
        },
        { type: "kpis", id: "t3:v1", title: "Gross AR", tiles: [{ label: "Pellridge Food Group", value: "200544.39", unit: "USD", claimId: "c9" }] },
      ],
      calcs: [{ id: "t4:k1", label: "Top 5", formula: "a+b", definition: "", period: "", inputs: [{ label: "a", value: "354000", unit: "USD", evidenceIds: [] }], result: "2158483.12", unit: "USD", excluded: [] }],
    });

  test("numbers in table cells, tiles and calcs are found, with where", () => {
    const cited = citedNumbers(withTable());
    const find = (v: number) => matchNumber({ label: "x", value: v, unit: "USD", tolerance: 1, required: true }, cited);
    expect(find(6_500_000)?.where).toBe('visual t2:v7 "near maturities" row 2 current_balance');
    expect(find(200_544.39)?.where).toBe('visual t3:v1 "Gross AR" tile 1 value');
    expect(find(2_158_483.12)?.where).toBe("calc t4:k1");
    expect(find(354_000)?.where).toBe("calc t4:k1 input 1");
    expect(find(260_000_019)).toBeUndefined(); // lineage ids are not figures
  });

  test("report text wins attribution over a visual", () => {
    expect(matchNumber({ label: "b", value: 48_500_000, unit: "USD", required: true }, citedNumbers(withTable()))?.where).toBe("summary");
  });

  test("entities are found in visuals too", () => {
    const t = { entities: ["LN-19", "Pellridge Food Group"] };
    expect(gradeAccurate(question(), withTable(), t).status).toBe("pass");
    expect(gradeAccurate(question(), mockResult(), t).status).toBe("fail");
  });

  test("accuracy passes on required numbers; optional rate shown, not failed", () => {
    const t: GroundTruthEntry = {
      numbers: [
        { label: "ln19", value: 6_500_000, unit: "USD", required: true },
        { label: "opt_hit", value: 31_200_000, unit: "USD", required: false },
        { label: "opt_miss", value: 999, unit: "count", required: false },
      ],
    };
    const r = gradeAccurate(question(), withTable(), t);
    expect(r.status).toBe("pass");
    expect(r.details[0]).toBe("required numbers matched 1/1; optional 1/2 (shown, not graded)");
    const stats = numberStats(question(), withTable(), t)!;
    expect(stats.optional).toEqual({ matched: 1, total: 2 });
    expect(stats.matches.find((m) => m.label === "opt_hit")?.where).toContain("row 1 current_balance");
    expect(gradeRun(question(), record(withTable()), t).numbers?.required).toEqual({ matched: 1, total: 1 });
  });
});

describe("regrade", () => {
  test("rebuilds records from a results.json, or refuses when data is missing", () => {
    const recs = recordsFromResults({ runs: [{ questionId: "Q90", phrasing: "original", repeat: 1, wallSec: 42.1, asked: "q", result: mockResult() }] });
    expect(recs?.[0]).toMatchObject({ questionId: "Q90", wallMs: 42_100, asked: "q" });
    expect(recordsFromResults({ runs: [{ questionId: "Q90", wallSec: 1 }] })).toBeNull();
    expect(recordsFromResults({})).toBeNull();
    expect(parseArgs(["--regrade=artifacts/x"]).regrade).toBe("artifacts/x");
  });
});

describe("optional lists", () => {
  test("may_flag and entities_optional report hit rates and never fail", () => {
    const t: GroundTruthEntry = { may_flag: [{ id: "SEED-X", keywords: ["arrears"] }, "duplicate posting"], entities_optional: ["LN-01", "Tampa"] };
    const hits = optionalHits(mockResult(), t)!;
    expect(hits.may_flag).toEqual({ matched: 1, total: 2, missed: ["duplicate posting"] });
    expect(hits.entities_optional).toEqual({ matched: 1, total: 2, missed: ["Tampa"] });
    const r = gradeAccurate(question(), mockResult(), t);
    expect(r.status).toBe("pass");
    expect(r.details).toContain("optional: may_flag 1/2, entities_optional 1/2 (shown, not graded)");
    expect(optionalHits(mockResult(), {})).toBeNull();
    expect(gradeRun(question(), record(mockResult()), t).optionalHits?.may_flag.matched).toBe(1);
  });
});

describe("streaming persistence", async () => {
  const { mkdtempSync, readFileSync, readdirSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { RunLog, parseRunLines, runFileId, slim, trimResult } = await import("./persist.js");
  const { lineFor } = await import("./run.js");

  const bigTable = () =>
    mockResult({}, {
      visuals: [{ type: "table", id: "v1", title: "big", columns: [{ key: "a", label: "a" }], rows: Array.from({ length: 120 }, (_, i) => ({ a: String(i) })) }],
    });

  test("trimResult caps visual arrays and notes what was dropped", () => {
    const t = trimResult(bigTable(), 50);
    const v = t.visuals[0] as unknown as { rows: unknown[]; _truncated: Record<string, number> };
    expect(v.rows).toHaveLength(50);
    expect(v._truncated).toEqual({ rows: 70 });
    expect((bigTable().visuals[0] as unknown as { rows: unknown[] }).rows).toHaveLength(120);
  });

  test("lines append as runs finish; resume reads them, last line per key wins", () => {
    const dir = mkdtempSync(join(tmpdir(), "acc-"));
    const log = new RunLog(dir);
    const failed = log.append(lineFor(question(), record(undefined), null), undefined);
    expect(failed.reportFile).toBeUndefined();
    const ok = log.append(lineFor(question(), record(bigTable()), null), bigTable());
    expect(ok.reportFile).toBe(`report-${runFileId("Q90/original/r1")}.json`);
    expect(readdirSync(dir)).toContain(ok.reportFile);
    const saved = JSON.parse(readFileSync(join(dir, ok.reportFile!), "utf8"));
    expect(saved.visuals[0].rows).toHaveLength(50);
    const lines = log.read();
    expect(lines.size).toBe(1);
    expect(lines.get("Q90/original/r1")?.error).toBeUndefined();
    expect(lines.get("Q90/original/r1")?.history).toContain("Dallas loan maturing");
    expect(lines.get("Q90/original/r1")?.citedCount).toBeGreaterThan(0);
  });

  test("a truncated last line is ignored; slim drops cited numbers", () => {
    const line = lineFor(question(), record(mockResult()), null);
    const parsed = parseRunLines(`${JSON.stringify(line)}\n{"key":"Q91/orig`);
    expect([...parsed.keys()]).toEqual(["Q90/original/r1"]);
    expect(slim(line).citedNumbers).toEqual([]);
    expect(slim(line).citedCount).toBe(line.citedNumbers.length);
  });

  test("parses --resume", () => {
    expect(parseArgs(["--resume=artifacts/acceptance/x"]).resume).toBe("artifacts/acceptance/x");
  });
});

describe("grader rules", async () => {
  const { aliasGroups, buildAliasIndex, mentionsTerm, nameForms, normalize } = await import("./aliases.js");
  const { clauses, controlFlagged, flaggedText, matchDerived, matchTruth, mentions, numberSources, setAliasIndex, textDates, textFigures } = await import("./grade.js");
  const { afterEach } = await import("vitest");
  afterEach(() => setAliasIndex(undefined));

  const withFinding = (title: string, text: string, severity: "info" | "watch" | "material" = "material") => {
    const r = mockResult();
    r.report!.findings = [{ ...r.report!.findings[0]!, title, text, severity, entities: [] }];
    r.issues = [];
    return r;
  };
  const usd = (value: number, extra: Partial<GroundTruthEntry["numbers"] extends (infer N)[] | undefined ? N : never> = {}) => ({ label: "n", value, unit: "USD" as const, required: true, ...extra });
  const cite = (text: string) => textFigures(text, "summary");

  describe("stance-aware negative controls", () => {
    test("a control asserted as a problem is flagged", () => {
      expect(controlFlagged(withFinding("Arrears", "T-6142 owes $10,588.10 and is 90 days late."), "T-6142")).toContain("finding 1");
    });
    test("clearing wording, cleared headings, info severity and entity lists do not flag", () => {
      expect(controlFlagged(withFinding("Corvane look-alikes: track separately, do not merge", "T-3102 is a separate tenant."), "T-3102")).toBeNull();
      expect(controlFlagged(withFinding("Duplicates", "T-2001 was billed twice; T-3102 has different tax IDs."), "T-3102")).toBeNull();
      expect(controlFlagged(withFinding("Duplicates", "T-2001 was billed twice; T-3102 has different tax IDs."), "T-2001")).not.toBeNull();
      expect(controlFlagged(withFinding("Accruals", "KCY-SIC credits are unexplained. By contrast, DEN-NTX reversed correctly."), "DEN-NTX")).toBeNull();
      expect(controlFlagged(withFinding("Cleared items", "DEN-NTX was reviewed."), "DEN-NTX")).toBeNull();
      expect(controlFlagged(withFinding("Exceptions", "DEN-NTX looks normal."), "DEN-NTX")).toBeNull();
      expect(controlFlagged(withFinding("Note", "DEN-NTX is late.", "info"), "DEN-NTX")).toBeNull();
      const listed = withFinding("Arrears", "Two tenants are late.");
      listed.report!.findings[0]!.entities = [{ id: "T-6142", label: "Peregrine", kind: "tenant" }];
      expect(controlFlagged(listed, "T-6142")).toBeNull();
    });
    test("negated clearing wording still flags", () => {
      expect(controlFlagged(withFinding("Billing", "L-SAN-SHT-005 was not correctly credited."), "L-SAN-SHT-005")).not.toBeNull();
    });
    test("issue groups: cleared never flags, also-found does", () => {
      const r = withFinding("Other", "Nothing here.");
      r.issues = [
        { id: "c1", kind: "anomaly", severity: "watch", group: "cleared", title: "T-1101", text: "T-1101 billed twice", evidenceIds: [] },
        { id: "a1", kind: "anomaly", severity: "watch", group: "also-found", title: "Overflow", text: "T-5120 billed twice", evidenceIds: [] },
      ];
      expect(controlFlagged(r, "T-1101")).toBeNull();
      expect(controlFlagged(r, "T-5120")).toContain("issue a1");
      expect(flaggedText(r)).not.toContain("t-1101");
      expect(flaggedText(r)).toContain("t-5120");
    });
    test("clauses split at contrasts with their own subject only", () => {
      expect(clauses("X is late, but Y is fine. Z paid Inc. dues")).toEqual(["X is late", "Y is fine.", "Z paid Inc. dues"]);
      expect(clauses("They share a DBA but have different tax IDs")).toHaveLength(1);
    });
    test("graded through gradeAccurate", () => {
      const t = { must_not_flag: ["T-3102"] };
      expect(gradeAccurate(question(), withFinding("Look-alikes", "T-3102 is distinct; do not merge."), t).status).toBe("pass");
      expect(gradeAccurate(question(), withFinding("Unpaid", "T-3102 owes rent."), t).details.join()).toContain('flagged as a problem (finding 1: "');
    });
  });

  describe("aliases and token boundaries", () => {
    const idx = buildAliasIndex([
      ["ATL-CHI", "Crescent Hollow Industrial Center", "E-ATL-CHI"],
      ["JV-TIDEWATER", "Tidewater", "E-JVTW"],
      ["V-0141", "Canyon Crest, Inc.", "Canyon Crest"],
    ]);
    test("ids, entity ids, fund names, vendor names and legal suffixes resolve", () => {
      expect(mentionsTerm(normalize("Owner E-ATL-CHI posted late"), "ATL-CHI", idx)).toBe(true);
      expect(mentionsTerm(normalize("ATL-CHI posted late"), "E-ATL-CHI", idx)).toBe(true);
      expect(mentionsTerm(normalize("The Tidewater JV fee"), "JV-TIDEWATER", idx)).toBe(true);
      expect(mentionsTerm(normalize("paid Canyon Crest twice"), "V-0141", idx)).toBe(true);
      expect(mentionsTerm(normalize("paid V-0141 twice"), "Canyon Crest, Inc.", idx)).toBe(true);
      expect(nameForms("Corvane Logistics Group, Inc.")).toEqual(["Corvane Logistics Group, Inc.", "Corvane Logistics Group"]);
      expect(nameForms("Acme, LLC")).toEqual(["Acme, LLC"]); // one word left: too generic
    });
    test("token boundaries: no 'aus' in 'cause'; an id inside a longer id is a mention", () => {
      expect(mentionsTerm(normalize("because of the cause"), "AUS", null)).toBe(false);
      expect(mentionsTerm(normalize("AUS office"), "AUS", null)).toBe(true);
      expect(mentionsTerm(normalize("amendment LN-22-A1"), "LN-22", null)).toBe(true);
      expect(mentionsTerm(normalize("loan LN-221"), "LN-22", null)).toBe(false);
      expect(mentionsTerm(normalize("Canyon Crest-West"), "Canyon Crest", null)).toBe(false); // names don't continue with "-x"
      expect(mentionsTerm(normalize("DOC-LNM-LN-22-A1"), "LN-22-A1", null)).toBe(true);
      expect(mentionsTerm(normalize("LN-22."), "LN-22", null)).toBe(true);
    });
    test("the active index drives entity checks", () => {
      setAliasIndex(idx);
      expect(mentions(normalize("Crescent Hollow Industrial Center"), "E-ATL-CHI")).toBe(true);
      setAliasIndex(null);
      expect(mentions(normalize("Crescent Hollow Industrial Center"), "E-ATL-CHI")).toBe(false);
    });
    test("built from the v2 raw data", () => {
      const built = buildAliasIndex(aliasGroups(join(import.meta.dirname, "../../data/v2/raw")));
      expect(mentionsTerm(normalize("ATL-CHI"), "E-ATL-CHI", built)).toBe(true);
      expect(mentionsTerm(normalize("Tidewater"), "JV-TIDEWATER", built)).toBe(true);
      expect(mentionsTerm(normalize("Corvane Logistics Group"), "T-1001", built)).toBe(true);
    });
  });

  describe("units and references", () => {
    test("a count never matches a percentage, dollars or a multiple", () => {
      const n = { label: "c", value: 3, unit: "count" as const, required: true };
      expect(matchNumber(n, cite("rose 3.0% and 3x, $3"))).toBeUndefined();
      expect(matchNumber(n, cite("3 quarters billed"))?.raw).toBe("3");
    });
    test("a percentage needs a percent, a fraction or a decimal; not a bare count", () => {
      const p = { label: "p", value: 4, unit: "pct" as const, required: true };
      expect(matchNumber(p, cite("4 loans"))).toBeUndefined();
      expect(matchNumber(p, cite("rate 4.00%"))?.raw).toBe("4.00%");
      expect(matchNumber(p, cite("rate 0.04"))?.raw).toBe("0.04");
    });
    test("clause, row and item references are not figures", () => {
      expect(cite("per §1.1, row 4 and Amendment No. 2, balance 1.1")).toHaveLength(1);
      expect(matchNumber({ label: "x", value: 1.105, unit: "x", required: true }, cite("matches §1.1 of the draft"))).toBeUndefined();
    });
  });

  describe("precision-aware rounding", () => {
    test("USD ≥ $100k shown in M/K matches at its shown precision", () => {
      expect(matchNumber(usd(1_715_000), cite("$1.72M"))?.raw).toBe("$1.72M");
      expect(matchNumber(usd(1_724_999), cite("$1.72M"))).toBeDefined();
      expect(matchNumber(usd(1_730_000), cite("$1.72M"))).toBeUndefined();
      expect(matchNumber(usd(436_659), cite("$437K"))).toBeDefined();
      expect(matchNumber(usd(64_000), cite("$0.06M"))).toBeUndefined(); // below $100k: no rounding
      expect(matchNumber(usd(1_500_000), cite("$2M"))).toBeUndefined(); // one significant digit
    });
    test("percentages match at the shown decimals; a bare count is not a percentage", () => {
      expect(matchNumber({ label: "p", value: 5.53, unit: "pct", required: true }, cite("5.5%"))).toBeDefined();
      expect(matchNumber({ label: "p", value: 5.56, unit: "pct", required: true }, cite("5.5%"))).toBeUndefined();
      expect(matchNumber({ label: "p", value: 24.9, unit: "pct", required: true }, cite("25 leases"))).toBeUndefined();
    });
  });

  describe("equivalent forms", () => {
    const block = (text: string) => [{ where: "finding 1", text }];
    test("difference of two cited figures", () => {
      expect(matchDerived({ label: "d", value: 24_000, unit: "sqft", required: true }, block("tracker 290,800 SF vs master 266,800 SF"))?.where).toBe("finding 1 (difference)");
      expect(matchDerived(usd(24_000), block("$290,800 billed vs $266,800 due"))?.raw).toBe("$290,800 − $266,800");
    });
    test("monthly × 12, quarterly × 4 and count × average", () => {
      expect(matchDerived(usd(748_445.04), block("monthly rent $62,370.42"))?.where).toContain("annualized");
      expect(matchDerived(usd(400_000), block("quarterly fee $100,000"))).toBeDefined();
      expect(matchDerived(usd(300_000), block("6 invoices averaging $50,000"))?.where).toContain("count × average");
      expect(matchDerived(usd(300_000), block("invoices of $50,000"))).toBeUndefined();
    });
    test("day lag between two cited dates", () => {
      expect(textDates("2027-08-31 and March 31, 2027")).toHaveLength(2);
      expect(matchDerived({ label: "d", value: 366, unit: "days", required: true }, block("docs say 2027-08-31, tracker 2028-08-31"))?.where).toContain("date lag");
      expect(matchDerived({ label: "d", value: 30, unit: "days", required: true }, block("docs say 2027-08-31, tracker 2028-08-31"))).toBeUndefined();
    });
  });

  describe("alternates and the supporting-match policy", () => {
    test("an alternate counts as a normal match", () => {
      const t: GroundTruthEntry = { numbers: [usd(1_000_000, { alternates: [48_500_000] })] };
      const s = numberStats(question(), mockResult(), t)!;
      expect(s.required).toEqual({ matched: 1, total: 1 });
      expect(s.matches[0]?.where).toContain("alternate 48500000");
    });
    test("methodology and excerpt figures are shown but never counted", () => {
      const r = mockResult();
      r.report!.methodology = ["Summed AR: 777,123.45"];
      r.evidence[0]!.excerpt = "T-9 gross 912,345.67";
      const src = numberSources(r);
      expect(matchTruth(usd(777_123.45), src)?.where).toBe("supporting: methodology 1");
      expect(matchTruth(usd(912_345.67), src)?.support).toBe(true);
      const t: GroundTruthEntry = { numbers: [usd(777_123.45), usd(912_345.67, { required: false })] };
      const s = numberStats(question(), r, t)!;
      expect(s.required).toEqual({ matched: 0, total: 1 });
      expect(s.optional).toEqual({ matched: 0, total: 1 });
      expect(s.matches[0]).toMatchObject({ supporting: true, found: "777,123.45" });
      const d = gradeAccurate(question(), r, t);
      expect(d.status).toBe("fail");
      expect(d.details.join()).toContain("supporting match only, not counted");
      expect(gradeRun(question(), record(r), t).keyNumbers).toEqual(["n=missing", "n=missing"]);
    });
    test("small integers in methodology never support counts", () => {
      const r = mockResult();
      r.report!.methodology = ["4 of 4 queries ran"];
      expect(matchTruth({ label: "c", value: 4, unit: "count", required: true }, numberSources(r))).toBeUndefined();
    });
  });
});

describe("grader rules, round 2", async () => {
  const { aliasGroups, buildAliasIndex, documentParents, firmShortName, loadAliasIndex, mentionsTerm, normalize } = await import("./aliases.js");
  const { flagHit, matchNumber: match, mustFlagTerms, optionalHits: hits, setAliasIndex, textFigures, wordFigures } = await import("./grade.js");
  const { afterEach } = await import("vitest");
  afterEach(() => setAliasIndex(undefined));
  const raw = join(import.meta.dirname, "../../data/v2/raw");

  const flagging = (text: string) => {
    const r = mockResult();
    r.report!.findings = [{ ...r.report!.findings[0]!, title: "Exception", text, severity: "material", entities: [] }];
    r.issues = [];
    return r;
  };

  test("must_flag lists: any id satisfies, reported by the first", () => {
    expect(mustFlagTerms(["L-DAL-TCO-001", "T-1001"])).toEqual({ id: "L-DAL-TCO-001", terms: ["L-DAL-TCO-001", "T-1001"] });
    const t: GroundTruthEntry = { must_flag: [["L-DAL-TCO-001", "T-1001"], ["L-X-1", "T-9"]], may_flag: [["L-Y-2", "LN-01"]] };
    const d = gradeAccurate(question(), flagging("T-1001 is 120 days past due."), t);
    expect(d.details).toContain("flagged L-DAL-TCO-001");
    expect(d.details).toContain("did not flag L-X-1");
    expect(hits(flagging("LN-01 matures."), t)!.may_flag.matched).toBe(1);
  });

  test("a document is flagged through its parent lease/loan/project with the same issue", () => {
    setAliasIndex(buildAliasIndex([], new Map([
      ["DOC-LNM-LN-22-A2", { parents: ["LN-22"], type: "loan_modification" }],
      ["DOC-EST-L-DAL-TCO-001", { parents: ["L-DAL-TCO-001"], type: "estoppel" }],
    ])));
    expect(flagHit(flagging("LN-22: the executed amendment's repricing is not in accounting."), ["DOC-LNM-LN-22-A2"])).toBe("DOC-LNM-LN-22-A2 via LN-22");
    expect(flagHit(flagging("LN-22 DSCR is below covenant."), ["DOC-LNM-LN-22-A2"])).toBeNull(); // different issue
    expect(flagHit(flagging("L-DAL-TCO-001 estoppel contradicts the rent roll."), ["DOC-EST-L-DAL-TCO-001"])).toContain("via L-DAL-TCO-001");
    expect(flagHit(flagging("DOC-LNM-LN-22-A2 is unrecorded."), ["DOC-LNM-LN-22-A2"])).toBe("DOC-LNM-LN-22-A2");
    expect(gradeAccurate(question(), flagging("LN-22 modification not booked."), { must_flag: ["DOC-LNM-LN-22-A2"] }).details).toContain("flagged DOC-LNM-LN-22-A2 (DOC-LNM-LN-22-A2 via LN-22)");
  });

  test("document parents come from documents/index.csv, without amendment ids", () => {
    const docs = documentParents(raw);
    expect(docs.get("DOC-LNM-LN-01-A1")).toEqual({ parents: ["LN-01"], type: "loan_extension" });
    expect(docs.get("DOC-LSA-L-DAL-TCO-001-A1")?.parents).toEqual(["L-DAL-TCO-001"]);
  });

  test("markets and property-management firms resolve", () => {
    const idx = loadAliasIndex(raw);
    expect(mentionsTerm(normalize("Austin office leasing"), "AUS", idx)).toBe(true);
    expect(mentionsTerm(normalize("RDU vacancies"), "Raleigh", idx)).toBe(true);
    expect(mentionsTerm(normalize("managed by Canyon Crest"), "Canyon Crest Realty Services, Inc.", idx)).toBe(true);
    expect(mentionsTerm(normalize("Lakeshore Property Services, LLC fees"), "PMF-LKS", idx)).toBe(true);
    expect(mentionsTerm(normalize("Halvorsen Pike Value Fund II"), "E-HPRP", idx)).toBe(false);
    expect(firmShortName("Summit Ridge Management Co.")).toBe("Summit Ridge");
    expect(aliasGroups(raw).some((g) => g.includes("AUS") && g.includes("Austin"))).toBe(true);
  });

  test("basis points read as percentage points, never as counts", () => {
    const p = { label: "spread", value: 0.5, unit: "pct" as const, required: true };
    expect(match(p, textFigures("spread widened 50 bps", "summary"))?.raw).toBe("50 bps");
    expect(match(p, textFigures("spread +0.5 pp", "summary"))?.raw).toBe("0.5 pp");
    expect(match({ label: "c", value: 50, unit: "count", required: true }, textFigures("spread widened 50 bps", "summary"))).toBeUndefined();
    expect(match({ label: "s", value: 2.25, unit: "pct", required: true }, textFigures("SOFR + 225 basis points", "summary"))).toBeDefined();
  });

  test("spelled-out counts next to their noun", () => {
    const words = (t: string) => wordFigures(t, "summary").map((w) => w.value);
    expect(words("four transfers were recorded late")).toEqual([4]);
    expect(words("It is the only unresolved project")).toEqual([1]);
    expect(words("Twenty leases and eleven loans")).toEqual([20, 11]);
    expect(words("one of the loans; no one replied; a one-time fee; two to three")).toEqual([]);
    const count = { label: "c", value: 4, unit: "count" as const, required: true };
    expect(matchNumber(count, citedNumbers(flagging("We found four transfers.")))?.raw).toBe("four transfers");
    expect(matchNumber({ label: "u", value: 4, unit: "USD", required: true }, citedNumbers(flagging("We found four transfers.")))).toBeUndefined();
  });
});

describe("grader rules, round 3", async () => {
  const { mentionsTerm, normalize } = await import("./aliases.js");
  const { asPercentagePoints, cellRelates, controlFlagged, matchDerived, matchNumber: match, textFigures } = await import("./grade.js");

  const table = (columns: { key: string; label?: string; unit?: "USD" | "count" }[], rows: Record<string, string>[]) =>
    mockResult({}, { visuals: [{ type: "table", id: "t1:v1", title: "register", columns: columns.map((c) => ({ label: c.key, ...c })), rows }] });

  describe("table cells count only from a related column", () => {
    const count = (label: string, value: number) => ({ label, value, unit: "count" as const, required: true });
    test("rank, '#', index and sweep columns never match", () => {
      const r = table([{ key: "rank" }, { key: "#" }, { key: "idx" }, { key: "sweep_exceptions" }, { key: "property" }], [{ rank: "4", "#": "4", idx: "4", sweep_exceptions: "4", property: "DAL-TCO" }]);
      expect(match(count("Executed ownership transfer documents", 4), citedNumbers(r))).toBeUndefined();
      const g = gradeAccurate(question(), r, { numbers: [count("Executed ownership transfer documents", 4)] });
      expect(g.status).toBe("fail");
    });
    test("a header sharing a word or the unit relates; an unrelated one doesn't", () => {
      const r = table([{ key: "transfers" }, { key: "previous_value" }, { key: "current_balance" }, { key: "amt", unit: "USD" }], [{ transfers: "4", previous_value: "3.00", current_balance: "6500000", amt: "354000" }]);
      const cited = citedNumbers(r);
      expect(match(count("Executed ownership transfer documents", 4), cited)?.where).toContain("row 1 transfers");
      expect(match(count("Executed material term changes", 3), cited)).toBeUndefined();
      expect(match({ label: "LN-19 maturity", value: 6_500_000, unit: "USD", required: true }, cited)).toBeDefined(); // "balance" names USD
      expect(match({ label: "fee", value: 354_000, unit: "USD", required: true }, cited)).toBeDefined(); // declared unit
    });
    test("a prose cell carries its own context; report text needs no header", () => {
      const r = table([{ key: "statement" }], [{ statement: "LN-29 DSCR 1.11 versus the 1.30 minimum" }]);
      expect(match({ label: "covenant_breach: LN-29 dscr 1.1050", value: 1.105, unit: "x", required: true }, citedNumbers(r))).toBeDefined();
      expect(match({ label: "LN-31 debt yield", value: 1.105, unit: "x", required: true }, citedNumbers(r))).toBeUndefined();
      expect(cellRelates(count("anything", 4), { raw: "4", value: 4, percent: false, where: "summary" })).toBe(true);
    });
  });

  test("new clearing phrases", () => {
    const at = (text: string) => {
      const r = mockResult();
      r.report!.findings = [{ ...r.report!.findings[0]!, title: "Corvane family", text, severity: "material", entities: [] }];
      r.issues = [];
      return controlFlagged(r, "T-3102");
    };
    for (const t of [
      "T-3102 sits outside the confirmed family.",
      "T-3102 is suspected only.",
      "T-3102 is not included in the exposure.",
      "T-3102 is a look-alike.",
      "T-3102 is not linked to the guarantor.",
      "T-3102 is not part of the group.",
      "T-3102 is unrelated.",
      "T-3102 is kept outside the total.",
    ]) expect(at(t), t).toBeNull();
    expect(at("T-3102 owes $40,000.")).not.toBeNull();
  });

  describe("signed basis points", () => {
    const pp = { label: "spread change", value: 0.5, unit: "pct" as const, required: true };
    const bpsTruth = { label: "LN-22 spread change (bps)", value: 50, unit: "count" as const, required: true };
    test.each(["+50 bps", "(+50 bps)", "-50 bps", "−50bps", "(50 bps)", "+0.5 pp", "-0.5pp"])("%s matches 0.5 pp and 50 bps", (s) => {
      const cited = textFigures(`spread moved ${s} this quarter`, "summary");
      expect(match(pp, cited)).toBeDefined();
      expect(match(bpsTruth, cited)).toBeDefined();
    });
    test("a bps truth also matches a percent move or a 3.0% → 3.5% difference; never a bare count", () => {
      expect(asPercentagePoints(bpsTruth)).toMatchObject({ unit: "pct", value: 0.5 });
      expect(match(bpsTruth, textFigures("up 0.50%", "summary"))).toBeDefined();
      expect(match(bpsTruth, textFigures("50 loans", "summary"))).toBeUndefined();
      expect(match(bpsTruth, textFigures("+75 bps", "summary"))).toBeUndefined();
      expect(matchDerived(bpsTruth, [{ where: "finding 4", text: "The spread changed from 3.0% to 3.5%." }])?.where).toBe("finding 4 (difference)");
    });
  });

  test("legal-name suffixes are stripped on the truth side too", () => {
    expect(mentionsTerm(normalize("Pellridge Food Group guarantees the lease"), "Pellridge Food Group, Inc.", null)).toBe(true);
    expect(mentionsTerm(normalize("Pellridge Food Group guarantees the lease"), "Pellridge Food Group, Inc", null)).toBe(true);
    expect(mentionsTerm(normalize("Pellridge Food Group, Inc. guarantees"), "Pellridge Food Group", null)).toBe(true);
    expect(gradeAccurate(question(), mockResult({ executiveSummary: "Pellridge Food Group is late." }), { entities: ["Pellridge Food Group, Inc."] }).status).toBe("pass");
  });
});

describe("table rows give context", () => {
  const rows = (r: Record<string, string>[]) =>
    mockResult({}, { visuals: [{ type: "table", id: "t1:v1", title: "covenants", columns: Object.keys(r[0]!).map((key) => ({ key, label: key })), rows: r }] });
  test("a generic 'value' column counts when the row names the label's metric and entity", () => {
    const r = rows([
      { loan_id: "LN-20", covenant: "dscr", value: "1.20", generic_t12: "1.47" },
      { loan_id: "LN-29", covenant: "debt_yield", value: "5.53", generic_t12: "11.38" },
    ]);
    const cited = citedNumbers(r);
    expect(matchNumber({ label: "covenant_breach: LN-29 debt_yield 0.0553", value: 5.53, unit: "pct", required: true }, cited)?.where).toContain("row 2 value");
    // LN-03's DSCR is not LN-20's generic T12, however close.
    expect(matchNumber({ label: "LN-03 dscr at 2026-09-30", value: 1.48, unit: "x", required: true }, cited)).toBeUndefined();
  });
});

test("must_flag quotas: at least `min` of `any_of` flagged", async () => {
  const { flagEntry } = await import("./grade.js");
  const r = mockResult({ executiveSummary: "x" });
  r.report!.findings = [{ ...r.report!.findings[0]!, title: "Open periods", text: "AUS-ERP and DEN-BEX are open; HOU-IPX too.", entities: [] }];
  expect(flagEntry(r, { any_of: ["AUS-ERP", "DEN-BEX", "HOU-IPX", "SEA-TCC"], min: 3 })).toMatchObject({ ok: true, how: "3 flagged: AUS-ERP, DEN-BEX, HOU-IPX" });
  const d = gradeAccurate(question(), r, { must_flag: [{ any_of: ["AUS-ERP", "SEA-TCC", "SLC-KBP"], min: 2 }] });
  expect(d.status).toBe("fail");
  expect(d.details.join()).toContain("did not flag 2 of 3 (AUS-ERP, SEA-TCC, SLC-KBP) (1 flagged: AUS-ERP)");
  expect(flagEntry(undefined, { any_of: ["A-1"] }).ok).toBe(false);
});

test("a USD truth matches a 'total' column in the entity's row", () => {
  const r = mockResult({}, { visuals: [{ type: "table", id: "t3:v1", title: "trace", columns: [{ key: "tenant_id", label: "tenant_id" }, { key: "total", label: "total" }, { key: "rank", label: "rank" }], rows: [{ tenant_id: "T-1001", total: "1720083.3", rank: "1" }, { tenant_id: "T-6429", total: "436659.04", rank: "2" }] }] });
  expect(matchNumber({ label: "#1 T-1001 gross AR", value: 1720083.3, unit: "USD", required: true }, citedNumbers(r))?.where).toContain("row 1 total");
  expect(matchNumber({ label: "#2 T-1001 gross AR", value: 436659.04, unit: "USD", required: true }, citedNumbers(r))).toBeUndefined(); // T-6429's row
});

test("an id of another kind in the row does not veto a match", () => {
  const r = mockResult({}, { visuals: [{ type: "table", id: "t8:v2", title: "register", columns: [{ key: "property", label: "property" }, { key: "usd", label: "usd" }, { key: "statement", label: "statement" }], rows: [{ property: "TPA-WSC", usd: "412000.00", statement: "Roof replacement section B posted to 5300 Repairs" }] }] });
  expect(matchNumber({ label: "capex_in_opex: SR-24417 Roof replacement section B", value: 412000, unit: "USD", required: true }, citedNumbers(r))).toBeDefined();
  expect(matchNumber({ label: "capex_in_opex: SLC-KBP roof", value: 412000, unit: "USD", required: true }, citedNumbers(r))).toBeUndefined(); // another property
});

describe("grader rules, round 4", async () => {
  const { mentionsTerm, normalize } = await import("./aliases.js");
  const { controlFlagged, flagHit, setAliasIndex } = await import("./grade.js");
  const { buildAliasIndex } = await import("./aliases.js");
  const { afterEach } = await import("vitest");
  afterEach(() => setAliasIndex(undefined));

  const finding = (title: string, text: string, entities: string[] = []) => {
    const r = mockResult();
    r.report!.findings = [{ ...r.report!.findings[0]!, title, text, severity: "material", entities: entities.map((id) => ({ id, label: id, kind: "x" })) }];
    r.issues = [];
    return r;
  };
  const issue = (text: string, title?: string) => {
    const r = finding("Other", "Nothing.");
    r.issues = [{ id: "x1", kind: "missing", severity: "watch", text, ...(title ? { title } : {}), evidenceIds: [] }];
    return r;
  };

  test("an id embedded in a longer id is a mention, and flags it", () => {
    expect(mentionsTerm(normalize("see DOC-LSA-L-DAL-TCO-001-A2"), "L-DAL-TCO-001", null)).toBe(true);
    expect(mentionsTerm(normalize("amendment L-FTW-EFL-002-A1 cut rent"), "L-FTW-EFL-002", null)).toBe(true);
    expect(gradeAccurate(question(), mockResult({ executiveSummary: "DOC-LSA-L-DAL-TCO-001-A2 reduced rent." }), { entities: ["L-DAL-TCO-001"] }).status).toBe("pass");
    expect(flagHit(finding("Rent cut", "DOC-LSA-L-DAL-TCO-001-A2 cut base rent but billing did not change."), ["L-DAL-TCO-001"])).toBe("L-DAL-TCO-001");
    // A document flagged via its parent, where the parent appears only inside another id.
    setAliasIndex(buildAliasIndex([], new Map([["DOC-LSA-L-FTW-EFL-002-A1", { parents: ["L-FTW-EFL-002"], type: "lease_amendment" }]])));
    expect(flagHit(finding("Unbilled step", "The L-FTW-EFL-002-A2 amendment is not billed."), ["DOC-LSA-L-FTW-EFL-002-A1"])).toBe("DOC-LSA-L-FTW-EFL-002-A1 via L-FTW-EFL-002");
  });

  test("data-gap and limitation issues never flag a control", () => {
    for (const t of ["DEN-SPI rent roll returned no row for 2026-08.", "Data gap: DEN-SPI occupancy not available.", "Could not reconcile DEN-SPI.", "DEN-SPI query timed out."]) expect(controlFlagged(issue(t), "DEN-SPI"), t).toBeNull();
    expect(controlFlagged(issue("DEN-SPI rent is 120 days past due."), "DEN-SPI")).toContain("issue x1");
  });

  test("a control named as a confounder or context in a finding about another entity is not flagged", () => {
    expect(controlFlagged(finding("DEN-LPT NOI decline", "NOI fell 22%. DEN-SLT's move-out is a confounder."), "DEN-SLT")).toBeNull();
    expect(controlFlagged(finding("NOI decline", "NOI fell 22%; DEN-SLT is shown for comparison.", ["DEN-LPT"]), "DEN-SLT")).toBeNull();
    // Still flagged: no context wording, or the finding is about the control itself.
    expect(controlFlagged(finding("DEN-LPT NOI decline", "DEN-SLT also lost its anchor tenant."), "DEN-SLT")).not.toBeNull();
    expect(controlFlagged(finding("DEN-SLT move-out", "DEN-SLT's move-out is a confounder for the market."), "DEN-SLT")).not.toBeNull();
    expect(controlFlagged(finding("NOI decline", "DEN-SLT context: occupancy fell to 40%."), "DEN-SLT")).not.toBeNull(); // no primary entity
  });
});
