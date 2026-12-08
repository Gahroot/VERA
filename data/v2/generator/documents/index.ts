/** Documents writer: SharePoint-like markdown library + index.csv under <raw>/documents. */
import { join } from "node:path";
import type { Model } from "../model.ts";
import { writeLeases } from "./leases.ts";
import { writeLoans } from "./loans.ts";
import { writeCorporate } from "./corporate.ts";
import { writeEvents } from "./events.ts";
import { writeOps, type NoiFn } from "./ops.ts";
import { DocWriter, resetDir, type DocFact } from "./util.ts";

/** `noi` (optional): booked monthly property NOI in cents, so compliance certificates match the GL. */
export function writeDocuments(m: Model, raw: string, noi?: NoiFn): { count: number; bytes: number; facts: DocFact[] } {
  const root = join(raw, "documents");
  resetDir(root);
  const w = new DocWriter(m, root);
  writeLeases(w);
  writeLoans(w);
  writeCorporate(w);
  writeOps(w, noi);
  writeEvents(w);
  w.finish();
  return { count: w.rows.length, bytes: w.bytes, facts: w.facts };
}
