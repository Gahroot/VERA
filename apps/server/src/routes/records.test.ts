import { afterAll, describe, expect, test } from "vitest";
import { createApp } from "../app.js";
import { activeDataset, availableVariants, periodTables, switchDataset } from "../engine/dataset.js";
import { cents, money } from "../tools/debt/testkit.js";
import type { FetchLike } from "../voice/credentials.js";

const noFetch: FetchLike = () => {
  throw new Error("must not fetch");
};
const app = createApp({ paths: { ggAuth: "/nonexistent/gg.json", codexAuth: "/nonexistent/codex.json", voiceAuth: "/nonexistent/own.json" }, fetchImpl: noFetch });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function get(path: string): Promise<{ status: number; body: any }> {
  const res = await app.request(path);
  return { status: res.status, body: await res.json() };
}

const ds = () => activeDataset();
const latestRollMonth = (code: string) => periodTables(ds(), "rent_roll").filter((t) => t.rows.some((r) => r.property === code)).at(-1)?.name.slice(10) ?? null;
const latestGlMonth = (code: string) => periodTables(ds(), "gl_detail").filter((t) => t.rows.some((r) => r.property === code)).at(-1)?.name.slice(10) ?? null;

afterAll(() => {
  switchDataset("base");
});

describe("records: properties", () => {
  test("lists every property with occupancy, in-place rent and freshness computed from the records", async () => {
    const { status, body } = await get("/api/records/properties");
    expect(status).toBe(200);
    const codes = ds().tables.get("properties")!.rows.map((p) => p.code);
    expect(body.properties.map((p: { code: string }) => p.code)).toEqual(codes);
    const asOfMonth = ds().asOf.slice(0, 7);
    for (const p of body.properties) {
      const month = latestRollMonth(p.code);
      expect(p.occupancy.month).toBe(month);
      const rows = ds().tables.get(`rent_roll_${month}`)!.rows.filter((r) => r.property === p.code && /occupied|leased/i.test(String(r.status)));
      expect(p.annualBaseRent.value).toBe(money(rows.reduce((a, r) => a + cents(r.monthly_base_rent), 0n) * 12n));
      expect(typeof p.annualBaseRent.value).toBe("string");
      const kinds = p.freshness.issues.map((i: { kind: string; feed: string }) => `${i.kind}:${i.feed}`);
      expect(kinds.includes("stale:rent_roll")).toBe(month! < asOfMonth);
      expect(kinds.includes("missing:gl_detail")).toBe(latestGlMonth(p.code)! < asOfMonth);
    }
    // The base data has at least one stale rent roll and one missing close.
    expect(body.properties.some((p: { freshness: { issues: { feed: string }[] } }) => p.freshness.issues.some((i) => i.feed === "rent_roll"))).toBe(true);
    expect(body.properties.some((p: { freshness: { issues: { feed: string }[] } }) => p.freshness.issues.some((i) => i.feed === "gl_detail"))).toBe(true);
  });

  test("detail carries the rent roll, loans, documents and a 12-month occupancy series", async () => {
    const code = String(ds().tables.get("properties")!.rows[0]!.code);
    const { status, body } = await get(`/api/records/properties/${code}`);
    expect(status).toBe(200);
    expect(body.occupancySeries).toHaveLength(12);
    expect(body.occupancySeries.at(-1).month).toBe(ds().asOf.slice(0, 7));
    expect(body.rentRoll.length).toBe(ds().tables.get(`rent_roll_${latestRollMonth(code)}`)!.rows.filter((r) => r.property === code).length);
    expect(body.loans.every((l: { collateral: string[] }) => l.collateral.includes(code))).toBe(true);
    expect(body.documents.every((d: { related: string[] }) => d.related.includes(code))).toBe(true);
    const ids = new Set(body.evidence.map((e: { id: string }) => e.id));
    expect(body.rentRoll.every((r: { evidenceId: string }) => ids.has(r.evidenceId))).toBe(true);
    expect((await get("/api/records/properties/NOPE")).status).toBe(404);
  });
});

describe("records: loans", () => {
  test("balance per the balance sheet; maturity per executed documents with conflicts flagged", async () => {
    const { body } = await get("/api/records/loans");
    const bs = periodTables(ds(), "balance_sheet").at(-1)!;
    expect(body.loans.length).toBe(ds().boards.get("loan_master")!.items.length);
    for (const l of body.loans) {
      const rows = bs.rows.filter((r) => r.loan_ref === l.id);
      if (rows.length) expect(l.balance).toBe(money(rows.reduce((a, r) => a + cents(r.amount), 0n)));
      const disagree = new Set([l.maturity, l.trackerMaturity, l.accountingMaturity].filter(Boolean)).size > 1;
      expect(l.maturityConflict).toBe(disagree);
      if (disagree) expect(l.issues.some((i: { kind: string; text: string }) => i.kind === "conflict" && i.text.includes("maturity"))).toBe(true);
    }
    expect(body.loans.some((l: { maturityConflict: boolean }) => l.maturityConflict)).toBe(true);
  });

  test("detail: terms with a source per field, conflict badges and a sorted maturity timeline", async () => {
    const { body: list } = await get("/api/records/loans");
    const conflicted = list.loans.find((l: { maturityConflict: boolean }) => l.maturityConflict);
    const { status, body } = await get(`/api/records/loans/${conflicted.id}`);
    expect(status).toBe(200);
    const mat = body.terms.find((t: { field: string }) => t.field === "Maturity");
    expect(mat).toMatchObject({ value: conflicted.maturity, conflict: true });
    expect(body.terms.every((t: { system: string | null; value: string | null }) => t.value === null || t.system !== undefined)).toBe(true);
    const dates = body.timeline.map((e: { date: string }) => e.date);
    expect(dates).toEqual([...dates].sort());
    expect(body.timeline.some((e: { kind: string }) => e.kind === "maturity")).toBe(true);
    const ids = new Set(body.evidence.map((e: { id: string }) => e.id));
    for (const t of body.terms) for (const id of t.evidenceIds) expect(ids.has(id)).toBe(true);
    expect((await get("/api/records/loans/LN-99")).status).toBe(404);
  });
});

