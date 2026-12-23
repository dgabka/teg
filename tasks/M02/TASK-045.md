# TASK-045: Stopping the kernel ends its remote Git commands

Status: implemented
Dependencies: none

## Objective

A stopped kernel leaves no Git command running, and the next start repeats the interrupted effect.

## Context

Corrects BR-23 in [M02-batch-review.md](../../reviews/M02-batch-review.md). TASK-041 runs each command that contacts a remote in its own session, so the terminal's signals do not reach it. Node emits no `exit` event when a signal ends the process.

Modules: `adapters/git`, `daemon`.

## Scope

- On SIGINT, SIGTERM or SIGHUP the kernel ends the running remote command with its child processes, starts no further effect and exits.
- The interrupted effect records no result and stays pending. An interrupted fetch does not fail its Task.
- A second signal also leaves no Git command behind.
- Excluded: SIGKILL and host loss, which are M6.

## Acceptance criteria

- Daemon process, with a server that never answers: after each of the three signals, during `ls-remote`, a clone and a push, the kernel exits within 5 seconds and no Git process is left.
- After a restart with a reachable remote, the same Task gets its checkout, and the same push is delivered once.
- Two SIGINTs in quick succession leave no Git process.

## Validation

Daemon tests that run the kernel as a child process, on Linux and macOS.
