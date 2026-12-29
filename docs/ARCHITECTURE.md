# Teg architecture

How Teg is built to meet [REQUIREMENTS.md](REQUIREMENTS.md). Terms are defined in [GLOSSARY.md](GLOSSARY.md), the reasons for each choice are in [adr/](adr/), and [WALKTHROUGH.md](WALKTHROUGH.md) follows one Goal through every part.

## Components

```mermaid
flowchart LR
    user([User])
    subgraph rex[Rex server]
        pane[Teg pane]
        subgraph block[Block, one per Agent]
            launcher[Launcher]
            subgraph sandbox[Sandbox]
                pi[Pi with the Teg extension]
            end
        end
    end
    kernel[Kernel]
    record[(Record)]
    repos[Repositories and Workspaces]
    forge[Forge]

    user -- "talks to an Agent" --> pi
    user -- "approves, inspects" --> pane
    pane -- "user socket" --> kernel
    pi -- "inherited channel" --> launcher
    launcher -- "relays" --> kernel
    kernel -- "creates and closes blocks" --> rex
    kernel --> record
    kernel --> repos
    kernel --> forge
```

| Component | Responsibility | Runs |
| --- | --- | --- |
| Kernel | Only writer of the Record. Validates commands, dispatches Tasks, launches Agents, accepts commits, runs Gates, delivers, recovers. Never calls a model. | Supervised user service, outside any sandbox |
| `teg` | The user's command: status, pause, resume, cancel, attach, upgrade and the four user-only actions. It also runs the Teg pane. | Outside any sandbox |
| Launcher | The program of every Agent's Rex block. Fetches the Agent's launch specification, builds the sandbox, starts Pi inside it and relays Pi's channel to the kernel. | In the block, outside the sandbox |
| Teg extension | Gives the Agent its Teg tools, delivers messages, journals reports and enforces the Agent's model and Limits. | Inside Pi, inside the sandbox |

The kernel reaches the outside world through four interfaces, each with a fake for tests:

| Interface | Implementations |
| --- | --- |
| Host | Rex |
| Sandbox | Linux, macOS |
| Forge | GitHub, Gitea, GitLab |
| Clock | System |

## Identity

The launcher connects to the kernel from outside the sandbox, states the Agent and its launch number, and hands Pi one inherited descriptor. The extension talks over that descriptor and the launcher relays it, reconnecting when the kernel restarts. The kernel accepts only the newest launch of an Agent, so a stale launcher is refused before it starts Pi and no Conversation has two writers.

`teg` uses a separate user socket that no Agent may reach. Execution permissions never grant access to user-only actions. The kernel validates every command against the caller's authority and the current state, including the Role and Task attempt for Agent commands.

## Record

| Entity | States |
| --- | --- |
| Goal | open, ready, accepted, cancelled |
| Operation | planning, running, verifying, delivering, ready, closed |
| Task | pending, ready, assigned, stopping, done, failed, cancelled |
| Agent | starting, working, idle, waiting on user, stopped, retired |

Goals, Operations and Tasks can also be paused. The Record further holds:

- Plans, their Milestones, and the review rounds counted against each Milestone
- every attempt at a Task: the Agent, its outcome and the commits it produced
- Gate evidence, with the commit range each piece covers
- each Agent's launch specification and model, fixed at first launch
- messages, usage, and every asset Teg intends to create or has created

An Operation stores a copy of its Operation definition when it starts. A Task that Chief manages itself is recorded with its own result branch, Limits and delivery state, as an Operation is, but without a Director, a Plan or definition Gates. A Goal is ready when all its work is ready, and returns to open when work is added. Every state change and the event describing it are written in one transaction.

## Agents

Teg creates and owns a Rex session named `teg`. The kernel creates each Agent as a hidden block in that session, with the launcher as its program. The launch specification is computed once and stored: model combination, tools, skills, instructions, Conversation ID, Workspaces and sandbox grants. Grants are the narrowest of what the Role, the Operation definition and the Standing policies allow. A relaunch reuses the stored specification, so later edits to a Role do not change a running Agent.

