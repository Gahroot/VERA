import { z } from "zod";
import { DecimalStringSchema, InstantSchema, NonEmptyKeySchema, UuidSchema } from "./common.js";
import { createQueryEnvelopeSchema } from "./query.js";
import { SourceGapMarkerSchema } from "./source-gap.js";

/**
 * Property financial statements computed from the governed Yardi general ledger
 * (`property.gl_amount`).
 *
 * A ledger cell is one property's amount in one account, book, month and amount type. A statement
 * rolls cells up the chart of accounts, so each line is traceable to the cells beneath it, and
 * governed line items (total assets, NOI, book basis) are declared in a checked-in catalog rather
 * than inferred from account names.
 *
 * `basis` is a balance-sheet read (month-end cumulative actual) that returns only the basis line
 * items, each the sum of the ledger accounts Yardi maps to a node of a reporting account tree.
 */

export const FINANCIAL_STATEMENT_KINDS = ["balance_sheet", "income_statement", "basis"] as const;
export const FinancialStatementKindSchema = z.enum(FINANCIAL_STATEMENT_KINDS);
export type FinancialStatementKind = z.infer<typeof FinancialStatementKindSchema>;

/** How many months an income statement covers, ending at the requested month. */
/** `quarter`: the three months ending at `month` (Q3 = `month` September). */
export const FinancialIncomePeriodSchema = z.enum(["month", "quarter", "ytd", "trailing_12"]);
export type FinancialIncomePeriod = z.infer<typeof FinancialIncomePeriodSchema>;

export const FinancialScenarioSchema = z.enum(["actual", "budget"]);
export type FinancialScenario = z.infer<typeof FinancialScenarioSchema>;

/** `accounts` adds every posting account beneath the totals. */
export const FinancialStatementDetailSchema = z.enum(["summary", "accounts"]);
export type FinancialStatementDetail = z.infer<typeof FinancialStatementDetailSchema>;

/** A calendar month, `YYYY-MM`. */
export const FinancialMonthSchema = z
  .string()
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/u, "expected a calendar month as YYYY-MM");

/** A place a property is in: a city, state, postal code or market, as the source records it. */
export const PropertyLocationSchema = z
  .string()
  .trim()
  .min(2)
  .max(120)
  .describe("A city, state, ZIP/postal code or market the property is in.");

/** At most this many accounts in one `accounts` selection. */
export const MAX_SELECTED_ACCOUNTS = 20;

const ACCOUNT_CODE_PATTERN = "[0-9A-Za-z-]{1,32}";

/** Comma-separated ledger account codes; a query-string-friendly list of up to 20. */
export const FinancialAccountCodesSchema = z
  .string()
  .trim()
  .regex(
    new RegExp(
      `^${ACCOUNT_CODE_PATTERN}(,${ACCOUNT_CODE_PATTERN}){0,${MAX_SELECTED_ACCOUNTS - 1}}$`,
      "u",
    ),
    `expected up to ${MAX_SELECTED_ACCOUNTS} comma-separated account codes`,
  );

/** The distinct codes of an `accounts` selection, in the order given. */
export function parseFinancialAccountCodes(accounts: string): readonly string[] {
  return [...new Set(accounts.split(","))];
}

const FinancialStatementQueryShape = {
  property: z.string().trim().min(1).max(200).describe("Name, code, id or list."),
  location: PropertyLocationSchema.optional().describe(
    "Narrows `property` to a city, state, ZIP or market.",
  ),
  statement: FinancialStatementKindSchema,
  month: FinancialMonthSchema.optional().describe(
    "End month YYYY-MM (balance sheet: month end); set when named (Jan-Sep: -09). " +
      "Else latest, stated.",
  ),
  period: FinancialIncomePeriodSchema.default("ytd").describe(
    "Income span ending at `month` (ytd: Jan on; quarter: 3 months, Q3 = YYYY-09); not for " +
      "a balance sheet or basis. One month: `month`, never `monthly_average`.",
  ),
  scenario: FinancialScenarioSchema.default("actual").describe(
    "`budget` is available for income statements only.",
  ),
  book: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .default("Accrual")
    .describe("Accounting book name, e.g. Accrual or Cash."),
  detail: FinancialStatementDetailSchema.default("summary"),
  accounts: FinancialAccountCodesSchema.optional().describe(
    "Account codes, comma-separated (5100,5110): `lines` lists exactly these, zero included, " +
      "not the chart. Not for a basis.",
  ),
  compare: z
    .literal("budget")
    .optional()
    .describe(
      "Income statement actuals only: adds `account_variances` (actual, budget, actual minus " +
        "budget) for every returned line, read from the same months.",
    ),
} as const;

function refineFinancialStatement(
  query: {
    readonly statement: FinancialStatementKind;
    readonly scenario: FinancialScenario;
    readonly accounts?: string | undefined;
    readonly compare?: "budget" | undefined;
  },
  context: z.RefinementCtx,
): void {
  if (query.statement === "basis" && query.accounts !== undefined) {
    context.addIssue({
      code: "custom",
      message:
        "a basis is its line items; select `accounts` on a balance sheet or income statement",
      path: ["accounts"],
    });
  }
  if (
    query.compare !== undefined &&
    (query.statement !== "income_statement" || query.scenario !== "actual")
  ) {
    context.addIssue({
      code: "custom",
      message: "`compare: budget` compares an income statement's actuals with its budget",
      path: ["compare"],
    });
  }
  if (query.statement !== "income_statement" && query.scenario === "budget") {
    context.addIssue({
      code: "custom",
      message: "a balance sheet or basis is only available for actual results",
      path: ["scenario"],
    });
  }
}

export const FinancialStatementQuerySchema = z
  .object({ ...FinancialStatementQueryShape, known_at: InstantSchema })
  .strict()
  .superRefine(refineFinancialStatement);
export type FinancialStatementQuery = z.infer<typeof FinancialStatementQuerySchema>;

/** The shape callers send: time coordinates default to the request instant. */
export const FinancialStatementRequestSchema = z
  .object({ ...FinancialStatementQueryShape, known_at: InstantSchema.optional() })
  .strict()
  .superRefine(refineFinancialStatement);
export type FinancialStatementRequest = z.input<typeof FinancialStatementRequestSchema>;

/** Agent tool arguments: the turn binds the knowledge time, so a model can never choose it. */
export const FinancialStatementAgentRequestSchema = z
  .object(FinancialStatementQueryShape)
  .strict()
  .superRefine(refineFinancialStatement);

/** At most this many properties in one portfolio statement: one page of a larger selection. */
export const MAX_PORTFOLIO_PROPERTIES = 50;

/**
 * A compact portfolio page holds up to this many properties, so a whole portfolio (about 200
 * properties) is answered in one call; a full view stays at `MAX_PORTFOLIO_PROPERTIES`.
 */
export const MAX_COMPACT_PORTFOLIO_PROPERTIES = 250;

/** A compact answer's `line_items` filter names at most this many line items. */
export const MAX_COMPACT_LINE_ITEMS = 12;

/** A selection is counted and paged up to this many matches; beyond it the count is a floor. */
export const MAX_PORTFOLIO_MATCHES = 2000;

/** The last page a selection can be paged to (`MAX_PORTFOLIO_MATCHES / MAX_PORTFOLIO_PROPERTIES`). */
export const MAX_PORTFOLIO_PAGE = MAX_PORTFOLIO_MATCHES / MAX_PORTFOLIO_PROPERTIES;

/** The Monday people columns a portfolio can be selected by. */
/** Monday Property List people roles (`MONDAY_PERSON_ROLES` in `@vera/domain`). */
export const PropertyRoleSchema = z.enum([
  "asset_manager",
  "property_manager",
  "portfolio_manager",
  "analyst",
  "accountant",
  "principal",
]);
export type PropertyRole = z.infer<typeof PropertyRoleSchema>;

const {
  property: _property,
  location: _location,
  accounts: _accounts,
  compare: _compare,
  ...PortfolioStatementShape
} = FinancialStatementQueryShape;

