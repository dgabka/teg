# M3 plan review

Review of the M3 section of [BACKLOG.md](../tasks/BACKLOG.md), `tasks/M03/` and the `docs/` changes at `c10ede8`, against the approved design and the code. Finding numbers continue from [M01-plan-review.md](M01-plan-review.md).

Verdict: **changes needed before approval**. The split of requirements over the tickets is sound, and no finding reopens an architectural decision. RV-07 to RV-20 need correcting before the tickets they name start. Of the four tickets that can start now, only TASK-056 can start as written.

M3 has no cancel, no retries and no stall detection. A state without an exit therefore loses the whole Operation, which is why several findings below are Major.

## Major

### RV-07 · A Gate whose repository address is spelled differently is skipped without a word

- **Location:** TASK-057:19, TASK-050:25, TASK-051:29; `src/adapters/git/index.ts:294–307`.
- **Requirement:** GOV-5: only the user waives a Gate. GATE-2.
- **Impact:** A repository's identity is its remote address as written. For one repository, `git.identify` returns `git@github.com:owner/project.git` by path and `https://github.com/owner/project` by address. A command Gate that names the second "does not apply" to an Operation started from the first, so the Milestone passes without it. TASK-051's check for a repository named twice misses the same pair, which would get two results and two pull requests.
- **Correction:** Compare repositories in one normal form. Show each Gate that does not apply in `teg status`, and tell Chief when the Operation starts. Test SSH, HTTPS and path spellings of one repository.

### RV-08 · A verdict can rest on files that are not in the commit

- **Location:** TASK-059:19, TASK-054:20 and :28; BACKLOG "Planning choices", moving a Workspace.
- **Requirement:** GATE-4: evidence against an exact commit.
- **Impact:** A move keeps uncommitted and untracked files, and Git refuses only when they conflict. Reproduced: `git checkout -B` to a new head succeeded and carried a modified file and an untracked one along. If QA edits a file to try something, its next verdict tests that edit, not the head. An Engineer can likewise commit the last Task's leftovers. EXE-11, which would reject such an outcome, is M5.
- **Correction:** A verdict attempt starts only in Workspaces with nothing uncommitted or untracked apart from ignored files. Otherwise another Agent takes it. Decide the same for an ordinary Task, and test both.

### RV-09 · Moving a Workspace runs Git where the Agent can write

- **Location:** TASK-054:20.
- **Requirement:** ISO-1, ISO-5; RESEARCH "Workspace ownership and delivery".
- **Impact:** The kernel runs this Git command outside the sandbox.
  - An Agent can point its Workspace's `.git` file at a Git directory of its own. Reproduced: `git checkout` in such a Workspace, with hooks disabled as in the adapter, ran a program configured there.
  - "Idle" in the code means "no assigned Task". Pi can still be running tools in the Workspace after its report.
  - Commits the kernel did not accept lose their branch in the move.
- **Correction:** Before the move, require that Pi has settled and that the Workspace is the recorded worktree, as `removeCleanWorkspace` does. Say what happens to unaccepted commits. Test each.

### RV-10 · A blocked verdict Task leaves its round without an exit

- **Location:** TASK-059:23, TASK-058:18, TASK-061:19, TASK-060:28.
- **Requirement:** LIM-3; ARCHITECTURE, "An Operation from start to finish", step 5.
- **Impact:** A blocked or failed verdict Task gives no evidence, so the round does not end. Fix Tasks wait for its end, a waiver needs a failed Gate in an ended round, and a raise needs a stopped Milestone. Only a new attempt at the same commit is left, which cannot help a QA Agent blocked because the project does not start. No tool for that attempt is named either. If it is TASK-055's, the Director could rewrite or cancel the user's Gate.
- **Correction:** A verdict attempt that ends without a verdict fails its Gate for that round, so that fixes, another round and a waiver all work. The Director can add context, but cannot change the Gate's instructions or Role, or cancel its Task.

### RV-11 · A round that passes ignores work added while it ran

- **Location:** TASK-058:18 and :28, TASK-057:21, TASK-071:27.
- **Requirement:** GATE-1, GATE-3; GLOSSARY "Milestone": reached when the segment's Tasks are done.
- **Impact:** A fix Task added during a round waits for the round to end. If the round passes, TASK-057 passes the Milestone while that Task is still open. It then runs in a segment that has passed, or never. At the final Milestone the Operation is delivered without it. A repository that Chief adds during the final round is lost the same way.
- **Correction:** A Milestone passes only when its latest round passed and its segment has no open Task. Add the criterion with a passing round. Say what happens to a repository added during the final round.

