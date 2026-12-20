# Backlog

## M1: One sandboxed Agent

Scope: [ROADMAP.md](../docs/ROADMAP.md) M1, including the contracts that exist from M1 on, with two findings from the second pass of [roadmap-review.md](../reviews/roadmap-review.md):

- RR-09: the extension cancels every compaction from M1 ([TASK-008](M01/TASK-008.md)). Rotation and handoff notes are not in M1.
- RR-10: M1 proves only the single-Agent part of ISO-6, that hooks and configuration are read-only ([TASK-004](M01/TASK-004.md)). Protecting an earlier Agent's worktree entry is M4; repairing an entry is M6.

ROADMAP.md does not yet record RR-09 to RR-12 for later milestones. That edit is outside this plan.

The plan was revised after [M01-plan-review.md](../reviews/M01-plan-review.md). Its decisions on configuration and the `teg` Rex session are recorded in ARCHITECTURE.md. Its decision on the Task entry is recorded in [TASK-014](M01/TASK-014.md).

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
| [TASK-001](M01/TASK-001.md) | The Teg extension talks to the kernel over an inherited descriptor | ready | none | | |
| [TASK-015](M01/TASK-015.md) | The launcher runs Pi inside the sandbox | ready | TASK-001 | | |
| [TASK-002](M01/TASK-002.md) | The kernel launches an Agent from the Record into a hidden Rex block | ready | TASK-015 | | |
| [TASK-003](M01/TASK-003.md) | A Workspace is a worktree of Teg's checkout | ready | TASK-002 | | |
| [TASK-004](M01/TASK-004.md) | The Agent's sandbox confines it, proven by a probe | ready | TASK-015, TASK-003 | | |
| [TASK-005](M01/TASK-005.md) | A failing startup probe prevents every launch | ready | TASK-002, TASK-004 | | |
| [TASK-006](M01/TASK-006.md) | The kernel issues model tokens to Agents | ready | TASK-002 | | |
| [TASK-007](M01/TASK-007.md) | The Task reaches its Agent as an acknowledged message | ready | TASK-003, TASK-006 | | |
| [TASK-008](M01/TASK-008.md) | The extension cancels every compaction | ready | TASK-006 | | |
| [TASK-009](M01/TASK-009.md) | Pi's tools, extensions and MCP servers are confined | ready | TASK-004, TASK-006 | | |
| [TASK-010](M01/TASK-010.md) | The kernel accepts a Task's commit into the kernel repository | ready | TASK-003 | | |
| [TASK-011](M01/TASK-011.md) | The Agent reports its outcome over the channel | ready | TASK-007, TASK-010 | | |
| [TASK-012](M01/TASK-012.md) | `teg status` shows Tasks, Agents and accepted commits | ready | TASK-005, TASK-010 | | |
| [TASK-013](M01/TASK-013.md) | The kernel loads the user's checkouts and Roles from configuration | ready | TASK-004, TASK-006, TASK-009 | | |
| [TASK-014](M01/TASK-014.md) | Give the kernel a Task and run M1 end to end | ready | TASK-005, TASK-008, TASK-011, TASK-012, TASK-013 | | |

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
