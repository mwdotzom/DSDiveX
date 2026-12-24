# Tasks

First edition scope only: the smallest set of changes that lets the app run from source on Windows and complete real tasks. Estimates use the agent workload units from `design.md - Agent workload volume`: sessions, tool calls, changed lines (LOC), agent wall-clock.

## 1. Platform abstraction (1 session, ~35 calls, ~180 LOC)

- [x] 1.1 Add `platform` and `capabilities` to the helper `info` response on macOS and verify the fields in a helper smoke test
- [x] 1.2 Resolve the helper path per platform in `lib/native.js` (`native/helper`, `native/helper.exe`) with a `DSD_HELPER_PATH` override and verify a missing binary fails with the expected path and build command
- [x] 1.3 Create `lib/platform.js` with per-OS rule profiles for window controls, modifier names, app launch path, default browser, fill semantics, and system terms; verify a unit test returns macOS and Windows profiles with no cross-platform terms
- [x] 1.4 Add the DIP-to-physical contract: report the scale factor in `info` and wire the conversion in `lib/native.js`; verify unit tests cover 100%, 125%, and 150% scales
- [x] 1.5 Add a golden-file test that asserts the macOS static prompt block is byte-identical when the platform profile is unchanged

## 2. Windows helper skeleton (1 session, ~30 calls, ~300 LOC)

- [x] 2.1 Create the C# helper project under `native/windows/` with a single-file self-contained publish profile and verify `dotnet publish` produces `helper.exe`
- [x] 2.2 Implement the stdin/stdout JSON loop with id multiplexing, concurrent dispatch, explicit unsupported errors, and per-command timeouts; verify with a script that sends three interleaved requests and receives all three responses
- [x] 2.3 Implement `info`, `sysinfo`, `perms`, and an empty control tree marker on Windows; verify `info` lists implemented families and `perms` reports microphone access and elevation status

## 3. Capture and change counter (2 sessions, ~70 calls, ~420 LOC)

- [x] 3.1 Implement WGC display capture with downscale, 0-1000 ruler, magnified pointer, and JPEG q=0.68; verify output size and ruler positions match the macOS contract for the same desktop size
- [ ] 3.2 Exclude own overlay windows with `SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE)` while keeping the settings window capturable; verify with a screenshot that overlays are absent — code wired (`setContentProtection(true)` + helper `affinity` command), screenshot diff with an overlay visible pending
- [x] 3.3 Implement the 256x166 frame-diff counter and the `SetWinEventHook` foreground and window counter; verify both counters increment within 100 ms of a moving window or focus change

## 4. Input injection (1 session, ~35 calls, ~220 LOC)

- [ ] 4.1 Implement left, double, and right click, drag, and scroll through `SendInput` with DIP-to-physical conversion; verify clicks land on the expected target at 100% and 150% DPI — implemented and exercised at 125%; DIP conversion unit-tested at 100/125/150, live 100%/150% runs pending
- [x] 4.2 Implement the key map with the portable primary-modifier token mapped to Control on Windows; verify primary+a selects all text in a test window
- [x] 4.3 Implement text entry via clipboard write plus paste with restore; verify previous clipboard text survives a paste
- [x] 4.4 Implement the double-Esc hook emitting `double_esc` without consuming keys; verify single Esc still reaches the focused window and two Esc presses within 0.7 s emit the event
- [ ] 4.5 Return a permission error when injection is rejected; verify a rejected injection never reports success — failures return `injection_blocked`; forced-rejection test pending

## 5. Window management (1 session, ~30 calls, ~180 LOC)

- [x] 5.1 Implement the window inventory with id, app, title, normalized bounds, and focus state, excluding agent overlays; verify the response shape matches macOS `win list`
- [x] 5.2 Implement focus, move, resize, minimize, restore, close, and fill using the visible work area; verify each action on a sample Win32 app and an Electron app

## 6. App inventory and launch (1 session, ~30 calls, ~160 LOC)

- [x] 6.1 Implement installed app inventory from Start Menu shortcuts and AppsFolder entries with dedup by app identity; verify a classic `.lnk` app and a packaged app both appear
- [x] 6.2 Implement app launch and foreground activation by name with readiness wait, plus running app list with regular and background flags; verify an unknown name returns not-found and launches nothing
- [x] 6.3 Implement quit by app name through the main window close path; verify the app's window closes and the process exits