describe("records: tenants and leases", () => {
  test("family links come only from the tracker watchlist or executed documents, with evidence", async () => {
    const { body } = await get("/api/records/tenants");
    expect(body.tenants.length).toBe(ds().tables.get("tenants")!.rows.length);
    const watched = body.tenants.find((t: { watch: unknown }) => t.watch);
    const { body: detail } = await get(`/api/records/tenants/${watched.id}`);
    const ids = new Set(detail.evidence.map((e: { id: string }) => e.id));
    for (const l of detail.family.links) {
      expect(["tracker", "documents"]).toContain(l.system);
      expect(ids.has(l.evidenceId)).toBe(true);
    }
    expect(detail.family.members.map((m: { id: string }) => m.id)).toContain(watched.id);
    const arRows = periodTables(ds(), "ar_aging").at(-1)!.rows.filter((r) => r.tenant_id === watched.id);
    expect(detail.receivables.total).toBe(money(arRows.reduce((a, r) => a + cents(r.current_0_30) + cents(r.days_31_60) + cents(r.days_61_90) + cents(r.days_91_plus), 0n)));
  });

  test("leases filter by property", async () => {
    const code = String(ds().tables.get("properties")!.rows[0]!.code);
    const { body } = await get(`/api/records/leases?property=${code}`);
    expect(body.leases.length).toBe(ds().tables.get("leases")!.rows.filter((l) => l.property === code).length);
    expect(body.leases.every((l: { property: string }) => l.property === code)).toBe(true);
  });
});

describe("records: documents", () => {
  test("lists with filters; drafts are flagged; detail has front-matter, body and sections", async () => {
    const { body } = await get("/api/records/documents");
    expect(body.documents.length).toBe(ds().documents.length);
    const drafts = body.documents.filter((d: { status: string }) => d.status === "draft");
    expect(drafts.length).toBe(ds().documents.filter((d) => !d.executed).length);
    const { body: typed } = await get("/api/records/documents?type=loan_agreement");
    expect(typed.documents.every((d: { docType: string }) => d.docType === "loan_agreement")).toBe(true);
    const doc = ds().documents.find((d) => d.sections.length > 3)!;
    const { body: detail } = await get(`/api/records/documents/${doc.id}`);
    expect(detail.document.frontMatter.executed).toBe(doc.executed);
    expect(detail.document.body).toBe(doc.body);
    expect(detail.document.sections.map((s: { ref: string }) => s.ref)).toEqual(doc.sections.map((s) => s.ref));
    expect((await get("/api/records/documents/DOC-NOPE")).status).toBe(404);
  });
});

describe("sources", () => {
  test("per system: files, rows, freshness and the manifest's synthetic flag", async () => {
    const { body } = await get("/api/sources");
    expect(body.synthetic).toBe(true);
    expect(body.systems.map((s: { system: string }) => s.system)).toEqual(["accounting", "tracker", "documents"]);
    const acc = body.systems[0];
    expect(acc.fileCount).toBe(ds().tables.size);
    expect(acc.rows).toBe([...ds().tables.values()].reduce((a, t) => a + t.rows.length, 0));
    expect(acc.gaps.some((g: { kind: string }) => g.kind === "stale")).toBe(true);
    expect(acc.gaps.some((g: { kind: string; text: string }) => g.kind === "missing" && g.text.includes("close"))).toBe(true);
    expect(body.systems[1].exportedAt).toBeTruthy();
    expect(body.systems[2].drafts).toBe(ds().documents.filter((d) => !d.executed).length);
  });

  test("respects the active dataset variant", async () => {
    const variant = availableVariants().find((v) => v !== "base");
    if (!variant) return;
    switchDataset(variant);
    const { body } = await get("/api/sources");
    expect(body.variant).toBe(variant);
    const { body: loans } = await get("/api/records/loans");
    expect(loans.variant).toBe(variant);
    switchDataset("base");
  });
});

describe("records: evidence closure", () => {
  test("every evidence id a loan list cites is in the response", async () => {
    const { body } = await get("/api/records/loans");
    const ids = new Set(body.evidence.map((e: { id: string }) => e.id));
    for (const l of body.loans) {
      for (const id of l.evidenceIds) expect(ids.has(id)).toBe(true);
      for (const i of l.issues) for (const id of i.evidenceIds) expect(ids.has(id)).toBe(true);
    }
  });
});
