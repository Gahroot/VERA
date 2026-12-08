/**
 * AnchorRegistry over the DOM: every element marked `data-vera-anchor="id"`,
 * as viewport rects (the overlay is fixed to the viewport, so overlay px =
 * client px). Rescans on DOM changes, re-measures on resize/scroll (any
 * scroller, capture phase) and at most every 120 ms otherwise (entrance
 * animations move things without resizing them). Reads only: never writes
 * layout, so measuring never forces a reflow mid-frame of its own making.
 */
import type { AnchorRegistry } from "../kernel/types";

const STALE_MS = 120;

export class DomAnchors implements AnchorRegistry {
  private els = new Map<string, Element>();
  private rects = new Map<string, DOMRectReadOnly>();
  private scanDirty = true;
  private measuredAt = -1e9;
  private dirty = true;
  private mo: MutationObserver | null = null;
  private ro: ResizeObserver | null = null;
  private off: (() => void) | null = null;

  constructor(private root: ParentNode & Node = document) {
    this.connect();
  }

  /** Start watching the DOM (idempotent; again after `destroy`, as React's StrictMode remounts do). */
  connect(): void {
    if (this.off) return;
    this.scanDirty = true;
    this.dirty = true;
    const root = this.root;
    if (typeof MutationObserver !== "undefined") {
      this.mo = new MutationObserver(() => void (this.scanDirty = true));
      this.mo.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-vera-anchor"] });
    }
    if (typeof ResizeObserver !== "undefined") {
      this.ro = new ResizeObserver(() => void (this.dirty = true));
      for (const el of this.els.values()) this.ro.observe(el);
    }
    const mark = () => void (this.dirty = true);
    window.addEventListener("resize", mark);
    document.addEventListener("scroll", mark, { capture: true, passive: true });
    this.off = () => {
      window.removeEventListener("resize", mark);
      document.removeEventListener("scroll", mark, { capture: true });
    };
  }

  private scan(): void {
    this.scanDirty = false;
    this.dirty = true;
    const next = new Map<string, Element>();
    this.root.querySelectorAll("[data-vera-anchor]").forEach((el) => {
      const id = el.getAttribute("data-vera-anchor");
      if (id) next.set(id, el);
    });
    for (const [id, el] of this.els) if (next.get(id) !== el) this.ro?.unobserve(el);
    for (const [id, el] of next) if (this.els.get(id) !== el) this.ro?.observe(el);
    this.els = next;
  }

  /** Bring rects up to date (cheap when nothing changed). */
  refresh(force = false): void {
    if (this.scanDirty) this.scan();
    const now = performance.now();
    if (!force && !this.dirty && now - this.measuredAt < STALE_MS) return;
    this.dirty = false;
    this.measuredAt = now;
    this.rects.clear();
    for (const [id, el] of this.els) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) this.rects.set(id, r);
    }
  }

  get(id: string): DOMRectReadOnly | null {
    this.refresh();
    return this.rects.get(id) ?? null;
  }

  list(): string[] {
    this.refresh();
    return [...this.rects.keys()];
  }

  destroy(): void {
    this.mo?.disconnect();
    this.ro?.disconnect();
    this.mo = this.ro = null;
    this.off?.();
    this.off = null;
  }
}
