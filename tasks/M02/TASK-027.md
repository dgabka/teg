# TASK-027: Delivery pushes the result to the repository's forge

Status: implemented
Dependencies: TASK-026, TASK-036

## Objective

For a repository on GitHub, the kernel pushes the accepted commit from the kernel repository to the Goal's branch on the remote, and stops if that branch holds a commit it did not push. Other repositories keep the local branch.

## Context

Implements: DLV-1 for the push, DLV-7, DLV-8, GATE-10 for delivery, PLAT-4, PLAT-7. ADR 0015; ARCHITECTURE "Repositories". Backlog M2 decisions: plain `git push` with the user's Git credentials, and DLV-8 shown to the user only. TASK-036 makes every accepted commit fit to publish. Tests can point a github.com address at a local bare repository with Git's `url.<base>.insteadOf`.

Modules: `kernel`, `protocol`, `record`, `adapters/git`, `daemon`, `cli`, `extension`.

## Scope

- Configuration: other forge hosts with their kind, only `github` until M11, and mirror-only marks for any host, github.com included.
- Once the repository is identified, the Task records its delivery: GitHub, or local because the host is unknown or mirror-only, the address is a path, or Chief asked to keep the work local through a new option of its create tool.
- Once a commit is accepted, an effect pushes it from the kernel repository to the Goal's branch, stating the commit last pushed, or none. A remote already at the commit counts as pushed. Any other remote state stops delivery: `teg status` shows why, and the Goal stays open.
- Other push failures are recorded, shown in status and retried after 30 seconds.
- The pull request is TASK-028, so the Goal stays open after the push.

## Acceptance criteria

- Git: the remote branch holds the exact accepted commit even when the Workspace branch has moved since, and the remote receives no `teg/` branch.
- A push repeated after a crash, and a second delivery after a send-back, each push once.
- A remote branch moved or deleted by someone else stops delivery without a push, and Chief gets no notice.
- Kernel logic: mirror-only, unknown and path addresses, and a Goal kept local, get a local branch.

## Validation

Git-layer tests against local bare repositories; kernel-logic and configuration tests.
