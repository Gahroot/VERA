/**
 * Segmented control styling (pill track, raised selected pill), shared by every tab-like or
 * view-switcher row. Callers keep their own semantics (`aria-current`, `aria-pressed`,
 * `aria-selected`, or `data-state="active"`); each marks the selected pill.
 */
export const segmentedTrackClass =
  "inline-flex max-w-full flex-wrap items-center gap-0.5 rounded-full bg-[var(--surface-muted)] p-0.5";

export const segmentedItemClass =
  "inline-flex min-h-11 items-center justify-center gap-1.5 rounded-full px-4 text-sm font-medium whitespace-nowrap text-muted-foreground transition-[background-color,color,box-shadow] duration-[var(--duration-fast)] hover:text-foreground aria-[current=page]:bg-[var(--surface)] aria-[current=page]:text-foreground aria-[current=page]:shadow-[var(--glass-rim-small)] aria-[current=true]:bg-[var(--surface)] aria-[current=true]:text-foreground aria-[current=true]:shadow-[var(--glass-rim-small)] aria-pressed:bg-[var(--surface)] aria-pressed:text-foreground aria-pressed:shadow-[var(--glass-rim-small)] aria-selected:bg-[var(--surface)] aria-selected:text-foreground aria-selected:shadow-[var(--glass-rim-small)] data-[state=active]:bg-[var(--surface)] data-[state=active]:text-foreground data-[state=active]:shadow-[var(--glass-rim-small)]";
