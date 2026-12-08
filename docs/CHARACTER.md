# VERA v3: living digital coworker (character system)

VERA keeps her v2 look (Pew's LED-dot engine ported 1:1, black and signal gold, no gradients) and becomes a spatially aware coworker with a composable behaviour system. Contract: `apps/web/src/character/kernel/types.ts`.

## Rules
1. **Real events only.** Operational animation (investigating, tasks, evidence, findings, success, failure) is driven only by `VeraEvent`s the app emits from real state: voice session, `InvestigationStep`s (incl. `step.task` lanes from genuinely concurrent sub-tasks, see packages/investigation `TaskRef`), `InvestigationResult`, evidence drawer. No fake progress bars: progress = `task.stepsDone` and phases. The lab may replay recorded real event sequences and synthetic ones, clearly labelled "Lab".
2. **Composable, not a pile of clips.** Behaviours claim channels with priorities (ambient < personality < conversation < operation < alert < user). Interruption is per channel; non-interruptible behaviours finish their beat. Transitions blend (the engine already blends moods; channels ease).
3. **One visual language.** Everything is drawn with the engine's `PewPainter` primitives in LED dots and soft glow, gold `#F5C451` family on near-black, scaling with `F.R`. No gradients, no other hues except tones (risk `#FF5C5C`, watch `#FF9F43`, good `#4ADE80`) used meaningfully.
4. **Modes.** `full`, `professional` (restrained: no playful props/easter eggs, fewer gestures, no locomotion across content), `reduced` (prefers-reduced-motion: still poses, crossfades, no particles or travel). Accessible: decorative canvases `aria-hidden`, a live region states VERA's status in words, nothing essential conveyed only by animation.
5. **Performance.** One rAF loop shared by main VERA, minis and orbiters; total paint < 6 ms at 1080p with 6 minis + 12 orbiters; minis/orbiters drawn at reduced dot counts; sleeps when hidden.

## Modules and owners (one builder each, parallel)
| Folder | What |
|---|---|
| `kernel/` + `space/` + `Vera.tsx` + `index.ts` + app wiring | bus, world reducer (events → WorldState), director/scheduler (channels, priorities, interruption, blending), expression layer applied to the engine face, gaze/gestures incl. pointing, overlay canvas + anchors + locomotion (VERA can leave her slot, travel to and point at a visual, return), modes, a11y live region; registries that import the other folders' `index.ts` |
| `accessories/` | accessory library (AccessoryDef) + context triggers |
| `transform/` + `swarm/` | particle dissolve/reconstruct, split/merge, morphs; mini VERAs bound to real tasks (delegation → execution → completion → consolidation) |
| `orbit/` + `personality/` | knowledge objects orbiting during investigations (from real steps/evidence; clickable → evidence), personality triggers (micro-expressions, curiosity, cursor awareness, time-of-day, accessory play, rare easter eggs) |
| `lab/` (phase 2) | the VERA Laboratory page |
