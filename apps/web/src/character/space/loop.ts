/**
 * The one requestAnimationFrame loop: the main VERA, her overlay, minis and
 * orbiters all paint from it. Stops when nobody subscribes.
 */
type Fn = (now: number) => void;
const subs = new Set<Fn>();
let raf = 0;

function tick(now: number): void {
  raf = 0;
  for (const f of [...subs]) f(now);
  if (subs.size > 0 && raf === 0) raf = requestAnimationFrame(tick);
}

export function onFrame(fn: Fn): () => void {
  subs.add(fn);
  if (raf === 0) raf = requestAnimationFrame(tick);
  return () => {
    subs.delete(fn);
    if (subs.size === 0 && raf !== 0) {
      cancelAnimationFrame(raf);
      raf = 0;
    }
  };
}
