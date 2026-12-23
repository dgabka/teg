# TASK-023: `teg accept` accepts a Goal, retires its Agents and removes their Workspaces

Status: implemented
Dependencies: TASK-020

## Objective

The user accepts a ready Goal with a `teg` command that names its delivered commit, if any. The kernel retires the Goal's Agents and removes each Workspace that holds nothing uncommitted or untracked.

## Context

Implements: GOV-6 and GOV-7 for acceptance, REC-9, and the acceptance step of the M2 exit. ADRs 0011, 0017. ARCHITECTURE "Agents": accepting a Goal retires its Agents and removes their Workspaces; archiving Conversations is M8. ADR 0011: `git worktree remove` deletes ignored files without asking.

Modules: `protocol`, `record`, `kernel`, `adapters/host-rex`, `adapters/git`, `daemon`, `cli`, `testkit`.

## Scope

- `teg accept GOAL [COMMIT]` over the user socket. COMMIT is omitted if and only if the Goal has no delivered commit, regardless of whether the Task names a repository. The kernel accepts a ready Goal once, requiring an exact match when a commit was delivered. Otherwise it rejects with a reason and changes nothing.
- It retires each Specialist that worked on the Goal's Task and holds no Task of another unaccepted Goal: it closes the Agent's block through a Host method, waits until its launcher has disconnected, and marks it retired. Chief is never retired.
- Then the Git port removes each of their Workspaces, with its branch, only when nothing in it is uncommitted or untracked apart from ignored files. Anything else is kept and recorded with what it holds.
- Each step is an effect that is safe to repeat after a restart.
- `teg status` shows accepted Goals, retired Agents and kept Workspaces.

## Acceptance criteria

- Kernel logic: a wrong, missing or unexpected commit, a Goal that is not ready, and a second acceptance are rejected without changes. A Goal with no delivered commit can be accepted without COMMIT, with or without a repository. No Agent command can accept a Goal.
- Git: a clean Workspace, and one holding only ignored files, are removed. One with a modified, staged or untracked file is kept and reported.
- Daemon, fake Host: the block is closed and the launcher gone before the Workspace is removed, and a restart between the two finishes once.

## Validation

Kernel-logic, Git-layer and daemon tests.
