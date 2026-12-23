# TASK-047: Stopping the kernel records no failure for a command it interrupts

Status: implemented
Dependencies: none

## Objective

A model login or forge call that ends because the kernel is stopping leaves its effect pending, and the next start repeats it.

## Context

Corrects BR-27 in [M02-batch-review.md](../../reviews/M02-batch-review.md). A signal from the terminal reaches every process in the kernel's process group, including `pi` and `gh`. Both adapters return an ended process as an ordinary error, which the kernel records. TASK-045 covers remote Git commands.

Modules: `daemon`, and `adapters/model-login` or `adapters/forge-github` if they need it.

## Scope

- Once the kernel is stopping, a failed model login, forge call or job log read is not recorded, and its effect stays pending.
- A success that arrives while the kernel is stopping may still be recorded.
- A failure while the kernel is running is recorded as before.

## Acceptance criteria

- Daemon process in its own process group, with a `pi` that waits: after SIGINT and after SIGHUP to the group, the Task is still assigned and its login effect pending. The next start launches its Agent.
- The same signals during a job log read leave the log effect pending, and the next start fetches the log.
- A login that fails without a signal still fails the Task.

## Validation

Daemon tests that run the kernel as a child process, on Linux and macOS.
