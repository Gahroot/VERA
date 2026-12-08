import { describe, expect, it } from "vitest";
import {
  FinancialLineItemDefinitionSchema,
  FinancialStatementRequestSchema,
  FinancialStatementResultSchema,
  PortfolioMonthCoverageSchema,
  PortfolioStatementPayloadSchema,
  PortfolioStatementRequestSchema,
  PortfolioStatementRowSchema,
  PropertyFinancialsAgentRequestSchema,
} from "./property-financials.js";

describe("property financial contracts", () => {
  it("accepts an account-tree component alongside account-code components", () => {
    const parsed = FinancialLineItemDefinitionSchema.parse({
      line_item_key: "tree_item",
      label: "Tree item",
      statement: "basis",
      description: "Sum of the accounts mapped to one tree node.",
      synonyms: ["alias one"],
      components: [{ account_tree: { tree_code: "t1", node_code: "N_1" }, sign: 1 }],
    });
    expect(parsed.components[0]).toEqual({
      account_tree: { tree_code: "t1", node_code: "N_1" },
      sign: 1,
    });
    expect(
      FinancialLineItemDefinitionSchema.parse({
        line_item_key: "code_item",
        label: "Code item",
        statement: "balance_sheet",
        description: "A chart node.",
        components: [{ account_code: "1000", sign: -1 }],
      }).synonyms,
    ).toEqual([]);
  });

  it("rejects a component that names both an account and a tree node", () => {
    const result = FinancialLineItemDefinitionSchema.safeParse({
      line_item_key: "mixed",
      label: "Mixed",
      statement: "basis",
      description: "Invalid.",
      components: [
        { account_code: "1", account_tree: { tree_code: "t", node_code: "n" }, sign: 1 },
      ],
    });
    expect(result.success).toBe(false);
  });

  it("makes the month optional and forbids a budget basis", () => {
    expect(
      FinancialStatementRequestSchema.safeParse({ property: "p", statement: "basis" }).success,
    ).toBe(true);
    expect(
      FinancialStatementRequestSchema.safeParse({
        property: "p",
        statement: "basis",
        scenario: "budget",
      }).success,
    ).toBe(false);
  });

  it("ignores a portfolio view sent with one property instead of refusing the read", () => {
    expect(
      PropertyFinancialsAgentRequestSchema.safeParse({
        property: "p",
        statement: "income_statement",
        view: "compact",
      }).success,
    ).toBe(true);
  });

  it("accepts a location qualifier only alongside a single property", () => {
    expect(
      PropertyFinancialsAgentRequestSchema.safeParse({
        property: "p",
        location: "somewhere",
        statement: "basis",
      }).success,
    ).toBe(true);
    expect(
      PropertyFinancialsAgentRequestSchema.safeParse({
        properties: ["p"],
        location: "somewhere",
        statement: "basis",
      }).success,
    ).toBe(false);
  });

  it("selects accounts by code on one property and compares actuals with budget", () => {
    const base = { property: "p1", statement: "income_statement" } as const;
    expect(
      FinancialStatementRequestSchema.safeParse({
        ...base,
        accounts: "5100,5110",
        compare: "budget",
      }).success,
    ).toBe(true);
    expect(FinancialStatementRequestSchema.safeParse({ ...base, accounts: "51 00" }).success).toBe(
      false,
    );
    expect(
      FinancialStatementRequestSchema.safeParse({
        property: "p1",
        statement: "basis",
        accounts: "5100",
      }).success,
    ).toBe(false);
    expect(
      FinancialStatementRequestSchema.safeParse({ ...base, scenario: "budget", compare: "budget" })
        .success,
    ).toBe(false);
    expect(
      PropertyFinancialsAgentRequestSchema.safeParse({
        portfolio: "all",
        statement: "income_statement",
        accounts: "5100",
      }).success,
    ).toBe(false);
    // A portfolio budget comparison is ranked; `rank_by` needs a comparison and a portfolio.
    expect(
      PropertyFinancialsAgentRequestSchema.safeParse({
        portfolio: "all",
        statement: "income_statement",
        compare: "budget",
        rank_by: "operating_expenses",
      }).success,
    ).toBe(true);
    const rankWithoutCompare = PropertyFinancialsAgentRequestSchema.safeParse({
      portfolio: "all",
      statement: "income_statement",
      rank_by: "net_operating_income",
    });
    expect(rankWithoutCompare.error?.issues.map(({ path }) => path)).toEqual([["rank_by"]]);
    expect(
      PropertyFinancialsAgentRequestSchema.safeParse({
        property: "p1",
        statement: "income_statement",
        compare: "budget",
        rank_by: "net_operating_income",
      }).success,
    ).toBe(false);
    expect(
      PortfolioStatementRequestSchema.safeParse({
        filter: { role: "asset_manager", name: "Charles" },
        statement: "income_statement",
        compare: "budget",
      }).success,
    ).toBe(true);
  });

  it("carries a row's Yardi property code, or null when none is known", () => {
    const row = {
      requested: "Houston",
      property: { entity_id: "00000000-0000-4000-8000-000000000001", display_name: "Galium" },
      outcome: "statement" as const,
      reason: null,
      currency: "USD",
      line_items: [],
    };
    expect(PortfolioStatementRowSchema.parse({ ...row, yardi_code: "galium" }).yardi_code).toBe(
      "galium",
    );
    expect(PortfolioStatementRowSchema.safeParse({ ...row, yardi_code: null }).success).toBe(true);
    expect(PortfolioStatementRowSchema.safeParse(row).success).toBe(true);
    expect(PortfolioStatementRowSchema.safeParse({ ...row, yardi_code: "" }).success).toBe(false);
  });

  it("carries a row's Yardi Active flag, type, ownership and no-postings lines", () => {
    const row = {
      requested: "Houston",
      property: { entity_id: "00000000-0000-4000-8000-000000000001", display_name: "Example Admin" },
      yardi_code: "trpadmin",
      yardi_active: false,
      property_type: "Office",
      ownership: "Owned",
      caveats: ["Inactive in Yardi", "No basis postings in Yardi for this property"],
      outcome: "statement" as const,
      reason: null,
      currency: "USD",
      line_items: [
        {
          line_item_key: "closing_basis",
          label: "Closing Basis",
          description: "Basis at closing.",
          amount: "0",
          has_postings: false,
        },
      ],
    };

    expect(PortfolioStatementRowSchema.parse(JSON.parse(JSON.stringify(row)))).toEqual(row);
    expect(PortfolioStatementRowSchema.safeParse({ ...row, yardi_active: null }).success).toBe(
      true,
    );
    expect(PortfolioStatementRowSchema.safeParse({ ...row, yardi_active: "No" }).success).toBe(
      false,
    );
    expect(
      PortfolioStatementRowSchema.safeParse({
        ...row,
        line_items: [{ ...row.line_items[0], has_postings: "no" }],
      }).success,
    ).toBe(false);
  });

  it("round-trips each row's month, closed state and missing months", () => {
    const statement = {
      requested: "Houston",
      property: { entity_id: "00000000-0000-4000-8000-000000000001", display_name: "Galium" },
      outcome: "statement" as const,
      reason: null,
      currency: "USD",
      line_items: [],
      period: { start_month: "2026-04", end_month: "2026-04" },
      last_closed_month: "2026-03",
      month_closed: false,
    };
    const incomplete = {
      requested: "Annex",
      property: null,
      outcome: "ledger_incomplete" as const,
      reason: "months_missing",
      currency: null,
      line_items: [],
      missing_months: ["2026-04"],
      latest_reported_month: "2023-07",
    };
    const noLedger = {
      ...incomplete,
      reason: "no_ledger",
      missing_months: [],
      latest_reported_month: null,
    };

    for (const row of [statement, incomplete, noLedger]) {
      expect(PortfolioStatementRowSchema.parse(JSON.parse(JSON.stringify(row)))).toEqual(row);
    }
    expect(
      PortfolioStatementRowSchema.safeParse({ ...statement, period: { end_month: "April" } })
        .success,
    ).toBe(false);
    expect(PortfolioStatementRowSchema.safeParse({ ...statement, closed: true }).success).toBe(
      false,
    );
    expect(
      FinancialStatementResultSchema.safeParse({
        outcome: "ledger_incomplete",
        reason: "no_ledger",
        missing_months: [],
        latest_reported_month: null,
      }).success,
    ).toBe(true);
  });

  it("selects a portfolio by role or by location, never both shapes at once", () => {
    const base = { statement: "basis" as const };
    expect(
      PortfolioStatementRequestSchema.safeParse({ ...base, filter: { location: "somewhere" } })
        .success,
    ).toBe(true);
    expect(
      PortfolioStatementRequestSchema.safeParse({
        ...base,
        filter: { role: "asset_manager", name: "someone" },
      }).success,
    ).toBe(true);
    expect(
      PortfolioStatementRequestSchema.safeParse({
        ...base,
        filter: { location: "somewhere", role: "asset_manager", name: "someone" },
      }).success,
    ).toBe(false);
  });

  it("selects the whole portfolio as exactly one selection, and pages it", () => {
    const base = { statement: "income_statement" as const };
    expect(PortfolioStatementRequestSchema.safeParse({ ...base, portfolio: "all" }).success).toBe(
      true,
    );
    expect(
      PortfolioStatementRequestSchema.safeParse({ ...base, portfolio: "all", page: 3 }).success,
    ).toBe(true);
    expect(PortfolioStatementRequestSchema.safeParse({ ...base, portfolio: "some" }).success).toBe(
      false,
    );
    for (const other of [
      { properties: ["A"] },
      { loan: "L-1" },
      { filter: { location: "somewhere" } },
    ]) {
      expect(
        PortfolioStatementRequestSchema.safeParse({ ...base, portfolio: "all", ...other }).success,
      ).toBe(false);
    }
    expect(PortfolioStatementRequestSchema.safeParse(base).success).toBe(false);
    expect(
      PropertyFinancialsAgentRequestSchema.safeParse({ ...base, portfolio: "all" }).success,
    ).toBe(true);
    expect(
      PropertyFinancialsAgentRequestSchema.safeParse({ ...base, portfolio: "all", property: "A" })
        .success,
    ).toBe(false);
  });

  it("carries a shared default month and rows missing it", () => {
    const row = {
      requested: "Annex",
      property: null,
      outcome: "ledger_incomplete" as const,
      reason: "months_missing",
      currency: null,
      line_items: [],
      missing_months: ["2026-04"],
      latest_reported_month: "2026-02",
      missing_month: true,
    };
    expect(PortfolioStatementRowSchema.parse(row)).toEqual(row);
    expect(PortfolioStatementRowSchema.safeParse({ ...row, missing_month: "yes" }).success).toBe(
      false,
    );
    expect(
      PortfolioStatementRowSchema.safeParse({ ...row, missing_reason: "ledger_starts_later" })
        .success,
    ).toBe(true);
    expect(PortfolioStatementRowSchema.safeParse({ ...row, missing_reason: "late" }).success).toBe(
      false,
    );
  });

  it("accepts the per-property closed basis only for a selection with no month", () => {
    const base = { statement: "balance_sheet" as const, month_basis: "latest_closed_per_property" };
    expect(PortfolioStatementRequestSchema.safeParse({ ...base, portfolio: "all" }).success).toBe(
      true,
    );
    expect(
      PortfolioStatementRequestSchema.safeParse({ ...base, portfolio: "all", month: "2026-01" })
        .success,
    ).toBe(false);
    expect(
      PortfolioStatementRequestSchema.safeParse({ ...base, properties: ["A", "B"] }).success,
    ).toBe(false);
    expect(PropertyFinancialsAgentRequestSchema.safeParse({ ...base, property: "A" }).success).toBe(
      false,
    );
  });

  it("bounds month coverage and rejects negative counts", () => {
    const month = {
      month: "2026-01",
      reported: 2,
      closed: 1,
      ledger_starts_later: 0,
      not_yet_reported: 1,
    };
    const coverage = { months: [month], of: 3, no_ledger: 0, with_ledger: 3, withheld: 1 };
    expect(PortfolioMonthCoverageSchema.parse(coverage)).toEqual(coverage);
    expect(
      PortfolioMonthCoverageSchema.safeParse({ ...coverage, months: [{ ...month, closed: -1 }] })
        .success,
    ).toBe(false);
  });
});

