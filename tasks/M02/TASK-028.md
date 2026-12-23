# TASK-028: Delivery opens one draft pull request

Status: implemented
Dependencies: TASK-027

## Objective

After the push, the kernel opens a draft pull request from the Goal's branch into the Task's base branch through the user's `gh` login, or finds the one it opened before.

## Context

Implements: DLV-1 for the pull request, DLV-3, and the M1 contract that intent is recorded before a merge request is created. ADR 0015: a merge request is found by its branch name. TESTING "Failure injection": delivery finds a merge request opened before it was recorded. Backlog M2 decisions: `gh api` for REST and GraphQL, and `gh` in the Nix dev shell. ARCHITECTURE "Repositories": the title is Chief's for the Goal, and the description is the accepted attempt's summary; DLV-10 applies to both. CODEBASE "Ports": Forge joins the ports in M2, with a fake in `testkit`.

Modules: `kernel`, a new `adapters/forge-github`, `protocol`, `record`, `daemon`, `cli`, `testkit`; `flake.nix`, CODEBASE and the architecture test.

## Scope

- The Forge port and its fake. The GitHub adapter is the only module that runs `gh`. It passes `--hostname` for hosts other than github.com, and takes an injected runner so tests replay recorded responses.
- Adapter methods: find the pull request for a head branch, open a draft, and update its description.
- After the push, an effect finds or opens the draft into the base branch that TASK-022 recorded. A later delivery updates its description.
- A done report for a Task delivered as a pull request is rejected, with a reason the Specialist sees, when its summary has the word Teg or an ID that TASK-036 checks for.
- A failed forge call is recorded, shown in status and retried after 30 seconds.
- `teg status` shows the pull request as a draft waiting for CI.

Excluded: marking it ready and reading CI (TASK-029, TASK-030).

## Acceptance criteria

- Kernel logic, fake Forge: the effect repeated after a crash, before or after the forge created the pull request, leaves exactly one.
- A second delivery updates the same pull request.
- Kernel logic: a summary naming Teg or the Task's ID is rejected for a pull request, and accepted for a local branch.
- Adapter, recorded responses: opening a draft, finding an existing pull request, and a `gh` failure returned as an error rather than thrown.
- The architecture test covers the new module.

## Validation

Kernel-logic tests with the fake Forge; adapter tests against recorded responses.