### RV-12 · The review-cycle Limit never stops rounds after failed CI

- **Location:** TASK-060:19 and :28, TASK-063:20; BACKLOG "Decisions", review cycles.
- **Requirement:** GATE-9, LIM-3.
- **Impact:** The decision counts rounds after failed CI, but the Operation stops only when a round fails. After CI fails, each fix can pass its round and fail CI again without limit. With a Limit of 2, a failed round, a passed round and failed CI lead to a third round that the user did not allow. If the kernel refused it, `teg raise-limit` would be refused too, because the Milestone "has not stopped".
- **Correction:** Failed CI with the count at the Limit also stops the Milestone, and the user can raise the Limit there. Make TASK-063 depend on TASK-060 and add this case.

### RV-13 · The settled signal stops a Director too early, or never

- **Location:** TASK-049:18–19, TASK-051; `src/extension/index.ts:257–266`.
- **Requirement:** EXE-4; ARCHITECTURE "Commands and messages": acknowledgement does not mean the model acted.
- **Impact:** A Director has no attempt, so only "settled" and "no unacknowledged message" protect it. It settles, gets a notice and acknowledges it once it is on disk, before the model answers. Both conditions now hold because of the earlier signal, and the kernel closes the block mid-response. If the kernel waits for a signal after the acknowledgement instead, a short run can settle within the extension's 50 ms poll, before it acknowledges, and the Agent never stops. TASK-049 tests only Specialists, whose attempt hides this.
- **Correction:** Define a settled signal that covers every message delivered before it, for example by sending acknowledgements first. Test an Agent without an attempt, with a slow and an immediate answer.

### RV-14 · A Director that fails to relaunch stalls its Operation unseen

- **Location:** TASK-049:21, TASK-051; `src/kernel/commands/model-token.ts:66–69`.
- **Requirement:** EXE-10, ATT-2.
- **Impact:** From M3 every notice to a stopped Director needs a new model login. Today a failed login fails the Agent's assignment and tells Chief. An Agent without an assignment only becomes `stopped`: a relaunch with a failed login left no pending effect and no notice. TASK-049 does not say whether the waiting message starts another launch. Without one the Operation stalls, and with one nothing paces the retries.
- **Correction:** Retry the launch with a delay while a message waits, show the error in `teg status` and tell Chief. Do the same for a Director's first launch. Test both.

### RV-15 · An attempt that ends without the right report freezes the Operation

- **Location:** TASK-049:19, TASK-055:21, TASK-052:19, TASK-059:21.
- **Requirement:** EXE-10; ADR 0012: the Director decides when a Task fails.
- **Impact:**
  - An Agent that settles without reporting keeps a running attempt. It is never stopped, and the Director cannot change its Task. A full context does this too: compaction is cancelled, rotation is M4, and M3 puts a whole Plan into one Conversation.
  - A Planner or reviewer that reports `done` with the ordinary outcome tool leaves no Plan or verdict. TASK-053 can return a planning Task only when it failed or was blocked.
- **Correction:** When Pi settles with an unreported attempt, end the attempt as failed and tell the Supervisor. Refuse `done` without a Plan or a verdict. Test each.

### RV-16 · The Engineer moves on before the Director can answer

- **Location:** TASK-054:18 and :22, TASK-055:20 and :29.
- **Requirement:** EXE-6; BACKLOG "Scope": sending a commit back to update and resolve is M4.
- **Impact:** Task A is blocked or its commit rejected, and Task B does not depend on it. The kernel dispatches B at once, which moves the Workspace off A's commits or starts a second Engineer. Once B is accepted, A's commits no longer build on the result. TASK-055 promises that their Workspace is not moved, so that the Agent can correct them, but both the Workspace and the base have changed.
- **Correction:** In M3, dispatch no further Task of the Operation while one waits for the Director's decision. Add a criterion with an independent Task ready.

### RV-17 · One repository that cannot be delivered traps all the others

- **Location:** TASK-062:21 and :30; `src/kernel/commands/report-outcome.ts:159`, `src/daemon/index.ts`, `deliverPullRequest`.
- **Requirement:** DLV-4, DLV-8.
- **Impact:** A push that stopped is never tried again, even after the user repairs the remote. A pull request the user closed is retried every 30 seconds without end. With readiness shared, either one keeps every other verified pull request a draft. Nothing applies: the forge Gate has not failed, the final segment cannot be changed, and the Goal is not ready. The Director is not told. If the second of two calls to mark them ready fails, one looks finished and the other does not.
- **Correction:** Tell the Director and Chief, and give one way on, for example a new branch from the Director for the stopped repository. Test a stopped push, a closed pull request, and a failure between the two calls.

