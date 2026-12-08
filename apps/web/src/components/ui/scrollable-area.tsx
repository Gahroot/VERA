import type * as React from "react";
import { cn } from "@/lib/utils";

/**
 * A dependency-free scroll container for shell regions that need native keyboard,
 * touch, high-contrast, and on-screen-keyboard behavior.
 */
export function ScrollableArea({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="scrollable-area"
      className={cn("min-h-0 overflow-auto overscroll-contain", className)}
      {...props}
    />
  );
}
