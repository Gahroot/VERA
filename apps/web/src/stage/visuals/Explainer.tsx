import { useLayoutEffect, useRef, useState } from "react";
import type { CalcTrace, InvestigationResult } from "@vera/investigation";
import { formatValue } from "../format";
import { Figure, useReceipts } from "../receipts";
import type { VisualOf } from "./types";

type Step = VisualOf<"explainer">["steps"][number];

const OP_GLYPH: Partial<Record<NonNullable<Step["op"]>, string>> = {
  add: "+",
  subtract: "−",
  multiply: "×",
  divide: "÷",
  compare: "vs",
  result: "=",
};

/** Layout constants (px): a card never gets narrower than MIN_CARD; an operator slot is OP_W wide. */
const MIN_CARD = 150;
const OP_W = 52;
/** Below this width the chain reads top to bottom. */
const VERTICAL_BELOW = 700;
const VALUE_MAX = 26;
const RESULT_MAX = 32;
const VALUE_MIN = 13;

/** Width of an element, kept current. */
function useWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setW(el.clientWidth);
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

/** Step each value's font size down until the whole figure fits its card (never clipped). */
function fitValues(root: HTMLElement | null) {
  if (!root) return;
  for (const wrap of root.querySelectorAll<HTMLElement>(".vs-exp__vwrap")) {
    const fig = wrap.firstElementChild as HTMLElement | null;
    if (!fig) continue;
    const max = wrap.dataset.result ? RESULT_MAX : VALUE_MAX;
    wrap.style.whiteSpace = "";
    let size = max;
    wrap.style.fontSize = `${size}px`;
    while (fig.offsetWidth > wrap.clientWidth && size > VALUE_MIN) {
      size -= 1;
      wrap.style.fontSize = `${size}px`;
    }
    // Last resort: let it wrap rather than cut it off.
    if (fig.offsetWidth > wrap.clientWidth) wrap.style.whiteSpace = "normal";
  }
}

/** Cards per row: as many as fit at a legible width, then balanced across rows. */
function perRow(width: number, n: number): number {
  if (width <= 0) return n;
  const fit = Math.max(1, Math.floor((width + OP_W) / (MIN_CARD + OP_W)));
  if (fit >= n) return n;
  const rows = Math.ceil(n / fit);
  return Math.ceil(n / rows);
}

