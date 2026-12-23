# TASK-069: The Planner starts with a Workspace in every repository of the Operation

Status: ready
Dependencies: TASK-051

## Objective

When the Operation's checkouts are ready, the kernel gives the planning Role a Task. Its Agent runs in one sandbox with a Workspace in each repository.

## Context

Implements: EXE-5 for several repositories, and ISO-1 and ISO-6 for them. ARCHITECTURE "Agents": the launch specification holds the Agent's Workspaces and is fixed at first launch. Today it holds one Workspace, which is also Pi's working directory, where Pi finds the repository's `AGENTS.md`.

Modules: `protocol`, `record`, `kernel`, `adapters/sandbox`, `launcher`, `daemon`, `extension`.

## Scope

- The kernel creates the planning Task with Chief's instructions and the staffing. The Director supervises it and gets its failed or blocked outcome.
- Every Specialist of an Operation is launched with a Workspace in each of its repositories, on the branch `teg/<operation>/<agent>`. The block is created once all of them exist.
- The sandbox lets the Agent write to these Workspaces and their Git directories. The hooks, configuration and identities of each stay read-only.
- The Task message lists each repository with its Workspace.
- With one repository Pi starts in its Workspace, as now. With several it starts in the private directory, and the message tells the Agent to read each Workspace's `AGENTS.md`.
- Excluded: submitting a Plan (TASK-052).

## Acceptance criteria

- Agent integration: with two repositories, the Planner reads both Workspaces at their start commits, and its blocked report reaches the Director.
- Sandbox conformance: the Agent commits in both Workspaces. Writing hooks or configuration fails in both, and so does writing to the Workspace of another Agent.
- Commits in each Workspace carry that repository's identity.
- Stopping the kernel after the first Workspace is created leads to one block with both.
- A Task that Chief manages launches as before.

## Validation

Kernel-logic and protocol tests; sandbox conformance and Agent integration tests on Linux.
