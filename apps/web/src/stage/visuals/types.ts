import type { ScenarioOutput, Visual } from "@vera/investigation";

export type VisualOf<T extends Visual["type"]> = Extract<Visual, { type: T }>;

export type { ScenarioOutput };

/**
 * Wired by the coordinator to the server's scenario tool. Gets the full
 * assumption set (decimal strings by key) plus which visual asked, so the
 * caller can merge the visual's `baseArgs` and call its `scenarioTool`.
 */
export type ScenarioHandler = (
  assumptions: Record<string, string>,
  context: { investigationId: string; visualId: string; scenarioTool?: string | undefined; baseArgs?: Record<string, unknown> | undefined },
) => Promise<ScenarioOutput[]>;
