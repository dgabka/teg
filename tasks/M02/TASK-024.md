# TASK-024: Chief creates a Goal from its tab

Status: implemented
Dependencies: TASK-021, TASK-022

## Objective

Chief turns a request typed in its tab into a Goal holding one Task for a Specialist, and reads the state of its Goals on demand.

## Context

Implements: the start of the M2 exit, PLAT-7, DLV-10 for branch names and titles. ADR 0001: Chief judges the request, and the kernel never interprets it. ARCHITECTURE "Commands and messages": each tool is one typed kernel command, and the extension journals everything it reports and replays what the kernel has not confirmed. ARCHITECTURE "Repositories": Chief names the branch in the repository's own style, and its title for the Goal titles the pull request.

Modules: `protocol`, `record`, `kernel`, `daemon`, `extension`.

## Scope

- A Chief tool that creates a Goal through TASK-020's command: title, Specialist Role, optionally one repository, as an absolute Checkout path or an address, with the branch its result goes to, and instructions. It gives no start commit, and returns the Goal and Task IDs.
- Chief's state-changing commands travel as outcomes do: journaled in the Conversation, sent in order with a sequence number, replayed until confirmed, and applied at most once. The receipt carries the result, and a replay gets the original one.
- A read-only Chief tool returns Chief's open and ready Goals, with their Tasks, results and delivery, and the configured Specialist Roles, within one message frame.
- The kernel takes these commands only from Chief, and outcomes only from Specialists.

## Acceptance criteria

- Agent integration: a prompt typed into Chief's tab makes the scripted model call the tool. The Goal appears in `teg status`, and a Specialist starts in a Workspace at the default branch's head.
- Kernel logic: a create command replayed after a relaunch creates no second Goal and returns the same IDs. A Specialist's create command and Chief's outcome are rejected.
- An unknown Role, the Chief Role, a relative path, a branch or title that TASK-020 refuses, and instructions too large for a Task message are each rejected, with nothing recorded.
- Protocol fixtures pass on Node and on Bun.

## Validation

Kernel-logic, protocol and extension tests; Agent integration test on Linux.
