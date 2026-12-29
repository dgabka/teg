# Teg requirements

Testable requirements for Teg's behaviour. See the [walkthrough](WALKTHROUGH.md) for an example, the [glossary](GLOSSARY.md) for terms and [ADRs](adr/) for design rationale.

## Platforms and scope

| ID | Requirement |
| --- | --- |
| PLAT-1 | Each machine runs its own Teg installation. Installations share no state. |
| PLAT-2 | Teg runs on Linux and macOS. Linux is delivered first. |
| PLAT-3 | Teg delivers through GitHub, Gitea and GitLab, in that order of delivery. |
| PLAT-4 | A repository on a host configured as mirror-only receives no merge requests from Teg. |
| PLAT-5 | Rex is the only interface. Every interaction works from any Rex client, including a phone. |
| PLAT-6 | A Role that needs a capability the host has not proven, such as a browser, is unavailable there. The kernel refuses an Operation that needs it. |
| PLAT-7 | Teg works on a repository the user points it at without any configuration for that repository. Only forge hosts are configured. |

## Agent hosting

Rationale: [ADR 0002](adr/0002-interactive-pi-in-rex-blocks.md).

| ID | Requirement |
| --- | --- |
| HOST-1 | The user can attach to any Agent mid-response, steer it and detach without stopping it. |
| HOST-2 | Restarting the kernel leaves running Agents working, and they reconnect. |
| HOST-3 | After a Rex restart, the kernel relaunches each Agent into its Conversation with the restrictions stored at its first launch. |
| HOST-4 | A Conversation has at most one live Pi process. A stale launch is refused before it starts Pi. |
| HOST-5 | An Agent cannot switch, fork or branch its Conversation from inside Pi. |
| HOST-6 | The kernel is replaced only by `teg upgrade`, which refuses while a running Agent speaks an unsupported protocol version. |

## Isolation

Rationale: [ADR 0003](adr/0003-isolation-contains-mistakes.md), [ADR 0007](adr/0007-whole-agent-in-the-sandbox.md), [ADR 0025](adr/0025-agents-cannot-reach-local-sockets.md), [ADR 0024](adr/0024-kernel-issues-model-tokens.md).

| ID | Requirement |
| --- | --- |
| ISO-1 | An Agent can write only inside its own Workspaces, the Git storage of their repositories and its own private directory. |
| ISO-2 | The user's checkouts are read-only to every Agent. |
| ISO-3 | The user's home directory is hidden from every Agent, apart from the checkouts and what its Role grants. |
| ISO-4 | An Agent receives the credentials its Role lists and nothing from the user's environment. |
| ISO-5 | ISO-1 to ISO-4 hold for every part of an Agent: Pi's tools, extensions and MCP servers. |
| ISO-6 | An Agent cannot change the hooks or configuration of a checkout that Teg owns, nor the worktree entry of an Agent launched before it. |
| ISO-7 | An Agent holds no model login, only short-lived access tokens that the kernel issues. |
| ISO-8 | The sandbox runtime's version is pinned. The kernel launches no Agent when its startup probe of the sandbox fails. |
| ISO-9 | No Agent can connect to a local socket, regardless of its Role. Its channel to the kernel uses an inherited descriptor. |

Preventing a compromised Agent from sending out data it may read is not a v1 requirement.

## Governance

Rationale: [ADR 0001](adr/0001-deterministic-kernel.md), [ADR 0006](adr/0006-standing-policies-bound-all-work.md), [ADR 0017](adr/0017-user-only-actions-need-a-keypress.md), [ADR 0020](adr/0020-teg-pane-for-attention-and-approval.md).

| ID | Requirement |
| --- | --- |
| GOV-1 | Every change to the Record passes kernel validation against the applicable Limits and Gates. |
| GOV-2 | The user can predefine Operation definitions, and Chief can compose one when none fits. |
| GOV-3 | The kernel rejects an Operation definition that omits a Gate a Standing policy requires or exceeds a Limit it caps. |
| GOV-4 | A Task that Chief manages outside an Operation takes default Limits from configuration and carries no Gates from a definition. The kernel checks it against the Standing policies when it is created and when it is delivered, and refuses it where a policy requires a Gate. |
| GOV-5 | Once an Operation starts, only the user can loosen its Limits or waive its Gates. An Operation definition or Standing policy the user wrote can let the Supervisor waive the forge Gate, and each such waiver is recorded with its reason. |
| GOV-6 | Accepting a Goal, waiving a Gate, loosening a Limit and granting authority beyond the Standing policies take effect only when the user approves them in the Teg pane or with a `teg` command. No Agent can submit an approval. The only exception is a forge Gate waiver that a grant under GOV-5 allows. |
| GOV-7 | An approval names one exact action and the commits it applies to, works once, and is void if the Goal has changed since it was requested. |
| GOV-8 | An Agent's grants are the narrowest of what its Role, its Operation definition and the Standing policies allow. |

