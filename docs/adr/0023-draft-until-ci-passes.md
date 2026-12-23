# A merge request stays a draft until CI passes

CI runs only once a branch is published, and some CI starts only when a merge request exists. Requiring every Gate before publishing would leave a forge Gate waiting for evidence that cannot exist. When the final Milestone's command and verdict Gates pass, the kernel pushes the result commit and opens a draft merge request. It marks the merge request ready, and the Goal ready, only when CI has passed for that same commit or the Gate is waived. A CI failure goes to the Supervisor, and after a fix every Gate runs again.

## Considered Options

| Option | Why not |
| --- | --- |
| Publish as ready and treat CI as advisory | It gives up the vision's "all required CI checks passing". |
| Push the branch at every Milestone to run CI early | Unverified work becomes visible on the forge, and merge-request-only CI still would not run. |

## Consequences

- Forge Gates apply only after the final Milestone.
- Every merge request for a repository with a CI definition waits for CI, including one from a Task that Chief manages itself. Without a CI definition it is marked ready at once.
- An Operation's merge requests are marked ready together, once this holds for each. Until then their CI is still read.
- CI that runs only for merge requests is covered, because the draft exists before Teg reads CI.
- Jobs the forge itself treats as optional do not hold the Gate.
- A failure, a run skipped as a whole or CI that never reports goes to the Supervisor, which can send the work back, rerun the failed jobs or ask the user to waive the Gate. A waiver also marks the merge request ready.
- A draft is visible on the forge before the Goal is ready.
