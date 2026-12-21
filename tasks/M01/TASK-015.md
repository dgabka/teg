# TASK-015: The launcher runs Pi inside the sandbox

Status: implemented
Assignee: escalation engineer
Dependencies: TASK-001

## Objective

The launcher builds the sandbox from the launch specification and starts Pi inside it. The channel from TASK-001 keeps working while every local socket is refused.

## Context

Implements: ISO-9 for the channel, which "needs none"; ISO-4 for the environment as a smoke check (TASK-004 proves it). ADRs 0007, 0021.

Modules: `protocol`, `adapters/sandbox`, `launcher`.

RESEARCH "Authority and isolation": through the runtime's library interface with no network settings, Linux refuses every Unix socket connection, including one to the Rex server, and leaves the network open. A descriptor inherited from the launching process stays usable inside the sandbox.

## Scope

- Dev shell: add Bubblewrap and socat.
- `adapters/sandbox`: translates the launch specification's Confinement through Anthropic Sandbox Runtime's library interface, pinned to 0.0.84: writes only in the Agent's private directory, no local sockets, and only the environment the specification lists.
- `launcher`: builds the sandbox through `adapters/sandbox` and starts Pi inside it with the inherited descriptor.

Excluded: the full Confinement, including the runtime's own default write paths (TASK-004); the startup probe (TASK-005).

## Acceptance criteria

- From inside Pi, connecting to the private Rex server's socket fails, and the hello exchange of TASK-001 still succeeds.
- From inside Pi, creating a file outside the private directory fails.
- A variable in the launcher's environment that the specification does not list is absent inside Pi.

## Validation

Agent integration tests against the private Rex server, inside `nix develop`.
