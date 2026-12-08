/** Settings: voice and sign-in, motion, theme, the demo data set, and what the company is. */
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { MotionMode } from "@/character/kernel/types";
import { Button } from "@/components/ui/button";
import { DescriptionItem, DescriptionList } from "@/components/ui/description-list";
import { Page, PageHeader, PageSection } from "@/components/ui/page";
import { segmentedItemClass, segmentedTrackClass } from "@/components/ui/segmented";
import { StatusBadge } from "@/components/ui/status-badge";
import { currentTheme, setTheme, subscribeTheme } from "@/lib/theme";
import { setMotionMode, useMotionMode } from "@/lib/preferences";
import { useVoice } from "@/voice/VoiceProvider";

const SOURCE_NAME = { ggcoder: "GG Coder login", codex: "Codex login on this Mac", vera: "VERA's own sign-in", apikey: "API key" } as const;

const MOTION: { value: MotionMode; label: string; hint: string }[] = [
  { value: "full", label: "Full", hint: "VERA moves, reacts and sends her helpers out while she works." },
  { value: "professional", label: "Professional", hint: "Calmer: fewer flourishes, the same information." },
  { value: "reduced", label: "Reduced", hint: "Still poses only. Your system's reduced-motion setting always wins." },
];

interface Dataset {
  variant: string;
  asOf: string;
  company: string;
  variants: string[];
}

const VARIANT_NOTE: Record<string, string> = {
  base: "The standard evidence set.",
  "corvane-paid": "A tenant's overdue balance has been paid.",
  "dallas-refi": "The Dallas loan has been modified.",
  "extension-signed": "A loan extension is now signed.",
};

