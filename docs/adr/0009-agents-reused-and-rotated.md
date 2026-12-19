# Agents are reused across Tasks and rotated before compaction

A Plan can hold a hundred small Tasks, far more than an Operation's staffing allows to run at once. An Agent holds one Task at a time and many over its life, so it keeps what it learned about the code. When its context passes a threshold, the kernel gives it no further Tasks and starts a fresh Agent of the same Role. An Agent with nothing to do is stopped, and its Conversation stays resumable until the Goal is accepted.

## Considered Options

| Option | Why not |
| --- | --- |
| A fresh Agent per Task | Every Agent re-reads the same code before a small change, and a hundred Tasks leave a hundred Conversations. |
| One Agent per Role for the whole Operation, compacting as it goes | Quality decays as compaction drops detail. |

## Consequences

- Staffing caps the Agents working at once, not the number of Tasks.
- No Conversation is ever compacted. An Agent that nears its context limit during a Task writes a handoff note, and a fresh Agent takes the Task over.
- A follow-up about a Task goes to the Agent that did it. The kernel records which and resumes it.
- A stopped Agent holds no memory. A running one holds about 200 MiB.
