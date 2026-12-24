# DSDiveX Windows SOP (first edition + Phase 2 operator control)

Brief runbook for the source-run Windows port on branch `feat/windows-first-edition`.
Verified on Windows 10 build 19041, 2560×1440 at 125% scaling, .NET SDK 8, Electron 38.8.6.
Details and evidence: `docs/windows-helper.md`, `docs/operator-control.md`; plans: `openspec/changes/windows-port-adaptation/tasks.md`, `openspec/changes/windows-phase2-operator-control/tasks.md`.

## 1. Current capabilities

| Capability | State | Notes |
|---|---|---|
| Screen capture | Works | WGC on primary display; downscaled 1920×1080 JPEG q=0.68 with 0–1000 rulers and cursor marker; warm ~0.5–0.9 s |
| Mouse / keyboard input | Works | Left/double/right click, drag, scroll, key combos (`primary`→Ctrl), text via clipboard paste + restore |
| Window control | Works | `win list/focus/move/resize/fill/minimize/restore/close`; normalized 0–1000 coordinates |
| App inventory and launch | Works | Start Menu and AppsFolder entries; `open <App>` by name; `dock list/activate/quit` |
| Wait receipts | Works | Typed `confirmed` / `animating` / `no_change`; max 400 ms |
| Agent loop | Works | Remote `deepseek-flash` vision/planning via API key; mock mode for smoke tests; JSON run logs |
| UI Automation (Phase 2) | Works (minimal) | Foreground-window `axtree` + `axact` `press`/`set`/`focus`; prompt prefers named controls and falls back to screenshot coordinates. Notepad live-verified; sparse/inaccessible trees fall back |
| Operator bar + hotkeys (Phase 2) | Works | `Ctrl+Alt+Space` toggles the bar; `Ctrl+Alt+Esc` stops; Enter starts (idle) or interjects (running); Esc hides |
| Harness bridge + CLI (Phase 2) | Works | Loopback HTTP `/v1/*` with bearer token + `%APPDATA%\dsdivex-mac\control.json`; `node scripts/ctl.mjs start/interject/stop/status/wait` |
| Tray icon | Works | `build\DSDiveX.ico`; menu has open bar, stop, settings, permissions, quit; clicking tray opens the bar |
| Voice input | Optional; off by default | Windows starts disabled; enable in Settings checkbox or `DSD_VOICE=1`. Cloud DeepSeek ASR or local SenseVoice ONNX; no MLX; live mic run not yet verified |
| Double-Esc stop | Works | Two Esc presses within 0.7 s calls the same stop path; keys are not swallowed |
| Single-instance | Works | A second launch focuses the existing operator bar instead of starting a second app/bridge |

Not implemented: Start/Windows search tool, Quick Settings panel, window tiling/corner arrange, BitBlt fallback, raw capture mode, installer/portable packaging, signing, bundled ASR model/first-run download, Windows CI, full DPI matrix. UI Automation is foreground-window-only; no background-window tree, browser DOM, OCR/model element detection, or patterns beyond `press`/`set`/`focus`.

## 2. One-time setup

Prerequisites: Windows 10 build 17763+ x64 (verified on 19041), .NET SDK 8, Node.js + npm, DeepSeek API key for real runs, Python 3.12 only if you want voice.

From the repo root in PowerShell:

```powershell
npm install

# Build the Windows helper (run again after any native/windows/*.cs edit)
dotnet publish native/windows/DsdHelper.csproj -c Release -o native/windows/bin
copy native\windows\bin\helper.exe native\helper.exe
# Alternative: $env:DSD_HELPER_PATH = "$PWD\native\windows\bin\helper.exe"

# Optional local voice runtime
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install numpy onnxruntime sounddevice

npm test
```

