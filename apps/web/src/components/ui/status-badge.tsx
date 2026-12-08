import {
  AlertTriangleIcon,
  BanIcon,
  CheckCircle2Icon,
  CircleXIcon,
  InfoIcon,
  type LucideIcon,
} from "lucide-react";
import type * as React from "react";

/** Status colours: the only status carrier (filled dot/icon plus ink text). */
export type StatusTone = "success" | "warning" | "error" | "info" | "unavailable";

import { cn } from "@/lib/utils";

const statusIcons = {
  success: CheckCircle2Icon,
  warning: AlertTriangleIcon,
  error: CircleXIcon,
  info: InfoIcon,
  unavailable: BanIcon,
} satisfies Record<StatusTone, LucideIcon>;


interface StatusBadgeProps extends React.ComponentProps<"span"> {
  tone: StatusTone;
}

function StatusBadge({ className, tone, children, ...props }: StatusBadgeProps) {
  const StatusIcon = statusIcons[tone];

  return (
    <span
      data-slot="status-badge"
      data-tone={tone}
      className={cn(
        "inline-flex min-h-6 w-fit items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold",
        "bg-status-success text-[var(--status-success-ink)] data-[tone=warning]:bg-status-warning data-[tone=warning]:text-[var(--status-warning-ink)]",
        "data-[tone=error]:bg-status-error data-[tone=error]:text-[var(--status-ink)] data-[tone=info]:bg-status-info data-[tone=info]:text-[var(--status-ink)] data-[tone=unavailable]:bg-status-unavailable data-[tone=unavailable]:text-[var(--status-ink)]",
        className,
      )}
      {...props}
    >
      <StatusIcon className="size-3.5" strokeWidth={2.25} aria-hidden="true" />
      {children}
    </span>
  );
}

export { StatusBadge };
