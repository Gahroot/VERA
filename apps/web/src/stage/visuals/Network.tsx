import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Tone } from "@vera/investigation";
import { NODE_PATH } from "../icons";
import { formatValue, type Unit } from "../format";
import { useReceipts } from "../receipts";
import type { VisualOf } from "./types";

type Net = VisualOf<"network">;
type NetNode = Net["nodes"][number];
type NetEdge = Net["edges"][number];

const KIND_LABEL: Record<NetNode["kind"], string> = {
  property: "Property",
  tenant: "Tenant",
  loan: "Loan",
  lender: "Lender",
  guarantor: "Guarantor",
  entity: "Entity",
  person: "Person",
};

const TONE_STROKE: Record<Tone, string> = {
  neutral: "var(--vs-line-strong)",
  good: "var(--vs-good)",
  watch: "var(--vs-watch)",
  risk: "var(--vs-risk)",
};
const TONE_RANK: Record<Tone, number> = { neutral: 0, good: 1, watch: 2, risk: 3 };

/** Text styles. The SVG uses the same numbers, so measurement matches what's drawn. */
const F = {
  name: { size: 15, weight: 620, line: 19 },
  root: { size: 18, weight: 650, line: 22 },
  value: { size: 13, weight: 550, line: 17 },
  chipLabel: { size: 12, weight: 500, line: 15 },
  chipValue: { size: 14, weight: 650, line: 17 },
};
type FontSpec = (typeof F)[keyof typeof F];

const STEP_MS = 420;
/** More tenant leaves than this on one node get grouped into "N other tenants". */
const MAX_TENANT_LEAVES = 7;

// ---------- text measurement ----------

let ctx: CanvasRenderingContext2D | null = null;
let family = '"Inter", system-ui, sans-serif';
function measure(text: string, f: FontSpec): number {
  if (typeof document === "undefined") return text.length * f.size * 0.6;
  ctx ??= document.createElement("canvas").getContext("2d");
  if (!ctx) return text.length * f.size * 0.6;
  ctx.font = `${f.weight} ${f.size}px ${family}`;
  // Small safety margin: canvas and SVG can differ by a pixel or two.
  return ctx.measureText(text).width * 1.04 + 1;
}

function truncate(text: string, max: number, f: FontSpec): string {
  if (measure(text, f) <= max) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (measure(`${text.slice(0, mid).trimEnd()}…`, f) <= max) lo = mid;
    else hi = mid - 1;
  }
  return `${text.slice(0, Math.max(1, lo)).trimEnd()}…`;
}

/** Up to `lines` lines, word-wrapped, the last one ellipsised. */
function wrap(text: string, max: number, f: FontSpec, lines: number): string[] {
  const words = text.split(/\s+/);
  const out: string[] = [];
  let cur = "";
  let i = 0;
  for (; i < words.length; i++) {
    const next = cur ? `${cur} ${words[i]}` : words[i]!;
    if (measure(next, f) <= max || !cur) {
      cur = next;
      continue;
    }
    out.push(cur);
    cur = words[i]!;
    if (out.length === lines - 1) break;
  }
  const rest = [cur, ...words.slice(i + 1)].filter(Boolean).join(" ");
  if (out.length === lines - 1 || i >= words.length) out.push(truncate(i >= words.length ? cur : rest, max, f));
  return out.map((l) => truncate(l, max, f));
}

/** The narrowest width (from `base`, up to 300px) at which `text` wraps into two lines with no ellipsis. */
function fitWidth(text: string, f: FontSpec, base: number): number {
  for (let w = base; w <= 300; w += 10) if (!wrap(text, w, f, 2).some((l) => l.endsWith("…"))) return w;
  return 300;
}

// ---------- graph preparation ----------

function shownValue(value: string | undefined, unit: Unit | undefined): string | null {
  if (!value) return null;
  return Number.isFinite(Number(value)) ? formatValue(value, unit) : value;
}

interface GEdge {
  key: string;
  /** The engine's original wording, for tooltips. */
  full?: string;
  /** The label already states the money, so the chip shows no second value line. */
  inlineValue?: boolean;
  from: string;
  to: string;
  label: string;
  value?: string | undefined;
  unit?: Unit | undefined;
  tone: Tone;
  claimId?: string | undefined;
  evidenceIds?: string[] | undefined;
}

/** A leading record id ("L-DAL-TCO-001 · $225K/mo") reads as noise on a map; say what the link is instead. */
const RECORD_ID = /^[A-Z]{1,4}(?:-[A-Z0-9]+)+\s*·\s*/;
function relabel(e: NetEdge, kind: (id: string) => NetNode["kind"] | undefined): { label: string; inlineValue: boolean } {
  let label = e.label;
  if (RECORD_ID.test(label)) {
    const rest = label.replace(RECORD_ID, "");
    const kinds = new Set([kind(e.from), kind(e.to)]);
    const verb = kinds.has("tenant") && kinds.has("property") ? "leases" : kinds.has("loan") ? "loan" : "";
    label = verb ? `${verb} · ${rest}` : rest;
  }
  return { label, inlineValue: /\$\s?\d/.test(label) };
}

