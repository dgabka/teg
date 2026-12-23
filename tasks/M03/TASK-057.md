# TASK-057: Command Gates decide whether a Milestone passes

Status: ready
Dependencies: TASK-054, TASK-056

## Objective

When a segment's Tasks are done, the kernel runs the definition's command Gates at the result commits. The next segment starts only when they pass.

## Context

Implements: GATE-1 to GATE-4 for command Gates. ADR 0013, ADR 0014. ARCHITECTURE step 5 and "Gates". The time limit is a [decision](../BACKLOG.md#decisions-1) of this plan: 30 minutes unless the definition says otherwise. The daemon performs effects one after another, so a long command would hold up messages and token renewal.

Modules: `kernel`, `record`, `daemon`, `protocol`, `cli`.

## Scope

- A Milestone records its base in each repository, the result commit when its segment began. When the segment is done, a round of Gates starts at the head in each repository, and the Operation is verifying.
- A command Gate's definition gains its time limit. It runs in the repository it names, or in every repository of the Operation if it names none, and passes when each run passes. Repositories are compared as in TASK-051. A Gate that names one outside the Operation does not apply, and status says so. Each run is an effect that uses TASK-056. Command Gates run one at a time, beside the effect queue.
- Evidence names the Gate, the repository, the commit, the result and the time. Exit code 0 passes. Any other code, or the time limit, fails.
- The round ends when every Gate has a result. The Milestone passes when all of them pass and no Task of the segment is open. The next segment then starts, or the Operation is delivering.
- When one fails, the Director gets one notice after all have finished, with each failing Gate's output in a file in its private directory.
- `teg status` shows each Milestone's round, commits and Gate results.
- A definition with a verdict Gate waits for TASK-059.

## Acceptance criteria

- Kernel logic: no later Task starts before the Milestone passes. Evidence for another commit does not count. A Gate without a repository fails when one of two repositories fails.
- A Gate that names a repository by HTTPS runs in an Operation started from a Checkout whose remote is SSH.
- A Task added while the round runs keeps a passing round from passing the Milestone.
- Daemon: while a command Gate runs, a message is delivered and tokens are renewed.
- Stopping the kernel during a Gate ends the command and records no result. The next start runs it again.
- Git: a Workspace branch moved during the Gate does not change what is verified.

## Validation

Kernel-logic, daemon and command tests; one Agent integration test on Linux.
