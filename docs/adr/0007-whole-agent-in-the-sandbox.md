# The whole Agent runs inside the sandbox

[ADR 0003](0003-isolation-contains-mistakes.md) requires a mistaken write to fail whichever part of an Agent attempts it. Pi, its tools, its extensions and its MCP servers therefore all start inside one operating-system sandbox. Each Role lists what it needs from the host, such as credentials or extra directories, and anything unlisted is absent. [Local sockets are unavailable to every Role](0025-agents-cannot-reach-local-sockets.md).

## Considered Options

| Option | Why not |
| --- | --- |
| Sandbox only Pi's file and shell tools | Pi and its model credentials stay outside and Roles list nothing, but MCP servers and other extension tools run unconfined. |

## Consequences

- An Agent can read its own short-lived model access token ([ADR 0024](0024-kernel-issues-model-tokens.md)).
- Tools that depend on host facilities, such as a browser for frontend checks, must work inside the sandbox.
- Code inside the sandbox can write to the Agent's kernel channel directly, so the kernel validates every command and never relies on the extension to do so.
