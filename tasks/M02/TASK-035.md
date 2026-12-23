# TASK-035: Run M2 end to end

Status: in-progress
Dependencies: TASK-023, TASK-032, TASK-033, TASK-034

## Objective

"Fix X in <scratch repository>", typed in Chief's tab, ends in a pull request that the kernel marks ready once CI passes on the delivered commit. `teg accept` then accepts the Goal, retires the Agent and removes its Workspace.

## Context

Implements: the ROADMAP M2 exit, DLV-2, and DLV-10 end to end. TESTING "Rules": no test touches the user's Rex server, Pi profile, Checkouts or forge accounts; a forge adapter gets a manual check on a scratch repository before the milestone that changes it is accepted; and one manual run with a real model.

Modules: `tests/scenarios/`, `testkit`, README.

## Scope

- Scenario runner: the kernel with the fake Forge, and scripted models for Chief and the Specialist. The scratch Checkout's `origin` is a github.com address that Git's `url.<base>.insteadOf` points at a local bare repository.
- README: configure Chief, a Specialist Role and any forge hosts; log `gh` in; start the kernel; talk to Chief in the `teg` session; use `teg status`, `teg accept` and `teg waive`. `dev-create-task` moves to a development note.
- Manual check at milestone acceptance, on a scratch GitHub repository: passing CI; failing CI followed by a rerun, and by a send-back; a waiver; a repository without CI; and nothing on GitHub that mentions Teg.
- One manual run with a real model, following the README.

## Acceptance criteria

- Scenario: the prompt typed into Chief's tab leads to a Goal, a Specialist commit, that exact commit on the branch Chief named, a draft pull request, passing results, the pull request marked ready, a ready notice in Chief's Conversation and the Goal ready in `teg status`. `teg accept` then closes the Specialist's block and removes its Workspace.
- Scenario: nothing on the remote or in the pull request mentions Teg. Every commit's author and committer is the scratch Checkout's identity, and only the named branch reaches the remote.
- Scenario: a failed result reaches Chief with its log file. Chief sends the Task back, and the new commit's passing results mark the pull request ready.
- The Specialist's attempt to push to the remote fails, and its environment holds no forge token.
- The full suite passes on Linux. The backlog records the manual check and run: date, host, model, Goal and pull request.

## Validation

Scenario tests, the full suite, the manual check and the manual run.
