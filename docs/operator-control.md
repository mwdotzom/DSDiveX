# Operator control (Phase 2)

> ## ⚠️ CALLING-SIDE PRESCRIPTIONS — READ BEFORE DRIVING
> Full version: [`AGENTS.md`](../AGENTS.md) and `SOP.md`; `node scripts/ctl.mjs --help` prints the same rules.
> - **No DeepSeek official key required**: this checkout uses the configured OpenAI-compatible provider key (on this machine the Pi/cc-switch `providers.fireworks` key; `baseUrl` `https://api.fireworks.ai/inference/v1`; model `accounts/fireworks/routers/deepseek-v4p1-flash-1214-flex`). Never print/log/commit the key; check `ctl status --json` for `hasApiKey:true`.
> - **Persistent app path**: one running app, `ctl helper`/`ctl sequence`/`/v1/helper`, `@macro.json` batches, wait receipts instead of fixed sleeps; prefer `ctl start --wait` for real tasks and inspect JSON `completed`/`state`/`result` (exit 0 only means idle).
> - **Caller discipline**: low/off thinking for mechanical steps, batched calls, log/pixel checks instead of per-click vision; voice is wake-word gated (`Ctrl+Alt+V` mic, `Ctrl+Alt+M` arm, `Ctrl+Alt+Esc` stop); provider keys do not cover DeepSeek cloud ASR (`/v1/tools/asr`), keep local `sensevoice`.

Phase 2 makes DSDiveX controllable without voice from both the Electron UI and a script/LLM harness. All entry points share one run owner (`lib/operator-control.js`), one run state, and one busy guard. Voice remains optional and is off by default on Windows.

## Shared run semantics

- **Start**: an explicit goal is required. The operator bar sends its goal field; the harness sends `{"goal":"..."}`; `run:start` in Settings and `DSD_AUTOSTART` fall back to the configured `taskPrompt`. Empty goals are rejected (`empty_goal`).
- **Clean reset**: every new run clears the previous history, user messages, interjections, action history, screenshots, goal override, status and run-log path before applying the new goal. Previous runs cannot leak into a new one.
- **Busy guard**: only one run at a time. A second start while active returns `busy` (HTTP 409, CLI non-zero, IPC `{ok:false, code:'busy'}`).
- **Interject**: text added while a run is active joins the same-priority interjection queue; latest user intent wins. Interjecting while idle returns `not_running` from the harness/bar (voice/text `submit` starts a new run instead).
- **Stop**: idempotent. Aborts the current model request and pending helper work; stopping an idle app returns `{ok:true, already_idle:true}`. Double-Esc also calls the same stop path.
- **Status snapshot**: `{ok, active, running, runId, goal, state, step, maxSteps, message, finalMessage, result, error, completed, logPath, startedAt, endedAt, interjections, lastRun}`.

## Windows operator bar

- Global hotkey **`Ctrl+Alt+Space`** opens/focuses the operator bar (`CommandOrControl+Alt+Space` in config); **`Ctrl+Alt+Esc`** stops the active run (`CommandOrControl+Alt+Esc`); **`Ctrl+Alt+V`** toggles voice listening (`CommandOrControl+Alt+V`) and stops the voice worker immediately when disabled; **`Ctrl+Alt+M`** arms the next utterance for 15 seconds without a wake word (`CommandOrControl+Alt+M`, `hotkeyVoiceArm`). Double-Esc remains as fallback for the active run. If a hotkey registration fails (usually another app owns the combination), the failure is logged and shown as a warning in runtime status; the app keeps running and the tray/bar remain usable.
- The operator bar shows a mic badge (`麦克风 开` / `麦克风 关` / `已武装` / `启动中` / `错`) and the tray menu shows `麦克风：开/关 · 点击切换语音监听` plus `武装下一次语音`. `/v1/status` and `ctl status` include `voice: { state, running, gate, armed, message }`.
- The bar (`src/operator.html`) is a small frameless always-on-top window created once and reused. It is not a task console; it is a compact status strip + goal/interject inputs.
  - **Enter** in the goal field: when idle, starts the trimmed goal and hands focus back to the previous window; when running, sends the current text as an interjection. **Ctrl+Enter** does the same.
  - **Enter** in the interject field sends an interjection.
  - **Stop** calls the shared idempotent stop. **×** hides the bar; **Esc** hides it.
  - Shows state, step count, current goal, result/error and recent interjections, with visible focus outlines and labels.
