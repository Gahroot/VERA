import type * as React from "react";

import { cn } from "@/lib/utils";

const columnClasses = {
  1: "",
  2: "sm:grid-cols-2",
  3: "sm:grid-cols-2 lg:grid-cols-3",
  4: "sm:grid-cols-2 lg:grid-cols-4",
} as const;

interface DescriptionListProps extends React.ComponentProps<"dl"> {
  columns?: keyof typeof columnClasses;
}

/**
 * Label/value facts as quiet tiles (muted ground, rounded), replacing ruled ledger grids.
 * Use `DescriptionItem` children.
 */
function DescriptionList({ columns = 2, className, ...props }: DescriptionListProps) {
  return (
    <dl
      data-slot="description-list"
      className={cn("m-0 grid gap-2", columnClasses[columns], className)}
      {...props}
    />
  );
}

interface DescriptionItemProps extends Omit<React.ComponentProps<"div">, "title"> {
  label: React.ReactNode;
  /** Secondary line under the value, such as who manages the field. */
  hint?: React.ReactNode;
  /** Monospace for identifiers, hashes, and temporal coordinates. */
  technical?: boolean;
}

function DescriptionItem({
  label,
  hint,
  technical = false,
  className,
  children,
  ...props
}: DescriptionItemProps) {
  return (
    <div
      data-slot="description-item"
      className={cn(
        "grid min-w-0 content-start gap-1 rounded-[var(--radius-panel)] bg-[var(--surface-muted)] px-3.5 py-3",
        className,
      )}
      {...props}
    >
      <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
      <dd
        className={cn(
          "m-0 font-semibold break-words [font-variant-numeric:tabular-nums]",
          technical && "font-mono text-sm font-medium break-all",
        )}
      >
        {children}
      </dd>
      {hint === undefined ? null : <dd className="m-0 text-xs text-muted-foreground">{hint}</dd>}
    </div>
  );
}

export { DescriptionItem, DescriptionList };
