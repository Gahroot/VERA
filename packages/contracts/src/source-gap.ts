import { z } from "zod";
import { LocalDateSchema } from "./common.js";

/**
 * Value-free marker a governed read sets when the source itself does not hold what was asked (a
 * board with no stored history before a date, a Yardi feed the company does not receive, a ledger
 * window before the stored history). Set only from actor-independent facts about the source,
 * never for a hidden or withheld read, so it can never disclose or excuse an authorization gap.
 */
export const SourceGapMarkerSchema = z
  .object({
    source: z.enum(["yardi", "monday"]),
    reason: z.enum(["before_stored_history", "feed_not_received"]),
    /** The earliest date the source's stored data covers, when known. */
    available_from: LocalDateSchema.nullable(),
  })
  .strict();
export type SourceGapMarker = z.infer<typeof SourceGapMarkerSchema>;