- Tray menu: **打开操作栏…**, **停止当前运行**, **打开设置…**, **权限检查…**, **退出**. The tray loads `build/DSDiveX.ico` (now present) before the icon/png/text fallbacks; clicking the tray icon opens the operator bar.
- Single-instance lock: a second app launch focuses the bar of the existing instance instead of starting a second operator/bridge.

## Loopback harness bridge

- Listens on **`127.0.0.1` only** (any other host is rejected); default port is OS-assigned (`controlPort: 0` in config; set a fixed port if desired). If a configured port is busy, the bridge falls back to an ephemeral port unless strict mode is requested.
- Every request requires `Authorization: Bearer <token>`. The token is 48 hex characters generated at startup; it is never logged. Unauthenticated requests return `401 {"ok":false,"error":"unauthorized"}`.
- Discovery file: `%APPDATA%\dsdivex-mac\control.json` on Windows (`~/Library/Application Support/dsdivex-mac/control.json` on macOS). It is written atomically with `{version, host, port, token, pid, startedAt, url}` and removed on clean quit when it still belongs to this process. It contains the bearer token, so keep it private.
- Routes:
  - `GET /v1/status` → status snapshot (HTTP 200).
  - `POST /v1/start` `{"goal":"..."}` → `200` started; `400` empty/invalid goal; `409` busy/active; `500` other failure.
  - `POST /v1/interject` `{"text":"..."}` → `200` accepted; `400` empty text; `409` not running.
  - `POST /v1/stop` `{}` → `200` idempotent stop.
  - `POST /v1/helper` `<helper command JSON>` → forwards to the app's already-running native helper (`200` with the helper response, including helper-level `{ok:false,...}`). Caller-supplied `id` is stripped and the bridge assigns the request id. Allowlisted commands: `click`, `drag`, `scroll`, `type`, `key`, `win`, `open_app`, `dock`, `info`, `sysinfo`, `quickstate`, `status`, `perms`, `capture`, `axtree`, `axact`, `activate`, `affinity`, `sequence`. Unknown/unsafe commands return `400 {ok:false,error:"unsupported_helper_command"}`; missing body/cmd returns `400 bad_request`; no helper attached returns `503 {ok:false,error:"helper_unavailable"}`; a helper send failure returns `502 {ok:false,error:"helper_error",message}`.
  - Unknown route `404`, wrong method `405`, malformed/oversized body `400`/`413`; all responses are JSON with `Cache-Control: no-store`.

### Persistent helper + `sequence`

External workers no longer need to spawn `native/helper.exe` per click. Keep one DSDiveX app running and POST helper commands through `/v1/helper` (or `scripts/ctl.mjs helper`). The app's existing helper process handles the request, so per-click Node/helper startup and duplicate focus calls disappear.

`sequence` runs ordered helper steps in one request:

```json
{"cmd":"sequence","steps":[
  {"cmd":"win","action":"focus","owner_contains":"WOTB"},
  {"cmd":"click","x":512,"y":640,"wait":{"max_ms":400,"stable_ms":70,"nochange_ms":200}},
  {"cmd":"capture","fast":true}
]}
```

- Steps run sequentially in the helper task. Each step is a normal helper command (`click`, `key`, `type`, `win`, `capture`, `axtree`, `axact`, etc.) and may carry its own `wait` receipt spec, so focus/click/event-wait/capture happen in one round trip.
- `sleep` is accepted only as an explicit compatibility step (`{"cmd":"sleep","ms":N}`, clamped 0–10000 ms); fixed sleeps are not added automatically. Prefer `wait` receipts or caller-side log/state waits.
- Nested `sequence`, `quit`, and unknown step commands are rejected. Default is fail-fast: a failed step stops the sequence and returns `{ok:false,error:"step_failed",failed_index,results,total_ms}`. `continue_on_error:true` continues and returns `ok:true` with all results.
- Every step result includes `step_ms`; the response includes `count`, `results`, `total_ms`, and `continue_on_error`.
- `capture` accepts `fast:true` (implies `no_rulers` + `no_snapshot`), `no_rulers:true`, `no_snapshot:true`, and `quality` 1–100; default capture behavior is unchanged.

## CLI (`scripts/ctl.mjs`, `npm run ctl`)

Dependency-free Node 18+ ESM CLI. Discovery order: `DSD_CONTROL_FILE` → `DSD_CONTROL_URL` + `DSD_CONTROL_TOKEN` → platform default discovery path.

