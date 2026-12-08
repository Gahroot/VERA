import { describe, expect, it } from "vitest";
import {
  BitemporalQuerySchema,
  ClosedReportingPeriodSchema,
  isClosedReportingPeriodState,
  isEffectiveAt,
  KnownTimeSchema,
  normalizeTimeZone,
  ObservationTimeSchema,
  ReportingPeriodSchema,
  ReportingPeriodStateTransitionSchema,
  reportingPeriodToValidTime,
  resolveReportingPeriodState,
  SourceModifiedTimeSchema,
  SourceTimeSchema,
  startOfLocalDate,
  ValidTimeSchema,
} from "./time.js";

const transitionIds = {
  open: "11111111-1111-5111-8111-111111111111",
  close: "22222222-2222-5222-8222-222222222222",
  correction: "33333333-3333-5333-8333-333333333333",
  reopen: "44444444-4444-5444-8444-444444444444",
  restatement: "55555555-5555-5555-8555-555555555555",
} as const;

describe("time semantics", () => {
  it("normalizes role-specific instants without conflating their meaning", () => {
    expect(KnownTimeSchema.parse("2026-08-03T08:15:00-04:00")).toBe("2026-08-03T12:15:00.000Z");
    expect(SourceModifiedTimeSchema.parse("2026-08-03T12:15:00Z")).toBe("2026-08-03T12:15:00.000Z");
    expect(ObservationTimeSchema.parse("2026-08-03T12:16:00Z")).toBe("2026-08-03T12:16:00.000Z");

    expect(
      SourceTimeSchema.parse({
        source_modified_at: "2026-08-03T12:20:00Z",
        observed_at: "2026-08-03T12:16:00Z",
      }),
    ).toEqual({
      source_modified_at: "2026-08-03T12:20:00.000Z",
      observed_at: "2026-08-03T12:16:00.000Z",
    });
  });

  it("keeps valid and known query coordinates independent", () => {
    expect(
      BitemporalQuerySchema.parse({
        valid_at: "2025-12-31T23:59:59Z",
        known_at: "2026-08-03T12:00:00Z",
      }),
    ).toEqual({
      valid_at: "2025-12-31T23:59:59.000Z",
      known_at: "2026-08-03T12:00:00.000Z",
    });
  });

  it("uses half-open valid-time intervals", () => {
    const interval = ValidTimeSchema.parse({
      start: "2026-01-01T00:00:00Z",
      end: "2026-02-01T00:00:00Z",
    });

    expect(isEffectiveAt(interval, interval.start)).toBe(true);
    expect(isEffectiveAt(interval, "2026-01-31T23:59:59.999Z")).toBe(true);
    expect(isEffectiveAt(interval, interval.end ?? "")).toBe(false);
    expect(
      ValidTimeSchema.safeParse({
        start: "2026-02-01T00:00:00Z",
        end: "2026-02-01T00:00:00Z",
      }).success,
    ).toBe(false);
  });

  it("requires explicit IANA zones and resolves local date boundaries through DST", () => {
    expect(normalizeTimeZone(" America/New_York ")).toBe("America/New_York");
    expect(() => normalizeTimeZone("local")).toThrow();
    expect(() => normalizeTimeZone("+05:30")).toThrow();
    expect(startOfLocalDate("2026-03-08", "America/New_York")).toBe("2026-03-08T05:00:00.000Z");
    expect(startOfLocalDate("2026-03-09", "America/New_York")).toBe("2026-03-09T04:00:00.000Z");
    expect(startOfLocalDate("2026-01-01", "Asia/Kathmandu")).toBe("2025-12-31T18:15:00.000Z");
  });

  it("rejects a local reporting boundary that a zone skipped", () => {
    expect(() => startOfLocalDate("2011-12-30", "Pacific/Apia")).toThrow(
      "local date 2011-12-30 does not exist in Pacific/Apia",
    );
  });

  it("models reporting periods as end-exclusive local-date ranges", () => {
    const period = ReportingPeriodSchema.parse({
      calendar_key: "us-gaap-calendar",
      period_key: "2026-03",
      kind: "month",
      label: "March 2026",
      start_date: "2026-03-01",
      end_date_exclusive: "2026-04-01",
      time_zone: "America/New_York",
    });

    expect(reportingPeriodToValidTime(period)).toEqual({
      start: "2026-03-01T05:00:00.000Z",
      end: "2026-04-01T04:00:00.000Z",
    });
    expect(
      ReportingPeriodSchema.safeParse({
        ...period,
        end_date_exclusive: period.start_date,
      }).success,
    ).toBe(false);
  });

  it("binds a closed-state snapshot to its reporting period", () => {
    const reportingPeriod = ReportingPeriodSchema.parse({
      calendar_key: "us-gaap-calendar",
      period_key: "2026-03",
      kind: "month",
      label: "March 2026",
      start_date: "2026-03-01",
      end_date_exclusive: "2026-04-01",
      time_zone: "America/New_York",
    });
    const stateTransition = ReportingPeriodStateTransitionSchema.parse({
      transition_id: transitionIds.close,
      period_key: "2026-03",
      state: "closed",
      effective_at: "2026-04-06T13:00:00Z",
      recorded_at: "2026-04-06T13:05:00Z",
      supersedes_transition_id: transitionIds.open,
      reason: "Controller approved the close",
    });

    expect(
      ClosedReportingPeriodSchema.parse({
        reporting_period: reportingPeriod,
        state_transition: stateTransition,
      }).state_transition.state,
    ).toBe("closed");
    expect(
      ClosedReportingPeriodSchema.safeParse({
        reporting_period: reportingPeriod,
        state_transition: { ...stateTransition, state: "reopened" },
      }).success,
    ).toBe(false);
  });

  it("resolves period close state at both effective and known time", () => {
    const transitions = [
      ReportingPeriodStateTransitionSchema.parse({
        transition_id: transitionIds.open,
        period_key: "2026-03",
        state: "open",
        effective_at: "2026-03-01T05:00:00Z",
        recorded_at: "2026-03-01T12:00:00Z",
        supersedes_transition_id: null,
        reason: "Period opened",
      }),
      ReportingPeriodStateTransitionSchema.parse({
        transition_id: transitionIds.close,
        period_key: "2026-03",
        state: "closed",
        effective_at: "2026-04-06T13:00:00Z",
        recorded_at: "2026-04-06T13:05:00Z",
        supersedes_transition_id: transitionIds.open,
        reason: "Controller approved the close",
      }),
      ReportingPeriodStateTransitionSchema.parse({
        transition_id: transitionIds.correction,
        period_key: "2026-03",
        state: "soft_closed",
        effective_at: "2026-04-06T13:00:00Z",
        recorded_at: "2026-04-07T10:00:00Z",
        supersedes_transition_id: transitionIds.close,
        reason: "Close classification corrected",
      }),
    ];

    expect(
      resolveReportingPeriodState(
        transitions,
        "2026-03",
        "2026-04-06T13:01:00Z",
        "2026-04-06T13:06:00Z",
      )?.state,
    ).toBe("closed");
    expect(
      resolveReportingPeriodState(
        transitions,
        "2026-03",
        "2026-04-06T13:01:00Z",
        "2026-04-07T10:01:00Z",
      )?.state,
    ).toBe("soft_closed");
    expect(
      resolveReportingPeriodState(
        transitions,
        "2026-03",
        "2026-04-06T12:59:00Z",
        "2026-04-07T10:01:00Z",
      )?.state,
    ).toBe("open");
    expect(isClosedReportingPeriodState("soft_closed")).toBe(true);
    expect(isClosedReportingPeriodState("closed")).toBe(true);
    expect(isClosedReportingPeriodState("reopened")).toBe(false);
  });

  it("reproduces reporting-period closing state after late reopening and correction records", () => {
    const reportingPeriod = ReportingPeriodSchema.parse({
      calendar_key: "us-gaap-calendar",
      period_key: "2026-03",
      kind: "month",
      label: "March 2026",
      start_date: "2026-03-01",
      end_date_exclusive: "2026-04-01",
      time_zone: "America/New_York",
    });
    const close = ReportingPeriodStateTransitionSchema.parse({
      transition_id: transitionIds.close,
      period_key: reportingPeriod.period_key,
      state: "closed",
      effective_at: "2026-04-06T13:00:00Z",
      recorded_at: "2026-04-06T13:05:00Z",
      supersedes_transition_id: transitionIds.open,
      reason: "Controller approved the close",
    });
    const lateReopening = ReportingPeriodStateTransitionSchema.parse({
      transition_id: transitionIds.reopen,
      period_key: reportingPeriod.period_key,
      state: "reopened",
      effective_at: "2026-04-08T13:00:00Z",
      recorded_at: "2026-04-10T09:00:00Z",
      supersedes_transition_id: transitionIds.close,
      reason: "Late posting required reopening",
    });
    const correctedRestatement = ReportingPeriodStateTransitionSchema.parse({
      transition_id: transitionIds.restatement,
      period_key: reportingPeriod.period_key,
      state: "soft_closed",
      effective_at: "2026-04-08T13:00:00Z",
      recorded_at: "2026-04-12T09:00:00Z",
      supersedes_transition_id: transitionIds.reopen,
      reason: "Reopening classification corrected after restatement",
    });
    const historicalCoordinates = [
      reportingPeriod.period_key,
      "2026-04-09T00:00:00Z",
      "2026-04-09T00:00:00Z",
    ] as const;

    const originalHistoricalState = resolveReportingPeriodState([close], ...historicalCoordinates);
    const reproducedHistoricalState = resolveReportingPeriodState(
      [close, lateReopening, correctedRestatement],
      ...historicalCoordinates,
    );

    expect(reproducedHistoricalState).toEqual(originalHistoricalState);
    expect(reproducedHistoricalState?.state).toBe("closed");
    expect(
      resolveReportingPeriodState(
        [close, lateReopening, correctedRestatement],
        reportingPeriod.period_key,
        "2026-04-09T00:00:00Z",
        "2026-04-11T00:00:00Z",
      )?.state,
    ).toBe("reopened");
    const correctedState = resolveReportingPeriodState(
      [close, lateReopening, correctedRestatement],
      reportingPeriod.period_key,
      "2026-04-09T00:00:00Z",
      "2026-04-13T00:00:00Z",
    );
    expect(correctedState?.state).toBe("soft_closed");
    expect(
      ClosedReportingPeriodSchema.parse({
        reporting_period: reportingPeriod,
        state_transition: correctedState,
      }).state_transition.transition_id,
    ).toBe(transitionIds.restatement);
  });

  it("rejects a self-superseding close-state transition", () => {
    expect(
      ReportingPeriodStateTransitionSchema.safeParse({
        transition_id: transitionIds.close,
        period_key: "2026-03",
        state: "closed",
        effective_at: "2026-04-06T13:00:00Z",
        recorded_at: "2026-04-06T13:05:00Z",
        supersedes_transition_id: transitionIds.close,
        reason: "Invalid self reference",
      }).success,
    ).toBe(false);
  });
});
