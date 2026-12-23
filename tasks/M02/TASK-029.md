# TASK-029: A delivered commit without CI is marked ready at once

Status: implemented
Dependencies: TASK-028

## Objective

The kernel decides from the delivered commit whether the repository has CI. Without CI it marks the pull request ready, and the Goal becomes ready. With CI the pull request stays a draft for TASK-030.

## Context

Implements: GATE-11 for the CI definition, DLV-6, and marking ready under DLV-4. ADR 0023; ARCHITECTURE "Gates". Backlog M2 decisions: the `yaml` package, which reads `on:` as a key, becomes a runtime dependency. GitHub's GraphQL `markPullRequestReadyForReview` and `convertPullRequestToDraft` take the pull request's node ID.

Modules: `kernel`, `adapters/git`, `adapters/forge-github`, `record`, `daemon`, `cli`; `package.json` and CODEBASE "Dependencies".

## Scope

- The Git port reads the delivered commit's workflow files from the kernel repository: the `.yml` and `.yaml` files directly in `.github/workflows/`.
- The kernel counts a workflow whose `on`, as a string, list or map, includes `push`, `pull_request` or `pull_request_target`, whatever its branch and path filters. A file it cannot parse counts too.
- Without CI, an effect marks the pull request ready, and a command records it and makes the Goal ready. Chief's ready notice names the pull request.
- With CI, `teg status` shows the forge Gate waiting.
- Before a new commit goes to a ready pull request, the kernel returns it to draft.

## Acceptance criteria

- Kernel logic, Git fixtures: `on: push`, `on: [pull_request]`, a map with `pull_request_target`, and an unparsable file count as CI. A workflow only on `workflow_dispatch`, a file in a subdirectory and a `.json` file do not.
- Without CI, the pull request is marked ready once, also across a restart.
- After a ready Goal's Task is sent back, the pull request is a draft before the new commit is pushed.
- Adapter, recorded responses: marking ready and returning to draft.

## Validation

Kernel-logic tests with Git fixtures and the fake Forge; adapter tests against recorded responses.
