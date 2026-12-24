# Tasks

Workload per group follows the design's agent-workload model (sessions / tool calls / changed LOC).

## 1. Run control core (~1 session · ~35–45 tool calls · 250–350 LOC)

- [x] 1.1 Add a main-process operator-control module that wraps the existing `Agent` and exposes `start(goal, source)`, `interject(text, source)`, `stop(source)`, and `status()`; verify unit tests cover idle start, busy rejection, interjection, idle stop, and active stop.
- [x] 1.2 Add a clean new-run path in `Agent` that clears the prior goal, interjections, action history, screenshot history, and previous status before applying the new goal; verify unit tests prove a second run contains no context from the first run and interjections still reach an active run.
- [x] 1.3 Add goal validation to the control layer: use `goal` when supplied, fall back to non-empty `cfg.taskPrompt`, and return an error when both are empty and when whitespace-only input is submitted; verify unit tests cover all three paths.
- [x] 1.4 Route existing `run:start`, `run:stop`, `interject` IPC handlers and the voice `submitUserInput` path through the control layer while keeping `preload.js` API names compatible; verify existing tests plus new control tests pass.
- [x] 1.5 Extend the status snapshot with `active`, `runId`, state, step, maxSteps, message, finalMessage, completed, and logPath, and emit it on start, step, interjection, stop, and completion; verify unit tests cover status during a run and after completion/failure/stop.

## 2. Hotkeys, operator bar, and tray (~1–2 sessions · ~50–70 tool calls · 300–450 LOC)

- [x] 2.1 Register global hotkeys after app ready using defaults `CommandOrControl+Alt+Space` (bar) and `CommandOrControl+Alt+Esc` (stop), with optional `hotkeyBar`/`hotkeyStop` config overrides; verify a stubbed hotkey unit test covers registration, conflict warning, and unregister on quit, and document the defaults in the README and `SOP.md`.
- [x] 2.2 Add the compact operator bar window and renderer (`src/operator.html`) with a goal input, Enter-to-start/interject behavior, visible Stop button, state/step/message display, and final outcome display; verify inline-script syntax test and a DOM/state test cover idle Enter, running Enter, Stop, and final message rendering.
- [x] 2.3 Expose control methods and status events through `preload.js` for the operator bar and wire window creation/focus behavior from the tray and hotkey; verify a test checks preload API names and single-window reuse, and a manual smoke check opens the bar from the tray.
- [x] 2.4 Add tray menu entries for opening the operator bar and stopping the active run, and add a valid `build/DSDiveX.ico` generated from the existing app icon; verify the tray candidate test still passes, the `.ico` loads, and the menu opens the bar and triggers stop.
- [x] 2.5 Route the helper double-Esc stop signal through the control layer and keep it as a fallback to the global stop hotkey; verify tests cover the routed stop call and that both stop paths are idempotent.

## 3. Loopback harness bridge and CLI (~1–2 sessions · ~45–60 tool calls · 300–450 LOC)

- [x] 3.1 Implement the loopback HTTP bridge in the main process bound only to `127.0.0.1`, with per-launch bearer token auth and `POST /v1/start`, `POST /v1/interject`, `POST /v1/stop`, and `GET /v1/status`; verify tests cover authenticated calls, missing/wrong token rejection, busy/empty errors, and refusal of non-loopback bind configuration.
- [x] 3.2 Write the discovery file `<userData>/control.json` with host, port, token, pid, and start time, and remove it on quit; add a single-instance guard so a second launch cannot start a second operator or overwrite discovery; verify tests cover discovery contents, cleanup, and the refusal path when a controller already exists.
- [x] 3.3 Add `scripts/ctl.mjs` using Node built-ins with `start [goal] [--wait]`, `interject <text>`, `stop`, `status [--json]`, and `wait [--timeout seconds]` commands, discovery from `DSD_CONTROL_FILE` or the userData path, and exit codes 0/1/2 for completed/failed/stopped-timeout; verify tests run the CLI against a local fake bridge and cover success, failure, timeout, and missing-app errors.
- [x] 3.4 Add an `npm run ctl --` script entry and document the bridge routes, auth/discovery, CLI commands, and exit codes in `docs/operator-control.md` and the README; verify the documented `npm run ctl -- status` and `start ... --wait` commands work against a running app during the smoke pass.

