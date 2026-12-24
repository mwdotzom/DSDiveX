# Design

## Context

See `proposal.md - Why`. The current implementation has one native helper written in Swift (`native/helper.swift`, 1,773 lines) that owns every desktop capability, an Electron main process that calls it over newline-delimited JSON on stdin and stdout (`lib/native.js`), an agent that builds the prompt and tool DSL (`lib/agent.js`), and a Python voice worker (`voice/voice_worker.py`). The Apple-specific pieces that matter for the port: ScreenCaptureKit, CGEvent, AXUIElement/AXObserver, CGEventTap, NSWorkspace, `/usr/bin/open`, `/Applications` scanning, Spotlight, Control Center, and the `qwen3mlx` voice engine.

Constraints observed in the code:

- The JSON protocol is id-multiplexed and allows three concurrent commands; the Electron side already isolates command names in `lib/native.js`.
- The prompt's static prefix must stay byte-identical between steps for prefix-cache hits.
- Coordinates from the model are 0-1000 normalized and map to Electron's primary display bounds, which are DIP units.
- The agent already tolerates a missing control tree: `lib/agent.js` tells the model to use screenshot coordinates when the tree is empty.
- The voice worker already contains a non-MLX ONNX engine (`sensevoice`) and a cloud segment path, so no new ASR model work is needed for a first edition.
- Packaging is a raw bash script (`scripts/package_mac.sh`) with no `electron-builder` dependency yet.

## Goals / Non-Goals

**Goals:**

- First edition: a Windows user starts the app from source with Node and Electron, speaks or types a goal, and the agent completes real tasks with the essential tool set.
- One platform-neutral helper contract with capability advertisement; Windows backend implements the essential families only.
- No change to macOS defaults, config keys, tool DSL, or log format other than added platform metadata.
- A plan sized in agent workload volume, not human person-days.

**Non-Goals:**

- Everything listed as deferred in the proposal: UIA control tree, Start search, Quick Settings, tiling and arrange, BitBlt fallback, raw capture, installer and portable packaging, bundled ASR model, signing, Windows CI, DPI matrix, macOS CI parity.
- Linux support; a local vision model; new agent tools; replacing the cloud model.
- Guaranteeing control over elevated (UIPI-protected) windows.

## Decisions

### D1: Windows backend written in C# (.NET 8, self-contained)

Use a C# console app compiled to a single self-contained `native/helper.exe`. C# gives P/Invoke for `SendInput`, `SetWinEventHook`, and window APIs, plus direct WinRT access to `Windows.Graphics.Capture`, with far less code than C++.

