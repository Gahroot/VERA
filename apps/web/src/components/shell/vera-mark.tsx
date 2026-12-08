import { VeraCharacter } from "@/character";
import { useMotionMode } from "@/lib/preferences";
import { cn } from "@/lib/utils";

/** VERA's living character as a 64px chip beside the wordmark (smaller on the icon rail). */
export function VeraChip({ size = 64, className }: Readonly<{ size?: number; className?: string }>) {
  const mode = useMotionMode();
  return (
    <span className={cn("grid shrink-0 place-items-center overflow-hidden rounded-full bg-[#0a0a0c]", className)} style={{ width: size, height: size }} aria-hidden="true">
      <VeraCharacter size={size} state="idle" mode={mode} label="VERA" />
    </span>
  );
}

/** The VERA wordmark: letter-spaced caps, plain ink. */
export function VeraWordmark({ className }: Readonly<{ className?: string }>) {
  return (
    <span className={cn("text-[1.0625rem] font-semibold tracking-[0.32em] text-foreground", className)}>
      VERA
    </span>
  );
}

/** The synthetic-company pill: always on screen somewhere. */
export function SyntheticPill({ company, stacked = false, className }: Readonly<{ company?: string | undefined; stacked?: boolean; className?: string }>) {
  const title = "Every company, person, property and record in VERA is fictional.";
  if (stacked) {
    // In the rail: two short lines, so the company name never runs past the panel.
    return (
      <span className={cn("grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-x-2 rounded-[var(--radius-panel)] bg-[var(--glass-hover)] px-3 py-2 text-xs", className)} title={title}>
        <span className="size-1.5 rounded-full bg-[var(--status-warning)]" aria-hidden="true" />
        <span className="font-semibold text-foreground">Synthetic company</span>
        {company ? <span className="col-start-2 truncate text-muted-foreground">{company}</span> : null}
      </span>
    );
  }
  return (
    <span className={cn("inline-flex min-h-7 max-w-full items-center gap-2 rounded-full bg-[var(--glass-hover)] px-3 py-1 text-xs font-medium text-muted-foreground", className)} title={title}>
      <span className="size-1.5 shrink-0 rounded-full bg-[var(--status-warning)]" aria-hidden="true" />
      <span className="truncate">Synthetic company{company ? ` · ${company}` : ""}</span>
    </span>
  );
}
