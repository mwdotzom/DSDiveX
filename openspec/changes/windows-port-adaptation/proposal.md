# Proposal

## Why

DSDiveX ships only as a macOS arm64 build. Every desktop capability lives in a Swift helper, the default voice engine needs Apple Metal, and packaging, permissions, and prompt rules assume macOS. Windows users cannot run it at all, and there is no inventory of the work or its size.

## What Changes

First edition scope: the smallest set of adaptations that lets a Windows user start the app from source and complete real tasks by voice or prompt. Everything that is not required for that path is deferred.

- Introduce a platform-neutral desktop helper contract and a Windows backend covering only the essential families: capture, mouse and keyboard input, clipboard paste, window list and basic window operations, app inventory and launch, change counters, global stop key, permission status.
- Advertise helper capabilities in the handshake so the agent hides tools the backend does not implement (UI Automation tree, system search, system panel, tiling, arrange).
- Make the Electron shell platform-aware where macOS-only calls would otherwise fail: permission status, tray icon format, temp log path, config writes, chime playback.
- Make the voice pipeline runnable on Windows with the existing non-MLX local engine or the cloud provider, per-platform Python runtime resolution, and a per-engine model file check.
- Parameterize OS-specific behavior in the agent prompt and hotword glossary.
- Express the plan in agent workload volume (sessions, tool calls, changed lines, wall-clock, review time) instead of human person-days.

Deferred to a follow-up change: UI Automation control tree and actions, Start search entry, Quick Settings toggle, window tiling and arrange, BitBlt capture fallback, raw capture mode, installer and portable packaging, bundled ASR model, installer signing, Windows CI, DPI matrix and macOS CI parity.

Out of scope: macOS behavior changes beyond shared abstractions, Linux support, new agent capabilities, a local vision model.

## Capabilities

### New Capabilities

- `platform/desktop-helper`: platform-neutral desktop helper contract over the id-multiplexed JSON protocol, with one backend per OS, capability advertisement, and a Windows implementation of the essential families.
- `agent-runtime`: agent loop, OS-aware prompt rules, normalized coordinate mapping, context blocks, screenshot history, and tool availability driven by backend capabilities.
- `voice-pipeline`: microphone capture, VAD endpointing, ASR engine selection per platform (local MLX, local ONNX, cloud), hotwords, and model file verification.
- `app-shell`: Electron windows, tray, overlays, permission status, config and log paths, and running from source on Windows.

### Modified Capabilities

None. `openspec/specs/` is empty, so these capabilities establish the baseline.

## Impact

- `native/helper.swift` stays as the macOS backend; a new Windows backend and its build entry are added under `native/windows/`.
- `lib/native.js`, `lib/agent.js`, `lib/voice.js`, `lib/hotwords.js`, `lib/glowWindow.js`, `lib/annotationWindow.js`, `main.js`, `preload.js`, and `src/*.html` gain platform branches or platform-neutral interfaces, plus a new `lib/platform.js`.
- `voice/voice_worker.py` keeps the existing engines and gains Windows runtime resolution and process exit handling.
- Config keys, run log fields, and the tool DSL stay backwards compatible on macOS.
- The Windows first edition runs from source; `package.json` build scripts are left unchanged until packaging is scheduled.
