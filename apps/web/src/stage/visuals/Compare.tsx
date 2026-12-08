import { SystemIcon } from "../icons";
import { SYSTEM_NAME } from "../format";
import { useReceipts } from "../receipts";
import type { VisualOf } from "./types";

/** The value most sources agree on; cells that differ from it are the disagreement. */
function consensus(cells: (string | null)[]): string | null {
  const counts = new Map<string, number>();
  for (const c of cells) if (c !== null) counts.set(c, (counts.get(c) ?? 0) + 1);
  let best: string | null = null;
  let n = 1;
  for (const [k, c] of counts) if (c > n) [best, n] = [k, c];
  return best;
}

export function CompareVisual({ v }: { v: VisualOf<"compare"> }) {
  const { open } = useReceipts();
  const disagreements = v.rows.filter((r) => !r.agree).length;
  return (
    <div className="vs-cmp" style={{ "--cols": v.columns.length } as React.CSSProperties}>
      <div className="vs-cmp__head">
        <span className="vs-cmp__summary">
          <strong className={disagreements ? "vs-text--risk" : "vs-text--good"}>{disagreements}</strong> of {v.rows.length} fields disagree
        </span>
        {v.columns.map((c) => (
          <span key={c} className={`vs-cmp__sys vs-syscol--${c}`}>
            <SystemIcon system={c} size={18} />
            {SYSTEM_NAME[c]}
          </span>
        ))}
      </div>
      {v.rows.map((r, i) => {
        const majority = consensus(r.cells);
        return (
          <button
            type="button"
            key={`${r.label}-${i}`}
            className={`vs-cmp__row ${r.agree ? "is-agree" : "is-conflict"}`}
            style={{ "--i": i } as React.CSSProperties}
            onClick={() => open({ evidenceIds: r.evidenceIds, title: `${r.label}: what each system says`, ...(r.claimId ? { claimId: r.claimId } : {}) })}
          >
            <span className="vs-cmp__label">
              <span className="vs-cmp__mark" aria-hidden="true">{r.agree ? "✓" : "≠"}</span>
              {r.label}
            </span>
            {v.columns.map((c, ci) => {
              const cell = r.cells[ci] ?? null;
              const odd = !r.agree && cell !== null && majority !== null && cell !== majority;
              const odd2 = !r.agree && majority === null && cell !== null;
              return (
                <span key={c} className={`vs-cmp__cell ${cell === null ? "is-null" : ""} ${odd || odd2 ? "is-odd" : ""}`}>
                  <span className="vs-cmp__cellsys">{SYSTEM_NAME[c]}</span>
                  <span className="vs-cmp__cellval">{cell ?? "Not recorded"}</span>
                </span>
              );
            })}
          </button>
        );
      })}
    </div>
  );
}
