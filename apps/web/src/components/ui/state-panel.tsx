import {
  AlertTriangleIcon,
  BanIcon,
  CheckCircle2Icon,
  CircleDashedIcon,
  CircleXIcon,
  Clock3Icon,
  GitCompareArrowsIcon,
  InboxIcon,
  LoaderCircleIcon,
  LogInIcon,
  type LucideIcon,
  ShieldXIcon,
  WifiOffIcon,
} from "lucide-react";
import type * as React from "react";

import { cn } from "@/lib/utils";

export type StateKind =
  | "success"
  | "loading"
  | "empty"
  | "partial"
  | "stale"
  | "conflicted"
  | "unavailable"
  | "permission-denied"
  | "session-expired"
  | "validation"
  | "offline"
  | "unexpected-error";

const stateIcons = {
  success: CheckCircle2Icon,
  loading: LoaderCircleIcon,
  empty: InboxIcon,
  partial: CircleDashedIcon,
  stale: Clock3Icon,
  conflicted: GitCompareArrowsIcon,
  unavailable: BanIcon,
  "permission-denied": ShieldXIcon,
  "session-expired": LogInIcon,
  validation: CircleXIcon,
  offline: WifiOffIcon,
  "unexpected-error": AlertTriangleIcon,
} satisfies Record<StateKind, LucideIcon>;

const assertiveStates = new Set<StateKind>([
  "permission-denied",
  "session-expired",
  "validation",
  "offline",
  "unexpected-error",
]);

interface StatePanelProps extends Omit<React.ComponentProps<"div">, "title"> {
  kind: StateKind;
  title: React.ReactNode;
  description: React.ReactNode;
  density?: "panel" | "compact" | "page";
  headingLevel?: 1 | 2 | 3 | 4;
  titleId?: string;
}

function StatePanel({
  kind,
  title,
  description,
  density = "panel",
  headingLevel,
  titleId,
  className,
  children,
  role,
  ...props
}: StatePanelProps) {
  const StateIcon = stateIcons[kind];
  const Heading = headingLevel === undefined ? "strong" : (`h${headingLevel}` as const);
  const resolvedRole = role ?? (assertiveStates.has(kind) ? "alert" : "status");

  return (
    <div
      data-slot="state-panel"
      data-state-kind={kind}
      data-density={density}
      className={cn("state-surface", className)}
      role={resolvedRole}
      aria-live={resolvedRole === "status" ? "polite" : undefined}
      aria-atomic="true"
      aria-busy={kind === "loading" ? true : undefined}
      {...props}
    >
      <span className="state-surface-marker" aria-hidden="true">
        <StateIcon />
      </span>
      <div className="state-surface-copy">
        <Heading id={titleId}>{title}</Heading>
        <p>{description}</p>
        {children ? <div className="state-surface-actions">{children}</div> : null}
      </div>
    </div>
  );
}

export { StatePanel };
