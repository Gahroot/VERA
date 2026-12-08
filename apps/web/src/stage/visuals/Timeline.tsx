import { formatDate } from "../format";
import { useReceipts } from "../receipts";
import type { VisualOf } from "./types";

export function TimelineVisual({ v }: { v: VisualOf<"timeline"> }) {
  const { open } = useReceipts();
  const events = [...v.events].sort((a, b) => a.date.localeCompare(b.date));
  return (
    <ol className="vs-tl" style={{ gridTemplateColumns: `repeat(${events.length}, minmax(132px, 1fr))` }}>
      {events.map((e, i) => {
        const ids = e.evidenceIds ?? [];
        const body = (
          <>
            <span className="vs-tl__date">{formatDate(e.date)}</span>
            <span className="vs-tl__dot" />
            <span className="vs-tl__label">{e.label}</span>
          </>
        );
        return (
          <li key={`${e.date}-${i}`} className={`vs-tl__ev vs-tone--${e.tone ?? "neutral"}`} style={{ "--i": i } as React.CSSProperties}>
            {ids.length ? (
              <button type="button" className="vs-tl__btn" onClick={() => open({ evidenceIds: ids, title: `${formatDate(e.date)}: ${e.label}` })}>
                {body}
              </button>
            ) : (
              <div className="vs-tl__btn">{body}</div>
            )}
          </li>
        );
      })}
    </ol>
  );
}
