/** Monday-style board with a cell-level activity log (item, column, old, new, changed_at, changed_by). */
export type ColType = "text" | "numbers" | "date" | "status" | "people" | "long_text" | "dropdown";
export interface Col { id: string; title: string; type: ColType }
export const C = (id: string, title: string, type: ColType = "text"): Col => ({ id, title, type });

interface Item { id: string; name: string; group: string; vals: Map<string, string>; updated_at: string; created_at: string }
export interface LogEntry { item_id: string; item_name: string; column: string; old: string; new: string; changed_at: string; changed_by: string }

function cellValue(type: ColType, text: string): string | null {
  if (text === "") return null;
  switch (type) {
    case "date": return JSON.stringify({ date: text });
    case "numbers": return JSON.stringify(text);
    case "status": return JSON.stringify({ label: text });
    case "people": return JSON.stringify({ personsAndTeams: [{ name: text, kind: "person" }] });
    case "long_text": return JSON.stringify({ text });
    case "dropdown": return JSON.stringify({ labels: text.split(", ") });
    default: return JSON.stringify(text);
  }
}

export class Board {
  items: Item[] = [];
  log: LogEntry[] = [];
  private byKey = new Map<string, Item>();
  constructor(public id: number, public name: string, public cols: Col[], public exportedAt: string) {}

  /** Create (or fetch) an item. Creation is logged as column "__created". */
  item(key: string, name: string, group: string, at: string, by: string): Item {
    let it = this.byKey.get(key);
    if (it) return it;
    it = { id: String(this.id * 100000 + 101 + this.items.length), name, group, vals: new Map(), updated_at: at, created_at: at };
    this.items.push(it);
    this.byKey.set(key, it);
    this.log.push({ item_id: it.id, item_name: name, column: "__created", old: "", new: name, changed_at: at, changed_by: by });
    return it;
  }
  get(key: string): Item | undefined { return this.byKey.get(key); }
  /** Set a cell; logs only real changes. `at` must be non-decreasing per item for a coherent log (callers sort). */
  set(it: Item, col: string, value: string | number | null | undefined, at: string, by: string, initial = false): void {
    const v = value === null || value === undefined ? "" : String(value);
    const old = it.vals.get(col) ?? "";
    if (old === v) return;
    it.vals.set(col, v);
    if (at > it.updated_at) it.updated_at = at;
    if (!initial) this.log.push({ item_id: it.id, item_name: it.name, column: col, old, new: v, changed_at: at, changed_by: by });
  }
  rename(it: Item, name: string, at: string, by: string): void {
    if (it.name === name) return;
    this.log.push({ item_id: it.id, item_name: name, column: "name", old: it.name, new: name, changed_at: at, changed_by: by });
    it.name = name;
  }
  /** Board state as of a timestamp, replayed from the log (initial values count as at creation). */
  json(asOf?: string): string {
    const exported = asOf ?? this.exportedAt;
    const items = this.items.filter((i) => i.created_at <= exported).map((it) => {
      let vals = it.vals, upd = it.updated_at;
      if (asOf) {
        vals = new Map(it.vals);
        const later = this.log.filter((l) => l.item_id === it.id && l.changed_at > asOf && l.column !== "__created" && l.column !== "name").sort((a, b) => (a.changed_at < b.changed_at ? 1 : -1));
        for (const l of later) vals.set(l.column, l.old);
        upd = this.log.filter((l) => l.item_id === it.id && l.changed_at <= asOf).reduce((m, l) => (l.changed_at > m ? l.changed_at : m), it.created_at);
      }
      return { id: it.id, name: it.name, group: it.group, column_values: this.cols.map((c) => { const t = vals.get(c.id) ?? ""; return { id: c.id, text: t, value: cellValue(c.type, t) }; }), updated_at: upd };
    });
    const log = this.log.filter((l) => !asOf || l.changed_at <= asOf).sort((a, b) => (a.changed_at < b.changed_at ? -1 : a.changed_at > b.changed_at ? 1 : a.item_id < b.item_id ? -1 : a.item_id > b.item_id ? 1 : 0));
    return JSON.stringify({ synthetic: true, exported_at: exported, board: { id: String(this.id), name: this.name, updated_at: exported }, columns: [{ id: "name", title: "Name", type: "name" }, ...this.cols], items, activity_log: log }, null, 1) + "\n";
  }
}

/** Timestamp on day `iso` at a deterministic business hour. */
export const ts = (iso: string, h = 15, mi = 0): string => `${iso}T${String(h).padStart(2, "0")}:${String(mi).padStart(2, "0")}:00Z`;
