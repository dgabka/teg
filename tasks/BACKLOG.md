# Backlog

## M1: One sandboxed Agent

Accepted on 2026-12-21 at `f120537`. On Linux, the integration, conformance and scenario suites passed, and one manual run with a real model, following the README, completed its Task. Suggestions BR-06 to BR-09 in [M01-batch-review.md](../reviews/M01-batch-review.md) were set aside.

Scope: [ROADMAP.md](../docs/ROADMAP.md) M1, including the contracts that exist from M1 on, with two findings from the second pass of [roadmap-review.md](../reviews/roadmap-review.md):

- RR-09: the extension cancels every compaction from M1 ([TASK-008](M01/TASK-008.md)). Rotation and handoff notes are not in M1.
- RR-10: M1 proves only the single-Agent part of ISO-6, that hooks and configuration are read-only ([TASK-004](M01/TASK-004.md)). Protecting an earlier Agent's worktree entry is M4; repairing an entry is M6.

The plan was revised after [M01-plan-review.md](../reviews/M01-plan-review.md). Its decisions on configuration and the `teg` Rex session are recorded in ARCHITECTURE.md. Its decision on the Task entry is recorded in [TASK-014](M01/TASK-014.md).

TASK-016 to TASK-019 correct findings of [M01-batch-review.md](../reviews/M01-batch-review.md).

Test seams, per [TESTING.md](../docs/TESTING.md):

| Layer | Seam |
| --- | --- |
| Kernel logic | Kernel in process, in-memory Record, fake Host, Sandbox and Clock, real Git in temporary repositories. One new seam: the `pi auth print-bearer-token` command that supplies model tokens ([TASK-006](M01/TASK-006.md)). |
| Protocol | Message fixtures, run on Node and on Bun |
| Agent integration | Private Rex server, temporary home and Pi profile, scripted model endpoint on loopback TCP |
| Sandbox conformance | One probe program, run by the kernel at start and by tests through the shell, an extension and an MCP tool |

Out of scope: Chief, Goals, forges and delivery, Supervisor reports, attach and steering, relaunch and reconnection, Role credentials, model enforcement, rotation and Limits.

## Tickets

Work in the order listed. TASK-001, TASK-015 and TASK-002 carry the riskiest integration: launcher, sandbox, Pi and the inherited channel to the kernel. TASK-001 and TASK-015 are assigned to the escalation engineer.