describe("portfolio covered subtotal", () => {
  const payload = {
    statement: "balance_sheet",
    scenario: "actual",
    book: "Accrual",
    period: { start_month: "2026-01", end_month: "2026-06" },
    rows: [],
    totals: null,
    withheld: 0,
    truncated: false,
    matched_count: 3,
    matched_count_capped: false,
    page: 1,
    page_size: 50,
    next_page: null,
    caveats: [],
  };
  const covered = {
    line_items: [
      {
        line_item_key: "total_assets",
        label: "Total assets",
        description: "All assets.",
        amount: "10.00",
      },
    ],
    property_count: 2,
    excluded_count: 1,
    excluded_reasons: [{ reason: "conflicting_cells", count: 1 }],
  };

  it("accepts an optional covered_totals and rejects malformed ones", () => {
    expect(PortfolioStatementPayloadSchema.safeParse(payload).success).toBe(true);
    expect(
      PortfolioStatementPayloadSchema.safeParse({ ...payload, covered_totals: covered }).success,
    ).toBe(true);
    for (const bad of [
      { ...covered, property_count: 0 },
      { ...covered, excluded_reasons: [{ reason: "", count: 1 }] },
      { ...covered, excluded_reasons: [{ reason: "x", count: 0 }] },
      { ...covered, extra: true },
    ]) {
      expect(
        PortfolioStatementPayloadSchema.safeParse({ ...payload, covered_totals: bad }).success,
      ).toBe(false);
    }
  });
});

describe("compare_month prior_year", () => {
  it("needs no month for prior_year but still needs one for an explicit earlier month", () => {
    const base = { portfolio: "all", statement: "income_statement", period: "month" } as const;
    expect(
      PortfolioStatementRequestSchema.safeParse({ ...base, compare_month: "prior_year" }).success,
    ).toBe(true);
    expect(
      PortfolioStatementRequestSchema.safeParse({ ...base, compare_month: "2025-08" }).success,
    ).toBe(false);
  });
});