/** Income statement line items a portfolio budget comparison can rank properties by. */
export const PortfolioRankLineItemSchema = z.enum([
  "net_operating_income",
  "total_revenue",
  "operating_expenses",
  "net_income",
]);
export type PortfolioRankLineItem = z.infer<typeof PortfolioRankLineItemSchema>;

/** A portfolio budget comparison: every row gets `budget_variance`, and rows are ranked. */
const PortfolioCompareShape = {
  compare: z.literal("budget").optional().describe("Vs budget, worst first by `rank_by`."),
  rank_by: PortfolioRankLineItemSchema.optional(),
  compare_month: z
    .union([FinancialMonthSchema, z.literal("prior_year")])
    .optional()
    .describe(
      "Earlier YYYY-MM (with `month`) or `prior_year`: `month_comparison` `change`, movers by `rank_by`.",
    ),
} as const;

/** Most properties `month_comparison.movers` lists, largest absolute change first. */
export const MAX_PORTFOLIO_MONTH_MOVERS = 10;

/** A month-over-month comparison reads two months of one shared-month selection. */
function refinePortfolioCompareMonth(
  query: {
    readonly month?: string | undefined;
    readonly compare_month?: string | undefined;
    readonly compare?: "budget" | undefined;
    readonly month_basis?: PortfolioMonthBasis | undefined;
  },
  context: z.RefinementCtx,
): void {
  if (query.compare_month === undefined) return;
  const message =
    query.month === undefined && query.compare_month !== "prior_year"
      ? '`compare_month` compares with `month`; give `month` too, or use `compare_month: "prior_year"`'
      : query.month === query.compare_month
        ? "`compare_month` must differ from `month`"
        : query.compare !== undefined
          ? '`compare_month` and `compare: "budget"` are separate questions; ask one'
          : query.month_basis === "latest_closed_per_property"
            ? "`compare_month` needs one shared `month`, not `latest_closed_per_property`"
            : undefined;
  if (message !== undefined) {
    context.addIssue({ code: "custom", message, path: ["compare_month"] });
  }
}

/**
 * Select the properties a person holds a role on: by `person_entity_id` (from a person lookup), or
 * by `name` (first name, full name or Monday user id), which is resolved to one person first.
 */
export const PortfolioRoleFilterSchema = z
  .object({
    role: PropertyRoleSchema,
    name: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .optional()
      .describe("First name, full name or Monday user id."),
    person_entity_id: UuidSchema.optional().describe("The person's canonical id, when known."),
  })
  .strict()
  .refine((filter) => filter.name !== undefined || filter.person_entity_id !== undefined, {
    message: "A role filter names the person by `name` or `person_entity_id`.",
  });
/**
 * Which recorded place a location filter matches. `any` (the default) matches a city, state, ZIP or
 * market; `city` only where the property's address is (city, ZIP or state), never a market tag;
 * `market` only the market tag: the Monday Property List's Market column, which can be a metro area
 * wider than the city. Yardi's "Location" attribute is a managing office and is never a market.
 */
export const PropertyLocationBasisSchema = z
  .enum(["any", "city", "market"])
  .describe("`market`: Monday metro tag; `city`: a named city; `any` (default): either.");
export type PropertyLocationBasis = z.infer<typeof PropertyLocationBasisSchema>;

/** Select the properties in a city, state, postal code or market. */
export const PortfolioLocationFilterSchema = z
  .object({
    location: PropertyLocationSchema,
    location_basis: PropertyLocationBasisSchema.optional(),
  })
  .strict();
/**
 * Select the properties of one asset class or board property type on the Monday Property List
 * ("Industrial", "Retail", or a type such as "Yard" or "IOS"), matched case-insensitively.
 */
export const PortfolioAssetClassFilterSchema = z
  .object({ asset_class: z.string().trim().min(1).max(100) })
  .strict();
export const PortfolioFilterSchema = z.union([
  PortfolioRoleFilterSchema,
  PortfolioLocationFilterSchema,
  PortfolioAssetClassFilterSchema,
]);
export type PortfolioFilter = z.infer<typeof PortfolioFilterSchema>;

/** Select every property in the portfolio: each property with a Yardi code, hidden ones counted. */
export const WholePortfolioSchema = z
  .literal("all")
  .describe(
    "Every property with a Yardi code; no `month`: one shared month. Ledger count: `month_coverage.with_ledger`.",
  );

/**
 * Which month each property of a portfolio is read at when no `month` is given. `shared_month`
 * (the default) reads every property at one month so rows and the total share a period;
 * `latest_closed_per_property` reads each property at its own latest Yardi closed period, so rows
 * have different months and no total is given.
 */
export const PortfolioMonthBasisSchema = z.enum(["shared_month", "latest_closed_per_property"]);
export type PortfolioMonthBasis = z.infer<typeof PortfolioMonthBasisSchema>;

/**
 * How a portfolio answer is shaped. `full` (the API default) returns every row's line items with
 * descriptions, variances with account drivers, balance checks and matched places. `compact`
 * (the agent tools' default) returns the same totals, ranking and paging with one slim row per
 * property and the worst budget exceptions, so a whole-portfolio review fits one tool response;
 * one asset's detail is then read with `property`.
 */
export const PortfolioViewSchema = z.enum(["full", "compact"]);
export type PortfolioView = z.infer<typeof PortfolioViewSchema>;

/** At most this many ranked budget exceptions are listed at the top of a compact answer. */
export const MAX_PORTFOLIO_TOP_EXCEPTIONS = 10;

/** A compact portfolio answer cites at most this many passages, worst exceptions first. */
export const MAX_COMPACT_PORTFOLIO_CITATIONS = 12;

const PortfolioSelectionShape = {
  /** Agents default `compact`; ignored with `property` (one asset is always full). */
  view: PortfolioViewSchema.optional(),
  /** Compact view only: keep just these line item keys in rows and totals. */
  line_items: z.array(NonEmptyKeySchema).min(1).max(MAX_COMPACT_LINE_ITEMS).optional(),
  portfolio: WholePortfolioSchema.optional(),
  month_basis: PortfolioMonthBasisSchema.optional().describe(
    "No `month`: `shared_month` (default) or `latest_closed_per_property` (own months, no " +
      "total). Not with `month`/`properties`.",
  ),
  properties: z
    .array(z.string().trim().min(1).max(200))
    .min(1)
    .max(MAX_PORTFOLIO_PROPERTIES)
    .optional()
    .describe("Names, Yardi codes or canonical ids, up to 50."),
  filter: PortfolioFilterSchema.optional().describe(
    "`{ role, name|person_entity_id }`: a person's; `{ location }`: city, state, ZIP, market; `{ asset_class }`: Industrial, Yard..",
  ),
  loan: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .optional()
    .describe("Properties securing a loan: name, loan number or canonical id."),
  page: z
    .number()
    .int()
    .min(1)
    .max(MAX_PORTFOLIO_PAGE)
    .optional()
    .describe("1-based page: 50 (250 compact), by name; pass `next_page`."),
} as const;

function refinePortfolioStatement(
  query: {
    readonly statement: FinancialStatementKind;
    readonly scenario: FinancialScenario;
    readonly properties?: readonly string[] | undefined;
    readonly filter?: unknown;
    readonly loan?: string | undefined;
    readonly portfolio?: "all" | undefined;
    readonly month?: string | undefined;
    readonly month_basis?: PortfolioMonthBasis | undefined;
    readonly compare?: "budget" | undefined;
    readonly compare_month?: string | undefined;
    readonly rank_by?: PortfolioRankLineItem | undefined;
  },
  context: z.RefinementCtx,
): void {
  refineFinancialStatement(query, context);
  refinePortfolioMonthBasis(query, context);
  refinePortfolioRank(query, context);
  refinePortfolioCompareMonth(query, context);
  const selections = [query.portfolio, query.properties, query.filter, query.loan].filter(
    (selection) => selection !== undefined,
  );
  if (selections.length !== 1) {
    context.addIssue({
      code: "custom",
      message: "give exactly one of `portfolio`, `properties`, `filter` or `loan`",
      path: ["properties"],
    });
  }
  refinePortfolioPage(query, context);
}

