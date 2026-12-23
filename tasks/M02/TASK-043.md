# TASK-043: CI evidence names only current, failing jobs

Status: implemented
Dependencies: none

## Objective

Chief and the Specialist are told only about jobs that failed, and only while that failure stands.

## Context

Corrects BR-17 and BR-18 in [M02-batch-review.md](../../reviews/M02-batch-review.md). GATE-7; TASK-031, TASK-032. A completed run is judged by its own conclusion, and one skipped as a whole fails (ADR 0023). A run waiting for a deployment approval has no conclusion, so its finished jobs decide.

Modules: `adapters/forge-github`, `kernel`.

## Scope

- A skipped job is not listed as failing, and no log is fetched for it.
- In a run waiting for approval, skipped jobs are left out. It passes when the remaining finished jobs passed.
- A run whose jobs were all skipped still fails, with no failing job listed.
- A sent-back Task carries the failure's evidence only if the forge Gate had failed at the delivered commit when Chief sent it back.

## Acceptance criteria

- Adapter, recorded responses: a failed job with two jobs skipped behind it lists one failing job.
- Adapter: a run waiting for approval with a passed and a skipped job passes. With a failed job it fails.
- Kernel logic: after a rerun that passed, and after a waiver, the next Task message has no failure evidence. After a standing failure it does.

## Validation

Adapter tests against recorded responses; kernel-logic tests with the fake Forge.
