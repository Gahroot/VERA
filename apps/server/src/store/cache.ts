/**
 * Persisted store cache: the loaded SQLite image plus load metadata, keyed by
 * a hash of every raw file (path, size, mtime) and the store's own source code.
 * Lives in the OS temp dir (never under data/). Disable with VERA_STORE_CACHE=off.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import type { BoardInfo, RawLoad, RawTable, SourceFile } from "./loader.js";

const SOURCES = ["loader.ts", "views.ts", "index.ts", "csvfast.ts", "cache.ts"];

function walk(dir: string, out: string[] = []): string[] {
  let names: string[] = [];
  try {
    names = readdirSync(dir);
  } catch {
    return out;
  }
  for (const n of names) {
    const p = join(dir, n);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else out.push(`${relative(dir, p)}|${st.size}|${Math.round(st.mtimeMs)}`);
  }
  return out;
}

export const cacheEnabled = () => !/^(0|off|false|no)$/i.test(process.env.VERA_STORE_CACHE ?? "");

export function cacheKey(root: string): string {
  const h = createHash("sha256");
  for (const f of SOURCES) {
    const p = join(import.meta.dirname, f);
    if (existsSync(p)) h.update(readFileSync(p));
  }
  h.update(root);
  for (const sub of ["accounting", "tracker", "documents"]) for (const line of walk(join(root, sub)).sort()) h.update(`${sub}/${line}\n`);
  if (existsSync(join(root, "manifest.json"))) h.update(readFileSync(join(root, "manifest.json")));
  return h.digest("hex").slice(0, 24);
}

const dir = () => process.env.VERA_STORE_CACHE_DIR ?? join(tmpdir(), "vera-store-cache");

interface Meta {
  raw: Omit<RawLoad, "tables" | "boards" | "propertyCodes"> & { tables: [string, RawTable][]; boards: [string, BoardInfo][]; propertyCodes: string[] };
}

export function readCache(key: string): { image: Uint8Array; raw: RawLoad } | null {
  const img = join(dir(), `${key}.sqlite`);
  const meta = join(dir(), `${key}.json`);
  if (!existsSync(img) || !existsSync(meta)) return null;
  try {
    const m = JSON.parse(readFileSync(meta, "utf8")) as Meta;
    const raw: RawLoad = { ...m.raw, files: m.raw.files as SourceFile[], tables: new Map(m.raw.tables), boards: new Map(m.raw.boards), propertyCodes: new Set(m.raw.propertyCodes) };
    return { image: readFileSync(img), raw };
  } catch {
    return null;
  }
}

export function writeCache(key: string, image: Uint8Array, raw: RawLoad): void {
  try {
    mkdirSync(dir(), { recursive: true });
    const m: Meta = { raw: { ...raw, tables: [...raw.tables], boards: [...raw.boards], propertyCodes: [...raw.propertyCodes] } };
    const tmp = join(dir(), `${key}.${process.pid}.tmp`);
    writeFileSync(tmp, image);
    renameSync(tmp, join(dir(), `${key}.sqlite`));
    writeFileSync(join(dir(), `${key}.json`), JSON.stringify(m));
  } catch {
    // cache is an optimisation only
  }
}
