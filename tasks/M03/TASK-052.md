# TASK-052: A Planner submits a Plan that the kernel validates

Status: ready
Dependencies: TASK-075

## Objective

The Planner submits a Plan for all the Operation's repositories, and the Director receives it once the kernel finds it valid.

## Context

Implements: EXE-7, GATE-2 for the shape of a Plan. ARCHITECTURE step 2, GLOSSARY "Plan" and "Milestone", ADR 0012, ADR 0013. A Plan can hold a hundred Tasks, but messages are capped at 16 KiB, in the kernel, in the extension and in the launcher that relays them.

Modules: `protocol`, `record`, `kernel`, `daemon`, `launcher`, `extension`.

## Scope

- A Specialist tool submits a Plan as ordered segments. Each intermediate segment requires an explicit Milestone name. The final segment defaults to `Final` if unnamed, including in a single-segment Plan. The kernel normalizes the Plan before recording it and delivering it to the Director.
- A Task has a key unique in the Plan, a Role, instructions, the keys it depends on, and at most one repository that it changes.
- Only the planning attempt can submit a Plan, and a valid one ends that attempt as done. Reporting `done` with the ordinary outcome tool is refused, and the reason names this one. A Task can depend on one in another repository.
- A frame from an Agent may be as large as a launch frame. Once decoded, anything but a Plan is held to the old limit.
- The Director gets a notice with the Plan's version, and the whole Plan as a file in its private directory.
- Excluded: accepting the Plan (TASK-053).

## Acceptance criteria

- Kernel logic: a Role outside the staffing, a repository outside the Operation, a dependency cycle, an unknown or duplicate key, a dependency on a later segment, or instructions too large for a Task message are rejected with the offending Task's key.
- Kernel logic: empty Plans, empty segments and unnamed intermediate Milestones are rejected. An empty segment is identified by its position and Milestone name, if supplied. Rejections leave the planning attempt running. The recorded and delivered Plan includes the normalized final Milestone name.
- Agent integration: a Plan of 100 Tasks, larger than 16 KiB, passes through a real launcher and reaches the Director complete. Another command of that size is refused.
- A replayed submission records one version.
- Agent integration: the Planner corrects a rejected Plan in the same attempt.

## Validation

Kernel-logic, protocol and extension tests; Agent integration test on Linux.
