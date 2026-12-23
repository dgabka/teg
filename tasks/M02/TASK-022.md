# TASK-022: A Task without a start commit starts at its repository's default branch

Status: implemented
Dependencies: TASK-020

## Objective

A Task that names a repository but no start commit starts at the head of the repository's default branch. The kernel records that branch as the Task's base for delivery, and fails the Task before it starts if the Goal's branch already exists.

## Context

Implements the start and base in ARCHITECTURE "Repositories". Reading the start from the repository's address rather than the user's Checkout keeps the Checkout's unpushed commits out of a pull request. The address is the remote that M1's Git port identifies: the Checkout's `origin` URL, the address given, or the path of a repository without a remote. `git ls-remote --symref <address> HEAD` gives the default branch and its head. The kernel runs Git with the user's credentials.

Modules: `protocol`, `record`, `kernel`, `adapters/git`, `daemon`, `cli`.

## Scope

- The create-Goal command's start commit becomes optional, and `teg dev-create-task` accepts it omitted.
- The checkout effect also reads the address's default branch and fetches its head into Teg's checkout. Without a start commit, that head is the Task's start and first result commit. Either way the branch is recorded as the Task's base.
- The Task fails before it starts, with a reason, when the address cannot be reached, has no default branch, or already has the Goal's branch.
- `teg status` shows each Task's base branch and start commit.

## Acceptance criteria

- Git, local bare repositories: the start is the default branch's head when the user's Checkout is on another branch, when it holds unpushed commits, and when the default branch is not `main`.
- An unreachable address, a remote with an unborn HEAD, and a remote that already has the Goal's branch each fail the Task and launch nothing.
- A given start commit is kept, and the base branch is still recorded.
- Protocol fixtures pass on Node and on Bun.

## Validation

Git-layer and kernel-logic tests against local bare repositories.
