import { extendZodWithOpenApi } from "@asteasolutions/zod-to-openapi";
import { z } from "zod";

/**
 * Teaches Zod the `.openapi()` metadata method.
 *
 * Idempotent and safe to call from every module that needs it: the extension checks for its own
 * marker before patching, so import order never matters.
 */
extendZodWithOpenApi(z);

/**
 * Registers a self-referential schema under a component name so it emits a `$ref`.
 *
 * OpenAPI generation walks a schema tree eagerly. A `z.lazy` schema that references itself has no
 * bottom, so the generator recurses until the stack is exhausted — the schema is still valid, it
 * simply cannot be expressed inline. Naming it makes the generator emit `$ref: '#/.../<name>'` at
 * the cycle instead of expanding forever, which is also the correct OpenAPI representation.
 *
 * Apply this at the **definition site**. `.openapi()` returns a new schema instance, so naming a
 * recursive schema from outside leaves the inner self-reference pointing at the unnamed original
 * and the cycle remains.
 *
 * Runtime parsing is unchanged: this attaches document metadata only.
 */
export function withOpenApiRecursionRef<TSchema extends z.ZodType>(
  schema: TSchema,
  componentName: string,
): TSchema {
  return (schema as unknown as { openapi: (name: string) => TSchema }).openapi(componentName);
}
