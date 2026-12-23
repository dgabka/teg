# TASK-053: The Director accepts a Plan or sends it back to the Planner

Status: ready
Dependencies: TASK-052

## Objective

The Director accepts the submitted Plan, which makes its Tasks part of the Operation, or returns it with instructions and gets a new version.

## Context

Implements: WALKTHROUGH step 2 and ARCHITECTURE step 2. GLOSSARY "Plan": it takes effect when the Director accepts it. ADR 0009: a follow-up goes to the Agent that did the work.

Modules: `protocol`, `record`, `kernel`, `extension`, `cli`.

## Scope

- A Director tool accepts the Plan, naming the version it read. The Tasks and Milestones are recorded, and the Operation is running.
- A Director tool returns the Plan with instructions, naming the version. The same Planner gets a new attempt in its Conversation. If it has no Workspace in one of the Operation's repositories, a new Planner gets the Task, with the Plan and the instructions.
- The Director can also return a planning Task whose attempt failed or was blocked.
- `teg status` shows the Operation's Tasks by Milestone, with their keys, Roles, repositories and states. Chief's read-only tool shows the counts.
- Excluded: starting the Tasks (TASK-054) and changing an accepted Plan (TASK-055).

## Acceptance criteria

- Kernel logic: accepting a version that is not the latest, accepting twice, and returning an accepted Plan are each rejected and change nothing.
- Before acceptance no Task of the Plan is recorded or dispatched.
- A replayed acceptance records the Tasks once.
- Agent integration: the Director returns the first Plan. The Planner's next request holds its earlier Conversation and the Director's instructions. The second version is accepted and shown in `teg status`.

## Validation

Kernel-logic, protocol and command tests; Agent integration test on Linux.
