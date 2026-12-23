# TASK-025: Chief is told about the Tasks it supervises

Status: implemented
Dependencies: TASK-020, TASK-021

## Objective

The kernel puts a concise notice in Chief's Conversation when a Task it supervises fails before it starts, when an attempt at one ends, and when one of its Goals becomes ready.

## Context

Implements: EXE-10. Chief supervises every Task in M2. ARCHITECTURE "Commands and messages": notices are concise and details are read on demand; a message to an Agent carries an ID, is stored before it is sent, is injected as a follow-up unless it changes the current Task, and is acknowledged once it is in the Conversation on disk. ADR 0004: reports wait in the kernel until Chief is free. Backlog M2 decisions: the user reads `teg status`, so notices go to Chief only.

Modules: `protocol`, `record`, `kernel`, `daemon`, `extension`.

## Scope

- A notice message kind, sent, resent and acknowledged as Task messages are, and injected as a follow-up.
- In the transaction that records the event, one notice for: a Task that fails before its first attempt, with the reason; an attempt reported done, with its commit if any; failed or blocked, with its summary; a reported commit the kernel rejected, with the reason; and a Goal that became ready, with where its result is.
- Each notice names its Goal and Task and fits one message frame.

Excluded: forge Gate failures (TASK-032), the Teg pane (M5).

## Acceptance criteria

- Kernel logic: each event requests exactly one notice, and replaying a report or an effect result requests none.
- Agent integration: a notice reaches Chief's scripted model as a follow-up, and its acknowledgement is recorded only once it is in the Conversation file.
- A notice for a Chief that is not connected is delivered once Chief connects.
- Protocol fixtures pass on Node and on Bun.

## Validation

Kernel-logic and protocol tests; Agent integration test on Linux.
