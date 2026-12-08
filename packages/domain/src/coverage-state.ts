/** The coverage states a snapshot can report. */
export type ReportedCoverageState = "complete" | "partial" | "stale" | "missing" | "denied";

/** The latest ingestion run started for a coverage snapshot's scope, as of the read's known time. */
export interface CoverageScopeLatestRun {
  readonly connector_key: string;
  readonly started_at: string;
}

/**
 * A Microsoft Graph denial captured before the scope's latest run started describes an earlier
 * attempt that the latest run has superseded, so it reads as partial rather than repeating the
 * stale denial. A denial from the current run, and every other connector, are unchanged. This only
 * changes the reported coverage state; it never grants access to anything.
 */
export function effectiveCoverageState(
  snapshot: { readonly state: ReportedCoverageState; readonly captured_at: string },
  latestRun: CoverageScopeLatestRun | null,
): ReportedCoverageState {
  if (snapshot.state !== "denied" || latestRun === null) return snapshot.state;
  if (
    latestRun.connector_key === "microsoft-graph" &&
    Date.parse(snapshot.captured_at) < Date.parse(latestRun.started_at)
  )
    return "partial";
  return snapshot.state;
}
