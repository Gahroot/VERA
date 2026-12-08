# VERA

**Your business. At your fingertips.** Type a question or turn on voice; VERA investigates its records, does the math in software, and shows you the answer with receipts, while it happens on screen.

This is a standalone demonstration. The company it investigates, **Halvorsen Pike Realty Partners**, and all of its data are **synthetic**.

## Run it
Requirements: macOS, Node 24, pnpm 11, a ChatGPT/Codex sign-in on this Mac (the same one the Codex CLI uses; VERA reads it, never refreshes it). No API key needed.

```
pnpm install
pnpm data:generate  # generate the small dataset and its test variants
pnpm exec tsx data/v2/generator/generate.ts --all  # generate the larger portfolio and its variants
pnpm dev            # server http://127.0.0.1:4800, app http://127.0.0.1:4801
```
Open http://127.0.0.1:4801 and type a question. Use the microphone button to enable voice. Select the larger portfolio in Settings after generating it.
- No Codex sign-in on this Mac? The app shows **Connect VERA to ChatGPT** (device-code sign-in; stored owner-only in `.local/voice-auth.json`).
- No network or no login: `http://127.0.0.1:4801/?demo=mock` plays a clearly labelled mock run (fixture data, simulated voice).
- Restrained presentation for enterprise audiences: add `?vera=professional`.
- VERA Laboratory (every expression, accessory, behaviour): http://127.0.0.1:4801/lab.html

## Demonstrations
See `docs/DEMOS.md`: the flagship ("What's our exposure on the Dallas property?"), two alternates, extra questions, and the evidence-switch robustness beat (`POST /api/dataset {"variant": ...}`).

## Verify
```
pnpm test                    # unit + tool tests
pnpm verify:accuracy         # every headline figure vs independent ground truth, base + 3 variants
# Maintainers with a local denylist: bash scripts/check-isolation.sh
pnpm data:generate && pnpm data:truth   # regenerate the synthetic company and its ground truth
```

## How it's built
- `apps/server`: Hono on Node (loopback only). Voice: OpenAI Realtime over WebRTC with a client secret minted from the Codex login. Tools: 11 investigations in `src/tools` over an in-memory load of the synthetic sources (`src/engine`). Exact decimal arithmetic; every figure carries claims, calculation traces and evidence references.
- `apps/web`: Vite + React. `src/stage` renders results (tiles, charts, maps, Mermaid diagrams, explainers, evidence drawer); `src/character` is VERA herself (LED-dot engine; behaviour system in `kernel/`).
- `packages/*`: decimal/metric, policy, rule and domain engines reused from an authorized internal codebase; `packages/investigation` is the result contract.
- `data/synthetic`: the fictional company (accounting exports, tracker boards, signed and unsigned documents) and evidence variants; `data/ground-truth`: an independent Python computation of the answers.
- Docs: `docs/ENGINE_RULES.md`, `docs/CHARACTER.md`, `docs/DEMOS.md`, `docs/VERIFICATION.md`.

## License

VERA is licensed under [AGPLv3](LICENSE). See [third-party notices](THIRD_PARTY_NOTICES.md).
