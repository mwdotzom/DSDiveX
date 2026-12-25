# AGENTS.md — DSDiveX

> ## ⚠️ CALLING-SIDE PRESCRIPTIONS — READ BEFORE DRIVING DSDiveX
> These rules are mandatory for any agent, harness, or LLM caller that operates DSDiveX.
> The same banner is printed by `node scripts/ctl.mjs --help`, and the runbook lives in `SOP.md`.
>
> 1. **No DeepSeek official key required.** This checkout uses the configured OpenAI-compatible provider key — on this machine the same provider key as Pi/cc-switch (`~/.pi/agent/models.json` → `providers.fireworks`). Current local config is `apiKey` = that provider key, `baseUrl` = `https://api.fireworks.ai/inference/v1`, `model` = `accounts/fireworks/routers/deepseek-v4p1-flash-1214-flex`. Never ask the user for a DeepSeek official key; never print, paste, log, or commit the key. If the key is missing, copy it programmatically from `models.json` into `%APPDATA%\dsdivex-mac\config.json` (or enter it in Settings) and verify with `node scripts/ctl.mjs status --json` (`hasApiKey:true`).
> 2. **Use the persistent app path, not per-click spawns.** Start the app once (`npm start`, optionally `DSD_NO_VOICE=1` when coordinating unseen), then drive it through `scripts/ctl.mjs` or the loopback bridge `/v1/*`. Use `ctl helper` / `ctl sequence` (or `POST /v1/helper`) instead of spawning `native/helper.exe` per click. Batch repeated paths into `@macro.json` files.
> 3. **Prefer DSDiveX's own executor for real tasks.** Use `node scripts/ctl.mjs start "<goal>" --wait --timeout 600 --json`. Keep Pi/agent turns for planning, diagnostics, and exception handling — not one model turn per click.
> 4. **Keep caller overhead low.** Mechanical clicks/focus/captures should use low/off thinking, short sessions, and batched actions per tool call. Use log/pixel/state checks instead of a separate vision model call per click.
> 5. **No deterministic sleeps.** Use per-step `wait` receipts, foreground checks, and log/state waits. `sleep` in `sequence` is compatibility-only.
> 6. **Read the JSON, not just the exit code.** `start --wait` exit `0` only means the run returned to idle — a limited/stopped run can still exit `0` with `completed:false`. Check `completed`, `state`, `result`, `finalMessage`, `error`, `step`/`maxSteps`, and `logPath`.
> 7. **Voice is wake-word gated by default** (`小D`/`DSD`/`迪艾斯迪`). `Ctrl+Alt+V` toggles listening, `Ctrl+Alt+M` arms the next utterance for 15 s, `Ctrl+Alt+Esc` stops the active run. Use `DSD_NO_VOICE=1` when an unseen caller is driving; keep `control.json` and its bearer token private; stop/quit cleanly and remove stale discovery files/processes.
> 8. **Verify live before calling it done.** Prefer a real `ctl start --wait --json` result or a live bridge/helper round trip over unit tests alone. Record new hazards/failure modes here, in `SOP.md`, and in `docs/` rather than only in chat.
> 9. **Provider-only key caveat:** the Fireworks/provider key is for the main chat/vision model. Cloud DeepSeek ASR (`/v1/tools/asr`) still needs a DeepSeek endpoint/key; on this machine keep voice on the local `sensevoice` provider.

## Useful entry points

- Runbook: `SOP.md`; Phase 2 control details: `docs/operator-control.md`; Windows helper contract: `docs/windows-helper.md`.
- CLI: `node scripts/ctl.mjs --help`; status: `node scripts/ctl.mjs status --json`.
- Config: `%APPDATA%\dsdivex-mac\config.json`; discovery/token: `%APPDATA%\dsdivex-mac\control.json`; run logs: `%APPDATA%\dsdivex-mac\runs\run-*.json`.
- Low-latency report: `html/click-latency-comparison.html`.
