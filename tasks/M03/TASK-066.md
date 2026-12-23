# TASK-066: Chief answers the Director of an Operation

Status: ready
Dependencies: TASK-051

## Objective

Chief sends instructions to a Director, for example the user's answer to a question that the Director escalated.

## Context

Implements: the reply to an escalation. VISION "Authority and intervention": Agents escalate consequential ambiguity. ARCHITECTURE "Commands and messages": Chief can send instructions to a Director. Until the user can attach to a Director in M5, there is no other way to answer one.

Modules: `protocol`, `kernel`, `extension`.

## Scope

- A Chief tool, journaled as in TASK-024, naming the Operation and a text.
- The Director receives it as a stored, acknowledged message. A stopped Director is launched again into its Conversation.
- The message changes nothing by itself. Changes to the Plan, a Gate or a Limit go through their own commands.
- Refused once the Operation is ready or its Goal accepted. Reopening a ready Operation is M5, with WALKTHROUGH step 8.
- The escalation notice from TASK-051 names the Operation, so that Chief can answer it.

## Acceptance criteria

- Agent integration: the Director escalates a question and is stopped. The user answers in Chief's tab, and the Director's next model request holds its earlier Conversation and the answer.
- Kernel logic: a replayed command sends one message. An unknown Operation, a ready one and a text too large for a frame are each refused.
- A Specialist and another Director are refused the command.
- Protocol fixtures pass on Node and on Bun.

## Validation

Kernel-logic and protocol tests; Agent integration test on Linux.