```powershell
# with the app running (tray/bridge started)
node scripts/ctl.mjs start "打开记事本并输入 hello" --json
node scripts/ctl.mjs status --json
node scripts/ctl.mjs interject "改用文件菜单" --json
node scripts/ctl.mjs wait --timeout 600 --json
node scripts/ctl.mjs stop --json
node scripts/ctl.mjs start "打开记事本并输入 hello" --wait --timeout 120

# persistent helper over the app bridge (no helper.exe spawn per call)
node scripts/ctl.mjs helper '{"cmd":"capture","fast":true}' --json
node scripts/ctl.mjs sequence '[{"cmd":"win","action":"focus","owner_contains":"Notepad"},{"cmd":"click","x":100,"y":100,"wait":{"max_ms":400,"stable_ms":70,"nochange_ms":200}}]' --json
node scripts/ctl.mjs sequence @macro.json --json
```

- `helper` takes one JSON object with a `cmd`; `sequence` takes a JSON step array or a `{"steps":[...]}` object. Use `-` to read JSON from stdin or `@path` to read a file (a deterministic macro file).
- `--timeout` is in **seconds** (default 600; `helper`/`sequence` default 60).
- `wait` polls `GET /v1/status` every 300 ms until active is false. Exit codes while waiting: `0` completed/done, `1` error/failed, `2` stopped or timeout. CLI usage/connection/auth failures exit non-zero with an actionable message.
- `--json` prints exactly one JSON document for machine callers; default output is concise human-readable text.

## Voice opt-in on Windows

- On Windows, voice starts **disabled** by default. Existing configs migrate once behind `voiceOptInMigratedWin` (`voiceEnabled` becomes `false` and the flag is persisted); explicit later enablement is preserved.
- Enable by checking **启用持续语音监听** in Settings → 语音识别（ASR）与热词 → Save, or temporarily with `DSD_VOICE=1`. `DSD_NO_VOICE` still forces voice off and wins over `DSD_VOICE=1`.
- Voice is gated by default (`voiceGate: "wake"`, `voiceWakeWords: "小D,DSD,迪艾斯迪"`): a transcript is submitted only when it starts with a wake word (the wake word is stripped) or when one utterance is armed with `Ctrl+Alt+M`/tray. Casual speech is logged and shown as `未唤醒，已忽略` without starting a run or interjecting. Set `voiceGate: "open"` in Settings/config to restore open continuous submission.
- When voice is off the app does not spawn the voice worker or require model files. Enabling voice later uses the existing cloud DeepSeek ASR or local SenseVoice ONNX paths; model/permission errors are reported in voice status and never block start, hotkeys, tray, or the harness bridge. No model download or MLX work is added.

## Windows UI Automation (Phase 2 addition)

The Windows helper exposes a minimal UI Automation layer for the foreground window so the model can identify controls by role/name/value instead of only guessing screenshot coordinates. The agent still keeps screenshot/window tools as the fallback for sparse or inaccessible trees (browsers, Electron content, games, canvas apps, elevated windows).

See `docs/windows-helper.md` for the `axtree`/`axact` command contract and verified smoke details.

## Live smoke results (Windows, 2026-12-24)

Environment: Windows 10.0.19041, 2560×1440 at 125% scaling, elevated shell, mock agent mode, voice disabled (`voiceEnabled:false`, `voiceOptInMigratedWin:true`).

Verified against the running Electron app and built helper:

- **Operator bar hotkey + start**: `Ctrl+Alt+Space` opened the bar while another app owned the foreground; the bar accepted `bar fast smoke` and Enter started a mock run with log source `收到任务目标(operator)`; the run completed both steps.
- **Bar interject**: while a mock run was active, focusing the bar and submitting `bar interjection live` logged `收到插话(operator)` and appeared in `status.interjections`.
- **Stop hotkey**: `Ctrl+Alt+Esc` during a mock run produced log `收到停止请求(hotkey)`, `state:"stopped"`, step 1, and message `已由用户终止。`.
- **CLI/harness**: `scripts/ctl.mjs start/status/interject` drove the same run owner; interject returned `{ok:true,count:1}` and persisted in `status.interjections` and the run log.
- **Bridge auth**: unauthenticated and wrong-token `GET /v1/status` both returned `401 {"ok":false,"error":"unauthorized"}`.
- **Voice opt-in default**: config stayed `voiceEnabled:false` and no `voice_worker` Python process was spawned.
- **Tray icon asset**: `build/DSDiveX.ico` is a valid 4-image PNG ICO (16/32/128/256 px, 32-bit); tray candidate and wiring tests pass.
- **UI Automation**: live Notepad/Calculator/WinForms results are recorded in `docs/windows-helper.md`; helper UIA tests pass.
- **Persistent helper + sequence live smoke (2026-12-25)**: with the app running and `DSD_NO_VOICE=1`, unauthenticated `POST /v1/helper` returned `401 unauthorized`; `{"cmd":"quit"}` returned `400 unsupported_helper_command`; `ctl helper '{"cmd":"capture","fast":true}' --json` returned 1920×1080 JPEG (~287 KB) without `app_snapshot`, wall time 952 ms first call then 379–407 ms warm (native `total_ms` 672 first then 125–141 ms). A fresh Node+`helper.exe` spawn per fast capture took 1513–1555 ms wall (native `total_ms` 750–782 ms). `ctl sequence '[win list+wait, sleep 5, capture fast, status]'` returned ordered results with `step_ms` [860,15,125,0] cold then [141,15,125,0]/[296,16,109,0] warm (wall 1303/558/711 ms). Fail-fast on missing focus window returned exit 1 with `{ok:false,error:"step_failed",failed_index:0}`. `npm test` is green at 100/100.