export default function SettingsPage() {
  const { status, statusError, refreshStatus, mock, voice } = useVoice();
  const motion = useMotionMode();
  const theme = useSyncExternalStore(subscribeTheme, currentTheme);
  const [dataset, setDataset] = useState<Dataset | undefined>();
  const [datasetError, setDatasetError] = useState<string | undefined>();
  const [switching, setSwitching] = useState<string | undefined>();

  const loadDataset = useCallback(() => {
    fetch("/api/dataset")
      .then(async (r) => {
        if (!r.ok) throw new Error(`The server answered ${r.status}.`);
        setDataset((await r.json()) as Dataset);
        setDatasetError(undefined);
      })
      .catch((e: unknown) => setDatasetError(e instanceof Error ? e.message : "Couldn't read the data set."));
  }, []);
  useEffect(loadDataset, [loadDataset]);

  const switchTo = async (variant: string) => {
    setSwitching(variant);
    try {
      const r = await fetch("/api/dataset", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ variant }) });
      const body = (await r.json().catch(() => ({}))) as { error?: string };
      if (!r.ok) throw new Error(body.error ?? `The server answered ${r.status}.`);
      loadDataset();
    } catch (e) {
      setDatasetError(e instanceof Error ? e.message : "Couldn't switch the data set.");
    } finally {
      setSwitching(undefined);
    }
  };

  return (
    <Page width="narrow">
      <PageHeader title="Settings" description="How VERA talks, moves and looks, and which synthetic evidence she reads." />

      <PageSection title="Voice and sign-in" titleId="voice-title" description="VERA's voice runs on your ChatGPT sign-in. Your login stays on this Mac." actions={mock ? undefined : <Button variant="outline" size="sm" onClick={refreshStatus}>Check again</Button>}>
        {mock ? (
          <StatusBadge tone="warning">Mock demo: simulated voice, recorded results</StatusBadge>
        ) : statusError && !status ? (
          <StatusBadge tone="error">Server not reachable</StatusBadge>
        ) : !status ? (
          <p className="m-0 text-sm text-muted-foreground">Checking…</p>
        ) : (
          <DescriptionList>
            <DescriptionItem label="Status">
              {status.signedIn ? <StatusBadge tone="success">Signed in</StatusBadge> : <StatusBadge tone={status.expired ? "warning" : "unavailable"}>{status.expired ? "Login expired" : "Not signed in"}</StatusBadge>}
            </DescriptionItem>
            <DescriptionItem label="Signed in through" {...(status.account ? { hint: status.account } : {})}>
              {status.source ? SOURCE_NAME[status.source] : "Nobody yet"}
            </DescriptionItem>
            <DescriptionItem label="Voice model" technical>
              {voice.model ?? status.model}
            </DescriptionItem>
            <DescriptionItem label="Voice">{status.voice}</DescriptionItem>
          </DescriptionList>
        )}
        {!mock && status && !status.signedIn ? <p className="m-0 text-sm text-muted-foreground">Open Ask VERA to sign in with ChatGPT.</p> : null}
      </PageSection>

      <PageSection title="Motion" titleId="motion-title" description="How much VERA's character moves.">
        <div className={segmentedTrackClass} role="radiogroup" aria-labelledby="motion-title">
          {MOTION.map((m) => (
            <button key={m.value} type="button" role="radio" aria-checked={motion === m.value} aria-pressed={motion === m.value} className={segmentedItemClass} onClick={() => setMotionMode(m.value)}>
              {m.label}
            </button>
          ))}
        </div>
        <p className="m-0 text-sm text-muted-foreground">{MOTION.find((m) => m.value === motion)?.hint}</p>
      </PageSection>

      <PageSection title="Theme" titleId="theme-title" description="Dark is VERA's home; light works everywhere too.">
        <div className={segmentedTrackClass} role="radiogroup" aria-labelledby="theme-title">
          {(["dark", "light"] as const).map((t) => (
            <button key={t} type="button" role="radio" aria-checked={theme === t} aria-pressed={theme === t} className={segmentedItemClass} onClick={() => setTheme(t)}>
              {t === "dark" ? "Dark" : "Light"}
            </button>
          ))}
        </div>
      </PageSection>

      <PageSection title="Demo data set" titleId="dataset-title" description="Switch which synthetic evidence VERA reads, to show her answers follow the records.">
        <p className="m-0 rounded-[var(--radius-panel)] bg-[var(--surface-muted)] px-3.5 py-3 text-sm">
          <strong>This changes the evidence, for everyone using this server.</strong> Answers, dashboards and records recompute from the selected files; nothing is edited by hand.
        </p>
        {datasetError ? <p className="m-0 text-sm text-destructive" role="alert">{datasetError}</p> : null}
        {dataset ? (
          <>
            <div className={segmentedTrackClass} role="radiogroup" aria-labelledby="dataset-title">
              {dataset.variants.map((v) => (
                <button key={v} type="button" role="radio" aria-checked={dataset.variant === v} aria-pressed={dataset.variant === v} disabled={!!switching} className={segmentedItemClass} onClick={() => dataset.variant !== v && void switchTo(v)}>
                  {switching === v ? "Switching…" : v === "base" ? "Base" : v.replace(/-/g, " ").replace(/^./, (c) => c.toUpperCase())}
                </button>
              ))}
            </div>
            <p className="m-0 text-sm text-muted-foreground">
              {VARIANT_NOTE[dataset.variant] ?? "A variant of the evidence."} As of {dataset.asOf}.
            </p>
          </>
        ) : !datasetError ? (
          <p className="m-0 text-sm text-muted-foreground">Reading…</p>
        ) : null}
      </PageSection>

      <PageSection title="About the company" titleId="about-title">
        <p className="m-0 text-sm">
          <strong>{dataset?.company.replace(/\s*\(synthetic\)\s*$/i, "") ?? "The company"}</strong> is a fictional commercial real estate firm, modelled on the shape of a real client project. Every property, tenant, lender, person, document and figure is synthetic.
        </p>
        <DescriptionList columns={3}>
          <DescriptionItem label="Accounting">Ledgers, rent roll, receivables, loans</DescriptionItem>
          <DescriptionItem label="Project tracker">Leasing, capital and collections boards</DescriptionItem>
          <DescriptionItem label="Document library">Leases, loan agreements, guaranties, letters</DescriptionItem>
        </DescriptionList>
        <p className="m-0 text-sm text-muted-foreground">AI reads, reasons and drafts. Software does the math. People decide.</p>
      </PageSection>
    </Page>
  );
}
