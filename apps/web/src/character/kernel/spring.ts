/** Critically damped springs: every channel output eases with these, so transitions never snap. */
export interface Spring {
  x: number;
  v: number;
}

/** Advance `s` toward `target`; `omega` is the stiffness (rad/s, ~2π/settle-time). Exact, stable for any dt. */
export function springTo(s: Spring, target: number, omega: number, dt: number): number {
  const x = s.x - target;
  const e = Math.exp(-omega * dt);
  const tmp = (s.v + omega * x) * dt;
  s.x = target + (x + tmp) * e;
  s.v = (s.v - omega * tmp) * e;
  return s.x;
}

export function spring(x = 0): Spring {
  return { x, v: 0 };
}
