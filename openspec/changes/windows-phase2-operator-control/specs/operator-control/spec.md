# Spec Delta

## Purpose

Operator control lets a person or an external harness start, steer, stop, and inspect desktop automation runs through one shared control contract, without depending on voice input.

## ADDED Requirements

### Requirement: Start accepts an explicit goal with clean context
When the operator is idle, the system SHALL start a new run from an explicit goal supplied by the UI, hotkey bar, or harness. The system SHALL reset the prior goal, interjections, action history, and screenshot history so earlier runs do not leak into the new task.

#### Scenario: Explicit goal starts a clean run
- **WHEN** the operator is idle and a caller starts a run with goal "open Calculator and add 2 plus 2"
- **THEN** one run starts with that goal and its context contains no goal, interjection, action, or screenshot from an earlier run

### Requirement: Start rejects concurrent runs
The system SHALL reject any start request that arrives while a run is active and SHALL leave the active run unchanged.

#### Scenario: Busy start is rejected
- **WHEN** a run is active and any channel sends another start request
- **THEN** the system returns a busy error and the active run continues unchanged

### Requirement: Missing goal uses the configured prompt
When a start request has no goal, the system SHALL use the configured `taskPrompt` when it is non-empty, and SHALL report an error when neither a goal nor `taskPrompt` exists.

#### Scenario: Empty goal falls back to taskPrompt
- **WHEN** the operator is idle, a start request has no goal, and `taskPrompt` is "open Notepad"
- **THEN** the run starts with "open Notepad" as its goal

### Requirement: Running task accepts interjections
While a run is active, the system SHALL add non-empty text from the UI, hotkey bar, or harness to the active run's user instructions with the same priority as the original goal, and SHALL reject empty text.

#### Scenario: Interjection reaches the active run
- **WHEN** a run is active and the operator submits "use the File menu instead"
- **THEN** the system records the text as an interjection and includes it in the active run's user instructions

#### Scenario: Empty interjection is rejected
- **WHEN** a caller submits only whitespace as an interjection
- **THEN** the system returns an error and leaves the run unchanged

### Requirement: Stop aborts the active run and is idempotent
The system SHALL stop the active run when any stop channel is used, SHALL abort pending model or helper calls where possible, and SHALL treat stop on an idle operator as a successful no-op.

#### Scenario: Stop active run
- **WHEN** a run is active and the stop hotkey, UI, or harness sends stop
- **THEN** the run ends with a stopped status and no further actions execute

#### Scenario: Stop while idle
- **WHEN** no run is active and a stop request arrives
- **THEN** the system returns success and stays idle

### Requirement: Status reports run state and final outcome
The system SHALL expose a status snapshot with the operator state, active flag, step, maximum steps, status message, final message, completion flag, run identifier, and run log path. The UI and harness SHALL read the same snapshot at any time.

#### Scenario: Status after completion
- **WHEN** a run ends with a final message
- **THEN** the next status snapshot reports inactive, the final message, the completion flag, the step count, and the log path

#### Scenario: Status during a run
- **WHEN** a caller reads status while the agent runs step 3 of 50
- **THEN** the snapshot reports active with step 3 and max steps 50

### Requirement: Global hotkeys open the bar and stop runs
The system SHALL register global hotkeys for opening the operator bar and stopping the active run. The bar hotkey SHALL open and focus the operator bar from any application; the stop hotkey SHALL stop the active run from any application.

#### Scenario: Hotkey opens operator bar
- **WHEN** the app is idle and the user presses the bar hotkey
- **THEN** the operator bar opens and receives keyboard focus

#### Scenario: Hotkey stops active run from another app
- **WHEN** a task runs while another application has keyboard focus
- **THEN** pressing the stop hotkey stops the run

### Requirement: Operator bar starts tasks and adds interjections
The operator bar SHALL start a run on Enter when idle and SHALL add an interjection on Enter while a run is active. The bar SHALL show the current state, step count, and final outcome.

#### Scenario: Enter starts a goal
- **WHEN** the operator bar is open, the operator is idle, and the user types "open Notepad" and presses Enter
- **THEN** the run starts with "open Notepad"

#### Scenario: Enter interjects during a run
- **WHEN** a run is active and the operator types "click Save" in the bar and presses Enter
- **THEN** the text is added as an interjection and the run continues

### Requirement: Hotkey conflicts are reported without disabling controls
If the operating system refuses hotkey registration, the system SHALL record and show a warning. The operator bar, tray menu, and harness SHALL remain usable.

#### Scenario: Registration failure is visible
- **WHEN** the operating system refuses registration of a configured hotkey
- **THEN** the app shows a warning and UI and harness controls still start and stop runs

### Requirement: Loopback harness bridge uses token auth and loopback binding
The system SHALL expose an HTTP bridge bound only to `127.0.0.1` with a per-launch bearer token required on every request. The bridge SHALL provide start, interject, stop, and status routes, and SHALL refuse any non-loopback bind address.

#### Scenario: Authenticated harness starts a run
- **WHEN** a harness sends an authenticated start request with a goal to the loopback bridge
- **THEN** the bridge starts a run through the shared control path and returns its state

#### Scenario: Unauthenticated request is rejected
- **WHEN** a bridge request has no bearer token or a wrong token
- **THEN** the bridge rejects it without changing run state

#### Scenario: Non-loopback binding is refused
- **WHEN** configuration requests a bind address other than `127.0.0.1`
- **THEN** the bridge refuses to start and reports the loopback-only constraint

### Requirement: Harness CLI drives runs and waits for outcomes
The system SHALL provide a CLI that discovers the loopback bridge from a user-scoped discovery file and supports start, interject, stop, status, and wait. The wait command SHALL return the run's final outcome, message, completion flag, step count, and log path when the run ends.

#### Scenario: CLI wait returns final outcome
- **WHEN** a caller runs the CLI wait command while a run is active
- **THEN** the CLI exits after the run ends with its final outcome, message, completion flag, step count, and log path

### Requirement: Windows voice input is opt-in
On Windows, the system SHALL start with voice input disabled unless the user explicitly enables voice or sets a voice-enabling environment override. Voice settings and existing cloud and local SenseVoice engines SHALL remain available but optional.

#### Scenario: Startup without voice configuration
- **WHEN** the app starts on Windows with default settings
- **THEN** the app does not start the voice worker and hotkey, bar, tray, and harness controls work normally

#### Scenario: User enables voice explicitly
- **WHEN** the user enables voice in settings on Windows
- **THEN** the app attempts the configured voice path and reports model or permission problems without blocking other controls

### Requirement: Tray exposes operator controls
On Windows, the system SHALL load a Windows icon file for the tray and SHALL expose menu entries to open the operator bar, open settings, check permissions, and quit. If no icon loads, the tray SHALL keep its menu and fallback label.

#### Scenario: Tray menu opens operator bar
- **WHEN** the app runs on Windows and the user opens the tray menu
- **THEN** the menu includes an entry that opens the operator bar

#### Scenario: Missing icon fallback
- **WHEN** no icon file loads on Windows
- **THEN** the tray still exposes its menu and fallback label
