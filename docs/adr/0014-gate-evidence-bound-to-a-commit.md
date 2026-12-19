# A Gate passes only on evidence bound to a commit

A statement that "review passed" says nothing about what was reviewed, and changes made afterwards would inherit it. A Gate therefore passes only on evidence that the kernel records against an exact commit. There are three kinds:

| Kind | Evidence |
| --- | --- |
| Verdict | An Agent reports pass or fail with findings for a review or QA Task. The verdict covers the range from the Milestone's base to the commit the Agent examined, and the Agent must not have written any commit in that range. |
| Command | The kernel runs a command such as tests, lint or a build on a clean copy of the commit, in a sandbox without credentials. Exit code 0 passes. |
| Forge | The kernel reads CI from the forge. A check counts only if it ran on the delivered commit or on a merge result built from it. |

After any new commit, every Gate of the Milestone must pass again at the new head.

## Considered Options

| Option | Why not |
| --- | --- |
| The Director reports that a Gate passed | Nothing ties the report to a commit, and re-verification after a late change depends on the Director noticing. |

## Consequences

- Every fix triggers another round. Tests and QA run again in full. The same reviewer can be resumed to check the fix and its earlier findings, and its new verdict covers the whole range.
- The user can waive a Gate. Nothing else makes unverified commits count as verified.
