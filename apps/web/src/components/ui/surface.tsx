import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import type * as React from "react";

import { cn } from "@/lib/utils";

/**
 * The solid content surface from the glass system: white (light) or near-black (dark), a lit rim
 * and a soft drop shadow, no border. Data always sits on this, never on blurred glass.
 *
 * - `card` (default): a content block, 20px radius.
 * - `panel`: a smaller nested block or list row group, 14px radius.
 * - `inset`: a quiet sunken area inside a card (muted ground, no shadow) for secondary detail.
 * - `glass`: floating chrome only (toolbars, filter bars that stick over content).
 */
const surfaceVariants = cva("min-w-0", {
  variants: {
    variant: {
      card: "surface-card rounded-[var(--radius-region)]",
      panel: "surface-card rounded-[var(--radius-panel)]",
      inset: "rounded-[var(--radius-panel)] bg-[var(--surface-muted)]",
      glass: "glass rounded-[var(--radius-region)]",
    },
    padding: {
      none: "",
      sm: "p-3",
      md: "p-4 sm:p-5",
      lg: "p-5 sm:p-6",
    },
  },
  defaultVariants: { variant: "card", padding: "md" },
});

interface SurfaceProps extends React.ComponentProps<"div">, VariantProps<typeof surfaceVariants> {
  /** Render as the single child element (a `section`, `li`, `article`, `form`...). */
  asChild?: boolean;
}

function Surface({ className, variant, padding, asChild = false, ...props }: SurfaceProps) {
  const Comp = asChild ? Slot : "div";
  return (
    <Comp
      data-slot="surface"
      data-variant={variant ?? "card"}
      className={cn(surfaceVariants({ variant, padding }), className)}
      {...props}
    />
  );
}

export { Surface, surfaceVariants };