/** Ranking orders a budget comparison's rows by variance; without one there is nothing to rank. */
function refinePortfolioRank(
  query: {
    readonly compare?: "budget" | undefined;
    readonly compare_month?: string | undefined;
    readonly rank_by?: PortfolioRankLineItem | undefined;
  },
  context: z.RefinementCtx,
): void {
  if (
    query.rank_by !== undefined &&
    query.compare === undefined &&
    query.compare_month === undefined
  ) {
    context.addIssue({
      code: "custom",
      message: '`rank_by` ranks a comparison; add `compare: "budget"` or `compare_month`',
      path: ["rank_by"],
    });
  }
}

/** A per-property month replaces the shared month; it needs a selection read by canonical id. */
function refinePortfolioMonthBasis(
  query: {
    readonly month?: string | undefined;
    readonly month_basis?: PortfolioMonthBasis | undefined;
    readonly properties?: readonly string[] | undefined;
  },
  context: z.RefinementCtx,
): void {
  if (query.month_basis !== "latest_closed_per_property") return;
  if (query.month !== undefined) {
    context.addIssue({
      code: "custom",
      message: "`latest_closed_per_property` picks each property's month; omit `month`",
      path: ["month_basis"],
    });
  }
  if (query.properties !== undefined) {
    context.addIssue({
      code: "custom",
      message: "`latest_closed_per_property` reads a `portfolio`, `filter` or `loan` selection",
      path: ["month_basis"],
    });
  }
}

/** A listed selection is one page already; only `filter` and `loan` selections page. */
function refinePortfolioPage(
  query: {
    readonly properties?: readonly string[] | undefined;
    readonly page?: number | undefined;
  },
  context: z.RefinementCtx,
): void {
  if (query.page !== undefined && query.page > 1 && query.properties !== undefined) {
    context.addIssue({
      code: "custom",
      message: "`page` pages a `filter` or `loan` selection; `properties` is one page",
      path: ["page"],
    });
  }
}

export const PortfolioStatementQuerySchema = z
  .object({
    ...PortfolioStatementShape,
    ...PortfolioCompareShape,
    ...PortfolioSelectionShape,
    known_at: InstantSchema,
  })
  .strict()
  .superRefine(refinePortfolioStatement);
export type PortfolioStatementQuery = z.infer<typeof PortfolioStatementQuerySchema>;

export const PortfolioStatementRequestSchema = z
  .object({
    ...PortfolioStatementShape,
    ...PortfolioCompareShape,
    ...PortfolioSelectionShape,
    known_at: InstantSchema.optional(),
  })
  .strict()
  .superRefine(refinePortfolioStatement);
export type PortfolioStatementRequest = z.input<typeof PortfolioStatementRequestSchema>;

/**
 * The agent's `property_financials` arguments: exactly one of `property` (one statement, optionally
 * narrowed by `location`), `portfolio: "all"` (every property), `properties` (up to 50), `filter` (a person's properties, or a place's)
 * or `loan` (the properties securing a loan). The turn binds the knowledge time.
 */
export const PropertyFinancialsAgentRequestSchema = z
  .object({
    ...PortfolioStatementShape,
    property: FinancialStatementQueryShape.property.optional(),
    location: FinancialStatementQueryShape.location,
    accounts: FinancialStatementQueryShape.accounts,
    ...PortfolioCompareShape,
    ...PortfolioSelectionShape,
  })
  .strict()
  .superRefine((query, context) => {
    refineFinancialStatement(query, context);
    refinePortfolioRank(query, context);
    refinePortfolioCompareMonth(query, context);
    if (query.compare_month !== undefined && query.property !== undefined) {
      context.addIssue({
        code: "custom",
        message: "`compare_month` compares a portfolio selection; for one property ask each month",
        path: ["compare_month"],
      });
    }
    if (query.accounts !== undefined && query.property === undefined) {
      context.addIssue({
        code: "custom",
        message:
          "`accounts` needs one `property`; for several properties use `compare` or line items",
        path: ["accounts"],
      });
    }
    if (query.rank_by !== undefined && query.property !== undefined) {
      context.addIssue({
        code: "custom",
        message: "`rank_by` ranks a portfolio selection, not one `property`",
        path: ["rank_by"],
      });
    }
    const selections = [
      query.property,
      query.portfolio,
      query.properties,
      query.filter,
      query.loan,
    ].filter((selection) => selection !== undefined);
    if (selections.length !== 1) {
      context.addIssue({
        code: "custom",
        message: "give exactly one of `property`, `portfolio`, `properties`, `filter` or `loan`",
        path: ["property"],
      });
    }
    if (query.location !== undefined && query.property === undefined) {
      context.addIssue({
        code: "custom",
        message: "`location` narrows `property`; for a whole place use `filter: { location }`",
        path: ["location"],
      });
    }
    if (query.month_basis !== undefined && query.property !== undefined) {
      context.addIssue({
        code: "custom",
        message: "`month_basis` applies to a portfolio selection, not one `property`",
        path: ["month_basis"],
      });
    }
    refinePortfolioMonthBasis(query, context);
    if (query.page !== undefined && query.property !== undefined) {
      context.addIssue({
        code: "custom",
        message: "`page` pages a `filter` or `loan` selection, not one `property`",
        path: ["page"],
      });
    }
    refinePortfolioPage(query, context);
  });
export type PropertyFinancialsAgentRequest = z.infer<typeof PropertyFinancialsAgentRequestSchema>;

const LineItemSignSchema = z.union([z.literal(1), z.literal(-1)]);

/** A chart-of-accounts node, identified by account code. */
export const FinancialAccountComponentSchema = z
  .object({
    account_code: z.string().regex(/^[0-9A-Za-z-]{1,32}$/u),
    sign: LineItemSignSchema,
  })
  .strict();

/**
 * A node of a Yardi reporting account tree (e.g. tree `ydc`, node `CLBASIS`): the sum of the
 * posting accounts Yardi maps to that node, read from ingested mapping data at query time. Like
 * the business's Power BI measures, raw ledger amounts are summed without normal-balance
 * presentation and the node's `Negate` flag is always honoured.
 */
export const FinancialAccountTreeComponentSchema = z
  .object({
    account_tree: z
      .object({
        tree_code: z.string().regex(/^[0-9A-Za-z_-]{1,32}$/u),
        node_code: z.string().regex(/^[0-9A-Za-z_-]{1,32}$/u),
      })
      .strict(),
    sign: LineItemSignSchema,
  })
  .strict();

export const FinancialLineItemComponentSchema = z.union([
  FinancialAccountComponentSchema,
  FinancialAccountTreeComponentSchema,
]);
export type FinancialLineItemComponent = z.infer<typeof FinancialLineItemComponentSchema>;

/** One governed line item: a signed sum of chart-of-account or account-tree nodes. */
export const FinancialLineItemDefinitionSchema = z
  .object({
    line_item_key: NonEmptyKeySchema,
    label: z.string().min(1).max(120),
    statement: FinancialStatementKindSchema,
    description: z.string().min(1).max(500),
    /** Words people use for this item; surfaced to the agent from data, never from prompts. */
    synonyms: z.array(z.string().trim().min(1).max(60)).max(16).default([]),
    components: z.array(FinancialLineItemComponentSchema).min(1).max(16),
  })
  .strict();
export type FinancialLineItemDefinition = z.infer<typeof FinancialLineItemDefinitionSchema>;

/**
 * The words people use for the basis line items of the governed catalog
 * (`catalog/financial-statements/yardi-line-items.v1.json`), so tool descriptions route them
 * without prompt literals. A contract test keeps this equal to the catalog's `synonyms`.
 */
export const BASIS_LINE_ITEM_VOCABULARY = Object.freeze({
  closing_basis: Object.freeze({
    label: "Closing Basis",
    synonyms: Object.freeze([
      "basis",
      "cost basis",
      "all-in basis",
      "acquisition basis",
      "what we're in for",
    ]),
  }),
  current_basis: Object.freeze({
    label: "Current Basis",
    synonyms: Object.freeze([
      "basis",
      "cost basis",
      "all-in basis",
      "basis to date",
      "what we're in for",
    ]),
  }),
} as const);

