# Spec Delta

## Purpose

Defines the desktop capability layer the agent drives: a platform-neutral command protocol with one native backend per operating system, covering capture, input, UI automation, windows, apps, search, wait signals, and permissions.

## ADDED Requirements

### Requirement: Helper protocol contract

The desktop helper SHALL run as a long-lived child process that reads one JSON object per line on stdin and writes one JSON object per line on stdout. Each request carries an `id`, and the matching response SHALL echo that `id`. Requests MAY be answered out of order, and up to three requests SHALL be in flight at once. Unsolicited events SHALL carry an `event` field and no `id`. Every request SHALL time out instead of blocking the caller indefinitely.

#### Scenario: Parallel requests answer out of order
- **WHEN** the caller sends three requests with distinct ids without waiting for responses
- **THEN** each response carries the id of its request, and all three complete

#### Scenario: Stuck request times out
- **WHEN** the backend does not answer a request within its timeout
- **THEN** the caller receives a timeout error for that command and the helper stays usable

#### Scenario: Helper restart clears pending work
- **WHEN** the helper exits while requests are pending
- **THEN** every pending request fails with an error and the next request starts a fresh helper

### Requirement: Screen capture output

The helper SHALL capture the primary display and return a base64 JPEG with desktop size, full pixel size, mouse pixel position, and an app snapshot. The image SHALL be at most 1920 pixels wide and SHALL draw a 0-1000 ruler on the top and left edges plus a magnified pointer at the mouse position. Agent windows SHALL be excluded except the settings window.

#### Scenario: Default capture
- **WHEN** the agent requests a capture on the primary display
- **THEN** the helper returns a JPEG with ruler and pointer marker, and the response reports desktop and mouse pixel positions

#### Scenario: Agent overlays stay out of the frame
- **WHEN** the indicator, glow border, annotation, or HUD window is visible
- **THEN** the captured image does not contain those windows

### Requirement: Input injection

The helper SHALL inject left click, double click, right click, drag, vertical scroll, key presses, and text entry at logical desktop coordinates. Text entry SHALL use clipboard paste and SHALL restore the previous clipboard text unless restore is disabled. Each action response SHALL report whether the action was accepted, and SHALL report a permission error instead of silently doing nothing.

#### Scenario: Click at logical coordinates
- **WHEN** the caller sends a left click at logical desktop coordinates
- **THEN** the helper injects the click and returns an accepted result

#### Scenario: Paste restores clipboard
- **WHEN** the caller sends text entry with restore enabled
- **THEN** the helper pastes the text and restores the prior clipboard contents afterwards

#### Scenario: Missing permission
- **WHEN** the operating system denies input injection permission
- **THEN** the helper returns a permission error and no input is injected

### Requirement: Key combinations use platform modifiers

Key commands SHALL accept a portable modifier token for the primary shortcut modifier and SHALL map it to Command on macOS and Control on Windows. The helper SHALL emit the platform's native key events for modifier plus key combinations.

#### Scenario: Portable primary modifier shortcut
- **WHEN** the caller sends the primary modifier plus `a`
- **THEN** the helper sends Command+A on macOS and Control+A on Windows

### Requirement: Control tree availability

The helper SHALL report whether it implements a control tree. A backend without control tree support SHALL return an empty listing with an explicit marker when asked for the tree, and coordinate operation SHALL remain available. A backend that implements the tree SHALL return element references in the form `eN` with role, label, value, and state flags.

#### Scenario: Backend without control tree
- **WHEN** the caller requests the control tree from a backend that advertises no control tree capability
- **THEN** the response is successful with an empty listing and coordinate operation continues to work

#### Scenario: Control tree provided
- **WHEN** the caller requests the control tree from a backend that advertises it
- **THEN** the response lists controls with `eN` references and reports the app and window title

### Requirement: Window inventory and management

The helper SHALL list on-screen windows with identifiers, app name, title, bounds, and focus state. The helper SHALL support focusing, moving, resizing, minimizing, restoring, closing, and filling the visible screen area.

