# TASK-021: Chief runs in a visible tab of the `teg` session

Status: implemented
Dependencies: none

## Objective

The kernel keeps one Chief Agent running in a visible tab of the `teg` Rex session. Chief has no Workspace and cannot change any repository.

## Context

Implements: CHF-3. ADRs 0004, 0005; ARCHITECTURE "Chief and the user", and "Isolation": Chief's Role cannot be granted local sockets, which would put the user socket in its reach (GOV-6). Rex's API, per `rex api describe`: `session.new_window` creates a window with labelled blocks and takes an idempotency key, and `block.close` ends a block's program.

Modules: `kernel`, `adapters/host-rex`, `daemon`, `protocol`, `extension`, `testkit`.

## Scope

- Configuration: exactly one Role of kind `chief`, with a Specialist Role's fields except local sockets.
- Once the probe passes, the kernel launches Chief if the Record has none. A Host method creates its block in a new window of the `teg` session, and adopts it by label when the effect repeats.
- If the recorded Chief's launcher is not connected at start, the kernel closes its old block and relaunches it into the same Conversation. Relaunching other Agents is M6.
- Chief's only writable directory is its private directory.
- The kernel tells the extension the Agent's Role kind, and Chief gets no Specialist tool.
- `teg status` shows each Agent's Role kind.
- The README's configuration example gains the Chief Role.

Excluded: Chief's commands (TASK-024), restarting Chief while the kernel runs and the Teg pane (M5), Chief's brief (M8).

## Acceptance criteria

- Kernel logic: another start creates no second Chief, and a start without Chief's launcher relaunches the same Agent and Conversation at the next launch number.
- Daemon, fake Host: Chief's block is requested visible, and every Specialist's hidden.
- Agent integration: Chief's block sits in a window of the `teg` session. Its scripted model's shell reads the user's Checkout and fails to write it, Teg's checkout or the kernel repository.
- No Chief Role, two of them, or one with local sockets stops the kernel at start, naming the field.

## Validation

Kernel-logic, configuration and daemon tests; Agent integration test on Linux.
