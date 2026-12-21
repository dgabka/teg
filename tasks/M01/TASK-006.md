# TASK-006: The kernel issues model tokens to Agents

Status: implemented
Dependencies: TASK-002

## Objective

Each Agent's Pi authenticates with a short-lived access token that the kernel writes into the Agent's own Pi credential file, and keeps working when the kernel renews it.

## Context

Implements: ISO-7. ADR 0024.

Modules: `kernel` (the ModelLogin port and renewal), `adapters/model-login`, `daemon`, `testkit` (fake ModelLogin, scripted model endpoint).

RESEARCH "Authority and isolation": for `openai-codex` and `github-copilot`, Pi answers from a credential file in a separate `--agent-dir` built as the Scope below describes, and a running Pi reads the file again when it changes. Pi's CLI docs: `--min-expiry` makes the command refresh a token with less lifetime left. Pi's `models.json` can point a built-in provider at another base URL. TESTING "Rules".

## Scope

- Token source: the only way the kernel obtains or refreshes a token is the ModelLogin port, whose adapter runs `pi auth print-bearer-token --provider <p> --min-expiry <d>` against the user's Pi profile, one run per provider at a time. The kernel never writes the user's profile.
- Agent's credential file, written before launch: the provider's entry from the user's profile, read after the command runs, with its other fields kept, the access token the command printed, and a placeholder in place of the refresh token. Other providers are refused.
- Renewal: before a token's lifetime falls below the margin, run the command again and rewrite every running Agent's file for that provider.
- Scripted model endpoint for Agent integration tests: loopback TCP, scripted replies and tool calls, a record of every request.

Excluded: Role credentials (M7), model enforcement (M7).

## Acceptance criteria

- The Agent's credential file equals the profile's entry except for the access token, which is the command's output, and the refresh token, which is the placeholder.
- Agent integration: after a prompt is typed into the Agent's block, the scripted endpoint receives the token the command printed.
- Agent integration: after the token in the temporary profile is replaced and the kernel renews, the Agent's next request carries the new token without a relaunch.
- Kernel logic, with the fake Clock and ModelLogin ports: renewal happens before expiry, and two Agents due at once cause one run.
- When the command fails, the launch is refused and its error recorded.
- The temporary profile's token outlives `--min-expiry`, so no test contacts a provider. No test reads or writes the user's real Pi profile.

## Validation

Kernel-logic tests with the fake Clock and ModelLogin ports; Agent integration test running the real command against the temporary profile.
