# Teg roadmap

Milestones in priority order. A milestone is planned once its dependencies are accepted. Its exit also requires the [TESTING.md](TESTING.md) tests for its requirements and one manual run with a real model. Where a requirement spans milestones, each names the part it covers.

The open experiments at the end of [RESEARCH.md](RESEARCH.md) are settled before the milestone they block is planned. A result that contradicts the design returns the decision to the user first.

Linux and GitHub come first, as PLAT-2 and PLAT-3 require, and are complete when M1–M8 are accepted and every scenario in TESTING.md passes. Only the Sandbox implementation, service packaging and capability probes differ by platform, so M9 and M10 can run on a dedicated Mac alongside M2–M8, or after them.

| Milestone | Depends on | Blocked by |
| --- | --- | --- |
| M1 One sandboxed Agent | — | — |
| M2 Chief to a pull request | M1 | — |
| M3 Plans, Milestones and Gates | M2 | — |
| M4 Parallel work under Standing policies | M3 | — |
| M5 Intervention and attention | M3 | — |
| M6 Recovery and upgrade | M4, M5 | Abrupt host loss and re-verified restrictions on Linux |
| M7 Roles, models and Limits | M6 | A remote MCP server in the sandbox without unrelated credentials |
| M8 Memory and Chief continuity | M3 | — |
| M9 macOS Agents | M1 | Pi's model requests and Node-based tools through the sandbox runtime's proxy |
| M10 macOS parity | M9, and each Linux milestone it repeats | Abrupt host loss and re-verified restrictions on macOS. Chrome's sandbox permissions |
| M11 Gitea | M6 | Check evidence on Gitea |
| M12 GitLab | M6 | Check evidence on GitLab, including downstream and merged-results pipelines |

## M1: One sandboxed Agent

The kernel, launcher, sandbox and extension working together on Linux, without Chief or a forge. It must demonstrate:

1. A Task given to the kernel without Chief goes to a Specialist that the kernel launches through the launcher in a hidden Rex block.
2. Pi, with its tools, extensions and MCP servers, runs inside the sandbox with a kernel-issued model token, an environment that inherits nothing from the user and a Workspace that is a worktree of Teg's checkout. A failing startup probe prevents the launch.
3. The Task reaches Pi as a message over the inherited descriptor, and the outcome returns the same way.
4. The kernel accepts the reported commit into the kernel repository, and `teg status` shows it.

From M1 on, the kernel–extension protocol and the Record carry launch numbers, Task attempts, message IDs with acknowledgement and the report journal, and the kernel records intent before it creates a worktree, branch or merge request. M5 and M6 prove these contracts under intervention and failure.

Requirements: ISO-1–3, ISO-4 for the environment, ISO-5, ISO-6 for one Agent, ISO-7–9, EXE-3 for no compaction, EXE-5–6.

## M2: Chief to a pull request

Chief turns a request into a Goal and a Task it manages, and the kernel delivers the result to GitHub.

Exit: "fix X in <scratch repository>", typed in Chief's visible tab, ends in a draft pull request that the kernel marks ready once CI passes on the delivered commit. `teg accept` then accepts the Goal, retires the Agent and removes its Workspace. Requirements: CHF-3, GOV-4 for default Limits and no Gates, GOV-6–7 for acceptance and forge Gate waivers, EXE-10, GATE-7, GATE-10 for delivery, GATE-11, DLV-1–4, DLV-5 for CI logs, DLV-6–10, PLAT-4, PLAT-7, REC-9.

## M3: Plans, Milestones and Gates

Chief starts an Operation in one or more repositories. A Director accepts a Planner's Plan, one Engineer works through its Tasks, and command and verdict Gates verify each Milestone before the next segment starts.

Exit: [WALKTHROUGH.md](WALKTHROUGH.md) steps 2, 5 and 7 with one Engineer, in an Operation that changes two repositories. An Operation also continues after a kernel restart, which fails the Tasks that were running. M6 lets them continue. Requirements: GOV-1–2, GOV-5 except grants in Standing policies, GOV-6 for other waivers and loosened Limits, EXE-1, EXE-4, EXE-5 for several repositories, EXE-7–9, GATE-1–6, GATE-8–9, GATE-10 for verification, DLV-1 and DLV-4 for several repositories, DLV-5 for issues and review comments, and LIM-1 and LIM-3 for review cycles.

## M4: Parallel work under Standing policies

Several Agents work at once within the Operation's staffing. Standing policies bound every Operation and every Task that Chief manages, and authority beyond them takes effect only on the user's approval.

Exit: WALKTHROUGH steps 1 and 3, including a commit sent back to update and resolve, and its small request, which a review policy forces into an Operation. Requirements: EXE-2, EXE-3 for rotation and handoff, GOV-3, GOV-4 for policy checks, GOV-5 for grants in Standing policies, GOV-6 for authority beyond the policies, ISO-6 for an earlier Agent's worktree entry, LIM-1 for Agents working at once.

## M5: Intervention and attention

The user attaches, steers, pauses and cancels from any Rex client, and Teg asks for the user only in the Teg pane.

Exit: WALKTHROUGH steps 4 and 8, from the Rex phone app. Requirements: PLAT-5, HOST-1, HOST-5, EXE-11–13, ATT-1–4.

## M6: Recovery and upgrade

No restart or crash of the kernel, Rex, Pi or the host loses work or repeats a step. The Home Manager module runs the kernel as a supervised service.

Exit: every failure-injection case in TESTING.md, WALKTHROUGH step 6 and "Return after interruption" after both a reboot and abrupt host loss, and `teg upgrade` while an Agent is mid-Task. Requirements: HOST-2–4, HOST-6, ISO-6 for repairing a worktree entry, REC-1–8, LIM-1 for retries.

## M7: Roles, models and Limits

Each Agent runs with exactly its Role's grants and model combinations, within its time and token Limits.

Exit: "Fix a defect" and "Deliver a frontend feature", with a QA Role that uses a browser on Linux, and an Operation refused when it needs a capability the host has not proven. Requirements: PLAT-6, ISO-4 for Role credentials, GOV-8, MOD-1–3, LIM-1–4 for time and tokens.

## M8: Memory and Chief continuity

Chief recalls decisions across Goals and Conversations, and the user controls what it remembers.

Exit: "Recall a decision", WALKTHROUGH step 9, an erased memory that nothing reintroduces, and a fresh Chief Conversation reporting the same open Goals and pending decisions. Requirements: CHF-1–2, MEM-1–7.

## M9: macOS Agents

M1 on macOS, with local sockets refused through the sandbox runtime's proxy mode.

Exit: M1's demonstration and requirements hold on macOS, and PLAT-1 holds between the two machines. If Pi's model requests or Node-based tools do not work through the proxy, ISO-9 cannot hold on macOS as designed, and the user decides how to proceed before M9 is planned.

## M10: macOS parity

Everything accepted on Linux holds on macOS, with the kernel supervised by the nix-darwin module.

Exit: the Linux scenario, conformance and failure-injection tests pass on macOS. Browser Roles pass their capability probe there or are refused.

## M11: Gitea and M12: GitLab

Each forge delivers as GitHub does.

Exit, per forge: the recorded-response cases and the manual scratch-repository check in TESTING.md, WALKTHROUGH step 7, and the delivery cases in the failure-injection table.
