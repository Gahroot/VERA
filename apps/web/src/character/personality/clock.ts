/**
 * Time of day for VERA's personality, from the local clock. Pure given a Date;
 * the clock itself is swappable (the lab simulates hours, tests pin it).
 */
export type DayPart = "morning" | "midday" | "afternoon" | "evening" | "late";

export interface DayContext {
  part: DayPart;
  hour: number;
  /** Friday from 14:00 to 19:00: the week's nearly done. */
  fridayAfternoon: boolean;
  december: boolean;
  /** VERA's birthday (see VERA_BIRTHDAY). */
  birthday: boolean;
  /** YYYY-MM-DD, for once-a-day / once-a-year moments. */
  day: string;
}

/** VERA's birthday, month-day (her v1 went live on 24 November). */
export const VERA_BIRTHDAY = "11-24";

/**
 * Morning coffee before 10:00 (from 05:00), focused afternoon 12–18, the lamp
 * from 18:00, sleepy after 22:00 (until 05:00).
 */
export function timeOfDay(d: Date): DayContext {
  const hour = d.getHours() + d.getMinutes() / 60;
  const part: DayPart = hour >= 22 || hour < 5 ? "late" : hour < 10 ? "morning" : hour < 12 ? "midday" : hour < 18 ? "afternoon" : "evening";
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return {
    part,
    hour,
    fridayAfternoon: d.getDay() === 5 && hour >= 14 && hour < 19,
    december: d.getMonth() === 11,
    birthday: `${mm}-${dd}` === VERA_BIRTHDAY,
    day: `${d.getFullYear()}-${mm}-${dd}`,
  };
}

let clockFn: () => Date = () => new Date();

/** Swap the wall clock (lab time simulation, tests); null restores the real one. */
export function setPersonalityClock(fn: (() => Date) | null): void {
  clockFn = fn ?? (() => new Date());
}

export function now(): DayContext {
  return timeOfDay(clockFn());
}
