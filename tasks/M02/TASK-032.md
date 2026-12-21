# TASK-032: A failed forge Gate reaches Chief with the failing logs

Status: ready
Dependencies: TASK-025, TASK-030, TASK-031

## Objective

When the forge Gate fails, Chief gets one notice of what failed, with the end of each failing job's log in a file it can read. A Task sent back after the failure gets the same logs.

## Context

Implements: reporting under DLV-4, DLV-5 for CI logs, and EXE-10 for failures. ARCHITECTURE "Gates": the kernel reports a failure to the Supervisor with the end of each failing job's log, and decides nothing itself. Backlog M2 decisions: the last 200 lines of each log go in a file in the recipient's private directory, because messages are capped at 16 KiB. RESEARCH "GitHub check results": `gh api repos/$R/actions/jobs/$ID/logs`.

Modules: `kernel`, `adapters/forge-github`, `record`, `daemon`, `protocol`.

## Scope

- On failure, effects fetch each failing job's log tail through the Forge port into Chief's private directory. Then the notice goes out. It names the pull request, lists the log files, and gives either each failing result, with its conclusion, its link and a commit status's description, or the time limit that expired.
- A log that cannot be fetched is named as unavailable, and the notice still goes out.
- When Chief sends that Task back, the kernel writes the same tails into the Specialist's private directory, and the Task message lists the failing results and the files.
- One notice per failure, also across a restart.

## Acceptance criteria

- Daemon, fake Forge: each file exists, with at most 200 lines, before the notice is sent, and a notice for 30 failing jobs fits one frame.
- Kernel logic: a failure requests one notice, sent once even after a restart during the log effects.
- The sent-back attempt's message names files that exist in the Specialist's private directory.
- Adapter, recorded response: a job log's tail.

## Validation

Kernel-logic and daemon tests with the fake Forge; adapter test against a recorded response.
