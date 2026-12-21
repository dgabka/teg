# Teg discovery: execution, intervention and recovery

**Rex can restore a Specialist’s terminal as an ordinary shell.** Live detachment preserves execution. Restarting does not. Neither a block ID nor a transcript proves a [Goal](VISION.md) is ready for acceptance.

Evidence covers [Pi 1.10.0](https://github.com/earendil-works/pi/tree/v1.10.0/packages/coding-agent), Rex 1.0.1 (server API revision 31) and Git 2.56.1 on Linux. The steering, restart and isolation probes used disposable fixtures and a deterministic local model endpoint.

## Live intervention in Rex

[Rex](https://www.superlogical.com/rex/docs/reference/api) creates a hidden terminal with `session.new_block`, places it beside another with `session.move_block` and hides it again with `session.detach_block`. `block.close` ends execution. Retrying creation with the same `idempotency_key` deduplicates only briefly.

The Pi PID and unsent text survived reattachment. A detached prompt produced `working`, then `done`, with the answer visible on return. [Program status](https://www.superlogical.com/rex/docs/build/program-status) has no heartbeat. Any program can report it: the protocol has no token. Each interactive Pi process held 190–275 MiB of memory.

A `confirm` dialog raised by an extension set the block's program status to `blocked`, with kind `permission` and the dialog title as the message. The dialog was answered from the Rex iPhone app and the extension received the answer. The locked phone showed no notification.

**A block belongs to its session.** `session.move_block` rejects a block or an anchor from another session. A hidden block reached another session by being placed in a window of its own, moved with `session.transfer_window` and then placed beside the target pane. The process kept its PID, and detaching left the block hidden in the new session.

A second Rex server with its own `--listen` socket, `--state-dir` and `XDG_RUNTIME_DIR` ran beside the live one, which kept its PID, instance and sessions. `rex server stop --discard` needs the same `--state-dir`, or it looks in the default state directory.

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

**Rex never saves a sandboxed program.** A program running under any wrapper other than a shell is excluded, because resuming its command alone would drop the wrapper. The built-in rule trusts `pi --session <uuid>` with nothing after it. A resumed program gets a new terminal's environment, and Rex tries a saved program only once.

On hyperion the server is a lingering systemd user unit that Home Manager leaves running across activations. Restarts follow crashes, reboots or explicit requests.

Reopening the saved session explicitly in a fresh sandbox restored history, exposed only `read` and denied checkout writes. Verify program, session, workspace and restrictions before sending instructions to a restored block.

## Pi control surfaces

| Interface | Capabilities and limits |
| --- | --- |
| [Print and JSON](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/src/modes/print-mode.ts#L127-L176) | One-shot output without steering. JSON exit status alone cannot establish success. |
| [RPC](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/docs/rpc.md) | Correlate JSONL responses by ID, drain stdout and answer [dialogs](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/docs/rpc-extension-ui.md). Closing stdin shuts down Pi. No documented live terminal handoff. |
| [SDK](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/docs/sdk.md) | `createAgentSession()` controls models, tools and events in-process. Rebind listeners after switching sessions. CLI built-in extensions require explicit loading. |
| [Extensions](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/docs/extensions.md) | `tool_call` can block execution. `tool_execution_end` also reports blocked or invalid calls. `sendUserMessage` injects steering or follow-up input, and `input.source` separates typed from injected input. `agent_before_settle` can request one continuation. `ui_prompt_start` marks a wait on the user. |

RPC `prompt` acknowledges `started`, `queued` or `handled`, not completion. `steer` follows current tool calls. `follow_up` waits for pending work. Retries and compaction can follow `agent_end`. [`agent_settled`](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/docs/json.md) signals no automatic continuation, even on abort. Check stop reason, tool outcomes and gates separately.

[Launch flags](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/docs/cli.md) pin an interactive process. `--session-id` opens or creates a session under a caller-chosen ID. `--agent-dir` selects a separate configuration and credential directory. `-ne -e <path>` loads only the named extensions.

## What survives interruption?

Pi’s [session manager](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/src/core/session-manager.ts#L1189-L1218) starts writing JSONL at the first user or assistant message. [Listeners receive `message_end` before the append](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/src/core/agent-session.ts#L1234-L1260). [Compaction](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/docs/compaction.md) changes the context presented to the model without erasing earlier entries. Compaction is neither durable recall nor erasure.

RPC probes used `pi --mode rpc --session-dir <scratch> --session-id <id>`.

| Probe | Observation | Consequence for Teg |
| --- | --- | --- |
| Queue `follow_up`, then `abort`. | One message remained pending until restart. | [Clear the queue first](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/docs/rpc-commands.md#clear_queue) to discard pending work. |
| During `bash`, send `abort` and `abort_bash`. | Both acknowledgements preceded the shell’s `cancelled` result. | Verify termination separately. |
| Kill Pi after a shell write, before return. | The file survived without a `bashExecution` result. | Check external effects before retrying. |
| Change reasoning levels in two processes sharing a session. | Both appended to the same parent, creating sibling branches. | A second writer can diverge from the active conversation. |

In interactive mode an abort [returns queued messages to the editor](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/docs/how-pi-works.md) as unsent text.

## Authority and isolation

Pi can reuse configured credentials. [Model restoration](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/src/core/sdk.ts#L209-L269) can fall back when a model is unavailable, and reasoning effort is clamped to model capabilities. With `--models` restricted to one model, RPC `set_model` selected another authenticated model. Cycling preferences do not enforce role policy. [`get_session_stats`](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/docs/rpc-commands.md#get_session_stats) reports usage and cost per session, not a spending limit across an Operation.

`--tools read` alone does not exclude [MCP tools](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/docs/mcp.md#L255-L257). Even with `--no-tools`, the RPC client could [invoke `bash` directly](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/src/modes/rpc/rpc-mode.ts#L579-L605). Neither the working directory nor [project trust](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/docs/security.md) confines the process.

[Bubblewrap 0.13.1](https://github.com/containers/bubblewrap/blob/v0.13.1/README.md) ran Pi with `--unshare-all`, a checkout mounted via `--ro-bind`, writable workspace and disposable home. The shell, an extension and a local stdio MCP tool could search source and write to the workspace. Only the unconfined control allowed writes to source and `.git`.

**A Pi credential file with an access token and no refresh token is enough.** For `openai-codex` and `github-copilot`, Pi answered a prompt from such a file in a separate `--agent-dir`. The file held the provider's entry from the user's profile with its other fields kept, the access token from `pi auth print-bearer-token`, and a placeholder in place of the refresh token. With the entry marked expired, Pi tried to refresh and failed. A running Pi read the file again after it was rewritten, and its next prompt succeeded. Supplying the token only as a request header failed for `openai-codex`, which reads the stored token before sending.

**Read-only does not mean confidential.** All three read a synthetic `.env` inside the checkout until masked. They could not follow a link to an omitted file, but could read synthetic credentials deliberately supplied through the environment and Pi’s `auth.json`. The probe excluded real credentials, remote MCP and external provider access.

[Anthropic Sandbox Runtime 0.0.84](https://github.com/anthropics/sandbox-runtime) applies one policy through `sandbox-exec` on macOS and Bubblewrap on Linux. Reads are allowed unless denied, writes are denied unless allowed, and a host proxy enforces domain allowlists. It is a beta whose configuration format may change. An [independent conformance suite](https://carlostapiacl.github.io/sandbox-conformance/docs/sandboxes/sandbox-runtime/) found its remaining escapes concentrated in Git metadata: gitdir pointers, worktree gitfiles and nested repositories.

Through its library interface, with no `network.allowedDomains` and with `allowAllUnixSockets` set, the runtime confined writes to the allowed directory and denied the listed reads. The network stayed open and Unix sockets stayed reachable. Its command-line tool always restricts the network. An interactive Pi started inside it in a Rex block, reported program status and produced no resume record, and its `!` commands were confined. With the home directory denied and only the checkouts re-allowed, the home listed nothing but the checkouts, a checkout stayed readable and read-only, and Pi ran with a separate `--agent-dir`.

On Linux, 0.0.84 masks a read-denied directory with a writable tmpfs, even when the path is also denied writes. A write to the masked home may succeed inside that temporary filesystem; it cannot change the host home. Its private `/dev` also remains usable for standard devices such as `/dev/null`.

With no network settings at all, the runtime on Linux left the network open and refused every Unix socket connection, including one to the Rex server. With `allowAllUnixSockets`, a sandboxed process connected to the Rex server socket. A descriptor inherited from the launching process stayed usable inside the sandbox: an extension in an interactive Pi exchanged messages with its launcher over it. The extension had to use `fs` reads and writes on the descriptor. Wrapping it in `net.Socket` wrote nothing under Pi's Bun runtime.

Chromium rendered a page inside that sandbox only with `--no-sandbox` and a writable `TMPDIR`. Its own sandbox needs nested user namespaces, which the runtime blocks.

On macOS 15.8 with Rex 1.0.1 and Pi 1.9.0, the same runtime configuration confined writes to the workspace, denied the listed read, left the network open and allowed Unix sockets with or without a socket setting. Denying the home directory made it unlistable, and also made a `pi` installed under it unrunnable. The worktree protections behaved as on Linux, and `git worktree add` created a branch but no directory.

Interactive Pi starts inside the macOS sandbox only with the runtime's `allowPty` option. Without it the Seatbelt profile denies terminal `ioctl` and Pi exits with `setRawMode EPERM`. With it, Pi in a hidden Rex block reported program status, produced no resume record, kept its PID through placing and detaching, and its `!` commands were confined. After a Rex restart the block came back as a shell.

Under a denied home directory, Pi installed there ran only when its whole installation directory was readable, not just the executable.

Chrome did not start inside the macOS sandbox, with or without `--no-sandbox`, even with its home, profile and temporary directories in the workspace. Its crash handler was refused a Mach service registration, and it could not create its socket directory.

On macOS a descriptor inherited from the launcher also carried messages between an extension in a sandboxed Pi and its launcher. With no network settings, local sockets stayed reachable there, and hiding a socket's directory from reads did not stop a connection to it. With an empty domain allowlist and a callback that approves every host, sockets were refused unless their exact path was listed, and the network went through the runtime's proxy. `curl` over HTTP and HTTPS, `git` over HTTPS and an interactive Pi's `!curl` worked through it. Node's `fetch` and plain `ssh` did not: neither uses the proxy, and name resolution fails without it.

A Rex server started with `--restore=false` neither loads nor saves sessions.

## Workspace ownership and delivery

[Linked worktrees](https://github.com/git/git/blob/v2.56.1/Documentation/git-worktree.adoc#L299-L345) share repository metadata. `git worktree add --detach` wrote under the source `.git/worktrees` even with the new directory elsewhere. Linking directly to a manual checkout violates the read-only constraint. Repeating from a [separate `git clone --no-local --bare`](https://github.com/git/git/blob/v2.56.1/Documentation/git-clone.adoc#L45-L91) left the source file inventory and contents unchanged.

Unforced `git worktree remove` refused a tree containing an ordinary untracked file but **deleted an ignored file** in an otherwise clean tree. Git cleanliness does not establish ownership or disposability.

An agent that can write a repository's Git directory can leave hooks and configuration there. They run later, outside its sandbox, whenever Git runs in that repository unconfined.

A `git clone --shared` of a bare mirror borrows the mirror's objects and keeps its own Git directory. Commits in the clone left the mirror unchanged and succeeded with the mirror read-only.

Linked worktrees stayed usable under Bubblewrap with the shared `hooks`, `config` and the other worktrees' entries under `worktrees/` mounted read-only. Commit, rebase with a conflict, fetch, stash and `gc` succeeded. `git config`, writing a hook and `git worktree add` or `remove` failed. Branch storage stays writable, so one worktree can still move another's branch. A branch named `x` and one named `x/y` cannot coexist.

The sandbox runtime expresses the same protections with one exception. Its deny rules outrank its allow rules, so an agent's own entry cannot be exempted from a denied `worktrees` directory. Denying only the other agents' entries keeps commit and rebase working and blocks removing another worktree, but `git worktree add` succeeds. Allowing only `objects`, `refs`, `logs` and the agent's own entry instead breaks rebase and stash, because Git locks `packed-refs` in the top of the Git directory.

GitLab exposes [merge request pipelines](https://docs.gitlab.com/api/merge_requests/#list-merge-request-pipelines) but omits `head_pipeline` without pipeline visibility. [Merged results pipelines](https://docs.gitlab.com/ci/pipelines/merged_results_pipelines/) test a synthetic commit, so comparing pipeline SHA to source SHA alone can reject valid evidence. Missing evidence cannot establish green CI.

A manual job defined outside `rules` defaults to `allow_failure: true`: it is optional and does not affect the pipeline's status. Inside `rules` it defaults to blocking, and the pipeline stays `blocked` until someone runs it ([manual jobs](https://docs.gitlab.com/ci/jobs/job_control/#create-a-job-that-must-be-run-manually)).

### GitHub check results

**The SHA that owns a check is not necessarily the SHA the job tested.** In a private GitHub Free repository, both `push` and `pull_request` (`opened`, then `synchronize`) ran while the PR was a draft. Both workflows' run records and check runs reported the PR head as `head_sha`. The jobs read the test file at `$GITHUB_SHA` and logged that SHA and `$GITHUB_REF`: `push` tested the head at `refs/heads/probe`, and `pull_request` tested GitHub's synthetic commit at `refs/pull/<number>/merge`. GitHub returned no check or workflow runs indexed under the synthetic SHA. The synthetic commit's second parent was the delivered head.

In these calls, `$R` is `OWNER/REPO`, `$N` is the PR number, `$B` is its base branch, `$SHA` is an exact head or synthetic SHA, and `$ID` is a check-run ID (also the Actions job ID in this probe). REST calls used `X-GitHub-Api-Version: 2022-11-28`.

| Call | Evidence |
| --- | --- |
| `gh api "repos/$R/pulls/$N"` | `draft`, `head.sha`, `base.sha`, `merge_commit_sha`, `mergeable`, `node_id`. `merge_commit_sha` was initially null and briefly retained the previous synthetic SHA after the head moved, while `mergeable` was null. |
| `gh api "repos/$R/git/commits/$SHA"` | `sha` and `parents[].sha` identify a synthetic commit and the base and head that went into it. |
| `gh api "repos/$R/commits/$SHA/check-runs?filter=latest&per_page=100"` | `check_runs[]`: `id`, `name`, `app.id`, `head_sha`, `status`, `conclusion`, `check_suite.id`. The jobs that ran and passed reported `completed` and `success`. |
| `gh api "repos/$R/actions/runs?head_sha=$SHA&per_page=100"` | `workflow_runs[]`: `id`, `event`, `head_sha`, `status`, `conclusion`, `check_suite_id`. The suite ID matched `check_suite.id` on the jobs. |
| `gh api --allow-escape-sequences "repos/$R/actions/jobs/$ID/logs"` | The probe's log tied the job to the revision it actually tested. Neither run's `head_sha` distinguished what the two jobs tested. |
| `gh api "repos/$R/commits/$SHA/status?per_page=100"` | `sha`, `state`, `total_count`, `statuses[]`. This is the legacy commit-status API, separate from Checks. It returned `pending` with `total_count: 0` and `statuses: []` even when both Actions jobs passed. |

Immediately after a push, the PR read could still show the previous head. Its old results stayed `completed/success` on the old `head_sha` even after their nested `pull_requests[].head.sha` began showing the **new** head. The jobs on the second head reported `in_progress` with `conclusion: null`, then `completed/failure`. The fix had no check records at first, then `queued` and `in_progress` with a null conclusion, then `completed/success` on the fixed SHA. The head's GraphQL `statusCheckRollup.state` moved from `PENDING` to `FAILURE` for the failing head and from `PENDING` to `SUCCESS` for the fix.

Before either workflow existed, `gh api "repos/$R/actions/workflows"` returned `total_count: 0, workflows: []`. The head and synthetic commit each had `total_count: 0` with empty `check_runs` and `workflow_runs`; legacy status was `pending` with no entries, and the head's `statusCheckRollup` was null. A lack of results also occurred just after a push with CI, so the empty result by itself did not distinguish those cases.

### GitHub required checks

Requiredness is separate from results. GitHub documents two sources for the base branch:

| Call | Required-check fields |
| --- | --- |
| `gh api "repos/$R/branches/$B/protection"` or `gh api "repos/$R/branches/$B/protection/required_status_checks"` | [Classic branch protection](https://docs.github.com/en/rest/branches/branch-protection#get-status-checks-protection): `required_status_checks.checks[]` (or `checks[]` in the dedicated response), with `context` and `app_id`; `contexts[]` lists the names. The dedicated endpoint documents `404`, not an empty success response, when the resource is not found. |
| `gh api "repos/$R/rules/branches/$B"` | [Active ruleset rules](https://docs.github.com/en/rest/repos/rules#get-rules-for-a-branch), including inherited rules, as an array. A `type: required_status_checks` rule lists `parameters.required_status_checks[]` with `context` and `integration_id`. No such rule in a successful response means no active ruleset requires a status check; it says nothing about classic branch protection. |

The unprotected scratch branch returned `protected: false` and empty `protection.required_status_checks.contexts` and `checks` from `gh api "repos/$R/branches/$B"`. The owner got `403` with “Upgrade to GitHub Pro or make this repository public to enable this feature” on all three policy reads, on `PUT /repos/$R/branches/$B/protection` and on `POST /repos/$R/rulesets`. The workflow's `contents: read` token got `403` with “Resource not accessible by integration” on both classic protection reads and the same plan error on the rules read. Neither denial returned a list of required checks.

The GraphQL rollup only returned contexts that already had results. `CheckRun.isRequired(pullRequestNumber:)` was `false` for both jobs; this did not enumerate any checks that had not reported. The query also exposes the synthetic commit with its parents:

```sh
gh api graphql -f owner="${R%%/*}" -f repo="${R#*/}" -F n="$N" -f sha="$SHA" -f query='
query($owner:String!,$repo:String!,$n:Int!,$sha:GitObjectID!) {
  repository(owner:$owner,name:$repo) {
    pullRequest(number:$n) {
      isDraft headRefOid potentialMergeCommit { oid parents(first:2) { nodes { oid } } }
    }
    object(oid:$sha) {
      ... on Commit {
        oid statusCheckRollup {
          state contexts(first:100) {
            nodes {
              __typename
              ... on CheckRun {
                name status conclusion isRequired(pullRequestNumber:$n)
                checkSuite { app { databaseId slug } }
              }
              ... on StatusContext { context state isRequired(pullRequestNumber:$n) }
            }
            pageInfo { hasNextPage endCursor }
          }
        }
      }
    }
  }
}'
```

[GitHub's merge requirements](https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/troubleshooting-required-status-checks) also accept `skipped` and `neutral` and require both a check run and a legacy commit status to pass if they share a required name. Merge eligibility alone is not evidence that a job ran and succeeded.

GitHub exposes `markPullRequestReadyForReview` with the PR's `node_id`; the CLI equivalent is `gh pr ready -R "$R" "$N"`. The [documented defaults](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#pull_request) for `pull_request` are `opened`, `synchronize` and `reopened`. Marking a draft ready emits `ready_for_review`, a separate activity type that a workflow runs on only if it lists it, so under the default triggers marking a draft ready starts no new runs.

A workflow run concludes `skipped` only when every one of its jobs was skipped ([GitHub staff](https://github.com/actions/github-script/issues/147)), so jobs skipped by their `if:` do not change a run that otherwise succeeds. A job with `continue-on-error: true` that fails is reported as a `failure` check run while its workflow run concludes `success` ([1](https://github.com/karlkfi/claude-pr-sentinel/issues/32), [2](https://github.com/MarcusJellinghaus/mcp-workspace/issues/207)). Only Actions sets the check-run statuses `waiting`, `requested` and `pending` ([check runs](https://docs.github.com/en/rest/checks/runs)). A job held by an environment's required reviewer or wait timer reports `waiting` and can wait up to 30 days ([observed](https://www.runners.io/blog/github-actions-stuck-queued-pending-waiting)). On GitHub Free, Pro and Team, required reviewers and wait timers exist only in public repositories ([environments](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments)).

## Relevant precedents

[Firstmate](https://github.com/august-agent/firstmate/blob/f13d61b059eea8209691e00f9dde8bbb50fcd5ae/bin/fm-branch-report.sh#L120-L153) records an outcome before notifying its supervisor. [Subagentura](https://github.com/lmn451/pi-subagentura/blob/db2b6bfe762af29bf313f34bcf6cac83aa8f5e1c/src/artifact-poller.ts#L1099-L1106) persists pending deliveries with the event cursor before dispatch. [Interactive Subagents](https://github.com/HazAT/pi-interactive-subagents/blob/ab70bc892e73a4cd4e120ab2baf8495c415a94ac/pi-extension/subagents/status.ts#L278-L329) distinguishes missing activity evidence from waiting. [pi-rex](https://github.com/mavam/pi-rex/blob/d2ff9032f8a6377029e96d0150b6ae3bdf012f87/bin/rex-resume.lua#L140-L152) reopens conversations by session ID. None of these mechanisms alone guarantees exactly-once delivery.

[Pi Durable](https://github.com/earendil-works/pi/blob/v1.10.0/packages/durable/README.md) is an experimental harness library, separate from the Pi coding agent. It commits model turns, tool calls and application state before showing them, resumes interrupted work from checkpoints and deduplicates submissions by request ID. Several clients can watch and steer one conversation. Its API changes without notice between releases, and it ships no terminal interface, skills or Pi extension loading.

## Remaining decisions and experiments

- Test abrupt host loss separately from orderly restart. Can recovery verify the same restrictions on each supported platform?
- Does a remote MCP server work inside the sandbox without exposing unrelated credentials?
- On Gitea and GitLab, which API results prove that every CI result attached to the delivered commit, or to a merge result built from it, ran and passed? Replay stale, downstream and merged-results pipeline records.
- On macOS, which sandbox permissions does Chrome need to start, and can they be granted to one Role without opening the checkouts to writes?
- On macOS, do Pi's model requests and Node-based tools work through the sandbox runtime's proxy, for example with `NODE_USE_ENV_PROXY`?
