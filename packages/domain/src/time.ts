import {
  InstantSchema,
  LocalDateSchema,
  NonEmptyKeySchema,
  type TimeInterval,
  UuidSchema,
} from "@vera/contracts";
import { z } from "zod";

declare const instantRole: unique symbol;

type RoleInstant<Role extends string> = string & { readonly [instantRole]: Role };

export type ValidTimeInstant = RoleInstant<"valid_time">;
export type KnownTime = RoleInstant<"known_time">;
export type SourceModifiedTime = RoleInstant<"source_modified_time">;
export type ObservationTime = RoleInstant<"observation_time">;
export type RecordedTime = RoleInstant<"recorded_time">;

export function parseInstant(value: string): Date {
  const parsed = InstantSchema.parse(value);
  const date = new Date(parsed);
  if (Number.isNaN(date.valueOf())) {
    throw new RangeError("invalid instant");
  }
  return date;
}

export function normalizeInstant(value: string | Date): string {
  const date = typeof value === "string" ? parseInstant(value) : value;
  if (Number.isNaN(date.valueOf())) {
    throw new RangeError("invalid instant");
  }
  return date.toISOString();
}

const CanonicalInstantSchema = InstantSchema.transform((value) => normalizeInstant(value));

export const ValidTimeInstantSchema = CanonicalInstantSchema.transform(
  (value) => value as ValidTimeInstant,
);
export const KnownTimeSchema = CanonicalInstantSchema.transform((value) => value as KnownTime);
export const SourceModifiedTimeSchema = CanonicalInstantSchema.transform(
  (value) => value as SourceModifiedTime,
);
export const ObservationTimeSchema = CanonicalInstantSchema.transform(
  (value) => value as ObservationTime,
);
export const RecordedTimeSchema = CanonicalInstantSchema.transform(
  (value) => value as RecordedTime,
);

export const ValidTimeSchema = z
  .object({
    start: ValidTimeInstantSchema,
    end: ValidTimeInstantSchema.nullable(),
  })
  .strict()
  .superRefine((value, context) => {
    if (
      value.end !== null &&
      parseInstant(value.end).valueOf() <= parseInstant(value.start).valueOf()
    ) {
      context.addIssue({ code: "custom", message: "end must be after start", path: ["end"] });
    }
  });

export const BitemporalQuerySchema = z
  .object({
    valid_at: ValidTimeInstantSchema,
    known_at: KnownTimeSchema,
  })
  .strict();

export const SourceTimeSchema = z
  .object({
    source_modified_at: SourceModifiedTimeSchema.nullable(),
    observed_at: ObservationTimeSchema,
  })
  .strict();

export const TIME_ZONE_DISAMBIGUATION = "first_instant_of_local_date" as const;

function canonicalTimeZone(value: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: value }).resolvedOptions().timeZone;
}

export const TimeZoneSchema = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .superRefine((value, context) => {
    if (/^[+-]\d{2}:\d{2}$/u.test(value)) {
      context.addIssue({
        code: "custom",
        message: "expected an IANA time zone, not a fixed offset",
      });
      return;
    }
    try {
      canonicalTimeZone(value);
    } catch {
      context.addIssue({ code: "custom", message: "expected an IANA time zone" });
    }
  })
  .transform((value) => canonicalTimeZone(value));

export function normalizeTimeZone(value: string): string {
  return TimeZoneSchema.parse(value);
}

export const ReportingPeriodKindSchema = z.enum([
  "day",
  "week",
  "month",
  "quarter",
  "year",
  "custom",
]);

export const ReportingPeriodSchema = z
  .object({
    calendar_key: NonEmptyKeySchema,
    period_key: NonEmptyKeySchema,
    kind: ReportingPeriodKindSchema,
    label: z.string().trim().min(1).max(256),
    start_date: LocalDateSchema,
    end_date_exclusive: LocalDateSchema,
    time_zone: TimeZoneSchema,
  })
  .strict()
  .superRefine((value, context) => {
    if (value.end_date_exclusive <= value.start_date) {
      context.addIssue({
        code: "custom",
        message: "end_date_exclusive must be after start_date",
        path: ["end_date_exclusive"],
      });
    }
  });

export const ReportingPeriodStateSchema = z.enum(["open", "soft_closed", "closed", "reopened"]);

export const ReportingPeriodStateTransitionSchema = z
  .object({
    transition_id: UuidSchema,
    period_key: NonEmptyKeySchema,
    state: ReportingPeriodStateSchema,
    effective_at: ValidTimeInstantSchema,
    recorded_at: RecordedTimeSchema,
    supersedes_transition_id: UuidSchema.nullable(),
    reason: z.string().trim().min(1).max(1_000),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.transition_id === value.supersedes_transition_id) {
      context.addIssue({
        code: "custom",
        message: "a transition cannot supersede itself",
        path: ["supersedes_transition_id"],
      });
    }
  });

export const ClosedReportingPeriodSchema = z
  .object({
    reporting_period: ReportingPeriodSchema,
    state_transition: ReportingPeriodStateTransitionSchema,
  })
  .strict()
  .superRefine((value, context) => {
    if (value.reporting_period.period_key !== value.state_transition.period_key) {
      context.addIssue({
        code: "custom",
        message: "state transition must belong to the reporting period",
        path: ["state_transition", "period_key"],
      });
    }
    if (
      value.state_transition.state !== "soft_closed" &&
      value.state_transition.state !== "closed"
    ) {
      context.addIssue({
        code: "custom",
        message: "closed reporting periods require a soft_closed or closed transition",
        path: ["state_transition", "state"],
      });
    }
  });

