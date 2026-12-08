import type * as React from "react";

import { cn } from "@/lib/utils";

/**
 * Page frame for every authenticated route outside Ask VERA. One content rail per width so
 * the header, filters, and content share the same edges on every page.
 *
 * - `narrow`: forms and settings (the Ask page's `max-w-3xl` rail).
 * - `default`: administration lists and single-record pages.
 * - `wide`: data-dense workspaces (records, review, sources, dashboards).
 */
const pageWidths = {
  narrow: "max-w-3xl",
  default: "max-w-6xl",
  wide: "max-w-[90rem]",
} as const;

export type PageWidth = keyof typeof pageWidths;

interface PageProps extends React.ComponentProps<"main"> {
  width?: PageWidth;
}

function Page({ width = "default", className, children, ...props }: PageProps) {
  return (
    <main
      data-slot="page"
      data-width={width}
      id="main-content"
      className={cn(
        "mx-auto grid w-full content-start gap-6 px-4 pt-2 pb-12 sm:px-6 lg:px-8",
        pageWidths[width],
        className,
      )}
      {...props}
    >
      {children}
    </main>
  );
}

interface PageHeaderProps extends Omit<React.ComponentProps<"header">, "title"> {
  /** A short sentence-case group name above the title, such as "Administration". */
  context?: React.ReactNode;
  title: React.ReactNode;
  titleId?: string;
  description?: React.ReactNode;
  /** Primary page actions; they sit beside the title on wide screens and wrap below on phones. */
  actions?: React.ReactNode;
}

/** Page title block: VERA-scale heading, no rule underneath. Extra children render below. */
function PageHeader({
  context,
  title,
  titleId,
  description,
  actions,
  className,
  children,
  ...props
}: PageHeaderProps) {
  return (
    <header data-slot="page-header" className={cn("grid gap-3", className)} {...props}>
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div className="grid min-w-0 gap-1">
          {context === undefined ? null : (
            <p className="context-label m-0" data-slot="page-context">
              {context}
            </p>
          )}
          <h1 className="m-0 min-w-0 break-words" id={titleId}>
            {title}
          </h1>
          {description === undefined ? null : (
            <p className="m-0 max-w-2xl text-pretty text-muted-foreground">{description}</p>
          )}
        </div>
        {actions === undefined ? null : (
          <div className="flex flex-wrap items-center gap-2" data-slot="page-actions">
            {actions}
          </div>
        )}
      </div>
      {children}
    </header>
  );
}

interface PageSectionProps extends Omit<React.ComponentProps<"section">, "title"> {
  title?: React.ReactNode;
  /** Required when `title` is set, so the section is labelled by its heading. */
  titleId?: string;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  /** `card` puts the section on a solid surface; `plain` keeps it on the canvas. */
  variant?: "card" | "plain";
  headingLevel?: 2 | 3;
}

/** A titled region of a page. Sections separate by material and space, never by drawn rules. */
function PageSection({
  title,
  titleId,
  description,
  actions,
  variant = "card",
  headingLevel = 2,
  className,
  children,
  ...props
}: PageSectionProps) {
  const Heading = headingLevel === 2 ? "h2" : "h3";
  const hasHeader = title !== undefined || actions !== undefined;
  return (
    <section
      data-slot="page-section"
      data-variant={variant}
      aria-labelledby={title === undefined ? undefined : titleId}
      className={cn(
        "grid min-w-0 content-start gap-4",
        variant === "card" && "surface-card rounded-[var(--radius-region)] p-4 sm:p-5",
        className,
      )}
      {...props}
    >
      {hasHeader ? (
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
          <div className="grid min-w-0 gap-0.5">
            {title === undefined ? null : (
              <Heading className="m-0 text-base font-semibold tracking-[-0.01em]" id={titleId}>
                {title}
              </Heading>
            )}
            {description === undefined ? null : (
              <p className="m-0 max-w-2xl text-sm text-muted-foreground">{description}</p>
            )}
          </div>
          {actions === undefined ? null : (
            <div className="flex flex-wrap items-center gap-2">{actions}</div>
          )}
        </div>
      ) : null}
      {children}
    </section>
  );
}

export { Page, PageHeader, PageSection };
