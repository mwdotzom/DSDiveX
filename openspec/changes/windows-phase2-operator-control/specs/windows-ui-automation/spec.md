# Spec Delta

## Purpose

Gives the Windows operator a semantic view of the foreground window's controls so the model can identify and operate buttons, text fields, and similar controls by role and name instead of relying only on screenshot coordinates.

## ADDED Requirements

### Requirement: Windows helper advertises UI Automation capabilities
The Windows helper SHALL advertise `axtree` and `axact` in its `capabilities` response and SHALL mark the `axtree` and `axact` tool catalog entries as available. The agent SHALL expose the control tree and semantic tool instructions only when the capability handshake includes those capabilities.

#### Scenario: Capable helper enables control tree
- **WHEN** the Windows helper reports `axtree` and `axact` capabilities
- **THEN** the agent gathers the control tree for each step and includes `press`, `set`, and `focus` tool instructions in its prompt

#### Scenario: Older helper keeps fallback prompt
- **WHEN** the Windows helper reports capabilities without `axtree` or `axact`
- **THEN** the agent omits the control tree and `press`, `set`, and `focus` tool instructions while keeping screenshot and window tools

### Requirement: Foreground control tree reports semantic control details
The `axtree` command SHALL return the foreground window's app name, process ID, window title, and a `lines` list. Each line SHALL identify a stable tree reference, control role, name when available, value when present, normalized bounds, disabled or focused flags when set, and the supported semantic actions.

#### Scenario: Button and text field appear in tree
- **WHEN** the foreground window contains a button named "Save" and a text field named "Name" with value "Ada"
- **THEN** the tree includes lines for both controls with role, name, value where present, normalized bounds, and their supported actions

#### Scenario: Empty tree is reported without failing
- **WHEN** the foreground window exposes no accessible control tree
- **THEN** the command returns success with an empty or explanatory lines list so the agent can use screenshot coordinates

### Requirement: Tree scope and size are bounded to the foreground window
The control tree SHALL start from the current foreground window, SHALL exclude windows owned by the helper's own parent app, and SHALL stop traversal at 75 emitted nodes or depth 9. Bounds SHALL use the same 0–1000 normalized coordinate space as the screenshot.

#### Scenario: Traversal stops at the node cap
- **WHEN** the foreground window contains more than 75 accessible controls
- **THEN** the tree returns at most 75 control lines and still completes within the command timeout

#### Scenario: Own app windows are excluded
- **WHEN** the helper's parent Electron app owns the foreground window
- **THEN** the tree does not list the parent app's windows as target controls

### Requirement: Press acts on a tree control
The `press` action SHALL invoke the referenced control using an available default action, trying invoke, toggle, selection, expand-collapse, and legacy default-action patterns in that order, and SHALL return success only when a pattern action succeeds.

#### Scenario: Button press succeeds
- **WHEN** the model sends `press eN` for a button that supports invoke
- **THEN** the button is invoked and the response reports success

#### Scenario: Press without supported pattern fails clearly
- **WHEN** the model sends `press eN` for a control with no supported default action
- **THEN** the response reports failure with an explanatory error and no state change

### Requirement: Set writes a value to a tree control
The `set` action SHALL write the supplied text to the referenced control through its value pattern and SHALL return failure when the control does not support value setting.

#### Scenario: Text field value is set
- **WHEN** the model sends `set eN "hello"` for an editable text field supporting value pattern
- **THEN** the field value becomes "hello" and the response reports success

#### Scenario: Set on non-editable control fails
- **WHEN** the model sends `set eN "hello"` for a control without value pattern support
- **THEN** the response reports failure and the control remains unchanged

### Requirement: Focus moves keyboard focus to a tree control
The `focus` action SHALL move keyboard focus to the referenced control and SHALL return failure when the control cannot receive focus.

#### Scenario: Focus on focusable control
- **WHEN** the model sends `focus eN` for a focusable control
- **THEN** the control receives keyboard focus and the response reports success

### Requirement: Semantic actions return wait receipts
Each successful `axact` call SHALL attach the same bounded wait receipt used by input actions when the wait specification is present, so the agent can tell whether the interface changed.

#### Scenario: Action includes wait result
- **WHEN** the model sends an `axact` request with a wait specification and the action succeeds
- **THEN** the response includes a wait object with status, source, changed flag, and elapsed time

### Requirement: Tree references are scoped to the latest tree
References returned by `axtree` SHALL remain valid only until the next `axtree` call for the helper process. An `axact` request with an unknown or cleared reference SHALL return a `stale_ref` error.

#### Scenario: Refreshing the tree invalidates old refs
- **WHEN** an `axtree` call completes and a later `axact` request uses a reference that was not returned by that tree
- **THEN** the response reports `stale_ref` and no control action runs

### Requirement: Prompt prefers semantic controls and keeps vision fallback
When the Windows capability handshake includes UI Automation, the prompt SHALL tell the model to prefer `press`, `set`, and `focus` for controls shown in the focus-window tree and to fall back to screenshot coordinates, keyboard input, or window tools when a control is missing or an action fails. The prompt SHALL also note that some apps such as browsers, Electron content, games, and canvas apps may expose sparse trees.

#### Scenario: Windows prompt names semantic tools
- **WHEN** the Windows capability handshake includes `axtree` and `axact`
- **THEN** the prompt includes `press eN`, `set eN`, and `focus eN` instructions and a fallback to screenshot coordinates

#### Scenario: Windows prompt excludes old no-tree claim
- **WHEN** the Windows capability handshake includes `axtree` and `axact`
- **THEN** the prompt no longer states that the platform has no control tree

### Requirement: UI Automation failures do not crash the helper
The helper SHALL catch UI Automation access errors per property and per action, SHALL keep the JSON-line command loop responsive, and SHALL return structured error fields instead of terminating the process.

#### Scenario: Inaccessible control does not terminate helper
- **WHEN** a control property read throws an UI Automation exception during traversal
- **THEN** the helper skips or annotates that control and continues answering subsequent commands
