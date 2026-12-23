# TASK-036: Agents commit as the user, and the kernel accepts no commit that mentions Teg

Status: implemented
Dependencies: TASK-020

## Objective

Every commit the kernel accepts has the user's Git identity for its repository as author and committer, and a message that mentions neither Teg nor an identifier Teg issued.

## Context

Implements: DLV-10 for commits. ARCHITECTURE "Repositories": Agents commit under the user's Git identity for the repository, which the kernel writes into the configuration of Teg's checkout. An Agent's home hides the user's Git configuration, and Teg's checkout configuration is read-only to Agents (TASK-004), so that identity is the one their commits get. A user can have a different identity per repository, for example through `includeIf`.

Modules: `kernel`, `record`, `adapters/git`, `daemon`, `protocol`, tests, README.

## Scope

- The checkout effect reads the identity Git uses in the user's Checkout, or the user's global identity when the Goal names an address, and writes it into Teg's checkout configuration. Without an identity, the Task fails before it starts, with the reason.
- On acceptance, the Git port also reports the author, committer and message of each commit the Task adds. The kernel rejects the outcome, with a reason, when a commit has another identity, or a message with the word Teg in any case or the ID of the Goal, its Task, an attempt or an Agent.
- Every Task message tells the Agent that its commits are published and must not mention Teg or these IDs.
- The README's example and the tests stop giving Agents a Git identity, such as `-c user.name=Teg`.

## Acceptance criteria

- Agent integration: a commit made in the Workspace without identity options has the user's identity as author and committer, and a Checkout with its own identity gives that one.
- Kernel logic: a commit with another author or committer, "Teg" in its message, or the Task's or an attempt's ID is rejected, and the Task and its result are unchanged. Messages with "integration" or "strategy" pass.
- A Checkout without an identity fails the Task before an Agent launches.

## Validation

Git-layer and kernel-logic tests; Agent integration test on Linux.
