# Proposal

## Why

The Windows first edition can complete tasks from source, but a person can trigger it only through voice, and an external harness has no stable control channel. The operator must be usable from both a visible UI and a programmatic harness, with hotkey start and stop, without depending on voice.

## What Changes

- Add one operator-control path in the Electron main process: start a new run with an explicit goal, reset prior run context, reject starts while busy, accept interjections, stop the run, and report state and final result.
- Add configurable-free default global hotkeys and a compact operator bar: one hotkey opens or focuses the goal input bar (start when idle, interject when running), and one hotkey stops the active run. Keep double-Esc as a fallback.
- Add a loopback harness bridge: an HTTP API on `127.0.0.1` with a per-launch token, plus a small CLI exposing start, interject, stop, status, and wait. The UI and harness call the same control path and share the same run lock.
- Add a minimal Windows UI Automation layer: the helper exposes the foreground window control tree (role, name, value, normalized bounds, enabled/focused flags, available semantic actions) and supports `press`, `set`, and `focus` on tree refs. The agent includes the control tree in its context when the helper advertises the capability and falls back to screenshot coordinates when the tree is sparse or unavailable.
- Make Windows voice opt-in: the app starts with voice disabled unless the user enables it. Keep the existing cloud and local SenseVoice paths optional; add no model work, no MLX work, and no model download.
- Bundle a valid Windows tray icon (`build\DSDiveX.ico`) so the operator UI is reachable from the notification area.
- **Out of scope**: Start search, Quick Settings, tiling/arrange, BitBlt fallback, raw capture, installer/packaging/signing, bundled models, Windows CI, full DPI matrix, and voice-model work. UI Automation beyond foreground-window tree plus `press`/`set`/`focus` patterns, background-window trees, and browser-specific DOM access are also out of scope. The original Qwen3-ASR weights are MLX-specific and are not a practical Windows dependency.

## Capabilities

### New Capabilities

- `operator-control`: shared run-control semantics, hotkey and operator-bar controls, loopback harness API/CLI, and Windows voice-opt-in behavior.
- `windows-ui-automation`: foreground-window UI Automation control tree and semantic `press`/`set`/`focus` actions plus capability-gated prompt integration.

### Modified Capabilities

None. The first-edition capability specs are still in the unarchived `windows-port-adaptation` change; this change adds a new capability rather than altering those drafts.

## Impact

- Affected code: `main.js`, `preload.js`, new operator-control and harness modules, new operator-bar renderer, new CLI script, settings/indicator UI, tray icon asset, README, and `SOP.md`; Windows helper `native/windows/Ax.cs`, `Program.cs`, `DsdHelper.csproj`, plus `lib/platform.js`, `lib/agent.js`, helper tests, and docs.
- Dependencies: none beyond existing Electron/Node built-ins and the Windows UIAutomation client assembly available through the Windows desktop target; the loopback server uses Node `http`.
- Native helper: adds `axtree`/`axact` commands and advertises `axtree`/`axact` capabilities on Windows; existing capture/input/window/app behavior stays as is.
- macOS: existing voice and tool behavior stays intact; the control layer is additive, and platform guards keep macOS defaults unchanged.
- Verification: new Node tests for control, hotkey, auth, and CLI behavior; existing `node --test` suite stays green; manual Windows checks cover hotkey start/stop, operator bar, CLI/harness start/wait/stop, voice-off default, and tray access. The open first-edition screenshot/DPI checks remain part of the live pass.
