# Windows native helper (first edition)

DSDiveX drives Windows desktops through a C# helper (`native/windows/`) that mirrors the macOS Swift helper's stdin/stdout JSON protocol. It is part of the first-edition Windows port: capture, input, window ops, app launch/inventory, wait receipts, prompt/hotwords, voice and shell fixes run from source. UI Automation, Start search, Quick Settings, tiling, BitBlt fallback, packaging and signing are deferred.

## Layout

| Path | Role |
|---|---|
| `native/windows/DsdHelper.csproj` | `net8.0-windows10.0.19041.0`, win-x64, single-file self-contained publish, `Vortice.Direct3D11` 3.6.2 |
| `native/windows/Program.cs` | Line-delimited JSON dispatcher with request `id` multiplexing and async events (`double_esc`) |
| `native/windows/Capture.cs` | Windows.Graphics.Capture (WGC) display grab, downscale, 0–1000 ruler, cursor marker, JPEG q=0.68 |
| `native/windows/Input.cs` | `SendInput` mouse/keyboard, primary-modifier mapping to Control, clipboard paste+restore, low-level double-Esc hook |
| `native/windows/Win.cs` | Window inventory and focus/move/resize/minimize/restore/close/fill actions |
| `native/windows/Apps.cs` | Start Menu / AppsFolder app inventory, launch, foreground activation, quit |
| `native/windows/Watcher.cs` | Frame-diff counter, `SetWinEventHook` window counter, wait receipts (max 400 ms, stable 70 ms, nochange 200 ms) |
| `native/windows/Native.cs`, `Util.cs` | P/Invoke declarations, WinRT activation helpers, JSON helpers |
| `lib/platform.js` | Per-OS rules, capability flags, helper path/build hint, DIP↔physical conversion |
| `tests/helper.test.js` | Spawns the built helper and checks protocol, info/capabilities, capture contract, windows, apps, wait receipt |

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

- `node --test`: 37/37 pass (platform, helper contract, shell, voice). The helper contract suite spawns the real `helper.exe`.
- Protocol: interleaved requests resolve by `id`; capabilities report `platform: windows`, implemented families (`capture`, `input`, `type`, `key`, `windows`, `apps`) and tool metadata; `perms` reports `{ax:false, screen:true, listen:false, mic:true, elevated:true}`.
- Capture: WGC returns `full_px` 2560×1440, `desktop_dim`/`canvas_dim` 1920×1080, JPEG payload ~155–182 KB; ruler and cursor marker present, visually verified by a vision check; warm capture ~0.49 s, whole call ~0.75–0.86 s.
- Watcher: `frame_seq` and `ws_seq` advance when Notepad is opened/focused/moved (change observed within ~7 ms after the move response; helper's move call itself settles 120 ms).
- Wait receipt: bounded and typed (`confirmed` / `no_change` / `animating`), early stable/nochange returns, maximum 400 ms.
- Windows: `win list` shape includes `id`, app, title, normalized bounds; focus/move/resize/fill/minimize/restore/close verified on Notepad and an Electron window. Action requests use `wid` for the window id, not `id` (the protocol reserves `id` for request multiplexing).
- Apps: inventory lists classic `.lnk` and packaged entries; unknown launch returns `app_not_found`; `dock quit Notepad` closes the window and terminates the process.
- Input: clicks, drag, scroll, key combos, and Chinese text via clipboard paste with clipboard restore verified against Notepad/Electron; primary modifier maps to Control.
- Double-Esc: with Notepad focused, a single Esc produced no event; two Esc presses 120 ms apart emitted `{"event":"double_esc"}` without swallowing the key.
- Electron source run: `DSD_DIAG=1 DSD_NO_VOICE=1 npm start` starts cleanly (tray, settings, permissions window, temp startup error log, config save); a mock task completes with helper capture/click/wait; exit is clean.

## Not yet verified / follow-ups

- **Windows 11 and 150% DPI smoke**: the pass above ran on Windows 10 build 19041 at 125%. 100%/125%/150% DIP↔physical conversion is unit-tested; a live 150% run and a Windows 11 pass remain (task 11.2).
- **Live voice-triggered task**: no local SenseVoice model files, no microphone speech injection, and no cloud API key were used; the app was started with `DSD_NO_VOICE=1`. Voice Python resolution, provider migration, model manifests and the worker parent-exit watchdog are unit-tested; a live microphone task remains.
- **Live cloud vision task**: only the mock agent run was exercised; no live `deepseek-flash` call was made.
- **Overlay exclusion**: `setContentProtection(true)` is wired for the glow, annotation and indicator windows, and the helper exposes an `affinity` command using `SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE)`; a screenshot with an overlay visible was not separately diffed (task 3.2).
- **macOS regression pass**: cannot run on this host. The darwin exec-rules golden fixture still passes in unit tests, but the Swift helper edits (`platform`, `capabilities`, `scale_factor`) were not compiled here (task 11.3).
- **Deferred first-edition items**: UI Automation, Start search, Quick Settings, tiling/arrange, BitBlt fallback, raw capture, installer/packaging, signing, bundled model, Windows CI, full DPI matrix.