export const FinancialLineItemCatalogSchema = z
  .object({
    catalog_key: NonEmptyKeySchema,
    version: z.string().regex(/^\d+\.\d+\.\d+$/u),
    chart_of_accounts: z.string().min(1).max(120),
    description: z.string().min(1).max(1000),
    line_items: z.array(FinancialLineItemDefinitionSchema).min(1).max(64),
    /**
     * The balance-sheet account that carries current-year earnings. When a month's ledger has no
     * posted cell for it, the balance sheet derives it as the year-to-date net of the
     * income-statement accounts (Yardi's `Cumulative Actual`, which restarts each fiscal year), so a
     * ledger that books earnings only at year end still balances. A posted cell always wins.
     */
    current_year_earnings: z
      .object({
        account_code: z.string().min(1).max(32),
        description: z.string().min(1).max(500),
      })
      .strict()
      .optional(),
  })
  .strict()
  .superRefine((catalog, context) => {
    const keys = catalog.line_items.map((item) => item.line_item_key);
    if (new Set(keys).size !== keys.length) {
      context.addIssue({ code: "custom", message: "line item keys must be unique" });
    }
  });
export type FinancialLineItemCatalog = z.infer<typeof FinancialLineItemCatalogSchema>;

export const FinancialStatementLineSchema = z
  .object({
    account_code: z.string().min(1).max(32),
    label: z.string().min(1).max(200),
    kind: z.enum(["total", "account"]),
    /** Depth beneath the statement's top total; posting accounts sit one below their total. */
    level: z.number().int().min(0).max(32),
    /** Presented in the account's normal balance: a credit-normal liability shows positive. */
    amount: DecimalStringSchema,
    normal_balance: z.enum(["debit", "credit"]),
    /** A debit-normal line (an expense) whose amount is negative: a net credit, never spend. */
    net_credit: z.literal(true).optional(),
    /** A credit-normal line whose amount is negative: a net debit. */
    net_debit: z.literal(true).optional(),
    /**
     * Posting accounts only: 1-based rank by absolute amount (largest first) within its section,
     * the run of accounts between two totals; accounts in a section are listed in rank order.
     */
    rank: z.number().int().positive().optional(),
    /**
     * Posting accounts only: 1-based rank by absolute amount across every section among accounts
     * of the same normal balance (debit: expenses), so "largest expense lines" spans sections.
     */
    statement_rank: z.number().int().positive().optional(),
  })
  .strict();
export type FinancialStatementLine = z.infer<typeof FinancialStatementLineSchema>;

/** One account's actual against budget for the same months, both in its normal balance. */
export const FinancialAccountVarianceSchema = z
  .object({
    account_code: z.string().min(1).max(32),
    label: z.string().min(1).max(200),
    kind: z.enum(["total", "account"]),
    actual: DecimalStringSchema,
    budget: DecimalStringSchema,
    /** `actual` minus `budget`. */
    variance: DecimalStringSchema,
  })
  .strict();
export type FinancialAccountVariance = z.infer<typeof FinancialAccountVarianceSchema>;

/** One posting account's actual against budget, beneath a line item's account node. */
export const FinancialVarianceDriverSchema = z
  .object({
    account_code: z.string().min(1).max(32),
    label: z.string().min(1).max(200),
    actual: DecimalStringSchema,
    budget: DecimalStringSchema,
    variance: DecimalStringSchema,
    /** Credit-normal accounts are favourable above budget, debit-normal ones below it. */
    favourable: z.boolean(),
  })
  .strict();
export type FinancialVarianceDriver = z.infer<typeof FinancialVarianceDriverSchema>;

/** At most this many account drivers per line item variance. */
export const MAX_VARIANCE_DRIVERS = 3;

/**
 * A governed line item's actual against budget for the same months. `favourable` reads the line
 * item's sign in the catalog: credit-normal items (revenue, NOI, net income) are favourable above
 * budget and debit-normal ones (expenses) below it; null when the variance is zero.
 */
export const FinancialLineItemVarianceSchema = z
  .object({
    line_item_key: NonEmptyKeySchema,
    label: z.string().min(1).max(120),
    actual: DecimalStringSchema,
    budget: DecimalStringSchema,
    /** `actual` minus `budget`. */
    variance: DecimalStringSchema,
    /** `variance` over the budget's magnitude, in percent to one place; null for a zero budget. */
    variance_pct: DecimalStringSchema.nullable(),
    favourable: z.boolean().nullable(),
    /** The posting accounts beneath the item with the largest variances (`detail: "accounts"`). */
    drivers: z.array(FinancialVarianceDriverSchema).max(MAX_VARIANCE_DRIVERS),
  })
  .strict();
export type FinancialLineItemVariance = z.infer<typeof FinancialLineItemVarianceSchema>;

/**
 * How many calendar months an income statement's amounts span: 1 for a month, 12 for trailing
 * twelve, and the month's number for year to date (January through it). Absent for a balance sheet
 * or basis, which are month-end balances.
 */
export const FinancialMonthCountSchema = z.number().int().min(1).max(12);

export const FinancialLineItemValueSchema = z
  .object({
    line_item_key: NonEmptyKeySchema,
    label: z.string().min(1).max(120),
    description: z.string().min(1).max(500),
    amount: DecimalStringSchema,
    /**
     * Account-tree (basis) lines: whether any mapped account has a ledger cell in the period. False
     * means the amount is zero only because nothing was posted, not a real zero balance.
     */
    has_postings: z.boolean().optional(),
    /** An expense (debit-normal) line item whose amount is negative: a net credit, never spend. */
    net_credit: z.literal(true).optional(),
    /**
     * Income statements over more than one month: `amount` divided by `period.month_count`, to the
     * cent. A year-to-date amount covers every month since January, not only the months a ledger
     * holds, so a per-month figure is never the reader's own division.
     */
    monthly_average: DecimalStringSchema.optional(),
  })
  .strict();
export type FinancialLineItemValue = z.infer<typeof FinancialLineItemValueSchema>;

/**
 * Whether a month-end balance sheet's posting accounts net to zero. Books that do not balance never
 * withhold the statement: the figures are returned with this check and a caveat naming the amount,
 * so a reader can judge them (a month Yardi has not closed is often only partly posted).
 */
export const FinancialBalanceCheckSchema = z
  .object({
    balanced: z.boolean(),
    /** The posting accounts' net, debits positive; zero (within a cent) when balanced. */
    imbalance: DecimalStringSchema,
    /** The month-end the check read. */
    month: FinancialMonthSchema,
    /** Whether Yardi has closed `month`; null when it records no closed period for the property. */
    month_closed: z.boolean().nullable(),
  })
  .strict();
export type FinancialBalanceCheck = z.infer<typeof FinancialBalanceCheckSchema>;

/**
 * What Yardi's own property attributes say about the property. `yardi_active` is the "Active"
 * attribute (false: Yardi lists it as inactive, typically a holding, admin or legacy entity), not
 * Dim_Property's Is Active flag; null when not recorded, hidden from the caller, or conflicting.
 */
const PropertyYardiAttributesShape = {
  yardi_active: z.boolean().nullable().optional(),
  property_type: z.string().min(1).max(200).nullable().optional(),
  ownership: z.string().min(1).max(200).nullable().optional(),
};

/**
 * A posting account with an amount that rolls into no chart total (no parent in the chart), so
 * every total and line item excludes it. Listed, never placed under a guessed parent.
 */
export const FinancialUnmappedAccountSchema = z
  .object({
    account_code: z.string().min(1).max(32),
    label: z.string().min(1).max(200),
    /** Presented in the account's normal balance, like a statement line. */
    amount: DecimalStringSchema,
  })
  .strict();
export type FinancialUnmappedAccount = z.infer<typeof FinancialUnmappedAccountSchema>;
export const MAX_UNMAPPED_ACCOUNTS = 50;

/**
 * The unmapped accounts whose code falls inside the code range of the accounts Yardi maps to a
 * line item, summed in the line item's sign: what reconciles the line item to a raw ledger sum by
 * account range. Never part of `amount`.
 */
