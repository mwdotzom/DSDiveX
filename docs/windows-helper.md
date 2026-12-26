# Windows native helper

DSDiveX drives Windows desktops through a C# helper (`native/windows/`) that mirrors the macOS Swift helper's stdin/stdout JSON protocol. The first edition covers capture, input, window ops, app launch/inventory, wait receipts, prompt/hotwords, voice and shell fixes from source. Phase 2 adds a minimal UI Automation layer (`axtree`/`axact`) for foreground-window control names and semantic actions; Start search, Quick Settings, tiling, BitBlt fallback, packaging and signing remain deferred.

## Layout

| Path | Role |
|---|---|
| `native/windows/DsdHelper.csproj` | `net8.0-windows10.0.19041.0`, win-x64, single-file self-contained publish, `Vortice.Direct3D11` 3.6.2, WPF/UIAutomationClient via `UseWPF` |
| `native/windows/Program.cs` | Line-delimited JSON dispatcher with request `id` multiplexing, async events (`double_esc`), and ordered `sequence` step execution |
| `native/windows/Capture.cs` | Windows.Graphics.Capture (WGC) display grab, downscale, 0–1000 ruler, cursor marker, JPEG q=0.68; optional fast/no-overlay/no-snapshot capture; frame pool drops frames when idle and stops the capture session after 10 s without a grab |
| `native/windows/Input.cs` | `SendInput` mouse/keyboard, primary-modifier mapping to Control, clipboard paste+restore, low-level double-Esc hook |
| `native/windows/Win.cs` | Window inventory and focus/move/resize/minimize/restore/close/fill actions |
| `native/windows/Apps.cs` | Start Menu / AppsFolder app inventory, launch, foreground activation, quit |
| `native/windows/Watcher.cs` | Lazy frame-diff counter (samples only while a wait receipt is in flight; no idle polling), `SetWinEventHook` window counter, wait receipts (max 400 ms, stable 70 ms, nochange 200 ms) |
| `native/windows/Ax.cs` | Foreground-window UI Automation tree (`axtree`, max 75 nodes / depth 9, refs `e1..`) and semantic actions (`axact`: `press`, `set`, `focus`) |
| `native/windows/Native.cs`, `Util.cs` | P/Invoke declarations, WinRT activation helpers, JSON helpers |
| `lib/platform.js` | Per-OS rules, capability flags, helper path/build hint, DIP↔physical conversion |
| `tests/helper.test.js` | Spawns the built helper and checks protocol, info/capabilities, capture contract/fast mode, sequence validation/timings, windows, apps, wait receipt |
| `tests/uia.test.js` | Spawns the built helper and checks `axtree` shape/limits and `axact` action/stale-ref behavior |

## Build and run

```powershell
# from repo root
dotnet publish native/windows/DsdHelper.csproj -c Release -o native/windows/bin
copy native\windows\bin\helper.exe native\helper.exe    # or set DSD_HELPER_PATH
npm install
npm start
```

`helper.exe` is gitignored; `npm start` fails with an actionable path/build hint when `native/helper.exe` is missing. The self-contained publish is ~170 MB because it bundles the .NET runtime; a framework-dependent build is possible by changing `SelfContained` in the csproj.

## Verified on this machine

Environment: Windows 10.0.19041 (2004), 2560×1440 display at 125% scaling, elevated shell, .NET SDK 8, Electron 38.8.6.

