# Teg architecture

How Teg is built to meet [REQUIREMENTS.md](REQUIREMENTS.md). Terms are defined in [GLOSSARY.md](GLOSSARY.md), the reasons for each choice are in [adr/](adr/), and [WALKTHROUGH.md](WALKTHROUGH.md) follows one Goal through every part.

## Components

```mermaid
flowchart LR
    user([User])
    subgraph rex[Rex server]
        subgraph block[Block, one per Agent]
            launcher[Launcher]
            subgraph sandbox[Sandbox]
                pi[Pi with the Teg extension]
            end
        end
    end
    kernel[Kernel]
    record[(Record)]
    repos[Teg's checkouts and Workspaces]
    forge[Forge]

    user -- "Rex client: talks to an Agent" --> pi
    user -- "teg command" --> kernel
    launcher -- "starts" --> pi
    pi -- "its own socket" --> kernel
    kernel -- "creates and closes blocks" --> rex
    kernel --> record
    kernel --> repos
    kernel --> forge
```

| Component | Responsibility | Runs |
| --- | --- | --- |
| Kernel | Only writer of the Record. Validates commands, dispatches Tasks, launches Agents, combines commits, runs Gates, delivers, recovers. Never calls a model. | Supervised user service, outside any sandbox |
| `teg` | The user's command: status, pause, resume, cancel, attach and the four user-only actions. | The user's shell |
| Launcher | The program of every Agent's Rex block. Asks the kernel for the Agent's launch specification, builds the sandbox and starts Pi inside it. | In the block, outside the sandbox |
| Teg extension | Gives the Agent its Teg tools, delivers messages, reports events and shows confirmations. | Inside Pi, inside the sandbox |

The kernel reaches the outside world through four interfaces, each with a fake for tests:

| Interface | Implementations |
| --- | --- |
| Host | Rex |
| Sandbox | Linux, macOS |
| Forge | GitHub, Gitea, GitLab |
| Clock | System |

## Identity

The kernel listens on one Unix socket per Agent and mounts it into that Agent's sandbox only, so the socket identifies the caller. The user socket is mounted into no sandbox, which is why no Agent can issue a user-only action. The kernel validates every command against the caller's Role, its Task and the current state, whatever the extension did or did not check.

## Record

| Entity | States |
| --- | --- |
| Goal | open, ready, accepted, cancelled |
| Operation | planning, running, verifying, delivering, ready, closed |
| Task | pending, ready, assigned, done, failed, cancelled |
| Agent | starting, working, idle, waiting on user, stopped, retired |

Goals, Operations and Tasks can also be paused. The Record further holds Plans and Milestones, Gate evidence, messages, the commit each Task produced, and every asset Teg created: Workspaces, branches and merge requests. An Operation stores a copy of its Operation definition when it starts, so later edits to the definition do not change it.

Every state change and the event describing it are written in one transaction.

## Agents

The kernel creates a hidden Rex block whose program is the launcher. The launch specification comes from the Agent's Role and Task: model, tools, skills, instructions, Conversation ID, Workspace and sandbox grants. The model is the first combination the Role lists. The extension checks it before every model request and stops the run if another model is active. The launcher removes Rex's resume token from Pi's environment, so Rex never holds a resume record for an Agent.

| Event | What the kernel does |
| --- | --- |
| Task available for the Role | Assigns it to an idle Agent, or launches one below the staffing maximum. |
| Context passes the rotation threshold | Assigns no further Task to that Agent. |
| Agent has nothing to do | Stops the process and closes the block. The Conversation stays on disk. |
| Follow-up for a stopped Agent | Launches it again into the same Conversation. |
| Goal accepted or cancelled | Retires its Agents, archives their Conversations and removes their Workspaces. |

Attaching places an Agent's block beside the user's current pane. A block belongs to one Rex session, so when the user is in another session the kernel first puts the block in a window of its own, transfers that window and then places the block. Detaching hides it again. Neither interrupts the Agent.

## Commands and messages

Agents act only through tools that the extension provides. Each tool is one typed kernel command.

