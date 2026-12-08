import { Figure } from "../receipts";
import type { VisualOf } from "./types";

export function KpisVisual({ v, hero = false }: { v: VisualOf<"kpis">; hero?: boolean }) {
  return (
    <div className={`vs-kpis ${hero ? "vs-kpis--hero" : ""}`} data-count={v.tiles.length}>
      {v.tiles.map((t, i) => (
        <div key={`${t.label}-${i}`} className={`vs-kpi vs-tone--${t.tone ?? "neutral"}`} style={{ "--i": i } as React.CSSProperties}>
          <span className="vs-kpi__label">{t.label}</span>
          <Figure className={`vs-kpi__value${t.unit === "date" || t.value.replace(/[^0-9]/g, "").length > 7 ? " vs-kpi__value--long" : ""}`} value={t.value} unit={t.unit} claimId={t.claimId} />
        </div>
      ))}
    </div>
  );
}
