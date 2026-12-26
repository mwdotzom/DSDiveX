# DSDiveX Windows SOP (first edition + Phase 2 operator control)

> ## ⚠️ CALLING-SIDE PRESCRIPTIONS — READ BEFORE DRIVING
> Full version: [`AGENTS.md`](AGENTS.md), also printed by `node scripts/ctl.mjs --help`.
> 1. **No DeepSeek official key required.** Use the configured OpenAI-compatible provider key — on this machine the same provider key as Pi/cc-switch (`~/.pi/agent/models.json` → `providers.fireworks`). Local config is set to `https://api.fireworks.ai/inference/v1` / `accounts/fireworks/routers/deepseek-v4p1-flash-1214-flex`; never print, log, or commit the key. If missing, copy it programmatically from `models.json` into `config.json` and check `ctl status --json` for `hasApiKey:true`.
> 2. **Drive the app persistently**: start once (`npm start`, `DSD_NO_VOICE=1` if coordinating unseen), use `scripts/dsd_bridge.py` (Python `BridgeClient`) / `ctl helper` / `ctl sequence` / `/v1/helper`; never spawn `helper.exe` per click; batch macros with `@macro.json`; use `{"cmd":"front"}` or the `front` field from `win focus` instead of polling `quickstate`.
> 3. **Prefer DSDiveX's own loop** (`ctl start "goal" --wait --timeout 600 --json`) for real tasks; keep Pi turns for planning/diagnostics/exceptions, with low/off thinking and batched calls. A Pi pane left at thinking `high` can spend ~50% of wall clock in its own model turns (T43: 362 s of 728 s over 45 turns, median 6.9 s/turn) — lower the pane's thinking or batch a whole module/phase per tool call.
> 4. **No fixed sleeps**; use wait receipts/foreground/log waits. Read JSON `completed`/`state`/`result`/`error`/`logPath`, not only exit code (`start --wait` exit 0 only means idle).
> 5. **Voice is wake-word gated**; `Ctrl+Alt+V` mic toggle, `Ctrl+Alt+M` arm, `Ctrl+Alt+Esc` stop. Keep `control.json` private; verify live before calling work done. Provider keys do **not** power DeepSeek cloud ASR (`/v1/tools/asr`); keep local `sensevoice`.

Brief runbook for the source-run Windows port on branch `feat/windows-first-edition`.
Verified on Windows 10 build 19041, 2560×1440 at 125% scaling, .NET SDK 8, Electron 38.8.6.
Details and evidence: `docs/windows-helper.md`, `docs/operator-control.md`; plans: `openspec/changes/windows-port-adaptation/tasks.md`, `openspec/changes/windows-phase2-operator-control/tasks.md`.

## 1. Current capabilities

| Capability | State | Notes |
|---|---|---|
| Screen capture | Works | WGC on primary display; downscaled 1920×1080 JPEG q=0.68 with 0–1000 rulers and cursor marker; warm default median ~383 ms (`capture_ms` 16 ms). Fast mode (`capture {fast:true}`/`no_rulers`/`no_snapshot`) skips overlays and app snapshot: ~125 ms warm |
| Mouse / keyboard input | Works | Left/double/right click, drag, scroll, key combos (`primary`→Ctrl), text via clipboard paste + restore |
| Window control | Works | `win list/focus/move/resize/fill/minimize/restore/close`; normalized 0–1000 coordinates |
| App inventory and launch | Works | Start Menu and AppsFolder entries; `open <App>` by name; `dock list/activate/quit` |
| Wait receipts | Works | Typed `confirmed` / `animating` / `no_change`; max 400 ms |
| Agent loop | Works | Remote vision/planning via configured OpenAI-compatible provider (this machine: Fireworks/cc-switch key, `accounts/fireworks/routers/deepseek-v4p1-flash-1214-flex`; no DeepSeek official key needed); mock mode for smoke tests; JSON run logs |
| UI Automation (Phase 2) | Works (minimal) | Foreground-window `axtree` + `axact` `press`/`set`/`focus`; prompt prefers named controls and falls back to screenshot coordinates. Notepad live-verified; sparse/inaccessible trees fall back |
| Operator bar + hotkeys (Phase 2) | Works | `Ctrl+Alt+Space` toggles the bar; `Ctrl+Alt+Esc` stops the active run; `Ctrl+Alt+V` toggles voice listening; `Ctrl+Alt+M` arms the next utterance; Enter starts (idle) or interjects (running); Esc hides |
| Harness bridge + CLI (Phase 2) | Works | Loopback HTTP `/v1/*` with bearer token + `%APPDATA%\dsdivex-mac\control.json`; `node scripts/ctl.mjs start/interject/stop/status/wait/helper/sequence`; Python callers use `scripts/dsd_bridge.py` (`BridgeClient`). `POST /v1/helper` reuses the app's already-running helper (no helper.exe spawn per call); `sequence` runs ordered focus/click/wait/capture steps with per-step `step_ms`; `front` is a ~1 ms foreground snapshot |
| Tray icon | Works | `build\DSDiveX.ico`; right-click opens the menu (open bar, stop, show/hide top indicator, settings, permissions, quit); clicking tray opens the bar |
| Voice input | Works (local ONNX; opt-in) | SenseVoice int8 + Silero VAD; enabled in this machine's config and live-verified: mic open, ~368 MB RSS, ~2% of one core idle, 2.2 s model load, 0.55 s decode for 5.2 s speech. Fresh configs start off; enable in Settings or `DSD_VOICE=1`. No MLX; model files are not bundled |
| Double-Esc stop | Works | Two Esc presses within 0.7 s calls the same stop path; keys are not swallowed |
| Single-instance | Works | A second launch focuses the existing operator bar instead of starting a second app/bridge |

