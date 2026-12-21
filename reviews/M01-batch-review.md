# M1 batch review

Review of the M1 implementation, `6782745` to `0874444` on top of the plan at `7f13153`, against [BACKLOG.md](../tasks/BACKLOG.md), the M1 tickets and the approved design. The corrections are `a1fc61f` to `1a19243`. Locations of corrected findings refer to `0874444`, and those of open findings to `1a19243`.

Verdict: **approved**. BR-01 to BR-05 and BR-10 are corrected. M1 acceptance still requires the Linux integration, conformance and scenario suites to pass, including the Agent integration test for BR-01, and the manual run with a real model. BR-06 to BR-09 are optional.

## Major

### BR-01 · The outcome tool reports success when the kernel rejects the report

- **Location:** `src/extension/index.ts:113–120`, `:161–164`; `src/daemon/index.ts:69–70`.
- **Requirement:** ARCHITECTURE "Commands and messages": each tool is one typed kernel command. TASK-011.
- **Impact:** `report_task_outcome` returns "Task outcome journaled and sent to the kernel." as soon as the frame is written. The receipt carries no reason, and a rejection reaches only Pi's stderr in the hidden block. A schema-valid report the kernel refuses, such as `done` without a commit on a repository Task or a mistyped attempt ID, leaves the model believing it reported, the Task `assigned` and the Agent `working`, and no M1 command can recover the Task. A corrected report would be accepted, because a rejected one leaves the attempt unreported.
- **Correction:** While the channel is connected, the tool returns the kernel's verdict with its reason, and a corrected report completes the Task: [TASK-016](../tasks/M01/TASK-016.md). Corrected in `a1fc61f`.

## Minor

### BR-02 · `teg status` hides blocked and rejected outcomes

- **Location:** `src/record/index.ts:306–310`; `src/protocol/index.ts:48–52`; `src/cli/index.ts:21–26`.
- **Requirement:** TASK-011: blocked is recorded. TASK-010: a rejected commit leaves the Task unchanged. ADR 0008: the Record is inspected through `teg`.
- **Impact:** After a `blocked` report, or a copy rejected as `missing-commit` or `not-descendant`, the Task stays `assigned` and its Agent `working`. Status shows neither the outcome nor a reason, so the manual run cannot tell a stalled Task from a working one without opening the Record.
- **Correction:** Status shows the current attempt's reported result and outcome: [TASK-017](../tasks/M01/TASK-017.md). Corrected in `195c3e0`.

### BR-03 · Failed token renewals repeat every five seconds, unseen

- **Location:** `src/kernel/commands/model-token.ts:27–42`; `src/daemon/index.ts:322–327`.
- **Requirement:** TASK-006, renewal. ADR 0024: only the kernel refreshes logins, one at a time.
- **Impact:** A failed renewal leaves nothing pending, so every five-second tick runs `pi auth print-bearer-token` again and records another effect and two events. Offline or with a revoked login this continues indefinitely, up to about 17,000 runs a day, each a possible refresh request to the provider (inferred). Status meanwhile shows the Agents idle or working while their tokens expire.
- **Correction:** Renewal after a failure backs off, and status shows the affected Agents with the error: [TASK-018](../tasks/M01/TASK-018.md). Corrected in `699715c`.

### BR-04 · Launch-failure settlement bypasses the Record contract

- **Location:** `src/kernel/commands/model-token.ts:55–68`, `:77–85`; `src/record/index.ts:84–88`; `src/protocol/index.ts:55–56`.
- **Requirement:** ARCHITECTURE "Record": every state change and the event describing it are written in one transaction, and the Agent states listed there.
- **Impact:** When a launch's model token fails, its Task and attempt become `failed` and the Task message is cancelled, but only `model-token-failed` is recorded, and start-up recovery records nothing. Status reports such an Agent as `failed`, a state ARCHITECTURE does not define, which the v1 status schema already carries.
- **Correction:** The settlement records a Task event, and status uses a defined Agent state: [TASK-019](../tasks/M01/TASK-019.md). Corrected in `c4b0975`, which reports the Agent as `stopped` with its launch error.