`native/helper.exe` is gitignored and self-contained (~170 MB); without it `npm start` shows the expected path and publish command.
Voice models (optional): cloud `deepseek` only needs `silero_vad.onnx`; local `sensevoice` needs `models\sensevoice\model.int8.onnx`, `models\sensevoice\tokens.txt` and `silero_vad.onnx`. Put them under `models\` or point `DSD_VOICE_MODELS` at the folder. Model files are not bundled and voice off requires none.

## 3. Daily use

1. Open the app from the repo root: `npm start` (PowerShell). Keep the shell open while using it.
2. Press **`Ctrl+Alt+Space`** (or click the tray icon / tray menu **打开操作栏…**) to show the operator bar.
3. Type the task goal in the bar and press **Enter**. The bar stays visible as a status strip and hands focus back to the target window. While a run is active, type in the interject field and press **Enter** to add an interjection.
4. Watch state/step/result in the bar or top indicator. Press **`Ctrl+Alt+Esc`** (or bar **Stop**, tray **停止当前运行**, or double-tap **Esc**) to stop.
5. Optional: open Settings from the tray to enter the DeepSeek API key, configure task prompt/hotkeys, or enable voice. Voice is off by default on Windows; enable **启用持续语音监听** and Save, or set `$env:DSD_VOICE = "1"` before launch. With voice enabled, speaking while idle starts a run and speaking while running interjects.
6. Put the target window on the **primary display**; do not move the mouse or type while the agent is acting. Quit from the tray menu.

## 4. Script / harness use (no UI, no microphone)

Keep the app running (bridge starts with it), then use the dependency-free CLI:

```powershell
node scripts/ctl.mjs start "打开记事本并输入 hello" --json
node scripts/ctl.mjs status --json
node scripts/ctl.mjs interject "改用文件菜单" --json
node scripts/ctl.mjs wait --timeout 600 --json
node scripts/ctl.mjs stop --json
# start and wait together
node scripts/ctl.mjs start "打开记事本并输入 hello" --wait --timeout 120
```

- Discovery: `DSD_CONTROL_FILE`, else `DSD_CONTROL_URL` + `DSD_CONTROL_TOKEN`, else `%APPDATA%\dsdivex-mac\control.json`. The discovery file contains the bearer token; keep it private.
- `wait --timeout` is in seconds (default 600); exit `0` completed, `1` error/failed, `2` stopped/timeout.
- Loopback API (`127.0.0.1` only, `Authorization: Bearer <token>`): `GET /v1/status`, `POST /v1/start` `{"goal":"..."}`, `POST /v1/interject` `{"text":"..."}`, `POST /v1/stop`. `409` = busy / not running as appropriate.
- The bar, hotkeys, tray, voice and CLI all use the same run owner: explicit goal, clean reset per run, busy guard, interject, idempotent stop, status snapshot.

Scripted startup still works for smoke tests:

```powershell
# Mock run: no model calls, forces mock=true in config
$env:DSD_NO_VOICE = "1"
$env:DSD_AUTOSTART = "mock"
$env:DSD_EXIT_AFTER = "1"
npm start

