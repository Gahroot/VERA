/**
 * DSCR claims for one loan: T12 NOI, T12 Debt Service (per the agreement's
 * definition), DSCR vs covenant, and the scenario variant with some revenue
 * removed. Every figure carries its calculation trace.
 */
import type { CalcInput } from "@vera/investigation";
import type { Decimal } from "@vera/metric-engine";
import { D, ZERO, ratio, usd } from "../../engine/money.js";
import type { ResultBuilder } from "../../engine/result.js";
import { type Coverage, type LoanFile, plain } from "./common.js";

export interface DscrClaims {
  noiClaim: string;
  dsClaim: string;
  dscrClaim: string | null;
  minClaim: string | null;
  dscr: string | null;
  min: string | null;
  period: string;
  definition: string;
  breach: boolean;
}

export function periodLabel(cov: Coverage): string {
  return cov.months.length ? `T12 ${cov.months[0]} to ${cov.months.at(-1)}` : "no closed months";
}

export function dscrClaims(rb: ResultBuilder, l: LoanFile, cov: Coverage): DscrClaims {
  const period = periodLabel(cov);
  const scope = cov.properties.length > 1 ? `the ${cov.properties.length}-property collateral pool (${cov.properties.join(", ")})` : cov.properties[0]!;
  const definition = l.dscrDef ? plain(l.dscrDef.section.text) : "DSCR = T12 NOI / T12 Debt Service (no executed agreement found; standard definition used)";
  for (const m of cov.missing) rb.issue("missing", "material", `${m.property} has no income statement for ${m.months.join(", ")}; the T12 is incomplete and not filled with zero.`, []);
  const noiClaim = rb.computed(`T12 NOI for ${scope}, accrual basis from the income statement`, {
    label: `T12 NOI ${scope}`,
    formula: "sum(Revenue accounts in NOI) − sum(Operating Expense accounts in NOI), 12 closed months",
    definition: l.dscrDef ? `Per ${l.id} agreement ${l.dscrDef.section.ref}: NOI on an accrual basis (billed, whether or not collected).` : "Income statement NOI (chart of accounts in_noi = Y).",
    period,
    inputs: [
      { label: "T12 revenue (NOI accounts)", value: usd(cov.revenue), unit: "USD", evidenceIds: cov.noiEvs },
      { label: "T12 operating expenses", value: usd(cov.opex), unit: "USD", evidenceIds: cov.noiEvs },
    ],
    result: usd(cov.noi),
    unit: "USD",
    excluded: [
      { label: "Interest expense", value: usd(cov.interest), reason: "Debt service, not an operating expense" },
      { label: "Uncollected rent", reason: "NOI is accrual basis per the agreement: billed rent counts even if unpaid (AR is reported separately)" },
    ],
  });
  const dsInputs: CalcInput[] = [{ label: "T12 interest expense", value: usd(cov.interest), unit: "USD", evidenceIds: cov.interestEvs }];
  if (cov.includesPrincipal) dsInputs.push({ label: "T12 scheduled principal (GL notes payable debits)", value: usd(cov.principal), unit: "USD", evidenceIds: cov.principalEvs });
  const dsClaim = rb.computed(`T12 debt service on ${l.id}${cov.includesPrincipal ? " (interest + principal)" : " (interest)"}`, {
    label: `T12 debt service ${l.id}`,
    formula: cov.includesPrincipal ? "sum(interest expense) + sum(principal payments), 12 months" : "sum(interest expense), 12 months",
    definition: l.debtServiceDef ? `Per ${l.id} agreement ${l.debtServiceDef.section.ref}: ${plain(l.debtServiceDef.section.text)}` : "Interest expense (no executed agreement found).",
    period,
    inputs: dsInputs,
    result: usd(cov.debtService),
    unit: "USD",
    excluded: cov.includesPrincipal ? [] : [{ label: "Principal", reason: "Debt Service is defined as interest only for this loan" }],
  });
  const minClaim = l.minDscr ? rb.claim("fact", `${l.id} minimum DSCR covenant is ${l.minDscr.value}x (${l.minDscr.section.ref})`, { value: l.minDscr.value, unit: "ratio", evidenceIds: [l.minDscr.ev] }) : null;
  let dscrClaim: string | null = null;
  if (cov.dscr) {
    dscrClaim = rb.computed(`${l.id} DSCR: T12 NOI / T12 debt service${l.minDscr ? ` vs ${l.minDscr.value}x covenant` : ""}`, {
      label: `${l.id} DSCR`,
      formula: "T12 NOI ÷ T12 Debt Service",
      definition,
      period,
      inputs: [
        { label: "T12 NOI", value: usd(cov.noi), unit: "USD", evidenceIds: [...cov.noiEvs, ...(l.dscrDef ? [l.dscrDef.ev] : [])] },
        { label: "T12 Debt Service", value: usd(cov.debtService), unit: "USD", evidenceIds: [...cov.interestEvs, ...cov.principalEvs, ...(l.debtServiceDef ? [l.debtServiceDef.ev] : [])] },
      ],
      result: cov.dscr,
      unit: "ratio",
      excluded: [],
    });
  } else rb.issue("missing", "material", `${l.id} DSCR cannot be computed: no debt service recorded for ${period}.`, []);
  const breach = Boolean(cov.dscr && l.minDscr && D(cov.dscr).compare(D(l.minDscr.value)) < 0);
  return { noiClaim, dsClaim, dscrClaim, minClaim, dscr: cov.dscr, min: l.minDscr?.value ?? null, period, definition, breach };
}

/** DSCR with some T12 revenue removed (and optionally extra debt service): always an estimate. */
export function scenarioDscr(
  rb: ResultBuilder,
  l: LoanFile,
  cov: Coverage,
  removed: { label: string; value: Decimal; evidenceIds: string[] }[],
  text: string,
  extraDebtService: { label: string; value: Decimal; evidenceIds: string[] } | null = null,
): { claim: string; dscr: string; noi: Decimal } {
  const totalRemoved = removed.reduce((a, r) => a.add(r.value), ZERO);
  const noi = cov.noi.subtract(totalRemoved);
  const ds = cov.debtService.add(extraDebtService?.value ?? ZERO);
  const dscr = ratio(noi, ds, 2);
  const claim = rb.computed(
    text,
    {
      label: `${l.id} DSCR (scenario)`,
      formula: `(T12 NOI − removed revenue) ÷ (T12 Debt Service${extraDebtService ? " + added interest" : ""})`,
      definition: "Scenario estimate on the agreement's T12 definition: removed revenue is the T12 amount actually billed; operating expenses unchanged; no re-leasing or recovery offsets.",
      period: periodLabel(cov),
      inputs: [
        { label: "T12 NOI", value: usd(cov.noi), unit: "USD", evidenceIds: cov.noiEvs },
        ...removed.map((r) => ({ label: `less ${r.label}`, value: usd(r.value), unit: "USD" as const, evidenceIds: r.evidenceIds })),
        { label: "T12 Debt Service", value: usd(cov.debtService), unit: "USD", evidenceIds: [...cov.interestEvs, ...cov.principalEvs] },
        ...(extraDebtService ? [{ label: `plus ${extraDebtService.label}`, value: usd(extraDebtService.value), unit: "USD" as const, evidenceIds: extraDebtService.evidenceIds }] : []),
      ],
      result: dscr,
      unit: "ratio",
      excluded: [{ label: "Re-leasing, guaranty recoveries, expense savings", reason: "Not modelled: the scenario is a stress, not a forecast" }],
    },
    "estimate",
  );
  return { claim, dscr, noi };
}
