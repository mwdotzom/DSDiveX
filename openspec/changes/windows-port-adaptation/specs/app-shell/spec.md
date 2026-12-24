# Spec Delta

## Purpose

Defines the Electron shell around the agent: configuration storage, permissions onboarding, overlays, tray integration, logging, and platform packaging that produces a usable app on each supported operating system.

## ADDED Requirements

### Requirement: Configuration storage

The app SHALL store configuration in `config.json` under the platform user data directory and SHALL migrate a previous installation's configuration when found. Configuration writes SHALL preserve known keys only and SHALL clamp numeric ranges. File permissions SHALL be restricted where the platform supports it, and unsupported permission calls SHALL NOT fail the write.

#### Scenario: First launch creates config
- **WHEN** the app starts without an existing configuration
- **THEN** it runs with defaults and writes the configuration on first change

#### Scenario: Windows write
- **WHEN** the app saves configuration on Windows
- **THEN** the write succeeds without calling unsupported permission changes

### Requirement: Permission reporting and onboarding

The app SHALL report the permission state required for capture, input, microphone, and global key listening, and SHALL offer a way to open the platform settings area that grants each missing permission. On systems without explicit screen or accessibility grants, the app SHALL report those permissions as not applicable and SHALL still allow a run. Onboarding SHALL NOT block startup.

#### Scenario: macOS missing permission
- **WHEN** screen recording is not granted on macOS
- **THEN** the onboarding window lists it and opens the matching privacy settings pane

#### Scenario: Windows start
- **WHEN** the app starts on Windows
- **THEN** it reports microphone and elevation status, marks screen and accessibility grants as not applicable, and allows a run

#### Scenario: Onboarding incomplete
- **WHEN** the user closes onboarding with permissions missing
- **THEN** the app keeps running and reports the missing permission on the next run

### Requirement: Overlay windows

The app SHALL create a click-through top indicator, a full-screen glow border, and a click-through annotation overlay. These windows SHALL not take keyboard focus, SHALL stay above ordinary windows, and SHALL not appear in agent captures. Platform window flags that the current operating system does not support SHALL be skipped without error, and the overlay SHALL remain visible.

#### Scenario: Click passes through indicator
- **WHEN** the user clicks a point covered by the indicator on Windows
- **THEN** the click reaches the window underneath

#### Scenario: Unsupported always-on-top level
- **WHEN** the platform rejects a special always-on-top level
- **THEN** the overlay falls back to the default topmost flag and stays visible

### Requirement: Tray integration

The app SHALL provide a tray icon with menu items to open settings, open the permission check, and quit. The tray icon SHALL load from a platform-appropriate icon file and SHALL fall back to a text label when no icon loads. A missing icon SHALL NOT prevent startup.

#### Scenario: Windows tray
- **WHEN** the app starts on Windows
- **THEN** the tray shows an icon from a Windows-supported image file and the menu has all three items

#### Scenario: Icon missing
- **WHEN** no icon file exists for the platform
- **THEN** the tray still appears with a fallback label

### Requirement: Log locations

The app SHALL write run logs and the startup error log under a writable platform directory obtained from the system rather than a hardcoded POSIX path. A failure to write a diagnostic log SHALL NOT stop the app.

#### Scenario: Windows error log
- **WHEN** an uncaught exception occurs on Windows
- **THEN** the error log path resolves inside the platform temp directory

### Requirement: Running from source on Windows

A Windows user SHALL be able to run the app from source with Node installed: install dependencies, build the Windows helper, and start Electron. The documented steps SHALL produce a running app without an installer. Packaging, installer signing, and bundled models SHALL NOT be required for the first edition.

#### Scenario: Start from source
- **WHEN** the user follows the documented Windows steps on a machine with Node and the .NET SDK
- **THEN** the app starts, creates its windows, and reports helper and voice status

#### Scenario: Missing helper binary
- **WHEN** the user starts the app before building the Windows helper
- **THEN** startup reports the expected helper path and the build command instead of crashing silently

### Requirement: Startup chime playback by platform

The app SHALL play the startup chime through a platform-supported audio path, or SHALL skip the chime when playback is unavailable. The chime duration SHALL still be passed to the voice worker as a mute window when the chime plays.

#### Scenario: No audio player
- **WHEN** no supported audio player exists
- **THEN** the app starts silently and the voice worker mutes for zero milliseconds

### Requirement: Platform identity in settings and logs

The settings window and logs SHALL display the operating system and runtime version so a report clearly identifies the platform. Platform-specific labels SHALL use neutral wording where a term exists only on one operating system, such as app launch instead of Spotlight on Windows.

#### Scenario: Settings on Windows
- **WHEN** the user opens settings on Windows
- **THEN** labels use Windows terms and the platform line names Windows
