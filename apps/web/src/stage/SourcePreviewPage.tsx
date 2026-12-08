import { useSearchParams } from "react-router-dom";
import { listConversations } from "../lib/conversations";
import { formatDate } from "./format";
import { MOCK_SOURCE_NAME } from "./source-preview";

/** Opens only the exact citation already saved in this browser — never a real vendor URL. */
export default function SourcePreviewPage() {
  const [params] = useSearchParams();
  const run = params.get("run");
  const id = params.get("evidence");
  const result = listConversations().flatMap((c) => c.turns).find((t) => t.result.investigationId === run)?.result;
  const evidence = result?.evidence.find((e) => e.id === id);
  const doc = evidence?.system === "documents" ? /^doc:([\w-]+)(?:#(§\d+(?:\.\d+)*))?$/.exec(evidence.id) : null;
  return <main className="mx-auto w-full max-w-3xl p-6 sm:p-10" aria-label="Demo source preview">
    <p className="text-sm font-semibold text-primary">Demo source · Synthetic data</p>
    {!evidence ? <p>This citation isn’t in a chat saved in this browser. You can still read the excerpt in VERA’s sources panel.</p> : <>
      <p className="mt-4 text-sm text-muted-foreground">{MOCK_SOURCE_NAME[evidence.system]}</p>
      <h1 className="mt-1 text-2xl font-semibold">{evidence.title}</h1>
      <dl className="mt-5 grid gap-1 break-all text-sm text-muted-foreground">
        <div><dt className="inline font-semibold">Source file: </dt><dd className="inline">{evidence.file}</dd></div>
        <div><dt className="inline font-semibold">Record or clause: </dt><dd className="inline">{evidence.locator}</dd></div>
        <div><dt className="inline font-semibold">As of: </dt><dd className="inline">{formatDate(evidence.asOf)}</dd></div>
      </dl>
      <section className="mt-6 rounded-xl border border-border p-5" aria-label="Cited excerpt">
        <h2 className="text-sm font-semibold text-muted-foreground">Cited excerpt</h2>
        <blockquote className="mt-3 whitespace-pre-wrap break-words leading-relaxed">{evidence.excerpt}</blockquote>
      </section>
      {doc?.[1] ? <a className="mt-5 inline-block text-sm font-semibold text-primary underline" href={`/records/documents/${encodeURIComponent(doc[1])}${doc[2] ? `#${encodeURIComponent(doc[2])}` : ""}`}>Read the full synthetic document</a> : null}
      <p className="mt-5 text-sm text-muted-foreground">This is the excerpt VERA cited from a synthetic source, not a connection to a live vendor workspace.</p>
    </>}
  </main>;
}
