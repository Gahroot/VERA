# VERA verification (as of 2026-12-04)

How each PRD gate stands, with the evidence. Re-run everything with the commands shown.

## Gates

| Gate | Status | Evidence |
|---|---|---|
| Mathematical accuracy | **Pass** | `pnpm verify:accuracy`: 68/68 checks. Each headline figure from the real tools matches `data/ground-truth` (an independent Python computation over the raw files only) on the base dataset and all 3 evidence variants. Every number VERA speaks traces to a computed claim. |
| Evidence & traceability | **Pass** | Every numeric claim carries evidence ids (file, row/item/clause, as-of, exact excerpt). Computed claims carry calculation traces (inputs, formula, definition, period, exclusions). Checked by the tool tests and seen in the evidence drawer in live runs. |
| No prewritten answers / changes with evidence | **Pass** | The tools are generic: no ids, names or figures hardcoded from the story. Switching evidence changes answers (`POST /api/dataset`). Live run: after `extension-signed`, VERA reported "the extension is executed, and the systems agree" for the same Dallas loan she had flagged as disputed. |
| Isolation | **Pass** | `scripts/check-isolation.sh`: no source-project names anywhere (denylist kept in `.local/`, outside shipped files). The server binds to loopback only, and its only outbound call is to OpenAI Realtime. All data is labelled synthetic in its manifests and on screen. |
| Multi-source investigations (≥3, end to end) | **Pass** | Dallas exposure, Corvane contagion, the morning briefing, CAM over-billing, and rent roll vs GL each join accounting + tracker + documents by id. Run live by voice model in the robustness pass below. |
| Robustness (fresh phrasing, follow-ups, ambiguity, unknowns, interruption) | **Pass, with notes** | Live run below, 13 turns: 12 picked the right tool from fresh wording. Ambiguity ("Charlotte") got a clarifying question naming both properties; an unknown ("Boise") got a bounded "no such property"; the interruption was cut off cleanly. Note: one follow-up ("Where does that cross-default come from?") was answered from the previous result's cited clause without a new tool call. That's allowed by the persona, since the figure was already in a tool result, but it doesn't open the clause on screen. |
| Latency | **Measured** | Engine (warm, in process, `pnpm measure:latency`): 1–48 ms per tool at p50; the 5-check briefing 70 ms p50 / 146 ms p95. Dataset load 137 ms cold. Live, end to end via gpt-realtime-2.1 over the Codex login: tool call 0.5–2.6 s after the question; answer on screen 0.8–3.0 s; VERA's first words 0.4–1.2 s (often a short "let me check" while the tool runs). |
| Rendering performance | **Pass** | 60 fps steady in real runs (16.7 ms median and p95 frame interval). VERA paints in ~0.9 ms; 8 mini-VERAs + split at 1080p take ~2.0 ms; each accessory 0.04–0.25 ms. |
| Time savings vs manual investigation | **Not claimed** | Per your instruction, no human baseline was measured, so there is no manual-versus-VERA comparison. Only VERA's own times above may be quoted. |
| First-time user comprehension | **Not tested** | No sessions with people (by decision). |

## Live robustness run (2026-12-04, real voice model, base dataset unless noted)
Script: `.local/robustness.mjs`; raw log: `~/.ezcoder/goals/vera/artifacts/verification/robustness.json` (+ a screenshot per turn).

| # | Asked | Tool VERA chose | Answer on screen | What VERA said / showed |
|---|---|---|---|---|
| 1 | "Morning. What's keeping you up at night about the portfolio?" | portfolio_briefing | 3.0 s | 11 things need attention; led with the LN-01 maturity conflict ("the signed document wins") and the Larimer Point occupancy drop |
| 2 | "How exposed are we in Dallas?" | property_exposure | 0.8 s | $48.5M debt, DSCR 1.31x vs 1.25x, maturity in dispute; Corvane owes ~$1.72M, ~$1.22M over 90 days, guaranty capped at $1.5M |
| 3 | "And what if Corvane just stops paying?" | tenant_exposure (Corvane, stops_paying) | 2.5 s | 3 tenant records; both loans breach (LN-01 0.49x, LN-03 0.57x, estimates); LN-01 → LN-03 cross-default |
| 4 | "Where does that cross-default actually come from?" | none (answered from turn 3) | n/a | Cited the clause from the prior result |
| 5 | "How is Charlotte doing?" | property_exposure | 2.0 s | "Which one: Catawba Interchange Industrial or Selwyn Quarter Offices?" |
| 6 | "What about our Boise property?" | property_exposure | 0.8 s | No such property; offered to look up another name |
| 7 | "Who's behind on rent?" | receivables_aging | 2.0 s | $1.41M is 91+ days; Corvane 86.1% of it; credit balance not netted |
| 8 | "Are any tenants being overcharged?" | cost_anomalies | 2.1 s | $387,280 CAM over-billing (roof booked to CAM); duplicate insurance posting; draft CAM statement noted |
| 9 | "Why doesn't the rent roll tie to the ledger this month?" | reconcile_rent_roll_to_gl | 2.1 s | $112,854.17 gap: abatement explained, Nashville escalation unbilled, 2 properties lacking data |
| 10 | "When does the Dallas loan mature?" | property_exposure | 2.1 s | Aug 31, 2027; the tracker's later date isn't authoritative |
| 11 | (evidence switched to `extension-signed`) "…check again: when does it mature now?" | cross_system_check | 2.9 s | All 16 compared fields agree; the extension is executed |
| 12 | interruption 1.5 s into a receivables question, then "Actually… which loans mature in the next year?" | debt_maturities | 2.4 s | 3 loans ($99.0M) by 2027-11-30. Evidence had been switched back to base, and VERA noted that this contradicted her previous answer and that the signed document must decide, which is the honest response |

Page errors: 0.

## Commands
```
pnpm test && pnpm verify:accuracy && scripts/check-isolation.sh && pnpm measure:latency
```
