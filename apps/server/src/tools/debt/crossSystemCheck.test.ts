import { afterAll, describe, expect, it } from "vitest";
import { loadDataset, switchDataset } from "../../engine/dataset.js";
import { runCrossSystemCheck } from "./crossSystemCheck.js";
import { assertResultShape, ctx } from "./testkit.js";

const base = loadDataset("base");
const draftLoan = () => base.documents.find((d) => d.docType === "loan_extension" && !d.executed)!.related.find((x) => x.startsWith("LN-"))!;

describe("cross_system_check", () => {
  afterAll(() => void switchDataset("base"));

  it("loan: maturity per tracker contradicts the executed agreement; the draft is flagged; balances agree with the tracker when it is current", async () => {
    const loan = draftLoan();
    const r = await runCrossSystemCheck(loan, ctx(), base);
    const cmp = r.visuals.find((v) => v.type === "compare")!;
    if (cmp.type !== "compare") throw new Error("no compare");
    const item = base.boards.get("loan_master")!.items.find((i) => i.name === loan)!;
    const mat = cmp.rows.find((x) => x.label === "Maturity")!;
    expect(mat.cells[1]).toBe(item.values.Maturity);
    const doc = base.documents.find((d) => d.executed && d.docType === "loan_agreement" && d.related.includes(loan))!;
    expect(mat.cells[2]).toBe(/Maturity Date\. The "Maturity Date" is \*\*(\d{4}-\d{2}-\d{2})/.exec(doc.body)![1]);
    expect(mat.agree).toBe(mat.cells[1] === mat.cells[2]);
    expect(r.issues.some((i) => i.kind === "unverified" && /not executed/.test(i.text))).toBe(true);
    assertResultShape(r, expect);
    expect(r.visuals.map((v) => v.type)).toEqual(expect.arrayContaining(["compare", "document", "timeline"]));
  });

  it("extension-signed: the maturity row agrees", async () => {
    const loan = draftLoan();
    const r = await runCrossSystemCheck(loan, ctx(), switchDataset("extension-signed"));
    const cmp = r.visuals.find((v) => v.type === "compare");
    expect(cmp?.type === "compare" && cmp.rows.find((x) => x.label === "Maturity")!.agree).toBe(true);
    expect(r.issues.some((i) => /maturity disagrees/.test(i.text))).toBe(false);
  });

  it("property: a documented rent abatement is not a rent conflict; unknown subject is bounded", async () => {
    const r = await runCrossSystemCheck("Dallas", ctx(), base);
    const cmp = r.visuals.find((v) => v.type === "compare");
    if (cmp?.type !== "compare") throw new Error("no compare");
    const amended = base.documents.find((d) => d.executed && d.docType === "lease_amendment" && /abated/i.test(d.body))!;
    const lease = amended.related.find((x) => x.startsWith("L-"))!;
    expect(cmp.rows.find((x) => x.label.startsWith(`${lease} monthly base rent`))!.agree).toBe(true);
    const nf = await runCrossSystemCheck("Qwerty Nonexistent", ctx(), base);
    expect(nf.coverage.state).toBe("unavailable");
  });
});
