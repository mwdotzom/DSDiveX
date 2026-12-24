# Spec Delta

## Purpose

Defines how the agent turns an instruction and screen context into tool calls: OS-aware prompt rules, normalized coordinates, tool DSL parsing, bounded context with screenshot history, and run termination.

## ADDED Requirements

### Requirement: OS-aware instruction block

The agent SHALL build its static instruction block from OS-specific rules selected at runtime. The block SHALL describe the window controls, shortcut modifier names, app launch path, default browser, and window fill semantics of the current operating system. On one platform the static block SHALL stay byte-identical across steps, and it SHALL NOT describe another operating system's controls.

#### Scenario: macOS rules on macOS
- **WHEN** a run starts on macOS
- **THEN** the instruction block describes the three window control buttons, Command shortcuts, Spotlight search, and Safari

#### Scenario: Windows rules on Windows
- **WHEN** a run starts on Windows
- **THEN** the instruction block describes the caption buttons, Control shortcuts, app launch by name, and the Windows fill behavior, and mentions no macOS control

#### Scenario: Static block stays stable
- **WHEN** consecutive steps run on the same platform with the same screenshot size
- **THEN** the static instruction text is identical between steps

### Requirement: Tool list follows backend capabilities

The agent SHALL read the helper capability list at startup and SHALL include only supported tools in the instruction block's tool table. When the model emits a line for a tool the backend does not support, the agent SHALL record an unsupported-tool result and inject no input. Hiding an unsupported tool SHALL NOT change the macOS tool set.

#### Scenario: macOS keeps every tool
- **WHEN** the run starts on macOS with the Swift helper
- **THEN** the tool table includes the control tree, search, panel, and tiling tools

#### Scenario: First-edition Windows tool table
- **WHEN** the run starts on Windows with the first-edition helper
- **THEN** the tool table omits control tree, search, panel, and tiling tools and keeps capture, input, window, app launch, and feedback tools

#### Scenario: Hidden tool emitted by the model
- **WHEN** the model emits a tool line that the backend does not support
- **THEN** the agent returns an unsupported-tool result and no input is injected

### Requirement: Normalized coordinate mapping

The agent SHALL interpret mouse coordinates from the model as 0-1000 normalized values on the primary display and SHALL map them to logical desktop points. Coordinates outside the accepted tolerance SHALL be rejected as out of bounds before any input is injected.

#### Scenario: Valid normalized click
- **WHEN** the model outputs a click at 500,500 on a 1710x1112 desktop
- **THEN** the agent clicks at the center logical point of the primary display

#### Scenario: Out-of-bounds coordinate
- **WHEN** the model outputs a coordinate more than 12 units outside the 0-1000 range
- **THEN** the agent rejects the action and reports a bounds error without injecting input

### Requirement: Tool DSL parsing

The agent SHALL parse at most three tool lines per model reply, each line naming one tool, and SHALL execute parsed tools in parallel. The agent SHALL treat a final `done` line as success and a final `fail` line as failure. The agent SHALL accept the same tool set that the instruction block documents and SHALL report a format error for an unknown line.

#### Scenario: Parallel independent tools
- **WHEN** the model replies with two tool lines in one message
- **THEN** the agent parses both tools and executes them in the same step

#### Scenario: Completion line
- **WHEN** the model's final line is `done` followed by a message
- **THEN** the run ends as success with that message

#### Scenario: Unknown tool line
- **WHEN** the model emits a line that matches no tool
- **THEN** the step records a format error and no input is injected for that line

### Requirement: Bounded request layout

Each execution step SHALL send one user message with three ordered parts: a static text block, zero to two images, and a dynamic text block. The two images SHALL be the current screenshot and the screenshot taken before the most recently executed action. The dynamic block SHALL carry the goal, user interjections, plan, app changes, a bounded action history, environment data, mouse position, last result, and warnings.

#### Scenario: Request order for cache reuse
- **WHEN** the agent builds an execution request
- **THEN** the static text comes first, then the images, then the dynamic text

#### Scenario: History window bound
- **WHEN** a run exceeds the configured history limit
- **THEN** older entries roll out of the dynamic block and the block reports how many were omitted

### Requirement: Screenshot history with action flag

The agent SHALL keep a bounded screenshot history and SHALL mark each entry according to whether the step executed a real action. Empty replies, wait-only steps, parse failures, and aborted steps SHALL NOT supply the historical context image. The history capacity SHALL be 20 entries.

#### Scenario: Wait-only step skipped
- **WHEN** the previous step only waited
- **THEN** the historical image comes from the most recent step that executed a non-wait action

#### Scenario: History capacity
- **WHEN** more than 20 screenshots have been stored in one run
- **THEN** the oldest entries are dropped

### Requirement: Repeated action warning

The agent SHALL warn when the same action is repeated twice and SHALL report a failed step when it is repeated more than twice. The instruction block SHALL require a coordinate to be clicked at most once.

#### Scenario: Repeated click
- **WHEN** the model repeats the same click coordinates more than twice
- **THEN** the step result tells the model the action failed and it must change method or coordinates

### Requirement: Interjections keep priority

The agent SHALL accept new user input while a run is active as an interjection. Interjections SHALL keep full text and equal priority with the original goal, and the latest intent SHALL take precedence in the prompt.

#### Scenario: Interjection mid-run
- **WHEN** the user speaks a new intent during a run
- **THEN** the next step's dynamic block lists both the goal and the interjection, newest first

### Requirement: Termination conditions

The agent SHALL stop a run when the model emits `done` or `fail`, when the step limit is reached, when four consecutive format errors occur, or when a stop request arrives. A stop request SHALL abort the in-flight model request and pending helper waits.

#### Scenario: Stop request
- **WHEN** a stop request arrives during a model call
- **THEN** the request aborts and the run ends without executing the pending tools

#### Scenario: Consecutive format errors
- **WHEN** four steps in a row produce unparseable output
- **THEN** the run ends as a failure

### Requirement: Run log records platform context

Each run SHALL write a JSON log with request text, raw model output, usage, timings, tool results, and final message. The log metadata SHALL record the operating system and helper platform so logs from different platforms stay distinguishable.

#### Scenario: Log on Windows
- **WHEN** a run completes on Windows
- **THEN** the log metadata identifies the Windows platform and the run's step records
