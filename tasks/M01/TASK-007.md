# TASK-007: The Task reaches its Agent as an acknowledged message

Status: implemented
Dependencies: TASK-003, TASK-006

## Objective

A ready Task is assigned to a Specialist, recorded as an attempt and sent over the inherited descriptor as a message that the extension acknowledges once it is in the Conversation on disk.

## Context

Implements: ROADMAP M1 points 1 and 3, inbound; the Task-attempt and message-ID contracts. ADRs 0001, 0002.

Modules: `protocol`, `record`, `kernel`, `daemon`, `extension`, `testkit`.

ARCHITECTURE "Agents" and "Commands and messages". RESEARCH "What survives interruption?": listeners see `message_end` before Pi appends the entry, so receipt is not delivery.

## Scope

- Dispatch: a ready Task goes to an idle Agent of its Role, or the kernel launches one with its Workspace. The dispatch command records the attempt (Task and Agent) and the assignment, and requests a send-message effect for the Task message, in one transaction.
- Messages: each carries an ID, and the requested send-message effect is the stored message. The effect runner in `daemon` writes it to the Agent's channel, and a command records it as sent. The Task message names the Task, the attempt, the Workspace and the instructions.
- Extension: injects the message as a follow-up, stores its ID with it in the Conversation, and acknowledges once the message is in the Conversation file. The acknowledgement arrives as a command that records it.
- On every connection a command requests the send-message effect again for each unacknowledged message, and the extension injects no ID it already holds.

Excluded: steering, cancelling and typed input (M5), proving resend across failures (M6), staffing (M4).

## Acceptance criteria

- Agent integration: after a Task is created in process, a hidden block starts and the scripted endpoint's next request contains the Task's instructions.
- Agent integration: when the kernel records the acknowledgement, the Conversation file already holds the message and its ID.
- Kernel logic: the dispatch command's transaction holds the attempt, the assignment and the requested send-message effect with its message ID.
- Protocol: a resent message whose ID the extension holds is not injected again.
- Protocol fixtures for the new messages pass on Node and on Bun.

## Validation

Kernel-logic, protocol and Agent integration tests.