### RV-18 · TASK-048 is too large, and its criteria miss the Records most likely to break

- **Location:** TASK-048:18, :21, :25–26; `src/record/migrations/015-goal-acceptance.ts:4–21`, `024-forge-logs.ts:4`.
- **Requirement:** DEVELOPMENT §2: one logical commit per task. ARCHITECTURE "Recovery": a restart repeats unfinished effects.
- **Impact:**
  - It rewrites the storage and commands that most of M2's delivery tickets built, in one commit.
  - The Record has no migration tests today. The four listed Records leave out a local branch, an accepted Goal, a failed checkout and every unfinished effect: a push to retry, a return to draft, a requested rerun, logs not yet fetched. Those effects hold the Task ID in stored JSON.
  - The branch, its reservation and `delivered_checkout` are on the Goal, not the Task, and Scope does not list them.
  - Delivery events and retirements require a Task, and forge failures an attempt. An Operation's delivery and its Director have neither.
  - Tests read `record.task(id).resultCommit` and `deliveryKind`, so "expectations unchanged" conflicts with moving them.
- **Correction:** Split it: first the repository, checkout, base, start and result commits, then branches, deliveries, forge evidence, acceptance and retirement. Add the missing Records. Limit the unchanged expectations to status, events, Git and forge calls.

### RV-19 · Long Gate instructions stop a verdict Task from ever starting

- **Location:** TASK-050:24 and :33, TASK-059:18, TASK-051:20; `src/kernel/commands/dispatch.ts:37`, `src/daemon/index.ts:320`.
- **Requirement:** ARCHITECTURE "Configuration and Memory": an invalid file stops the kernel from starting.
- **Impact:** A verdict message holds the Gate's instructions, the Goal's request and every repository's range in one 16 KiB frame. The request alone may take 8 KiB, and nothing limits the instructions file, so ordinary review guidelines can exceed the frame. Dispatch then rejects the Task, the daemon ignores the rejection, and the round never ends. The Director's first message grows with the definition in the same way.
- **Correction:** Send long parts as files, as TASK-052 does for a Plan, or refuse oversized instructions when the configuration is loaded. Test the largest allowed definition, request and number of repositories.

### RV-20 · TASK-054, TASK-062 and TASK-069 each hold two changes

- **Location:** The Scope of each. TASK-062 and TASK-069 name seven modules.
- **Requirement:** DEVELOPMENT §2 and §7: small, independently verifiable tasks.
- **Impact:** Each mixes a new state machine with risky work on Git, processes or the forge. A defect in one half blocks the other, and RV-08, RV-09 and RV-17 make them larger.
- **Correction:**
  - TASK-054: first a Git-layer ticket that moves a Workspace, with RV-08 and RV-09, as TASK-056 does for commands. Then dispatch.
  - TASK-062: first deliver each repository, then hold and mark ready together, with RV-17.
  - TASK-069: first the planning Task with one repository, then Workspaces in several.

## Minor

### RV-21 · Four dependencies are missing

- **Location:** BACKLOG "Tickets", and the headers of the tickets below.
- **Impact:** Each of these criteria cannot be met with the listed dependencies alone.

  | Ticket | Also needs | Because |
  | --- | --- | --- |
  | TASK-071 | TASK-062 | Its integration test delivers in both repositories. |
  | TASK-070 | TASK-063, TASK-059 | It tests a second delivery, and retires Agents that gave verdicts. TASK-063 is listed after it. |
  | TASK-065 | TASK-064, TASK-057 | It rejects the forge Gate grant, and must accept a command Gate's time limit. |
  | TASK-063 | TASK-060 | Its rounds count against the Limit (RV-12). |

- **Correction:** Add them and move TASK-070 after TASK-063.

### RV-22 · Three tickets read from outside in a way CODEBASE.md does not allow

- **Location:** TASK-062:19, TASK-067:22, TASK-071:19; CODEBASE "Commands and effects".
- **Impact:** Every outside action is an effect, except identifying a repository when a Goal is created. Refusing a branch that exists at the remote, reading an issue and adding a repository each need an outside read before the Agent gets its answer. An implementer must stop on the conflict or break the rule. TASK-062 also does not say what the Director gets when the remote cannot be reached.
- **Correction:** Name these reads in CODEBASE.md, and give TASK-062 the unreachable case.

### RV-23 · Waiting for the other pull requests is only partly specified

