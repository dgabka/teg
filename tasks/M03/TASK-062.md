# TASK-062: An Operation's verified results are delivered together

Status: ready
Dependencies: TASK-057

## Objective

After the final Milestone the Director names a branch, title and description for each changed repository. The kernel delivers the verified commits as M2 delivers a Task's.

## Context

Implements: DLV-1, DLV-4 and DLV-9 for Operations, and GATE-10 for the delivered commits. ARCHITECTURE steps 6 and 7. ADR 0015. The Director supplies the names after the final Milestone ([decision](../BACKLOG.md#decisions-1)). TASK-048 keeps delivery per repository.

Modules: `protocol`, `record`, `kernel`, `daemon`, `adapters/git`, `extension`, `cli`.

## Scope

- When the final Milestone passes, the kernel asks the Director for the Operation's outcome, listing the changed repositories. A Director tool reports it with a branch, title and description for each.
- M2's rules apply to each, against every identifier of the Operation. A branch that is reserved or exists at the remote is refused before anything is pushed, and the Director chooses another.
- The kernel delivers the commit that the Milestone verified in each repository: a local branch, or a push and a draft pull request with M2's forge Gate.
- The drafts are marked ready together, once the forge Gate of each holds. Until then the kernel keeps reading CI for all of them.
- The Operation and its Goal are then ready, and Chief is told with every link.
- A repository without a new commit delivers nothing. If none has one, the Operation is ready on the Director's report.
- `teg status` shows each delivery.

## Acceptance criteria

- Kernel logic: an outcome before the final Milestone passes, or without a changed repository, is refused. One refused branch leaves nothing delivered anywhere.
- With two pull requests, passing CI in one marks neither ready.
- A push that stops in one repository is shown, and the Goal stays open.
- Each pushed commit is the verified one, and repeating delivery opens one pull request per repository.
- Agent integration: a Plan ends in one pull request and one local branch.

## Validation

Kernel-logic, Git-layer and protocol tests; Agent integration test on Linux.
