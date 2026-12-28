# Teg testing strategy

How Teg proves the behaviour in [REQUIREMENTS.md](REQUIREMENTS.md). Every requirement ID maps to at least one test.

## Layers

| Layer | Proves | Runs against |
| --- | --- | --- |
| Kernel logic | State changes, validation, dispatch, Gates, Limits and the recovery ladder | The kernel in process, with an in-memory Record, a fake clock and fake Host, Sandbox and Forge. No Pi, Rex or model. |
| Protocol | The kernel and the extension agree on every message, across the two supported protocol versions | One set of message fixtures per version, run on Node and on Bun, and an upgrade with a previous-release extension mid-Task |
| Agent integration | Launch, message delivery, steering, attach and detach, stop and resume, rotation | Real Pi with the Teg extension in a private Rex server, driven by a scripted local model endpoint |
| Sandbox conformance | ISO-1 to ISO-8 on each platform | A probe inside the real sandbox, at the pinned runtime version, that attempts every forbidden action through the shell, an extension and an MCP tool, and every permitted Git action. Agents are launched at different times, so that a later Agent's worktree entry is covered. The kernel runs the same probe at start. |
| Git and forge | Worktrees, combining commits, delivery without duplicates | Local bare repositories, and recorded forge responses |
| Scenarios | The workflows below and the run in [WALKTHROUGH.md](WALKTHROUGH.md) | The whole system with the scripted model |

## Scenario targets

| Scenario | Expected outcome |
| --- | --- |
| Recall a decision | Asked why a library was chosen months ago, Chief finds the rationale and original proposal without the Conversation that produced them. |
| Fix a defect | A Specialist investigates failing CI, fixes failures caused by the change and retries transient failures within Limits. An unavailable runner blocks delivery. |
| Deliver a frontend feature | A Director coordinates implementation, independent review and QA. After the user asks an Engineer to change the empty state, the Director ensures Specialists repeat the affected checks against the final change. |
| Return after interruption | Chief checks surviving Agents and external results, resumes safe work without duplicating merge requests and leaves deliberately paused work untouched. |

## Failure injection

Recovery is tested by stopping a component at the points where state can diverge:

| Stop | After | Expected |
| --- | --- | --- |
| Kernel | A message is stored, before it is sent | The message is delivered once after restart. |
| Kernel | An Agent reports an outcome, before the kernel confirms it | The Agent replays the report and the kernel applies it once. |
| Kernel | A Task's commits are copied, before the result is recorded | The Task is accepted once and no dependent Task started early. |
| Pi | A message was sent, before Pi wrote it to the Conversation | The message is resent and appears once. |
| Pi | The user typed into an attached Agent, before Pi delivered it | The instruction is not lost silently: it is delivered after relaunch or reported as undelivered. |
| Kernel | A merge request is opened, before it is recorded | Delivery finds the existing merge request. |
| Pi | A shell command took effect, before its result returned | The Agent is relaunched, told about the interruption, and the kernel repeats nothing. |
| Rex server | An Agent is mid-response | The Agent is relaunched into its Conversation with its restrictions. |
| Forge | The push succeeded, the request timed out | Delivery resumes without a second push or merge request. |
| Agent | A Task is cancelled while a shell command runs | The Task counts as cancelled only after the command has ended, and a late outcome is rejected. |
| Agent | A branch is moved after a Gate passed | The commit that is pushed is the one that was verified. |

## Rules

- No test touches the user's Rex server, Pi profile, checkouts or forge accounts. Integration tests use a private Rex server, a temporary Pi profile and temporary repositories.
- No automated test calls a real model. The scripted endpoint makes Agent behaviour repeatable.
- Each forge adapter also has a manual check against a scratch repository on the real forge, run before a milestone that changes the adapter is accepted.
- One manual run with a real model is part of each milestone's acceptance.
- A Gate, Limit or isolation requirement is tested by attempting the violation, not by inspecting configuration.
- Each forge adapter is tested against recorded responses for a hidden pipeline, a pending check, an older passing result and a merge-result pipeline.
