# Backlog

## M1: One sandboxed Agent

Accepted on 2026-12-21 at `f120537`. On Linux, the integration, conformance and scenario suites passed, and one manual run with a real model, following the README, completed its Task. Suggestions BR-06 to BR-09 in [M01-batch-review.md](../reviews/M01-batch-review.md) were set aside.

Scope: [ROADMAP.md](../docs/ROADMAP.md) M1, including the contracts that exist from M1 on, with two findings from the second pass of [roadmap-review.md](../reviews/roadmap-review.md):

- RR-09: the extension cancels every compaction from M1 ([TASK-008](M01/TASK-008.md)). Rotation and handoff notes are not in M1.
- RR-10: M1 proves only the single-Agent part of ISO-6, that hooks and configuration are read-only ([TASK-004](M01/TASK-004.md)). Protecting an earlier Agent's worktree entry is M4; repairing an entry is M6.

The plan was revised after [M01-plan-review.md](../reviews/M01-plan-review.md). Its decisions on configuration and the `teg` Rex session are recorded in ARCHITECTURE.md. Its decision on the Task entry is recorded in [TASK-014](M01/TASK-014.md).

TASK-016 to TASK-019 correct findings of [M01-batch-review.md](../reviews/M01-batch-review.md).

Test seams, per [TESTING.md](../docs/TESTING.md):

| Layer | Seam |
| --- | --- |
| Kernel logic | Kernel in process, in-memory Record, fake Host, Sandbox and Clock, real Git in temporary repositories. One new seam: the `pi auth print-bearer-token` command that supplies model tokens ([TASK-006](M01/TASK-006.md)). |
| Protocol | Message fixtures, run on Node and on Bun |
| Agent integration | Private Rex server, temporary home and Pi profile, scripted model endpoint on loopback TCP |
| Sandbox conformance | One probe program, run by the kernel at start and by tests through the shell, an extension and an MCP tool |

Out of scope: Chief, Goals, forges and delivery, Supervisor reports, attach and steering, relaunch and reconnection, Role credentials, model enforcement, rotation and Limits.

### Tickets

Work in the order listed. TASK-001, TASK-015 and TASK-002 carry the riskiest integration: launcher, sandbox, Pi and the inherited channel to the kernel. TASK-001 and TASK-015 are assigned to the escalation engineer.

