/** Planted situations consumed by the accounting / tracker / document writers. Never exported raw. */
export type SeedFamily =
  | "contagion" | "forensic" | "recoveries" | "debt" | "capital" | "ops" | "change" | "access" | "control" | "tracker";

export interface SeedItem {
  id: string; // e.g. "FOR-DUP-01"
  family: SeedFamily;
  kind: string; // e.g. "duplicate posting"
  control: boolean; // true = negative control (looks similar, is fine)
  property: string | null;
  records: string[]; // lease / loan / tenant / project ids touched
  params: Record<string, string | number | boolean | null>;
  fact: string; // intended discoverable fact (SEEDS.md only)
  /** Set when this variant's data resolves the situation (the expected discovery becomes "no issue"). */
  resolved_in_variant?: string;
}

export interface Seeds {
  items: SeedItem[];
}
export const emptySeeds = (): Seeds => ({ items: [] });
export const seedsOf = (s: Seeds, kind: string): SeedItem[] => s.items.filter((x) => x.kind === kind);
