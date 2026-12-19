# Workspaces are worktrees of checkouts that Teg owns

The user's checkouts are read-only, and a worktree linked to one would write into its Git directory. Teg therefore keeps its own checkout of every repository it works on, in its own location, and creates each Workspace as a Git worktree of that checkout.

## Considered Options

| Option | Why not |
| --- | --- |
| A separate clone per Workspace, borrowing objects from a Teg-owned mirror | Each Workspace would have a private Git directory, but the user prefers managed worktrees, as in Firstmate. |
| Worktrees of the user's checkouts | They write into the checkout's Git directory. |

## Consequences

- Agents working in one repository share a Git directory and must be able to write its object and branch storage.
- The shared hooks and configuration are read-only inside the sandbox, so Git commands that write configuration fail for Agents.
- The kernel creates and removes worktrees. An Agent cannot alter the worktree entry of an Agent launched before it. An entry created later is not protected from it, so the kernel repairs damaged entries.
- An Agent can create a worktree inside its own Workspace. The kernel treats it as part of that Workspace.
- Accepted commits are kept where no Agent can write ([ADR 0022](0022-kernel-repository-holds-accepted-commits.md)).
- A worktree is removed only after checking what it holds, because `git worktree remove` deletes ignored files without asking.
