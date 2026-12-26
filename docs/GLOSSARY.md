# Teg

Teg is a persistent personal assistant and agent orchestrator, described in [VISION.md](VISION.md). This glossary fixes the words for its work, its agents and what it knows.

## Language

### Work

**Goal**:
An outcome the user can accept independently of any other.
_Avoid_: objective, request, ticket

**Operation**:
A coordinated effort toward a **Goal**, run by one **Director** on the terms of an **Operation definition**.
_Avoid_: project, mission, pipeline

**Operation definition**:
The terms an **Operation** runs under: staffing per **Role**, permissions, limits and gates. The user predefines one for a recurring kind of work, and **Chief** composes one when none fits.
_Avoid_: template, workflow, playbook

**Plan**:
The set of **Tasks** for an **Operation**, each naming the **Role** that does it, the repository it changes and the Tasks it depends on. It takes effect when the **Director** accepts it, and the Director can amend it afterwards.
_Avoid_: backlog, roadmap, todo list

**Milestone**:
The end of one segment of a **Plan**, reached when that segment's **Tasks** are done, at which the **Operation**'s **Gates** run. The end of a Plan is always a Milestone.
_Avoid_: phase, stage, checkpoint

**Task**:
A bounded unit of work assigned to exactly one **Agent**.
_Avoid_: job, step, todo

### Authority

**Standing policy**:
A rule the user writes once, for one project or for all, that grants authority or bounds work. It can require **Gates** and cap **Limits**, and unlike **Memory** it is binding.
_Avoid_: preference, guideline, setting

**Gate**:
A verification that an **Operation definition** or a **Standing policy** requires before an **Operation**'s result counts as ready.
_Avoid_: check, approval, quality bar

**Limit**:
A cap on what an **Operation** or **Task** may consume, such as **Agents**, retries, review cycles, time or cost.
_Avoid_: budget, quota

### Agents

**Role**:
A named definition of an **Agent**: expertise, skills, tools, permissions and model combinations. Its kind is **Chief**, **Director** or **Specialist**.
_Avoid_: agent definition, agent type, persona

**Agent**:
A running instance of a **Role** with its own **Conversation**.
_Avoid_: subagent, worker, bot

**Chief**:
The one **Agent** that interprets the user's intent and owns every **Goal**, across all the user's projects.
_Avoid_: orchestrator, captain, main agent

**Director**:
An **Agent** that **Chief** appoints to run one **Operation**.
_Avoid_: coordinator, manager, lead

**Specialist**:
An **Agent** whose **Role** gives it defined expertise, skills, tools and permissions.
_Avoid_: crewmate, expert

**Supervisor**:
The **Agent** that a **Task**'s outcome is reported to: the **Director** for Tasks belonging to its **Operation**, **Chief** otherwise. It is a relationship between two Agents, not a **Role**.
_Avoid_: parent, owner, boss

### Repositories

**Checkout**:
A working copy of a repository that the user manages by hand. It is read-only to every **Agent**.
_Avoid_: clone, repo, working directory

**Workspace**:
An isolated working copy of one repository that Teg creates for one **Agent**, in Teg's own location.
_Avoid_: checkout, sandbox, worktree

### Knowledge

**Record**:
Teg's authoritative account of execution: the state and outcome of every **Goal**, **Operation**, **Task** and **Agent**. It does not depend on any **Conversation** or on **Memory**.
_Avoid_: state, log, history, database

**Memory**:
Durable knowledge that **Chief** curates from interactions and findings, such as personal preferences and project conventions. It is advisory and never grants authority.
_Avoid_: knowledge base, notes, context

**Conversation**:
An **Agent**'s working context: its transcript with the model and with whoever instructs it. It is disposable and never authoritative.
_Avoid_: session (Pi and Rex each mean something else by it), chat, thread
