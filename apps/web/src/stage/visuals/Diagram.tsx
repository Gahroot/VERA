import { useEffect, useId, useState } from "react";
import type { VisualOf } from "./types";

type Mermaid = typeof import("mermaid").default;

let loader: Promise<Mermaid> | null = null;

type Theme = "light" | "dark";
const currentTheme = (): Theme => (typeof document !== "undefined" && document.documentElement.dataset.theme === "light" ? "light" : "dark");

/** Mermaid derives colours from these, so they must be literal hex, one set per theme (shell tokens). */
const THEME_VARS: Record<Theme, Record<string, string | boolean>> = {
  dark: {
    darkMode: true, background: "#141416", fontSize: "16px",
    primaryColor: "#1C1C1F", primaryTextColor: "#F2F2F0", primaryBorderColor: "#3A3A40",
    secondaryColor: "#141416", secondaryBorderColor: "#3A3A40", secondaryTextColor: "#F2F2F0",
    tertiaryColor: "#141416", tertiaryBorderColor: "#26262A", tertiaryTextColor: "#F2F2F0",
    lineColor: "#6E6E74", textColor: "#F2F2F0", mainBkg: "#1C1C1F", nodeBorder: "#3A3A40",
    clusterBkg: "#111113", clusterBorder: "#26262A", edgeLabelBackground: "#141416", titleColor: "#F2F2F0",
    actorBkg: "#1C1C1F", actorBorder: "#3A3A40", actorTextColor: "#F2F2F0", signalColor: "#A3A3A8", signalTextColor: "#F2F2F0",
    noteBkgColor: "#3A2E12", noteBorderColor: "#F5C451", noteTextColor: "#FFE3A1",
  },
  light: {
    darkMode: false, background: "#FFFFFF", fontSize: "16px",
    primaryColor: "#F4F3EF", primaryTextColor: "#1D1B16", primaryBorderColor: "#C9C5BB",
    secondaryColor: "#FFFFFF", secondaryBorderColor: "#C9C5BB", secondaryTextColor: "#1D1B16",
    tertiaryColor: "#FFFFFF", tertiaryBorderColor: "#E2DFD6", tertiaryTextColor: "#1D1B16",
    lineColor: "#8C887E", textColor: "#1D1B16", mainBkg: "#F4F3EF", nodeBorder: "#C9C5BB",
    clusterBkg: "#FAF9F6", clusterBorder: "#E2DFD6", edgeLabelBackground: "#FFFFFF", titleColor: "#1D1B16",
    actorBkg: "#F4F3EF", actorBorder: "#C9C5BB", actorTextColor: "#1D1B16", signalColor: "#5A574F", signalTextColor: "#1D1B16",
    noteBkgColor: "#F7EED6", noteBorderColor: "#8A6408", noteTextColor: "#3A2E12",
  },
};

/** Load Mermaid only when a diagram is first shown. */
function loadMermaid(theme: Theme): Promise<Mermaid> {
  loader ??= import("mermaid").then(({ default: mermaid }) => mermaid);
  return loader.then((mermaid) => {
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      theme: "base",
      fontFamily: '"Instrument Sans Variable", "Avenir Next", system-ui, sans-serif',
      themeVariables: THEME_VARS[theme],
      flowchart: { curve: "basis", padding: 14, nodeSpacing: 28, rankSpacing: 38, htmlLabels: false, wrappingWidth: 150 },
    });
    return mermaid;
  });
}

/** Re-render when the shell's sun/moon toggle flips data-theme. */
function useTheme(): Theme {
  const [theme, setTheme] = useState<Theme>(currentTheme);
  useEffect(() => {
    const mo = new MutationObserver(() => setTheme(currentTheme()));
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => mo.disconnect();
  }, []);
  return theme;
}

/** Brand classes any diagram can use: `class X risk` / `watch` / `good` / `focus`. */
const BRAND_CLASSES: Record<Theme, string> = {
  dark: [
    "classDef risk fill:#1F1012,stroke:#FF5C5C,stroke-width:1.5px,color:#FFD0D0",
    "classDef watch fill:#1F160C,stroke:#FF9F43,stroke-width:1.5px,color:#FFD9B3",
    "classDef good fill:#0F1A13,stroke:#4ADE80,stroke-width:1.5px,color:#CFF5DC",
    "classDef focus fill:#3A2E12,stroke:#F5C451,stroke-width:2px,color:#FFE3A1",
  ].join("\n"),
  light: [
    "classDef risk fill:#FDECEA,stroke:#B42318,stroke-width:1.5px,color:#7A1A12",
    "classDef watch fill:#FFF1E0,stroke:#A55D00,stroke-width:1.5px,color:#6B3D00",
    "classDef good fill:#E6F4EC,stroke:#1F6B4F,stroke-width:1.5px,color:#14503A",
    "classDef focus fill:#F7EED6,stroke:#8A6408,stroke-width:2px,color:#3A2E12",
  ].join("\n"),
};

function withBrand(src: string, theme: Theme): string {
  // Only flowcharts/graphs accept classDef; others pass through untouched.
  if (!/^\s*(flowchart|graph)\b/.test(src)) return src;
  const defined = new Set([...src.matchAll(/classDef\s+(\w+)/g)].map((m) => m[1]));
  const extra = BRAND_CLASSES[theme].split("\n").filter((l) => !defined.has(l.split(/\s+/)[1]));
  return `${src.trimEnd()}\n${extra.join("\n")}`;
}

export function DiagramVisual({ v }: { v: VisualOf<"diagram"> }) {
  const rid = `vs-mmd-${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const [state, setState] = useState<{ svg?: string; error?: string }>({});
  const theme = useTheme();
  useEffect(() => {
    let live = true;
    setState({});
    loadMermaid(theme)
      .then((m) => m.render(`${rid}-${theme}`, withBrand(v.mermaid, theme)))
      .then(
        ({ svg }) => live && setState({ svg }),
        (e: unknown) => {
          document.getElementById(`d${rid}-${theme}`)?.remove();
          if (live) setState({ error: e instanceof Error ? e.message : String(e) });
        },
      );
    return () => {
      live = false;
    };
  }, [rid, v.mermaid, theme]);

  return (
    <figure className="vs-diagram">
      {state.svg ? (
        <div className="vs-diagram__svg" dangerouslySetInnerHTML={{ __html: state.svg }} />
      ) : state.error ? (
        <div className="vs-diagram__fallback">
          <p className="vs-integrity vs-tone--watch">This diagram couldn't be drawn, so here is its outline.</p>
          <pre>{v.mermaid}</pre>
        </div>
      ) : (
        <div className="vs-diagram__loading" aria-label="Drawing diagram">
          <span />
          <span />
          <span />
        </div>
      )}
      {v.caption ? <figcaption className="vs-diagram__caption">{v.caption}</figcaption> : null}
    </figure>
  );
}