| ID | Title | Status | Dependencies | Commit | Review |
| --- | --- | --- | --- | --- | --- |
| [TASK-001](M01/TASK-001.md) | The Teg extension talks to the kernel over an inherited descriptor | accepted | none | `6782745`, `f7c312e` | [batch review](../reviews/M01-batch-review.md) |
| [TASK-015](M01/TASK-015.md) | The launcher runs Pi inside the sandbox | accepted | TASK-001 | `0ae6af1`, `3198b55` | [batch review](../reviews/M01-batch-review.md) |
| [TASK-002](M01/TASK-002.md) | The kernel launches an Agent from the Record into a hidden Rex block | accepted | TASK-015 | `8e68c1d` | [batch review](../reviews/M01-batch-review.md) |
| [TASK-003](M01/TASK-003.md) | A Workspace is a worktree of Teg's checkout | accepted | TASK-002 | `ab3003f`, `2e06a59`, `8b7846b` | [batch review](../reviews/M01-batch-review.md) |
| [TASK-004](M01/TASK-004.md) | The Agent's sandbox confines it, proven by a probe | accepted | TASK-015, TASK-003 | `1dfae75` | [batch review](../reviews/M01-batch-review.md) |
| [TASK-005](M01/TASK-005.md) | A failing startup probe prevents every launch | accepted | TASK-002, TASK-004 | `48d90aa`, `5abfaa3` | [batch review](../reviews/M01-batch-review.md) |
| [TASK-006](M01/TASK-006.md) | The kernel issues model tokens to Agents | accepted | TASK-002 | `5b5d8c6`, `9f34ee2` | [batch review](../reviews/M01-batch-review.md) |
| [TASK-007](M01/TASK-007.md) | The Task reaches its Agent as an acknowledged message | accepted | TASK-003, TASK-006 | `4f37b5d` | [batch review](../reviews/M01-batch-review.md) |
| [TASK-008](M01/TASK-008.md) | The extension cancels every compaction | accepted | TASK-006 | `9964032` | [batch review](../reviews/M01-batch-review.md) |
| [TASK-009](M01/TASK-009.md) | Pi's tools, extensions and MCP servers are confined | accepted | TASK-004, TASK-006 | `f21b585`, `5e04f8b`, `0874444` | [batch review](../reviews/M01-batch-review.md) |
| [TASK-010](M01/TASK-010.md) | The kernel accepts a Task's commit into the kernel repository | accepted | TASK-003 | `752afee`, `0099648` | [batch review](../reviews/M01-batch-review.md) |
| [TASK-011](M01/TASK-011.md) | The Agent reports its outcome over the channel | accepted | TASK-007, TASK-010 | `32b0400` | [batch review](../reviews/M01-batch-review.md) |
| [TASK-012](M01/TASK-012.md) | `teg status` shows Tasks, Agents and accepted commits | accepted | TASK-005, TASK-010 | `f91c386` | [batch review](../reviews/M01-batch-review.md) |
| [TASK-013](M01/TASK-013.md) | The kernel loads the user's checkouts and Roles from configuration | accepted | TASK-004, TASK-006, TASK-009 | `b590296` | [batch review](../reviews/M01-batch-review.md) |
| [TASK-014](M01/TASK-014.md) | Give the kernel a Task and run M1 end to end | accepted | TASK-005, TASK-008, TASK-011, TASK-012, TASK-013 | `ad6d381` | [batch review](../reviews/M01-batch-review.md) |
| [TASK-016](M01/TASK-016.md) | The outcome tool returns the kernel's verdict | accepted | none | `a1fc61f`, `1a19243` | [batch review](../reviews/M01-batch-review.md) |
| [TASK-017](M01/TASK-017.md) | `teg status` shows the current attempt's outcome | accepted | none | `195c3e0` | [batch review](../reviews/M01-batch-review.md) |
| [TASK-018](M01/TASK-018.md) | A failing token renewal backs off and shows in status | accepted | TASK-017 | `699715c` | [batch review](../reviews/M01-batch-review.md) |
| [TASK-019](M01/TASK-019.md) | A launch failure is recorded as a Task event on a defined Agent state | accepted | none | `c4b0975` | [batch review](../reviews/M01-batch-review.md) |

## Coverage

| Requirement or contract | Tickets |
| --- | --- |
| ISO-1, ISO-2, ISO-3 | TASK-004 |
| ISO-4 for the environment | TASK-015, TASK-004 |
| ISO-5 | TASK-009 |
| ISO-6 for one Agent | TASK-004 |
| ISO-7 | TASK-006 |
| ISO-8 | TASK-005 |
| ISO-9 | TASK-015, TASK-004 |
| EXE-3, no compaction (RR-09) | TASK-008 |
| EXE-5 | TASK-003 |
| EXE-6 | TASK-010, TASK-011 |
| Versioned kernel–extension protocol on Node and Bun | TASK-001 |
| Launch numbers | TASK-002 |
| Task attempts | TASK-007, TASK-011 |
| Message IDs with acknowledgement | TASK-007 |
| Report journal | TASK-011 |
| Intent before a worktree or branch | TASK-003. Merge requests arrive in M2. |
| Demonstration point 1 | TASK-002, TASK-007, TASK-014 |
| Demonstration point 2 | TASK-015, TASK-003 to TASK-006, TASK-009, TASK-013 |
| Demonstration point 3 | TASK-001, TASK-007, TASK-011 |
| Demonstration point 4 | TASK-010 to TASK-012 |
| Exit: scenario and manual run with a real model | TASK-014 |

## M2: Chief to a pull request

Not yet planned. Decided while preparing it, beyond what REQUIREMENTS.md, ARCHITECTURE.md and [ADR 0023](../docs/adr/0023-draft-until-ci-passes.md) record:

- M2 tells the user only through `teg status`. The Teg pane takes over in M5.
- The kernel puts no cap on CI reruns and send-backs before the retry Limit arrives in M6.
- `dev-create-task` stays as a hidden development command and creates a Goal holding its Task.
- `gh` joins the Nix dev shell.
- Reading a GitHub workflow's triggers needs a YAML parser. The `yaml` package, which reads `on:` as a key, becomes a runtime dependency.
- A failure notice carries the last 200 lines of each failing job's log in a file in the recipient's private directory, because messages are capped at 16 KiB.
- The kernel polls CI about every 30 seconds. It has no public address for webhooks.
