# DSDiveX Windows SOP (first edition)

Brief runbook for the source-run Windows port on branch `feat/windows-first-edition`.
Verified on Windows 10 build 19041, 2560×1440 at 125% scaling, .NET SDK 8, Electron 38.8.6.
Details and evidence: `docs/windows-helper.md`; plan status: `openspec/changes/windows-port-adaptation/tasks.md`.

## 1. Current capabilities

| Capability | State | Notes |
|---|---|---|
| Screen capture | Works | WGC on primary display; downscaled to 1920×1080 JPEG q=0.68 with 0–1000 rulers and cursor marker; warm call ~0.5–0.9 s |
| Mouse / keyboard input | Works | Left/double/right click, drag, scroll, key combos (`primary`→Ctrl), text via clipboard paste + restore |
| Window control | Works | `win list/focus/move/resize/fill/minimize/restore/close`; coordinates are normalized 0–1000 |
| App inventory and launch | Works | Start Menu and AppsFolder entries; `open <App>` by name; `dock list/activate/quit` |
| Wait receipts | Works | Typed `confirmed` / `animating` / `no_change`; max 400 ms |
| Agent loop | Works | Remote `deepseek-flash` vision/planning via API key; mock mode for smoke tests; JSON run logs |
| Voice input | Optional; not required | Current build starts voice by default; cloud DeepSeek ASR (needs API key) or local SenseVoice ONNX when model files exist; Windows has no MLX; live microphone run not yet verified. Phase 2 makes voice opt-in and adds hotkey/bar/harness triggers |
| Double-Esc stop | Works | Two Esc presses within 0.7 s cancels the current run; keys are not swallowed |