export const FinancialUnmappedLineItemSchema = z
  .object({
    line_item_key: NonEmptyKeySchema,
    /** The line item's total as given (excluding unmapped accounts), when it has one. */
    amount: DecimalStringSchema.optional(),
    unmapped_amount: DecimalStringSchema,
    /** `amount` plus `unmapped_amount`, as the portfolio's `unmapped_by_line_item` gives it. */
    amount_with_unmapped: DecimalStringSchema.optional(),
    account_codes: z.array(z.string().min(1).max(32)).max(MAX_UNMAPPED_ACCOUNTS),
  })
  .strict();
export type FinancialUnmappedLineItem = z.infer<typeof FinancialUnmappedLineItemSchema>;

export const FinancialStatementPayloadSchema = z
  .object({
    property: z
      .object({ entity_id: UuidSchema, display_name: z.string().min(1).max(500) })
      .strict(),
    /**
     * The Yardi property code(s) whose ledger the statement reads, comma-separated and sorted when
     * one property spans several; null when none is recorded or visible to the caller.
     */
    yardi_code: z.string().min(1).max(200).nullable().optional(),
    ...PropertyYardiAttributesShape,
    statement: FinancialStatementKindSchema,
    scenario: FinancialScenarioSchema,
    book: z.string().min(1).max(64),
    currency: z.string().min(1).max(16).nullable(),
    /** The months whose ledger amounts were read, oldest first. */
    period: z
      .object({
        start_month: FinancialMonthSchema,
        end_month: FinancialMonthSchema,
        month_count: FinancialMonthCountSchema.optional(),
      })
      .strict(),
    line_items: z.array(FinancialLineItemValueSchema).max(64),
    lines: z.array(FinancialStatementLineSchema).max(2_000),
    /** With `accounts`: requested codes the chart has no account for, so no line is shown. */
    unmatched_accounts: z.array(z.string().min(1).max(32)).max(20).optional(),
    /** With `compare: "budget"`: each line's actual, budget and variance for the same months. */
    account_variances: z.array(FinancialAccountVarianceSchema).max(2_000).optional(),
    /** With `compare: "budget"`: each governed line item's actual, budget and variance. */
    line_item_variances: z.array(FinancialLineItemVarianceSchema).max(64).optional(),
    /** Balance sheets and basis: whether the month's books balance. Null for income statements. */
    balance_check: FinancialBalanceCheckSchema.nullable(),
    line_item_catalog: z
      .object({ catalog_key: NonEmptyKeySchema, version: z.string().min(1).max(32) })
      .strict(),
    /** Line items this ledger cannot compute (no mapped accounts); listed, never shown as zero. */
    unavailable_line_items: z.array(NonEmptyKeySchema).max(64).optional(),
    /** Income statements: posted accounts under no chart total; every total excludes them. */
    unmapped_accounts: z
      .array(FinancialUnmappedAccountSchema)
      .max(MAX_UNMAPPED_ACCOUNTS)
      .optional(),
    /** `unmapped_accounts` by the line items whose account-code range holds them. */
    unmapped_by_line_item: z.array(FinancialUnmappedLineItemSchema).max(64).optional(),
    /**
     * Amounts derived because the ledger posted none: today only current-year earnings, the
     * year-to-date net of the income-statement accounts. Each names how and from how many cells.
     */
    derived_amounts: z
      .array(
        z
          .object({
            account_code: z.string().min(1).max(32),
            label: z.string().min(1).max(200),
            method: z.literal("current_year_earnings_from_income_ytd"),
            /** Raw, debit-positive ledger amount added for the month. */
            amount: DecimalStringSchema,
            input_cell_count: z.number().int().nonnegative(),
          })
          .strict(),
      )
      .max(4)
      .optional(),
    /** Yardi's last closed period for the property, when recorded; later months may still move. */
    last_closed_month: FinancialMonthSchema.nullable().optional(),
    /** Whether `period.end_month` is on or before `last_closed_month`; null when none is recorded. */
    month_closed: z.boolean().nullable().optional(),
    /**
     * `requested` when the caller named the month; `latest_reported` when it was defaulted to the
     * latest month reported for this scenario; `latest_actual` when a budget's omitted month was
     * set to the latest month with actuals, so the budget covers the actuals' window.
     */
    month_selection: z.enum(["requested", "latest_reported", "latest_actual"]).optional(),
    /** Omitted month: the months this ledger reports (newest 36), oldest first. */
    ledger_months: z.array(FinancialMonthSchema).max(36).optional(),
    /** The place that confirmed the property, when the request gave a location. */
    matched_location: z
      .lazy(() => MatchedLocationSchema)
      .nullable()
      .optional(),
    cell_count: z.number().int().nonnegative(),
    caveats: z.array(z.string().min(1).max(512)).max(8),
  })
  .strict();
export type FinancialStatementPayload = z.infer<typeof FinancialStatementPayloadSchema>;

export const FinancialStatementCandidateSchema = z
  .object({ entity_id: UuidSchema, display_name: z.string().min(1).max(500) })
  .strict();

/** Where a property's place came from when a location selected it. */
export const MatchedLocationSchema = z
  .object({
    field: z.enum(["city", "state", "postal_code", "market"]),
    value: z.string().min(1).max(200),
    /** The source attribute that supplied the value, e.g. `yardi.property-attribute`. */
    source: z.string().min(1).max(120),
    /**
     * Market matches only: true when the property's recorded address is outside the named place
     * (the market tag placed it there), false when the address confirms it. Absent when the
     * address is not recorded or not visible to the caller.
     */
    location_mismatch: z.boolean().optional(),
    /** With `location_mismatch: true`: the city and state the property's address records. */
    actual_city: z.string().min(1).max(200).optional(),
    actual_state: z.string().min(1).max(200).nullable().optional(),
  })
  .strict();
export type MatchedLocation = z.infer<typeof MatchedLocationSchema>;

/**
 * One property's row in a portfolio statement. Figures appear only for `statement`; every other
 * outcome is value-free, exactly as for a single-property statement.
 */
export const PortfolioStatementRowSchema = z
  .object({
    /** What the caller asked for (a name or code), or the property's name when selected by filter. */
    requested: z.string().min(1).max(200),
    property: FinancialStatementCandidateSchema.nullable(),
    /** The statement's Yardi property code(s), as on the single-property statement. */
    yardi_code: z.string().min(1).max(200).nullable().optional(),
    ...PropertyYardiAttributesShape,
    /** Row-level notes, e.g. "Inactive in Yardi" or no basis postings behind a 0.00. */
    caveats: z.array(z.string().min(1).max(200)).max(4).optional(),
    outcome: z.enum(["statement", "property_not_resolved", "ledger_incomplete"]),
    /** Why a `ledger_incomplete` row has no figures. */
    reason: z.string().min(1).max(64).nullable(),
    currency: z.string().min(1).max(16).nullable(),
    line_items: z.array(FinancialLineItemValueSchema).max(64),
    /** `statement` rows: the months this row's figures were read from, oldest first. */
    period: z
      .object({
        start_month: FinancialMonthSchema,
        end_month: FinancialMonthSchema,
        month_count: FinancialMonthCountSchema.optional(),
      })
      .strict()
      .optional(),
    /** `statement` rows: Yardi's last closed period for the property, null when not recorded. */
    last_closed_month: FinancialMonthSchema.nullable().optional(),
    /**
     * `statement` rows: whether `period.end_month` is on or before `last_closed_month`. False is an
     * open month whose figures may still change; null when Yardi records no closed period.
     */
    month_closed: z.boolean().nullable().optional(),
    /** `statement` rows: the balance check, as on the single-property statement. */
    balance_check: FinancialBalanceCheckSchema.nullable().optional(),
    /** `statement` rows: posted accounts under no chart total, excluded from every figure. */
    unmapped_accounts: z
      .array(FinancialUnmappedAccountSchema)
      .max(MAX_UNMAPPED_ACCOUNTS)
      .optional(),
    /** `statement` rows: `unmapped_accounts` by the line items whose code range holds them. */
    unmapped_by_line_item: z.array(FinancialUnmappedLineItemSchema).max(64).optional(),
    /** With `compare: "budget"`: the row's line item variances; absent with no budget. */
    budget_variance: z.array(FinancialLineItemVarianceSchema).max(64).optional(),
    /** With `compare: "budget"`: 1-based rank across every page, worst first. */
    rank: z.number().int().min(1).optional(),
    /** `ledger_incomplete` rows: months the statement needed that Yardi has not reported. */
    missing_months: z.array(FinancialMonthSchema).max(24).optional(),
    /** `ledger_incomplete` rows: the latest month with reported balances, when visible. */
    latest_reported_month: FinancialMonthSchema.nullable().optional(),
    /**
     * True when the portfolio's shared default month has no figures for this property, so it is
     * listed, no portfolio total is given and it is left out of `covered_totals`;
     * `latest_reported_month` then says what it does have.
     */
    missing_month: z.boolean().optional(),
    /**
     * Why a row has no figures for its month, when the portfolio's month reads told:
     * `no_ledger` (no ledger month at all), `ledger_starts_later` (the ledger's first month is
     * after it), `not_yet_reported` (the ledger's latest month is before it, so the close lags),
     * `month_not_reported` (a gap inside the ledger's months), or `no_closed_period` (under
     * `latest_closed_per_property`, no visible Yardi closed period is recorded).
     */
    missing_reason: z
      .enum([
        "no_ledger",
        "ledger_starts_later",
        "not_yet_reported",
        "month_not_reported",
        "no_closed_period",
      ])
      .optional(),
    /** The place that selected this property, when a location did. */
    matched_location: MatchedLocationSchema.nullable().optional(),
  })
  .strict();