Alternatives: C++/Win32 (smallest binary, most code); Rust with `windows-rs` (weaker WinRT ergonomics); Node addon (ties native work to Electron's ABI). For the first edition only capture, input, windows, and app launch are needed, so the language choice matters most for speed of writing and fixing.

### D2: Keep the JSON protocol, add a capability handshake

Every command keeps its current name and shape. `info` gains `platform` and `capabilities` (a list of command families). The caller reads capabilities once and hides tools the backend lacks from the prompt. `lib/native.js` resolves `native/helper` on macOS and `native/helper.exe` on Windows, with `DSD_HELPER_PATH` as a test override. Unimplemented commands return an explicit unsupported error.

Why this matters for scope: hiding tools in the prompt is the mechanism that lets the first edition skip UI Automation, search, tiling, and Quick Settings without misleading the model.

### D3: Screen capture via Windows.Graphics.Capture

WGC provides display frames and a small stream for the change counter. Own overlay windows are excluded with `SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE)`; the settings window stays capturable. Image post-processing (downscale to <=1920, 0-1000 ruler, magnified pointer, JPEG q=0.68) ports 1:1 from the Swift code so the model sees the same image contract on both platforms.

BitBlt fallback and raw capture mode are deferred. Windows 10 1903+ and Windows 11 both ship WGC; a machine where WGC fails is out of first-edition scope.

### D4: DPI- and coordinate-space contract

The Electron app reports the primary display bounds in DIP. The helper reports physical pixels and the display scale factor. Normalized 0-1000 maps to DIP in the agent (unchanged code path), and the helper converts DIP to physical pixels for `SendInput` and window placement using per-monitor-v2 DPI. The helper manifest declares per-monitor-v2 awareness so process DPI virtualization never shrinks coordinates.

### D5: Two change signals for the wait engine

First edition uses two counters: WGC frame diff on a 256x166 stream, and `SetWinEventHook` foreground and window events. The wait spec stays `max 400 ms`, `stable 70 ms`, `nochange 200 ms`. UIA event counting is deferred with the control tree.

### D6: No control tree in the first edition

The Windows backend advertises no control tree capability. The agent omits `press`, `set`, and `focus` from the Windows prompt and operates by screenshot coordinates, which the existing rule block already defines as the fallback. A future change adds UI Automation with a hard time budget and re-advertises the capability.

### D7: Essential tool surface on Windows

| Tool family | First edition on Windows | Reason |
|---|---|---|
| capture, click, double click, right click, drag, scroll, key, type | yes | core operation |
| wait, done, fail, annotate, hud | yes | core loop and feedback |
| win list, focus, move, resize, minimize, restore, close, fill | yes | basic window control |
| open, running app list, quit app | yes | app launch path and hotword inventory |
| press, set, focus (control tree) | deferred | screenshot coordinates cover the path |
| spotlight (system search), control_center | deferred | no stable Windows shell API; `open <App>` covers launch |
| win tile, win arrange | deferred | model can drag or resize instead |

### D8: Voice engine policy per platform

`voice_worker.py` stays the single worker. On macOS the default remains `qwen3mlx`. On Windows the default is `sensevoice` (sherpa-onnx, ONNX Runtime CPU) when the local model files exist, otherwise the cloud provider. `normAsrProvider` maps `qwen3mlx` to the platform default with a one-time warning on Windows. The model check uses per-engine manifest lists instead of the hardcoded nine-file arm64 list. Python resolution adds `.venv\Scripts\python.exe` and the `py` launcher. The worker handles forced termination because Windows has no graceful SIGTERM delivery.

Bundling the SenseVoice model into a release artifact is deferred; the first edition reads the model from a folder path.

### D9: Platform rule profile for the prompt and hotwords

Add `lib/platform.js` exporting per-OS rule text (window controls, modifier names, app launch path, default browser, fill semantics, tool list) plus OS system terms for `lib/hotwords.js`. `execRules()` concatenates a shared core with the selected profile and filters the tool table by backend capabilities. The static prefix stays stable within one platform and stays free of other-platform terms.

### D10: First edition runs from source

No installer or portable package in the first edition. The documented Windows path is: install Node, run `npm install`, publish `native/windows/helper.exe` with `dotnet publish`, then `npm start`. Packaging moves to a follow-up change with `electron-builder` NSIS and portable targets; `scripts/package_mac.sh` is untouched.

### D11: Verification by contract suite and smoke pass

- Contract suite: a JSON transcript runner that sends recorded command sequences to either helper and compares response shape, error codes, and timeouts; green on macOS and on the Windows helper.
- Windows smoke pass on one Windows 11 machine: mock mode run, one live voice-triggered task, one 150% DPI run.
- macOS regression: prompt golden file, capture contract, voice MLX path, packaging script.

## Agent workload volume

Agent workload is measured in what an agent actually spends, not human days. Units:

- **session**: one bounded agent run in a fresh context, one deliverable plus its verification, about 25-60 tool calls.
- **tool calls**: commands, file edits, and test invocations issued across sessions.
- **LOC**: new and changed lines, excluding docs and tests.
- **wall-clock**: agent execution time summed over sessions.
- **review**: human time to read the diff and run on-machine checks. The agent cannot click through a real Windows desktop, so live verification stays human.

Conversion basis: for a greenfield native module, one session replaces roughly two to three human days of writing and iterating. For cross-platform wiring in existing JS files, one session replaces about one human day. The full 13-workstream plan (about 58 human-days) maps to about 18-22 sessions, 16-20 h agent wall-clock, and 7-9 h human review.

### First edition workload

| Workstream | Deliverable | Sessions | Tool calls | LOC | Wall-clock | Review |
|---|---|---|---|---|---|---|
| W1 abstraction | `lib/platform.js`, capability handshake, helper path, DIP scale, prompt split, golden test | 1 | 35 | 180 | 40 min | 20 min |
| W2 helper skeleton | C# project, JSON loop, id multiplexing, timeouts, `info`/`sysinfo`/`perms`, build script | 1 | 30 | 300 | 50 min | 15 min |
| W3 capture and watcher | WGC capture, overlay exclusion, ruler and pointer port, JPEG, 256x166 frame diff, WinEvent counter | 2 | 70 | 420 | 2 h | 30 min |
| W4 input | SendInput mouse, drag, scroll, key map, portable modifier, clipboard paste, double-Esc hook, DPI conversion | 1 | 35 | 220 | 1 h | 20 min |
| W5 windows core | list, focus, move, resize, minimize, restore, close, fill | 1 | 30 | 180 | 45 min | 15 min |
| W6 apps | Start Menu and AppsFolder inventory, launch, running list, quit | 1 | 30 | 160 | 45 min | 15 min |
| W7 wait receipts | confirmed/animating/no change tagging over the two counters, timeout behavior | 1 | 20 | 60 | 20 min | 10 min |
| W8 prompt and hotwords | Windows rules, capability-filtered tool table, Windows system terms | 1 | 25 | 120 | 30 min | 15 min |
| W9 voice | Python resolution, provider default and migration, forced exit, per-engine model manifest | 1 | 30 | 110 | 40 min | 20 min |
| W10 shell | permission status, tray icon format, temp log path, config write, chime skip, platform labels | 1 | 30 | 120 | 40 min | 15 min |
| W11 QA | contract suite additions, mock smoke, one live task, 150% DPI check, bug fixing | 2 | 60 | 80 | 1.5 h | 60 min |
| **Total** | | **12-13** | **~395** | **1,500-2,300** | **~9 h** | **~4 h** |

Interpretation: the first edition is roughly **one heavy working day of agent execution plus half a day of human review and on-machine testing**, spread over about a dozen sessions. The bottleneck is not agent writing time but human live verification on Windows, which caps how many workstreams can be verified per day.

Sensitivity: W3 is the largest single item because image post-processing must match the macOS contract exactly. If WGC capture hits driver issues, budget one extra session and move the BitBlt fallback forward from the deferred list.

## Risks / Trade-offs

- [WGC unavailable on some machines or sessions] -> out of first-edition scope; document the requirement, keep BitBlt fallback deferred.
- [No control tree on Windows] -> model relies on coordinates; mitigate with ruler and pointer contract and a prompt rule noting there is no control tree.
- [No Start search or Quick Settings] -> `open <App>` covers most launches; the model rule profile names app launch as the search path.
- [UIPI blocks controlling elevated windows] -> report elevation status in `perms`, document the limitation.
- [Global keyboard hook and unsigned build trigger AV] -> document; keep the hook to Esc only.
- [Windows voice quality differs without MLX Qwen3-ASR] -> SenseVoice ONNX default, cloud option, quality note in settings.
- [DPI coordinate drift] -> per-monitor-v2 manifest, 100% and 150% smoke check.
- [Prefix-cache hit rate regresses if the prompt split changes] -> keep static block first, add a golden-file test that asserts byte equality across steps per platform.
- [Scope creep back to full parity] -> deferred list stays in the proposal; each item returns as its own change.

## Migration Plan

1. Land W1 abstractions on macOS first; verify no behavior change (same prompt text, same helper path, same config).
2. Develop the Windows helper behind `DSD_HELPER_PATH`; macOS contract tests stay green.
3. Switch Windows defaults for voice and config migration in one change; document the one-time provider migration in settings.
4. First edition ships as source-run instructions in the README; packaging is a separate change.
5. Rollback: the Windows support is additive; macOS defaults and the macOS packaging script are unaffected.

## Open Questions

- Whether the first edition ships a downloaded SenseVoice ONNX model next to the repo, or users point `DSD_VOICE_MODELS` at an existing folder.
- Whether live smoke verification counts as satisfied by one Windows 11 machine or needs a second machine before beta.
