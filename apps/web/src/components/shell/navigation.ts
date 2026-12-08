/** VERA's navigation: one source for the rail, the mobile sheet and the command palette. */
export type NavigationIcon = "ask" | "dashboards" | "review" | "records" | "sources" | "settings";

export interface NavigationItem {
  href: string;
  label: string;
  icon: NavigationIcon;
  group: "work" | "settings";
  /** Extra words a person might type for it in the palette. */
  keywords: readonly string[];
}

export const ASK_HREF = "/ask";

export const NAVIGATION: readonly NavigationItem[] = [
  { href: ASK_HREF, label: "Ask VERA", icon: "ask", group: "work", keywords: ["chat", "voice", "question", "talk"] },
  { href: "/dashboards", label: "Dashboards", icon: "dashboards", group: "work", keywords: ["portfolio", "overview", "occupancy", "debt", "receivables"] },
  { href: "/review", label: "Review", icon: "review", group: "work", keywords: ["issues", "conflicts", "risks", "inbox", "flags"] },
  { href: "/records", label: "Records", icon: "records", group: "work", keywords: ["properties", "tenants", "leases", "loans", "documents"] },
  { href: "/sources", label: "Sources", icon: "sources", group: "work", keywords: ["accounting", "tracker", "documents", "freshness", "health"] },
  { href: "/settings", label: "Settings", icon: "settings", group: "settings", keywords: ["voice", "sign in", "motion", "theme", "dataset"] },
];

/** Page titles for the header and the browser tab. */
export function pageTitle(pathname: string): string {
  const item = NAVIGATION.find((n) => pathname === n.href || pathname.startsWith(`${n.href}/`));
  return item?.label ?? "VERA";
}