Test-host note: a fullscreen game (`TyrClient-Win64-Shipping`) continuously reclaimed foreground on this machine, so bar input was delivered immediately after focus and tray-menu mouse clicks were not automated. The hotkey/window/control path itself worked.

Not verified in this pass (remaining gaps): tray-menu live clicks, live voice-triggered run, overlay-exclusion screenshot diff, 100%/150% DPI live clicks, Windows 11, and the macOS regression pass. The main-model endpoint is now configured to the Fireworks/cc-switch provider key (no DeepSeek official key) and live-verified against the app payload (streaming, thinking disabled, vision `detail:'original'`, usage stream).

**Local voice update (2026-12-24)**: this machine now has `voiceEnabled:true` and `asrProvider:"sensevoice"`, with the int8 SenseVoice model (~229 MB, SHA-256 verified) and Silero VAD under `models/` plus a repo `.venv`. Verified: 5.2 s Chinese WAV recognized as `开放时间早上9点至下午5点。` in 546 ms after a 2.2 s model load; live mic ready (`麦克风 (USB Condenser Microphone)`); Electron start smoke logged `SenseVoice-Small 已加载` and `语音监听已启动`; idle listening used ~368 MB RSS and ~2% of one core with no leftover worker after quit. A live spoken trigger was also recorded: `run-2026-12-24T15-41-46.json` has `source:"voice"` and transcript `得使劲抓虫了，我靠。`; it ran in mock mode with `maxSteps:2`, so it only simulated desktop clicks and looked like nothing happened. Config was restored to `mock:false` and `maxSteps:50`; the main model now uses the configured Fireworks/cc-switch provider key, baseUrl and model (no DeepSeek official key required), while local SenseVoice handles ASR. The worker forces UTF-8 JSON output regardless of Windows console code page, and `Ctrl+Alt+V` now toggles voice listening.

## Files

| Path | Role |
|---|---|
| `lib/operator-control.js` | shared run owner, clean reset, busy guard, interject, stop, status |
| `lib/control-bridge.js` | loopback HTTP bridge, bearer auth, discovery file |
| `scripts/ctl.mjs` | CLI harness |
| `src/operator.html` | operator bar renderer |
| `main.js`, `preload.js` | window, hotkeys, tray, IPC, bridge/voice wiring |
| `src/settings.html` | Windows voice opt-in checkbox |
| `build/DSDiveX.ico` | Windows tray icon |
| `native/windows/Ax.cs` | Windows UIA `axtree`/`axact` |
| `lib/platform.js`, `lib/agent.js` | capability-gated UIA prompt/context |
| `tests/operator-control.test.js`, `tests/control-bridge.test.js`, `tests/ctl.test.js`, `tests/operator-ui.test.js`, `tests/operator-integration.test.js`, `tests/agent-uia.test.js`, `tests/uia.test.js`, `tests/helper.test.js` | Phase 2 + persistent helper/sequence tests |

## Known limits

- Source-run only; no installer, signing, or packaged runtime.
- The bridge is loopback-only; do not expose it through a proxy or bind to a LAN address. `/v1/helper` only forwards allowlisted helper commands (no `quit`/arbitrary shell) and requires the same bearer token; it acts with the elevated privileges of the running app, so keep `control.json` private.
- The operator bar has no task history/log viewer; use `%APPDATA%\dsdivex-mac\runs\run-*.json` or the CLI `--json` status.
- UI Automation coverage depends on the target app exposing UIA controls; there is no OCR/model element detection and no background-window tree.
