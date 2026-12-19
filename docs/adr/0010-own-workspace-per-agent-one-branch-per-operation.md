# Each Agent works in its own Workspace and the kernel combines the results

Several Agents must be able to change one repository at once without breaking each other's work. Each working Agent has its own Workspace, and each Operation has one branch per repository. An Agent starts every Task from that branch's latest state. When the Task is done, the kernel adds its commits to the branch only if they apply on top of it. Otherwise the Agent updates its Workspace and resolves the conflict as part of the Task. Gates run against the branch, and the merge request is opened from it.

## Considered Options

| Option | Why not |
| --- | --- |
| One writer at a time per Operation | Code Tasks run strictly in sequence. |
| All Agents share one Workspace | One Agent's half-finished work breaks another's tests, and a failure cannot be traced to a change. |

## Consequences

- A single Engineer uses the same mechanism with nothing to combine.
- The kernel knows which Task and Agent produced every commit on the branch.
