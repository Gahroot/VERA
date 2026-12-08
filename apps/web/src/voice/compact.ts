import type { InvestigationResult } from "@vera/investigation";

/**
 * What the voice model gets back from a tool: enough to speak accurately
 * (headline, spoken line, every claim with its value, issues, coverage), not
 * the visuals or evidence, which the stage renders.
 */
export function compactResult(result: InvestigationResult) {
  // An investigation's report is long; the voice gets the checked spoken summary and the top findings.
  if (result.report) {
    return {
      investigationId: result.investigationId,
      headline: result.headline,
      spoken: result.spoken,
      findings: result.report.findings.slice(0, 5).map((f) => ({ rank: f.rank, kind: f.kind, title: f.title, values: f.values, verified: f.verified })),
      issues: result.issues.slice(0, 5).map((issue) => ({ kind: issue.kind, severity: issue.severity, text: issue.text })),
      coverage: result.coverage,
      confidence: result.report.confidence.level,
      instruction: "Say the spoken summary in your own words; every figure is checked. The full report is on screen.",
    };
  }
  return {
    investigationId: result.investigationId,
    headline: result.headline,
    spoken: result.spoken,
    claims: result.claims.map((claim) => ({
      kind: claim.kind,
      text: claim.text,
      ...(claim.value !== undefined ? { value: claim.value } : {}),
      ...(claim.unit ? { unit: claim.unit } : {}),
    })),
    issues: result.issues.map((issue) => ({ kind: issue.kind, severity: issue.severity, text: issue.text })),
    coverage: result.coverage,
    onScreen: result.visuals.map((visual) => visual.title),
  };
}

/** Loudness 0..1 from an analyser's waveform (RMS, scaled for speech). */
export function readLevel(analyser: AnalyserNode | undefined, buffer: Float32Array<ArrayBuffer> | undefined): number {
  if (!analyser || !buffer) return 0;
  analyser.getFloatTimeDomainData(buffer);
  let sum = 0;
  for (const sample of buffer) sum += sample * sample;
  const rms = Math.sqrt(sum / buffer.length);
  return Math.min(1, rms * 5);
}
