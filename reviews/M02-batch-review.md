# M2 batch review

Review of the M2 implementation, `07ce41a` to `760b8b2` on top of `fd8d9cc`, against [BACKLOG.md](../tasks/BACKLOG.md), the M2 tickets and the approved design. The corrections are `665577f` and `dbefdc0` to `c71a5f9`. Locations of BR-11 to BR-22 refer to `760b8b2`, those of BR-23 to BR-26 to `cf0042d`, and that of BR-27 to `c71a5f9`. Finding numbers continue from [M01-batch-review.md](M01-batch-review.md).

Verdict: **approved**. BR-11 to BR-25 are corrected. BR-27 is minor and open, and BR-26 is optional. M2's acceptance still needs the manual runs of [TASK-035](../tasks/M02/TASK-035.md).

## Critical

### BR-11 · A Git failure while delivering or cleaning up stops the kernel for good

- **Location:** `src/adapters/git/index.ts:306`, `:313`, `:412`; `src/daemon/index.ts:210`, `:379`, `:437`, `:486`.
- **Requirement:** TASK-020 and TASK-023: each effect is safe to repeat after a restart. REC-9: a Workspace that cannot be removed is kept and reported.
- **Impact:** `deliverBranch` and `removeWorkspace` throw on an ordinary Git refusal, and the daemon exits. The effect stays pending, so every later start fails too, for all Goals. Reproduced with:
  - a local Goal on branch `docs/typo` after an accepted Goal on `docs`;
  - a branch an Agent created below the Goal's branch;
  - accepting a Goal whose clean Workspace has an initialised submodule, is locked, or has its branch checked out in a second worktree.
- **Correction:** Both operations return a failure that the kernel records and shows. The kernel keeps running and starts again: [TASK-037](../tasks/M02/TASK-037.md). Corrected in `665577f`.

## Major

### BR-12 · A send-back that needs no new commit loses the delivery

- **Location:** `src/kernel/commands/report-outcome.ts:89`, `:144–149`; `src/kernel/commands/forge-gate.ts:11–15`; `src/record/index.ts:472`.
- **Requirement:** DLV-4, DLV-9; GOV-7; TASK-023: COMMIT is omitted only when nothing was delivered.
- **Impact:** On GitHub, a ready Goal whose Specialist answers "no change needed" stays open with nothing pending, and accept, waive and rerun are all refused. After a CI failure, a report without a commit also blocks rerun and waiver, the two remaining options for a flaky test. For a local branch the Goal becomes ready again but forgets its branch: acceptance refuses the delivered commit and succeeds without one.
- **Correction:** Such an attempt leaves the delivered commit and its Gate as they were: [TASK-038](../tasks/M02/TASK-038.md). Corrected in `dbefdc0`.

### BR-13 · A failed CI read counts as missing CI

- **Location:** `src/kernel/commands/forge-gate.ts:92`, `:105–106`, `:131`.
- **Requirement:** GATE-7, GATE-11; TASK-028: a failed forge call is recorded, shown in status and retried.
- **Impact:** The error is dropped, so status shows only `waiting`. With `gh` lacking access to Actions, the Gate fails after 10 minutes with "No CI result arrived". One failed call at the 2-hour limit, for example when the host wakes from sleep, fails the Gate even if CI passed. Neither failure can be rerun, so only a waiver or a new commit recovers it.
- **Correction:** Only a successful read can expire a limit, and status shows the read error: [TASK-039](../tasks/M02/TASK-039.md). Corrected in `b318624`.

### BR-14 · A branch name used by an earlier pull request blocks delivery

- **Location:** `src/adapters/forge-github/index.ts:121–126`; `src/daemon/index.ts:230–236`; `src/record/index.ts:393`.
- **Requirement:** DLV-1; ADR 0015: a merge request is found by its branch name, which is unique.
- **Impact:** Branch names are reserved only until acceptance, and the lookup includes closed pull requests. After `fix/typo` is merged and its branch deleted, the next Goal on `fix/typo` pushes its commit, finds the merged pull request and retries every 30 seconds without end. No pull request opens, and Chief is not told.
- **Correction:** Delivery ignores closed pull requests that the Task did not open: [TASK-040](../tasks/M02/TASK-040.md). Corrected in `7d9c12d`.

