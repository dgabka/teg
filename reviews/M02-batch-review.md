# M2 batch review

Review of the M2 implementation, `07ce41a` to `760b8b2` on top of `fd8d9cc`, against [BACKLOG.md](../tasks/BACKLOG.md), the M2 tickets and the approved design. Locations refer to `760b8b2`. Finding numbers continue from [M01-batch-review.md](M01-batch-review.md).

Verdict: **blocked** by BR-11 to BR-16. The manual runs of [TASK-035](../tasks/M02/TASK-035.md) should follow their corrections.

## Critical

### BR-11 · A Git failure while delivering or cleaning up stops the kernel for good

- **Location:** `src/adapters/git/index.ts:306`, `:313`, `:412`; `src/daemon/index.ts:210`, `:379`, `:437`, `:486`.
- **Requirement:** TASK-020 and TASK-023: each effect is safe to repeat after a restart. REC-9: a Workspace that cannot be removed is kept and reported.
- **Impact:** `deliverBranch` and `removeWorkspace` throw on an ordinary Git refusal, and the daemon exits. The effect stays pending, so every later start fails too, for all Goals. Reproduced with:
  - a local Goal on branch `docs/typo` after an accepted Goal on `docs`;
  - a branch an Agent created below the Goal's branch;
  - accepting a Goal whose clean Workspace has an initialised submodule, is locked, or has its branch checked out in a second worktree.
- **Correction:** Both operations return a failure that the kernel records and shows. The kernel keeps running and starts again: [TASK-037](../tasks/M02/TASK-037.md).

## Major

### BR-12 · A send-back that needs no new commit loses the delivery

- **Location:** `src/kernel/commands/report-outcome.ts:89`, `:144–149`; `src/kernel/commands/forge-gate.ts:11–15`; `src/record/index.ts:472`.
- **Requirement:** DLV-4, DLV-9; GOV-7; TASK-023: COMMIT is omitted only when nothing was delivered.
- **Impact:** On GitHub, a ready Goal whose Specialist answers "no change needed" stays open with nothing pending, and accept, waive and rerun are all refused. After a CI failure, a report without a commit also blocks rerun and waiver, the two remaining options for a flaky test. For a local branch the Goal becomes ready again but forgets its branch: acceptance refuses the delivered commit and succeeds without one.
- **Correction:** Such an attempt leaves the delivered commit and its Gate as they were: [TASK-038](../tasks/M02/TASK-038.md).

### BR-13 · A failed CI read counts as missing CI

- **Location:** `src/kernel/commands/forge-gate.ts:92`, `:105–106`, `:131`.
- **Requirement:** GATE-7, GATE-11; TASK-028: a failed forge call is recorded, shown in status and retried.
- **Impact:** The error is dropped, so status shows only `waiting`. With `gh` lacking access to Actions, the Gate fails after 10 minutes with "No CI result arrived". One failed call at the 2-hour limit, for example when the host wakes from sleep, fails the Gate even if CI passed. Neither failure can be rerun, so only a waiver or a new commit recovers it.
- **Correction:** Only a successful read can expire a limit, and status shows the read error: [TASK-039](../tasks/M02/TASK-039.md).

### BR-14 · A branch name used by an earlier pull request blocks delivery

- **Location:** `src/adapters/forge-github/index.ts:121–126`; `src/daemon/index.ts:230–236`; `src/record/index.ts:393`.
- **Requirement:** DLV-1; ADR 0015: a merge request is found by its branch name, which is unique.
- **Impact:** Branch names are reserved only until acceptance, and the lookup includes closed pull requests. After `fix/typo` is merged and its branch deleted, the next Goal on `fix/typo` pushes its commit, finds the merged pull request and retries every 30 seconds without end. No pull request opens, and Chief is not told.
- **Correction:** Delivery ignores closed pull requests that the Task did not open: [TASK-040](../tasks/M02/TASK-040.md).

### BR-15 · A Git credential prompt stalls every Agent

