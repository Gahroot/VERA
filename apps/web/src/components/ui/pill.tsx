import type * as React from "react";

import { cn } from "@/lib/utils";

/**
 * A neutral metadata pill (muted ground, ink text): provenance, "Known at …", counts, scope.
 * Status uses `StatusBadge`, never a tinted pill.
 */
function Pill({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="pill"
      className={cn(
        "inline-flex min-h-6 w-fit max-w-full items-center gap-1.5 rounded-full bg-[var(--surface-muted)] px-2.5 py-0.5 text-xs font-medium text-foreground [&>svg]:size-3.5 [&>svg]:shrink-0 [&>svg]:text-muted-foreground",
        className,
      )}
      {...props}
    />
  );
}

export { Pill };
