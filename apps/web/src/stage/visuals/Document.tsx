import { formatDate } from "../format";
import { SystemChip, useReceipts } from "../receipts";
import { Glyph, RECEIPT } from "../icons";
import type { VisualOf } from "./types";

export function DocumentVisual({ v }: { v: VisualOf<"document"> }) {
  const { result, open } = useReceipts();
  const ev = result.evidence.find((e) => e.id === v.evidenceId);
  if (!ev) return <p className="vs-integrity vs-tone--risk">The source document for this view ({v.evidenceId}) is not in the result.</p>;
  const at = v.highlight ? ev.excerpt.indexOf(v.highlight) : -1;
  return (
    <figure className="vs-doc">
      <header className="vs-doc__head">
        <SystemChip system={ev.system} />
        <span className="vs-doc__meta">
          {ev.locator} · as of {formatDate(ev.asOf)}
        </span>
      </header>
      <div className="vs-doc__paper">
        <div className="vs-doc__title">{ev.title}</div>
        <p className="vs-doc__text">
          {at >= 0 ? (
            <>
              {ev.excerpt.slice(0, at)}
              <mark>{v.highlight}</mark>
              {ev.excerpt.slice(at + v.highlight.length)}
            </>
          ) : (
            ev.excerpt
          )}
        </p>
        {at < 0 && v.highlight ? <p className="vs-integrity vs-tone--watch">Highlighted text not found verbatim in the excerpt: “{v.highlight}”</p> : null}
      </div>
      <figcaption>
        <button type="button" className="vs-linkbtn" onClick={() => open({ evidenceIds: [ev.id], title: ev.title })}>
          <Glyph d={RECEIPT} size={15} /> Open source record
        </button>
      </figcaption>
    </figure>
  );
}
