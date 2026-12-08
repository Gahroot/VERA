# VERA demonstrations

All figures below are what VERA's engine computes today on the **base** synthetic dataset and match the independent ground truth (`pnpm verify:accuracy`, 68/68). They are not scripted answers: VERA computes them live from the records, and they change when the evidence changes (see "Prove it's real"). Wording is a guide, not a script; rephrase freely.

Before recording: `pnpm dev` (server :4800, web :4801), open http://127.0.0.1:4801, check the dataset is `base` (`curl -s localhost:4800/api/dataset`). Screen-record at 1920×1080; keep the centre column for 9:16 crops. The "Synthetic demo company" badge stays on screen; keep it in every cut.

## 1. Flagship: "What's our exposure on the Dallas property?" (60–90 s short, 5 min long)

| Beat | Say | What happens on screen | What VERA finds (computed) |
|---|---|---|---|
| Hook | "What's our exposure on the Dallas property?" | Trail: Accounting → Project tracker → Document library; sources orbit VERA as she reads them | $48.5M Harborline loan LN-01, matures Aug 31, 2027; DSCR **1.31x** vs **1.25x** covenant; Corvane is **33.5%** of rent and owes **$1.72M**, **$1.22M** over 90 days |
| Twist | (VERA volunteers it) | Compare panel: tracker says extended to 2028, "Executed"; documents hold only an **unsigned draft**; VERA turns skeptical | The signed agreement wins: maturity is still 2027-08-31 |
| Receipts | "Where does that 1.31 come from?" (or tap it) | Evidence drawer: T12 NOI $4,320,379.96 ÷ T12 interest $3,297,999.96; loan agreement §1.5 definition; VERA puts on her glasses | Exact formula, period, exclusions, source rows |
| Contagion | "What happens if Corvane stops paying?" | Relationship map + Mermaid path: Corvane family (3 companies, linked by documents, not names) → Dallas, Phoenix, Atlanta → LN-01 and LN-03 pool → Harborline, cross-default edge in red | Estimate: LN-01 **1.31x → 0.49x**, LN-03 pool **1.46x → 0.57x**, both breach; LN-03 §9.3 cross-default links them; guaranty covers only Dallas, capped at **$1.5M** (Corvane owes **$220,083.30** over the cap) |
| Close | "What should we do first?" | VERA drafts options; recommendation is labelled as hers to suggest, yours to decide | |

Short-clip cut: hook → the number lands → the unsigned-draft twist → contagion map reveal.

## 2. Alternate A: "What should I be worried about today?" (the morning briefing)
- VERA splits into five mini-VERAs, one per real check running on the server (debt, receivables, leasing, expenses, rent roll vs ledger); each mini's ring advances only as its real steps finish; they merge back when done (~0.3 s engine time, paced by real events).
- Today: **12 material issues**, led by leasing & occupancy and debt maturities. Each check's headline is on screen; tap any row for receipts.
- Follow-ups that work: "Tell me more about the Denver tower", "Which loans mature in the next year?", "Who owes us money?"

## 2b. Follow-up: "What are our top 20 risks, and who are the asset and property managers on them?"
- Runs the same live checks, ranks every flagged finding (severity, then the largest dollar figure the finding cites; never summed across findings), and joins each to its property's asset manager and property manager from the project tracker by property code.
- Today all **20** flagged findings are shown (VERA says so; nothing is padded), **12** material; Priya Natarajan's properties carry the most material ones (**6**). Visuals: ranked table with owners, risks by asset manager, owner × area heatmap, and an asset manager → property → property manager diagram.
- Follow-ups: "Show only Owen Castellano's risks", "What's our exposure on Trinity Crossing?"

## 3. Alternate B: "Are our tenants being over-billed?" / "Which properties have unusual expenses?"
- Westshore Commons (Tampa): a **$412,000** roof replacement (capital, per the contractor's own contract §6) was booked to CAM operating expense, so tenants would be billed **$387,280** through CAM; repairs & maintenance up **301.6%** year on year.
- Westchase (Houston): insurance invoice PI-55120 posted twice, **$84,350** overstated.
- Follow-up: "Why doesn't our rent roll agree with the ledger?": **$112,854.17** November gap; **$112,291.67** explained by Corvane's signed abatement amendment; **$562.50/month** Nashville escalation never billed (**$2,812.50** since July).

## More that works (for live Q&A)
- "Why is occupancy down in Denver?": Larimer Point **90.9% → 57.0%**, two move-outs (90,000 SF); the tracker's "renewing" tenant has no signed renewal and its notice deadline passed.
- "Which loans mature in the next 12 months?": LN-02 (Mar 31, 2027, rate cap expires Jan 31), LN-05 (Jun 30, 2027, tracker balance stale), LN-01 (Aug 31, 2027).
- "What if occupancy drops 10% and rates rise 200 basis points?": estimate, **4 of 10** loans below covenant, weakest LN-01 at **0.82x**; drag the sliders on screen to re-run.
- "Does the tracker agree with the documents on the Dallas loan?": 2 of 7 fields disagree.
- Ambiguity: "How's Charlotte doing?" → VERA asks which of the two Charlotte properties. Unknown: "What about Boise?" → she says she has no such property.

## Prove it's real (robustness beat for longer walkthroughs)
Switch the evidence, ask again, and the answer changes:
```
curl -s -XPOST localhost:4800/api/dataset -H 'content-type: application/json' -d '{"variant":"extension-signed"}'
```
| Variant | What changed in the records | What VERA now says |
|---|---|---|
| `extension-signed` | The extension document is executed | Maturity 2028-08-31 everywhere, no conflict; only LN-02 and LN-05 mature within 12 months |
| `corvane-paid` | Corvane paid its arrears on 2026-11-20 | 91+ overdue falls to **$195,600**; Corvane no longer in it |
| `dallas-refi` | LN-01 spread raised to SOFR + 3.75% | Dallas DSCR **1.26x**, just above covenant |
Switch back with `{"variant":"base"}`.

## Claims you may make publicly
- "Every number VERA shows is computed by software from the company's records and links to its source." (true by construction; gate: `pnpm verify:accuracy`)
- "The company and its data are synthetic."
- Speed: only VERA's own measured times (see docs/VERIFICATION.md). **No manual-versus-VERA time-savings claim**: no human baseline has been measured.
