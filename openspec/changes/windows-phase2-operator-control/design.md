# Design

## Context

See `proposal.md - Why` and the `operator-control` spec for required behavior.

Current implementation facts that shape the approach:

- `main.js` owns the `Agent`, the tray, the indicator, settings, voice wiring, and Electron IPC. It already exposes `run:start`, `run:stop`, and `interject` handlers in `preload.js`, but no rendered control calls start or stop, and there is no external bridge.
- `lib/agent.js` owns `running`, `stopFlag`, `runAbort`, `userMessages`, `history`, and `shotHistory`. `submitUserInput()` sends input to the active run as an interjection, or sets `goalOverride` and calls `run()` when idle. It does not clear `userMessages`, `history`, or `shotHistory` before a new run.
- `native/helper.swift` and `native/windows/` already support capture, input, window operations, app launch, and double-Esc. The macOS helper also exposes an AX focus-window tree (`axtree`) plus `press`/`set`/`focus` actions (`axact`); the Windows helper currently returns `unsupported` for both, and `WINDOWS_CAPABILITIES` excludes `axtree`/`axact`.
- `lib/agent.js` already parses `press eN`, `set eN "text"`, and `focus eN`; `NativeHelper` already has `axtree()`/`axact()`, and `gatherContext()` already injects the tree when the capability is present. Only the Windows helper, capability list, and Windows prompt profile need to enable it.
- The Windows tray currently has no `.ico` file, so it falls back to a text label. Electron `globalShortcut` is not used.
- Voice starts by default unless `voiceEnabled` is false or `DSD_NO_VOICE` is set. On Windows without model files this produces avoidable setup noise and is not part of the current goal.
- The original Qwen3-ASR weights are MLX-specific (`qwen3_asr_mlx`, BF16 safetensors). The existing Windows alternatives are the cloud DeepSeek ASR path and the local SenseVoice ONNX path. Neither needs new work for this change.

## Goals / Non-Goals

**Goals:**

- One control owner and one run state shared by the operator bar, global hotkeys, tray, and harness bridge.
- Clean new-run semantics: explicit goal, fresh context, busy guard, interjection, stop, final outcome.
- A loopback-only, authenticated harness API and a dependency-free CLI that are usable without Electron IPC.
- A minimal Windows UI Automation layer: foreground-window control tree with refs plus `press`, `set`, and `focus` actions, capability-gated in the agent prompt with screenshot fallback.
- Windows voice disabled by default unless explicitly enabled; existing optional voice code stays intact.
- A working Windows tray icon so the operator UI is reachable.

**Non-Goals:**

- No Start search, Quick Settings, tiling/arrange, BitBlt fallback, raw capture, installer, signing, model bundling, or CI/DPI matrix.
- No UI Automation patterns beyond `press`/`set`/`focus`, no background-window trees, no browser DOM access, and no OCR/model-based element detection.
- No voice-model conversion, MLX work, or model download.
- No changes to capture, input, window, or app helper command behavior; `axtree`/`axact` are the only helper additions.
- No external network exposure of the harness bridge.

## Decisions

### D1: Add an `operator-control` layer between channels and `Agent`

Create a small main-process module that owns one `Agent` and exposes `start(goal, source)`, `interject(text, source)`, `stop(source)`, and `status()`. The operator bar, hotkey handlers, tray actions, optional voice path, and harness HTTP server all call this module. It wraps the existing agent instead of duplicating its loop.

`Agent` gains an explicit new-run path (or clean reset helper) that clears `userMessages`, `interjections`, `history`, `shotHistory`, `prevStepPureWait`, and previous run status before applying the new goal. `submitUserInput()` uses that path when idle, so voice, UI, and harness get the same clean-run behavior. Starting while `running` returns a busy error before touching state. Empty goal falls back to `cfg.taskPrompt`; if both are empty, the control layer returns an error before calling `run()`.

Why: the existing `submitUserInput()` already models "interject if busy, start if idle", but without reset it leaks prior instructions and screenshot context across tasks. A single wrapper also prevents UI and harness code from racing on `Agent` internals.

Alternatives considered: extending each UI/API handler separately (duplicates locking and status rules); moving all control into `Agent` (muddies the pure loop with Electron/HTTP concerns). The wrapper is the smaller boundary.

### D2: Operator bar and global hotkeys