/** Merge parallel edges, and fold many small tenants into one "N other tenants" node. */
function prepare(v: Net): { nodes: NetNode[]; edges: GEdge[] } {
  const ids = new Set(v.nodes.map((n) => n.id));
  const kindById = new Map(v.nodes.map((n) => [n.id, n.kind] as const));
  const kind = (id: string) => kindById.get(id);
  const merged = new Map<string, GEdge>();
  for (const e of v.edges as NetEdge[]) {
    if (!ids.has(e.from) || !ids.has(e.to) || e.from === e.to) continue;
    const k = [e.from, e.to].sort().join("|");
    const prev = merged.get(k);
    if (!prev) {
      const rl = relabel(e, kind);
      merged.set(k, { key: k, full: e.label, inlineValue: rl.inlineValue, from: e.from, to: e.to, label: rl.label, value: e.value, unit: e.unit, tone: e.tone ?? "neutral", claimId: e.claimId, evidenceIds: e.evidenceIds });
      continue;
    }
    const rl = relabel(e, kind);
    prev.label = `${prev.label} · ${rl.label}`;
    prev.full = `${prev.full ?? prev.label} · ${e.label}`;
    prev.inlineValue = !!prev.inlineValue || rl.inlineValue;
    if (!prev.value && e.value) {
      prev.value = e.value;
      prev.unit = e.unit;
    }
    if (TONE_RANK[e.tone ?? "neutral"] > TONE_RANK[prev.tone]) prev.tone = e.tone ?? "neutral";
    prev.claimId ??= e.claimId;
    if (e.evidenceIds) prev.evidenceIds = [...new Set([...(prev.evidenceIds ?? []), ...e.evidenceIds])];
  }
  let edges = [...merged.values()];
  // The same name with no links of its own (e.g. a parent listed again as guarantor) is one node, shown once.
  const linked = new Set(edges.flatMap((e) => [e.from, e.to]));
  let nodes = v.nodes.filter((n) => linked.has(n.id) || !v.nodes.some((o) => o.id !== n.id && o.label === n.label && linked.has(o.id)));
  const degree = new Map<string, number>();
  for (const e of edges) {
    degree.set(e.from, (degree.get(e.from) ?? 0) + 1);
    degree.set(e.to, (degree.get(e.to) ?? 0) + 1);
  }
  for (const hub of v.nodes) {
    const leaves = edges
      .filter((e) => e.from === hub.id || e.to === hub.id)
      .map((e) => ({ e, n: nodes.find((x) => x.id === (e.from === hub.id ? e.to : e.from))! }))
      .filter(({ n }) => n.kind === "tenant" && degree.get(n.id) === 1);
    if (leaves.length <= MAX_TENANT_LEAVES) continue;
    const sorted = [...leaves].sort((a, b) => {
      const ta = TONE_RANK[a.n.tone ?? "neutral"] >= 2 ? 1 : 0;
      const tb = TONE_RANK[b.n.tone ?? "neutral"] >= 2 ? 1 : 0;
      return tb - ta || (Number(b.e.value ?? b.n.value) || 0) - (Number(a.e.value ?? a.n.value) || 0);
    });
    const rest = sorted.slice(MAX_TENANT_LEAVES - 1);
    const drop = new Set(rest.map((r) => r.n.id));
    const sum = (pick: (r: (typeof rest)[number]) => string | undefined) => {
      const vals = rest.map(pick);
      return vals.every((x) => x !== undefined && Number.isFinite(Number(x))) ? vals.reduce((s, x) => s + Number(x), 0).toFixed(2) : undefined;
    };
    const gid = `group:${hub.id}`;
    const first = rest[0]!;
    const nodeValue = sum((r) => r.n.value);
    const edgeValue = sum((r) => r.e.value);
    nodes = nodes.filter((n) => !drop.has(n.id));
    nodes.push({ id: gid, label: `${rest.length} other tenants`, kind: "tenant", ...(nodeValue ? { value: nodeValue, ...(first.n.unit ? { unit: first.n.unit } : {}) } : {}) });
    edges = edges.filter((e) => !drop.has(e.from) && !drop.has(e.to));
    const toHub = first.e.to === hub.id;
    edges.push({ key: `${gid}|${hub.id}`, from: toHub ? gid : hub.id, to: toHub ? hub.id : gid, label: first.e.label.split(" · ")[0]!, value: edgeValue, unit: first.e.unit, tone: "neutral" });
  }
  return { nodes, edges };
}

