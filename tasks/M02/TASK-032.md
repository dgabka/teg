# TASK-032: A failed forge Gate reaches Chief with the failing logs

Status: implemented
Dependencies: TASK-025, TASK-030, TASK-031

## Objective

When the forge Gate fails, Chief gets one notice of what failed, with the end of each failing job's log in a file it can read. A Task sent back after the failure gets the same logs.

## Context

Implements: reporting under DLV-4, DLV-5 for CI logs, and EXE-10 for failures. ARCHITECTURE "Gates": the kernel reports a failure to the Supervisor with the end of each failing job's log, and decides nothing itself. Backlog M2 decisions: the last 200 lines of each log go in a file in the recipient's private directory, because messages are capped at 16 KiB. RESEARCH "GitHub check results": `gh api repos/$R/actions/jobs/$ID/logs`.

Modules: `kernel`, `adapters/forge-github`, `record`, `daemon`, `protocol`.

## Scope

- On failure, fetch at most the last 200 lines per failing job through the Forge port. Put each tail in its own file in Chief's private directory. Name unavailable logs without blocking the notice. Do not retain full logs.
- Include the pull request, each failing result's name, conclusion and link, commit status descriptions, any expired time limit, and the log file references and unavailable-log indicators inline if the serialized notice fits in 16 KiB. Otherwise put the complete evidence in a report in Chief's private directory and send one notice with the pull request reference, failure count and report path. Do not truncate the evidence or increase the frame limit.
- When Chief sends the Task back, write the same tails into the Specialist's private directory without refetching. Apply the same inline-or-report rule to the serialized Task message, using paths in that directory.
- Write all referenced files before sending. Request one notice per failure, including when effects resume after a restart.

## Acceptance criteria

- Daemon, fake Forge: for 30 failing jobs, the notice and sent-back Task message each fit one frame. Assert actual serialized frame sizes for both inline and overflow cases.
- Each referenced file exists before its message is sent. Each log has at most 200 lines and the Specialist gets the same tails. An overflow report preserves the complete evidence and names unavailable logs.
- Kernel logic: a failure requests one notice, sent once even after a restart during the log effects.
- Adapter, recorded response: a job log's tail.

## Validation

Kernel-logic and daemon tests with the fake Forge; adapter test against a recorded response.
