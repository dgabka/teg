# TASK-030: CI results decide the forge Gate

Status: implemented
Dependencies: TASK-029

## Objective

While the draft pull request waits for CI, the kernel reads the delivered commit's results about every 30 seconds. When every result passes, it marks the pull request ready. A failed result or an expired time limit fails the forge Gate.

## Context

Implements: GATE-7 and GATE-11 in the kernel, and reading CI under DLV-4. ADRs 0014, 0023. ARCHITECTURE "Gates": the two limits, and no reading once the pull request is ready. Backlog M2 decisions: the kernel polls, having no public address for webhooks.

Modules: `kernel`, `record`, `daemon`, `cli`, `testkit`.

## Scope

- The Forge port reports the results for an exact commit, each passed, failed or pending, with a name and a link. TASK-031 maps GitHub's results onto these.
- Configuration sets both limits, by default 10 minutes and 2 hours. They count from when the draft pull request exists at the delivered commit, and a new delivery restarts them.
- The Gate passes when two consecutive reads find the same results, at least one and all passed. GitHub creates runs asynchronously, so a single read can miss one.
- It fails when every result has finished and one failed, when nothing reports within the first limit, or when a result is still pending at the second. The failure is recorded with its failing results or its limit, and reading stops until a rerun or a new delivery.
- A pass marks the pull request ready as TASK-029 does.
- After a restart, reading resumes from the recorded times.
- `teg status` shows the Gate as waiting, pending, passed, or failed with its failing results.

## Acceptance criteria

- Kernel logic, fake Forge and Clock: a pass, a failure, each limit, a run that appears between two reads, and a restart between reads.
- Results for another commit never count.
- Nothing is read after the pull request is ready.

## Validation

Kernel-logic and daemon tests with the fake Forge and Clock.