### BR-15 · A Git credential prompt stalls every Agent

- **Location:** `src/adapters/git/index.ts:10–15`, `:393–403`; `src/daemon/index.ts:306`.
- **Requirement:** TASK-027: other push failures are recorded, shown in status and retried.
- **Impact:** The kernel runs in a foreground terminal, and Git asks for missing HTTPS credentials there. Reproduced: `pushBranch` waits at `Username for …`, and has no time limit. All effects share one queue, so launches, messages and token renewals stop for every Agent while status shows the push as pending. An expired credential is enough, whatever the README's setup. A remote that stops responding has the same effect (inferred).
- **Correction:** Remote Git commands never prompt and have a time limit: [TASK-041](../tasks/M02/TASK-041.md). Corrected in `3b24275`.

### BR-16 · A renamed remote branch makes the repository permanently unavailable

- **Location:** `src/adapters/git/index.ts:247`.
- **Requirement:** TASK-022: a Task starts at the head of the default branch.
- **Impact:** The fetch keeps refs that the remote has deleted. Once `feature` has been fetched, then deleted and followed by `feature/a`, Git cannot store the new ref. Every later Task for that repository fails as `repository-unavailable`, although the remote is reachable. The refspec dates from M1, but M2 points it at the forge, where such changes are routine.
- **Correction:** Deleted source refs do not affect later fetches: [TASK-042](../tasks/M02/TASK-042.md). Corrected in `0934f0a`.

## Minor

### BR-17 · Skipped jobs count as failing jobs

- **Location:** `src/adapters/forge-github/ci.ts:81–83`.
- **Requirement:** GATE-7; TASK-032: the log of each failing job.
- **Impact:** When `test` fails, the jobs skipped behind it are reported as failing with "log unavailable". A run that waits for a deployment approval fails the Gate if any other job was skipped, although a completed run with the same jobs would pass.
- **Correction:** [TASK-043](../tasks/M02/TASK-043.md). Corrected in `f48d431`.

### BR-18 · A sent-back Task repeats a CI failure that was resolved

- **Location:** `src/kernel/commands/dispatch.ts:16`, `:36`.
- **Requirement:** TASK-032: a Task sent back after the failure gets its logs.
- **Impact:** If a rerun passed or the user waived the Gate, a later send-back for another reason still tells the Specialist "Forge Gate failed", with the old logs.
- **Correction:** [TASK-043](../tasks/M02/TASK-043.md). Corrected in `f48d431`.

### BR-19 · Chief cannot read the state of a GitHub delivery

- **Location:** `src/protocol/index.ts:183`; `src/kernel/index.ts:51–56`.
- **Requirement:** TASK-024: the tool returns results and delivery. ATT-3.
- **Impact:** `list_goals` leaves out the push and pull request, and reports `delivery: null` for a ready GitHub Goal. Asked about a pull request, Chief has only old notices.
- **Correction:** [TASK-044](../tasks/M02/TASK-044.md). Corrected in `cf0042d`.

### BR-20 · Branch names can carry Teg's identifiers

- **Location:** `src/kernel/commands/task.ts:41`, `:54`, `:61`.
- **Requirement:** DLV-10; ARCHITECTURE "Repositories": the kernel refuses a branch name that mentions Teg's identifiers.
- **Impact:** A branch is checked only for the word Teg. A title is also checked for attempt and Agent IDs, but not for those of earlier Goals and Tasks. Chief sees all four kinds in `list_goals`, and can publish them.
- **Correction:** [TASK-044](../tasks/M02/TASK-044.md). Corrected in `cf0042d`.

### BR-21 · A daemon test depends on timing

- **Location:** `src/daemon/index.test.ts:612`.
- **Requirement:** TASK-035: the full suite passes.
- **Impact:** The test expects checkout failures in submission order. A repository that cannot be identified now fails during submission, before the previous Task's queued fetch. The test failed on both runs on macOS.
- **Correction:** Compare the failures per Task: [TASK-042](../tasks/M02/TASK-042.md). Corrected in `0934f0a`.

### BR-22 · The backlog again records no status or commits

- **Location:** `tasks/BACKLOG.md`, M2 tickets.
- **Requirement:** DEVELOPMENT §7, as in BR-05.
- **Impact:** Every M2 ticket reads `ready` with no commit, so acceptance cannot trace a ticket to its implementation.
- **Correction:** Each implemented ticket records its status, commits and this review. Corrected in the commit that records the approval.