# Real run using the configured taskPrompt (needs API key, mock=false)
$env:DSD_NO_VOICE = "1"
$env:DSD_AUTOSTART = "1"
npm start
```

- `DSD_AUTOSTART=mock` saves `mock: true` to config; turn mock off in Settings (or edit `config.json`) before a real run.
- Clear these variables in a new shell before normal use: `Remove-Item Env:DSD_AUTOSTART, Env:DSD_NO_VOICE, Env:DSD_EXIT_AFTER`.
- `DSD_VOICE=1` forces voice on (unless `DSD_NO_VOICE` is also set, which wins); `DSD_NO_VOICE=1` forces voice off.
- `DSD_VOICE_DRYRUN=1` prints recognized speech without starting the agent.
- `DSD_DIAG=1` prints helper/screen diagnostics and quits after a few seconds.
- `DSD_SHOW_PERMS=1` opens the permissions window at start.
- `DSD_SAVE_IMAGES=1` saves each step screenshot to `runs\debug\`.
- `DSD_HELPER_PATH`, `DSD_VOICE_PYTHON`, `DSD_VOICE_MODELS`, `DSD_NO_VOICE`, `DSD_VOICE` are listed in README.

## 5. Where things live

| Item | Path |
|---|---|
| Config | `%APPDATA%\dsdivex-mac\config.json` (directory name kept from macOS) |
| Harness discovery (token) | `%APPDATA%\dsdivex-mac\control.json` (removed on clean quit) |
| Run logs | `%APPDATA%\dsdivex-mac\runs\run-*.json` |
| Startup error log | `%TEMP%\dsd_main_error.log` |
| Step screenshots (when enabled) | `%APPDATA%\dsdivex-mac\runs\debug\` |
| Helper source / build | `native/windows/` (incl. `Ax.cs`) → `native/helper.exe` |
| Tray icon | `build/DSDiveX.ico` |
| Operator bar | `src/operator.html` |
| CLI harness | `scripts/ctl.mjs` |
| Engineering notes | `docs/windows-helper.md`, `docs/operator-control.md` |

## 6. Limits and things that can be inconvenient

| Issue | Effect | Workaround / note |
|---|---|---|
| Source-run only | No Start menu install, no signed app; a terminal must stay open | Keep the PowerShell window running; use `npm start` |
| Loopback bridge token in file | `control.json` is readable by the user account and contains the bearer token | Keep the file private; the bridge binds `127.0.0.1` only and never accepts non-loopback hosts |
| Hotkey conflict | `Ctrl+Alt+Space` or `Ctrl+Alt+Esc` may be owned by another app | Registration failure is logged and shown as a runtime warning; use the tray/bar/CLI; edit `hotkeyBar`/`hotkeyStop` in `config.json` and restart |
| Vision is remote | Needs API key; screenshots go to the configured model endpoint; no local vision model | Use mock mode only for UI smoke tests |
| Primary display only | Windows on secondary monitors are not captured correctly | Move the target window to the primary monitor |
| UI Automation coverage is partial | Browsers, Electron content, games, canvas apps, elevated/protected windows may expose sparse or empty trees; only foreground window is read; no background-window tree/DOM | Prompt falls back to screenshot coordinates, keyboard input and window tools; run elevated only when needed and matching target elevation |
| No Start search / Quick Settings / tiling | Only fill/minimize/restore/move/resize/close | Use `win fill`, `win resize`, or manual clicks; launch apps by Start Menu name via `open` |
| Elevation (UIPI) | A non-elevated helper cannot inject into or read elevated windows; UAC secure desktop cannot be automated | Run `npm start` in the same elevation as the target; use an elevated shell for admin apps |
| Text typing uses clipboard | `type` writes text to the clipboard, pastes, then restores old text; failures may leave clipboard changed | Avoid copying sensitive text while a run is active |
| App launch by name | `open` only matches installed Start Menu / AppsFolder entries, not arbitrary `.exe` paths | Add/launch the app manually first, or use Explorer |
| Helper timeout / wait cap | Single helper call bounded (~7 s in JS; axtree 8 s, axact 5 s); wait receipt max 400 ms; cold WGC slower | Retry slow UI; keep trees within 75 nodes; wait one step |
| Overlay capture exclusion | Wired via `setContentProtection` / helper `affinity`, but screenshot diff with overlay visible not verified | If glow/indicator appears in captures, note it and hide/temporarily disable the overlay |
| Live voice untested | No bundled SenseVoice model and no microphone run recorded; voice off by default on Windows | Use bar/CLI/hotkeys, or enable voice after configuring models/mic; cloud ASR needs API key |
| DPI only verified at 125% | 100%/150% live runs pending; conversion math is unit-tested | Prefer 100% or 125% until a 150% pass is done |
| macOS pass pending | Swift helper edits were not compiled/tested here | Do not treat macOS as regression-tested until task 11.3 runs on a Mac |

## 7. Troubleshooting

| Symptom | Check / fix |
|---|---|
| Error box: native helper missing | Publish `native/windows/DsdHelper.csproj` and copy `helper.exe` to `native\helper.exe`, or set `DSD_HELPER_PATH` |
| App exits at startup or shows error dialog | Read `%TEMP%\dsd_main_error.log`; a second launch focuses the existing instance instead of opening a new window |
| Hotkey does nothing | Check the log/runtime warning for registration failure; another app may own the combination; click the tray icon or use the CLI |
| `ctl.mjs` says discovery file not found | Start the app first (`npm start`) or set `DSD_CONTROL_FILE`; discovery lives at `%APPDATA%\dsdivex-mac\control.json` |
| `ctl.mjs` says connection refused | App exited or bridge failed to start; check startup log and `control.json`; restart the app |
| `ctl.mjs` says unauthorized/token mismatch | Discovery token is stale (app restarted and rewrote token); read the fresh `control.json` or unset `DSD_CONTROL_URL/DSD_CONTROL_TOKEN` |
| "缺少 API Key" / missing API key message | Enter the key in Settings → API Key → Save, or enable mock for testing |
| Voice does not start | Windows voice is off by default: tick **启用持续语音监听** in Settings and Save, or set `DSD_VOICE=1`. Check microphone privacy (`ms-settings:privacy`), Python runtime, and model files |
| Clicks land on wrong place or no UIA controls | Target on primary display; check elevation mismatch; tree may be sparse in browsers/Electron/games/canvas — use screenshot coordinates/keyboard |
| Tests fail after editing helper | Re-run `dotnet publish ... -o native/windows/bin`, copy to `native/helper.exe`, then `npm test` |

## 8. Phase 2 implementation summary

Implemented on `feat/windows-first-edition` under `openspec/changes/windows-phase2-operator-control/`:

- Shared run control (`lib/operator-control.js`) with explicit goal, clean reset (`Agent.resetForRun`), busy guard, interject, idempotent stop, status snapshot; wired into voice, tray, hotkeys, IPC.
- Operator bar (`src/operator.html`) + `Ctrl+Alt+Space` / `Ctrl+Alt+Esc`; tray menu and click-to-show; single-instance lock.
- Loopback bridge (`lib/control-bridge.js`, `/v1/*`, bearer token, discovery) + CLI (`scripts/ctl.mjs`, `npm run ctl`).
- Minimal Windows UI Automation (`native/windows/Ax.cs`, `axtree`/`axact`, capability handshake in `lib/platform.js` and prompt/context in `lib/agent.js`), with screenshot fallback and `tests/agent-uia.test.js`.
- Windows voice opt-in migration + settings checkbox + `DSD_VOICE` override; `build/DSDiveX.ico`.
- Tests: operator control, bridge, CLI, operator bar UI, integration, UI Automation helper/prompt/platform; existing suites remain green.

Smoke status (2026-12-24): mock runs started from the operator bar, `Ctrl+Alt+Esc` stop, bar and CLI interject, CLI start/status, loopback `401` auth rejection, voice-off default and the tray `.ico` were verified live; Notepad/Calculator/WinForms UI Automation is recorded in `docs/windows-helper.md`. Still pending: a live cloud vision task (smoke used mock; needs API key), tray-menu mouse clicks, live voice, overlay capture diff and 150%/100% DPI live runs. Details: `docs/operator-control.md`.

Evidence and commands are in `docs/operator-control.md` and `docs/windows-helper.md`; tick `openspec/changes/windows-phase2-operator-control/tasks.md` only after the remaining live smoke items (including UIA on common apps, overlay diff, 150% DPI, voice opt-in) are recorded there.

## 9. Maintenance

- JS changes: run `npm test` (all suites; includes operator, bridge, CLI, UI, UIA, platform, shell, voice).
- Helper changes: republish and copy `helper.exe`, then `npm test`.
- When closing an open task: update the checkbox in the relevant `openspec/changes/*/tasks.md` and record evidence in `docs/windows-helper.md` or `docs/operator-control.md`.
- Update this SOP whenever startup commands, tray/settings/hotkey behavior, capabilities or known gaps change.
