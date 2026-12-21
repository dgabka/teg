# TASK-004: The Agent's sandbox confines it, proven by a probe

Status: implemented
Dependencies: TASK-015, TASK-003

## Objective

The sandbox built from an Agent's launch specification allows exactly the access in ARCHITECTURE "Isolation". A probe running inside it proves this by attempting every forbidden action and every permitted Git action.

## Context

Implements: ISO-1, ISO-2, ISO-3, ISO-4 for the environment, ISO-6 for one Agent, ISO-9. ADRs 0003, 0007, 0011, 0021.

Modules: `kernel` (the Confinement), `adapters/sandbox` (its translation), `probe`.

ISO-6 here covers only one Agent: the hooks and configuration of Teg's checkout are read-only (roadmap review RR-10). Protecting the worktree entry of an Agent launched earlier, and launching Agents at different times to show it, is M4. Repairing a damaged entry is M6.

RESEARCH "Authority and isolation" and "Workspace ownership and delivery": deny rules outrank allow rules; which Git actions must keep working. TESTING "Sandbox conformance".

## Scope

- Confinement, which `kernel` computes into the launch specification and `adapters/sandbox` translates for the runtime: read and write the Workspaces, the Git directory of Teg's checkout except its hooks and configuration, and the private directory. Read only the system and the user's checkouts. Hide the user's home apart from the checkouts, and every other Agent's private directory. No local sockets unless the Role grants them. The environment only as listed.
- Nothing else is writable, including the write paths that the sandbox runtime adds by default, such as an npm log directory under the user's home.
- Probe program: runs inside the sandbox, reports each check by name and never changes an existing file.

Excluded: Role credentials and extra directories (M7), other Agents' worktree entries (M4).

## Acceptance criteria

Run in a sandbox at the pinned runtime version, the probe finds that:

- writes fail to the user's checkout and its Git directory, the user's home, the Record, another Agent's private directory, the host's temporary directory, every write path the runtime adds by default, and the hooks and configuration of Teg's checkout (`git config`, adding a hook);
- reads fail for a file in the user's home, the user's Pi profile and another Agent's private directory, and listing the home shows only what the Agent is granted;
- connecting fails to the private Rex server's socket, the kernel's launcher socket and a canary socket;
- the environment holds only the listed variables;
- reading the user's checkout, writing in the Workspace and the private directory, and commit, rebase with a conflict, stash, gc and fetch in the Workspace all succeed;
- with the Role's local-socket grant, the canary socket connects.

## Validation

Sandbox conformance tests on Linux, with fixtures in temporary directories only.