Add a compact, focusable `src/operator.html` window. Its input field submits on Enter: start when idle, interject when active. It shows state, step count, current message, and final outcome, and includes a visible Stop button for mouse users. After Enter starts a run, the bar stops stealing focus so the agent can drive the target window; it remains as a small status strip until dismissed.

Register global hotkeys after `app.whenReady()` with Electron `globalShortcut`:

- Default bar hotkey: `CommandOrControl+Alt+Space` (Windows: `Ctrl+Alt+Space`).
- Default stop hotkey: `CommandOrControl+Alt+Esc` (Windows: `Ctrl+Alt+Esc`).
- Optional config overrides: `hotkeyBar` and `hotkeyStop`; defaults apply when absent.
- Registration failure logs and broadcasts a warning; tray, bar (opened from tray), and harness still work.
- Keep helper double-Esc as an additional stop path and route its stop signal through the control layer.

Alternatives considered: using only double-Esc (no discoverable start control); adding a full task console (too much UI for this phase); using Electron menus only (not global). A small bar plus two global shortcuts is the minimum usable UI.

### D3: Minimal Windows UI Automation uses the foreground window tree

Add a Windows helper module `Ax.cs` using the Windows desktop UI Automation client (`System.Windows.Automation`, enabled by `<UseWPF>true</UseWPF>` or an equivalent reference to `UIAutomationClient`). Use the same command shapes and line format the JS layer already understands from macOS:

- `axtree`: start at `GetForegroundWindow()` (exclude the helper parent's own process); walk control-view children to max 75 emitted nodes and depth 9; cache `AutomationElement` instances in a static map keyed `e1`, `e2`, ...; emit `ok`, `app`, `pid`, `title`, `lines`. Each line has ref, role (ControlType without the `ControlType.` prefix), quoted name, optional `val="..."`, normalized bounds `@x,y,w,h` using the same primary-screen physical size as window coordinates, `disabled`/`focused` flags, and action list `[press,set,focus]` derived from supported patterns/focusability. On exceptions or empty trees, return success with an empty/partial list so the agent falls back to screenshots.
- `axact`: resolve the cached ref (clear on every `axtree`; unknown refs return `stale_ref`). `press` tries `InvokePattern`, `TogglePattern`, `SelectionItemPattern`, `ExpandCollapsePattern`, then `LegacyIAccessiblePattern.DoDefaultAction`; `set` uses `ValuePattern.SetValue`; `focus` uses `AutomationElement.SetFocus`. Return `{ok, error?}` and wrap the call with the existing `Watcher.WithWait` receipt when `wait` is present. Every property read/action catches exceptions per control so a hung or inaccessible element does not kill the command loop.
- Update `Program.cs` `capabilities`/`info`/tool catalog to include `axtree`/`axact`; update `lib/platform.js` `WINDOWS_CAPABILITIES`; add the `axToolsLine`, `axHint`, and Windows-specific extra-rule text in the Windows rule profile so the prompt names `press eN`, `set eN`, `focus eN`, prefers semantic controls when the tree shows them, notes sparse trees in browsers/Electron/games/canvas, and keeps screenshot/window fallback. Keep macOS prompt output byte-identical to the golden fixture.

Why: user feedback made clear that LLM-visible control names and roles are important for reliable button operations. The existing JS agent parser, context formatter, and macOS prompt contract already support this shape, so the Windows change is contained to the helper plus capability/prompt gates rather than a new agent path. Traversal limits and existing helper send timeouts bound the cost. Refs are best-effort per step because a fresh `axtree` runs before each model call.

Alternatives considered: COM interop definitions for `IUIAutomation` (larger, brittle vtable work), pure vision only (less reliable for named buttons/inputs), full UIA pattern coverage (unneeded in this phase). Using the desktop UIA client keeps code small and testable. If the Windows SDK reference is unavailable in the installed SDK, fall back to a COM `IUIAutomation` interop shim with the same command contract.

### D4: Loopback harness bridge and CLI

Add a Node `http` server in the main process bound to `127.0.0.1` only. Refuse any other configured bind address. Use an OS-assigned port by default (`0`) unless `controlPort` is configured, and a random per-launch bearer token generated with `crypto.randomBytes`. Write `{version, host, port, token, pid, startedAt}` to `<userData>/control.json`; remove it on quit. Acquire Electron's single-instance lock so two app instances cannot both claim the desktop or overwrite discovery.

Minimal API:

- `POST /v1/start` with `{goal?}` — starts a run or returns `409` busy.
- `POST /v1/interject` with `{text}` — adds an interjection or returns `400` empty / `409` idle.
- `POST /v1/stop` — stops or no-ops successfully.
- `GET /v1/status` — returns the same status snapshot as the UI, including `lastRun` with final message, completed flag, step count, and log path.
- Every route requires `Authorization: Bearer <token>`; failure returns `401` without side effects. Localhost binding removes remote network exposure; the token stops local cross-site or other local-process requests from driving the operator.

Add `scripts/ctl.mjs` using Node 20+ built-ins (`fetch`): resolves discovery from `DSD_CONTROL_FILE` or the default userData path, then supports `start [goal] [--wait]`, `interject <text>`, `stop`, `status [--json]`, and `wait [--timeout seconds]`. `wait` polls status until idle or timeout and prints the final outcome; exit codes distinguish completed (0), failed/error (1), and stopped/timeout (2). The CLI does not auto-launch the app; a missing or refused connection prints a clear "DSDiveX not running" error.

Alternatives considered: Electron-only IPC (not accessible to an external harness); MCP server (heavier and harness-specific); stdio child process API (couples harness lifecycle to app launch and duplicates IPC). Loopback HTTP plus a plain CLI is the smallest harness-neutral interface.

### D5: Shared status and UI updates

The control layer emits a normalized operator status snapshot after start, step, interjection, stop, and completion. `main.js` broadcasts it to the bar, indicator, and settings through existing preload-style listeners. The tray menu gains entries: open operator bar, start/open bar, stop, settings, permissions, quit. Channel actions are idempotent: a second bar hotkey focuses the existing bar; a second stop is a no-op.

### D6: Windows voice opt-in and tray icon

On Windows, migrate `voiceEnabled` to `false` once using a persisted flag (for example `voiceOptInMigratedWin`), matching the existing one-time migration pattern in `main.js`. Settings still exposes the voice checkbox and engine choices; enabling it starts the existing voice path. Keep `DSD_NO_VOICE`; add `DSD_VOICE=1` as the explicit environment override for testing. Any voice model or permission error is reported in the existing voice status area and does not block start, hotkeys, tray, or harness.

Add a real `build/DSDiveX.ico` generated from the existing icon asset and include the operator-bar entry in the tray menu. If the icon is missing, the existing text-label fallback remains.

Alternatives considered: deleting voice from Windows (loses an already-built optional path); keeping voice on by default (noisy and conflicts with the current goal). Opt-in preserves the code while making it inert by default.

### D7: Deferred capability triage

UI Automation is no longer deferred; it is implemented in D3. The remaining first-edition deferred list combines features copied from macOS, Windows substitutes, and delivery work. Phase 2 implements none of the remaining items; each has a concrete reason:

| Deferred item | What it is for | Mirrors macOS original? | Phase 2 decision |
|---|---|---|---|
| Start search | Opens Windows search to find apps, files, and settings by typing a query. | Yes: `spotlight` | Not needed. `open <App>` covers Start Menu apps; Explorer covers files. Skip unless a concrete file-launch gap appears. |
| Quick Settings | Windows 11 flyout for Wi-Fi, Bluetooth, volume, brightness, and similar toggles. | Yes: `control_center` (macOS Control Center) | Not needed for general desktop automation. Skip. |
| Window tiling/arrange | Helper commands that place windows in halves, corners, or side-by-side pairs. | Yes: `win tile` / `win arrange` | Not needed. Existing `win move`, `win resize`, and `win fill` compose these. Skip. |
| BitBlt capture fallback | Old GDI screen capture path if Windows.Graphics.Capture fails (old GPU, unusual RDP session). | No: Windows capture fallback only | Not needed on the verified machine. Add only on a concrete WGC failure report. |
| Raw capture mode | Diagnostic full-resolution lossless PNG (`DSD_CAPTURE_RAW=1`) with no rulers or downscale. | Yes: diagnostic env mode in Swift helper | Not needed for the operator; the model needs the ruled downscaled JPEG. Skip. |
| Installer, portable packaging, signing | Shipping a distributable Windows build. | Delivery counterpart to macOS packaging | Not needed for UI/harness operator use. Run from source; defer until distribution. |
| Bundled ASR / voice model work | Putting a voice model in the app or downloading it first run. | Voice is original; model format is Apple-only | Not needed. Qwen3-ASR weights are MLX/BF16 and not easy to call on Windows; keep voice optional with existing cloud/SenseVoice paths and do no model work. |
| Windows CI and full DPI matrix | Broad automated regression coverage across versions and scale factors. | Verification infrastructure | Not a feature. Run a narrow live smoke in Phase 2 (hotkey, harness, voice-off, tray; existing overlay and 100/150% DPI checks) and defer CI/matrix. |

### D8: Agent workload volume

| Group | Deliverable | Sessions | Tool calls | LOC | Agent wall-clock | Human review |
|---|---|---|---|---|---|---|
| Control core | Run-control wrapper, clean-run reset, status snapshot, unit tests | 1 | 35–45 | 250–350 | ~45–60 min | 20 min |
| UI controls | Operator bar, global hotkeys, tray menu/icon, settings/indicator wiring, tests | 1–2 | 50–70 | 300–450 | ~1.5–2 h | 30 min |
| Harness bridge | Loopback HTTP server, token/discovery, CLI, tests | 1–2 | 45–60 | 300–450 | ~1.5 h | 30 min |
| Windows UI Automation | Helper `axtree`/`axact`, UIA client module, prompt/capability gating, helper and prompt tests | 1–2 | 40–60 | 300–450 | ~1.5–2 h | 30 min |
| Integration and smoke | Wiring, docs/SOP refresh, Windows live checks including UIA | 1 | 35–45 | 150–250 | ~1 h | 30–45 min |
| **Total** | | **5–7** | **205–280** | **1,300–1,950** | **~7–9 h** | **~2–2.5 h** |

## Risks / Trade-offs

- [Hotkey collision with another app] → Registration failure is non-fatal and shown; optional config overrides; tray, bar, and CLI remain available.
- [Loopback token file readable by same-user processes] → Threat model is same-user local automation only; bind is loopback-only, token is per-launch, and file is removed on quit.
- [Clean-run reset changes macOS voice behavior across runs] → Use one explicit new-run path for all start channels, add tests for interjection during a run and fresh context on the next run, and keep exec-rules golden tests unchanged.
- [Operator bar steals focus while the agent acts] → Focus the bar only from the hotkey; after submit, leave focus on the target window while the bar updates passively.
- [Two app instances fight over the desktop] → Single-instance lock on Windows; second launch focuses the existing operator bar or reports the existing controller.
- [Stale discovery file after crash] → CLI reports connection refused with a clear message; next app launch overwrites discovery; quit removes it.
- [Windows voice migration turns off a previously enabled voice setup] → One-time migration is documented; the user can re-enable voice in settings or with `DSD_VOICE=1`.
- [UIA call hangs on a busy target app] → Traversal is capped at 75 nodes/depth 9 with per-property try/catch; JS helper send timeouts remain 8s for tree and 5s for actions; callers can fall back to screenshots or stop the run.
- [UIA tree is sparse or empty in browsers/Electron/games/canvas or elevated apps] → Prompt notes limits and tells the model to fall back to screenshot coordinates and keyboard/window tools; empty tree returns success with explanatory lines.
- [UIA press/set/focus behaves differently across frameworks] → Return explicit errors for unsupported patterns or stale refs; test Notepad and Calculator live; keep actions limited to the three supported verbs.

## Migration Plan

1. Add control layer and clean-run reset; keep existing agent behavior for interjections and golden exec rules unchanged.
2. Add bar/hotkeys/tray icon and Windows voice opt-in migration.
3. Add Windows UI Automation `axtree`/`axact`, capability gating, and prompt updates.
4. Add loopback bridge, discovery file, CLI, and single-instance guard.
5. Update README/SOP/docs with hotkey defaults, CLI examples, voice-opt-in behavior, and UI Automation limits.
6. Run `npm test`, then live Windows smoke: start/stop from hotkey while another window is focused, bar start/interject, CLI start/status/wait/stop, unauthenticated request rejection, voice-off default, tray access, Notepad/Calculator UIA tree and press/set/focus, sparse-tree fallback, overlay capture check, and DPI 100%/150% clicks.

Rollback: revert the added modules, UI, CLI, and asset; no helper or schema migration is needed. The only persisted config changes are `voiceEnabled=false` (re-enable in settings) and optional hotkey/control fields ignored by older code.
