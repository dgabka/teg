# TASK-042: Deleted remote branches do not break later fetches

Status: implemented
Dependencies: none

## Objective

Preparing a checkout succeeds whatever branches the remote has deleted or renamed since the last fetch.

## Context

Corrects BR-16 and BR-21 in [M02-batch-review.md](../../reviews/M02-batch-review.md). TASK-022. Teg's checkout copies the source's refs to `refs/teg-source/`. Git cannot store `feature/a` while a stale `feature` remains there. The source is either the repository's address or the user's Checkout.

Modules: `adapters/git`, `daemon` tests.

## Scope

- A fetch drops source refs that the source no longer has. Workspace branches, delivered branches and commits in the kernel repository are unaffected.
- Fetching alternately from the address and from a Checkout works when their branch names conflict.
- The daemon test of invalid Task sources compares each Task's failure without relying on their order.

## Acceptance criteria

- Git: `feature` replaced by `feature/a` at the address, and the reverse, both prepare the checkout at the new head.
- Git: a Checkout holding `feature` and an address holding `feature/a` can be fetched in turn.
- An existing Workspace keeps its branch and commit.
- The test of invalid Task sources passes in 20 consecutive runs on Linux and macOS.

## Validation

Git-layer and daemon tests.