// ---------- layout ----------

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
interface LNode {
  node: NetNode;
  x: number;
  y: number;
  r: number;
  order: number;
  lines: string[];
  value: string | null;
  anchor: "start" | "middle" | "end";
  /** Text block origin (first baseline) */
  tx: number;
  ty: number;
  label: Rect;
  truncated: boolean;
  /** Extra muted lines under the value (stack mode: wrapped relation, "also linked to …"). */
  more: { text: string; tone: Tone }[];
}
interface LEdge extends GEdge {
  d: string;
  order: number;
  chip: (Rect & { cx: number; cy: number; label: string; value: string | null }) | null;
  tree: boolean;
}
interface Layout {
  mode: "wide" | "stack";
  nodes: LNode[];
  edges: LEdge[];
  /** Every link in the graph, for hover tracing. */
  all: GEdge[];
  root?: string;
  box: Rect;
  scale: number;
}

const overlap = (a: Rect, b: Rect, pad = 0) => a.x < b.x + b.w + pad && b.x < a.x + a.w + pad && a.y < b.y + b.h + pad && b.y < a.y + a.h + pad;
const union = (rs: Rect[]): Rect => {
  const x0 = Math.min(...rs.map((r) => r.x));
  const y0 = Math.min(...rs.map((r) => r.y));
  const x1 = Math.max(...rs.map((r) => r.x + r.w));
  const y1 = Math.max(...rs.map((r) => r.y + r.h));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
};
const circleRect = (n: { x: number; y: number; r: number }, pad = 0): Rect => ({ x: n.x - n.r - pad, y: n.y - n.r - pad, w: 2 * (n.r + pad), h: 2 * (n.r + pad) });

function rootOf(v: Net, nodes: NetNode[]): string | undefined {
  if (v.focusNodeId && nodes.some((n) => n.id === v.focusNodeId)) return v.focusNodeId;
  return nodes.find((n) => n.kind === "property")?.id ?? nodes[0]?.id;
}

/** Business order, left to right: owners/guarantors → tenants → properties → loans → lenders. */
const KIND_LAYER: Record<NetNode["kind"], number> = { entity: 0, person: 0, guarantor: 0, tenant: 1, property: 2, loan: 3, lender: 4 };
const FLOATING = new Set<NetNode["kind"]>(["entity", "person", "guarantor"]);

/** Layer per node from its kind; owners/guarantors sit one layer before whatever they back. Empty layers collapse. */
function assignLayers(nodes: NetNode[], edges: GEdge[]): Map<string, number> {
  const raw = new Map(nodes.map((n) => [n.id, KIND_LAYER[n.kind]] as const));
  const kindOf = new Map(nodes.map((n) => [n.id, n.kind] as const));
  for (const n of nodes) {
    if (!FLOATING.has(n.kind)) continue;
    const nbs = edges.flatMap((e) => (e.from === n.id ? [e.to] : e.to === n.id ? [e.from] : [])).filter((id) => !FLOATING.has(kindOf.get(id)!));
    if (nbs.length) raw.set(n.id, Math.max(0, Math.min(...nbs.map((id) => raw.get(id)!)) - 1));
  }
  const used = [...new Set(raw.values())].sort((a, b) => a - b);
  return new Map([...raw].map(([id, l]) => [id, used.indexOf(l)] as const));
}

function neighboursOf(edges: GEdge[]) {
  const m = new Map<string, string[]>();
  for (const e of edges) {
    m.set(e.from, [...(m.get(e.from) ?? []), e.to]);
    m.set(e.to, [...(m.get(e.to) ?? []), e.from]);
  }
  return (id: string) => m.get(id) ?? [];
}

/** Order nodes inside each layer to reduce crossings (barycentre sweeps, stable). */
function orderLayers(nodes: NetNode[], layer: Map<string, number>, nb: (id: string) => string[]): string[][] {
  const L = Math.max(0, ...layer.values());
  const byLayer: string[][] = Array.from({ length: L + 1 }, () => []);
  for (const n of nodes) byLayer[layer.get(n.id)!]!.push(n.id);
  const frac = (id: string) => {
    const arr = byLayer[layer.get(id)!]!;
    return arr.length <= 1 ? 0.5 : arr.indexOf(id) / (arr.length - 1);
  };
  for (let iter = 0; iter < 6; iter++) {
    const down = iter % 2 === 0;
    const seq = down ? [...Array(L + 1).keys()] : [...Array(L + 1).keys()].reverse();
    for (const l of seq) {
      const arr = byLayer[l]!;
      const bc = new Map(
        arr.map((id) => {
          const ref = nb(id).filter((x) => (down ? layer.get(x)! < l : layer.get(x)! > l));
          const all = ref.length ? ref : nb(id).filter((x) => layer.get(x)! !== l);
          return [id, all.length ? all.reduce((s, x) => s + frac(x), 0) / all.length : frac(id)] as const;
        }),
      );
      byLayer[l] = [...arr].sort((a, b) => bc.get(a)! - bc.get(b)!);
    }
  }
  return byLayer;
}

