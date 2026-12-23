# TASK-073: The kernel moves a Workspace to a commit without losing work

Status: ready
Dependencies: none

## Objective

Given the Workspace of a stopped Agent and a commit, the kernel moves the Workspace there, or says why it cannot.

## Context

ARCHITECTURE step 3: a Task starts at the current result commit. The kernel runs Git outside the sandbox, on files that the Agent could write. An Agent can point its Workspace's `.git` file at a Git directory of its own, whose configuration names programs that Git runs. Git also carries uncommitted files along to the new commit, where a verdict would test them.

Modules: `kernel` ports, `adapters/git`.

## Scope

- A Git port method moves a Workspace's branch and files to an exact commit, which it takes from the kernel repository if Teg's checkout lacks it.
- Before any command that can run a configured program, it checks that the Workspace is the recorded worktree of Teg's checkout, as removal does.
- It refuses when anything is uncommitted or untracked, apart from ignored files, and returns what it found. This also holds when the Workspace is already at the commit.
- If the branch holds commits outside the new one's history, their tip is kept under a ref in Teg's checkout until the Workspace is removed.
- The caller guarantees that the Agent is stopped, so no process of its sandbox remains.
- It can be repeated safely.
- Excluded: deciding who gets a Task (TASK-054).

## Acceptance criteria

- Git: moves forward, to an unrelated commit, and to the same commit. A clean Workspace has exactly the commit's files, and its ignored files.
- A modified, a staged, an untracked and an `assume-unchanged` file each lead to a refusal that changes nothing.
- A `.git` file, a `commondir` file and a symbolic link that lead to another Git directory are refused, and a program configured there does not run.
- Commits left behind can still be found by their ref after `git gc`.
- A move interrupted at any point succeeds when repeated, or is refused without losing a file.

## Validation

Git-layer tests on Linux and macOS.
