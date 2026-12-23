# TASK-040: A closed pull request from earlier work does not block a new one

Status: implemented
Dependencies: none

## Objective

A Goal can use a branch name whose earlier pull request was merged or closed. Delivery opens a new draft.

## Context

Corrects BR-14 in [M02-batch-review.md](../../reviews/M02-batch-review.md). DLV-1, DLV-3; ADR 0015; TASK-028. GitHub allows a new pull request from a head branch whose earlier ones are closed. Checkout preparation already refuses a branch that exists on the remote.

Modules: `adapters/forge-github`, `daemon`, `kernel`, `testkit`.

## Scope

- Before the Task has a recorded pull request, delivery adopts only an open one for its branch, and otherwise opens a draft.
- Once one is recorded, delivery and draft changes find that pull request by its number or node ID. If the user closed or merged it, status shows that, and no second one is opened.
- Several closed pull requests for the branch are no error.

## Acceptance criteria

- Daemon, fake Forge: after a merged pull request and a deleted branch, a second Goal on the same branch ends with its own draft.
- A repeated delivery after a crash still leaves exactly one new pull request.
- A recorded pull request that the user closed is reported and not replaced.
- Adapter, recorded responses: one and several closed pull requests with no open one, and an open one among closed ones.

## Validation

Daemon tests with the fake Forge; adapter tests against recorded responses.
