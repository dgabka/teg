# TASK-011: The Agent reports its outcome over the channel

Status: implemented
Dependencies: TASK-007, TASK-010

## Objective

A Specialist reports its Task outcome through a Teg tool. The report is journaled in the Conversation, reaches the kernel over the inherited descriptor, is validated by the kernel and is applied once.

## Context

Implements: ROADMAP M1 points 3, outbound, and 4; EXE-6 end to end; the report-journal and Task-attempt contracts. ADRs 0001, 0007.

Modules: `protocol`, `kernel`, `daemon`, `extension`.

ARCHITECTURE "Commands and messages" and "Identity": the kernel validates every command, whatever the extension checked.

## Scope

- Tool "report Task outcome": the attempt, the result (done, failed or blocked), a short summary and, for code, the commit.
- The extension journals each report in the Conversation, in order and with a sequence number, before sending it. The kernel confirms each entry once applied. On every connection the extension replays unconfirmed entries in order, and the kernel applies each entry at most once.
- The kernel validates the command against the caller's Role kind, its current attempt and the Task's state.
- For done, the command requests the copy-commit effect of TASK-010; failed marks the Task failed, and blocked is recorded.

Excluded: reporting to the Supervisor (M2), the EXE-11 rejections (M5), journaling typed input (M5).

## Acceptance criteria

- Agent integration: the scripted model commits in the Workspace with bash and calls the tool. The commit is in the kernel repository and the Record shows the Task done.
- The journal entry is in the Conversation file before the kernel receives the report.
- A report written straight to the descriptor from inside the sandbox, naming another attempt, is rejected.
- Protocol: replaying an entry the kernel has already applied changes nothing.
- Protocol fixtures for the new messages pass on Node and on Bun.

## Validation

Kernel-logic, protocol and Agent integration tests.
