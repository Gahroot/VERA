import { useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";

/** Keep the contents out of the reading flow until requested. Expensive panels mount on first open. */
export function Disclosure({ label, hint, children, lazy = false, className = "" }: { label: ReactNode; hint?: ReactNode; children: ReactNode; lazy?: boolean; className?: string }) {
  const [opened, setOpened] = useState(false);
  return (
    <details className={`vc-disclosure ${className}`} onToggle={lazy ? (event) => { if (event.currentTarget.open) setOpened(true); } : undefined}>
      <summary><ChevronRight size={15} aria-hidden="true" /><span className="vc-disclosure__label">{label}</span>{hint ? <span className="vc-disclosure__hint">{hint}</span> : null}</summary>
      {!lazy || opened ? <div className="vc-disclosure__body">{children}</div> : null}
    </details>
  );
}
