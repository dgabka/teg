# Teg requirements

Testable requirements for the behaviour described in [VISION.md](VISION.md). Terms are defined in [GLOSSARY.md](GLOSSARY.md), and the reasons behind each choice are in [adr/](adr/).

## Platforms and scope

| ID | Requirement |
| --- | --- |
| PLAT-1 | Each machine runs its own Teg installation. Installations share no state. |
| PLAT-2 | Teg runs on Linux and macOS. Linux is delivered first. |
| PLAT-3 | Teg delivers through GitHub, Gitea and GitLab, in that order of delivery. |
| PLAT-4 | A repository that is only a mirror receives no merge requests from Teg. |
| PLAT-5 | Rex is the only interface. Every interaction works from any Rex client, including a phone. |

## Agent hosting

Rationale: [ADR 0002](adr/0002-interactive-pi-in-rex-blocks.md).

| ID | Requirement |
| --- | --- |
| HOST-1 | The user can attach to any Agent mid-response, steer it and detach without stopping it. |
| HOST-2 | Restarting or upgrading the kernel leaves running Agents working. |
| HOST-3 | After a Rex restart, the kernel relaunches each Agent into its Conversation with its original restrictions. |

## Isolation

Rationale: [ADR 0003](adr/0003-isolation-contains-mistakes.md), [ADR 0007](adr/0007-whole-agent-in-the-sandbox.md).

| ID | Requirement |
| --- | --- |
| ISO-1 | An Agent can write only inside its own Workspace and the Git storage of that Workspace's repository. |
| ISO-2 | The user's checkouts are read-only to every Agent. |
| ISO-3 | Files marked as secret are unreadable to every Agent. |
| ISO-4 | An Agent receives the credentials its Role lists and nothing from the user's environment. |
| ISO-5 | ISO-1 to ISO-4 hold for every part of an Agent: Pi's tools, extensions and MCP servers. |
| ISO-6 | An Agent cannot change the hooks or configuration of a checkout that Teg owns, nor alter or remove another Agent's worktree. The kernel removes any worktree it did not create. |

Preventing a compromised Agent from sending out data it may read is not a v1 requirement.

## Governance

Rationale: [ADR 0001](adr/0001-deterministic-kernel.md), [ADR 0006](adr/0006-standing-policies-bound-all-work.md).

| ID | Requirement |
| --- | --- |
| GOV-1 | Every change to the Record passes kernel validation against the applicable Limits and Gates. |
| GOV-2 | The user can predefine Operation definitions, and Chief can compose one when none fits. |
| GOV-3 | The kernel rejects an Operation definition that omits a Gate a Standing policy requires or exceeds a Limit it caps. |
| GOV-4 | A Task that Chief manages outside an Operation carries no Gates and takes default Limits from configuration. |
| GOV-5 | Once an Operation starts, only the user can loosen its Limits or waive its Gates. |
| GOV-6 | Accepting a Goal, waiving a Gate, loosening a Limit and granting authority beyond the Standing policies take effect only on a confirmation the user answers or a `teg` command the user runs. |

## Execution

Rationale: [ADR 0009](adr/0009-agents-reused-and-rotated.md), [ADR 0010](adr/0010-own-workspace-per-agent-one-branch-per-operation.md), [ADR 0011](adr/0011-workspaces-are-worktrees-of-teg-owned-checkouts.md), [ADR 0012](adr/0012-plan-names-roles-kernel-dispatches.md).

| ID | Requirement |
| --- | --- |
| EXE-1 | An Agent holds at most one Task at a time. |
| EXE-2 | An Operation's staffing caps the Agents of each Role working at once, not the number of Tasks. |
| EXE-3 | The kernel assigns no further Task to an Agent whose context has passed the rotation threshold, and no Agent's Conversation is compacted while it holds Tasks. |
| EXE-4 | An Agent with nothing to do is stopped. Its Conversation can be resumed until its Goal is accepted. |
| EXE-5 | Every working Agent has its own Workspace, created as a worktree of a checkout that Teg owns. |
| EXE-6 | Each Operation has one branch per repository. The kernel adds a Task's commits to it only if they apply on top of its current state. |
| EXE-7 | A Plan names the Role for every Task. The kernel rejects a Plan that names a Role outside the Operation's staffing or contains a dependency cycle. |
| EXE-8 | Once the Director accepts a Plan, the kernel assigns each Task whose dependencies are done to a free Agent of its Role. |
| EXE-9 | The Director can add, split, reorder, reassign or cancel Tasks in an accepted Plan. |
| EXE-10 | The kernel reports blockers, failed Tasks and completion to the Director. |

## Gates

Rationale: [ADR 0013](adr/0013-gates-run-at-milestones.md), [ADR 0014](adr/0014-gate-evidence-bound-to-a-commit.md).

