import type * as React from "react";

import { StatePanel } from "@/components/ui/state-panel";

interface EmptyStateProps extends React.ComponentProps<"div"> {
  title: string;
  description: string;
}

function EmptyState({ title, description, className, children, ...props }: EmptyStateProps) {
  return (
    <StatePanel
      kind="empty"
      title={title}
      description={description}
      className={`data-empty-state${className ? ` ${className}` : ""}`}
      {...props}
    >
      {children}
    </StatePanel>
  );
}

export { EmptyState };
