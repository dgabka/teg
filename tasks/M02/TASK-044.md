# TASK-044: Chief sees forge delivery, and cannot publish Teg's identifiers

Status: implemented
Dependencies: none

## Objective

Chief can read where a GitHub delivery stands, and the kernel refuses a branch or title that holds an identifier Teg issued.

## Context

Corrects BR-19 and BR-20 in [M02-batch-review.md](../../reviews/M02-batch-review.md). DLV-10, ATT-3; TASK-020, TASK-024. TASK-027 tells only the user when a push stops under DLV-8. That excludes a notice, not an answer to a question.

Modules: `protocol`, `kernel`, `record`, `extension`.

## Scope

- The Goals reply carries each Task's push state, and its pull request's link, state and forge Gate. The reply still fits one message frame.
- Goal creation refuses a branch or title that contains the ID of any Goal, Task, attempt or Agent, for GitHub delivery. Local branches stay as TASK-020 defines them.
- The kernel test that expects the push to be missing from the reply changes accordingly.

## Acceptance criteria

- Kernel logic: the reply shows a stopped push, a waiting Gate, a failed Gate and a ready pull request.
- A reply with 20 GitHub Goals fits one frame or is marked as truncated.
- A branch and a title with an earlier Goal's, Task's, attempt's or Agent's ID are each refused, with nothing recorded.
- Protocol fixtures pass on Node and on Bun.

## Validation

Kernel-logic, protocol and extension tests.