| Role kind | Commands |
| --- | --- |
| Chief | Create a Goal, start an Operation, compose an Operation definition, create a Task outside an Operation, request a user-only action, write Memory, query the Record. |
| Director | Accept or amend a Plan, report the Operation's outcome, escalate. |
| Specialist | Report a Task outcome, submit a Plan, report a verdict, escalate. |

An outcome names the result (done, failed or blocked), a short summary and, for code, the commit. The kernel stores it and puts a concise notice in the Supervisor's inbox. Details stay in the Record and are read on demand.

Agents hold no forge login. They read issues, review comments and CI logs through a kernel command, and the kernel fetches them with the user's login.

Every message to an Agent is stored before it is sent. The extension injects it as steering when it changes or cancels the current Task, and as a follow-up otherwise. Delivery counts only once the message appears in the Conversation on disk. Until then the kernel sends it again after a reconnect or relaunch, and the extension drops any message ID the Conversation already holds.

When the user types into an attached Agent other than Chief, the extension tells the kernel. Before that Agent next goes idle it must report whether the instruction changed scope, dependencies or Gates, and the kernel forwards the report to its Supervisor.

## An Operation from start to finish

1. Chief starts an Operation from an Operation definition. The kernel checks it against the Standing policies and appoints a Director.
2. A Planner submits a Plan. The kernel validates it, and the Director accepts it or asks for changes.
3. The kernel dispatches each Task whose dependencies are done to an Agent of its Role.
4. The Agent reports the Task done at a commit. The kernel adds the commit to the Operation's branch if it applies on top, and otherwise sends the Agent back to update and resolve.
5. At a Milestone the kernel stops dispatching, runs command Gates itself and creates verdict Tasks for the Roles the Gates name. A failed Gate goes to the Director, who adds fix Tasks. The Gate then runs on the new commits.
6. After the final Milestone the kernel pushes the branch, opens or updates the merge request and watches CI.
7. With every Gate passed for the delivered commit, the Goal becomes ready and Chief's pane shows the acceptance confirmation.

## Workspaces and Git

Teg keeps its own checkout of each repository and fetches it from the forge. A Workspace is a worktree of that checkout, on the branch `teg/<operation>/<agent>`. The Operation's branch is `teg/<operation>/result` and is checked out nowhere. An Agent verifying a Gate gets a Workspace detached at the commit under test.

The kernel runs Git with hooks disabled. It records the commit each branch should point to and restores a branch that an Agent moved. It removes any worktree it did not create. It removes a Workspace only when everything in it is committed or listed in the Record as Teg's own. Anything else is kept and reported.

## Isolation

| Access | What |
| --- | --- |
| Read and write | The Agent's Workspace, its own worktree entry, the checkout's object and branch storage, a private home directory |
| Read only | The system, the user's checkouts, the rest of Teg's checkout including hooks and configuration |
| Hidden | The user's home directory apart from the checkouts and whatever the Role grants, files marked as secret, other Agents' sockets |
| Environment | Built from the Role. Nothing is inherited from the user. |

The launcher builds the sandbox with the library interface of Anthropic Sandbox Runtime on both platforms. It is configured without a network section so that the network stays open, with Unix sockets allowed so that the Agent reaches its kernel socket, and on macOS with terminal access allowed so that Pi's interface can start. A Role whose tools are installed under the user's home directory must grant read access to the whole installation directory. On Linux a browser inside the sandbox runs with `--no-sandbox` and a temporary directory inside the Workspace.

## Recovery

The kernel treats the Record as intent and the machine as fact. At start, and whenever its connection to Rex returns, it compares the two: Rex blocks, processes, worktrees, branches and merge requests. It then repairs by the ladder in [ADR 0016](adr/0016-recovery-ladder.md). A block that Rex restored as a shell is replaced by a fresh launch in the same position.

## Chief and the user

Chief is an Agent like any other, with a Role that grants no Workspace. Each Chief Conversation opens with a brief the kernel builds from the Record: open Goals, their state and pending decisions. When one of the five attention triggers occurs, the extension shows a dialog in Chief's pane, which Rex reports as waiting on the user. A user-only action uses the same dialog and names the exact action.

## Configuration and Memory

Roles, Operation definitions and Standing policies are declarative files in Teg's configuration directory. The kernel validates them when it loads them. Memory is a folder of Markdown files that Chief searches with ripgrep and writes through the kernel.