Not implemented in this edition: UI Automation tree/actions (`press`/`set`/`focus`), Start/Windows search tool, Quick Settings panel, window tiling/corner arrange, BitBlt fallback, raw capture mode, installer/portable packaging, signing, bundled ASR model and first-run download, Windows CI, full DPI matrix.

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
Voice models (optional): cloud `deepseek` only needs `silero_vad.onnx`; local `sensevoice` needs `models\sensevoice\model.int8.onnx`, `models\sensevoice\tokens.txt` and `silero_vad.onnx`. Put them under `models\` or point `DSD_VOICE_MODELS` at the folder. Model files are not bundled.

## 3. Daily use

1. Open the app from the repo root: `npm start` (PowerShell). Keep the shell open while using it.
2. Right-click the tray entry **DSDiveX** (text label if no `.ico` is present) and choose **Open Settings…**.
3. In Settings, enter the DeepSeek **API Key**; choose the ASR provider (Windows default is `deepseek` unless local SenseVoice models are present); click **Save**.
4. Put the target window on the **primary display** and speak the task. The top indicator shows status, step count and transcript.
5. Speak again while a run is active to interject a new instruction.
6. Double-tap **Esc** to stop a run. Quit from the tray menu.

There is **no Start/Stop button** and no one-off text box in this edition: voice is the normal trigger, and stopping is double-tap Esc. Do not move the mouse or type while the agent is acting.

Phase 2 (planned, not implemented) adds global hotkeys, an operator bar with a goal field, and a harness CLI/HTTP bridge so voice is no longer needed. See §8.

## 4. Triggering without a microphone (smoke / scripted runs)

The configured **taskPrompt** (Settings → 任务指令 / Task instruction) is used when a run starts without voice input. Set it and save before launching.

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
- Clear these variables in a new shell before normal voice use: `Remove-Item Env:DSD_AUTOSTART, Env:DSD_NO_VOICE, Env:DSD_EXIT_AFTER`.
- `DSD_VOICE_DRYRUN=1` prints recognized speech without starting the agent.
- `DSD_DIAG=1` prints helper/screen diagnostics and quits after a few seconds.
- `DSD_SHOW_PERMS=1` opens the permissions window at start.
- `DSD_SAVE_IMAGES=1` saves each step screenshot to `runs\debug\`.
- `DSD_HELPER_PATH`, `DSD_VOICE_PYTHON`, `DSD_VOICE_MODELS`, `DSD_NO_VOICE` are listed in README §13.

## 5. Where things live

| Item | Path |
|---|---|
| Config | `%APPDATA%\dsdivex-mac\config.json` (directory name kept from macOS) |
| Run logs | `%APPDATA%\dsdivex-mac\runs\run-*.json` |
| Startup error log | `%TEMP%\dsd_main_error.log` |
| Step screenshots (when enabled) | `%APPDATA%\dsdivex-mac\runs\debug\` |
| Helper source / build | `native/windows/` → `native/helper.exe` |
| Engineering notes | `docs/windows-helper.md` |

## 6. Limits and things that can be inconvenient

| Issue | Effect | Workaround / note |
|---|---|---|
| Source-run only | No Start menu install, no signed app; a terminal must stay open | Keep the PowerShell window running; use `npm start` |
| No `.ico` in `build\` | Tray falls back to a text label; no icon click target | Use the text label; optionally add `build\DSDiveX.ico` |
| Vision is remote | Needs API key; screenshots go to the configured model endpoint; no local vision model | Use mock mode only for UI smoke tests |
| Primary display only | Windows on secondary monitors are not captured correctly | Move the target window to the primary monitor |
| No UI Automation / Start search | Agent works from screenshots + coordinates; no control names; opening files needs Explorer | Keep UI simple and visible; launch apps by their Start Menu name via `open` |
| No tiling / arrange / Quick Settings | Only fill/minimize/restore/move/resize/close | Use `win fill`, `win resize`, or manual clicks |
| Elevation (UIPI) | A non-elevated helper cannot inject into elevated windows; UAC secure desktop cannot be automated | Run `npm start` in the same elevation as the target; use an elevated shell for admin apps |
| Text typing uses clipboard | `type` writes the text to the clipboard, pastes, then restores the old text; failures may leave the clipboard changed | Avoid copying sensitive text while a run is active |
| App launch by name | `open` only matches installed Start Menu / AppsFolder entries, not arbitrary `.exe` paths | Add/launch the app manually first, or use Explorer |
| Helper timeout / wait cap | Single helper call is bounded (~7 s in JS); wait receipt max 400 ms; cold WGC capture is slower | Retry slow UI; increase nothing beyond what the loop allows; wait one step |
| Overlay capture exclusion | Wired via `setContentProtection` / helper `affinity`, but screenshot diff with an overlay visible is not verified | If the glow/indicator appears in captures, note it as a bug and hide/temporarily disable the overlay |
| Live voice untested | No local SenseVoice models bundled and no microphone run recorded; cloud ASR is the default without models | Configure `DSD_VOICE_PYTHON` + models, or use no-mic `DSD_AUTOSTART` flow |
| DPI only verified at 125% | 100%/150% live runs pending; conversion math is unit-tested | Prefer 100% or 125% until a 150% pass is done |
| macOS pass pending | Swift helper edits were not compiled/tested here | Do not treat macOS as regression-tested until task 11.3 runs on a Mac |

## 7. Troubleshooting

| Symptom | Check / fix |
|---|---|
| Error box: native helper missing | Publish `native/windows/DsdHelper.csproj` and copy `helper.exe` to `native\helper.exe`, or set `DSD_HELPER_PATH` |
| App exits at startup or shows error dialog | Read `%TEMP%\dsd_main_error.log` |
| Agent never starts although app is open | There is no Start button; either configure voice and speak, or use `DSD_NO_VOICE=1` + `DSD_AUTOSTART=1` with `taskPrompt` set |
| "缺少 API Key" / missing API key message | Enter the key in Settings → API Key → Save, or enable mock for testing |
| Clicks land on the wrong place or nothing happens | Target must be on the primary display; avoid UAC/elevated mismatch; controls without labels may need a different coordinate |
| Voice does not start | Check microphone privacy (`ms-settings:privacy`), Python runtime, and model files; for cloud mode ensure `silero_vad.onnx` exists and API key is set. Use `DSD_NO_VOICE=1` to bypass |
| Tests fail after editing helper | Re-run `dotnet publish ... -o native/windows/bin`, copy to `native/helper.exe`, then `npm test` |

## 8. Phase 2 plan (planned, not implemented)

The next minimal change is scoped in `openspec/changes/windows-phase2-operator-control/` (4 artifacts complete, `openspec validate --strict` passes). It makes the operator usable from UI and harness without voice:

- Global hotkeys: `Ctrl+Alt+Space` opens the operator bar; `Ctrl+Alt+Esc` stops the run (double-Esc stays as fallback).
- Operator bar: Enter starts a run when idle and adds an interjection while running; it shows state, step count, and final message.
- Shared run control: explicit goal, clean reset of previous run context, busy guard, interject, idempotent stop, and a status snapshot.
- Harness bridge: loopback HTTP API (`127.0.0.1`, per-launch token, discovery file) plus `scripts/ctl.mjs` (`start`, `interject`, `stop`, `status`, `wait`).
- Tray and voice: valid `build\DSDiveX.ico`; Windows voice off by default unless explicitly enabled; existing cloud/SenseVoice paths stay optional.
- Excluded from Phase 2: UI Automation, Start search, Quick Settings, tiling/arrange, BitBlt/raw capture, installer/packaging/signing, bundled/MLX voice models, Windows CI, full DPI matrix. UI Automation is the first candidate later only if live runs show repeated coordinate misses; original Qwen3-ASR weights are MLX-specific and not practical on Windows.
- Estimated workload: 4–5 agent sessions, ~160–215 tool calls, 950–1,450 changed lines, ~5–6 h agent wall-clock, ~1.5–2 h human review.

The commands above remain the current build's usage until Phase 2 is implemented and this section is replaced.

## 9. Maintenance

- JS changes: run `npm test` (37 tests at last pass).
- Helper changes: republish and copy `helper.exe`, then `npm test`.
- When closing an open task: update the checkbox in `openspec/changes/windows-port-adaptation/tasks.md` and record evidence in `docs/windows-helper.md`.
- Update this SOP whenever startup commands, tray/settings behavior, capabilities or known gaps change.
