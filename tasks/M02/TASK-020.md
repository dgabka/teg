# TASK-020: A Goal holds its Task, and its result is delivered as a local branch

Status: implemented
Dependencies: none

## Objective

The development command creates a Goal holding one Task. When the Task's commit is accepted, the kernel points the Goal's branch in Teg's checkout at it, and the Goal becomes ready.

## Context

Implements: DLV-7 for every repository until TASK-027 adds forges, DLV-9 for readiness, DLV-10 for branch names and titles, PLAT-7, GATE-10 for the branch. ARCHITECTURE "Record" and "Repositories". Backlog M2 decisions: `dev-create-task` stays hidden and creates a Goal through the same kernel command as Chief's tool in TASK-024.

Modules: `protocol`, `record`, `kernel`, `adapters/git`, `daemon`, `cli`.

## Scope

- Goal record: a title, the state open or ready, and its one Task.
- A kernel command creates a Goal and its Task in one transaction: title, Specialist Role, at most one repository with the branch its result goes to, instructions and, as in M1, a start commit. It replaces create-Task on the user socket.
- The kernel refuses a title with the word Teg in any case, and a branch that is not a valid Git branch name, has `teg` as one of its words, or is the branch of another unaccepted Goal in the same repository.
- Once the Task's commit is accepted, an effect copies it from the kernel repository into Teg's checkout and points the Goal's branch at it. A command records the branch and makes the Goal ready.
- A Task done without a commit delivers nothing and makes its Goal ready, even when it names a repository. M1's rejection of such a report goes. A failed or blocked Task leaves the Goal open.
- `teg dev-create-task` also takes the branch, uses the first line of the instructions as the title, prints the Goal and Task IDs, and is left out of the usage text.
- `teg status` lists each Goal: title, state, Task, result commit, and the branch and Teg's checkout that hold the result.

## Acceptance criteria

- Kernel logic: the Goal becomes ready once the branch is recorded at the accepted commit, or as soon as its Task is done without a commit.
- Each refused title and branch leaves nothing recorded, and `fix/integration-tests` is accepted.
- Git: the branch points at the exact accepted commit, even after the Workspace branch has moved and its commits were pruned from Teg's checkout.
- The branch effect repeated after a crash, before its result is recorded, records the branch once.
- Protocol fixtures pass on Node and on Bun.

## Validation

Kernel-logic, Git-layer and protocol tests; a command test against a kernel with a prepared Record.
