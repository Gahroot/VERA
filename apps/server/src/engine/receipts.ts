/**
 * Evidence collected during one investigation. Every EvidenceRef points at a
 * real record that was read; ids are stable so the same record cited twice is
 * one receipt.
 */
import type { EvidenceRef } from "@vera/investigation";
import type { CsvRow } from "./csv.js";
import type { Board, BoardItem, Dataset, Doc, Table } from "./dataset.js";

const HUMAN_TYPE: Record<string, string> = {
  rent_roll: "Rent roll",
  gl_detail: "General ledger detail",
  income_statement_monthly: "Income statement",
  balance_sheet: "Balance sheet",
  notes_payable: "Notes payable schedule",
  ar_aging: "Receivables aging",
  tenant_ledger: "Tenant ledger",
  leases: "Lease register",
  tenants: "Tenant register",
  properties: "Property register",
  budget: "Budget",
  payables_open: "Payables register",
  construction_jobs: "Construction job budgets",
  chart_of_accounts: "Chart of accounts",
};

export function humanType(recordType: string): string {
  return HUMAN_TYPE[recordType] ?? recordType.replace(/_/g, " ");
}

function periodOf(table: Table, ds: Dataset): string {
  const m = /(\d{4}-\d{2})(-\d{2})?$/.exec(table.name);
  if (!m) return ds.asOf;
  if (m[2]) return `${m[1]}${m[2]}`;
  const [y, mo] = m[1]!.split("-").map(Number);
  return new Date(Date.UTC(y!, mo!, 0)).toISOString().slice(0, 10);
}

export class Receipts {
  private refs = new Map<string, EvidenceRef>();
  constructor(private ds: Dataset) {}

  /** Cite one accounting row; `cols` picks the cells quoted in the excerpt. */
  row(table: Table, row: CsvRow, cols?: string[], title?: string): string {
    const id = `acc:${table.name}#${row.__row}`;
    if (!this.refs.has(id)) {
      const use = cols ?? table.header;
      this.refs.set(id, {
        id,
        system: "accounting",
        recordType: table.recordType,
        file: table.file,
        locator: `row ${row.__row}`,
        excerpt: use.map((c) => `${c}: ${row[c] ?? ""}`).join(" · "),
        asOf: periodOf(table, this.ds),
        title: title ?? `${humanType(table.recordType)}${table.name !== table.recordType ? ` (${table.name.slice(table.recordType.length + 1)})` : ""}`,
      });
    }
    return id;
  }

  item(board: Board, item: BoardItem, cols?: string[], title?: string): string {
    const id = `trk:${board.name}#${item.id}`;
    if (!this.refs.has(id)) {
      const entries = Object.entries(item.values).filter(([k]) => !cols || cols.includes(k));
      this.refs.set(id, {
        id,
        system: "tracker",
        recordType: board.name,
        file: board.file,
        locator: `item ${item.id} (“${item.name}”)`,
        excerpt: entries.map(([k, v]) => `${k}: ${v}`).join(" · "),
        asOf: (item.updatedAt || board.updatedAt).slice(0, 10),
        title: title ?? `${board.title}: ${item.name}`,
      });
    }
    return id;
  }

  /** Cite a clause (or the whole document when ref is omitted). */
  clause(doc: Doc, ref?: string, excerpt?: string): string {
    const section = ref ? doc.sections.find((s) => s.ref === ref) : undefined;
    const id = `doc:${doc.id}${ref ? `#${ref}` : ""}`;
    if (!this.refs.has(id)) {
      this.refs.set(id, {
        id,
        system: "documents",
        recordType: doc.docType,
        file: doc.file,
        locator: section ? `${section.ref} (line ${section.line})` : doc.id,
        excerpt: excerpt ?? (section ? `${section.ref} ${section.text}` : `${doc.title}. Executed: ${doc.executed ? `yes, signed ${doc.signedDate}` : "NO (unsigned)"}`),
        asOf: doc.signedDate ?? doc.modified,
        title: `${doc.title}${doc.executed ? "" : " (UNSIGNED)"}`,
      });
    }
    return id;
  }

  /** Take a receipt collected elsewhere (same dataset) so one response cites everything it shows. */
  adopt(ref: EvidenceRef): void {
    if (!this.refs.has(ref.id)) this.refs.set(ref.id, ref);
  }

  list(): EvidenceRef[] {
    return [...this.refs.values()];
  }
}
