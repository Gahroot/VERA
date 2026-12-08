/** Exact decimals for values read back from SQLite (NUMERIC columns hold ≤15 significant digits, so String(n) round-trips). */
import { Decimal } from "@vera/metric-engine";

export function toDec(v: unknown): Decimal | null {
  if (v === null || v === undefined || v === "") return null;
  if (v instanceof Decimal) return v;
  if (typeof v === "bigint") return Decimal.from(v);
  if (typeof v === "number") {
    if (!Number.isFinite(v)) return null;
    if (Number.isInteger(v) && Math.abs(v) <= Number.MAX_SAFE_INTEGER) return Decimal.from(BigInt(v));
    let s = String(v);
    if (/e/i.test(s)) s = v.toFixed(15).replace(/0+$/, "").replace(/\.$/, "");
    return Decimal.parse(s);
  }
  let s = String(v).replace(/[,$\s]/g, "");
  if (/^\(.*\)$/.test(s)) s = `-${s.slice(1, -1)}`;
  s = s.replace(/^\+/, "");
  const m = /^(-?)0*(\d+(?:\.\d+)?)$/.exec(s);
  if (!m) return null;
  return Decimal.parse(`${m[1]}${m[2]!.startsWith(".") ? `0${m[2]}` : m[2]}`);
}

export const decStr = (d: Decimal | null): string | null => (d === null ? null : d.toString());
export const money = (d: Decimal): string => d.toFixed(2, "half-up");
