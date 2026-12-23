# TASK-071: Chief adds a repository to a running Operation

Status: ready
Dependencies: TASK-059, TASK-063, TASK-066

## Objective

When work turns out to need another repository, Chief adds it to the Operation, and the Director can plan Tasks in it.

## Context

ARCHITECTURE "Commands and messages": Chief can add a repository to an Operation. ARCHITECTURE "Agents": an Agent's launch specification, with its Workspaces, is fixed at first launch.

Modules: `protocol`, `record`, `kernel`, `daemon`, `extension`.

## Scope

- A Chief tool, journaled as in TASK-024, names the Operation and one repository, with the option to keep its result local.
- Its checkout is prepared as in TASK-051. The Director is then told. A failure is reported to Chief and the Director, and the Operation continues without it.
- The current Milestone's base in the new repository is its start commit. While the checkout is prepared, no Milestone passes.
- An Agent launched earlier keeps the Workspaces it has. From then on every planning, Plan and verdict Task goes to an Agent with a Workspace in each repository, launched if there is none.
- Refused for a repository the Operation already has, and once the Operation is ready. After failed CI it is still allowed.

## Acceptance criteria

- Kernel logic: after the addition, an amended Plan can name the repository, and every later round covers it. Before its checkout is ready, such a Plan is refused.
- An addition during the final round does not change that round. The Director learns of the repository before anything is delivered, and can add Tasks in it.
- After an addition, a returned Plan goes to a new Planner that sees every repository.
- A replayed command adds the repository once.
- Only Chief can use the command.
- Agent integration: the Director escalates that a second repository is needed, Chief adds it, and the Operation delivers in both.

## Validation

Kernel-logic and protocol tests; Agent integration test on Linux.