| ID | Requirement |
| --- | --- |
| GATE-1 | Gates verify the state of the Operation's branch, not individual Tasks. |
| GATE-2 | Gates run at every Milestone, and the end of a Plan is always a Milestone. |
| GATE-3 | Tasks that follow a Milestone do not start until its Gates pass. |
| GATE-4 | A Gate passes only on evidence the kernel recorded against an exact commit. |
| GATE-5 | A verdict counts only from an Agent that wrote no commit in the range it examined. |
| GATE-6 | The kernel runs command Gates itself, in a sandbox, at the commit under test. |
| GATE-7 | The kernel reads forge Gates from the forge for the delivered commit. |
| GATE-8 | A commit added after a Gate passed is unverified until the Gate runs on it. |
| GATE-9 | The review-cycle Limit counts per Milestone. |

## Delivery

Rationale: [ADR 0015](adr/0015-kernel-delivers.md).

| ID | Requirement |
| --- | --- |
| DLV-1 | When the final Milestone passes, the kernel pushes the Operation's branch and opens or updates one merge request per repository. |
| DLV-2 | No Agent holds forge credentials or credentials that allow pushing. |
| DLV-3 | Repeating delivery, for example after a restart, creates no second merge request. |
| DLV-4 | The kernel watches CI for the delivered commit and reports failures to the Director. |
| DLV-5 | Agents read issues, review comments and CI logs through the kernel. |

## Recovery

Rationale: [ADR 0016](adr/0016-recovery-ladder.md).

| ID | Requirement |
| --- | --- |
| REC-1 | When an Agent's process is gone, the kernel relaunches it into its Conversation and tells it that its last step may have been cut off. |
| REC-2 | The kernel never repeats an interrupted step itself. |
| REC-3 | An Agent that is alive but silent past a threshold gets one nudge, then a restart. |
| REC-4 | When a Task's retry Limit is reached, the Task fails and its Supervisor is told why. |
| REC-5 | An Agent waiting on a dialog or a login is reported to the user, not restarted. |
| REC-6 | Recovery never touches paused work. |

## Attention

| ID | Requirement |
| --- | --- |
| ATT-1 | Teg reaches the user only through Rex: Chief's pane reports that it is waiting on the user, with a one-line reason. |
| ATT-2 | Teg interrupts the user for a decision, an unresolved blocker, a material risk, a terminal failure or a Goal ready for acceptance, and for nothing else. |
| ATT-3 | Everything else is available on demand through `teg status` or by asking Chief. |

## Memory and retention

Rationale: [ADR 0018](adr/0018-memory-is-markdown-files.md).

| ID | Requirement |
| --- | --- |
| MEM-1 | Each memory is one Markdown file in a folder Teg owns, stating its scope, its status and the Goal it came from. |
| MEM-2 | Only Chief writes Memory, and only through the kernel. |
| MEM-3 | A memory the user edits or deletes by hand is recalled in its edited form or not at all. |
| MEM-4 | A suppressed memory is never recalled. |
| MEM-5 | Erasing a memory deletes its file, and the kernel offers to delete the source Goal's stored summary and archived Conversations. |
| MEM-6 | A retired Agent's Conversation is archived and deleted after a configurable period, 30 days by default. |
| MEM-7 | Chief never recalls from archived Conversations. |

## Models and Limits

Rationale: [ADR 0019](adr/0019-role-model-is-pinned.md).

| ID | Requirement |
| --- | --- |
| MOD-1 | An Agent runs only on a model combination its Role lists. A run on any other model is stopped before the request is sent. |
| MOD-2 | When a provider keeps failing, the kernel moves the Agent to the Role's next combination. |
| MOD-3 | The user can change an Agent's model with a `teg` command. |
| LIM-1 | Limits are expressed in Agents working at once, retries per Task, review cycles per Milestone, elapsed time and tokens. |
| LIM-2 | Cost in money is shown as an estimate and never enforced. |
| LIM-3 | When a Limit is reached, the affected work stops and the user is told why. |

## Not in v1

- A Specialist delegating supporting Tasks.
- Scheduled monitoring.
- Delivery beyond a merge request: merging and deploying. v1 delivers a local branch or a merge request.
- Automated acceptance.

## Chief

Rationale: [ADR 0004](adr/0004-chief-is-a-replaceable-conversation.md), [ADR 0005](adr/0005-chief-changes-no-repository.md).

| ID | Requirement |
| --- | --- |
| CHF-1 | Exactly one Chief Conversation exists at a time. |
| CHF-2 | A fresh Chief Conversation reports the same open Goals and pending decisions as the one it replaced. |
| CHF-3 | Chief cannot change any repository. |
