/**
 * The data set chosen in the app survives server restarts (dev reloads included): it is saved to
 * .local/dataset.json (gitignored) and restored at startup unless the environment pins a root.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT, explicitDataRoot } from "../data-root.js";
import { availableVariants, selectDataset } from "./dataset.js";

const FILE = join(REPO_ROOT, ".local", "dataset.json");

export function saveDatasetChoice(variant: string): void {
  if (process.env.VITEST) return;
  try {
    mkdirSync(join(REPO_ROOT, ".local"), { recursive: true });
    writeFileSync(FILE, JSON.stringify({ variant }) + "\n");
  } catch {
    // best effort: the switch itself already happened
  }
}

export function restoreSavedDataset(): void {
  if (explicitDataRoot() || process.env.VERA_STORE || !existsSync(FILE)) return;
  try {
    const { variant } = JSON.parse(readFileSync(FILE, "utf8")) as { variant?: string };
    if (variant && variant !== "base" && availableVariants().includes(variant)) selectDataset(variant);
  } catch {
    // a bad file never blocks startup
  }
}