## Execution

Rationale: [ADR 0009](adr/0009-agents-reused-and-rotated.md), [ADR 0010](adr/0010-own-workspace-per-agent-one-branch-per-operation.md), [ADR 0011](adr/0011-workspaces-are-worktrees-of-teg-owned-checkouts.md), [ADR 0012](adr/0012-plan-names-roles-kernel-dispatches.md), [ADR 0022](adr/0022-kernel-repository-holds-accepted-commits.md).

| ID | Requirement |
| --- | --- |
| EXE-1 | An Agent holds at most one Task at a time. |
| EXE-2 | An Operation's staffing caps the Agents of each Role working at once, not the number of Tasks. |
| EXE-3 | The kernel assigns no further Task to an Agent whose context has passed the rotation threshold. No Conversation is ever compacted: an Agent that nears its context limit during a Task hands the Task to a fresh Agent with a note. |
| EXE-4 | An Agent with nothing to do is stopped. Its Conversation can be resumed until its Goal is accepted. |
| EXE-5 | A Task changes at most one repository. An Agent has one Workspace per repository it works in, created as a worktree of a checkout that Teg owns. |
| EXE-6 | The kernel accepts a Task's commits only if they build directly on the Operation's current result commit in that repository. Acceptance is all or nothing, also across a crash. |
| EXE-7 | A Plan names the Role for every Task. The kernel rejects a Plan that names a Role outside the Operation's staffing or contains a dependency cycle. |
| EXE-8 | Once the Director accepts a Plan, the kernel assigns each Task whose dependencies are done to a free Agent of its Role. |
| EXE-9 | The Director can add, split, reorder, reassign or cancel Tasks in an accepted Plan. |
| EXE-10 | The kernel reports blockers, failed Tasks and completion to the Task's Supervisor. |
| EXE-11 | The kernel rejects an outcome from a Workspace that holds uncommitted changes, and an outcome from an attempt it has stopped. |
| EXE-12 | Pausing, cancelling or reassigning a Task takes effect only once its Agent is confirmed stopped. |
| EXE-13 | The kernel accepts no outcome from an Agent the user typed into until the Agent has reported whether scope, dependencies or Gates changed. |

## Gates

Rationale: [ADR 0013](adr/0013-gates-run-at-milestones.md), [ADR 0014](adr/0014-gate-evidence-bound-to-a-commit.md).

| ID | Requirement |
| --- | --- |
| GATE-1 | Gates verify the Operation's result commit in each of its repositories, not individual Tasks. |
| GATE-2 | Milestones cut a Plan into ordered segments, and the end of a Plan is always a Milestone. Gates run at every Milestone. |
| GATE-3 | No Task of a later segment starts until the Milestone before it has passed. During verification only verdict Tasks and fix Tasks run. |
| GATE-4 | A Gate passes only on evidence the kernel recorded against an exact commit. |
| GATE-5 | A verdict covers the range from the Milestone's base to its head in every repository of the Operation, and counts only from an Agent that wrote no commit in any of these ranges. |
| GATE-6 | The kernel runs command Gates itself, on a clean copy of the commit, in a sandbox without credentials. |
| GATE-7 | A forge Gate passes only when every CI result for the delivered commit, or for a merge result built from it, passes. A workflow run or pipeline is one result, judged by its own conclusion or status, and other checks and commit statuses count one by one. Success and neutral pass. Pending, skipped and older results do not, and a job waiting for a deployment approval is left out. No check names are configured. |
| GATE-11 | A repository has a forge Gate only when its delivered commit contains its forge's CI definition and that definition runs on pushes or merge requests. The Gate fails when no result arrives within one time limit, or when not every result has finished within a second. |
| GATE-8 | After any new commit in any repository, every Gate of the Milestone must pass again at the new heads. |
| GATE-9 | The review-cycle Limit counts the rounds of Gates at each Milestone, including rounds after failed CI, and is not reset by amending the Plan. |
| GATE-10 | The kernel verifies and delivers exact commits from a repository that no Agent can write. |

## Delivery

Rationale: [ADR 0015](adr/0015-kernel-delivers.md), [ADR 0023](adr/0023-draft-until-ci-passes.md).