| Event | What the kernel does |
| --- | --- |
| Task ready for a Role | Assigns it to any idle Agent of that Role, or launches one below the staffing maximum. |
| Context passes the rotation threshold | Assigns no further Task to that Agent. |
| Context nears its limit during a Task | Has the Agent write a handoff note, fails the attempt and gives the Task to a fresh Agent with the note. |
| Agent has nothing to do | Stops the process and closes the block. The Conversation stays on disk. |
| Follow-up for a stopped Agent | Launches it again into the same Conversation. |
| Goal accepted or cancelled | Retires its Agents, archives their Conversations and removes their Workspaces. |

The extension cancels every compaction and blocks switching, forking or branching the Conversation from inside Pi. It checks provider, model and reasoning effort before every model request and stops the run on a mismatch. It also stops the run when the Task's token cap is reached, which holds while the kernel is down.

Agents hold no model login. The kernel keeps each Agent's Pi credential file current with short-lived access tokens taken from the user's own Pi profile, and a running Pi reads the file again when it changes.

Attaching places an Agent's block beside the user's current pane. A block belongs to one Rex session, so when the user is in another session the kernel first puts the block in a window of its own, transfers that window and then places the block. Detaching hides it again. Neither interrupts the Agent.

## Commands and messages

Agents act only through tools that the extension provides. Each tool is one typed kernel command.

| Role kind | Commands |
| --- | --- |
| Chief | Create a Goal, start an Operation, compose an Operation definition, send instructions to a Director, add a repository to an Operation, create a Task outside an Operation, send such a Task back to its Agent, rerun failed CI jobs, waive the forge Gate where a Standing policy allows it, request a user-only action, write and search Memory, query the Record. |
| Director | Accept or amend a Plan, repeat failed Gates, deliver again in one repository, rerun failed CI jobs, waive the forge Gate where its Operation definition or a Standing policy allows it, report the Operation's outcome, escalate. |
| Specialist | Report a Task outcome, submit a Plan, report a verdict, escalate. |

An outcome names the attempt, the result (done, failed or blocked), a short summary and, for code, the commit. The kernel rejects an outcome from a stopped attempt, and one from a Workspace with uncommitted changes. It puts a concise notice in the Supervisor's inbox. Details stay in the Record and are read on demand.

Agents hold no forge login. They read issues, review comments and CI logs through a kernel command.

Every message to an Agent carries an ID and is stored before it is sent. The extension injects it as steering when it changes or cancels the current Task, and as a follow-up otherwise. It tracks the ID until the message is in the Conversation on disk, then acknowledges it. The kernel resends unacknowledged messages after a reconnect or relaunch, and the extension drops IDs it already holds. Acknowledgement means the message was persisted, not that the model acted on it.

The extension journals everything it reports in the Conversation, in order, and replays what the kernel has not confirmed. Typed input in an attached Agent other than Chief is journaled when it arrives. The kernel accepts no outcome from that Agent until it has reported whether the instruction changed scope, dependencies or Gates, and forwards that report to the Supervisor.

Pausing, cancelling or reassigning a Task takes effect only once its Agent has stopped: the run is aborted, the queue cleared and no tool process remains. If the Agent does not confirm in time, the kernel ends the process.

## An Operation from start to finish

1. Chief starts an Operation from an Operation definition and names the repositories it can change. Chief can add another until the Operation is ready. The kernel checks it against the Standing policies and appoints a Director.
2. A Planner submits a Plan. Each Task names its Role, at most one repository and its dependencies. Milestones cut the Plan into ordered segments. The kernel validates the Plan, and the Director accepts it or asks for changes.
3. Within the current segment, the kernel dispatches each Task whose dependencies are done, starting the Agent's Workspaces at the Operation's current result commits.
4. The Agent reports the Task done at a commit. If that commit builds directly on the current result commit in its repository, the kernel accepts it. Otherwise it sends the Agent back to update and resolve.
5. When a segment's Tasks are done, its Milestone is reached. The kernel runs the command Gates and creates verdict Tasks. If a Gate fails, the Director adds fix Tasks to the same segment, and then every Gate must pass again at the new commits. It can also repeat the failed Gates without a fix. The next segment starts only when all Gates pass and no Task of the segment is open.
6. After the final Milestone the kernel pushes the accepted commit in each repository that changed and opens a draft merge request there. It reads CI for those commits. On a failure the Director adds fix Tasks, which go back to step 5, reruns the failed jobs or asks for a waiver.
7. When every Gate has passed or been waived for the delivered commits, the kernel marks the merge requests ready, the Goal becomes ready and the Teg pane offers acceptance.

