# TASK-031: The GitHub adapter reports CI results for a commit

Status: implemented
Dependencies: TASK-028

## Objective

The GitHub adapter reads every CI result for an exact commit through `gh api` and reports each as passed, failed or pending under GATE-7.

## Context

Implements: GATE-7 for GitHub, with ARCHITECTURE "Gates". RESEARCH "GitHub check results" gives the calls and their fields, the status list that reads `pending` when empty, and that `pull_request` runs test the merge result but are filed under the head commit. The last paragraph of RESEARCH "GitHub required checks" covers skipped runs, `continue-on-error` jobs and jobs waiting for approval. TESTING: recorded responses for a hidden pipeline, a pending check, an older passing result and a merge-result pipeline.

Modules: `adapters/forge-github`.

## Scope

- Each workflow run for the commit is one result, at its latest attempt, judged by its own conclusion. Of several runs of one workflow for one event, only the newest counts.
- A run waiting for a deployment approval is judged by its finished jobs, leaving out the waiting one.
- Check runs that belong to no workflow run, latest per name, and commit statuses, latest per context, count one by one. An empty status list means no statuses.
- `success` and `neutral` pass, and every other conclusion, `skipped` included, fails. A status's `pending` waits, and `failure` and `error` fail.
- Every page is read. A failed run carries its failing jobs' IDs and names.

## Acceptance criteria

Recorded responses give the expected results for:

- a workflow defined but not yet run: no result;
- a pending check, and a queued run;
- a passing result on the previous commit only;
- a merge-result run filed under the head commit;
- a run with a job waiting for approval, once with its other jobs passed and once with one failed;
- a failing `continue-on-error` job in a successful run;
- a run whose jobs were all skipped;
- another App's failed check run, and a failed commit status;
- `pending` with an empty status list;
- runs over two pages.

## Validation

Adapter tests against recorded responses.