| ID | Title | Status | Dependencies | Commit | Review |
| --- | --- | --- | --- | --- | --- |
| [TASK-001](M01/TASK-001.md) | The Teg extension talks to the kernel over an inherited descriptor | accepted | none | `6782745`, `f7c312e` | [batch review](../reviews/M01-batch-review.md) |
| [TASK-015](M01/TASK-015.md) | The launcher runs Pi inside the sandbox | accepted | TASK-001 | `0ae6af1`, `3198b55` | [batch review](../reviews/M01-batch-review.md) |
| [TASK-002](M01/TASK-002.md) | The kernel launches an Agent from the Record into a hidden Rex block | accepted | TASK-015 | `8e68c1d` | [batch review](../reviews/M01-batch-review.md) |
| [TASK-003](M01/TASK-003.md) | A Workspace is a worktree of Teg's checkout | accepted | TASK-002 | `ab3003f`, `2e06a59`, `8b7846b` | [batch review](../reviews/M01-batch-review.md) |
| [TASK-004](M01/TASK-004.md) | The Agent's sandbox confines it, proven by a probe | accepted | TASK-015, TASK-003 | `1dfae75` | [batch review](../reviews/M01-batch-review.md) |
| [TASK-005](M01/TASK-005.md) | A failing startup probe prevents every launch | accepted | TASK-002, TASK-004 | `48d90aa`, `5abfaa3` | [batch review](../reviews/M01-batch-review.md) |
| [TASK-006](M01/TASK-006.md) | The kernel issues model tokens to Agents | accepted | TASK-002 | `5b5d8c6`, `9f34ee2` | [batch review](../reviews/M01-batch-review.md) |
| [TASK-007](M01/TASK-007.md) | The Task reaches its Agent as an acknowledged message | accepted | TASK-003, TASK-006 | `4f37b5d` | [batch review](../reviews/M01-batch-review.md) |
| [TASK-008](M01/TASK-008.md) | The extension cancels every compaction | accepted | TASK-006 | `9964032` | [batch review](../reviews/M01-batch-review.md) |
| [TASK-009](M01/TASK-009.md) | Pi's tools, extensions and MCP servers are confined | accepted | TASK-004, TASK-006 | `f21b585`, `5e04f8b`, `0874444` | [batch review](../reviews/M01-batch-review.md) |
| [TASK-010](M01/TASK-010.md) | The kernel accepts a Task's commit into the kernel repository | accepted | TASK-003 | `752afee`, `0099648` | [batch review](../reviews/M01-batch-review.md) |
| [TASK-011](M01/TASK-011.md) | The Agent reports its outcome over the channel | accepted | TASK-007, TASK-010 | `32b0400` | [batch review](../reviews/M01-batch-review.md) |
| [TASK-012](M01/TASK-012.md) | `teg status` shows Tasks, Agents and accepted commits | accepted | TASK-005, TASK-010 | `f91c386` | [batch review](../reviews/M01-batch-review.md) |
| [TASK-013](M01/TASK-013.md) | The kernel loads the user's checkouts and Roles from configuration | accepted | TASK-004, TASK-006, TASK-009 | `b590296` | [batch review](../reviews/M01-batch-review.md) |
| [TASK-014](M01/TASK-014.md) | Give the kernel a Task and run M1 end to end | accepted | TASK-005, TASK-008, TASK-011, TASK-012, TASK-013 | `ad6d381` | [batch review](../reviews/M01-batch-review.md) |
| [TASK-016](M01/TASK-016.md) | The outcome tool returns the kernel's verdict | accepted | none | `a1fc61f`, `1a19243` | [batch review](../reviews/M01-batch-review.md) |
| [TASK-017](M01/TASK-017.md) | `teg status` shows the current attempt's outcome | accepted | none | `195c3e0` | [batch review](../reviews/M01-batch-review.md) |
| [TASK-018](M01/TASK-018.md) | A failing token renewal backs off and shows in status | accepted | TASK-017 | `699715c` | [batch review](../reviews/M01-batch-review.md) |
| [TASK-019](M01/TASK-019.md) | A launch failure is recorded as a Task event on a defined Agent state | accepted | none | `c4b0975` | [batch review](../reviews/M01-batch-review.md) |

### Coverage

| Requirement or contract | Tickets |
| --- | --- |
| ISO-1, ISO-2, ISO-3 | TASK-004 |
| ISO-4 for the environment | TASK-015, TASK-004 |
| ISO-5 | TASK-009 |
| ISO-6 for one Agent | TASK-004 |
| ISO-7 | TASK-006 |
| ISO-8 | TASK-005 |
| ISO-9 | TASK-015, TASK-004 |
| EXE-3, no compaction (RR-09) | TASK-008 |
| EXE-5 | TASK-003 |
| EXE-6 | TASK-010, TASK-011 |
| Versioned kernel–extension protocol on Node and Bun | TASK-001 |
| Launch numbers | TASK-002 |
| Task attempts | TASK-007, TASK-011 |
| Message IDs with acknowledgement | TASK-007 |
| Report journal | TASK-011 |
| Intent before a worktree or branch | TASK-003. Merge requests arrive in M2. |
| Demonstration point 1 | TASK-002, TASK-007, TASK-014 |
| Demonstration point 2 | TASK-015, TASK-003 to TASK-006, TASK-009, TASK-013 |
| Demonstration point 3 | TASK-001, TASK-007, TASK-011 |
| Demonstration point 4 | TASK-010 to TASK-012 |
| Exit: scenario and manual run with a real model | TASK-014 |

