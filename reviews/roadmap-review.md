# Roadmap review

Review of [ROADMAP.md](../docs/ROADMAP.md) against the baseline at `57992d2`. Verdict: changes needed before approval.

## Major

### RR-01 · Four blockers are already decided

- **Location:** M3, M4, M5 and M6, "Blocked by".
- **Invariant:** A blocker is an open experiment.
- **Impact:** "Detecting material changes", "reconciling interrupted delivery", "which files and credentials each Role may read" and "what can reintroduce an erased decision" were settled in the design (EXE-13, REC-7, REC-8, ISO-3, ISO-4, ISO-7, MEM-5, MEM-7). They were still listed as open in RESEARCH.md, which is now corrected. Planning would wait on experiments that do not exist.
- **Correction:** Blockers match the list at the end of RESEARCH.md: host loss (M4), remote MCP (M5), forge evidence (M1, M9, M10), Chrome and the proxy on macOS (M7, M8).

### RR-02 · M1 is too wide for a first milestone

- **Location:** M1.
- **Invariant:** DEVELOPMENT.md asks for an early usable slice and names an integration proof first.
- **Impact:** M1 needs the kernel, the Record, the launcher, the sandbox with its probe, the extension channel, token issuing, Chief, worktrees, the kernel repository, the GitHub adapter and `teg`. Nothing is demonstrable until all of it works, and the riskiest integration is proven last.
- **Correction:** Split it. First: the kernel launches one sandboxed Agent in a hidden Rex block, delivers a Task, and receives an outcome with a commit accepted into the kernel repository. Second: Chief, delivery to a draft pull request, CI and acceptance.

### RR-03 · Protocol contracts are scheduled after the code that depends on them

- **Location:** M3 (EXE-11 to EXE-13) and M4 (HOST-4, REC-7, REC-8).
- **Invariant:** ARCHITECTURE.md, "Identity" and "Commands and messages".
- **Impact:** Launch numbers, message IDs with acknowledgement, the report journal, Task attempts and recording intent before creating an asset shape the kernel–extension protocol and the Record. Adding them in M3 and M4 means rewriting what M1 and M2 built.
- **Correction:** State that these contracts are part of the interfaces from the first milestone, and that M3 and M4 prove them under intervention and failure.

### RR-04 · Agents inherit the user's environment until M5

- **Location:** M5, ISO-4 and ISO-5.
- **Invariant:** ADR 0003; all Agents launch through one path.
- **Impact:** From M1 to M4 an Agent would run with the user's environment and whatever credentials it holds, on a real GitHub repository.
- **Correction:** Move "nothing inherited from the user's environment" and ISO-5 to the first milestone. M5 keeps per-Role grants.

### RR-05 · Chief's requirements are unassigned

- **Location:** M1, M3, M6.
- **Invariant:** Every requirement maps to a milestone.
- **Impact:** CHF-1 to CHF-3 were missing from REQUIREMENTS.md after the review rewrite and are now restored. No milestone names them, although M1 introduces Chief and M6 promises its continuity.
- **Correction:** Assign CHF-3 where Chief first appears, and CHF-1 and CHF-2 to M6.

### RR-06 · M2 carries 26 requirements with one exit

- **Location:** M2.
- **Invariant:** Milestones are independently demonstrable.
- **Impact:** Plans, dispatch, parallel Workspaces, conflict handling, Milestones, three kinds of Gate, Standing policies and local delivery arrive together.
- **Correction:** Split at parallelism: first one Engineer through a Plan with Milestones and Gates, then several Agents with staffing, conflicts and Standing policies.

## Minor

### RR-07 · Limits are needed before M5

- **Location:** M2 (GATE-9), M5 (LIM-1).
- **Impact:** The review-cycle and retry Limits that M2 and M4 rely on are defined in M5.
- **Correction:** Put retry and review-cycle Limits where they are first used. M5 keeps time and token Limits.

### RR-08 · Small gaps in coverage

- **Location:** M1, M6, M7, header.
- **Impact:** GOV-4 governs the Task that M1 demonstrates but is listed under M2. PLAT-2 and PLAT-3 are assigned nowhere. WALKTHROUGH step 9 is in no exit. M7 does not say that a failed proxy experiment returns a decision to the user.
- **Correction:** Assign each, and name the M7 decision point.

## Second pass

RR-01 to RR-08 are resolved in the revised roadmap, and every requirement maps to a milestone. Verdict: approved. The findings below are minor and can be folded in when the affected milestone is planned.

### RR-09 · Compaction stays on until M7

- **Location:** M7, EXE-3.
- **Impact:** Pi compacts by default. From M3 an Engineer works through a whole Plan in one Conversation, so a long Plan can be compacted before rotation exists.
- **Correction:** Cancel compaction from M1, and move rotation and handoff to M4, where Agents are first reused across many Tasks.

### RR-10 · The cross-Agent part of ISO-6 has no milestone

- **Location:** M1, ISO-5–9.
- **Impact:** M1 has one Agent, so it can prove only that hooks and configuration are read-only. Protecting another Agent's worktree entry, launching Agents at different times and repairing a damaged entry are unassigned.
- **Correction:** Name the cross-Agent part in M4 and the repair in M6.

### RR-11 · M6 does not depend on M4

- **Location:** Dependency table, M6.
- **Impact:** Recovery could be accepted without ever being exercised on several Agents working at once.
- **Correction:** Add M4 to M6's dependencies.

### RR-12 · GATE-10 is first exercised in M2

- **Location:** M2, M3.
- **Impact:** M2 already pushes an exact commit from the kernel repository, but GATE-10 is listed only under M3.
- **Correction:** Name the delivery part in M2.

### RR-13 · Length

- **Location:** Whole document.
- **Impact:** About twice the 500-word target in DEVELOPMENT.md. The dependency table and the per-milestone exits account for it and are worth keeping.
- **Correction:** None required.