/** A graphical explainer: how a figure was built, one card per step, operators between. */
export function ExplainerVisual({ v }: { v: VisualOf<"explainer"> }) {
  const { open } = useReceipts();
  const chain = v.steps.filter((s) => s.op !== "note");
  const notes = v.steps.filter((s) => s.op === "note");
  const [box, width] = useWidth<HTMLDivElement>();
  const vertical = width > 0 && width < VERTICAL_BELOW;
  const k = vertical ? 1 : perRow(width, chain.length);
  const wrapped = !vertical && k < chain.length;
  // When rows wrap, every card keeps the first row's width; a row that continues ends with its operator.
  const cardW = wrapped ? Math.floor((width - k * OP_W) / k) : undefined;

  useLayoutEffect(() => {
    fitValues(box.current);
    let alive = true;
    void document.fonts?.ready.then(() => alive && fitValues(box.current));
    return () => {
      alive = false;
    };
  }, [box, width, k, v]);

  const opOf = (i: number) => (chain[i]?.op ?? (i === 0 ? "start" : "add"));
  const opItem = (i: number) => {
    const op = opOf(i);
    const glyph = OP_GLYPH[op];
    return (
      <li key={`op-${i}`} className={`vs-exp__op is-${op} ${op === "compare" ? "is-word" : ""} ${glyph ? "" : "is-blank"}`} aria-label={glyph ? op : undefined} aria-hidden={glyph ? undefined : true} style={{ "--i": i } as React.CSSProperties}>
        {glyph ?? null}
      </li>
    );
  };
  const items: React.ReactNode[] = [];
  chain.forEach((s, i) => {
    const op = opOf(i);
    const ids = s.evidenceIds ?? [];
    const rowStart = i % k === 0;
    if (i > 0 && (vertical || !rowStart)) items.push(opItem(i));
    items.push(
      <li key={`card-${i}`} className={`vs-exp__item is-${op}`} style={{ "--i": i, ...(cardW ? { flex: `0 0 ${cardW}px` } : {}) } as React.CSSProperties}>
        <div className="vs-exp__card">
          <span className="vs-exp__label">{s.label}</span>
          {s.value !== undefined ? (
            <div className="vs-exp__vwrap" data-result={op === "result" ? "" : undefined}>
              <Figure className="vs-exp__value" value={s.value} unit={s.unit} claimId={s.claimId} />
            </div>
          ) : null}
          {s.note ? <span className="vs-exp__note">{s.note}</span> : null}
          {!s.claimId && ids.length ? (
            <button type="button" className="vs-exp__src" onClick={() => open({ evidenceIds: ids, title: s.label })}>
              Source
            </button>
          ) : null}
        </div>
      </li>,
    );
    // A row that continues on the next line ends with the operator that joins them.
    if (!vertical && wrapped && i + 1 < chain.length && (i + 1) % k === 0) items.push(opItem(i + 1));
  });

  return (
    <div ref={box}>
      <ol className={`vs-exp ${vertical ? "is-vertical" : wrapped ? "is-wrapped" : ""}`} data-count={chain.length}>
        {items}
      </ol>
      {notes.length ? (
        <>
          <h5 className="vs-section-label">Left out, and why</h5>
          <ul className="vs-exp__notes">
            {notes.map((n, i) => (
              <li key={`${n.label}-${i}`} style={{ "--i": i } as React.CSSProperties}>
                <div className="vs-exp__nhead">
                  <span>{n.label}</span>
                  {n.value !== undefined ? <span className="vs-exp__nval">{formatValue(n.value, n.unit)}</span> : null}
                </div>
                {n.note ? <p>{n.note}</p> : null}
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </div>
  );
}

/** Infer the arithmetic of a CalcTrace from its formula, conservatively. */
function inferOp(formula: string, n: number): "add" | "subtract" | "multiply" | "divide" {
  if (n === 2 && /\s\/\s|÷/.test(formula)) return "divide";
  if (n === 2 && /\s[×*]\s/.test(formula)) return "multiply";
  if (n === 2 && /\s[-−]\s/.test(formula) && !/\+/.test(formula)) return "subtract";
  return "add";
}

/** Build an explainer from a calculation trace (used when the engine didn't send one). */
export function explainerFromCalc(calc: CalcTrace, claimId?: string): VisualOf<"explainer"> {
  const op = inferOp(calc.formula, calc.inputs.length);
  const steps: Step[] = calc.inputs.map((inp, i) => ({
    label: inp.label,
    value: inp.value,
    unit: inp.unit,
    op: i === 0 ? "start" : op,
    evidenceIds: inp.evidenceIds,
  }));
  steps.push({ label: calc.label, value: calc.result, unit: calc.unit, op: "result", ...(claimId ? { claimId } : {}), note: calc.period });
  for (const x of calc.excluded.slice(0, 2)) {
    steps.push({ label: x.label, op: "note", note: x.reason, ...(x.value ? { value: x.value, unit: "USD" as const } : {}) });
  }
  return { type: "explainer", id: `auto-${calc.id}`, title: `How ${calc.label.toLowerCase()} was calculated`, steps };
}

/** Hero KPI tiles whose number has a calculation trace. */
export function calculableTiles(result: InvestigationResult): { label: string; calc: CalcTrace; claimId: string }[] {
  const kpis = result.visuals.find((x): x is VisualOf<"kpis"> => x.type === "kpis");
  if (!kpis) return [];
  const out: { label: string; calc: CalcTrace; claimId: string }[] = [];
  for (const t of kpis.tiles) {
    const claim = t.claimId ? result.claims.find((c) => c.id === t.claimId) : undefined;
    const calc = claim?.calcId ? result.calcs.find((c) => c.id === claim.calcId) : undefined;
    if (claim && calc) out.push({ label: t.label, calc, claimId: claim.id });
  }
  return out;
}