#### Scenario: List windows
- **WHEN** the caller requests the window list
- **THEN** every normal on-screen window appears with id, app, title, normalized bounds, and focus state

#### Scenario: Fill window without fullscreen
- **WHEN** the caller asks to fill a window
- **THEN** the window covers the visible work area and does not enter fullscreen mode

#### Scenario: Close by app name
- **WHEN** the caller closes a window by app name
- **THEN** the helper closes the focused or main window of that app and reports the outcome

#### Scenario: Unsupported window action
- **WHEN** the caller requests an action the backend does not implement, such as tiling on the first-edition Windows backend
- **THEN** the helper returns an explicit unsupported error

### Requirement: Application inventory and launch

The helper SHALL list installed applications and running applications, with a flag that separates regular windowed apps from background or menu-bar apps. The helper SHALL bring a requested app to the foreground, launching it when it is not running. Installed app names SHALL be independent of the operating system's bundle format.

#### Scenario: Launch an app by name
- **WHEN** the caller opens an app that is not running
- **THEN** the helper launches it, waits for it to appear, and brings it to the foreground

#### Scenario: Switch to a running app
- **WHEN** the caller activates a running app by name
- **THEN** that app becomes frontmost and the response reports success

#### Scenario: Unknown app name
- **WHEN** the caller opens a name that matches no installed or running app
- **THEN** the helper returns a not-found result without launching anything

### Requirement: Change signaling and wait receipts

After each action, the helper SHALL wait for the desktop to settle and SHALL return one of three receipts: confirmed, animating, or no change. The wait SHALL use at least two independent change signals: visual frame change of the screen and window or foreground events. The wait SHALL end within a maximum of 400 ms and SHALL return early after 70 ms of stability.

#### Scenario: Visual change settles
- **WHEN** an action causes a visible change that stops within the wait window
- **THEN** the receipt reports confirmed before the 400 ms maximum

#### Scenario: Still animating at timeout
- **WHEN** the screen keeps changing until the wait window ends
- **THEN** the receipt reports animating so the agent waits instead of repeating the action

#### Scenario: No visible response
- **WHEN** neither visual nor control signals change within the wait window
- **THEN** the receipt reports no change

### Requirement: Global stop key

The helper SHALL detect two Esc key presses within 0.7 seconds anywhere in the system and SHALL emit a `double_esc` event line. The listener SHALL NOT consume or block the key presses for other applications.

#### Scenario: Double Esc stops the agent
- **WHEN** the user presses Esc twice within 0.7 seconds in any application
- **THEN** the helper emits a `double_esc` event and the caller stops the run

#### Scenario: Single Esc passes through
- **WHEN** the user presses Esc once
- **THEN** no stop event is emitted and the key press reaches the focused application

### Requirement: Permission status by platform

The helper SHALL report the permission state needed for capture, input injection, control tree access, global key listening, and microphone input. On macOS these SHALL map to the system privacy permissions. On Windows the helper SHALL report microphone privacy access and SHALL report when the caller lacks the elevation level required to control an elevated window.

#### Scenario: macOS permission report
- **WHEN** the caller requests permission status on macOS
- **THEN** the response reports screen recording, accessibility, input monitoring, and microphone states

#### Scenario: Windows permission report
- **WHEN** the caller requests permission status on Windows
- **THEN** the response reports microphone access and whether the helper can control elevated windows

### Requirement: Platform backend selection and capability advertisement

The caller SHALL resolve the helper executable for the current platform and SHALL fail with an actionable error when the executable for that platform is missing. The helper `info` response SHALL report the platform and the list of command families the backend implements. A command that a backend does not implement SHALL return an explicit unsupported error instead of an empty success.

#### Scenario: Missing platform helper
- **WHEN** the helper binary for the current platform is absent
- **THEN** startup fails with an error naming the expected path and the build command

#### Scenario: Capability list
- **WHEN** the caller requests `info`
- **THEN** the response names the platform and lists each implemented command family

#### Scenario: Unsupported command
- **WHEN** the caller sends a command the backend does not implement
- **THEN** the helper returns an error that marks the command as unsupported
