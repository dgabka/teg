# TASK-070: The user accepts an Operation

Status: ready
Dependencies: TASK-059, TASK-063

## Objective

`teg accept` accepts a Goal whose Operation is ready, naming every delivered commit. The Operation closes, its Agents are retired and their Workspaces removed.

## Context

Implements: GOV-6 and GOV-7 for accepting an Operation, and REC-9 for its Workspaces. ARCHITECTURE "Agents": acceptance retires a Goal's Agents. TASK-023 has acceptance for a Task that Chief manages, with one commit.

Modules: `protocol`, `record`, `kernel`, `daemon`, `cli`.

## Scope

- `teg accept GOAL COMMIT...` names the delivered commit of each changed repository, in any order. `teg status` prints the command for a ready Goal.
- Without a delivered commit, `teg accept GOAL` works as before.
- Acceptance closes the Operation and retires all its Agents, running or stopped: the Director, the Planner, and every Specialist that worked on a Task or a verdict.
- Each Agent's Workspaces are removed in every repository, and each is checked by itself. One with uncommitted or untracked files is kept and shown.
- Agents of other Goals are not touched.

## Acceptance criteria

- Kernel logic: a missing commit, a different one and one too many are each refused with a reason, and nothing changes. So is a Goal that is not ready.
- After a new delivery in one repository, the earlier set of commits is refused.
- An Agent with one clean and one changed Workspace loses the first and keeps the second, which status shows with its changes.
- Agent integration: after an Operation in two repositories, acceptance leaves only Chief's block and no Workspace.
- Protocol fixtures pass on Node and on Bun, and acceptance of an M2 Goal is unchanged.

## Validation

Kernel-logic, Git-layer, protocol and command tests; Agent integration test on Linux.
