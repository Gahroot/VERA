import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  isEffectiveAt,
  normalizeInstant,
  normalizeTimeZone,
  ReportingPeriodSchema,
  reportingPeriodToValidTime,
  startOfLocalDate,
  ValidTimeSchema,
} from "./time.js";

const PROPERTY_OPTIONS = { numRuns: 150, seed: 2_026_080_502 } as const;
const MIN_DATE = new Date("2000-01-01T00:00:00.000Z");
const MAX_DATE = new Date("2035-12-30T00:00:00.000Z");
const timeZoneArbitrary = fc.constantFrom(
  "UTC",
  "America/New_York",
  "America/Los_Angeles",
  "Europe/London",
  "Europe/Berlin",
  "Asia/Kathmandu",
  "Australia/Lord_Howe",
  "Pacific/Auckland",
);
const localDateArbitrary = fc
  .date({ min: MIN_DATE, max: MAX_DATE, noInvalidDate: true })
  .map((date) => date.toISOString().slice(0, 10));

function localDateAt(instant: string | number, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-US-u-ca-iso8601-nu-latn", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(instant));
  const part = (type: Intl.DateTimeFormatPartTypes): string => {
    const value = parts.find((candidate) => candidate.type === type)?.value;
    if (value === undefined) throw new Error(`missing ${type}`);
    return value;
  };
  return `${part("year")}-${part("month")}-${part("day")}`;
}

function nextLocalDate(localDate: string): string {
  const date = new Date(`${localDate}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

describe("date boundary and timezone properties", () => {
  it("resolves the first instant of each generated local date", () => {
    fc.assert(
      fc.property(localDateArbitrary, timeZoneArbitrary, (localDate, timeZone) => {
        const normalizedZone = normalizeTimeZone(` ${timeZone} `);
        const boundary = startOfLocalDate(localDate, normalizedZone);
        const boundaryMilliseconds = Date.parse(boundary);

        expect(normalizeInstant(boundary)).toBe(boundary);
        expect(localDateAt(boundary, normalizedZone)).toBe(localDate);
        expect(localDateAt(boundaryMilliseconds - 1, normalizedZone)).not.toBe(localDate);
      }),
      PROPERTY_OPTIONS,
    );
  });

  it("keeps reporting periods end-exclusive across offset and DST changes", () => {
    fc.assert(
      fc.property(localDateArbitrary, timeZoneArbitrary, (startDate, timeZone) => {
        const endDate = nextLocalDate(startDate);
        const period = ReportingPeriodSchema.parse({
          calendar_key: "property-calendar",
          period_key: startDate,
          kind: "day",
          label: startDate,
          start_date: startDate,
          end_date_exclusive: endDate,
          time_zone: timeZone,
        });
        const interval = reportingPeriodToValidTime(period);
        const start = Date.parse(interval.start);
        const end = Date.parse(interval.end ?? "");
        const durationHours = (end - start) / 3_600_000;

        expect(localDateAt(interval.start, timeZone)).toBe(startDate);
        expect(localDateAt(interval.end ?? "", timeZone)).toBe(endDate);
        expect(durationHours).toBeGreaterThan(22);
        expect(durationHours).toBeLessThan(26);
        expect(isEffectiveAt(interval, interval.start)).toBe(true);
        expect(isEffectiveAt(interval, new Date(end - 1).toISOString())).toBe(true);
        expect(isEffectiveAt(interval, interval.end ?? "")).toBe(false);
      }),
      PROPERTY_OPTIONS,
    );
  });

  it("enforces half-open boundaries for arbitrary positive instant ranges", () => {
    fc.assert(
      fc.property(
        fc.date({ min: MIN_DATE, max: MAX_DATE, noInvalidDate: true }),
        fc.integer({ min: 1, max: 31 * 24 * 60 * 60 * 1_000 }),
        (startDate, durationMilliseconds) => {
          const start = startDate.toISOString();
          const endMilliseconds = startDate.valueOf() + durationMilliseconds;
          const end = new Date(endMilliseconds).toISOString();
          const interval = ValidTimeSchema.parse({ start, end });

          expect(isEffectiveAt(interval, start)).toBe(true);
          expect(isEffectiveAt(interval, new Date(endMilliseconds - 1).toISOString())).toBe(true);
          expect(isEffectiveAt(interval, end)).toBe(false);
        },
      ),
      PROPERTY_OPTIONS,
    );
  });
});
