# TASK-008: The extension cancels every compaction

Status: implemented
Dependencies: TASK-006

## Objective

No Agent's Conversation is ever compacted, whatever starts the compaction.

## Context

Implements: EXE-3, "No Conversation is ever compacted", brought forward to M1 by roadmap review RR-09. ADR 0009.

Modules: `extension`.

Pi's `session_before_compact` fires for manual, threshold and overflow compaction and can cancel it (Pi extension documentation). The rest of EXE-3, rotation and handoff notes, is not in M1: RR-09 moves it to M4.

## Scope

The Teg extension cancels every compaction.

Excluded: what an Agent does once it overflows its context (M4).

## Acceptance criteria

- Threshold: the scripted endpoint reports usage past Pi's compaction threshold. The compaction is cancelled, the Conversation file holds no compaction entry and the endpoint receives no summarisation request.
- Manual: `/compact` typed into the Agent's block is cancelled with the same result.
- Overflow: a context-overflow error from the endpoint leads to no compaction and no retry with a compacted context.
- Each case holds with compaction enabled in the Agent's Pi settings.

## Validation

Agent integration tests with the scripted endpoint.
