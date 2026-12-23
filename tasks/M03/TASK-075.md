# TASK-075: A Specialist has a Workspace in every repository of its Operation

Status: ready
Dependencies: TASK-069

## Objective

An Agent of an Operation with several repositories runs in one sandbox with a Workspace in each.

## Context

Implements: EXE-5 for several repositories, and ISO-1 and ISO-6 for them. ARCHITECTURE "Agents": the launch specification is fixed at first launch and reused. Today it holds one Workspace, which is also Pi's working directory, where Pi finds the repository's `AGENTS.md`. The launcher refuses unknown and missing fields.

Modules: `protocol`, `record`, `kernel`, `adapters/sandbox`, `launcher`, `daemon`, `extension`.

## Scope

- Every Specialist is launched with a Workspace in each repository that the Operation has at that time. The block is created once all of them exist.
- The sandbox lets the Agent write to these Workspaces and their Git directories. The hooks, configuration and identities of each stay read-only.
- The Task message lists each repository with its Workspace.
- With one repository Pi starts in its Workspace, as now. With several it starts in the private directory, and the message tells the Agent to read each Workspace's `AGENTS.md`.
- A launch specification stored before this change still launches.

## Acceptance criteria

- Agent integration: with two repositories, the Planner reads both Workspaces at their start commits.
- Sandbox conformance: the Agent commits in both Workspaces. Writing hooks or configuration fails in both, and so does writing to another Agent's Workspace.
- Commits in each Workspace carry that repository's identity.
- Stopping the kernel after the first Workspace is created leads to one block with both.
- A Task with a launch specification stored by M2 can be sent back, and its Agent is launched again.

## Validation

Kernel-logic and protocol tests; sandbox conformance and Agent integration tests on Linux.