export type PortfolioStatementRow = z.infer<typeof PortfolioStatementRowSchema>;

/** One month of a portfolio's close coverage; the four ledger states sum to `of`. */
export const PortfolioMonthCoverageMonthSchema = z
  .object({
    month: FinancialMonthSchema,
    /** Visible matches whose reported ledger months span this month (first <= month <= latest). */
    reported: z.number().int().nonnegative(),
    /** Of `reported`, those whose visible Yardi closed period is this month or later. */
    closed: z.number().int().nonnegative(),
    /** Visible matches whose ledger's first month is after this month. */
    ledger_starts_later: z.number().int().nonnegative(),
    /** Visible matches whose ledger's latest month is before this month: not yet reported. */
    not_yet_reported: z.number().int().nonnegative(),
  })
  .strict();

/** At most this many trailing months of close coverage in one portfolio statement. */
export const MAX_PORTFOLIO_COVERAGE_MONTHS = 12;

export const PortfolioMonthCoverageSchema = z
  .object({
    /** Trailing months, oldest first, ending at the latest month any visible match reported. */
    months: z.array(PortfolioMonthCoverageMonthSchema).max(MAX_PORTFOLIO_COVERAGE_MONTHS),
    /** Visible matches counted in each month (every page, not only this one). */
    of: z.number().int().nonnegative(),
    /** Visible matches with no ledger month at all. */
    no_ledger: z.number().int().nonnegative(),
    /** Visible matches with a Yardi ledger (any month): "how many properties are in the ledger". */
    with_ledger: z.number().int().nonnegative(),
    /** Matches hidden from you: not counted in any month. */
    withheld: z.number().int().nonnegative(),
    /** Every page's visible no-ledger matches by name, sorted (up to the cap). */
    no_ledger_properties: z.array(z.string().min(1).max(200)).max(200).optional(),
    /** Every page's visible matches whose ledger stops before the latest month, by name. */
    latest_month_missing_properties: z.array(z.string().min(1).max(200)).max(200).optional(),
  })
  .strict();
export type PortfolioMonthCoverage = z.infer<typeof PortfolioMonthCoverageSchema>;

/**
 * A month is complete enough to compare a portfolio when at least this share of the properties
 * reported in its best-reported recent month also report it. A month only a minority has closed
 * (87 of 244, say) would compare properties as though they shared a period they do not.
 */
export const PORTFOLIO_SUFFICIENT_PERIOD_RATIO = 0.9;

/**
 * How complete the portfolio's one month is, counted over visible matches like `month_coverage`.
 * `sufficient` is false when `reported` is under `PORTFOLIO_SUFFICIENT_PERIOD_RATIO` of
 * `best_reported`; `latest_sufficient_month` then names the latest month that is complete enough.
 */
export const PortfolioPeriodCompletenessSchema = z
  .object({
    month: FinancialMonthSchema,
    /** Visible matches with figures spanning `month`. */
    reported: z.number().int().nonnegative(),
    /** Visible matches with any ledger month (those with none are `month_coverage.no_ledger`). */
    of: z.number().int().nonnegative(),
    /** The recent month (up to `MAX_PORTFOLIO_COVERAGE_MONTHS` back) most visible matches report. */
    best_month: FinancialMonthSchema.nullable(),
    best_reported: z.number().int().nonnegative(),
    /** `PORTFOLIO_SUFFICIENT_PERIOD_RATIO` as a whole percentage. */
    threshold_pct: z.number().int().min(1).max(100),
    sufficient: z.boolean(),
    latest_sufficient_month: FinancialMonthSchema.nullable(),
  })
  .strict();
export type PortfolioPeriodCompleteness = z.infer<typeof PortfolioPeriodCompletenessSchema>;

