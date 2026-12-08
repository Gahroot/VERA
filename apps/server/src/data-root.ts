/**
 * The one data-root setting shared by the canonical store and the legacy engine, so no run can
 * read two datasets at once.
 *
 *   VERA_DATA_ROOT=<raw dir>   explicit raw root (aliases, older names: VERA_DATA_DIR, VERA_STORE_DIR)
 *   VERA_STORE=v2              data/v2/raw (when its manifest exists)
 *   default                    data/synthetic/raw (v1)
 */
import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

export const REPO_ROOT = resolve(import.meta.dirname, "../../..");
export const V1_ROOT = join(REPO_ROOT, "data/synthetic/raw");
export const V2_ROOT = join(REPO_ROOT, "data/v2/raw");

/** The explicit root from the environment, if any. */
export function explicitDataRoot(): string | undefined {
  const explicit = process.env.VERA_DATA_ROOT ?? process.env.VERA_DATA_DIR ?? process.env.VERA_STORE_DIR;
  return explicit ? resolve(explicit) : undefined;
}

let runtimeRoot: string | undefined;
/** Switch the running app's data root (the operator's dataset switch); undefined returns to the environment's root. */
export function setDataRoot(root: string | undefined): void {
  runtimeRoot = root ? resolve(root) : undefined;
}

export function dataRoot(): string {
  if (runtimeRoot) return runtimeRoot;
  const explicit = explicitDataRoot();
  if (explicit) return explicit;
  if (process.env.VERA_STORE === "v2" && existsSync(join(V2_ROOT, "manifest.json"))) return V2_ROOT;
  return V1_ROOT;
}

const layoutCache = new Map<string, boolean>();
/**
 * Whether a raw root has the flat v1 export layout the legacy engine tools were written for
 * (accounting/<record>_<period>.csv at the top level). v2 nests exports in folders with other
 * names, where the legacy tools would silently read nothing; they are hidden there.
 */
export function legacyLayout(root = dataRoot()): boolean {
  let hit = layoutCache.get(root);
  if (hit === undefined) {
    let files: string[] = [];
    try {
      files = readdirSync(join(root, "accounting"));
    } catch {
      files = [];
    }
    hit = files.includes("properties.csv") && files.some((f) => /^gl_detail_\d{4}-\d{2}\.csv$/.test(f)) && files.some((f) => /^rent_roll_\d{4}-\d{2}\.csv$/.test(f));
    layoutCache.set(root, hit);
  }
  return hit;
}

/** Whether a raw root is the v2 enterprise (data/v2/raw or one of data/v2/variants/<name>/raw). */
export function isV2Root(root = dataRoot()): boolean {
  return root.startsWith(join(REPO_ROOT, "data/v2/"));
}

/** v2 evidence sets on disk: "v2" (base) plus "v2:<name>" for each data/v2/variants/<name>/raw with a manifest. */
export function v2Variants(): { id: string; root: string }[] {
  if (!existsSync(join(V2_ROOT, "manifest.json"))) return [];
  const dir = join(REPO_ROOT, "data/v2/variants");
  let names: string[] = [];
  try {
    names = readdirSync(dir).filter((n) => existsSync(join(dir, n, "raw", "manifest.json")));
  } catch {
    names = [];
  }
  return [{ id: "v2", root: V2_ROOT }, ...names.sort().map((n) => ({ id: `v2:${n}`, root: join(dir, n, "raw") }))];
}
