import type { Visual } from "@vera/investigation";
import { BarsVisual } from "./Bars";
import { CompareVisual } from "./Compare";
import { DiagramVisual } from "./Diagram";
import { DocumentVisual } from "./Document";
import { ExplainerVisual } from "./Explainer";
import { GaugeVisual } from "./Gauge";
import { HeatmapVisual } from "./Heatmap";
import { KpisVisual } from "./Kpis";
import { NetworkVisual } from "./Network";
import { ScenarioVisual } from "./Scenario";
import { ShareVisual } from "./Share";
import { TableVisual } from "./Table";
import { TimelineVisual } from "./Timeline";
import { TrendVisual } from "./Trend";
import { WaterfallVisual } from "./Waterfall";
import type { ScenarioHandler } from "./types";

export type { ScenarioHandler, ScenarioOutput } from "./types";

const EYEBROW: Record<Visual["type"], string> = {
  kpis: "Key figures",
  bars: "Breakdown",
  trend: "Over time",
  waterfall: "How it adds up",
  network: "Relationship map",
  timeline: "Timeline",
  compare: "Across systems",
  table: "Detail",
  document: "Source document",
  scenario: "What if",
  diagram: "How it connects",
  explainer: "How it was calculated",
  share: "Share of the whole",
  heatmap: "Where it concentrates",
  gauge: "Against the limit",
};

function Body({ v, investigationId, onScenarioChange }: { v: Visual; investigationId: string; onScenarioChange?: ScenarioHandler | undefined }) {
  switch (v.type) {
    case "kpis":
      return <KpisVisual v={v} />;
    case "bars":
      return <BarsVisual v={v} />;
    case "trend":
      return <TrendVisual v={v} />;
    case "waterfall":
      return <WaterfallVisual v={v} />;
    case "network":
      return <NetworkVisual v={v} />;
    case "timeline":
      return <TimelineVisual v={v} />;
    case "compare":
      return <CompareVisual v={v} />;
    case "table":
      return <TableVisual v={v} />;
    case "document":
      return <DocumentVisual v={v} />;
    case "scenario":
      return <ScenarioVisual v={v} investigationId={investigationId} onScenarioChange={onScenarioChange} />;
    case "diagram":
      return <DiagramVisual v={v} />;
    case "explainer":
      return <ExplainerVisual v={v} />;
    case "share":
      return <ShareVisual v={v} />;
    case "heatmap":
      return <HeatmapVisual v={v} />;
    case "gauge":
      return <GaugeVisual v={v} />;
  }
}

/** One visual in its panel. Renders every Visual type in the contract. */
export function VisualPanel({ v, investigationId, onScenarioChange, index }: { v: Visual; investigationId: string; onScenarioChange?: ScenarioHandler | undefined; index: number }) {
  return (
    <section className={`vs-panel vs-visual vs-panel--${v.type} vs-enter`} style={{ "--i": index } as React.CSSProperties} aria-label={v.title}>
      <header className="vs-panel__head">
        <span className="vs-eyebrow">{EYEBROW[v.type]}</span>
        <h3 className="vs-panel__title">{v.title}</h3>
      </header>
      <Body v={v} investigationId={investigationId} onScenarioChange={onScenarioChange} />
    </section>
  );
}

export { KpisVisual };
export { calculableTiles, explainerFromCalc } from "./Explainer";