function wideLayout(nodes: NetNode[], edges: GEdge[], root: string, gap: number, sideCap: number): Omit<Layout, "scale" | "mode"> {
  const layer = assignLayers(nodes, edges);
  const nb = neighboursOf(edges);
  const byLayer = orderLayers(nodes, layer, nb);
  const L = byLayer.length - 1;
  const rootLayer = layer.get(root) ?? 0;
  const nodeById = new Map(nodes.map((n) => [n.id, n] as const));
  const belowCap = gap - 28;

  type Item = { n: NetNode; r: number; nf: FontSpec; value: string | null; anchor: LNode["anchor"]; lines: string[]; blockH: number; textW: number; above: number; below: number };
  const items = new Map<string, Item>();
  for (const n of nodes) {
    const l = layer.get(n.id)!;
    const isRoot = n.id === root;
    const r = isRoot ? 32 : 24;
    const nf = isRoot ? F.root : F.name;
    const value = shownValue(n.value, n.unit);
    const outer = L > 0 && (l === 0 || l === L);
    const anchor: LNode["anchor"] = outer ? (l === 0 ? "end" : "start") : "middle";
    const lines = outer ? wrap(n.label, Math.min(sideCap, 170), nf, 2) : wrap(n.label, fitWidth(n.label, nf, Math.max(belowCap, isRoot ? 200 : 150)), nf, 2);
    const blockH = lines.length * nf.line + (value ? F.value.line : 0);
    const textW = Math.max(...lines.map((x) => measure(x, nf)), value ? measure(value, F.value) : 0);
    const above = outer ? Math.max(r, blockH / 2) : r;
    const below = outer ? Math.max(r, blockH / 2) : r + 10 + blockH;
    items.set(n.id, { n, r, nf, value, anchor, lines, blockH, textW, above, below });
  }

  // y: stack each layer, then relax toward neighbours while keeping order and spacing.
  const y = new Map<string, number>();
  const SEP = 26;
  const settle = (arr: string[], desired: Map<string, number>) => {
    const ys: number[] = [];
    arr.forEach((id, i) => {
      const it = items.get(id)!;
      const d = desired.get(id)!;
      ys.push(i === 0 ? d : Math.max(d, ys[i - 1]! + items.get(arr[i - 1]!)!.below + it.above + SEP));
    });
    const shift = arr.reduce((s, id, i) => s + (desired.get(id)! - ys[i]!), 0) / Math.max(1, arr.length);
    arr.forEach((id, i) => y.set(id, ys[i]! + shift));
  };
  for (const arr of byLayer) settle(arr, new Map(arr.map((id) => [id, 0] as const)));
  for (let iter = 0; iter < 8; iter++) {
    for (const arr of iter % 2 ? [...byLayer].reverse() : byLayer) {
      const desired = new Map(
        arr.map((id) => {
          const ns = nb(id).filter((x) => layer.get(x) !== layer.get(id));
          return [id, ns.length ? ns.reduce((s, x) => s + y.get(x)!, 0) / ns.length : y.get(id)!] as const;
        }),
      );
      settle(arr, desired);
    }
  }

  // Column spacing: at least `gap`, wider where the links between two columns carry long chips.
  const chipW = (e: GEdge) => {
    const value = shownValue(e.value, e.unit);
    return Math.max(measure(truncate(e.label, 200, F.chipLabel), F.chipLabel), value ? measure(value, F.chipValue) : 0) + 18;
  };
  const colX: number[] = [0];
  for (let l = 1; l <= L; l++) {
    const between = edges.filter((e) => Math.min(layer.get(e.from)!, layer.get(e.to)!) === l - 1 && Math.max(layer.get(e.from)!, layer.get(e.to)!) === l);
    const need = Math.min(260, Math.max(0, ...between.map(chipW)) + 2 * 24 + 26);
    const wrapNeed = Math.max(...byLayer[l - 1]!.concat(byLayer[l]!).map((id) => (items.get(id)!.anchor === "middle" ? items.get(id)!.textW / 2 : 0))) * 2 + 24;
    colX.push(colX[l - 1]! + Math.max(gap, need, wrapNeed));
  }
  const placed = new Map<string, LNode>();
  for (const n of nodes) {
    const it = items.get(n.id)!;
    const l = layer.get(n.id)!;
    const x = colX[l]!;
    const yy = y.get(n.id)!;
    let tx = x;
    let ty: number;
    let label: Rect;
    if (it.anchor === "middle") {
      ty = yy + it.r + 10 + it.nf.line - 5;
      label = { x: x - it.textW / 2, y: yy + it.r + 8, w: it.textW, h: it.blockH + 2 };
    } else {
      const dir = it.anchor === "start" ? 1 : -1;
      tx = x + dir * (it.r + 12);
      ty = yy - it.blockH / 2 + it.nf.line - 5;
      label = { x: dir > 0 ? tx : tx - it.textW, y: yy - it.blockH / 2 - 1, w: it.textW, h: it.blockH + 2 };
    }
    placed.set(n.id, { node: nodeById.get(n.id)!, x, y: yy, r: it.r, order: Math.abs(l - rootLayer), lines: it.lines, value: it.value, more: [], anchor: it.anchor, tx, ty, label, truncated: it.lines.join(" ") !== n.label });
  }
  const lnodes = nodes.map((n) => placed.get(n.id)!);

  const obstacles: Rect[] = lnodes.flatMap((n) => [circleRect(n, 6), n.label]);
  type PEdge = LEdge & { pts: [number, number][]; bowDir: number };
  const ledges: PEdge[] = edges.map((e) => {
    const a = placed.get(e.from)!;
    const b = placed.get(e.to)!;
    const la = layer.get(e.from)!;
    let pts: [number, number][];
    let bowDir = 0;
    if (la === layer.get(e.to)!) {
      bowDir = la === L && L > 0 ? -1 : 1;
      const bow = 90 + Math.abs(a.y - b.y) * 0.18;
      pts = [[a.x, a.y], [a.x + bowDir * bow, a.y], [b.x + bowDir * bow, b.y], [b.x, b.y]];
    } else {
      const mx = (a.x + b.x) / 2;
      pts = [[a.x, a.y], [mx, a.y], [mx, b.y], [b.x, b.y]];
    }
    const d = `M${pts[0]![0]},${pts[0]![1]} C${pts[1]![0]},${pts[1]![1]} ${pts[2]![0]},${pts[2]![1]} ${pts[3]![0]},${pts[3]![1]}`;
    return { ...e, d, order: Math.max(a.order, b.order), chip: null, tree: bowDir === 0, pts, bowDir };
  });
  const bez = (p: [number, number][], t: number): [number, number] => {
    const u = 1 - t;
    const f = (i: 0 | 1) => u ** 3 * p[0]![i] + 3 * u * u * t * p[1]![i] + 3 * u * t * t * p[2]![i] + t ** 3 * p[3]![i];
    return [f(0), f(1)];
  };
  const priority = (e: LEdge) => TONE_RANK[e.tone] * 1e15 + (Number(e.value) || 0) + (e.value ? 1 : 0);
  const chipCap = 200;
  for (const e of [...ledges].sort((x, z) => priority(z) - priority(x))) {
    const value = e.inlineValue ? null : shownValue(e.value, e.unit);
    const h = value ? 40 : 24;
    const shifts = e.bowDir ? [0, 24, 48, -24] : [0];
    // Try the full label first, then a shorter one, before giving up on the chip.
    outer: for (const [cap, t] of [chipCap, 104].flatMap((c) => [0.5, 0.42, 0.58, 0.34, 0.66, 0.27, 0.73].map((t) => [c, t] as const))) {
      const label = truncate(e.label, cap, F.chipLabel);
      const w = Math.max(measure(label, F.chipLabel), value ? measure(value, F.chipValue) : 0) + 18;
      for (const dx of shifts) {
        const [bx, cy] = bez(e.pts, t);
        const cx = bx + dx * e.bowDir;
        const rect = { x: cx - w / 2, y: cy - h / 2, w, h };
        if (obstacles.some((o) => overlap(rect, o, 4))) continue;
        e.chip = { ...rect, cx, cy, label, value };
        obstacles.push(rect);
        break outer;
      }
    }
  }
  const rects = [...lnodes.flatMap((n) => [circleRect(n, 4), n.label]), ...ledges.flatMap((e) => (e.chip ? [e.chip] : []))];
  for (const e of ledges) {
    if (!e.bowDir) continue;
    const ext = e.pts[0]![0] + e.bowDir * (Math.abs(e.pts[1]![0] - e.pts[0]![0]) * 0.75 + 4);
    rects.push({ x: Math.min(ext, e.pts[0]![0]), y: Math.min(e.pts[0]![1], e.pts[3]![1]), w: Math.abs(ext - e.pts[0]![0]), h: 1 });
  }
  const box = union(rects);
  return { nodes: lnodes, edges: ledges, all: edges, box: { x: box.x - 16, y: box.y - 16, w: box.w + 32, h: box.h + 32 } };
}

