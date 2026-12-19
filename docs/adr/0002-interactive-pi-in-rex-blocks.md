# Agents are interactive Pi processes in Rex blocks that only Teg launches

The user must be able to attach to any Agent mid-response, steer it and detach without stopping it, and Teg must not reimplement Pi's interface. Every Agent is therefore an ordinary interactive Pi process in a Rex block that Teg creates hidden, with a Teg extension inside it as the channel to the kernel. Attaching places that block in a window. Only Teg launches and relaunches Agents, always from the Record, and Rex's program resume is never used for them.

## Considered Options

| Option | Why not |
| --- | --- |
| Headless Pi under the kernel, over RPC or the SDK | Pi documents no live terminal handoff, so attaching needs a chat interface of Teg's own. Every kernel restart ends every Agent. |
| Headless Pi, relaunched interactively on attach | Attaching aborts the running turn. |
| Pi Durable as the harness | Its durable tasks, deduplicated submissions and multi-client conversations fit Teg. Its API changes without notice, and it is not the Pi coding agent: it has no terminal interface, skills or Pi extensions. |
| Rex program resume after a server restart | Rex never saves a sandboxed program. Resuming plain Pi would bring an Agent back without Teg's extension and restrictions. |

## Consequences

- No Agent runs without a Rex server. A Rex restart ends every Agent mid-step, and the kernel relaunches each into its Conversation.
- Kernel restarts and upgrades leave running Agents untouched. They reconnect.
- Every Agent launches through one path, which also applies its isolation ([ADR 0003](0003-isolation-contains-mistakes.md)).
