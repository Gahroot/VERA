/**
 * VERA Laboratory: every expression, accessory, behaviour, transformation and
 * combination, previewable on its own. Each module adds a section file in
 * ./sections/<name>.tsx (default export: a React component; optional
 * `title`, and `provenance`: what drives it, "recorded" real runs or
 * "synthetic" Lab events). Lab controls never touch the real app.
 */
import { type ComponentType, lazy, Suspense, useState } from "react";
import { createRoot, type Root } from "react-dom/client";

interface SectionModule {
  default: ComponentType;
  title?: string;
  /** Shown in the banner above the section. */
  provenance?: string;
}

const modules = import.meta.glob<SectionModule>("./sections/*.tsx");
/** Files starting with "_" sort first (the overview). */
const names = Object.keys(modules)
  .map((p) => p.replace("./sections/", "").replace(".tsx", ""))
  .sort();
const label = (n: string) => n.replace(/^_/, "");

const provenances = new Map<string, string>();
const views = new Map(
  names.map((n) => [
    n,
    lazy(async () => {
      const m = await modules[`./sections/${n}.tsx`]!();
      if (m.provenance) provenances.set(n, m.provenance);
      return m;
    }),
  ]),
);

const DEFAULT_PROVENANCE = "LAB · synthetic controls · nothing here comes from or reaches the real app";

const labStyle = {
  gold: "#F5C451",
  ink: "#0A0A0C",
  panel: "#141416",
  line: "#26262A",
  text: "#F2F2F0",
  dim: "#8A8A90",
  mono: "ui-monospace, SFMono-Regular, Menlo, monospace",
};

function Banner({ name }: { name: string }) {
  const p = provenances.get(name) ?? DEFAULT_PROVENANCE;
  return (
    <div data-testid="lab-provenance" style={{ font: `11px ${labStyle.mono}`, letterSpacing: "0.12em", textTransform: "uppercase", color: labStyle.gold, border: "1px dashed #3A2E12", borderRadius: 8, padding: "6px 10px", marginBottom: 16, display: "inline-block" }}>
      {p}
    </div>
  );
}

function Lab() {
  const initial = new URLSearchParams(location.search).get("section") ?? names[0] ?? "";
  const [section, setSection] = useState(names.includes(initial) ? initial : (names.find((n) => label(n) === initial) ?? names[0] ?? ""));
  const View = views.get(section);
  const go = (n: string) => {
    setSection(n);
    history.replaceState(null, "", `?section=${n}`);
  };
  (globalThis as { __labGo?: (n: string) => void }).__labGo = go;
  return (
    <div style={{ color: labStyle.text, font: "14px Inter, system-ui, sans-serif", minHeight: "100vh" }}>
      <header style={{ display: "flex", gap: 8, alignItems: "center", padding: "14px 20px", borderBottom: `1px dashed ${labStyle.line}`, flexWrap: "wrap" }}>
        <strong style={{ letterSpacing: "0.3em", fontFamily: labStyle.mono, color: labStyle.gold, marginRight: 12 }}>VERA LAB</strong>
        {names.map((n) => (
          <button
            key={n}
            type="button"
            aria-pressed={n === section}
            onClick={() => go(n)}
            style={{ background: n === section ? labStyle.gold : labStyle.panel, color: n === section ? labStyle.ink : labStyle.text, border: `1px solid ${labStyle.line}`, borderRadius: 8, padding: "6px 10px", font: `12px ${labStyle.mono}`, textTransform: "uppercase", letterSpacing: "0.12em", cursor: "pointer" }}
          >
            {label(n)}
          </button>
        ))}
      </header>
      <main style={{ padding: 20 }}>
        {View ? (
          <Suspense fallback={null}>
            <Banner name={section} />
            <View />
          </Suspense>
        ) : (
          <p>No lab sections yet.</p>
        )}
      </main>
    </div>
  );
}

// One root, even when Vite hot-reloads this module (avoids createRoot() on a used container).
const el = document.getElementById("root")!;
const holder = el as HTMLElement & { __veraLabRoot?: Root };
holder.__veraLabRoot ??= createRoot(el);
holder.__veraLabRoot.render(<Lab />);
