# TASK-033: Chief reruns failed CI jobs

Status: implemented
Dependencies: TASK-030, TASK-031

## Objective

Chief reruns the failed jobs behind a failed forge Gate. The Gate returns to pending, and the rerun's results replace the failed ones.

## Context

Implements: the rerun option of DLV-4. ARCHITECTURE "Gates": the Supervisor can rerun the failed workflow runs. Backlog M2 decisions: no cap on reruns before the retry Limit in M6. GitHub's `POST /repos/{owner}/{repo}/actions/runs/{run_id}/rerun-failed-jobs` reruns the failed jobs and the jobs that depend on them.

Modules: `protocol`, `record`, `kernel`, `adapters/forge-github`, `daemon`, `extension`.

## Scope

- A Chief tool, journaled as in TASK-024, naming the Task.
- Allowed when the forge Gate at the current delivered commit has failed and a failing result is a workflow run. Otherwise rejected, for example when only a commit status failed or nothing reported.
- An effect asks the forge to rerun each failed run's failed jobs. The Gate is then pending, the 2-hour limit counts again from the rerun, and reading resumes.
- `teg status` shows the rerun.

## Acceptance criteria

- Kernel logic, fake Forge and Clock: after a rerun the Gate passes on the rerun's results, or fails 2 hours after the rerun without them.
- A rerun after a status-only failure, after the first-result limit, or of a passed Gate is rejected and requests nothing.
- The rerun effect repeated after a crash starts no second rerun of a run that is already running again.
- Adapter, recorded responses: the rerun request, and the forge refusing a run that is in progress.

## Validation

Kernel-logic tests with the fake Forge and Clock; adapter tests against recorded responses.
