# TASK-010: The kernel accepts a Task's commit into the kernel repository

Status: implemented
Dependencies: TASK-003

## Objective

An outcome of done with a commit makes that commit the Task's result, recorded in a repository that only the kernel writes, all or nothing, also across a crash.

## Context

Implements: EXE-6. ADRs 0010, 0022.

Modules: `record`, `kernel`, `adapters/git`, `daemon`, `probe`.

ARCHITECTURE "Repositories": acceptance is one step that can be repeated safely. TESTING "Failure injection": "A Task's commits are copied, before the result is recorded".

## Scope

- A kernel repository per repository, created through the Git port in Teg's state directory and outside every Agent's grants. The probe's write checks include it.
- Acceptance: the report-outcome command for done records the reported outcome and requests a copy-commit effect in one transaction. The effect runner copies the commit and its ancestors from Teg's checkout into the kernel repository through the Git port, and reports whether the current result commit is an ancestor of it. A command records the result: the new result commit, the attempt's outcome and the Task as done in one transaction, or the rejection.
- Copying by ID: `adapters/git` sets `uploadpack.allowAnySHA1InWant` in the configuration of Teg's checkout, which Agents cannot write, and fetches the reported commit by its ID into the kernel repository. It does not fetch the Agent's branch, because the Agent can move the branch after reporting.
- Entry point: the report-outcome command, given in process.

Excluded: the report over the channel (TASK-011), rejecting uncommitted changes (EXE-11, M5), sending an Agent back to update (M3).

## Acceptance criteria

- A commit that descends from the current result is accepted. The kernel repository holds it and the Record shows it as the result.
- A reported commit is copied even when no branch in Teg's checkout points at it any more.
- A commit that does not descend from the result, or is missing from Teg's checkout, is rejected, and neither the Task's state nor its result changes.
- With a crash injected after the command that requests the copy, and again after the copy but before its result is recorded, a kernel restarted over the same Record and repositories runs the unfinished effect again and records the acceptance exactly once. The same outcome given again changes nothing. No state shows the Task done without the new result, or the reverse.
- Moving or deleting the Workspace branch in Teg's checkout afterwards leaves the result unchanged.
- The probe finds the kernel repository unwritable.

## Validation

Kernel-logic and Git-layer tests against local bare repositories; the probe's conformance test.
