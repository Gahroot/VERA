import { ChevronRightIcon } from "lucide-react";
import type * as React from "react";

import { cn } from "@/lib/utils";

interface DisclosureProps extends Omit<React.ComponentProps<"details">, "title"> {
  summary: React.ReactNode;
  /** Muted secondary text after the summary label, such as a count. */
  meta?: React.ReactNode;
  summaryClassName?: string;
}

/**
 * Native `details` with a rotating chevron and a 44px summary target, replacing the bare
 * browser triangle. Never put the only error, required choice, or recovery action inside.
 */
function Disclosure({
  summary,
  meta,
  summaryClassName,
  className,
  children,
  ...props
}: DisclosureProps) {
  return (
    <details
      data-slot="disclosure"
      className={cn("group/disclosure min-w-0", className)}
      {...props}
    >
      <summary
        className={cn(
          "flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-[var(--radius-control)] text-sm font-medium select-none hover:text-foreground [&::-webkit-details-marker]:hidden",
          summaryClassName,
        )}
      >
        <ChevronRightIcon
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground transition-transform duration-[var(--duration-fast)] group-open/disclosure:rotate-90 motion-reduce:transition-none"
        />
        <span className="min-w-0">{summary}</span>
        {meta === undefined ? null : (
          <span className="ms-auto text-xs font-normal text-muted-foreground">{meta}</span>
        )}
      </summary>
      <div className="pb-2 ps-6">{children}</div>
    </details>
  );
}

export { Disclosure };