- **Location:** TASK-062:21 and :29; ADR 0023 "Consequences"; `src/kernel/commands/forge-gate.ts:130`, `:150`.
- **Impact:** Today a Gate that passes marks its pull request ready at once. TASK-062 keeps reading CI for all of them, but does not say what happens when a passed Gate later fails, or when a new run starts after the 2-hour limit, which would fail at once. ADR 0023 still says that a pull request without a CI definition is marked ready at once.
- **Correction:** Specify and test a passed Gate that changes, a waived Gate that waits, and a repository without CI. Update ADR 0023.

### RV-24 · A large Plan is cut off in the launcher

- **Location:** TASK-052:14 and :20; `src/launcher/index.ts:83`.
- **Impact:** The launcher reads Pi's messages with the 16 KiB limit and ends Pi when one is larger. The ticket raises the limit but does not name the launcher. The kind of a frame is also unknown until it has been read, so "other frames keep their limit" needs a check after decoding.
- **Correction:** Add the launcher, and send the 100-Task Plan through a real one.

### RV-25 · Adding a repository contradicts three other statements

- **Location:** TASK-071:21–22; TASK-053:19; ARCHITECTURE "Repositories" and "An Operation from start to finish", step 1.
- **Impact:** ARCHITECTURE gives every Specialist a Workspace in each repository, but a running Agent does not get the new one. A returned Plan goes to "the same Planner", which cannot see it. After failed CI the final segment is open again, but whether Chief can add a repository then is unclear, although fixes may need one.
- **Correction:** Correct ARCHITECTURE, send planning to an Agent that has every repository, and state the rule after failed CI.

### RV-26 · Chief's rerun tool cannot name an Operation's delivery

- **Location:** TASK-063:23; `src/protocol/index.ts:65`.
- **Impact:** The existing tool takes only a Task ID. An Operation's delivery belongs to no single Task, and two forge Gates can have failed.
- **Correction:** Name the repository in the Director's form, and test a rerun with two failed Gates.

### RV-27 · Commit messages are not checked for the Operation's ID

- **Location:** TASK-054; BACKLOG "Coverage"; `src/kernel/commands/report-outcome.ts:93`.
- **Requirement:** DLV-10.
- **Impact:** The kernel checks commit messages for Goal, Task, attempt and Agent IDs. An Agent also sees the Operation's ID, in its branch name `teg/<operation>/<agent>`. TASK-062 checks every identifier, but only in names and descriptions, after the commits were accepted. Coverage lists no ticket for DLV-3, DLV-7, DLV-9 or DLV-10 for Operations.
- **Correction:** Add the check and a criterion to TASK-054, and the rows to Coverage.

### RV-28 · Agents launched before TASK-069 may not relaunch after it

- **Location:** TASK-069:12 and :31; `src/protocol/index.ts:155`.
- **Impact:** A relaunch reuses the stored launch specification, and the launcher refuses unknown or missing fields. If the single Workspace field changes, a Goal started earlier in M3 cannot be sent back. The criterion covers only new launches.
- **Correction:** Test a send-back with a launch specification stored before the change.

### RV-29 · Cancelling every Task of a segment is undefined

- **Location:** TASK-055:19 and :22, TASK-052:26.
- **Impact:** A segment is done when its Tasks are done or cancelled, but an amended Plan must pass the check that refuses an empty segment. A Director that drops the only open Task may be refused or not, depending on the implementer.
- **Correction:** State whether cancelled Tasks count, and test it.

### RV-30 · A command Gate may not find the project's tools

- **Location:** TASK-056:21, TASK-068:19; `src/daemon/configuration.ts:44`.
- **Impact:** An Agent's `PATH` is `/usr/bin:/bin`, which on NixOS, where the M2 runs were made, holds little more than `sh` and `env`. `npm test`, the WALKTHROUGH's Gate, fails there. The README already has to give Agents an absolute path to Git.
- **Correction:** Say how a definition gives its command a `PATH`, and use it in the README and the manual run.

## Suggestion

### RV-31 · Let an Operation survive a kernel restart

- **Location:** BACKLOG "Scope", kernel restart.
- **Impact:** A restart ends every Pi process, because the launcher exits when its channel closes. An Agent that was connected at that moment then counts as neither connected nor stopped, so later messages wait for it. In M2 that cost one Task. In M3 it costs a whole Operation, even when only the idle Director was connected.
- **Correction:** At start, record every Agent except Chief as stopped, and end its running attempt as in RV-15. TASK-049's resume then works after a restart, and M6 keeps the rest of the ladder.