## Repositories

Teg works on any repository the user points it at, by one of their checkouts or by its address. No repository is configured. The kernel identifies a repository by the address of its remote and takes the forge from that address's host. github.com is known as GitHub. Configuration lists other forge hosts with their kind, and can mark a host as mirror-only. A repository on a known forge host is delivered as a merge request unless the user or a Standing policy keeps the work local. A repository on a mirror-only or unknown host is delivered as a local branch and never receives a merge request. Work that adds no commit delivers nothing. The kernel reaches a forge with the user's own login: on GitHub, `gh` for the API and `git push` with the user's Git credentials.

For each repository Teg keeps two things:

| | Written by | Purpose |
| --- | --- | --- |
| Checkout with worktrees | Agents and the kernel | Each Workspace is a worktree on the branch `teg/<operation>/<agent>`, which never leaves Teg's checkout. A Specialist of an Operation has a Workspace in each repository that the Operation had when the Agent was launched. |
| Kernel repository | The kernel only | Holds every accepted commit. The result of an Operation is one commit for each of its repositories, recorded here. |

Accepting a Task's commits is one step that can be repeated safely. The kernel records its intent, copies the commits into the kernel repository, checks that they build directly on the current result commit, and records the new result commit together with the Task's completion. A crash at any point leaves either the old result or the new one. Dependent Tasks are released only after that record.

Gates, Workspaces for verification and pushes all use exact commit IDs from the kernel repository. Branches in the checkout are a convenience, and the kernel resets them from the Record. A push states the remote commit the kernel last pushed. If the remote holds something else, delivery stops and the user is told. A merge request is found by its number once recorded, and until then only an open one on its branch is adopted ([ADR 0015](adr/0015-kernel-delivers.md)).

A Task that names no start commit starts at the head of the default branch at its repository's address, and its merge request targets that branch. The Agent that titles a merge request also names its branch, in the repository's own style such as `fix/readme-typo`: the Director for an Operation, and Chief for a Task it manages. Such a Task's merge request takes Chief's title for the Goal, and the accepted attempt's summary as its description. To publish nothing that mentions Teg (DLV-10), Agents commit under the user's Git identity for the repository, which the kernel writes into the configuration of Teg's checkout. The kernel accepts no commit with another identity, or with a message that mentions Teg or its identifiers, and refuses such a branch name, title or description.

The kernel records its intent before it creates a worktree, a branch or a merge request, and adopts what it finds on restart. It removes a Workspace only when nothing in it is uncommitted or untracked, apart from ignored files. Anything else is kept and reported.

## Gates

In each repository of the Operation, a Milestone has a base, the result commit when its segment began, and a head, the current result commit.

| Kind | How it is evaluated |
| --- | --- |
| Command | The kernel exports the head from the kernel repository into an empty directory and runs the command there in a sandbox with no credentials. Exit code 0 passes. The Gate runs in the repository it names, or in every one if it names none. |
| Verdict | An Agent examines the range from base to head in every repository, following the Gate's own instructions, and accepts or rejects it. It must have written no commit in these ranges, and starts in Workspaces without uncommitted or untracked files. If it ends without a verdict, the Gate fails. After a fix the same Agent can be resumed, and its new verdict covers the whole ranges. |
| Forge | Applies when the delivered commit contains its forge's CI definition and that definition runs on pushes or merge requests: a workflow under `.github/workflows/` on GitHub, `.gitlab-ci.yml` on GitLab. Once the draft merge request is open, the kernel reads the results for the delivered commit, or for a merge result built from it, until it marks the merge request ready. A workflow run or pipeline counts as one result, judged by its own conclusion or status, so jobs the forge lets fail and optional manual jobs do not count against it. Other checks and commit statuses count one by one. Success and neutral pass. Pending, skipped and older results do not, and a job waiting for a deployment approval is left out. No check names are configured. |