/** Phones: an indented tree in business order; each line says how it relates to the line it hangs from. */
function stackLayout(nodes: NetNode[], edges: GEdge[], root: string, width: number): Omit<Layout, "scale" | "mode"> {
  const layer = assignLayers(nodes, edges);
  const index = new Map(nodes.map((n, i) => [n.id, i] as const));
  const byId = new Map(nodes.map((n) => [n.id, n] as const));
  const kids = new Map<string, string[]>(nodes.map((n) => [n.id, []]));
  const seen = new Set([root]);
  const treeEdge = new Map<string, GEdge>();
  const queue = [root];
  while (queue.length) {
    const cur = queue.shift()!;
    const cand = edges
      .map((e) => ({ e, nb: e.from === cur ? e.to : e.to === cur ? e.from : null }))
      .filter((x): x is { e: GEdge; nb: string } => !!x.nb && !seen.has(x.nb))
      .sort((a, b) => layer.get(a.nb)! - layer.get(b.nb)! || index.get(a.nb)! - index.get(b.nb)!);
    for (const { e, nb } of cand) {
      if (seen.has(nb)) continue;
      seen.add(nb);
      kids.get(cur)!.push(nb);
      treeEdge.set(nb, e);
      queue.push(nb);
    }
  }
  for (const n of nodes) if (!seen.has(n.id)) kids.get(root)!.push(n.id);
  const rows: { id: string; depth: number; parent?: string }[] = [];
  const walk = (id: string, depth: number, parent?: string) => {
    rows.push({ id, depth, ...(parent ? { parent } : {}) });
    for (const k of kids.get(id)!) walk(k, depth + 1, id);
  };
  walk(root, 0);
  const rowIndex = new Map(rows.map((r, i) => [r.id, i] as const));
  const treeKeys = new Set([...treeEdge.values()].map((e) => e.key));
  const short = (id: string) => truncate(byId.get(id)?.label ?? id, 120, F.value);
  /** Relation text read from this node's point of view. */
  const relation = (e: GEdge, self: string) => {
    const other = e.from === self ? e.to : e.from;
    const val = e.inlineValue ? null : shownValue(e.value, e.unit);
    const text = e.from === self ? `${e.label} ${short(other)}` : `${short(other)} ${e.label}`;
    return val ? `${text} · ${val}` : text;
  };

  const pos = new Map<string, LNode>();
  let yCursor = 14;
  const lnodes: LNode[] = rows.map((row) => {
    const n = byId.get(row.id)!;
    const r = row.depth === 0 ? 17 : 13;
    const x = 22 + Math.min(row.depth, 5) * 22;
    const nf = row.depth === 0 ? F.root : F.name;
    const tx = x + r + 12;
    const avail = width - tx - 8;
    const e = treeEdge.get(row.id);
    // Root shows its own value; every other line shows its link to the line above it.
    const sub = row.depth === 0 ? shownValue(n.value, n.unit) : e ? relation(e, row.id) : "not linked";
    // Links not drawn as tree lines are listed once, on whichever end appears lower.
    const extra = edges.filter((x) => !treeKeys.has(x.key) && (x.from === row.id || x.to === row.id) && rowIndex.get(x.from === row.id ? x.to : x.from)! < rowIndex.get(row.id)!);
    const also = extra.length ? `also linked to ${extra.map((x) => `${short(x.from === row.id ? x.to : x.from)} (${x.label})`).join(", ")}` : null;
    const name = truncate(n.label, avail, nf);
    const subLines = sub ? wrap(sub, avail, F.value, 2) : [];
    const alsoLines = also ? wrap(also, avail, F.value, 2) : [];
    const subLine = subLines[0] ?? null;
    const alsoTone: Tone = extra.some((x) => x.tone === "risk") ? "risk" : "neutral";
    const more = [...subLines.slice(1).map((text) => ({ text, tone: "neutral" as Tone })), ...alsoLines.map((text) => ({ text, tone: alsoTone }))];
    const blockH = nf.line + (subLine ? F.value.line : 0) + more.length * F.value.line;
    const rowH = Math.max(2 * r, blockH) + 20;
    const y = yCursor + rowH / 2;
    yCursor += rowH;
    const textW = Math.max(measure(name, nf), subLine ? measure(subLine, F.value) : 0, ...more.map((m) => measure(m.text, F.value)));
    const ln: LNode = { node: n, x, y, r, order: row.depth, lines: [name], value: subLine, more, anchor: "start", tx, ty: y - blockH / 2 + nf.line - 5, label: { x: tx, y: y - blockH / 2 - 1, w: textW, h: blockH + 2 }, truncated: name !== n.label };
    pos.set(row.id, ln);
    return ln;
  });
  const ledges: LEdge[] = [];
  for (const row of rows) {
    if (!row.parent) continue;
    const p = pos.get(row.parent)!;
    const c = pos.get(row.id)!;
    const e = treeEdge.get(row.id);
    ledges.push({ ...(e ?? { key: `${row.parent}|${row.id}`, from: row.parent, to: row.id, label: "", tone: "neutral" as Tone }), d: `M${p.x},${p.y + p.r} V${c.y} H${c.x - c.r}`, order: c.order, chip: null, tree: true });
  }
  return { nodes: lnodes, edges: ledges, all: edges, box: { x: 0, y: 0, w: width, h: yCursor + 8 } };
}

