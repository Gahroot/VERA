/** Exact decimal arithmetic for every figure VERA states (the copied metric engine). */
import { Decimal } from "@vera/metric-engine";

export type Num = Decimal;
export const D = (v: string | number | bigint | Decimal | undefined | null): Decimal => {
  if (v instanceof Decimal) return v;
  if (v === undefined || v === null || v === "") return Decimal.from("0");
  if (typeof v === "number") return Decimal.from(String(v));
  return Decimal.from(String(v).replace(/,/g, "").trim());
};
export const ZERO = D("0");
export const sum = (xs: Iterable<Decimal | string | number>): Decimal => {
  let t = ZERO;
  for (const x of xs) t = t.add(D(x as string));
  return t;
};
/** Cents, half-up. */
export const usd = (d: Decimal): string => d.toFixed(2, "half-up");
export const ratio = (a: Decimal, b: Decimal, scale = 2): string => (b.isZero() ? "0" : a.divide(b, { scale: 12 }).toFixed(scale, "half-up"));
export const pct = (a: Decimal, b: Decimal, scale = 1): string => (b.isZero() ? "0" : a.multiply("100").divide(b, { scale: 12 }).toFixed(scale, "half-up"));
export function compactUsd(v: string): string {
  const n = Number(v);
  const a = Math.abs(n);
  const s = n < 0 ? "-" : "";
  if (a >= 1e6) return `${s}$${(a / 1e6).toFixed(a >= 1e7 ? 1 : 2)}M`;
  if (a >= 1e3) return `${s}$${Math.round(a / 1e3)}K`;
  return `${s}$${a.toFixed(0)}`;
}
