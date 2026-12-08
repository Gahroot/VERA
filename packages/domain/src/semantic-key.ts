import { createHash } from "node:crypto";
import type { SemanticFactContext } from "@vera/contracts";

export type CanonicalValue =
  | null
  | boolean
  | number
  | string
  | readonly CanonicalValue[]
  | { readonly [key: string]: CanonicalValue };

function canonicalizeNumber(value: number): string {
  if (!Number.isFinite(value)) {
    throw new TypeError("canonical JSON cannot contain non-finite numbers");
  }
  return Object.is(value, -0) ? "0" : JSON.stringify(value);
}

export function canonicalJson(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") return canonicalizeNumber(value);
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const entries = Object.entries(record)
      .filter(([, member]) => member !== undefined)
      .sort(([left], [right]) => left.localeCompare(right));
    return `{${entries
      .map(([key, member]) => `${JSON.stringify(key)}:${canonicalJson(member)}`)
      .join(",")}}`;
  }
  throw new TypeError(`unsupported canonical JSON value: ${typeof value}`);
}

export function sha256Hex(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

export function canonicalSha256(value: unknown): string {
  return sha256Hex(canonicalJson(value));
}

export function createSemanticFactKey(context: SemanticFactContext): string {
  const dimensions = Object.fromEntries(
    Object.entries(context.dimensions).sort(([left], [right]) => left.localeCompare(right)),
  );

  return canonicalSha256({
    entity_id: context.entity_id,
    entity_type: context.entity_type,
    fact_definition: `${context.predicate_key}@${context.fact_definition_version}`,
    scenario: context.scenario,
    period: context.period,
    effective_interval: context.effective_interval,
    grain: context.grain,
    dimensions,
    unit: context.unit,
    currency: context.currency,
    metric_definition_version: context.metric_definition_version,
  });
}

export function deterministicUuid(seed: string): string {
  const hex = sha256Hex(seed).slice(0, 32).split("");
  hex[12] = "5";
  const variant = Number.parseInt(hex[16] ?? "0", 16);
  hex[16] = ((variant & 0x3) | 0x8).toString(16);
  const joined = hex.join("");
  return `${joined.slice(0, 8)}-${joined.slice(8, 12)}-${joined.slice(12, 16)}-${joined.slice(16, 20)}-${joined.slice(20)}`;
}

/**
 * Stable receipt for one webhook delivery, shared by the HTTP ingress that records the dispatch and
 * the worker that executes it. An exact provider retry produces the same ID, so replays deduplicate.
 */
export function webhookInvocationId(sourceKey: string, deliveryId: string): string {
  return `webhook:${sha256Hex(`${sourceKey}\u0000${deliveryId}`)}`;
}
