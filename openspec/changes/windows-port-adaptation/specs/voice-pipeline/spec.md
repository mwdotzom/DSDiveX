# Spec Delta

## Purpose

Defines always-on voice input from microphone to transcript: endpointing, local and cloud speech recognition, model verification, hotword context, and process lifecycle on each supported platform.

## ADDED Requirements

### Requirement: Endpointing and utterance capture

The voice worker SHALL capture 16 kHz mono audio and SHALL start an utterance after two consecutive voiced frames above the trigger probability and the noise gate. The worker SHALL end an utterance after 300 ms of silence, SHALL keep 640 ms of pre-roll, SHALL keep 360 ms of tail after the last voiced frame, and SHALL cap an utterance at 15 seconds. Segments shorter than 160 ms of speech SHALL be discarded.

#### Scenario: Short phrase
- **WHEN** the user speaks a short phrase and then stops
- **THEN** the worker emits one finalized segment that includes the pre-roll and tail audio

#### Scenario: Continuous noise rejected
- **WHEN** the microphone picks up sound below the energy gate
- **THEN** no segment is emitted

#### Scenario: Overlong speech
- **WHEN** the user speaks without pause past 15 seconds
- **THEN** the worker ends the segment at the 15 second limit

### Requirement: ASR engine selection per platform

The system SHALL select an ASR engine among local MLX, local ONNX-based recognition, and cloud recognition. Local MLX SHALL be offered only where the MLX runtime is available, and the default engine SHALL be one that the current platform supports. When the selected engine cannot run on the current platform, startup SHALL fail with a message naming the unsupported engine and the supported alternatives.

#### Scenario: macOS default
- **WHEN** the app starts on macOS arm64 with the MLX model present
- **THEN** the local MLX engine loads and reports its measured context budget

#### Scenario: Windows default
- **WHEN** the app starts on Windows
- **THEN** it selects the local ONNX engine when its model files exist, otherwise the cloud provider, and never attempts to load the MLX runtime

#### Scenario: Unsupported engine requested
- **WHEN** the configuration names the MLX engine on Windows
- **THEN** voice startup reports the unsupported engine and lists the local ONNX engine and cloud engine as options

### Requirement: Cloud recognition path

When the cloud provider is selected, the worker SHALL stop after endpointing and SHALL emit the utterance as a 16-bit PCM mono 16 kHz WAV. The main process SHALL upload that WAV to the configured ASR endpoint with the configured API key and SHALL emit the returned transcript as a final event. A missing API key SHALL produce an explicit error state instead of silent inactivity.

#### Scenario: Cloud transcript
- **WHEN** the cloud provider is selected and the user speaks
- **THEN** the worker emits one segment and the main process emits a final event with the returned text

#### Scenario: Cloud key missing
- **WHEN** the cloud provider is selected without an API key
- **THEN** voice reports an error state naming the missing key

### Requirement: Model file verification

Before starting the worker, the app SHALL verify that the files required by the selected engine exist under the model directory. The model directory SHALL resolve from an environment override, then the configured location, then the packaged location. When files are missing, the app SHALL name the directory and every missing file and SHALL keep voice stopped without crashing the app. The first edition SHALL read local model files from a folder and SHALL NOT require an installer bundle.

#### Scenario: Complete model directory
- **WHEN** the VAD model and the selected ASR model files exist
- **THEN** the worker starts and reports the loaded engine

#### Scenario: Missing model files
- **WHEN** one required model file is absent
- **THEN** the app broadcasts a message that lists the missing file and does not start the worker

### Requirement: Python runtime resolution

The app SHALL resolve the Python interpreter in this order: environment override, packaged runtime, project virtual environment, then system Python. The project virtual environment path SHALL match the platform layout, including the Windows scripts directory. When no interpreter exists, the app SHALL report a clear error and leave the agent usable without voice.

#### Scenario: Windows virtual environment
- **WHEN** the project contains a virtual environment created on Windows
- **THEN** the app finds the interpreter under the Windows scripts directory

#### Scenario: Folder model directory
- **WHEN** the local ONNX model folder is placed next to the repo or named by the model environment variable
- **THEN** the app resolves that directory and starts the worker

#### Scenario: No interpreter
- **WHEN** no candidate interpreter exists on the machine
- **THEN** voice reports a missing-runtime error and the app keeps running

### Requirement: Hotword context by platform

The hotword builder SHALL combine installed app names, developer terms, system terms, and user extras, deduplicated case-insensitively, in that priority order, with a limit of 180 entries. When the limit is exceeded, truncation SHALL drop the lowest priority group first and SHALL keep installed app names. System terms SHALL describe the current operating system's own vocabulary.

#### Scenario: Priority order
- **WHEN** the same term appears as an installed app and as a developer term
- **THEN** the term is added once and keeps the app-name spelling

#### Scenario: Truncation keeps apps
- **WHEN** the combined list exceeds 180 entries
- **THEN** installed app names stay and lower priority entries are dropped

#### Scenario: Windows system terms
- **WHEN** hotwords are built on Windows
- **THEN** the system terms name Windows UI elements and contain no macOS-only names

### Requirement: Worker lifecycle

The worker SHALL exit when its parent process disappears and SHALL handle termination requests gracefully on platforms with signal delivery. Voice SHALL restart automatically when ASR settings change. The queue SHALL drop new utterances when two are already pending.

#### Scenario: Parent exit
- **WHEN** the Electron main process exits
- **THEN** the worker process also exits and releases the microphone

#### Scenario: Backlog drop
- **WHEN** two utterances are queued for recognition and a third arrives
- **THEN** the third utterance is dropped and a dropped event is emitted

#### Scenario: Settings change
- **WHEN** the user changes the ASR provider or hotwords
- **THEN** the worker restarts with the new settings
