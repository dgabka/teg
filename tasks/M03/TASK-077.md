# TASK-077: A failed launch is retried while its Operation waits, and Chief is told

Status: ready
Dependencies: TASK-051

## Objective

When an Agent of an Operation cannot be launched because the model login fails, the kernel tries again with a growing delay, and Chief and `teg status` say why the Operation waits.

## Context

Implements: EXE-10, REC-5 for a login. Every notice to a stopped Director needs a new launch, and so a new login. Today a failed login fails the Agent's Task and tells Chief, but an Agent without a Task only becomes stopped. The Director cannot repair a login. Only the user can. TASK-018 has the delay for renewals: 5 seconds, doubling up to 5 minutes.

Modules: `kernel`, `record`, `daemon`, `cli`.

## Scope

- While an Agent of an Operation has a message or a Task waiting, a failed launch is tried again after the delay of TASK-018. Its attempt does not fail.
- The same applies to the Director's first launch.
- Chief is told once when the launches start to fail. `teg status` shows the error and the next try until one succeeds.
- The retries continue after a kernel restart.
- A Task that Chief manages still fails at once, as in M2.

## Acceptance criteria

- Kernel logic: a Director with a waiting notice is launched again after a failed login, and gets the notice once.
- A failing first launch of a Director, a Planner and a Specialist each recover when the login works again.
- Ten failures follow the delays, and give Chief one notice. A later series gives a second one.
- An Agent with nothing waiting is not launched.
- Daemon: stopping the kernel during a login records no failure, as in TASK-047.
- Command test: status shows the error and the time of the next try.

## Validation

Kernel-logic, daemon and command tests.