/** Desktop cards get the layered map; only phone-width cards get the indented tree. */
const WIDE_MIN = 700;

function computeLayout(v: Net, width: number): Layout {
  family = (typeof document !== "undefined" && getComputedStyle(document.querySelector(".vera-stage") ?? document.body).fontFamily) || family;
  const { nodes, edges } = prepare(v);
  const root = rootOf(v, nodes);
  if (!root) return { mode: "wide", nodes: [], edges: [], all: [], box: { x: 0, y: 0, w: width, h: 100 }, scale: 1 };
  if (width < WIDE_MIN) return { ...stackLayout(nodes, edges, root, width), mode: "stack", scale: 1, root };
  let best: Layout | null = null;
  for (const [gap, cap] of [[230, 240], [210, 230], [190, 220], [172, 210], [156, 200], [142, 180], [130, 160], [120, 140]] as const) {
    const l = wideLayout(nodes, edges, root, gap, cap);
    const scale = Math.min(1, width / l.box.w);
    if (!best || scale > best.scale + 0.001) best = { ...l, mode: "wide", scale, root };
    // Prefer roomier spacing and longer names as long as type stays near full size.
    if (scale >= 0.9) return { ...l, mode: "wide", scale, root };
  }
  return best!;
}

// ---------- component ----------