const PortfolioStatementPayloadShape = {
  statement: FinancialStatementKindSchema,
  scenario: FinancialScenarioSchema,
  book: z.string().min(1).max(64),
  period: z
    .object({
      start_month: FinancialMonthSchema,
      end_month: FinancialMonthSchema,
      month_count: FinancialMonthCountSchema.optional(),
    })
    .strict(),
  /**
   * `requested` when the caller named the month; `shared_default` when none was given and one
   * month was chosen for every selected property, so all rows and the total share one period;
   * `latest_closed_per_property` when each row is its own latest closed month (no total).
   */
  month_selection: z.enum(["requested", "shared_default", "latest_closed_per_property"]).optional(),
  /**
   * How many matched properties have figures and a closed period for each recent month, so a
   * lagging close is stated instead of hidden behind one month. Counted over visible matches only;
   * hidden matches are only counted in `withheld`.
   */
  month_coverage: PortfolioMonthCoverageSchema.optional(),
  /**
   * Under one shared or requested month: how many matches report it against the best-reported
   * recent month, and whether that is complete enough to compare the portfolio. Absent under
   * `latest_closed_per_property` and when the selection is not known whole.
   */
  period_completeness: PortfolioPeriodCompletenessSchema.optional(),
  rows: z.array(PortfolioStatementRowSchema).max(MAX_COMPACT_PORTFOLIO_PROPERTIES),
  /**
   * Sums of each line item across every matched property that returned a statement, on every
   * page (computed server-side, never a page sum). Null when any selected property is withheld,
   * not a statement or missing the month (`missing_month`), or currencies differ, so a partial sum
   * never looks like the portfolio total; `covered_totals` is then the labelled subtotal. Always
   * null under `latest_closed_per_property`: rows there are read at different months.
   */
  totals: z.array(FinancialLineItemValueSchema).max(64).nullable(),
  /**
   * A subtotal over only the properties with a statement, never the portfolio total. Present only
   * when `totals` is null because some visible rows have no figures (unresolved, incomplete or
   * missing the month) and the rest share one month and currency, with nothing withheld,
   * truncated or coverage-blocked. `excluded_reasons` counts the left-out rows by reason.
   */
  covered_totals: z
    .object({
      line_items: z.array(FinancialLineItemValueSchema).max(64),
      property_count: z.number().int().min(1),
      excluded_count: z.number().int().nonnegative(),
      excluded_reasons: z
        .array(
          z.object({ reason: z.string().min(1).max(64), count: z.number().int().min(1) }).strict(),
        )
        .max(16),
    })
    .strict()
    .optional(),
  /**
   * Posted accounts under no chart total, summed by code over the rows `totals` or
   * `covered_totals` sums: both exclude them. Absent when there are none.
   */
  unmapped_accounts: z
    .array(
      FinancialUnmappedAccountSchema.extend({
        property_count: z.number().int().min(1),
      }).strict(),
    )
    .max(MAX_UNMAPPED_ACCOUNTS)
    .optional(),
  /**
   * Set when some selected properties have a Yardi code but no ledger in the platform because the company's
   * Yardi financials export does not include them: a source gap, not an access limit. Derived from
   * the rows' own `no_ledger` reason, which the reader already sees.
   */
  source_gap: SourceGapMarkerSchema.optional(),
  /**
   * Per line item, over the same rows: the total as given (`amount`, excluding unmapped accounts),
   * the unmapped accounts inside its account-code range (`unmapped_amount`), and both together
   * (`amount_with_unmapped`), which reconciles to a raw ledger sum by account range.
   */
  unmapped_by_line_item: z
    .array(
      z
        .object({
          line_item_key: NonEmptyKeySchema,
          amount: DecimalStringSchema,
          unmapped_amount: DecimalStringSchema,
          amount_with_unmapped: DecimalStringSchema,
          account_codes: z.array(z.string().min(1).max(32)).max(MAX_UNMAPPED_ACCOUNTS),
        })
        .strict(),
    )
    .max(64)
    .optional(),
  /**
   * With `compare_month`: both months' sums over exactly the properties with a statement in both,
   * each line item's `change` (`amount` minus `compare_amount`) and `change_pct` (null when
   * `compare_amount` is 0), and the properties whose `line_item_key` changed most. Absent, with a
   * caveat, when either month gives no total or covered subtotal.
   */
  month_comparison: z
    .object({
      month: FinancialMonthSchema,
      compare_month: FinancialMonthSchema,
      property_count: z.number().int().min(1),
      /** Properties with a statement in only one of the two months: in neither sum. */
      excluded_count: z.number().int().nonnegative(),
      line_items: z
        .array(
          z
            .object({
              line_item_key: NonEmptyKeySchema,
              label: z.string().min(1).max(120),
              amount: DecimalStringSchema,
              compare_amount: DecimalStringSchema,
              change: DecimalStringSchema,
              change_pct: DecimalStringSchema.nullable(),
              /** The change with unmapped accounts in the line item's range added in both months. */
              change_with_unmapped: DecimalStringSchema.optional(),
              change_pct_with_unmapped: DecimalStringSchema.nullable().optional(),
            })
            .strict(),
        )
        .max(64),
      movers: z
        .object({
          line_item_key: PortfolioRankLineItemSchema,
          rows: z
            .array(
              z
                .object({
                  property: FinancialStatementCandidateSchema,
                  yardi_code: z.string().min(1).max(200).nullable().optional(),
                  amount: DecimalStringSchema,
                  compare_amount: DecimalStringSchema,
                  change: DecimalStringSchema,
                })
                .strict(),
            )
            .max(MAX_PORTFOLIO_MONTH_MOVERS),
        })
        .strict(),
    })
    .strict()
    .optional(),
  /**
   * With `compare: "budget"`: how rows are ordered. Rows with a variance on `line_item_key` come
   * first, worst first across every page; the rest follow by name. `definition` states the line
   * item as the catalog defines it, from the Yardi account tree.
   */
  ranking: z
    .object({
      line_item_key: PortfolioRankLineItemSchema,
      order: z.literal("unfavourable_first"),
      ranked_count: z.number().int().nonnegative(),
      /** False when the selection was too large to read whole: ranked within this page only. */
      across_pages: z.boolean(),
      definition: z.string().min(1).max(512),
    })
    .strict()
    .optional(),
  /** Selected properties the caller may not see. Counted, never named or dropped silently. */
  withheld: z.number().int().nonnegative(),
  /** True when the selection matched more properties than one page (50) shows. */
  truncated: z.boolean(),
  /**
   * Every property the selection matched before paging, hidden ones included (counted, never
   * named). At most `MAX_PORTFOLIO_MATCHES`; `matched_count_capped` says when it is a floor.
   */
  matched_count: z.number().int().nonnegative(),
  matched_count_capped: z.boolean(),
  /** This page (1-based) of `MAX_PORTFOLIO_PROPERTIES` matches each, ordered by property name. */
  page: z.number().int().min(1),
  page_size: z.number().int().min(1).max(MAX_COMPACT_PORTFOLIO_PROPERTIES),
  /** The page to ask for next, or null when this page is the last. */
  next_page: z.number().int().min(2).nullable(),
  /** Pages of `page_size` the matches fill. */
  page_count: z.number().int().min(1).optional(),
  /** Present when more than one page exists: pages are name-ordered, so never rank from them. */
  ranking_hint: z.string().min(1).max(200).optional(),
  /**
   * Present only when other pages hold more matches and no all-pages total is given: says the rows
   * are part of the portfolio, so no sum of them is a portfolio total.
   */
  partial: z.string().min(1).max(200).optional(),
  caveats: z.array(z.string().min(1).max(512)).max(8),
  /**
   * The reviewed property group the reference named, when it named one: every member is a row,
   * withheld or unresolved members included, so the total is the group's or null.
   */
  group: z
    .object({
      group_key: z.string().min(1).max(128),
      display_name: z.string().min(1).max(256),
      member_count: z.number().int().min(1).max(MAX_COMPACT_PORTFOLIO_PROPERTIES),
      /**
       * Member codes with no statement for the period (no ledger, incomplete, not resolved): the
       * group has no total, and `covered_totals` is only the other members' subtotal.
       */
      uncovered_codes: z
        .array(z.string().min(1).max(128))
        .max(MAX_COMPACT_PORTFOLIO_PROPERTIES)
        .optional(),
    })
    .strict()
    .optional(),
} as const;
export const PortfolioStatementPayloadSchema = z.object(PortfolioStatementPayloadShape).strict();
export type PortfolioStatementPayload = z.infer<typeof PortfolioStatementPayloadSchema>;

/** The ranked line item's actual against budget on a compact row; `ranking` names the item. */
export const PortfolioCompactVarianceSchema = FinancialLineItemVarianceSchema.pick({
  actual: true,
  budget: true,
  variance: true,
  variance_pct: true,
  favourable: true,
}).strict();
export type PortfolioCompactVariance = z.infer<typeof PortfolioCompactVarianceSchema>;

/**
 * One property in a compact portfolio answer: the same outcome and figures as its full row, with
 * line items as `{ line_item_key: amount }` (labels once in `line_item_labels`), only the ranked
 * variance, and flags instead of per-row checks and places. Never a figure the full row lacks.
 */
export const PortfolioCompactRowSchema = z
  .object({
    /** What the caller asked for, when there is no property or it differs from its name. */
    requested: z.string().min(1).max(200).optional(),
    property: FinancialStatementCandidateSchema.nullable(),
    yardi_code: z.string().min(1).max(200).nullable().optional(),
    yardi_active: z.boolean().nullable().optional(),
    outcome: PortfolioStatementRowSchema.shape.outcome,
    reason: z.string().min(1).max(64).nullable(),
    currency: z.string().min(1).max(16).nullable(),
    /** `statement` rows: each line item's amount by key, in catalog order. */
    amounts: z.record(NonEmptyKeySchema, DecimalStringSchema),
    /** Line items whose 0.00 means nothing was posted (`has_postings: false`), not a real zero. */
    unposted: z.array(NonEmptyKeySchema).max(64).optional(),
    /** Expense line items whose negative amount is a net credit, never spend. */
    net_credit: z.array(NonEmptyKeySchema).max(64).optional(),
    /** `statement` rows: the month the figures end at. */
    end_month: FinancialMonthSchema.optional(),
    /** `statement` rows of an income statement: how many months the amounts span. */
    month_count: FinancialMonthCountSchema.optional(),
    /** Income statements over more than one month: each line item's `monthly_average` by key. */
    monthly_averages: z.record(NonEmptyKeySchema, DecimalStringSchema).optional(),
    month_closed: z.boolean().nullable().optional(),
    /** Present only when the month's books do not balance: the posting accounts' net. */
    imbalance: DecimalStringSchema.optional(),
    rank: z.number().int().min(1).optional(),
    /** With `compare: "budget"`: the ranked line item's variance. */
    variance: PortfolioCompactVarianceSchema.optional(),
    /** With `compare: "budget"`: each line item's budget by key (actual is in `amounts`). */
    budgets: z.record(NonEmptyKeySchema, DecimalStringSchema).optional(),
    /** The property's last month Yardi closed, so stale books show without another call. */
    last_closed_month: FinancialMonthSchema.nullable().optional(),
    missing_month: z.boolean().optional(),
    missing_reason: PortfolioStatementRowSchema.shape.missing_reason,
    latest_reported_month: FinancialMonthSchema.nullable().optional(),
    /** A market tag placed the property here although its address is elsewhere. */
    location_mismatch: z.literal(true).optional(),
  })
  .strict();
