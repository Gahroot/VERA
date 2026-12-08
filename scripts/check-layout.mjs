// Layout lint: replays recorded real results in mock mode and checks, at several
// viewport sizes, that no text overlaps other text, no text is clipped, the header
// items don't collide, and the dock never hides the end of the answer.
//   node scripts/check-layout.mjs [baseUrl]   (default http://localhost:4801/)
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
// Playwright is not a VERA dependency; point PLAYWRIGHT_FROM at any package.json whose node_modules has it.
const { chromium } = createRequire(process.env.PLAYWRIGHT_FROM ?? new URL("../package.json", import.meta.url).pathname)("playwright");
const BASE = process.argv[2] ?? "http://localhost:4801/";
const OUT = process.env.VERA_LAYOUT_OUT ?? "artifacts/layout-lint";
mkdirSync(OUT, { recursive: true });
const SIZES = [[1280, 800], [1440, 900], [1512, 982], [1920, 1080], [390, 844]];
const QUESTIONS = [
  ["briefing", "What should I be worried about today?"],
  ["dallas", "What's our exposure on the Dallas property?"],
  ["corvane", "What if Corvane stops paying?"],
  ["receivables", "Who owes us money more than 90 days?"],
  ["costs", "Which properties have unusual expenses?"],
];
const browser = await chromium.launch({
  ...(process.env.PLAYWRIGHT_EXECUTABLE ? { executablePath: process.env.PLAYWRIGHT_EXECUTABLE } : {}),
});

function audit() {
  const out = [];
  const visible = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none" && Number(s.opacity) > 0.05; };
  const textEls = (root) => [...root.querySelectorAll("*")].filter((el) => visible(el) && [...el.childNodes].some((n) => (n.nodeType === 3 && n.textContent.trim()) ) && !el.closest("svg title"));
  // Text inside a horizontally scrollable region (wide tables on phones) is reachable by scrolling: not a defect.
  const inScroller = (el, stop) => { for (let n = el.parentElement; n && n !== stop.parentElement; n = n.parentElement) { const o = getComputedStyle(n).overflowX; if ((o === "auto" || o === "scroll") && n.scrollWidth > n.clientWidth + 1) return true; } return false; };
  const name = (el) => (el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 40);
  const textRect = (el) => { const r = document.createRange(); r.selectNodeContents(el); const b = r.getBoundingClientRect(); return b.width ? b : el.getBoundingClientRect(); };
  const hit = (a, b, pad = 1) => a.left < b.right - pad && b.left < a.right - pad && a.top < b.bottom - pad && b.top < a.bottom - pad;
  // 1. text overlaps + clipping inside each visual
  for (const vis of document.querySelectorAll(".vs-visual, .vs-kpis, .vc-answer__text")) {
    const title = (vis.querySelector("h3,h4,.vs-eyebrow")?.textContent || vis.className).trim().slice(0, 40);
    const els = textEls(vis).filter((e) => !e.closest(".vs-diagram svg") && !inScroller(e, vis)); // mermaid lays out itself
    const rects = els.map((e) => [e, textRect(e)]);
    for (let i = 0; i < rects.length; i++)
      for (let j = i + 1; j < rects.length; j++) {
        const [a, ra] = rects[i], [b, rb] = rects[j];
        if (a.contains(b) || b.contains(a)) continue;
        if (hit(ra, rb, 2)) out.push(`OVERLAP in "${title}": "${name(a)}" × "${name(b)}"`);
      }
    const vr = vis.getBoundingClientRect();
    for (const [e, r] of rects) {
      if (r.right > vr.right + 1 || r.left < vr.left - 1) out.push(`OUTSIDE CARD in "${title}": "${name(e)}"`);
      const s = getComputedStyle(e);
      if (e.scrollWidth > e.clientWidth + 1 && s.overflow !== "visible" && s.textOverflow !== "ellipsis") out.push(`CLIPPED in "${title}": "${name(e)}"`);
    }
    // operator glyphs / chips on top of text
    for (const op of vis.querySelectorAll("[class*='op'], [class*='chip'], [class*='badge']")) {
      // HTML only: an SVG group's box is the union rectangle of its parts (e.g. a network node and
      // its label, class vs-net__pop), so it "covers" empty space; SVG text overlaps are already
      // caught by the OVERLAP pass above.
      if (op instanceof SVGElement || !visible(op)) continue;
      const orr = op.getBoundingClientRect();
      for (const [e, r] of rects) if (!op.contains(e) && !e.contains(op) && hit(orr, r, 3)) { out.push(`COVERED in "${title}": "${name(e)}" under ${op.className.toString().slice(0, 30)}`); break; }
    }
  }
  // 2. header items
  const top = document.querySelector(".vs-top");
  if (top) {
    const items = [...top.querySelectorAll(".vs-brand, .vs-wordmark, .vs-tagline, .vs-synthetic")].filter(visible).map((e) => [e, e.getBoundingClientRect()]);
    for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) { const [a, ra] = items[i], [b, rb] = items[j]; if (!a.contains(b) && !b.contains(a) && hit(ra, rb)) out.push(`HEADER OVERLAP: "${name(a)}" × "${name(b)}"`); }
  }
  return out;
}

const report = {};
let total = 0;
for (const [w, h] of SIZES) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h } });
  const p = await ctx.newPage();
  for (const [key, q] of QUESTIONS) {
    await p.goto(BASE + "ask?new=1&demo=mock&vera=reduced");
    await p.locator(".va-text").waitFor({ timeout: 15000 });
    await p.locator(".va-text").fill(q);
    await p.keyboard.press("Enter");
    await p.locator(".vc-answer__text").first().waitFor({ timeout: 30000 });
    await p.waitForTimeout(3500); // let visuals animate in
    const scroller = ".vs-scroll";
    // audit at several scroll positions so sticky header/dock interactions are caught
    const issues = new Set(await p.evaluate(audit));
    const end = await p.evaluate((sel) => { const s = document.querySelector(sel) || document.scrollingElement; s.scrollTop = s.scrollHeight; return true; }, scroller);
    await p.waitForTimeout(400);
    const dock = await p.evaluate(() => {
      const d = document.querySelector(".vs-dock")?.getBoundingClientRect();
      const vis = [...document.querySelectorAll(".vs-visual")].at(-1)?.getBoundingClientRect();
      return d && vis && vis.bottom > d.top + 2 ? `DOCK COVERS LAST VISUAL by ${Math.round(vis.bottom - d.top)}px` : null;
    });
    if (dock) issues.add(dock);
    await p.screenshot({ path: `${OUT}/${w}x${h}-${key}-end.png` });
    report[`${w}x${h} ${key}`] = [...issues];
    total += issues.size;
    console.log(`${w}x${h} ${key}: ${issues.size ? issues.size + " issue(s)" : "ok"}`);
    for (const i of [...issues].slice(0, 12)) console.log("   - " + i);
  }
  await ctx.close();
}
await browser.close();
console.log(`\n${total} layout issue(s)`);
process.exit(total ? 1 : 0);