export type ValidTime = z.infer<typeof ValidTimeSchema>;
export type BitemporalQuery = z.infer<typeof BitemporalQuerySchema>;
export type SourceTime = z.infer<typeof SourceTimeSchema>;
export type ReportingPeriodKind = z.infer<typeof ReportingPeriodKindSchema>;
export type ReportingPeriod = z.infer<typeof ReportingPeriodSchema>;
export type ReportingPeriodState = z.infer<typeof ReportingPeriodStateSchema>;
export type ReportingPeriodStateTransition = z.infer<typeof ReportingPeriodStateTransitionSchema>;
export type ClosedReportingPeriod = z.infer<typeof ClosedReportingPeriodSchema>;

export function isEffectiveAt(interval: TimeInterval, validAt: string): boolean {
  const candidate = parseInstant(validAt).valueOf();
  const start = parseInstant(interval.start).valueOf();
  const end =
    interval.end === null ? Number.POSITIVE_INFINITY : parseInstant(interval.end).valueOf();
  return start <= candidate && candidate < end;
}

export function isKnownAt(recordedAt: string, knownAt: string): boolean {
  return parseInstant(recordedAt).valueOf() <= parseInstant(knownAt).valueOf();
}

export function ageSeconds(observedAt: string, validAt: string): number {
  return Math.max(
    0,
    (parseInstant(validAt).valueOf() - parseInstant(observedAt).valueOf()) / 1_000,
  );
}

const localDateFormatters = new Map<string, Intl.DateTimeFormat>();

function localDateAt(epochMilliseconds: number, timeZone: string): string {
  let formatter = localDateFormatters.get(timeZone);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat("en-US-u-ca-iso8601-nu-latn", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    localDateFormatters.set(timeZone, formatter);
  }

  const parts = formatter.formatToParts(new Date(epochMilliseconds));
  const year = parts.find((part) => part.type === "year")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  const day = parts.find((part) => part.type === "day")?.value;
  if (year === undefined || month === undefined || day === undefined) {
    throw new RangeError("runtime could not format a local date");
  }
  return `${year}-${month}-${day}`;
}

export function startOfLocalDate(localDate: string, timeZone: string): string {
  const date = LocalDateSchema.parse(localDate);
  const zone = normalizeTimeZone(timeZone);
  const nominalUtc = Date.parse(`${date}T00:00:00.000Z`);
  const searchRadiusMilliseconds = 36 * 60 * 60 * 1_000;
  let lower = nominalUtc - searchRadiusMilliseconds;
  let upper = nominalUtc + searchRadiusMilliseconds;

  while (lower < upper) {
    const midpoint = Math.floor((lower + upper) / 2);
    if (localDateAt(midpoint, zone) < date) {
      lower = midpoint + 1;
    } else {
      upper = midpoint;
    }
  }

  if (localDateAt(lower, zone) !== date) {
    throw new RangeError(`local date ${date} does not exist in ${zone}`);
  }
  return normalizeInstant(new Date(lower));
}

export function reportingPeriodToValidTime(period: ReportingPeriod): ValidTime {
  const parsed = ReportingPeriodSchema.parse(period);
  return ValidTimeSchema.parse({
    start: startOfLocalDate(parsed.start_date, parsed.time_zone),
    end: startOfLocalDate(parsed.end_date_exclusive, parsed.time_zone),
  });
}

export function isClosedReportingPeriodState(state: ReportingPeriodState): boolean {
  return state === "soft_closed" || state === "closed";
}

export function resolveReportingPeriodState(
  transitions: readonly ReportingPeriodStateTransition[],
  periodKey: string,
  effectiveAt: string,
  knownAt: string,
): ReportingPeriodStateTransition | null {
  const effectiveTime = parseInstant(ValidTimeInstantSchema.parse(effectiveAt)).valueOf();
  const knowledgeTime = parseInstant(KnownTimeSchema.parse(knownAt)).valueOf();

  return (
    transitions
      .map((transition) => ReportingPeriodStateTransitionSchema.parse(transition))
      .filter(
        (transition) =>
          transition.period_key === periodKey &&
          parseInstant(transition.effective_at).valueOf() <= effectiveTime &&
          parseInstant(transition.recorded_at).valueOf() <= knowledgeTime,
      )
      .sort((left, right) => {
        const byEffectiveTime =
          parseInstant(right.effective_at).valueOf() - parseInstant(left.effective_at).valueOf();
        if (byEffectiveTime !== 0) return byEffectiveTime;
        const byRecordedTime =
          parseInstant(right.recorded_at).valueOf() - parseInstant(left.recorded_at).valueOf();
        return byRecordedTime === 0
          ? right.transition_id.localeCompare(left.transition_id)
          : byRecordedTime;
      })[0] ?? null
  );
}

export interface Clock {
  now(): Date;
}

export const systemClock: Clock = Object.freeze({
  now: () => new Date(),
});
