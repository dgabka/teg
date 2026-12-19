# A Gate passes only on evidence bound to a commit

A statement that "review passed" says nothing about what was reviewed, and changes made afterwards would inherit it. A Gate therefore passes only on evidence that the kernel records against an exact commit. There are three kinds:

| Kind | Evidence |
| --- | --- |
| Verdict | An Agent reports pass or fail with findings for a review or QA Task. The kernel ties the verdict to the commit that Agent examined, and the Agent must not have written any commit in the range. |
| Command | The kernel runs a command such as tests, lint or a build in a sandbox at that commit. Exit code 0 passes. |
| Forge | The kernel reads CI status from the forge for the delivered commit. |

Any later commit is unverified until the Gate runs on it.

## Considered Options

| Option | Why not |
| --- | --- |
| The Director reports that a Gate passed | Nothing ties the report to a commit, and re-verification after a late change depends on the Director noticing. |

## Consequences

- Every fix after a round triggers another round on the fix.
- The user can waive a Gate. Nothing else makes unverified commits count as verified.
