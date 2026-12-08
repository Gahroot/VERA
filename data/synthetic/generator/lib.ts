/** Shared helpers: seeded RNG, month arithmetic, money in integer cents, CSV. */

export class Rng {
  private s: number;
  constructor(seed: number) {
    this.s = seed >>> 0;
  }
  next(): number {
    this.s = (this.s + 0x6d2b79f5) >>> 0;
    let t = this.s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  range(a: number, b: number): number {
    return a + (b - a) * this.next();
  }
  int(a: number, b: number): number {
    return a + Math.floor(this.next() * (b - a + 1));
  }
  pick<T>(arr: readonly T[]): T {
    return arr[Math.floor(this.next() * arr.length)]!;
  }
  chance(p: number): boolean {
    return this.next() < p;
  }
}

export const SEED = 20261204;

/** Independent stream per label so that adding draws in one area never shifts another. */
export function rngFor(label: string): Rng {
  let h = 2166136261 ^ SEED;
  for (let i = 0; i < label.length; i++) {
    h ^= label.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return new Rng(h >>> 0);
}

// ---- months: index = year * 12 + (month - 1)
export const ym = (y: number, m: number): number => y * 12 + (m - 1);
export const yearOf = (i: number): number => Math.floor(i / 12);
export const monthOf = (i: number): number => (i % 12) + 1;
const p2 = (n: number): string => String(n).padStart(2, "0");
export const ymStr = (i: number): string => `${yearOf(i)}-${p2(monthOf(i))}`;
export const daysIn = (i: number): number => new Date(Date.UTC(yearOf(i), monthOf(i), 0)).getUTCDate();
export const firstDay = (i: number): string => `${ymStr(i)}-01`;
export const lastDay = (i: number): string => `${ymStr(i)}-${p2(daysIn(i))}`;
export const dayOf = (i: number, d: number): string => `${ymStr(i)}-${p2(Math.min(d, daysIn(i)))}`;
/** Day d of month i, rolling into following months when d exceeds the month length. */
export function dateAdd(i: number, d: number): string {
  const dt = new Date(Date.UTC(yearOf(i), monthOf(i) - 1, d));
  return dt.toISOString().slice(0, 10);
}
export const usDate = (iso: string): string => `${iso.slice(5, 7)}/${iso.slice(8, 10)}/${iso.slice(0, 4)}`;
export function range(a: number, b: number): number[] {
  const out: number[] = [];
  for (let i = a; i <= b; i++) out.push(i);
  return out;
}

// ---- money in integer cents
export function money(c: number): string {
  if (!Number.isInteger(c)) throw new Error(`non-integer cents ${c}`);
  const neg = c < 0;
  const a = Math.abs(c);
  return `${neg ? "-" : ""}${Math.floor(a / 100)}.${p2(a % 100)}`;
}
export function moneyFmt(c: number): string {
  const s = money(Math.abs(c));
  const [w, f] = s.split(".");
  return `${c < 0 ? "-" : ""}$${w!.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${f}`;
}
export const cents = (dollars: number): number => Math.round(dollars * 100);
export const sfFmt = (n: number): string => n.toLocaleString("en-US");

// ---- CSV
function cell(v: unknown): string {
  if (v === null || v === undefined) return "";
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export function csv(header: string[], rows: Record<string, unknown>[]): string {
  const lines = [header.join(",")];
  for (const r of rows) lines.push(header.map((h) => cell(r[h])).join(","));
  return lines.join("\n") + "\n";
}
