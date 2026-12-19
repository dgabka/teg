# A repository only the kernel writes holds every accepted commit

Worktrees share one Git directory that every Agent in the repository can write. An Agent can move a branch between a Gate passing and the push, or delete stored commits, and restoring afterwards cannot undo a push of the wrong commit. For each repository the kernel therefore keeps a second repository that no Agent can write. When it accepts a Task's commits it copies them there, and the Operation's result is a commit recorded there. Gates and pushes use exact commit IDs from it, never a branch name from the shared checkout.

## Considered Options

| Option | Why not |
| --- | --- |
| Restore branches after an Agent moves them | A revision can change between verification and publication. |
| A separate clone per Workspace | It removes the shared Git directory, but the user prefers managed worktrees. |

## Consequences

- Accepting a Task is all or nothing: the commits either build directly on the current result and are copied and recorded, or nothing changes.
- A damaged checkout is rebuilt from the kernel repository.
- Branches in the checkout are a convenience that the kernel resets from the Record.