Not implemented: Start/Windows search tool, Quick Settings panel, window tiling/corner arrange, BitBlt fallback, raw capture mode, installer/portable packaging, signing, bundled ASR model/first-run download, Windows CI, full DPI matrix. UI Automation is foreground-window-only; no background-window tree, browser DOM, OCR/model element detection, or patterns beyond `press`/`set`/`focus`.

## 2. One-time setup

Prerequisites: Windows 10 build 17763+ x64 (verified on 19041), .NET SDK 8, Node.js + npm, an OpenAI-compatible provider key for real runs (this machine uses the Pi/cc-switch **provider** key — no DeepSeek official key), Python 3.12 only if you want voice.

From the repo root in PowerShell:

```powershell
npm install

# Build the Windows helper (run again after any native/windows/*.cs edit)
dotnet publish native/windows/DsdHelper.csproj -c Release -o native/windows/bin
copy native\windows\bin\helper.exe native\helper.exe
# Alternative: $env:DSD_HELPER_PATH = "$PWD\native\windows\bin\helper.exe"

# Optional local voice runtime
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install numpy onnxruntime sounddevice sherpa-onnx

npm test
```

`native/helper.exe` is gitignored and self-contained (~170 MB); without it `npm start` shows the expected path and publish command.

Main-model credentials live in `%APPDATA%\dsdivex-mac\config.json`: `apiKey`, `baseUrl`, `model`. This machine is already configured with the provider key from Pi/cc-switch (`~/.pi/agent/models.json` `providers.fireworks`), `baseUrl: https://api.fireworks.ai/inference/v1`, and `model: accounts/fireworks/routers/deepseek-v4p1-flash-1214-flex`; `mock:false`. The app's payload shape (streaming, `thinking:{type:'disabled'}`, vision `detail:'original'`, `stream_options.include_usage`) was verified against this endpoint. Never copy the key into the repo or print it; other callers should read it programmatically or enter it in Settings.

