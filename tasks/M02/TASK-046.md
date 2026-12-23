# TASK-046: The architecture text and the dev shell match the code

Status: implemented
Dependencies: none

## Objective

ARCHITECTURE describes how a merge request is found, and the dev shell has every program that the tests run.

## Context

Corrects BR-24 and BR-25 in [M02-batch-review.md](../../reviews/M02-batch-review.md). [ADR 0015](../../docs/adr/0015-kernel-delivers.md) already has the rule that TASK-040 introduced.

Modules: `docs/ARCHITECTURE.md`, `flake.nix`.

## Scope

- ARCHITECTURE "Repositories" states the rule of ADR 0015 in one sentence, or refers to it.
- The dev shell provides `script` and `ps` on Linux.

## Acceptance criteria

- No document says that a merge request is found by its branch name alone.
- On Linux, `script` and `ps` resolve inside `nix develop --ignore-environment`, and the Git adapter tests pass in `nix develop`.

## Validation

The Git adapter tests in the dev shell on Linux.
