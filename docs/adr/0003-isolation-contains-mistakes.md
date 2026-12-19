# Isolation contains mistakes, not malice

Agents make mistakes and can be misled, and discovery showed that tool allowlists, working directories and project trust confine nothing. In v1 the operating system confines each Agent. It writes only inside its own workspace, the user's checkouts are read-only, secrets are masked, and it receives the credentials its Role lists instead of the user's environment. Teg does not try to stop a compromised Agent from sending out data it is allowed to read.

## Considered Options

| Option | Why not |
| --- | --- |
| Convention: tool allowlists and command policies | MCP tools and scripted commands bypass them. |
| Contain a hostile Agent: an outbound network allowlist, brokered short-lived credentials and provider keys out of reach | Deferred, not rejected. It costs substantially more to build, and every new registry or domain needs allowlisting. Reconsider once Teg is in regular use. |

## Consequences

- A poisoned file can still make an Agent leak source it can read, or its own credentials.
- Every Role declares the credentials it needs.
- Stricter containment can be added at the single launch path ([ADR 0002](0002-interactive-pi-in-rex-blocks.md)).
