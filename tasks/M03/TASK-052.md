# TASK-052: A Planner submits a Plan that the kernel validates

Status: ready
Dependencies: TASK-069

## Objective

The Planner submits a Plan for all the Operation's repositories, and the Director receives it once the kernel finds it valid.

## Context

Implements: EXE-7, GATE-2 for the shape of a Plan. ARCHITECTURE step 2, GLOSSARY "Plan" and "Milestone", ADR 0012, ADR 0013. Messages are capped at 16 KiB, and a Plan can hold a hundred Tasks.

Modules: `protocol`, `record`, `kernel`, `daemon`, `extension`.

## Scope

- A Specialist tool submits a Plan as ordered segments. Each segment ends at a named Milestone and holds Tasks. A Task has a key unique in the Plan, a Role, instructions, the keys it depends on, and at most one repository that it changes.
- Only the planning attempt can submit a Plan, and a valid one ends that attempt as done. A Task can depend on one in another repository.
- A Plan frame may be as large as a launch frame. Other frames keep their limit.
- The Director gets a notice with the Plan's version, and the whole Plan as a file in its private directory.
- Excluded: accepting the Plan (TASK-053).

## Acceptance criteria

- Kernel logic: each of these is rejected, names the Task at fault and leaves the attempt running: a Role outside the staffing, a repository outside the Operation, a dependency cycle, an unknown or duplicate key, a dependency on a later segment, an empty segment, and instructions too large for a Task message.
- A Plan of 100 Tasks reaches the Director complete.
- A replayed submission records one version.
- Agent integration: the Planner corrects a rejected Plan in the same attempt.

## Validation

Kernel-logic, protocol and extension tests; Agent integration test on Linux.
