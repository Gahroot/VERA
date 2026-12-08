/**
 * Small pieces shared by the Dashboards and Review pages: data-set pills,
 * a receipts host that opens the stage's evidence drawer for any result, a
 * host for the stage's black-and-gold visuals, and the JSON fetch.
 */
import { useCallback, useMemo, useState, type ReactNode } from "react";
import type { InvestigationResult } from "@vera/investigation";
import { CalendarIcon, DatabaseIcon } from "lucide-react";
import { Pill } from "@/components/ui/pill";
import { EvidenceDrawer, ReceiptsProvider, type ReceiptTarget } from "../../stage/receipts";
import { formatDate } from "../../stage/format";
import "../../stage/stage.css";
import "./dash.css";

export function askHref(question: string): string {
  return `/ask?q=${encodeURIComponent(question)}`;
}

/** As-of and data-set pills. The synthetic-company badge lives in the shell. */
export function DataPills({ asOf, variant }: { asOf?: string | undefined; variant?: string | undefined; company?: string | undefined }) {
  return (
    <>
      {asOf ? (
        <Pill>
          <CalendarIcon aria-hidden="true" /> As of {formatDate(asOf)}
        </Pill>
      ) : null}
      {variant ? (
        <Pill title="Which synthetic evidence set the server has loaded (switch it in Settings).">
          <DatabaseIcon aria-hidden="true" /> Data set: {variant}
        </Pill>
      ) : null}
    </>
  );
}

/** The stage visuals keep their own black-and-gold look; this gives them the stage's tokens without its full-screen frame. */
export function StageHost({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={`vera-stage vd-host ${className ?? ""}`}>{children}</div>;
}

type Opened = { result: InvestigationResult; target: ReceiptTarget } | null;

/** One evidence drawer for many results. */
export function useReceiptsHost() {
  const [opened, setOpened] = useState<Opened>(null);
  const close = useCallback(() => setOpened(null), []);
  const openFor = useCallback((result: InvestigationResult, target: ReceiptTarget) => setOpened({ result, target }), []);
  const drawer = opened ? (
    <StageHost className="vd-host--drawer">
      <EvidenceDrawer result={opened.result} target={opened.target} onClose={close} />
    </StageHost>
  ) : null;
  return { openFor, drawer };
}
export type OpenFor = ReturnType<typeof useReceiptsHost>["openFor"];

export function ResultReceipts({ result, openFor, children }: { result: InvestigationResult; openFor: OpenFor; children: ReactNode }) {
  const value = useMemo(() => ({ result, open: (t: ReceiptTarget) => openFor(result, t) }), [result, openFor]);
  return <ReceiptsProvider value={value}>{children}</ReceiptsProvider>;
}

export async function getJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, signal ? { signal } : {});
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status}).`);
  return body;
}