- `node --test`: all suites pass (platform, helper contract, UIA, Phase 2 operator control/bridge/CLI/bar, shell, voice). The helper suites spawn the real `helper.exe`.
- `front` + `win focus` foreground check (live, 2026-12-26): `{"cmd":"front"}` returned `{ok, front:{pid,name,bundle}, hwnd, title, ts_ms}` in 0.4–1.2 ms warm vs `quickstate` 246–264 ms; `win focus` returns both `active` and `front` (0.3–0.8 ms warm when the target is already foreground, 37.7 ms cold activation). `scripts/dsd_bridge.py` measured 4.1 ms `status`, 140 ms warm fast capture and 172 ms `win focus`+`quickstate` sequence vs 187 ms / 345 ms / 570 ms through separate `node scripts/ctl.mjs helper` processes.
- Protocol: interleaved requests resolve by `id`; capabilities report `platform: windows`, implemented families (`capture`, `input`, `type`, `key`, `windows`, `apps`) and tool metadata; `perms` reports `{ax:false, screen:true, listen:false, mic:true, elevated:true}`.
- Capture: WGC returns `full_px` 2560×1440, `desktop_dim`/`canvas_dim` 1920×1080, JPEG payload ~155–287 KB depending on options/content; default ruler and cursor marker present, visually verified by a vision check. Warm median (20 iterations after 5 warmups, no mouse movement): default `total_ms` 382.5 ms / `capture_ms` 16 ms; fast `total_ms` 125 ms / `capture_ms` 7.5 ms (~67% reduction; `QuickState()` is the main default cost). First capture after app/helper startup is colder (~0.55–0.67 s capture, ~0.75–1.0 s total). After 10 s idle the WGC frame pool/session stop automatically; the next capture restarts them with the device/staging texture kept warm (~109–112 ms fast capture, ~31 ms capture phase), then returns to ~0% helper CPU.
- Idle cost (2026-12-26 validation): fresh helper reports `frame_ready:false` and uses 0.00% of a core (no frame polling). The WGC `FrameArrived` handler drops frames without copying unless a `Grab` is pending; during the 10 s post-capture grace period it costs ~4.7% of one core, then `StopSessionLocked()` disposes the frame pool/session and CPU returns to 0.00% (all Electron processes also 0.00% while DSDiveX is idle with no glow window).
- Fast capture flags (live helper + tests): `fast:true` omits `app_snapshot` and overlays, keeps `desktop_b64`/`desktop_bytes`/`desktop_dim`/`canvas_dim`/`full_px`/`mouse_px`/`capture_ms`/`total_ms`; `no_rulers:true` keeps `app_snapshot`; `no_snapshot:true` omits it; `quality` overrides q68. Default contract unchanged.
- Sequence (live helper + tests): `[win list+wait, sleep 5, capture fast, status]` returned ordered `results` with `step_ms` [860,15,125,0] cold and [141,15,125,0] / [296,16,109,0] warm, native `total_ms` 1000/281/421. Fail-fast `win focus` missing app returned exit 1 `{ok:false,error:"step_failed",failed_index:0,count:1}`; nested/unknown/quit commands rejected. Through the live app bridge (`/v1/helper`), persistent-helper fast capture wall time was ~379–407 ms warm after a 952 ms first call, versus ~1513–1555 ms for spawning a fresh Node+helper process per capture (direct helper cold capture `total_ms` 750–782 ms, `capture_ms` 609–625 ms).
- Watcher: `frame_seq` and `ws_seq` advance when Notepad is opened/focused/moved (change observed within ~7 ms after the move response; helper's move call itself settles 120 ms). `frame_seq` is advanced lazily from an 8x8 luminance diff sampled only inside `BeginWait`/`WaitForChange` (wait receipts); commands without `wait` never sample the screen and `DSD_NO_WATCH=1` still disables the hooks thread. No `CAPTUREBLT` on the lazy sampler (layered overlays do not create false visual changes).
- Wait receipt: bounded and typed (`confirmed` / `no_change` / `animating`), early stable/nochange returns, maximum 400 ms; tests/helper.test.js asserts a fresh helper has `frame_ready:false` and that a wait receipt samples on demand (`frame_ready:true`).
- Windows: `win list` shape includes `id`, app, title, normalized bounds; focus/move/resize/fill/minimize/restore/close verified on Notepad and an Electron window. Action requests use `wid` for the window id, not `id` (the protocol reserves `id` for request multiplexing).
- Apps: inventory lists classic `.lnk` and packaged entries; unknown launch returns `app_not_found`; `dock quit Notepad` closes the window and terminates the process.
- Input: clicks, drag, scroll, key combos, and Chinese text via clipboard paste with clipboard restore verified against Notepad/Electron; primary modifier maps to Control.
- Double-Esc: with Notepad focused, a single Esc produced no event; two Esc presses 120 ms apart emitted `{"event":"double_esc"}` without swallowing the key.
- Electron source run: `DSD_DIAG=1 DSD_NO_VOICE=1 npm start` starts cleanly (tray, settings, permissions window, temp startup error log, config save); a mock task completes with helper capture/click/wait; exit is clean.
- UI Automation (live, 2026-12-24): Notepad tree returned 24 lines (`Window`, `Document "Text Editor"`, menu items, status bar, title-bar buttons) in ~330–780 ms with normalized bounds and action lists; `axact` `focus` on the editor succeeded; `press` on `MenuItem "File"` returned `method:"expand"` plus a bounded wait receipt; `set` on a read-only status edit returned `read_only`. Calculator returned 63 lines including number-pad buttons; pressing `7`, `+`, `2`, `=` via Invoke updated the tree to `Text "Display is 9"`. A WinForms test dialog exposed `Edit "Name" val="Ada"` and `Button "Save"`; `set` changed the value, `press` changed the window title to `Saved:Grace`, and `focus` succeeded. Unknown refs returned `stale_ref`, unsupported actions returned `unsupported_action`, and the helper stayed responsive (`tests/uia.test.js`, 4/4).

### Sequence and fast-capture contract

- `front` request: `{"cmd":"front"}` → `{ok, front:{pid,name,bundle}, hwnd, title, ts_ms}` via `GetForegroundWindow` + cached process name, no window/process enumeration; also allowed as a `sequence` step. `win` `focus`/`activate` responses include `active` and `front`.
- `sequence` request: `{"cmd":"sequence","steps":[...],"continue_on_error":false}`. `steps` is 1–64 normal helper command objects (`click`, `key`, `type`, `win`, `front`, `capture`, `axtree`, `axact`, etc.), each optionally with its own `wait` receipt spec. Steps run sequentially and return `step_ms` per result; response includes `count`, `results`, `total_ms`, `continue_on_error`.
- `sequence` rejects nested `sequence`, `quit`, unknown commands, and invalid steps. Fail-fast by default (`ok:false`, `error:"step_failed"`, `failed_index`, partial `results`); `continue_on_error:true` runs all steps and returns `ok:true`.
- Explicit `sleep` step: `{"cmd":"sleep","ms":N}`, clamped 0–10000 ms. It is compatibility-only; prefer per-step wait receipts or caller-side event checks.
- Fast capture flags: `fast:true` implies `no_rulers:true` and `no_snapshot:true`; `no_rulers` skips ruler/cursor overlays; `no_snapshot` skips `Win.QuickState()` and omits `app_snapshot`; `quality` 1–100 overrides JPEG q68. Default capture shape is unchanged, and raw capture (`DSD_CAPTURE_RAW=1`) remains available.
- Verified by `tests/helper.test.js` against the built helper: ordered sequence with waits/timings, nested/unknown command rejection, fail-fast and continue-on-error behavior, and fast/no-ruler/no-snapshot capture fields.

### UI Automation contract

- `axtree` starts at `GetForegroundWindow()`, excludes the helper process and its parent Electron process, walks the control view up to 75 emitted nodes and depth 9, and returns `{ok, app, pid, title, lines}`. On inaccessible/elevated/protected windows it returns success with an empty or partial `lines` list instead of failing the command loop.
- Line format: `eN Role "Name" [val="..."] @x,y,w,h [disabled] [focused] [press,set,focus]`. Bounds are normalized 0–1000 against the primary screen and match screenshot coordinates. Roles strip the `ControlType.` prefix; names fall back to AutomationId; values are present when a non-empty ValuePattern value exists; names/values are truncated and escaped.
- Supported actions: `press` (tries Invoke, Toggle, SelectionItem, ExpandCollapse, then LegacyIAccessible default action), `set` (ValuePattern.SetValue, rejects read-only/non-value controls), `focus` (SetFocus). Errors return structured `{ok:false,error}` (`stale_ref`, `unsupported_action`, `read_only`, `action_failed`, `focus_failed`) without terminating the helper.
- Refs are cached in the helper process and cleared by each new `axtree`; an `axact` referencing a ref not in the latest tree returns `stale_ref`. Successful actions attach the same bounded wait receipt as input commands when `wait` is supplied.
- Limits: browsers, Electron content, games and canvas apps may expose sparse or empty trees; there is no background-window tree, no OCR/model element detection, and elevated windows cannot be automated from a non-elevated helper. UIA calls have no explicit managed per-call timeout beyond the JS send timeouts and node/depth caps. LegacyIAccessible fallback resolves the COM element via its native window handle, so legacy-only controls without an HWND may return `unsupported_action` (HWND-backed Notepad Document/StatusBar controls work).

## Not yet verified / follow-ups

- **Windows 11 and 150% DPI smoke**: the pass above ran on Windows 10 build 19041 at 125%. 100%/125%/150% DIP↔physical conversion is unit-tested; a live 150% run and a Windows 11 pass remain (task 11.2).
- **Live voice-triggered task**: local voice was later enabled on this machine with SenseVoice int8 and Silero VAD: the worker opened the USB Condenser Microphone, decoded a 5.2 s Chinese WAV in 546 ms, and the Electron smoke logged model load + `语音监听已启动` (see `SOP.md`). A human spoken utterance starting/interjecting a live task was still not exercised; local `sensevoice` is configured (cloud DeepSeek ASR is not used with the provider-only key).
- **Live cloud vision task**: the main model is now configured with the Fireworks/cc-switch provider key (`baseUrl` `https://api.fireworks.ai/inference/v1`, model `accounts/fireworks/routers/deepseek-v4p1-flash-1214-flex`); the app payload shape was live-verified directly against the endpoint (streaming, `thinking:{type:'disabled'}`, vision `detail:'original'`, `stream_options.include_usage`) through bridge `capture {fast:true}` + Fireworks (`200 text/event-stream`, usage 1003/14). A live app run via `scripts/ctl.mjs start ... --wait --json` completed step 1 with `completed:true`, no tool actions, `ttft_s` 2.363, `request_total_s` 3.335, usage 5597/2 (run log `run-2026-12-25T16-53-54.json`).
- **Overlay exclusion**: `setContentProtection(true)` is wired for the glow, annotation and indicator windows, and the helper exposes an `affinity` command using `SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE)`; a screenshot with an overlay visible was not separately diffed (task 3.2).
- **macOS regression pass**: cannot run on this host. The darwin exec-rules golden fixture still passes in unit tests, but the Swift helper edits (`platform`, `capabilities`, `scale_factor`) were not compiled here (task 11.3).
- **UI Automation breadth**: Notepad, Calculator, and a WinForms dialog were exercised live; browser/Electron/DPI-150% UIA checks remain to be recorded. Sparse-tree fallback is prompt-level and unit-tested via `tests/agent-uia.test.js` and `tests/platform.test.js`.
- **Remaining deferred items**: Start search, Quick Settings, tiling/arrange, BitBlt fallback, raw capture, installer/packaging, signing, bundled model, Windows CI, full DPI matrix.
