import { z } from "zod";
import { UuidSchema } from "./common.js";

/**
 * Why several records a reference matched are one site or one tenant split into records: one
 * street address, one shared recorded name, a plural umbrella name, or one tenant's name.
 */
export const SameSiteBasisSchema = z.enum([
  "street_address",
  "shared_name",
  "umbrella_name",
  "tenant_name",
]);
export type SameSiteBasis = z.infer<typeof SameSiteBasisSchema>;

/** At most this many records of one site are answered together; more stay a question. */
export const MAX_SAME_SITE_RECORDS = 12;

/**
 * A reference naming one site split into records, answered once per record. Each record was
 * resolved by its canonical id and authorized on its own, so a hidden one is `unavailable`.
 */
export function sameSiteRecordsSchema<T extends z.ZodType>(inner: T) {
  return z
    .object({
      outcome: z.literal("same_site_records"),
      basis: SameSiteBasisSchema,
      records: z
        .array(
          z
            .object({
              entity_id: UuidSchema,
              display_name: z.string().min(1).max(500),
              result: inner,
            })
            .strict(),
        )
        .min(2)
        .max(MAX_SAME_SITE_RECORDS),
    })
    .strict();
}