Voice models (optional): cloud `deepseek` only needs `silero_vad.onnx`; local `sensevoice` needs `models\sensevoice\model.int8.onnx`, `models\sensevoice\tokens.txt` and `silero_vad.onnx`. Put them under `models\` or point `DSD_VOICE_MODELS` at the folder. Model files are not bundled and voice off requires none. For a low-CPU, low-RAM local setup use the int8 SenseVoice model plus Silero VAD; `DSD_VOICE_THREADS` (default 2) caps ASR threads and VAD uses one thread (idle VAD CPU ~2% of one core; ASR memory ~368 MB RSS). Source models: SenseVoice int8/tokens from `csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17` and `silero_vad.onnx` from `snakers4/silero-vad`. This machine has the int8 model (~229 MB), Silero VAD, repo `.venv`, and `voiceEnabled:true`, `asrProvider:"sensevoice"` configured.

## 3. Daily use

1. Open the app from the repo root: `npm start` (PowerShell). Keep the shell open while using it.
2. Press **`Ctrl+Alt+Space`** (or click the tray icon / tray menu **打开操作栏…**) to show the operator bar.
3. Type the task goal in the bar and press **Enter**. The bar stays visible as a status strip and hands focus back to the target window. While a run is active, type in the interject field and press **Enter** to add an interjection.
4. Watch state/step/result in the bar or top indicator. Press **`Ctrl+Alt+Esc`** (or bar **Stop**, tray **停止当前运行**, or double-tap **Esc**) to stop the active run. Press **`Ctrl+Alt+V`** to turn voice listening off or on: it stops the voice worker immediately and logs `语音监听已关闭（热键）`; press again to restart it.
5. Optional: open Settings from the tray to enter the DeepSeek API key, configure task prompt/hotkeys, or control voice. Fresh Windows configs start with voice off; enable **启用持续语音监听** and Save, or set `$env:DSD_VOICE = "1"` before launch. This machine is already configured with local SenseVoice and `voiceEnabled:true`. Voice is gated by default (`voiceGate:"wake"`): say a wake word such as **“小D，打开记事本”** to submit; casual speech is shown as `未唤醒，已忽略` in the top indicator and never starts or interrupts a run. Press **`Ctrl+Alt+M`** to arm the next utterance for 15 seconds without a wake word, or set `voiceGate:"open"` in Settings/config for the old open behavior. The operator bar and tray show `麦克风 开/关` (and `已武装` when armed), and `ctl status`/`/v1/status` include `voice.state`/`voice.running`. If free speech was enabled and causes an unintended run, press `Ctrl+Alt+V` to stop listening. To turn it off for a session without a hotkey, set `$env:DSD_NO_VOICE = "1"` or untick the setting. Real tasks need `mock:false`, a configured OpenAI-compatible provider key (this machine already has the Fireworks/cc-switch key, `baseUrl`, and model set), and `hasApiKey:true` in `node scripts/ctl.mjs status --json`; with an empty key the run stops with `缺少 API Key（请填写 OpenAI 兼容提供商密钥，或勾选模拟模式）`. Do not ask for a DeepSeek official key. If you use cloud ASR `deepseek`, that still targets DeepSeek `/v1/tools/asr` and needs a separate DeepSeek endpoint/key; this machine uses local `sensevoice`.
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

# persistent helper over the app bridge (low-latency external worker path)
node scripts/ctl.mjs helper '{"cmd":"capture","fast":true}' --json
node scripts/ctl.mjs sequence '[{"cmd":"win","action":"focus","owner_contains":"Notepad"},{"cmd":"click","x":100,"y":100,"wait":{"max_ms":400,"stable_ms":70,"nochange_ms":200}}]' --json
node scripts/ctl.mjs sequence @macro.json --json
```

- Discovery: `DSD_CONTROL_FILE`, else `DSD_CONTROL_URL` + `DSD_CONTROL_TOKEN`, else `%APPDATA%\dsdivex-mac\control.json`. The discovery file contains the bearer token; keep it private.
- `wait --timeout` is in seconds (default 600); exit `0` completed, `1` error/failed, `2` stopped/timeout.
- Loopback API (`127.0.0.1` only, `Authorization: Bearer <token>`): `GET /v1/status`, `POST /v1/start` `{"goal":"..."}`, `POST /v1/interject` `{"text":"..."}`, `POST /v1/stop`, `POST /v1/helper` (allowlisted helper command or `sequence`), `POST /v1/vision` (`{"path","prompt"}` direct provider vision request; Python `BridgeClient.vision`; wider than 1024 px downscaled by default, add `"preserve":true` or `"max_width":0` for full-resolution coordinate reads). `409` = busy / not running as appropriate.
- The bar, hotkeys, tray, voice and CLI all use the same run owner: explicit goal, clean reset per run, busy guard, interject, idempotent stop, status snapshot.

### Low-latency external-worker pattern

**Calling-side prescriptions are mandatory — see the top banner, [`AGENTS.md`](AGENTS.md), and `ctl --help`.** Use the app's persistent helper instead of spawning `native/helper.exe` once per click:

