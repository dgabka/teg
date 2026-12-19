# Teg testing strategy

How Teg proves the behaviour in [REQUIREMENTS.md](REQUIREMENTS.md). Every requirement ID maps to at least one test.

## Layers

| Layer | Proves | Runs against |
| --- | --- | --- |
| Kernel logic | State changes, validation, dispatch, Gates, Limits and the recovery ladder | The kernel in process, with an in-memory Record, a fake clock and fake Host, Sandbox and Forge. No Pi, Rex or model. |
| Protocol | The kernel and the extension agree on every message | One set of message fixtures, run on Node and on Bun |
| Agent integration | Launch, message delivery, steering, attach and detach, stop and resume, rotation | Real Pi with the Teg extension in a private Rex server, driven by a scripted local model endpoint |
| Sandbox conformance | ISO-1 to ISO-6 on each platform | A probe inside the real sandbox that attempts every forbidden action through the shell, an extension and an MCP tool, and every permitted Git action |
| Git and forge | Worktrees, combining commits, delivery without duplicates | Local bare repositories, and recorded forge responses |
| Scenarios | The four workflows under "Success in practice" in [VISION.md](VISION.md), and the run in [WALKTHROUGH.md](WALKTHROUGH.md) | The whole system with the scripted model |

## Failure injection

Recovery is tested by stopping a component at the points where state can diverge:

| Stop | After | Expected |
| --- | --- | --- |
| Kernel | A message is stored, before it is sent | The message is delivered once after restart. |
| Kernel | A merge request is opened, before it is recorded | Delivery finds the existing merge request. |
| Pi | A shell command took effect, before its result returned | The Agent is relaunched, told about the interruption, and the kernel repeats nothing. |
| Rex server | An Agent is mid-response | The Agent is relaunched into its Conversation with its restrictions. |
| Forge | The push succeeded, the request timed out | Delivery resumes without a second push or merge request. |

## Rules

- No test touches the user's Rex server, Pi profile, checkouts or forge accounts. Integration tests use a private Rex server, a temporary Pi profile and temporary repositories.
- No automated test calls a real model. The scripted endpoint makes Agent behaviour repeatable.
- Each forge adapter also has a manual check against a scratch repository on the real forge, run before a milestone that changes the adapter is accepted.
- One manual run with a real model is part of each milestone's acceptance.
- A Gate, Limit or isolation requirement is tested by attempting the violation, not by inspecting configuration.
