import type { SourceSystem } from "@vera/investigation";

type NodeKind = "property" | "tenant" | "loan" | "lender" | "guarantor" | "entity" | "person";

/** Stroke paths drawn in a 24×24 box. Shared by HTML icons and the SVG network. */
export const SYSTEM_PATH: Record<SourceSystem, string> = {
  accounting: "M5 3h14v18H5z M8.5 7.5h7 M8.5 11h7 M8.5 14.5h4 M14 17.5h1.5",
  tracker: "M3.5 4h17v16h-17z M9.2 4v16 M14.8 4v16 M5.5 7.5h2 M11 7.5h2 M11 10.5h2 M16.7 7.5h2",
  documents: "M6 3h8l4 4v14H6z M14 3v4h4 M9 11.5h6 M9 14.5h6 M9 17.5h3.5",
};

export const NODE_PATH: Record<NodeKind, string> = {
  property: "M4 21V8l8-5 8 5v13 M9 21v-5h6v5 M8 10.5h1.5 M14.5 10.5H16 M8 13.5h1.5 M14.5 13.5H16",
  tenant: "M4 10l1.5-5h13L20 10 M4 10h16 M4 10c0 1.6 1.3 2.6 2.7 2.6S9.3 11.6 9.3 10c0 1.6 1.3 2.6 2.7 2.6s2.7-1 2.7-2.6c0 1.6 1.3 2.6 2.6 2.6S20 11.6 20 10 M5.5 12.5V20h13v-7.5 M10 20v-4h4v4",
  loan: "M3 7h18v10H3z M12 9.5v5 M13.6 10.2c-.4-.5-1-.7-1.6-.7-.9 0-1.6.4-1.6 1.1 0 1.5 3.2.8 3.2 2.5 0 .7-.7 1.1-1.6 1.1-.7 0-1.3-.3-1.7-.8 M6 12h.5 M17.5 12h.5",
  lender: "M3 9.5L12 4l9 5.5 M4.5 9.5h15 M6.5 12v6 M10.2 12v6 M13.8 12v6 M17.5 12v6 M4 20.5h16",
  guarantor: "M12 3l7.5 3v5.5c0 4.6-3.2 8-7.5 9.5-4.3-1.5-7.5-4.9-7.5-9.5V6z M8.8 12l2.2 2.2 4.3-4.4",
  entity: "M12 3l7.8 4.5v9L12 21l-7.8-4.5v-9z M12 3v18 M4.2 7.5L12 12l7.8-4.5",
  person: "M12 11.5a3.8 3.8 0 1 0 0-7.6 3.8 3.8 0 0 0 0 7.6z M4.5 20.5c.8-3.8 3.8-6 7.5-6s6.7 2.2 7.5 6",
};

export function Glyph({ d, size = 18, className }: { d: string; size?: number; className?: string }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

export function SystemIcon({ system, size = 18 }: { system: SourceSystem; size?: number }) {
  return <Glyph d={SYSTEM_PATH[system]} size={size} />;
}

export const CHECK = "M5 12.5l4.5 4.5L19 7.5";
export const CROSS = "M6.5 6.5l11 11 M17.5 6.5l-11 11";
export const ARROW = "M5 12h14 M13 6l6 6-6 6";
export const RECEIPT = "M6 3h12v18l-2-1.3-2 1.3-2-1.3-2 1.3-2-1.3L6 21z M9 8h6 M9 11.5h6 M9 15h3.5";
