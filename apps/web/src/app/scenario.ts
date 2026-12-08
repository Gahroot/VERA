/** Live scenario recalculation: the server's scenario tool, never browser math. */
import type { InvestigationResult, Visual } from "@vera/investigation";
import type { ScenarioHandler } from "../stage";

export const liveScenario: ScenarioHandler = async (assumptions, context) => {
  if (!context.scenarioTool) throw new Error("This scenario has no recalculation tool.");
  const response = await fetch(`/api/tools/${encodeURIComponent(context.scenarioTool)}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ args: { ...(context.baseArgs ?? {}), ...assumptions } }),
  });
  const body = (await response.json().catch(() => ({}))) as Partial<InvestigationResult> & { error?: string };
  if (!response.ok) throw new Error(body.error ?? `The scenario tool failed (${response.status}).`);
  const scenario = body.visuals?.find((v): v is Extract<Visual, { type: "scenario" }> => v.type === "scenario");
  if (!scenario) throw new Error("The scenario tool returned no scenario outputs.");
  return scenario.outputs;
};