function clean(t: { claimId?: string | undefined; evidenceIds?: string[] | undefined; title: string }) {
  return { title: t.title, ...(t.claimId ? { claimId: t.claimId } : {}), ...(t.evidenceIds ? { evidenceIds: t.evidenceIds } : {}) };
}

export function NetworkVisual({ v }: { v: Net }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(Math.round(el.clientWidth)));
    ro.observe(el);
    setWidth(Math.round(el.clientWidth));
    return () => ro.disconnect();
  }, []);
  const layout = useMemo(() => (width > 0 ? computeLayout(v, width) : null), [v, width]);
  const { open } = useReceipts();
  const [selected, setSelected] = useState<string | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const active = hover ?? selected;
  const neighbours = useMemo(() => {
    if (!active || !layout) return null;
    const s = new Set([active]);
    for (const e of layout.all) {
      if (e.from === active) s.add(e.to);
      if (e.to === active) s.add(e.from);
    }
    return s;
  }, [active, layout]);
  const sel = selected && layout ? layout.nodes.find((n) => n.node.id === selected) : undefined;
  const selEdges = sel && layout ? layout.all.filter((e) => e.from === sel.node.id || e.to === sel.node.id) : [];
  const byId = useMemo(() => new Map((layout?.nodes ?? []).map((n) => [n.node.id, n] as const)), [layout]);

  return (
    <div className="vs-net" ref={wrapRef}>
      {layout ? (
        <svg
          viewBox={`${layout.box.x} ${layout.box.y} ${layout.box.w} ${layout.box.h}`}
          width={layout.box.w * layout.scale}
          height={layout.box.h * layout.scale}
          className={`vs-net__svg is-${layout.mode}`}
          role="img"
          aria-label={v.title}
          onClick={() => setSelected(null)}
        >
          <g>
            {layout.edges.map((e) => {
              const dim = neighbours ? !(neighbours.has(e.from) && neighbours.has(e.to) && (e.from === active || e.to === active)) : false;
              const receipt = e.claimId || e.evidenceIds?.length ? { claimId: e.claimId, evidenceIds: e.evidenceIds, title: e.label } : null;
              const full = [e.full ?? e.label, e.inlineValue ? null : shownValue(e.value, e.unit)].filter(Boolean).join(" · ");
              return (
                <g key={e.key} className={`vs-net__edge vs-tone--${e.tone} ${e.tree ? "" : "is-cross"} ${dim ? "is-dim" : ""}`}>
                  <path d={e.d} pathLength={1} stroke={TONE_STROKE[e.tone]} style={{ animationDelay: `${e.order * STEP_MS - 200}ms` }}>
                    <title>{full}</title>
                  </path>
                  {e.chip ? (
                    <g
                      className={`vs-net__elabel ${receipt ? "is-receipt" : ""}`}
                      style={{ animationDelay: `${e.order * STEP_MS + 260}ms` }}
                      onClick={
                        receipt
                          ? (ev) => {
                              ev.stopPropagation();
                              open(clean(receipt));
                            }
                          : undefined
                      }
                    >
                      <title>{full}</title>
                      <rect x={e.chip.x} y={e.chip.y} width={e.chip.w} height={e.chip.h} rx={5} />
                      <text x={e.chip.cx} y={e.chip.value ? e.chip.cy - 5 : e.chip.cy + 4} textAnchor="middle" className="vs-net__etext">
                        {e.chip.label}
                      </text>
                      {e.chip.value ? (
                        <text x={e.chip.cx} y={e.chip.cy + 13} textAnchor="middle" className="vs-net__evalue">
                          {e.chip.value}
                        </text>
                      ) : null}
                    </g>
                  ) : null}
                </g>
              );
            })}
          </g>
          <g>
            {layout.nodes.map((p) => {
              const isFocus = p.node.id === layout.root;
              const tone = p.node.tone ?? "neutral";
              const dim = neighbours ? !neighbours.has(p.node.id) : false;
              const nf = isFocus ? F.root : F.name;
              return (
                <g
                  key={p.node.id}
                  className={`vs-net__node vs-tone--${tone} ${isFocus ? "is-focus" : ""} ${dim ? "is-dim" : ""} ${selected === p.node.id ? "is-selected" : ""}`}
                  onMouseEnter={() => setHover(p.node.id)}
                  onMouseLeave={() => setHover(null)}
                  onFocus={() => setHover(p.node.id)}
                  onBlur={() => setHover(null)}
                  onClick={(ev) => {
                    ev.stopPropagation();
                    setSelected((s) => (s === p.node.id ? null : p.node.id));
                  }}
                  tabIndex={0}
                  role="button"
                  aria-label={`${KIND_LABEL[p.node.kind]}: ${p.node.label}`}
                >
                  <title>{`${p.node.label}${p.node.value ? ` · ${shownValue(p.node.value, p.node.unit)}` : ""}`}</title>
                  <g className="vs-net__pop" style={{ animationDelay: `${p.order * STEP_MS}ms` }}>
                    {isFocus ? <circle cx={p.x} cy={p.y} r={p.r + 12} fill="none" stroke="color-mix(in srgb, var(--vs-accent) 40%, transparent)" strokeDasharray="3 5" /> : null}
                    {tone === "risk" ? <circle cx={p.x} cy={p.y} r={p.r + 6} className="vs-net__riskring" /> : null}
                    <circle cx={p.x} cy={p.y} r={p.r} className="vs-net__disc" stroke={isFocus ? "var(--vs-accent)" : TONE_STROKE[tone]} />
                    <g transform={`translate(${p.x - p.r * 0.5},${p.y - p.r * 0.5}) scale(${p.r / 24})`} className="vs-net__icon">
                      <path d={NODE_PATH[p.node.kind]} />
                    </g>
                    <text x={p.tx} y={p.ty} textAnchor={p.anchor} className={`vs-net__label ${isFocus ? "is-root" : ""}`}>
                      {p.lines.map((l, i) => (
                        <tspan key={i} x={p.tx} dy={i === 0 ? 0 : nf.line}>
                          {l}
                        </tspan>
                      ))}
                    </text>
                    {p.value ? (
                      <text x={p.tx} y={p.ty + (p.lines.length - 1) * nf.line + F.value.line} textAnchor={p.anchor} className="vs-net__value">
                        {p.value}
                      </text>
                    ) : null}
                    {p.more.map((m, i) => (
                      <text key={i} x={p.tx} y={p.ty + (p.lines.length - 1) * nf.line + F.value.line * (i + (p.value ? 2 : 1))} textAnchor={p.anchor} className={`vs-net__value vs-net__also vs-tone--${m.tone}`}>
                        {m.text}
                      </text>
                    ))}
                  </g>
                </g>
              );
            })}
          </g>
        </svg>
      ) : (
        <div style={{ height: 320 }} />
      )}
      <div className="vs-net__foot">
        {sel ? (
          <p className="vs-net__detail">
            {sel.node.claimId || sel.node.evidenceIds?.length ? (
              <button type="button" className="vs-linkbtn vs-net__receipt" onClick={() => open(clean({ claimId: sel.node.claimId, evidenceIds: sel.node.evidenceIds, title: sel.node.label }))}>
                Receipt ·{" "}
              </button>
            ) : null}
            <strong>{sel.node.label}</strong> · {KIND_LABEL[sel.node.kind]}
            {selEdges.map((e, i) => {
              const other = byId.get(e.from === sel.node.id ? e.to : e.from);
              const val = shownValue(e.value, e.unit);
              return (
                <span key={i}>
                  {" · "}
                  {e.label} {other?.node.label}
                  {val ? ` (${val})` : ""}
                </span>
              );
            })}
          </p>
        ) : (
          <div className="vs-net__legend">
            {(["property", "tenant", "loan", "lender", "guarantor", "entity"] as const)
              .filter((k) => v.nodes.some((n) => n.kind === k))
              .map((k) => (
                <span key={k}>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d={NODE_PATH[k]} />
                  </svg>
                  {KIND_LABEL[k]}
                </span>
              ))}
            <span className="vs-net__hint">Tap any node to trace its links</span>
          </div>
        )}
      </div>
    </div>
  );
}