- **Location:** `src/adapters/git/index.ts:10–15`, `:393–403`; `src/daemon/index.ts:306`.
- **Requirement:** TASK-027: other push failures are recorded, shown in status and retried.
- **Impact:** The kernel runs in a foreground terminal, and Git asks for missing HTTPS credentials there. Reproduced: `pushBranch` waits at `Username for …`, and has no time limit. All effects share one queue, so launches, messages and token renewals stop for every Agent while status shows the push as pending. An expired credential is enough, whatever the README's setup. A remote that stops responding has the same effect (inferred).
- **Correction:** Remote Git commands never prompt and have a time limit: [TASK-041](../tasks/M02/TASK-041.md).

### BR-16 · A renamed remote branch makes the repository permanently unavailable

- **Location:** `src/adapters/git/index.ts:247`.
- **Requirement:** TASK-022: a Task starts at the head of the default branch.
- **Impact:** The fetch keeps refs that the remote has deleted. Once `feature` has been fetched, then deleted and followed by `feature/a`, Git cannot store the new ref. Every later Task for that repository fails as `repository-unavailable`, although the remote is reachable. The refspec dates from M1, but M2 points it at the forge, where such changes are routine.
- **Correction:** Deleted source refs do not affect later fetches: [TASK-042](../tasks/M02/TASK-042.md).

## Minor

### BR-17 · Skipped jobs count as failing jobs

- **Location:** `src/adapters/forge-github/ci.ts:81–83`.
- **Requirement:** GATE-7; TASK-032: the log of each failing job.
- **Impact:** When `test` fails, the jobs skipped behind it are reported as failing with "log unavailable". A run that waits for a deployment approval fails the Gate if any other job was skipped, although a completed run with the same jobs would pass.
- **Correction:** [TASK-043](../tasks/M02/TASK-043.md).

### BR-18 · A sent-back Task repeats a CI failure that was resolved

- **Location:** `src/kernel/commands/dispatch.ts:16`, `:36`.
- **Requirement:** TASK-032: a Task sent back after the failure gets its logs.
- **Impact:** If a rerun passed or the user waived the Gate, a later send-back for another reason still tells the Specialist "Forge Gate failed", with the old logs.
- **Correction:** [TASK-043](../tasks/M02/TASK-043.md).

### BR-19 · Chief cannot read the state of a GitHub delivery

- **Location:** `src/protocol/index.ts:183`; `src/kernel/index.ts:51–56`.
- **Requirement:** TASK-024: the tool returns results and delivery. ATT-3.
- **Impact:** `list_goals` leaves out the push and pull request, and reports `delivery: null` for a ready GitHub Goal. Asked about a pull request, Chief has only old notices.
- **Correction:** [TASK-044](../tasks/M02/TASK-044.md).

### BR-20 · Branch names can carry Teg's identifiers

- **Location:** `src/kernel/commands/task.ts:41`, `:54`, `:61`.
- **Requirement:** DLV-10; ARCHITECTURE "Repositories": the kernel refuses a branch name that mentions Teg's identifiers.
- **Impact:** A branch is checked only for the word Teg. A title is also checked for attempt and Agent IDs, but not for those of earlier Goals and Tasks. Chief sees all four kinds in `list_goals`, and can publish them.
- **Correction:** [TASK-044](../tasks/M02/TASK-044.md).

### BR-21 · A daemon test depends on timing

- **Location:** `src/daemon/index.test.ts:612`.
- **Requirement:** TASK-035: the full suite passes.
- **Impact:** The test expects checkout failures in submission order. A repository that cannot be identified now fails during submission, before the previous Task's queued fetch. The test failed on both runs on macOS.
- **Correction:** Compare the failures per Task: [TASK-042](../tasks/M02/TASK-042.md).

### BR-22 · The backlog again records no status or commits

- **Location:** `tasks/BACKLOG.md`, M2 tickets.
- **Requirement:** DEVELOPMENT §7, as in BR-05.
- **Impact:** Every M2 ticket reads `ready` with no commit, so acceptance cannot trace a ticket to its implementation.
- **Correction:** Record each implemented ticket's status, commits and this review.

## Verification

On macOS at `760b8b2`, with the lockfile's dependencies and Bun 1.4.5 from nixpkgs, type checking, lint and the protocol tests on Bun pass. Of the 254 unit and architecture tests, 253 pass; the other is BR-21. BR-11 to BR-20 were reproduced or read directly from the code, except where marked inferred.

Not verified: the integration, conformance and scenario suites, which need Linux, and the GitHub check and real-model run that TASK-035 still lists as pending.