| ID | Requirement |
| --- | --- |
| DLV-1 | When the final Milestone's command and verdict Gates pass, the kernel pushes the result commit and opens or updates one draft merge request per repository. |
| DLV-2 | No Agent holds forge credentials or credentials that allow pushing. |
| DLV-3 | Repeating delivery, for example after a restart, creates no second merge request. |
| DLV-4 | The kernel reads CI for the delivered commit until it marks the merge request ready. It reports a failed forge Gate to the Supervisor, which can send the work back, rerun the failed jobs or ask the user to waive the Gate. When every result passes or the Gate is waived, the kernel marks the merge request ready. An Operation's merge requests are marked ready together, once this holds for each. |
| DLV-5 | Agents read issues, review comments and CI logs through the kernel. |
| DLV-6 | Every merge request for a repository with a CI definition waits for CI, including one from a Task that Chief manages itself. |
| DLV-7 | For a repository on a mirror-only or unknown host, and for work the user asked to keep local, the result stays as a branch in Teg's checkout and no merge request is opened. |
| DLV-8 | If the remote branch holds a commit the kernel did not push, delivery stops and the user is told. |
| DLV-9 | A Goal is ready only when all its work is ready, and returns to open when work is added. |
| DLV-10 | Nothing Teg publishes mentions Teg or its identifiers: not branch names, commit messages, or merge request titles and descriptions. Every published commit has the user's Git identity for its repository as author and committer. |

## Recovery

Rationale: [ADR 0016](adr/0016-recovery-ladder.md).

| ID | Requirement |
| --- | --- |
| REC-1 | When an Agent's process is gone, the kernel relaunches it into its Conversation and tells it that its last step may have been cut off. |
| REC-2 | The kernel never repeats an interrupted step itself. |
| REC-3 | An Agent that is alive, has no model request, tool or stream active and has been silent past the stall threshold gets one nudge, then a restart. |
| REC-4 | When a Task's retry Limit is reached, the Task fails and its Supervisor is told why. Retry counts survive restarts. |
| REC-5 | An Agent waiting on a dialog or a login is reported to the user, not restarted. |
| REC-6 | Recovery never touches paused work. |
| REC-7 | A message to an Agent is resent until the Agent confirms it is in its Conversation, and is never applied twice. |
| REC-8 | Reports an Agent makes while the kernel is down reach the kernel, in order, once it is back. |
| REC-9 | The kernel removes a Workspace only when nothing in it is uncommitted or untracked, apart from ignored files. Anything else is kept and reported. |

## Attention

Rationale: [ADR 0020](adr/0020-teg-pane-for-attention-and-approval.md).

| ID | Requirement |
| --- | --- |
| ATT-1 | Teg reaches the user only through Rex: the Teg pane reports that it is waiting on the user, with a one-line reason. |
| ATT-2 | Teg interrupts the user for a decision, an unresolved blocker, a material risk, a terminal failure or a Goal ready for acceptance, and for nothing else. |
| ATT-3 | Everything else is available on demand through `teg status` or by asking Chief. |
| ATT-4 | Chief is always running in a visible tab, and pending attention never blocks talking to it. |

## Chief

Rationale: [ADR 0004](adr/0004-chief-is-a-replaceable-conversation.md), [ADR 0005](adr/0005-chief-changes-no-repository.md).

| ID | Requirement |
| --- | --- |
| CHF-1 | Exactly one Chief Conversation exists at a time. |
| CHF-2 | A fresh Chief Conversation reports the same open Goals and pending decisions as the one it replaced. |
| CHF-3 | Chief cannot change any repository. |

## Memory and retention

Rationale: [ADR 0018](adr/0018-memory-is-markdown-files.md).

| ID | Requirement |
| --- | --- |
| MEM-1 | Each memory is one Markdown file in a folder Teg owns, stating its scope, its status and the Goal it came from. |
| MEM-2 | Only Chief writes and searches Memory, and only through the kernel. |
| MEM-3 | A memory the user edits or deletes by hand is recalled in its edited form or not at all. |
| MEM-4 | A suppressed memory is never returned by a search. |
| MEM-5 | Erasing a memory deletes its file, and the kernel offers to delete the source Goal's stored summary and archived Conversations and to replace the current Chief Conversation. |
| MEM-6 | A retired Agent's Conversation is archived and deleted after a configurable period, 30 days by default. |
| MEM-7 | No Agent can read archived Conversations. |

## Models and Limits

Rationale: [ADR 0019](adr/0019-role-model-is-pinned.md).

| ID | Requirement |
| --- | --- |
| MOD-1 | An Agent runs only on a combination of provider, model and reasoning effort that its Role lists. A run on anything else is stopped before the request is sent. |
| MOD-2 | When a provider keeps failing, the kernel moves the Agent to the Role's next combination. |
| MOD-3 | The user can change an Agent's model with a `teg` command. The change survives a relaunch. |
| LIM-1 | Limits are expressed in Agents working at once, retries per Task, review cycles per Milestone, elapsed time and tokens. |
| LIM-2 | Cost in money is shown as an estimate and never enforced. |
| LIM-3 | When a Limit is reached, the affected work stops and the user is told why. |
| LIM-4 | A Task's token cap is enforced inside its Agent and holds while the kernel is down. |

## Not in v1

- Staffing minimums. v1 enforces maximums only.
- A Specialist delegating supporting Tasks.
- Scheduled monitoring.
- Delivery beyond a merge request: merging and deploying. v1 delivers a local branch or a merge request.
- Automated acceptance.
