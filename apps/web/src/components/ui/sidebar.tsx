
// Adapted from shadcn/ui sidebar-07 (MIT): https://ui.shadcn.com/blocks/sidebar
import { PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { type ComponentProps, createContext, type ReactNode, useContext, useState } from "react";
import { cn } from "@/lib/utils";

interface SidebarContextValue {
  collapsed: boolean;
  /** False where the page pins the rail to icons (Ask VERA, whose chat list is the panel). */
  canToggle: boolean;
  toggle: () => void;
}

/** The expanded/collapsed choice (non-sensitive, per browser). */
const SIDEBAR_KEY = "vera.sidebar";

const SidebarContext = createContext<SidebarContextValue | null>(null);

export function SidebarProvider({
  defaultCollapsed = false,
  pinnedCollapsed = false,
  children,
}: Readonly<{ defaultCollapsed?: boolean; pinnedCollapsed?: boolean; children: ReactNode }>) {
  const [collapsed, setCollapsed] = useState(() => {
    try {
      const saved = localStorage.getItem(SIDEBAR_KEY);
      return saved === null ? defaultCollapsed : saved === "collapsed";
    } catch {
      return defaultCollapsed;
    }
  });
  const toggle = () => {
    setCollapsed((current) => {
      const next = !current;
      try {
        localStorage.setItem(SIDEBAR_KEY, next ? "collapsed" : "expanded");
      } catch {
        // Storage blocked: the choice lasts for this visit.
      }
      return next;
    });
  };
  const value = { collapsed: collapsed || pinnedCollapsed, canToggle: !pinnedCollapsed, toggle };
  return <SidebarContext.Provider value={value}>{children}</SidebarContext.Provider>;
}

export function useSidebar() {
  const context = useContext(SidebarContext);
  if (context === null) throw new Error("useSidebar must be used within SidebarProvider");
  return context;
}

export function Sidebar({ className, ...props }: ComponentProps<"aside">) {
  const { collapsed } = useSidebar();
  return (
    <aside
      className={cn(
        // A floating glass rail, inset from the window edge as current sidebars float.
        "glass sticky top-2 hidden h-[calc(100dvh-1rem)] shrink-0 self-start rounded-[var(--radius-card)] text-foreground lg:ms-2 lg:mt-2 lg:flex lg:w-64 lg:flex-col",
        collapsed && "lg:w-[4.5rem]",
        className,
      )}
      data-collapsed={collapsed ? "true" : "false"}
      {...props}
    />
  );
}

export function SidebarHeader({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("flex min-h-16 items-center p-3", className)} {...props} />;
}

export function SidebarContent({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("min-h-0 flex-1 overflow-y-auto p-3", className)} {...props} />;
}

export function SidebarFooter({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("p-3", className)} {...props} />;
}

export function SidebarTrigger({ className }: Readonly<{ className?: string }>) {
  const { collapsed, toggle } = useSidebar();
  const Icon = collapsed ? PanelLeftOpen : PanelLeftClose;
  return (
    <button
      className={cn(
        "grid size-11 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-[var(--glass-hover)] hover:text-foreground",
        className,
      )}
      type="button"
      onClick={toggle}
      aria-label={collapsed ? "Expand navigation" : "Collapse navigation"}
      aria-pressed={collapsed}
    >
      <Icon className="size-5" aria-hidden="true" />
    </button>
  );
}
