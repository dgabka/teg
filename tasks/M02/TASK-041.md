# TASK-041: Remote Git commands never prompt and always end

Status: implemented
Dependencies: none

## Objective

A Git command that contacts a remote fails within a time limit rather than waiting for input or for an unresponsive host.

## Context

Corrects BR-15 in [M02-batch-review.md](../../reviews/M02-batch-review.md). TASK-022, TASK-027. One queue runs every effect, so a waiting command also holds up launches, messages and token renewals.

Modules: `adapters/git`.

## Scope

- `ls-remote`, `clone`, `fetch` and `push` to a repository's address run without terminal, askpass or SSH prompts. The user's credential helpers, SSH configuration and agent keep working.
- Each has a time limit, longer for clone and fetch than for `ls-remote` and push. At the limit the command and its child processes end.
- A push that needs input or times out is a failed push, retried after 30 seconds. The other commands return `repository-unavailable`.
- A push that reached the remote before its time limit counts as pushed when it is repeated.

## Acceptance criteria

- Git, in a pseudo-terminal, against a local HTTP server that answers 401: push and `ls-remote` return a failure and print no prompt.
- A server that accepts the connection and never answers ends each command at its limit, with no process left.
- A configured credential helper is still used.
- Daemon: another Agent's message is delivered after a push has failed this way.

## Validation

Git-layer and daemon tests.