1. Keep one DSDiveX app running (`npm start`); do not launch additional instances.
2. Send clicks/focus/capture through `scripts/dsd_bridge.py` (`BridgeClient`) or `ctl helper`/`ctl sequence` (or `POST /v1/helper` directly). `sequence` accepts ordered steps with per-step `wait` receipts, returns per-step `step_ms`, and stops at the first failed step by default. Store repeated known paths as JSON macro files and run them with `ctl sequence @macro.json`. In Python, import the client once per process; do not spawn `node scripts/ctl.mjs helper` per click.
3. Use `{"cmd":"capture","fast":true}` when no rulers/overlays/app snapshot are needed; keep default capture for vision/agent steps that depend on the normalized ruler and app changes.
4. Prefer `wait` receipts or caller-side log/state checks over fixed sleeps; `sleep` steps are only for explicit compatibility. Use `{"cmd":"front"}` (~1 ms) or the `front` field from `win focus` instead of `quickstate` (~250 ms) when only the foreground app is needed.
5. Calling-side work stays in the calling script/model: mechanical steps should use low/off thinking, short sessions, batched actions/macros, and log/pixel assertions instead of a separate vision call per click. Put a whole phase/module in one script or tool call rather than one Pi turn per micro-step. For real desktop tasks, prefer DSDiveX's own run loop (`ctl start --wait`) rather than driving every click from a separate agent turn.

Verified 2026-12-25 (`npm test` 100/100 plus live app smoke): default warm capture `total_ms` 382.5 ms vs fast 125 ms (20-iteration median); persistent bridge fast capture wall 379–407 ms warm vs 1513–1555 ms for a fresh Node+`helper.exe` spawn; four-step `sequence` wall 558–711 ms warm. Live bridge checks: unauthenticated `/v1/helper` 401, `quit` rejected 400, fail-fast sequence exit 1 with `failed_index:0`.

Verified 2026-12-26 (caller-latency diagnosis + helper `front`): the 3-module WOTB batch5 operator pane took 728 s end-to-end; 45/45 Pi turns ran at thinking `high` and summed to 362 s in the model (median 6.9 s/turn, max 32 s), tool execution 374 s, while in-game DSDiveX `diagnose` (14.9 s total / 3) + `select` (6.7 s / 2) were only ~22 s and vision ~39 s; preflight `check` 118 s + `apply` 138 s + `ready` 30 s were caller-side game/package work. In the Python bridge client: `status` 4.1 ms vs 187 ms per `node ctl helper` spawn; warm fast capture 140 ms direct vs 345 ms via CLI; `win focus`+`quickstate` sequence 172 ms vs 570 ms as two CLI spawns. New helper `front` returned in 0.4–1.2 ms vs `quickstate` 246–264 ms; `win focus` now returns both `active` and `front` (0.3–37.7 ms, warm when already foreground). The WOTB caller pilot (`E:/WOTB_Mods/mending/scripts/batch_smoke.py`) was migrated to `dsd_bridge.BridgeClient` (CLI fallback) and `win focus`'s `front` field (quickstate fallback); its 16 unit tests pass and live `ctl_helper({'cmd':'front'})` measures 5.2 ms median. Remaining cost is caller discipline: worker Pi panes must lower thinking and batch whole modules. Live no-op probe (2026-12-26, idle app): `/v1/start` returned in 130 ms; the rainbow glow ("yellow margin") appeared at 0.43 s and stayed until run end at 24.9 s, because the glow tracks DSDiveX Agent status `planning`/`running`. The run log split: plan call 6.9 s (1063 prompt / 37 completion), step 1 request 10.8 s (ttft 10.79 s, 5561 prompt / 2 completion), cold WGC capture 5.3 s after >10 s idle (warm captures ~0.4 s), total 24.8 s. So the few seconds while the glow is lit are DSDiveX's own remote model calls plus cold capture, not the Pi→bridge/helper call; fast-path helper clicks/captures from `batch_smoke.py` do not trigger the glow at all. Verified 2026-12-26 (`/v1/vision`): live app route returned one provider call in 6.6–7.1 s (TTFT 3.1–5.9 s; provider internal coordinates are ~1024-wide, caller scales back); WOTB `vision_cards.py --backend auto` through the live bridge read ST-I in 5.6 s and matched x=624 vs true 625. `npm test` green at 110/110; WOTB vision/batch unit tests 24/24. Same day image-parsing latency fix: no local model reload exists — the gap is remote provider prefill/TTFT plus image token count. `/v1/vision` now downscales wide images to 1024 px JPEG by default; live T30 acceptance image 1920×1080 (270,462 B) → 1024×576 (143,943 B), prompt tokens 1109 → 507, response `resized:true`; card coordinate reads pass `preserve` (live `vision_cards.py` 3.1 s, x=647 vs target card center ~660; the 1024 downscale returned x=566, unsafe, hence preserve for coordinate paths). Provider TTFT still varies ~3–8 s and is not removable locally.

