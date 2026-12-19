# A deterministic kernel owns the Record and enforces limits and gates

The Record and the enforcement of limits and gates must survive the failure of any Agent, Chief included, and must not rest on a model keeping a promise. One always-on kernel process that never calls a model is the only writer of the Record and the only launcher of Agents. It routes messages between Agents and validates every state change. Agents, Chief included, are its clients: they judge meaning and submit typed commands, and the kernel never interprets natural language.

## Considered Options

| Option | Why not |
| --- | --- |
| Chief orchestrates through a Pi extension, with no daemon, as pi-interactive-subagents does | Stall detection, message delivery and limits stop whenever Chief's process stops. Recovery depends on a model re-reading its notes. |
| No daemon; every Agent writes a shared database | Timers run only while some Agent is alive, and enforcement runs inside the Agents it constrains. |
| Kernel as record and message bus; Supervisors enforce gates | "Cannot relax gates to claim success" becomes a promise in a prompt. |

## Consequences

- Each host runs a supervised service.
- The kernel and the extension inside each Agent share a versioned protocol, because Agents outlive kernel upgrades.
- Every gate needs evidence a program can check.
- The kernel can be tested without model calls.
