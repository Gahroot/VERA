/**
 * The workspace frame: a floating glass rail (Work: Ask VERA, Dashboards, Review, Records,
 * Sources; Settings at the bottom), header controls as one glass capsule, ⌘K commands, and a
 * focus-managed sheet on narrow screens. On Ask VERA the rail is icons only, because the
 * conversation list is the expanded panel there.
 */
import { BookOpenCheck, Database, FileSearch, LayoutDashboard, type LucideIcon, Menu, MessageCircle, Settings, SquarePen } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Sidebar, SidebarContent, SidebarFooter, SidebarHeader, SidebarProvider, SidebarTrigger, useSidebar } from "@/components/ui/sidebar";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { useVoice } from "@/voice/VoiceProvider";
import { CommandPalette } from "./command-palette";
import { ASK_HREF, NAVIGATION, type NavigationIcon, type NavigationItem, pageTitle } from "./navigation";
import { ThemeToggle } from "./theme-toggle";
import { SyntheticPill, VeraChip, VeraWordmark } from "./vera-mark";

const railLinkClass =
  "relative flex min-h-11 items-center gap-3 rounded-[var(--radius-panel)] px-3 text-sm font-medium text-muted-foreground transition-[background-color,color,box-shadow] duration-[var(--duration-fast)] hover:bg-[var(--glass-hover)] hover:text-foreground";
const railLinkSelectedClass = "bg-[var(--glass-selected)] text-foreground shadow-[var(--glass-rim-small)] hover:bg-[var(--glass-selected)]";

export const iconMap: Record<NavigationIcon, LucideIcon> = {
  ask: MessageCircle,
  dashboards: LayoutDashboard,
  review: BookOpenCheck,
  records: Database,
  sources: FileSearch,
  settings: Settings,
};