## M2: Chief to a pull request

Accepted on 2026-12-23 at `e3c8f11`. The full Linux suite and both manual checks passed. BR-26 in the [batch review](../reviews/M02-batch-review.md) remains optional.

### Manual acceptance ([TASK-035](M02/TASK-035.md))

| Run | Date | Host | Model | Goal | Pull request |
| --- | --- | --- | --- | --- | --- |
| Passing CI | 2026-12-23 | `hyperion` | `openai-codex/gpt-6.2-sol`, low | `1a127674` | [teg-scratch#1](https://github.com/dgabka/teg-scratch/pull/1) |
| Failing CI, then a rerun | 2026-12-23 | `hyperion` | `openai-codex/gpt-6.2-sol`, low | `67e47ab4` | [teg-scratch#2](https://github.com/dgabka/teg-scratch/pull/2) |
| Failing CI, then a send-back | 2026-12-23 | `hyperion` | `openai-codex/gpt-6.2-sol`, low | `b2a3ab1c` | [teg-scratch#4](https://github.com/dgabka/teg-scratch/pull/4) |
| Failing CI, then a waiver | 2026-12-23 | `hyperion` | `openai-codex/gpt-6.2-sol`, low | `7e03fc57` | [teg-scratch#3](https://github.com/dgabka/teg-scratch/pull/3) |
| Repository without CI | 2026-12-23 | `hyperion` | `openai-codex/gpt-6.2-sol`, low | `1939f8ed` | [teg-scratch-noci#1](https://github.com/dgabka/teg-scratch-noci/pull/1) |
| [README](../README.md) with a real model | 2026-12-23 | `hyperion` | `openai-codex/gpt-6.2-sol`, low | `1a127674` | [teg-scratch#1](https://github.com/dgabka/teg-scratch/pull/1) |

Run at `fab5c90` with `gh` 2.108.0 in place of the dev shell's 2.98.0. All five Goals were accepted. Apart from the repository names, nothing on GitHub mentions Teg.

### Decisions

Decided while preparing M2, beyond what REQUIREMENTS.md, ARCHITECTURE.md and [ADR 0023](../docs/adr/0023-draft-until-ci-passes.md) record:

- M2 tells the user only through `teg status`. The Teg pane takes over in M5.
- The kernel puts no cap on CI reruns and send-backs before the retry Limit arrives in M6.
- `dev-create-task` stays as a hidden development command and creates a Goal holding its Task.
- `gh` joins the Nix dev shell.
- Reading a GitHub workflow's triggers needs a YAML parser. The `yaml` package, which reads `on:` as a key, becomes a runtime dependency.
- A failure notice carries the last 200 lines of each failing job's log in a file in the recipient's private directory, because messages are capped at 16 KiB.
- The kernel polls CI about every 30 seconds. It has no public address for webhooks.

### Scope

- A Goal holds exactly one Task, which Chief supervises. Operations and Directors are M3.
- GOV-4: the Task carries no Gate from a definition, and no Limit applies to it in M2. Each default Limit arrives with the milestone that enforces it: review cycles in M3, Agents at once in M4, retries in M6, time and tokens in M7.
- Chief asks the user for a waiver in conversation. A recorded request for a user-only action, and the Teg pane that lists it, are M5.
- The kernel relaunches Chief into its Conversation when it starts. Reconnecting and relaunching Specialists are M6, so a kernel restart still ends their work.
- Out of scope: Operations, Plans, command and verdict Gates, Standing policies, pause and cancel, attach, Memory and Chief's brief, Gitea and GitLab, and merging.

### Test seams

| Layer | Seam |
| --- | --- |
| Kernel logic | M1's, plus the fake Forge |
| Git | Local bare repositories as remotes. Git's `url.<base>.insteadOf` points github.com addresses at them. |
| Forge adapter | Recorded `gh` responses through an injected runner, taken from a scratch repository or GitHub's documented examples. The manual check in TASK-035 confirms them. |
| Agent integration | M1's, with Chief's block in a window of the `teg` session |
| Scenarios | The kernel runner injects the fake Forge. |

### Tickets

Work in the order listed. TASK-021, TASK-024 and TASK-035 carry the riskiest integration: Chief's visible tab, its journaled commands and the whole flow. They are assigned to the escalation engineer.

TASK-037 to TASK-047 correct findings of [M02-batch-review.md](../reviews/M02-batch-review.md). TASK-035's manual runs are recorded above.

| ID | Title | Status | Dependencies | Commit | Review |
| --- | --- | --- | --- | --- | --- |
| [TASK-020](M02/TASK-020.md) | A Goal holds its Task, and its result is delivered as a local branch | accepted | none | `07ce41a` | [batch review](../reviews/M02-batch-review.md) |
| [TASK-021](M02/TASK-021.md) | Chief runs in a visible tab of the `teg` session | accepted | none | `8611d02` | [batch review](../reviews/M02-batch-review.md) |
| [TASK-022](M02/TASK-022.md) | A Task without a start commit starts at its repository's default branch | accepted | TASK-020 | `90f8bd1` | [batch review](../reviews/M02-batch-review.md) |
| [TASK-036](M02/TASK-036.md) | Agents commit as the user, and the kernel accepts no commit that mentions Teg | accepted | TASK-020 | `a5c553b` | [batch review](../reviews/M02-batch-review.md) |
| [TASK-023](M02/TASK-023.md) | `teg accept` accepts a Goal, retires its Agents and removes their Workspaces | accepted | TASK-020 | `57edd76` | [batch review](../reviews/M02-batch-review.md) |
| [TASK-024](M02/TASK-024.md) | Chief creates a Goal from its tab | accepted | TASK-021, TASK-022 | `77da2b8` | [batch review](../reviews/M02-batch-review.md) |
| [TASK-025](M02/TASK-025.md) | Chief is told about the Tasks it supervises | accepted | TASK-020, TASK-021 | `89ea85d` | [batch review](../reviews/M02-batch-review.md) |
| [TASK-026](M02/TASK-026.md) | Chief sends a Task back to its Agent | accepted | TASK-024 | `bfc8c53` | [batch review](../reviews/M02-batch-review.md) |
| [TASK-027](M02/TASK-027.md) | Delivery pushes the result to the repository's forge | accepted | TASK-026, TASK-036 | `61a8cb6` | [batch review](../reviews/M02-batch-review.md) |
| [TASK-028](M02/TASK-028.md) | Delivery opens one draft pull request | accepted | TASK-027 | `f637695` | [batch review](../reviews/M02-batch-review.md) |
| [TASK-029](M02/TASK-029.md) | A delivered commit without CI is marked ready at once | accepted | TASK-028 | `75ff6d6` | [batch review](../reviews/M02-batch-review.md) |
| [TASK-030](M02/TASK-030.md) | CI results decide the forge Gate | accepted | TASK-029 | `90f3fac` | [batch review](../reviews/M02-batch-review.md) |
| [TASK-031](M02/TASK-031.md) | The GitHub adapter reports CI results for a commit | accepted | TASK-028 | `2895799` | [batch review](../reviews/M02-batch-review.md) |
| [TASK-032](M02/TASK-032.md) | A failed forge Gate reaches Chief with the failing logs | accepted | TASK-025, TASK-030, TASK-031 | `de74269` | [batch review](../reviews/M02-batch-review.md) |
| [TASK-033](M02/TASK-033.md) | Chief reruns failed CI jobs | accepted | TASK-030, TASK-031 | `88cb7df` | [batch review](../reviews/M02-batch-review.md) |
| [TASK-034](M02/TASK-034.md) | The user waives a failed forge Gate | accepted | TASK-030 | `b1f023d` | [batch review](../reviews/M02-batch-review.md) |
| [TASK-035](M02/TASK-035.md) | Run M2 end to end | accepted | TASK-023, TASK-032, TASK-033, TASK-034 | `760b8b2` | [batch review](../reviews/M02-batch-review.md) |
| [TASK-037](M02/TASK-037.md) | A Git failure in delivery or cleanup is reported and leaves the kernel running | accepted | none | `665577f` | [batch review](../reviews/M02-batch-review.md) |
| [TASK-038](M02/TASK-038.md) | A send-back without a new commit keeps the delivered result | accepted | none | `dbefdc0` | [batch review](../reviews/M02-batch-review.md) |
| [TASK-039](M02/TASK-039.md) | A failed CI read is shown and never fails the forge Gate | accepted | none | `b318624` | [batch review](../reviews/M02-batch-review.md) |
| [TASK-040](M02/TASK-040.md) | A closed pull request from earlier work does not block a new one | accepted | none | `7d9c12d` | [batch review](../reviews/M02-batch-review.md) |
| [TASK-041](M02/TASK-041.md) | Remote Git commands never prompt and always end | accepted | none | `3b24275` | [batch review](../reviews/M02-batch-review.md) |
| [TASK-042](M02/TASK-042.md) | Deleted remote branches do not break later fetches | accepted | none | `0934f0a` | [batch review](../reviews/M02-batch-review.md) |
| [TASK-043](M02/TASK-043.md) | CI evidence names only current, failing jobs | accepted | none | `f48d431` | [batch review](../reviews/M02-batch-review.md) |
| [TASK-044](M02/TASK-044.md) | Chief sees forge delivery, and cannot publish Teg's identifiers | accepted | none | `cf0042d` | [batch review](../reviews/M02-batch-review.md) |
| [TASK-045](M02/TASK-045.md) | Stopping the kernel ends its remote Git commands | accepted | none | `c45e6e0` | [batch review](../reviews/M02-batch-review.md) |
| [TASK-046](M02/TASK-046.md) | The architecture text and the dev shell match the code | accepted | none | `c71a5f9` | [batch review](../reviews/M02-batch-review.md) |
| [TASK-047](M02/TASK-047.md) | Stopping the kernel records no failure for a command it interrupts | accepted | none | `1a322f0` | [batch review](../reviews/M02-batch-review.md) |

### Coverage

| Requirement or contract | Tickets |
| --- | --- |
| CHF-3 | TASK-021 |
| GOV-4 for no Gates | TASK-020 |
| GOV-6, GOV-7 for acceptance | TASK-023 |
| GOV-6, GOV-7 for forge Gate waivers | TASK-034 |
| EXE-10 | TASK-025, TASK-032 |
| GATE-7 | TASK-030, TASK-031 |
| GATE-10 for delivery | TASK-020, TASK-027 |
| GATE-11 | TASK-029, TASK-030 |
| DLV-1 | TASK-027, TASK-028 |
| DLV-2 | TASK-035 |
| DLV-3 | TASK-027, TASK-028 |
| DLV-4 | TASK-026, TASK-029, TASK-030, TASK-032 to TASK-034 |
| DLV-5 for CI logs | TASK-032 |
| DLV-6 | TASK-029 |
| DLV-7 | TASK-020, TASK-027 |
| DLV-8 | TASK-027 |
| DLV-9 | TASK-020, TASK-026 |
| DLV-10 | TASK-020, TASK-024, TASK-028, TASK-036, TASK-035 |
| PLAT-4 | TASK-027 |
| PLAT-7 | TASK-020, TASK-022, TASK-024, TASK-027 |
| REC-9 | TASK-023 |
| Intent before a merge request | TASK-028 |
| Exit: scenario, manual GitHub check and manual run with a real model | TASK-035 |

## M3: Plans, Milestones and Gates

Planned on 2026-12-23. Revised after [M03-plan-review.md](../reviews/M03-plan-review.md). Scope: [ROADMAP.md](../docs/ROADMAP.md) M3.

### Decisions

Decided while planning M3, beyond what REQUIREMENTS.md and ARCHITECTURE.md record:

- The Director supplies the branch, title and description when it reports the Operation's outcome. The kernel asks for it once the final Milestone passes.
- Every round of Gates at a Milestone counts as one review cycle, including rounds after failed CI.
- Each command Gate has a time limit in its definition, 30 minutes by default. Reaching it fails the Gate.
- An Operation can change several repositories in M3. ROADMAP.md, REQUIREMENTS.md and ARCHITECTURE.md say how.
- Chief can send instructions to a Director, and add a repository to a running Operation.
- An Operation continues after a kernel restart. Its Agents count as stopped and are launched again when needed, and a Task that was running fails and can be repeated.
- A verdict Gate carries its own instructions, so a definition can describe a review or a QA pass in general terms. Command Gates are optional.

### Planning choices

Choices within the approved design that the tickets rely on. Approving the plan approves them.

- A definition names its directing and its planning Role, and must state its review-cycle Limit. Tasks that Chief manages have no Gates, so M3 adds no default review-cycle Limit.
- Chief names an Operation's repositories at the start. Every Specialist has a Workspace in each, so a reviewer sees a change across repositories as a whole, and an Engineer keeps one Conversation. The Director has no Workspace. It reads the Plan, Gate output and findings as messages and files.
- The Director is told about completion once per segment, and about failures and blockers at once. A notice for each Task would cost the turns that [ADR 0012](../docs/adr/0012-plan-names-roles-kernel-dispatches.md) avoids.
- Every Agent except Chief is stopped when it has nothing to do, the Director included.
- An Agent is stopped after each Task, and its Workspaces are moved only while it is stopped. No process of the Agent can then interfere, at the cost of a launch for each Task.
- A Workspace with uncommitted or untracked files is not moved. Another Agent takes the Task, so no Task or verdict starts on leftovers.
- While a Task waits for the Director's decision, no other Task of the Operation starts.
- A verdict Task that ends without a verdict fails its Gate for that round. The Director can repeat failed Gates without a fix, and each repeat counts as a review cycle.
- The Director can add Tasks to the final segment until the Operation is ready.
- A failed model login delays an Operation's Agents and does not fail their Tasks, because only the user can repair it.
- When a repository cannot be delivered, the Director can deliver there again, also on a new branch.
- A new commit in one repository repeats every Gate in all of them. Without a new commit, only the Gates that have not passed run again.
- An Operation's pull requests are marked ready together, so that none looks finished while another fails.
- The user's commands name one commit for each repository: `teg accept GOAL COMMIT...`, `teg waive GOAL COMMIT... --gate NAME` and the new `teg raise-limit GOAL CYCLES COMMIT...`. `teg status` prints them ready to copy.
- Outside Chief, an Agent reads issues and comments only of the repositories it works on.

### Scope

- A Goal holds one piece of work: a Task that Chief manages, or an Operation.
- An Operation has at least one repository, because Gate evidence needs a commit.
- One Task of a Plan runs at a time in each Operation. Verdict Tasks of one round run side by side. Staffing is checked when a Plan is validated, and its maximums are enforced in M4 (EXE-2), as is sending a commit back to update and resolve.
- EXE-9 covers Tasks without a running attempt. Changing a running one needs a confirmed stop (EXE-12, M5).
- A Specialist escalates by reporting its Task blocked, as in M2.
- The user learns of a stopped Milestone through `teg status` and Chief. The Teg pane and recorded requests for user-only actions are M5.
- An Operation that cannot finish stays open until it can be cancelled in M5. A ready Operation is reopened for follow-up in M5, with WALKTHROUGH step 8.
- A kernel restart still ends every running Agent. Reconnecting and resuming within an attempt are M6.
- Out of scope: Standing policies, rotation and handoff, protection of an earlier Agent's worktree entry (M4), attach, pause and cancel (M5), retries (M6), browser QA, Role grants, time and token Limits (M7).

### Test seams

M2's, with these additions. Agent integration and scenario tests use two repositories where a ticket says so.

| Layer | Seam |
| --- | --- |
| Kernel logic | The fake Sandbox also gives scripted results for command Gates. |
| Sandbox conformance | An Agent with Workspaces in two repositories ([TASK-075](M03/TASK-075.md)), and a command that attempts each forbidden access from a clean copy of a commit ([TASK-056](M03/TASK-056.md)) |
| Forge adapter | Recorded `gh` responses for issues, reviews and review comments. The manual check in TASK-068 confirms them. |
| Agent integration and scenarios | One scripted model answers for Chief, the Director and every Specialist Role. |

### Tickets

Work in the order listed. TASK-048, TASK-049, TASK-050, TASK-056 and TASK-073 can start now. TASK-048 and TASK-072 change most delivery code, TASK-049, TASK-057, TASK-073 and TASK-075 carry the riskiest process and sandbox handling, and TASK-068 covers the whole flow. They are assigned to the escalation engineer.

| ID | Title | Status | Dependencies | Commit | Review |
| --- | --- | --- | --- | --- | --- |
| [TASK-048](M03/TASK-048.md) | Repositories and results belong to a Goal's work, not to its Task | ready | none | | |
| [TASK-072](M03/TASK-072.md) | Branches and delivery belong to a Goal's work, not to its Task | ready | TASK-048 | | |
| [TASK-049](M03/TASK-049.md) | An Agent with nothing to do is stopped, and new work resumes its Conversation | ready | none | | |
| [TASK-078](M03/TASK-078.md) | An attempt whose Agent settles without a report has failed | ready | TASK-049 | | |
| [TASK-050](M03/TASK-050.md) | Configuration declares Director Roles and Operation definitions | ready | none | | |
| [TASK-051](M03/TASK-051.md) | Chief starts an Operation, and its Director receives it | ready | TASK-048, TASK-049, TASK-050 | | |
| [TASK-077](M03/TASK-077.md) | A failed launch is retried while its Operation waits, and Chief is told | ready | TASK-051 | | |
| [TASK-069](M03/TASK-069.md) | The Planner starts on an Operation's planning Task | ready | TASK-051, TASK-078 | | |
| [TASK-075](M03/TASK-075.md) | A Specialist has a Workspace in every repository of its Operation | ready | TASK-069 | | |
| [TASK-052](M03/TASK-052.md) | A Planner submits a Plan that the kernel validates | ready | TASK-075 | | |
| [TASK-053](M03/TASK-053.md) | The Director accepts a Plan or sends it back to the Planner | ready | TASK-052 | | |
| [TASK-073](M03/TASK-073.md) | The kernel moves a Workspace to a commit without losing work | ready | none | | |
| [TASK-054](M03/TASK-054.md) | One Engineer works through the Plan's Tasks | ready | TASK-053, TASK-073 | | |
| [TASK-055](M03/TASK-055.md) | The Director amends an accepted Plan | ready | TASK-054 | | |
| [TASK-056](M03/TASK-056.md) | The kernel runs a command on a clean copy of a commit, without credentials | ready | none | | |
| [TASK-057](M03/TASK-057.md) | Command Gates decide whether a Milestone passes | ready | TASK-054, TASK-056 | | |
| [TASK-058](M03/TASK-058.md) | A failed Gate leads to fix Tasks and another round | ready | TASK-055, TASK-057 | | |
| [TASK-059](M03/TASK-059.md) | Verdict Gates are decided by an Agent that wrote none of the work | ready | TASK-058 | | |
| [TASK-060](M03/TASK-060.md) | The review-cycle Limit stops a Milestone until the user raises it | ready | TASK-058 | | |
| [TASK-061](M03/TASK-061.md) | The user waives a failed command or verdict Gate | ready | TASK-059, TASK-060 | | |
| [TASK-062](M03/TASK-062.md) | An Operation delivers its verified result in each repository | ready | TASK-057, TASK-072 | | |
| [TASK-074](M03/TASK-074.md) | An Operation's pull requests become ready together, and one that is stuck has a way on | ready | TASK-062 | | |
| [TASK-063](M03/TASK-063.md) | After failed CI, a fix passes every Gate again before it is pushed | ready | TASK-060, TASK-074 | | |
| [TASK-070](M03/TASK-070.md) | The user accepts an Operation | ready | TASK-059, TASK-063 | | |
| [TASK-064](M03/TASK-064.md) | A Director waives the forge Gate where the user's definition allows it | ready | TASK-063 | | |
| [TASK-065](M03/TASK-065.md) | Chief composes an Operation definition when none fits | ready | TASK-057, TASK-064 | | |
| [TASK-066](M03/TASK-066.md) | Chief answers the Director of an Operation | ready | TASK-051 | | |
| [TASK-071](M03/TASK-071.md) | Chief adds a repository to a running Operation | ready | TASK-059, TASK-063, TASK-066 | | |
| [TASK-067](M03/TASK-067.md) | Agents read issues and review comments through the kernel | ready | TASK-051 | | |
| [TASK-076](M03/TASK-076.md) | An Operation continues after a kernel restart | ready | TASK-059, TASK-077, TASK-078 | | |
| [TASK-068](M03/TASK-068.md) | Run M3 end to end | ready | TASK-061, TASK-065, TASK-067, TASK-070, TASK-071, TASK-076 | | |

### Coverage

| Requirement or contract | Tickets |
| --- | --- |
| GOV-1 | TASK-051 to TASK-053, TASK-055, TASK-057 to TASK-064, TASK-070, TASK-074 |
| GOV-2 | TASK-050, TASK-051, TASK-065 |
| GOV-5 except grants in Standing policies | TASK-060, TASK-061, TASK-064 |
| GOV-6 for other waivers and loosened Limits | TASK-060, TASK-061 |
| GOV-7 for both | TASK-060, TASK-061 |
| GOV-6, GOV-7 for accepting an Operation | TASK-070 |
| EXE-1 | TASK-054 |
| EXE-4 | TASK-049 |
| EXE-5, ISO-1 and ISO-6 for several repositories | TASK-075, TASK-071 |
| EXE-6 for an Operation | TASK-054 |
| EXE-7 | TASK-052 |
| EXE-8 | TASK-054 |
| EXE-9 for Tasks without a running attempt | TASK-055 |
| EXE-10 for the Director | TASK-054, TASK-069, TASK-077, TASK-078 |
| GATE-1 | TASK-057 |
| GATE-2 | TASK-052, TASK-057 |
| GATE-3 | TASK-054, TASK-057 to TASK-059 |
| GATE-4 | TASK-057, TASK-059, TASK-073 |
| GATE-5 | TASK-059 |
| GATE-6 | TASK-056 |
| GATE-8 | TASK-058, TASK-063 |
| GATE-9 | TASK-060 |
| GATE-10 for verification | TASK-056, TASK-057, TASK-062 |
| DLV-1, DLV-4 for Operations and several repositories | TASK-062, TASK-063, TASK-074 |
| DLV-3, DLV-7, DLV-9 for Operations | TASK-062 |
| DLV-8 for Operations | TASK-074 |
| DLV-10 for Operations | TASK-054, TASK-062 |
| DLV-5 for issues and review comments | TASK-067 |
| LIM-1, LIM-3 for review cycles | TASK-060, TASK-063 |
| An Operation continues after a kernel restart | TASK-076, TASK-068 |
| WALKTHROUGH step 2 | TASK-052, TASK-053, TASK-068 |
| WALKTHROUGH step 5 | TASK-057 to TASK-059, TASK-068 |
| WALKTHROUGH step 7 | TASK-062, TASK-063, TASK-068, TASK-074 |
| Exit: scenario, manual GitHub check and manual run with a real model | TASK-068 |
