# TASK-062: An Operation delivers its verified result in each repository

Status: ready
Dependencies: TASK-057, TASK-072

## Objective

After the final Milestone the Director names a branch, title and description for each changed repository. The kernel delivers each verified commit as M2 delivers a Task's.

## Context

Implements: DLV-1, DLV-3, DLV-7, DLV-9 and DLV-10 for Operations, and GATE-10 for the delivered commits. ARCHITECTURE step 6, ADR 0015. The Director supplies the names after the final Milestone ([decision](../BACKLOG.md#decisions-1)). CODEBASE "Commands and effects" allows the check of the remote before the command.

Modules: `protocol`, `record`, `kernel`, `daemon`, `adapters/git`, `extension`, `cli`.

## Scope

- When the final Milestone passes, the kernel asks the Director for the Operation's outcome, listing the changed repositories. A Director tool reports it with a branch, title and description for each.
- Instead of reporting, the Director can add Tasks to the final segment. Its Milestone must then pass again.
- M2's rules apply to each name, against every identifier of the Operation. A branch that is reserved or exists at the remote is refused, and so is the report while a remote cannot be reached. The Director can report again.
- The kernel delivers the commit that the Milestone verified in each repository: a local branch, or a push and a draft pull request with M2's forge Gate. Each is marked ready by itself until TASK-074.
- When all are delivered and ready, the Operation and its Goal are ready, and Chief is told with every link.
- A repository without a new commit delivers nothing. If none has one, the report alone makes the Operation ready.
- `teg status` shows each delivery.

## Acceptance criteria

- Kernel logic: an outcome before the final Milestone passes, or without a changed repository, is refused. One refused branch leaves nothing delivered anywhere.
- With two pull requests, the Goal stays open until both are ready.
- Each pushed commit is the verified one, and repeating delivery opens one pull request per repository.
- Agent integration: a Plan ends in one pull request and one local branch.

## Validation

Kernel-logic, Git-layer and protocol tests; Agent integration test on Linux.
