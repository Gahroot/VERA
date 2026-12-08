/** Dev check (writes the same documents as generate.ts): pnpm tsx data/v2/generator/documents/run.ts [--variant=name] [--facts] */
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildModel } from "../model.ts";
import type { VariantName } from "../model/types.ts";
import { buildBooks } from "../accounting/books.ts";
import { COA } from "../accounting/coa.ts";
import { writeDocuments } from "./index.ts";

const V2 = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const name = (process.argv.find((a) => a.startsWith("--variant="))?.split("=")[1] ?? "base") as VariantName;
const m = buildModel(undefined, name);
const t0 = Date.now();
// same booked NOI as generate.ts, so compliance certificates match the GL
const B = buildBooks(m);
const noiAccts = COA.filter((a) => a.in_noi).map((a) => a.code);
const r = writeDocuments(m, name === "base" ? join(V2, "raw") : join(V2, "variants", name, "raw"), (p, i) => -noiAccts.reduce((s, a) => s + (B.ledger.act.get(`${p}|${a}|${i}`) ?? 0), 0));
console.log(`[${name}] documents ${r.count}, ${(r.bytes / 1e6).toFixed(1)} MB, ${Date.now() - t0} ms, facts ${r.facts.length}`);
if (process.argv.includes("--facts")) for (const f of r.facts) console.log(`  ${f.kind}: ${f.detail} (${f.doc_id})`);
