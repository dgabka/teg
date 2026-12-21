# TASK-003: A Workspace is a worktree of Teg's checkout

Status: implemented
Dependencies: TASK-002

## Objective

A Task names at most one repository. For that repository the kernel keeps its own checkout and gives the Agent one Workspace, a worktree of that checkout. A command requests the worktree and branch as an effect before Git creates them, and another command records the result.

## Context

Implements: EXE-5; the contract that the kernel records intent before it creates a worktree or branch, where the requested effect is the intent (CODEBASE "Commands and effects"). ADRs 0010, 0011.

Modules: `protocol`, `record`, `kernel`, `adapters/git`, `daemon`, `testkit`.

ARCHITECTURE "Repositories" and "Record"; RESEARCH "Workspace ownership and delivery". Workspace branches are `teg/<operation>/<agent>`. A Task outside an Operation is recorded as an Operation is, so its ID takes the Operation's place. No repository is configured (PLAT-7): a Task names its repository by the address of its remote or by a path. Configuration files arrive in TASK-013; here repositories are kernel inputs.

## Scope

- Task record, created through the kernel's create-Task command in process: Role, at most one repository, instructions, and the commit it starts from, which is its first result commit.
- Teg's checkout per repository: cloned through the Git port from the repository's source into Teg's state directory without linking to the source, and fetched when a Task names it.
- Workspace: a worktree on the Agent's branch at the Task's result commit, one per Agent and repository. Its path and the Git directory of Teg's checkout go into the launch specification.
- Effects: the command that gives the Agent a Workspace requests a create-Workspace effect. The effect runner creates the worktree and branch through the Git port, and a command records the created Workspace.

Excluded: adopting assets on restart (M6), removing Workspaces (M2), the kernel repository (TASK-010).

## Acceptance criteria

- A Task naming two repositories is rejected and nothing is recorded.
- The Workspace is a worktree of Teg's checkout, on the expected branch, at the Task's result commit.
- Asking again for a Workspace for the same Agent and repository returns the existing one.
- Kernel logic: the create-Workspace effect is requested in the same transaction as the command that needs the Workspace, and the Workspace counts as created only once the result command records it. A crash before the effect runs leaves the requested effect and no worktree.
- The source repository's files, refs and configuration are unchanged.

## Validation

Kernel-logic and Git-layer tests against local bare repositories.
