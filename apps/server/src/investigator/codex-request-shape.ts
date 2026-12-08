import { type Provider, usesResponsesLite } from "@prestyj/ai";
import { z } from "zod";

/**
 * Request-shape switches for the ChatGPT (Codex) route.
 *
 * `@prestyj/ai` sends GPT-6 models in the Responses-Lite shape with strict tool schemas. Lite
 * allows one tool call per response, so a question that needs several independent reads pays one
 * model turn per read; strict mode makes the model carry every optional field as `null`, which
 * costs output tokens and 0.6-1 s per request. The source runtime measured 0.74 tool calls per model turn on
 * the live-stack replay, so both are worth turning off.
 *
 * The settings are deliberately not pinned governance values: they change how a request is
 * shaped, not what the model may do. Every call still passes the same argument validation, tool
 * budget, concurrency gate, loop guard and authorization, and a mixed batch still runs its
 * state-changing tools one at a time.
 *
 * - `auto` (default) and `off`: let the model batch independent reads / use plain schemas.
 * - `on`: the previous request shape, kept as a no-deploy rollback.
 */
export const CODEX_SHAPE_SETTINGS = ["auto", "on", "off"] as const;
export const CodexShapeSettingSchema = z.enum(CODEX_SHAPE_SETTINGS);
export type CodexShapeSetting = z.infer<typeof CodexShapeSettingSchema>;

export interface CodexShapeSettings {
  readonly responsesLite?: CodexShapeSetting | undefined;
  readonly strictTools?: CodexShapeSetting | undefined;
}

/** Overrides handed to the agent. An absent key leaves the transport's own default in force. */
export interface CodexRequestShape {
  readonly responsesLite?: boolean;
  readonly strictTools?: boolean;
}

export interface CodexRoute {
  readonly provider: Provider;
  readonly model: string;
  /** The run carries a ChatGPT account, which is what selects the Codex endpoint. */
  readonly codexAccount: boolean;
}

export function resolveCodexRequestShape(
  settings: CodexShapeSettings,
  route: CodexRoute,
): CodexRequestShape {
  // Other providers, and OpenAI API-key runs, are not Codex requests: leave them untouched.
  if (route.provider !== "openai" || !route.codexAccount) return {};
  return {
    // Lite is a model-family property; forcing it onto a model outside the family is wrong.
    ...(usesResponsesLite(route.model)
      ? { responsesLite: (settings.responsesLite ?? "auto") === "on" }
      : {}),
    strictTools: (settings.strictTools ?? "auto") === "on",
  };
}