export type PortfolioCompactRow = z.infer<typeof PortfolioCompactRowSchema>;

/** One of the worst unfavourable budget variances, ranked across every page when `ranking` says. */
export const PortfolioTopExceptionSchema = z
  .object({
    rank: z.number().int().min(1),
    property: FinancialStatementCandidateSchema,
    yardi_code: z.string().min(1).max(200).nullable().optional(),
    end_month: FinancialMonthSchema.optional(),
    month_closed: z.boolean().nullable().optional(),
    ...PortfolioCompactVarianceSchema.shape,
  })
  .strict();
export type PortfolioTopException = z.infer<typeof PortfolioTopExceptionSchema>;

const { rows: _fullRows, ...PortfolioFrameShape } = PortfolioStatementPayloadShape;

/**
 * A compact portfolio answer (`view: "compact"`): the full answer's frame (period, totals,
 * ranking, counts, paging, caveats) unchanged, slim rows, and the worst budget exceptions.
 */
const PortfolioSummaryPayloadShape = {
  ...PortfolioFrameShape,
  /** Each line item key in `amounts`, with its label, in catalog order. */
  line_item_labels: z
    .array(
      z.object({ line_item_key: NonEmptyKeySchema, label: z.string().min(1).max(120) }).strict(),
    )
    .max(64),
  /**
   * With `compare: "budget"`: the worst unfavourable variances on the ranked line item, worst
   * first, at most `MAX_PORTFOLIO_TOP_EXCEPTIONS`. Across every page when `ranking.across_pages`.
   */
  top_exceptions: z.array(PortfolioTopExceptionSchema).max(MAX_PORTFOLIO_TOP_EXCEPTIONS).optional(),
  rows: z.array(PortfolioCompactRowSchema).max(MAX_COMPACT_PORTFOLIO_PROPERTIES),
  /**
   * With `line_items`: the properties without figures (no ledger, ledger incomplete, not
   * resolved), moved out of `rows` with their reason. Hidden properties stay a `withheld` count.
   */
  excluded: z
    .array(
      z
        .object({
          property: z.string().min(1).max(200),
          yardi_code: z.string().min(1).max(200).nullable().optional(),
          outcome: PortfolioStatementRowSchema.shape.outcome,
          reason: z.string().min(1).max(64).nullable(),
        })
        .strict(),
    )
    .max(MAX_COMPACT_PORTFOLIO_PROPERTIES)
    .optional(),
} as const;
export const PortfolioSummaryPayloadSchema = z.object(PortfolioSummaryPayloadShape).strict();
export type PortfolioSummaryPayload = z.infer<typeof PortfolioSummaryPayloadSchema>;

/**
 * Every outcome states what happened. Only `statement` carries figures; the others are value-free
 * so a hidden or incomplete ledger never yields a partial total that looks complete.
 */
export const FinancialStatementResultSchema = z.discriminatedUnion("outcome", [
  z
    .object({ outcome: z.literal("statement"), statement: FinancialStatementPayloadSchema })
    .strict(),
  z
    .object({
      outcome: z.literal("property_not_resolved"),
      status: z.enum(["not_found", "ambiguous"]),
      candidates: z.array(FinancialStatementCandidateSchema).max(25),
    })
    .strict(),
  z
    .object({
      outcome: z.literal("ledger_incomplete"),
      reason: z.enum([
        "book_not_found",
        /** No Yardi ledger is linked to this record: it has no reported month at all. */
        "no_ledger",
        "months_missing",
        "chart_incomplete",
        "mixed_currency",
        "conflicting_cells",
      ]),
      /** Months the statement needed that Yardi has not reported for this property and book. */
      missing_months: z.array(FinancialMonthSchema).max(24),
      /** The latest month with reported balances, so a caller can ask for it instead. */
      latest_reported_month: FinancialMonthSchema.nullable(),
      /** `no_ledger`: the Yardi property codes the record carries (any source), when visible. */
      yardi_codes: z.array(z.string().min(1).max(64)).max(10).optional(),
      /** `no_ledger`: the precise limitation, to relay as is. */
      detail: z.string().min(1).max(400).optional(),
    })
    .strict(),
  /**
   * The reference names a Yardi tenant (its name begins with the reference's lead words, and no
   * property's does): a tenant's balance is not its property's statement. Value-free.
   */
  z
    .object({
      outcome: z.literal("tenant_reference"),
      tenants: z.array(z.string().min(1).max(300)).min(1).max(25),
      next_step: z.string().min(1).max(300),
    })
    .strict(),
  /** A name and place that match several properties: each one, plus a total when complete. */
  z
    .object({ outcome: z.literal("properties"), portfolio: PortfolioStatementPayloadSchema })
    .strict(),
  z
    .object({
      outcome: z.literal("unavailable"),
      /**
       * Plain wording when the only cause is required coverage a retired carrier owned: the ledger
       * has no current source. The typed issues and coverage stay on the envelope for audit.
       */
      message: z.string().min(1).max(500).optional(),
    })
    .strict(),
]);
export type FinancialStatementResult = z.infer<typeof FinancialStatementResultSchema>;

export const FinancialStatementEnvelopeSchema = createQueryEnvelopeSchema(
  FinancialStatementResultSchema,
);
export type FinancialStatementEnvelope = z.infer<typeof FinancialStatementEnvelopeSchema>;

export const PortfolioStatementResultSchema = z.discriminatedUnion("outcome", [
  z
    .object({
      outcome: z.literal("portfolio"),
      ...PortfolioStatementPayloadShape,
      /** The loan whose collateral was selected, when selected by `loan`. */
      loan: FinancialStatementCandidateSchema.nullable().optional(),
    })
    .strict(),
  /** The same answer as `portfolio`, shaped by `view: "compact"`. */
  z
    .object({
      outcome: z.literal("portfolio_summary"),
      ...PortfolioSummaryPayloadShape,
      loan: FinancialStatementCandidateSchema.nullable().optional(),
    })
    .strict(),
  /** A role filter's name fits several people equally well, or none may be shown. */
  z
    .object({
      outcome: z.literal("person_not_resolved"),
      status: z.literal("ambiguous"),
      candidates: z.array(FinancialStatementCandidateSchema).max(25),
      /** Equally good candidates you may not see. Counted, never named. */
      withheld_candidates: z.number().int().nonnegative(),
    })
    .strict(),
  z
    .object({
      outcome: z.literal("loan_not_resolved"),
      status: z.enum(["not_found", "ambiguous"]),
      candidates: z.array(FinancialStatementCandidateSchema).max(25),
    })
    .strict(),
  /** A named property list, fund or group no reviewed group carries: nothing was selected. */
  z
    .object({
      outcome: z.literal("group_not_resolved"),
      reference: z.string().min(1).max(200),
      next_step: z.string().min(1).max(300),
    })
    .strict(),
  z.object({ outcome: z.literal("unavailable") }).strict(),
]);
export type PortfolioStatementResult = z.infer<typeof PortfolioStatementResultSchema>;

export const PortfolioStatementEnvelopeSchema = createQueryEnvelopeSchema(
  PortfolioStatementResultSchema,
);
export type PortfolioStatementEnvelope = z.infer<typeof PortfolioStatementEnvelopeSchema>;