## 7. Wait receipts (1 session, ~20 calls, ~60 LOC)

- [x] 7.1 Tag receipts as confirmed, animating, or no change using the two Windows counters, keeping `max 400 ms`, `stable 70 ms`, `nochange 200 ms`; verify each receipt case with a scripted change, an ongoing animation, and a no-op click
- [x] 7.2 Add a unit test that asserts early return after 70 ms of stability and return at the 400 ms maximum

## 8. Prompt and hotwords (1 session, ~25 calls, ~120 LOC)

- [x] 8.1 Split `execRules()` into a shared core and a platform profile and verify the macOS golden output stays byte-identical
- [x] 8.2 Filter the prompt tool table by backend capabilities and verify the Windows tool table omits control tree, search, panel, and tiling tools while macOS keeps them
- [x] 8.3 Add Windows system terms to `lib/hotwords.js` and verify the Windows list contains no macOS-only names; verify hotword priority, dedup, and the 180-entry truncation test on both profiles

## 9. Voice pipeline (1 session, ~30 calls, ~110 LOC)

- [x] 9.1 Add per-engine model manifests for MLX and SenseVoice and verify a missing file is listed by name
- [x] 9.2 Add Windows Python resolution (`.venv\Scripts\python.exe`, packaged runtime, `py` launcher) and verify the resolution order with a unit test using temporary fake paths
- [x] 9.3 Set the Windows default ASR provider to local ONNX when model files exist, otherwise cloud, migrate `qwen3mlx` with a one-time warning, and verify the unsupported-engine error lists both alternatives
- [x] 9.4 Handle forced termination in the worker on Windows and verify the worker exits when the parent process exits

## 10. Electron shell (1 session, ~30 calls, ~120 LOC)

- [x] 10.1 Rewrite permission status per platform: macOS TCC panes, Windows microphone privacy and elevation status; verify the onboarding window shows the correct items on each OS
- [x] 10.2 Load the tray icon from `.ico` on Windows with a fallback label; verify the tray menu has all three items when the icon file is missing
- [x] 10.3 Move the startup error log to the platform temp directory and verify an uncaught exception writes there
- [x] 10.4 Skip unsupported config permission changes on Windows, skip chime playback where no player exists, and verify config save succeeds with a zero-length mute window when the chime is skipped
- [x] 10.5 Skip unsupported overlay window flags without error and verify the indicator stays click-through on Windows
- [x] 10.6 Show the platform identity line in settings with Windows-neutral labels and update the README platform notes; verify the documented Windows source-run steps start the app

## 11. QA and smoke (2 sessions, ~60 calls, ~80 LOC)

- [x] 11.1 Extend the contract suite with the Windows transcript and verify it passes against `helper.exe` while staying green on macOS
- [ ] 11.2 Run the Windows 11 smoke pass: mock run, one live voice-triggered task, and one 150% DPI run; verify no blocker remains and record the result in `docs/windows-helper.md` — partial: mock run and helper integration pass on Windows 10 19041 @ 125%, recorded in `docs/windows-helper.md`; Windows 11, live voice and 150% DPI runs pending
- [ ] 11.3 Run the macOS regression pass: prompt golden file, capture contract, voice MLX path, and `scripts/package_mac.sh`; verify nothing changed — pending on a macOS host (darwin golden fixture passes in unit tests here)

## Workflow follow-up

- Archive the change after the project's review requirements are satisfied.
- Verify the archived specs under `openspec/specs/` match the implemented behavior.

## Deferred to a follow-up change (not in the first edition)

- UI Automation control tree, `eN` references, and press/set/focus actions, with a hard per-call timeout.
- Start search entry point and Quick Settings panel toggle; `open <App>` is the launch path for now.
- Window tiling, corner placement, and two-window arrange.
- BitBlt capture fallback and raw capture mode.
- `electron-builder` NSIS and portable packaging, embedded Python runtime, `.ico` installer icon, installer signing.
- Bundled SenseVoice ONNX model and first-run model download.
- Windows CI job, full DPI matrix, Windows 10 22H2 pass, and macOS CI parity.
