# A merge request stays a draft until CI passes

CI runs only once a branch is published, and some CI starts only when a merge request exists. Requiring every Gate before publishing would leave a forge Gate waiting for evidence that cannot exist. When the final Milestone's command and verdict Gates pass, the kernel pushes the result commit and opens a draft merge request. It marks the merge request ready, and the Goal ready, only when CI has passed for that same commit. A CI failure returns to the Director, and after the fix every Gate runs again.

## Considered Options

| Option | Why not |
| --- | --- |
| Publish as ready and treat CI as advisory | It gives up the vision's "all required CI checks passing". |
| Push the branch at every Milestone to run CI early | Unverified work becomes visible on the forge, and merge-request-only CI still would not run. |

## Consequences

- Forge Gates apply only after the final Milestone.
- Every merge request for a repository with a CI definition waits for CI, including one from a Task that Chief manages itself. Without a CI definition it is marked ready at once.
- CI that runs only for merge requests is covered, because the draft exists before Teg reads CI.
- CI that is skipped for the branch, waits on a manual job or never reports ends with the user, who can waive the Gate or write a Standing policy.
- A draft is visible on the forge before the Goal is ready.
