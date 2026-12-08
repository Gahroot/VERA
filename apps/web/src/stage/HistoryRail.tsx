import type { InvestigationResult } from "@vera/investigation";
import { humanize } from "./format";

/** Earlier investigations in this conversation, so a drill-down never loses the thread. */
export function HistoryRail({ items, activeId, latestId, onSelect }: { items: InvestigationResult[]; activeId: string | null; latestId: string | null; onSelect: (id: string) => void }) {
  if (items.length < 2) return null;
  return (
    <nav className="vs-rail" aria-label="This conversation" data-vera-obstacle="">
      <div className="vs-rail__title">This conversation</div>
      <ol>
        {items.map((r, i) => (
          <li key={r.investigationId}>
            <button type="button" className={`vs-rail__item ${r.investigationId === activeId ? "is-active" : ""}`} onClick={() => onSelect(r.investigationId)} aria-current={r.investigationId === activeId}>
              <span className="vs-rail__meta">
                <span className="vs-rail__n">{i + 1}</span>
                {humanize(r.tool)}
                {r.investigationId === latestId ? <span className="vs-rail__now">Latest</span> : null}
              </span>
              <span className="vs-rail__q">{r.interpreted.question}</span>
            </button>
          </li>
        ))}
      </ol>
    </nav>
  );
}