## 4. Windows UI Automation (~1–2 sessions · ~40–60 tool calls · 300–450 LOC)

- [x] 4.1 Add the Windows helper UI Automation client (`native/windows/Ax.cs`, desktop UIAutomation reference) and implement `axtree` for the foreground window: refs `e1..`, role, name, value, normalized bounds, flags, actions, max 75 emitted nodes and depth 9, excluding the parent app; verify the helper test checks `ok`, `app`, `pid`, `title`, `lines`, empty-tree behavior, and the bounds cap.
- [x] 4.2 Implement `axact` with `press`, `set`, and `focus`, cached refs cleared on each `axtree`, `stale_ref` and unsupported-pattern errors, and the existing wait receipt; verify helper tests cover stale refs, unsupported actions, and a live Notepad/Calculator press, set, and focus; confirm the helper stays alive after an error.
- [x] 4.3 Advertise `axtree`/`axact` in `capabilities`, `info`, and the tool catalog, add them to `WINDOWS_CAPABILITIES`, and update the Windows prompt profile and agent context fallback message to name `press eN`, `set eN`, `focus eN`, prefer semantic controls when present, note sparse trees in browsers/Electron/games/canvas, and keep screenshot/window fallback; verify new prompt tests pass, capability-off tests omit the tools, and the macOS golden fixture stays unchanged.
- [x] 4.4 Document the Windows control tree command, action semantics, limits, and fallback in `docs/windows-helper.md` and `docs/operator-control.md` plus a short `SOP.md` note; verify documented helper commands against the built helper and confirm the agent context includes control lines when the tree is non-empty.

## 5. Windows voice opt-in and settings (~1 session · ~20–30 tool calls · 100–200 LOC)

- [x] 5.1 Migrate Windows `voiceEnabled` to false once behind a persisted `voiceOptInMigratedWin` flag, add `DSD_VOICE=1` as an explicit environment override alongside `DSD_NO_VOICE`, and keep the settings checkbox able to re-enable voice; verify unit tests cover migration, explicit enable, and environment overrides.
- [x] 5.2 Verify default Windows startup does not spawn the voice worker or require model files, and that enabling voice later reports model/permission errors without blocking start, hotkeys, tray, or harness; document the opt-in behavior in the README and `SOP.md`.

## 6. Integration and Windows smoke (~1 session · ~35–45 tool calls · 150–250 LOC)

- [x] 6.1 Add integration tests covering control layer + loopback bridge + CLI together using a mock agent plus Windows UIA contract tests, and confirm `npm test` passes the existing 37 tests plus the new tests with no skipped checks.
- [ ] 6.2 On Windows, run the live smoke pass: open the bar from the hotkey while another app has focus, start a mock and a real task, interject from the bar, stop from the stop hotkey and double-Esc, drive start/status/wait/stop from the CLI, reject an unauthenticated request, confirm the tray icon/menu, confirm voice stays off without opt-in, confirm UIA tree/actions on Notepad and Calculator with sparse-tree fallback, and confirm the open overlay-exclusion screenshot diff and 100%/125%/150% DPI clicks.
  - 2026-12-24 partial smoke (recorded in `docs/operator-control.md`): bar hotkey while another app focused, mock task start from the bar, bar and CLI interjections, `Ctrl+Alt+Esc` stop, CLI start/status, unauthenticated 401, voice-off default, valid tray `.ico`, and Notepad/Calculator/WinForms UIA all passed. Remaining: live cloud task, tray-menu live clicks, double-Esc live route, live voice trigger, overlay capture diff, 100%/150% DPI live runs, Windows 11 and macOS pass.
- [x] 6.3 Record the smoke results and known gaps in `docs/operator-control.md` (or the existing doc owner) and update `SOP.md` with hotkeys, operator bar, CLI/harness usage, voice-opt-in defaults, UI Automation usage/limits, and the Phase 2 scope; verify every command and path in the SOP matches the running build.

## Workflow follow-up

- Run `openspec validate "windows-phase2-operator-control" --strict` and archive the change after implementation and smoke checks pass.
- Update `openspec/changes/windows-port-adaptation/tasks.md` only if an open first-edition verification check is closed during the live smoke pass.
- Confirm the macOS regression path (prompt golden fixture and existing helper behavior) still passes after the shared capability/prompt changes.