### BR-23 · Stopping the kernel does not stop its remote Git commands

- **Location:** `src/adapters/git/index.ts:72`; `src/daemon/index.ts:533–536`, `:563–564`.
- **Requirement:** TASK-041: a remote command and its child processes end. README step 6: the foreground kernel stops with Ctrl+C.
- **Impact:** Remote commands now run in a session of their own, so signals from the terminal no longer reach them.
  - Ctrl+C waits for the running command, for up to 15 minutes. With an unresponsive remote, `close()` took 58 seconds and the Task then failed as `repository-unavailable`.
  - A second Ctrl+C or a closed terminal ends the kernel by signal, which skips its `exit` handler. Git keeps running without a limit. If the kernel restarts meanwhile, two fetches into one checkout collide and the Task fails. Two concurrent fetches failed one of the two in each of three runs.
- **Correction:** Stopping the kernel ends the command and leaves its effect pending: [TASK-045](../tasks/M02/TASK-045.md). Corrected in `c45e6e0`.

### BR-24 · ARCHITECTURE still finds a merge request by its branch name

- **Location:** `docs/ARCHITECTURE.md:138`.
- **Requirement:** AGENTS "Documentation": one authoritative location for each fact.
- **Impact:** It says that a merge request is found by its branch name, which is unique to the Operation. ADR 0015 and the code now adopt only an open one, and find a recorded one by its number. M11 and M12 will build their forges from this text.
- **Correction:** [TASK-046](../tasks/M02/TASK-046.md). Corrected in `c71a5f9`.

### BR-25 · The dev shell lacks two programs that the tests run

- **Location:** `flake.nix:12`; `src/adapters/git/index.test.ts:423`, `:460`.
- **Requirement:** TASK-035: the full suite passes on Linux. The README gives `nix develop` as the environment.
- **Impact:** Two tests of remote Git commands run `script` and `ps`. With only the dev shell's programs, both fail with `ENOENT`. They pass on a host that has them installed.
- **Correction:** [TASK-046](../tasks/M02/TASK-046.md). Corrected in `c71a5f9`.

### BR-27 · Stopping the kernel during a model login fails the Task

- **Location:** `src/daemon/index.ts:335–338`, `:569`; `src/adapters/model-login/index.ts:21–25`.
- **Requirement:** ARCHITECTURE "Recovery": the Record is the intent, and a restart repeats an unfinished effect.
- **Impact:** A signal from the terminal also reaches the kernel's other child processes. If it ends `pi auth print-bearer-token` while an Agent launches, the kernel records a failed login before it exits, and the Task fails for good. Ctrl+C has done this since M1. A closed terminal does it since `c45e6e0`, which handles SIGHUP: before, the effect stayed pending. Both were reproduced. The call lasts seconds, so the window is short. A CI log being fetched is likewise recorded as unavailable (inferred).
- **Correction:** Once the kernel is stopping, an interrupted command records no result: [TASK-047](../tasks/M02/TASK-047.md).

## Suggestions

### BR-26 · Renew model tokens while a clone runs

- **Location:** `src/adapters/git/index.ts:54`; `src/kernel/commands/model-token.ts:10`; `src/daemon/index.ts:310`.
- **Impact:** A clone or fetch may take 15 minutes, and token renewal waits behind it in the one effect queue. Renewal starts six minutes before a token expires, so a longer transfer lets the tokens of running Agents expire (inferred). The queue dates from M1, and M4 runs more Agents at once.
- **Correction:** Decide when planning M4 whether renewals leave the queue.

## Verification

At `c71a5f9`, type checking, lint and the protocol tests on Bun pass. All 330 unit and architecture tests pass on macOS and on Linux, the latter in a privileged aarch64 container with only the flake's dev shell.

The integration, conformance and scenario suites pass on Linux, except that "Pi cancels overflow compaction" fails now and then with "Pi did not settle". It also failed 1 of 12 runs at `fd8d9cc`, so M2 did not cause it.

A Record written by `760b8b2` with a sent-back Task upgrades to the current schema with its events intact, and its forge Gate resumes.

Not verified: the GitHub check and the real-model run that TASK-035 still lists as pending.