### Coordinating from a Pi session

**Status**: the app is ready for a Pi session to coordinate on Windows as a source-run service through the loopback bridge + `scripts/ctl.mjs`. It is **not** a packaged executable/daemon yet: no installer or signed binary, and the app must be running first. Real tasks need a configured OpenAI-compatible provider key (`hasApiKey:true`, `mock:false`) — this machine uses the Fireworks/cc-switch provider key, not a DeepSeek official key; callers must follow the top banner/`AGENTS.md`.

From the repo root in the Pi session:

1. **Start the app without blocking the session.** Run `npm start` as a background command/task (for example with Pi's background runner, or in a separate PowerShell window). Do not wait for `npm start` to return. A second launch does not start a second bridge; it focuses the existing operator bar, so reuse the running app's discovery file.
2. **Wait for the bridge to be ready.** The app writes `%APPDATA%\dsdivex-mac\control.json` (contains `url`, `port`, `token`, `pid`, `startedAt`). Wait for this file, or set `DSD_CONTROL_FILE` to use a custom path. If you start the app yourself from Pi, keep its process handle so you can stop it cleanly afterwards.
3. **Drive it with the CLI** (dependency-free; use `--json` for machine-readable output):

```powershell
node scripts/ctl.mjs status --json
node scripts/ctl.mjs start "打开记事本并输入 hello" --wait --timeout 600 --json
node scripts/ctl.mjs interject "改用文件菜单" --json
node scripts/ctl.mjs stop --json
```

4. **Interpret the result from JSON, not only the exit code.** `start --wait` exits `0` when the run reaches an idle state, including a mock/limited run that hit `maxSteps` with `completed:false`. Check `active`, `state`, `completed`, `result`, `finalMessage`, `error`, `step`/`maxSteps`, and `logPath`. Exit `1` means a command/run failure; exit `2` means timeout, stopped run, or connection/discovery error; any non-zero error includes an actionable message.
5. **Interject/stop while active** with `interject`/`stop`; both are safe to call from Pi while the bar or voice is also using the run. Stop is idempotent. Do not launch another app instance or edit `control.json`; its bearer token is per-launch and private.
6. **Clean up** with `node scripts/ctl.mjs stop --json`, then quit the app normally (tray **退出**). A normal quit removes `control.json`; if the app was force-killed, the next launch overwrites the file with a fresh token. Never bind or expose the bridge outside `127.0.0.1`.

Direct HTTP is equivalent if the CLI is not available: `GET http://127.0.0.1:<port>/v1/status`, `POST /v1/start` `{"goal":"..."}`, `POST /v1/interject` `{"text":"..."}`, `POST /v1/stop`, all with `Authorization: Bearer <token>` from `control.json`. Pi should run the app at the same elevation as the target window and keep the target on the primary display, as with manual runs.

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
- `DSD_VOICE_THREADS` caps local ASR threads (default `2`); Silero VAD always uses one thread.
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
| Hotkey conflict | `Ctrl+Alt+Space`, `Ctrl+Alt+Esc`, `Ctrl+Alt+V` or `Ctrl+Alt+M` may be owned by another app | Registration failure is logged and shown as a runtime warning; use the tray/bar/CLI/Settings; edit `hotkeyBar`/`hotkeyStop`/`hotkeyVoice`/`hotkeyVoiceArm` in `config.json` and restart |
| Vision is remote | Needs the configured provider API key; screenshots go to the configured model endpoint (`baseUrl`); no local vision model | Use mock mode only for UI smoke tests; check `ctl status --json` for `hasApiKey:true` and `model`/`baseUrl` |
| Primary display only | Windows on secondary monitors are not captured correctly | Move the target window to the primary monitor |
| Top indicator always visible | If the top-center indicator keeps covering content, hide it without quitting | Use operator bar **指示窗** toggle, tray **隐藏顶部指示窗**, or edit `indicatorVisible` in `config.json`; state persists across restarts |
| Settings window blank/frozen | Settings opens hidden until first paint and reloads/recovers if the renderer crashes or hangs; if it still misbehaves reopen from the operator bar gear or tray | Open with `Ctrl+Alt+Space` → gear button; check terminal log for `settings window renderer gone/unresponsive` |
| UI Automation coverage is partial | Browsers, Electron content, games, canvas apps, elevated/protected windows may expose sparse or empty trees; only foreground window is read; no background-window tree/DOM | Prompt falls back to screenshot coordinates, keyboard input and window tools; run elevated only when needed and matching target elevation |
| No Start search / Quick Settings / tiling | Only fill/minimize/restore/move/resize/close | Use `win fill`, `win resize`, or manual clicks; launch apps by Start Menu name via `open` |
| Elevation (UIPI) | A non-elevated helper cannot inject into or read elevated windows; UAC secure desktop cannot be automated | Run `npm start` in the same elevation as the target; use an elevated shell for admin apps |
| Text typing uses clipboard | `type` writes text to the clipboard, pastes, then restores old text; failures may leave clipboard changed | Avoid copying sensitive text while a run is active |
| App launch by name | `open` only matches installed Start Menu / AppsFolder entries, not arbitrary `.exe` paths | Add/launch the app manually first, or use Explorer |
| Helper timeout / wait cap | Single helper call bounded (~7 s in JS; axtree 8 s, axact 5 s; bridge `/v1/helper` default 30 s; ctl helper/sequence default 60 s); wait receipt max 400 ms; cold WGC slower | Retry slow UI; keep trees within 75 nodes; wait one step; use `sequence` to batch steps instead of many round trips |
| Overlay capture exclusion | Wired via `setContentProtection` / helper `affinity`, but screenshot diff with overlay visible not verified | If glow/indicator appears in captures, note it and hide/temporarily disable the overlay |
| Framerate drop while DSDiveX is on | **Fixed 2026-12-26** (PetitPlanet, 2560×1440, 15 s PresentMon). Old build: 46.4 avg fps / p95 31.1 ms / 20 frames >50 ms vs 57.6 avg fps / p95 21.4 ms with DSDiveX off; causes: 40 Hz full-screen GDI `StretchBlt` + `CAPTUREBLT` watcher (~127% of one core), always-on animated glow overlay (~134% of one core GPU process), and the WGC `FrameArrived` callback copying a 2560×1440 frame at 60 Hz after the first capture (~97% of one core even when idle). Fix: watcher samples only while a wait receipt is in flight (no `CAPTUREBLT`); glow is created only for active runs and destroyed after fade-out; WGC drops frames unless grabbing and auto-stops the frame pool/session after 10 s idle. Validated: idle app all Electron/helper processes 0.00% CPU; game 58.84 avg fps / p95 18.74 ms / 3 frames >50 ms at fixed idle (baseline then 57.6); glow appeared within 54–103 ms of run start and was gone after idle; after a mock run + 12 s idle all processes 0.00% CPU; helper fast capture still ~109–125 ms warm (~31 ms capture on session restart) and wait receipts stay bounded/typed. | For CPU-sensitive play keep `DSD_NO_VOICE=1`; restart DSDiveX after pulling the fix so `native/helper.exe` is rebuilt/replaced. If a game still stutters, check for a leftover old `helper.exe` or overlay window (only the indicator should be visible while idle); report details in `html/fps-drop-diagnosis.html` |
| Local voice resource use | SenseVoice int8 + VAD uses ~368 MB RSS and ~2% of one core while listening; models are not bundled | Keep voice off when not needed (`DSD_NO_VOICE=1` or untick Settings), lower `DSD_VOICE_THREADS`, or use cloud DeepSeek ASR (needs a DeepSeek `/v1/tools/asr` endpoint/key, not just the provider key) |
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
| "缺少 API Key" / missing API key message | Use the configured OpenAI-compatible provider key: check `ctl status --json` (`hasApiKey`, `model`, `baseUrl`); on this machine copy `providers.fireworks` from `~/.pi/agent/models.json` into `config.json` or enter it in Settings → 主模型 API Key, with `baseUrl` `https://api.fireworks.ai/inference/v1` and the router model; do not ask for a DeepSeek official key. Or enable mock only for UI tests |
| Voice does not start | Fresh Windows configs default to off: tick **启用持续语音监听** in Settings and Save, or set `DSD_VOICE=1` (this machine already has it enabled). If it was muted by hotkey, press `Ctrl+Alt+V`. Check microphone privacy (`ms-settings:privacy`), `.venv\Scripts\python.exe`, `models\silero_vad.onnx`, and `models\sensevoice\model.int8.onnx` + `tokens.txt` |
| Voice recognized but nothing useful happens | Seen transcripts without a wake word are ignored by design (`未唤醒，已忽略`); check `voiceGate`/`voiceWakeWords` and the bar mic badge or `ctl status` `voice` field. Check the terminal for `[语音] ...`; if the run log shows `mock:true` it only simulates clicks, and an empty API key stops a real run with `缺少 API Key` | Say a wake word (`小D` + instruction), press `Ctrl+Alt+M` to arm one utterance, or set `voiceGate:"open"`; configure the provider key/baseUrl/model (no DeepSeek official key needed), set `mock` off, and confirm `maxSteps` is large enough (default 50) |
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

Provider live smoke (2026-12-26): with the running app (`DSD_NO_VOICE=1`), `ctl status --json` reported `hasApiKey:true`, `mock:false`, model `accounts/fireworks/routers/deepseek-v4p1-flash-1214-flex`, baseUrl `https://api.fireworks.ai/inference/v1`. A bridge `capture {fast:true}` + Fireworks streaming vision request using DSDiveX's exact payload (`thinking:{type:'disabled'}`, `detail:'original'`, `stream_options.include_usage`) returned `200 text/event-stream` in 3.1 s (usage 1003/14). A live app run `node scripts/ctl.mjs start "Do not operate the computer... Reply with done only." --wait --timeout 60 --json` returned `completed:true`, `state:"done"`, step 1, no tool actions, log `run-2026-12-25T16-53-54.json` (`ttft_s` 2.363, `request_total_s` 3.335, usage 5597/2, `cached_tokens` 0). No DeepSeek official key was used. Calling-side prescriptions were added to `AGENTS.md`, this SOP banner, `scripts/ctl.mjs --help`, `docs/operator-control.md`, and both READMEs.

Smoke status (2026-12-24): mock runs started from the operator bar, `Ctrl+Alt+Esc` stop, bar and CLI interject, CLI start/status, loopback `401` auth rejection, voice-off default and the tray `.ico` were verified live; a fresh Pi-style background launch followed by `ctl status`, `ctl start --wait` and `ctl stop` also passed. Notepad/Calculator/WinForms UI Automation is recorded in `docs/windows-helper.md`. Local voice was enabled and verified: SenseVoice int8 loaded in 2.2 s, recognized a 5.2 s Chinese sample in 546 ms (`开放时间早上9点至下午5点。`), streamed JSON as UTF-8, opened the USB Condenser Microphone at 16 kHz, and the app start smoke logged `SenseVoice-Small 已加载（2681ms）` + `语音监听已启动（麦克风 (USB Condenser Microphone)）`; idle listening used ~368 MB RSS and ~2% of one CPU core with no orphan worker after quit. A live voice trigger was also observed in run log `run-2026-12-24T15-41-46.json`: transcript `得使劲抓虫了，我靠。` with `source: voice`; it ran in mock mode with `maxSteps:2` and clicked blank desktop, which is why it looked like nothing happened. Config was restored to `mock:false` and `maxSteps:50`; real action now uses the configured Fireworks/cc-switch provider key (no DeepSeek official key required). `Ctrl+Alt+V` now toggles voice listening. Still pending: a live cloud vision task (needs API key), tray-menu mouse clicks, overlay capture diff, 150%/100% DPI live runs and Windows 11/macOS passes. Details: `docs/operator-control.md`.

Evidence and commands are in `docs/operator-control.md` and `docs/windows-helper.md`; tick `openspec/changes/windows-phase2-operator-control/tasks.md` only after the remaining live smoke items (including UIA on common apps, overlay diff, 150% DPI, voice opt-in) are recorded there.

## 9. Maintenance

- JS changes: run `npm test` (all suites; includes operator, bridge, CLI, UI, UIA, platform, shell, voice).
- Helper changes: republish and copy `helper.exe`, then `npm test`.
- When closing an open task: update the checkbox in the relevant `openspec/changes/*/tasks.md` and record evidence in `docs/windows-helper.md` or `docs/operator-control.md`.
- Update this SOP whenever startup commands, tray/settings/hotkey behavior, capabilities or known gaps change.