### BR-05 · The backlog records no status, commits or review

- **Location:** `tasks/BACKLOG.md:31–45`.
- **Requirement:** DEVELOPMENT §7: tickets move from `ready` to `implemented` to `accepted`, with commit and review references in the backlog.
- **Impact:** Every M1 ticket still reads `ready` with no commit, so acceptance cannot trace a ticket to its commits, including the nine `fix` commits that amend earlier tickets, or to its validation.
- **Correction:** Each ticket is marked `implemented` with its commits and this review, and `accepted` at milestone acceptance. Corrected in the commit that records this review.

## Suggestions

### BR-06 · Take the instance lock before opening the Record

- **Location:** `src/daemon/index.ts:205`, `:300–301`; `src/record/index.ts:73`.
- **Impact:** A second kernel started against a running one migrates the Record and runs `recoverFailedLaunches` before its launcher socket bind fails. With no busy timeout, overlapping transactions make one kernel throw `database is locked` and exit, and a newer checkout would migrate the schema under the running kernel (inferred).
- **Correction:** Bind the launcher socket, or take a lock file, before opening the Record. A refused second start leaves the Record unchanged.

### BR-07 · Make a Record schema change one edit

- **Location:** `src/record/index.ts:293–306`; migrations `002` to `006`, `009` and `012`.
- **Impact:** Each migration extends a chain of version conditions, and `user_version` is set in `index.ts` for 005 to 007 but inside the files for 008 to 012, so each new migration must follow one of two conventions. The events CHECK enumerates every kind, so seven of the twelve migrations rebuild and copy the whole events table, `012` to add a single kind, and every new event kind needs another rebuild.
- **Correction:** An ordered list of migrations whose runner sets `user_version`, and an events constraint on column shape rather than kind. An upgrade from schema 5 with data reaches the current schema intact.

### BR-08 · Keep dispatch and effect gating in the kernel

- **Location:** `src/daemon/index.ts:218–224`.
- **Requirement:** CODEBASE: `kernel` holds every decision.
- **Impact:** The daemon decides when Tasks are dispatched and which effects wait for the startup probe, and drops `dispatch`'s result. A Task whose Role is missing from the configuration after a restart stays `ready` with no event or reason, and the probe gating of Workspace, token and delivery effects can be tested only through the daemon.
- **Correction:** A kernel query returns the effects that may run, and a rejected dispatch is recorded.

### BR-09 · Skip the stale-launcher test off Linux

- **Location:** `tests/integration/agent.test.ts:337–339`.
- **Impact:** Unlike the other tests in the file it has no `skip: linux`. It starts the daemon with the real sandbox, whose probe cannot pass off Linux, so the launcher is refused with `sandbox-probe-failed` rather than `launch-mismatch` and the test fails (inferred).
- **Correction:** Add the same skip.

### BR-10 · Read Agent commands while effects run

- **Location:** `src/daemon/index.ts:57–71`.
- **Impact:** Once the outcome tool waits for its receipt, the connection handler must keep reading, but it awaits the shared effect queue after the hello and after every applied report. That queue also runs other Agents' clones, fetches and logins, so a receipt, and with it the model's tool call, can wait minutes behind another Task's effects (inferred). The single-Task M1 flow is unaffected.
- **Correction:** Request effects without awaiting them in the read loop, keeping each acknowledgement after its recorded send. A report from one Agent is answered while another Agent's effect runs. Corrected in `1a19243`.

## Verification

Type checking, lint, the architecture test and the unit tests under `src/` pass on macOS at `1a19243`; the Bun tests ran on Bun 1.4.5 from nixpkgs rather than the flake's pin. BR-01 to BR-04 were reproduced in process before correction, BR-10's regression test fails against the earlier daemon, and a populated Record upgrades from schema 11 to 12 with its events intact. `tests/integration`, `tests/conformance` and `tests/scenarios` need Linux and were not run, so ISO-1 to ISO-9, the hidden-block launch, the corrected report in a real Pi and the end-to-end scenario rest on reading the code and tests. The manual run with a real model is due at acceptance.
