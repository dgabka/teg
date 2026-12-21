# TASK-019: A launch failure is recorded as a Task event on a defined Agent state

Status: implemented
Dependencies: none

## Objective

When an Agent's launch cannot obtain a model token, the Record holds an event for the Task that fails with it, and status reports the Agent in a state that ARCHITECTURE defines.

## Context

Corrects BR-04 in [M01-batch-review.md](../../reviews/M01-batch-review.md). TASK-006, TASK-007; ARCHITECTURE "Record".

Modules: `protocol`, `record`, `kernel`, `cli`.

The settlement after a failed launch token fails the attempt and the Task and cancels the Task message. `modelTokenFinished` records only `model-token-failed`, and start-up recovery records nothing. The status reply reports such an Agent as `failed`, which is not one of ARCHITECTURE's Agent states.

## Scope

- The settlement appends, in the same transaction, a Task event that names the Agent and the model-login failure, whether it runs when the token fails or at start-up recovery.
- Status reports the Agent as `stopped`, with `launchError: "model-login-failed"`, and the status schema lists only ARCHITECTURE's Agent states.

If the maintainer decides to keep `failed` instead, ARCHITECTURE's Agent states gain it and the status code stays as it is.

Excluded: relaunching after a failed login (M6).

## Acceptance criteria

- Kernel logic: a failed launch token for an assigned Task appends exactly one Task event with its cause, through `modelTokenFinished` and through start-up recovery, and replaying either adds none.
- Status reports the Agent with a state ARCHITECTURE defines and the launch error, and the v1 fixtures match.

## Validation

Kernel-logic and protocol tests.
