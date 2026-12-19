# Teg discovery: execution, intervention and recovery

**Rex can restore a Specialist’s terminal as an ordinary shell.** Live detachment preserves execution. Restarting does not. Neither a block ID nor a transcript proves a [Goal](VISION.md) is ready for acceptance.

Evidence covers [Pi 1.10.0](https://github.com/earendil-works/pi/tree/v1.10.0/packages/coding-agent), Rex 1.0.1 (server API revision 31) and Git 2.56.1 on Linux. The steering, restart and isolation probes used disposable fixtures and a deterministic local model endpoint.

## Live intervention in Rex

[Rex](https://www.superlogical.com/rex/docs/reference/api) creates a hidden terminal with `session.new_block`, places it beside another with `session.move_block` and hides it again with `session.detach_block`. `block.close` ends execution. Retrying creation with the same `idempotency_key` deduplicates only briefly.

The Pi PID and unsent text survived reattachment. A detached prompt produced `working`, then `done`, with the answer visible on return. [Program status](https://www.superlogical.com/rex/docs/build/program-status) has no heartbeat.

### Steering while the supervisor is offline

A probe attached mid-response, submitted a tagged scope change and detached. An extension logged the `steer` request at `input`, delivery at `message_end` and the revised outcome at `agent_settled`. The next model request contained the change.

A simulated supervisor read only those records and crashed after committing them but before acknowledgement. Deduplicating replay by session and record position yielded one change and one outcome. This did not test interpreting free-form instructions.

Killing Pi immediately after `input` left only the request. Reopening recovered neither the change nor queued input. **Receipt is not delivery.**

### Rex server restart

An orderly [server restart](https://www.superlogical.com/rex/docs/features/session-restore) preserved block IDs and placement. Relaunch depended on [Pi’s resume command](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/src/modes/interactive/interactive-mode.ts#L366-L409) and [Rex trust rules](https://www.superlogical.com/rex/docs/customize/resume-rules).

| Launch | Observed after restart |
| --- | --- |
| `pi --session <uuid>` | Both placed and detached blocks reopened the original conversation. |
| Add `--tools read --no-mcp` | Default rule rejected the flags (`flags_differ`). Both opened shells. |
| Trust that exact restricted command in the test directory | Both recovered the conversation and working directory. Only `read` reached the model. |
| Run Pi inside Bubblewrap, detached | Neither plain nor restricted Pi produced a resume record. Both blocks opened shells. |

Reopening the saved session explicitly in a fresh sandbox restored history, exposed only `read` and denied checkout writes. Verify program, session, workspace and restrictions before sending instructions to a restored block.

## Pi control surfaces

| Interface | Capabilities and limits |
| --- | --- |
| [Print and JSON](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/src/modes/print-mode.ts#L127-L176) | One-shot output without steering. JSON exit status alone cannot establish success. |
| [RPC](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/docs/rpc.md) | Correlate JSONL responses by ID, drain stdout and answer [dialogs](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/docs/rpc-extension-ui.md). Closing stdin shuts down Pi. No documented live terminal handoff. |
| [SDK](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/docs/sdk.md) | `createAgentSession()` controls models, tools and events in-process. Rebind listeners after switching sessions. CLI built-in extensions require explicit loading. |
| [Extensions](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/docs/extensions.md) | `tool_call` can block execution. `tool_execution_end` also reports blocked or invalid calls. |

RPC `prompt` acknowledges `started`, `queued` or `handled`, not completion. `steer` follows current tool calls. `follow_up` waits for pending work. Retries and compaction can follow `agent_end`. [`agent_settled`](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/docs/json.md) signals no automatic continuation, even on abort. Check stop reason, tool outcomes and gates separately.

## What survives interruption?

Pi’s [session manager](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/src/core/session-manager.ts#L1189-L1218) starts writing JSONL at the first user or assistant message. [Listeners receive `message_end` before the append](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/src/core/agent-session.ts#L1234-L1260). [Compaction](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/docs/compaction.md) changes the context presented to the model without erasing earlier entries. Compaction is neither durable recall nor erasure.

RPC probes used `pi --mode rpc --session-dir <scratch> --session-id <id>`.

| Probe | Observation | Consequence for Teg |
| --- | --- | --- |
| Queue `follow_up`, then `abort`. | One message remained pending until restart. | [Clear the queue first](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/docs/rpc-commands.md#clear_queue) to discard pending work. |
| During `bash`, send `abort` and `abort_bash`. | Both acknowledgements preceded the shell’s `cancelled` result. | Verify termination separately. |
| Kill Pi after a shell write, before return. | The file survived without a `bashExecution` result. | Check external effects before retrying. |
| Change reasoning levels in two processes sharing a session. | Both appended to the same parent, creating sibling branches. | A second writer can diverge from the active conversation. |

## Authority and isolation

Pi can reuse configured credentials. [Model restoration](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/src/core/sdk.ts#L209-L269) can fall back when a model is unavailable, and reasoning effort is clamped to model capabilities. With `--models` restricted to one model, RPC `set_model` selected another authenticated model. Cycling preferences do not enforce role policy. [`get_session_stats`](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/docs/rpc-commands.md#get_session_stats) reports usage and cost per session, not a spending limit across an Operation.

`--tools read` alone does not exclude [MCP tools](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/docs/mcp.md#L255-L257). Even with `--no-tools`, the RPC client could [invoke `bash` directly](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/src/modes/rpc/rpc-mode.ts#L579-L605). Neither the working directory nor [project trust](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/docs/security.md) confines the process.

[Bubblewrap 0.13.1](https://github.com/containers/bubblewrap/blob/v0.13.1/README.md) ran Pi with `--unshare-all`, a checkout mounted via `--ro-bind`, writable workspace and disposable home. The shell, an extension and a local stdio MCP tool could search source and write to the workspace. Only the unconfined control allowed writes to source and `.git`.

**Read-only does not mean confidential.** All three read a synthetic `.env` inside the checkout until masked. They could not follow a link to an omitted file, but could read synthetic credentials deliberately supplied through the environment and Pi’s `auth.json`. The probe excluded real credentials, remote MCP and external provider access.

## Workspace ownership and delivery

[Linked worktrees](https://github.com/git/git/blob/v2.56.1/Documentation/git-worktree.adoc#L299-L345) share repository metadata. `git worktree add --detach` wrote under the source `.git/worktrees` even with the new directory elsewhere. Linking directly to a manual checkout violates the read-only constraint. Repeating from a [separate `git clone --no-local --bare`](https://github.com/git/git/blob/v2.56.1/Documentation/git-clone.adoc#L45-L91) left the source file inventory and contents unchanged.

Unforced `git worktree remove` refused a tree containing an ordinary untracked file but **deleted an ignored file** in an otherwise clean tree. Git cleanliness does not establish ownership or disposability.

GitLab exposes [merge request pipelines](https://docs.gitlab.com/api/merge_requests/#list-merge-request-pipelines) but omits `head_pipeline` without pipeline visibility. [Merged results pipelines](https://docs.gitlab.com/ci/pipelines/merged_results_pipelines/) test a synthetic commit, so comparing pipeline SHA to source SHA alone can reject valid evidence. Missing evidence cannot establish green CI.

## Relevant precedents

[Firstmate](https://github.com/august-agent/firstmate/blob/f13d61b059eea8209691e00f9dde8bbb50fcd5ae/bin/fm-branch-report.sh#L120-L153) records an outcome before notifying its supervisor. [Subagentura](https://github.com/lmn451/pi-subagentura/blob/db2b6bfe762af29bf313f34bcf6cac83aa8f5e1c/src/artifact-poller.ts#L1099-L1106) persists pending deliveries with the event cursor before dispatch. [Interactive Subagents](https://github.com/HazAT/pi-interactive-subagents/blob/ab70bc892e73a4cd4e120ab2baf8495c415a94ac/pi-extension/subagents/status.ts#L278-L329) distinguishes missing activity evidence from waiting. [pi-rex](https://github.com/mavam/pi-rex/blob/d2ff9032f8a6377029e96d0150b6ae3bdf012f87/bin/rex-resume.lua#L140-L152) reopens conversations by session ID. None of these mechanisms alone guarantees exactly-once delivery.

## Remaining decisions and experiments

- How should Teg detect material changes in free-form instructions and reconcile interrupted delivery?
- Test abrupt host loss separately from orderly restart. Can recovery verify the same restrictions on each supported platform?
- Which files and credentials may each role read? Test provider authentication and remote MCP without exposing unrelated credentials.
- Recall a decision after retiring its agents, then erase it. Which records retain the original or can reintroduce it?
- Replay stale, downstream and merged-results pipeline records against project policy. Which evidence proves the final revision passed every required check?