function isSelected(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

function CollapsedTooltip({ children }: Readonly<{ children: ReactNode }>) {
  const { collapsed } = useSidebar();
  return collapsed ? <TooltipContent side="right">{children}</TooltipContent> : null;
}

function NavigationLinks({ items, mobile = false, label }: Readonly<{ items: readonly NavigationItem[]; mobile?: boolean; label: string }>) {
  const { pathname } = useLocation();
  return (
    <nav aria-label={label} className="grid gap-1">
      {items.map((item) => {
        const Icon = iconMap[item.icon];
        const selected = isSelected(pathname, item.href);
        const link = (
          <Link
            key={item.href}
            className={cn(railLinkClass, selected && railLinkSelectedClass, !mobile && "group-data-[collapsed=true]/sidebar:justify-center group-data-[collapsed=true]/sidebar:px-0")}
            to={item.href}
            aria-current={selected ? "page" : undefined}
          >
            <Icon className="size-5 shrink-0" aria-hidden="true" />
            <span className={cn("sidebar-label", !mobile && "group-data-[collapsed=true]/sidebar:sr-only")}>{item.label}</span>
          </Link>
        );
        return mobile ? (
          <SheetClose asChild key={item.href}>
            {link}
          </SheetClose>
        ) : (
          <Tooltip key={item.href}>
            <TooltipTrigger asChild>{link}</TooltipTrigger>
            <CollapsedTooltip>{item.label}</CollapsedTooltip>
          </Tooltip>
        );
      })}
    </nav>
  );
}

function WorkLinks({ mobile = false }: Readonly<{ mobile?: boolean }>) {
  return (
    <div className="grid gap-1">
      <p className={cn("mb-1 px-3 text-xs font-medium text-muted-foreground", !mobile && "group-data-[collapsed=true]/sidebar:sr-only")}>Work</p>
      <NavigationLinks items={NAVIGATION.filter((n) => n.group === "work")} mobile={mobile} label="Primary navigation" />
    </div>
  );
}

/** The synthetic company's name, from the active data set. */
function useCompany(): string | undefined {
  const [company, setCompany] = useState<string | undefined>();
  useEffect(() => {
    let alive = true;
    fetch("/api/dataset")
      .then((r) => (r.ok ? (r.json() as Promise<{ company?: string }>) : null))
      .then((d) => alive && d?.company && setCompany(d.company.replace(/\s*\(synthetic\)\s*$/i, "")))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);
  return company;
}

function DesktopSidebar({ company }: Readonly<{ company: string | undefined }>) {
  const { collapsed, canToggle } = useSidebar();
  return (
    <Sidebar className="group/sidebar z-20 transition-[width] duration-150">
      <SidebarHeader className={cn("justify-between gap-2", collapsed && "justify-center px-1.5")}>
        <Link to={ASK_HREF} className={cn("flex min-w-0 items-center gap-3 rounded-full", collapsed && "justify-center")} aria-label="VERA, Ask VERA">
          <VeraChip size={collapsed ? 52 : 64} />
          {collapsed ? null : <VeraWordmark />}
        </Link>
        {canToggle && !collapsed ? <SidebarTrigger /> : null}
      </SidebarHeader>
      {canToggle && collapsed ? (
        <div className="grid place-items-center pb-1">
          <SidebarTrigger />
        </div>
      ) : null}
      <SidebarContent className="min-w-0">
        <WorkLinks />
      </SidebarContent>
      <SidebarFooter className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2">
        <NavigationLinks items={NAVIGATION.filter((n) => n.group === "settings")} label="Settings" />
        {collapsed ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="mx-auto grid size-11 place-items-center rounded-full bg-[var(--glass-hover)]" tabIndex={0} aria-label={`Synthetic company${company ? `: ${company}` : ""}`}>
                <span className="size-2 rounded-full bg-[var(--status-warning)]" aria-hidden="true" />
              </span>
            </TooltipTrigger>
            <TooltipContent side="right">Synthetic company{company ? ` · ${company}` : ""}</TooltipContent>
          </Tooltip>
        ) : (
          <SyntheticPill company={company} stacked className="mx-1" />
        )}
      </SidebarFooter>
    </Sidebar>
  );
}

/** The voice session's state as a small pill in the header capsule. */
function VoiceStatusPill() {
  const { voice, mock } = useVoice();
  const { state, reconnecting } = voice;
  const label = mock
    ? "Mock voice"
    : reconnecting
      ? "Reconnecting"
      : state === "connecting"
        ? "Connecting"
        : state === "listening"
          ? voice.textOnly
            ? "Text session"
            : voice.muted
              ? "Muted"
              : "Listening"
          : state === "thinking"
            ? "Working"
            : state === "speaking"
              ? "Speaking"
              : state === "error"
                ? "Voice offline"
                : "Chat ready";
  const live = state === "listening" || state === "thinking" || state === "speaking";
  return (
    <span className="hidden h-9 items-center gap-2 rounded-full px-3 text-xs font-medium text-muted-foreground sm:inline-flex" role="status" aria-live="polite">
      <span
        className={cn("size-2 rounded-full", state === "error" ? "bg-[var(--status-error)]" : live ? "bg-primary" : mock ? "bg-[var(--status-warning)]" : "bg-[var(--status-unavailable)]", live && "animate-pulse")}
        aria-hidden="true"
      />
      {label}
    </span>
  );
}

export function AppShell({ children }: Readonly<{ children: ReactNode }>) {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const onAsk = isSelected(pathname, ASK_HREF);
  const company = useCompany();
  const { voice } = useVoice();
  const busy = voice.state === "thinking" || !!voice.activeTool;
  const title = pageTitle(pathname);
  useEffect(() => {
    document.title = title === "VERA" ? "VERA" : `${title} · VERA`;
  }, [title]);
  return (
    <TooltipProvider delayDuration={250}>
      <SidebarProvider pinnedCollapsed={onAsk}>
        <div className="app-atmosphere flex min-h-dvh" data-vera-busy={busy ? "" : undefined}>
          <DesktopSidebar company={company} />
          <div className="flex min-w-0 flex-1 flex-col">
            <header
              className={cn(
                // The frosting fades out downward, so scrolled content passes under it with no band.
                "sticky top-0 z-30 flex min-h-16 items-center justify-end gap-2 px-3 before:pointer-events-none before:absolute before:inset-0 before:-z-10 before:bg-[color-mix(in_oklab,var(--canvas)_72%,transparent)] before:backdrop-blur-xl before:content-[''] before:[mask-image:linear-gradient(to_bottom,#000_55%,transparent)] sm:px-5",
                // On desktop Ask the controls float over the stage instead of taking a row.
                onAsk && "lg:pointer-events-none lg:fixed lg:top-0 lg:right-0 lg:before:hidden",
              )}
            >
              <div className="mr-auto flex min-w-0 items-center gap-2 lg:hidden">
                <Sheet>
                  <SheetTrigger asChild>
                    <button className="glass-control grid size-11 shrink-0 place-items-center rounded-full" type="button" aria-label="Open navigation">
                      <Menu className="size-5" aria-hidden="true" />
                    </button>
                  </SheetTrigger>
                  <SheetContent className="flex flex-col p-0">
                    <SheetTitle className="sr-only">VERA navigation</SheetTitle>
                    <SheetDescription className="sr-only">Workspace pages and settings.</SheetDescription>
                    <div className="flex min-h-16 items-center gap-3 px-4 pt-2">
                      <VeraChip size={48} />
                      <VeraWordmark />
                    </div>
                    <div className="p-3">
                      <WorkLinks mobile />
                    </div>
                    <div className="mt-auto grid gap-2 p-3">
                      <NavigationLinks items={NAVIGATION.filter((n) => n.group === "settings")} mobile label="Settings" />
                      <SyntheticPill company={company} className="mx-1" />
                    </div>
                  </SheetContent>
                </Sheet>
                <span className="truncate text-[0.9375rem] font-semibold">{title}</span>
              </div>
              {/* One glass capsule holds the header's controls, as iOS groups a toolbar. */}
              <div className="glass pointer-events-auto flex items-center gap-0.5 rounded-full p-0.5" data-vera-exclude="">
                <VoiceStatusPill />
                {onAsk ? null : (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        className="grid size-11 place-items-center rounded-full text-muted-foreground hover:bg-[var(--glass-hover)] hover:text-foreground"
                        aria-label="New chat"
                        onClick={() => navigate(`${ASK_HREF}?new=1`)}
                      >
                        <SquarePen className="size-[1.125rem]" aria-hidden="true" />
                      </button>
                    </TooltipTrigger>
                    <TooltipContent>New chat</TooltipContent>
                  </Tooltip>
                )}
                <ThemeToggle />
                <CommandPalette />
              </div>
            </header>
            <div className={cn("flex min-h-0 min-w-0 flex-1 flex-col", onAsk && "lg:h-dvh")}>
              {/* Narrow screens: the synthetic label stays visible outside the sheet (Ask's stage shows its own). */}
              <div className={cn("flex justify-center px-3 pb-1 lg:hidden", onAsk && "hidden")}>
                <SyntheticPill company={company} />
              </div>
              {children}
            </div>
          </div>
        </div>
      </SidebarProvider>
    </TooltipProvider>
  );
}