Every Gate must hold at the same heads. The only alternative is a waiver: from the user, or for the forge Gate from a Supervisor that the user's Operation definition or Standing policy allows to waive it.

The forge Gate fails when no result arrives within one time limit, 10 minutes by default, or when not every result has finished within a second, 2 hours by default. The kernel reports a failure to the Supervisor with the end of each failing job's log. The Supervisor can send the work back, rerun the failed workflow runs or ask for a waiver. Each rerun or send-back counts against the Task's retry Limit.

## Isolation

| Access | What |
| --- | --- |
| Read and write | The Agent's Workspaces, the checkout's Git directory except as listed below, and a private directory holding its home, Conversation and temporary files |
| Read only | The system, the user's checkouts, and the checkout's hooks, configuration and other Agents' worktree entries |
| Hidden | The user's home directory apart from the checkouts and whatever the Role grants, and other Agents' private directories |
| Local sockets | No Agent may connect to local sockets. The Agent-to-kernel channel uses an inherited descriptor. See [ADR 0025](adr/0025-agents-cannot-reach-local-sockets.md). |
| Environment | Built from the Role. Nothing is inherited from the user. |

The sandbox is built with the library interface of Anthropic Sandbox Runtime at a pinned version, on both platforms. At start the kernel runs a probe inside the sandbox that attempts each forbidden action. If the probe fails, the kernel launches no Agent. A Role names the capabilities it needs, such as a browser, and is unavailable on a host where the probe for that capability has not passed.

A worktree entry created after an Agent launched is not protected from that Agent. The kernel repairs a damaged entry, and the commits are safe in the kernel repository.

## Recovery

The kernel treats the Record as intent and the machine as fact. At start, and whenever its connection to Rex returns, it compares the two: Rex blocks, processes, worktrees, branches and merge requests. It then repairs by the ladder in [ADR 0016](adr/0016-recovery-ladder.md). Before it replaces an Agent's process it confirms that the old one is gone.

An Agent is working while a model request, a tool or a stream is active. It is waiting on the user while Pi shows a dialog or Rex reports the block as blocked. It is stalled when it is alive, none of these hold and nothing has happened for the stall threshold. A long quiet command is bounded by the Task's time Limit, not by the stall threshold. Retry counts are kept in the Record.

The kernel sums the usage every Agent reports and stops an Operation's Agents when an Operation Limit is reached. While the kernel is down, each Agent is bounded by its Task's own cap.

## Chief and the user

The kernel keeps one Chief running in a visible tab of the `teg` session, with the Teg pane beside it. Chief has no Workspace. Each Chief Conversation opens with a brief the kernel builds from the Record: open Goals, their state and pending decisions.

The Teg pane is run by `teg`, outside any sandbox. It lists what needs the user and reports itself to Rex as waiting. A user-only action is approved there, or with a `teg` command. Each approval names one exact action and the commits it applies to, works once, and is void if the Goal has changed since. Chief stays free to talk throughout.

## Upgrades

The kernel is replaced only by `teg upgrade`. The kernel supports the extension protocol of the current and the previous release. `teg upgrade` refuses while a running Agent speaks an older one, and offers to stop idle Agents so that they relaunch with the new extension.

## Configuration and Memory

Roles, Operation definitions, Standing policies, forge hosts and the forge Gate's time limits are declared in one JSON file in Teg's configuration directory, `~/.config/teg/`. Each Role's instructions are a Markdown file that the JSON names. The user's checkouts are given as a list of directories. The kernel validates the configuration when it loads it and refuses to start on an invalid file.

Memory is a folder of Markdown files outside every sandbox. Chief writes and searches it through the kernel, which reads the files afresh for every search and leaves out suppressed ones. Archived Conversations sit outside every sandbox as well, and a timer in the Record deletes each one when its retention period ends.
