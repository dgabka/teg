# Teg design review

## Critical

### DR-01 · Authenticate the answer to Chief's confirmation

- **Location:** [ARCHITECTURE:49–51](../docs/ARCHITECTURE.md#L49-L51), [129–131](../docs/ARCHITECTURE.md#L129-L131); [ADR 0017:3–10](../docs/adr/0017-user-only-actions-need-a-keypress.md#L3-L10).
- **Requirement:** GOV-5, GOV-6.
- **Evidence and impact:** [RESEARCH:13](../docs/RESEARCH.md#L13) proves Pi receives a phone answer, not that the kernel can distinguish it from a message on Chief's Agent socket. Trusting that socket grants Chief user authority; rejecting it leaves the dialog unable to approve.
- **Acceptance:** An independently trusted user path approves an exact, single-use, still-current action. Reject direct Agent submissions, replay, and approval for a superseded Goal revision. Verify the supported path from Rex on a phone.

### DR-02 · Make Task integration atomic at the Operation branch

- **Location:** [ARCHITECTURE:59–64](../docs/ARCHITECTURE.md#L59-L64), [102–104](../docs/ARCHITECTURE.md#L102-L104); [ADR 0010:3–15](../docs/adr/0010-own-workspace-per-agent-one-branch-per-operation.md#L3-L15).
- **Requirement:** EXE-6, EXE-8, GATE-4, GATE-5.
- **Evidence and impact:** The Record names one commit; the ADR integrates multiple and promises provenance. In a disposable Git 2.56.1 repo, a two-commit cherry-pick onto a concurrently advanced branch left the first commit on the local result ref when the second conflicted. SQLite cannot roll back that ref.
- **Acceptance:** Identify the exact Task delta and preserve rewritten-commit provenance. Stage the whole delta; publish only against the expected head. With a file-backed Record, test conflict, concurrent advance and process death after the ref moves: no partial work, duplicate commits or early dependency release.

### DR-03 · Do not verify or push through an Agent-writable ref

- **Location:** [ARCHITECTURE:103–112, 118](../docs/ARCHITECTURE.md#L103-L118).
- **Requirement:** EXE-6, GATE-4, GATE-8, DLV-1; ADR 0011's kernel ownership of the Operation branch.
- **Evidence and impact:** [RESEARCH:108](../docs/RESEARCH.md#L108) confirmed a worktree can move another branch. The design restores refs after a move but delivers by branch. A ref can move between validation and push; repair cannot retract a published unverified revision or undo another Agent building on a changed tip.
- **Acceptance:** Protect authoritative refs or make them non-authoritative. Dispatch, verify and deliver immutable, Record-authorised revisions. Changing a ref between verification and publication must not change the delivered SHA.

### DR-04 · Define verdict coverage across fix rounds

- **Location:** [ADR 0013:15](../docs/adr/0013-gates-run-at-milestones.md#L15); [ADR 0014:5–11](../docs/adr/0014-gate-evidence-bound-to-a-commit.md#L5-L11), [21](../docs/adr/0014-gate-evidence-bound-to-a-commit.md#L21); [WALKTHROUGH:21–24](../docs/WALKTHROUGH.md#L21-L24).
- **Requirement:** GATE-1, GATE-4, GATE-5, GATE-8.
- **Evidence and impact:** One ADR says each round checks since the previous Milestone; the other says a round runs “on the fix.” The example reruns review only. For Milestone base B, failed head C and fixed head F, reviewing C..F can miss an unresolved finding or admit a reviewer who wrote a commit in B..C; QA and tests at C do not pass F.
- **Acceptance:** Define the base and head for every round, including the first; check authorship over the declared range and require every applicable Gate at F or a valid waiver.

### DR-05 · Break the final Milestone–forge Gate cycle

- **Location:** [ARCHITECTURE:104–106](../docs/ARCHITECTURE.md#L104-L106); [REQUIREMENTS:76–95](../docs/REQUIREMENTS.md#L76-L95).
- **Requirement:** GATE-2, GATE-3, GATE-7, DLV-1, DLV-4.
- **Evidence and impact:** The final Milestone must pass before push/MR creation, but a forge Gate needs a delivered commit, and some CI starts only after the MR opens. Intermediate Milestones have no delivery path either. An Operation can wait for evidence it cannot create, or bypass a required Gate to get it.
- **Acceptance:** Specify which Gates run before and after publication and which apply at intermediate Milestones. Trace an MR-only CI Gate through failure, a fix, and eventual readiness without weakening the Gate.

### DR-06 · Prove that sandboxed Agents cannot reach privileged local services

- **Location:** [ARCHITECTURE:49–51](../docs/ARCHITECTURE.md#L49-L51), [114–123](../docs/ARCHITECTURE.md#L114-L123); [ADR 0007:3](../docs/adr/0007-whole-agent-in-the-sandbox.md#L3).
- **Requirement:** ISO-1–ISO-6, DLV-2, GOV-6.
- **Evidence and impact:** “Not mounted” is the identity argument, but [RESEARCH:84, 88](../docs/RESEARCH.md#L84-L90) reports Unix sockets remain reachable in the tested configuration. A same-user Agent must not gain user or peer identity through a host socket; a Docker grant also needs bounds on what host writes it can delegate.
- **Acceptance:** On each target OS, demonstrate own-socket access but denial of user, peer, and privileged host endpoints, including from tools, extensions, and MCP. Do not equate an omitted mount with denial.

### DR-07 · Enforce Standing policies on the work, not only the definition

- **Location:** [ARCHITECTURE:68](../docs/ARCHITECTURE.md#L68), [84–100](../docs/ARCHITECTURE.md#L84-L100); [ADR 0006:3–7](../docs/adr/0006-standing-policies-bound-all-work.md#L3-L7); [GLOSSARY:17–18](../docs/GLOSSARY.md#L17-L18).
- **Requirement:** GOV-1, GOV-3–GOV-6; Standing policies bind every path.
- **Evidence and impact:** The explicit policy check is at Operation start. The standalone command has no specified policy decision, and launch grants come from Role and Task, with no stated intersection with Operation permissions. A gated change could take the standalone route, or a Role could receive credentials disallowed for that Operation.
- **Acceptance:** Apply effective policy to standalone Tasks, Operation launch and delivery. A standalone Task cannot bypass a required Gate or ceiling; a Role grant cannot expand authorised Operation access.

## Major

### DR-08 · Define delivery separately from model execution

- **Location:** [ARCHITECTURE:94](../docs/ARCHITECTURE.md#L94); [TESTING:20–22](../docs/TESTING.md#L20-L22); [RESEARCH:51–59](../docs/RESEARCH.md#L51-L59), [116](../docs/RESEARCH.md#L116).
- **Invariant:** Record-authoritative, replay-safe delivery; REC-2.
- **Evidence and impact:** Reconnect before Pi appends can queue the same ID twice; `message_end` precedes append. A crash after append but before response leaves a transcript entry, not proof of action. The existing pre-send test exercises neither window.
- **Acceptance:** Specify a recoverable identity linking each queued input to its persisted entry, deduplication while live, and acknowledgement of persistence distinct from outcome. Test reconnect while queued, death before/after append, and lost ACK. Do not promise exactly-once model or tool execution.

### DR-09 · Reconcile incoming steering and reports while the kernel is down

- **Location:** [ARCHITECTURE:90–96](../docs/ARCHITECTURE.md#L90-L96); [RESEARCH:19–25](../docs/RESEARCH.md#L19-L25).
- **Requirement:** HOST-1, HOST-2, EXE-10; [VISION:27](../docs/VISION.md#L27).
- **Evidence and impact:** The replay probe used durable tagged records, not free-form judgement; killing Pi after `input` lost the steer. The design says the extension tells the kernel and the Agent reports before idle. It does not say what survives an outage or whether an outcome can advance before material changes are reconciled.
- **Acceptance:** Specify journal/replay or an explicit undelivered result for typed steering and outcomes. Test an offline kernel, lost report ACK and interrupted steer; distinguish typed input, applied change and approved amendment without forwarding the Conversation.

### DR-10 · Old live extensions need a compatibility contract

- **Location:** [ADR 0001:16](../docs/adr/0001-deterministic-kernel.md#L16); [ADR 0002:17](../docs/adr/0002-interactive-pi-in-rex-blocks.md#L17); [TESTING:10–11](../docs/TESTING.md#L10-L11).
- **Requirement:** HOST-2, GOV-1.
- **Evidence and impact:** A versioned protocol and same-version fixtures on Node/Bun do not specify supported old peers or how pending commands and acknowledgements survive a schema change. An Agent may keep its PID but lose reporting, authority checks, or Tasks on reconnect.
- **Acceptance:** Specify supported peer versions, reconnect identity and replay semantics, and how incompatible upgrades are blocked before replacing the kernel. Upgrade with a real older extension mid-Task and with in-flight traffic; verify unchanged PID, working commands and no replayed effects.

### DR-11 · Fence relaunches and restore the effective launch restrictions

- **Location:** [ARCHITECTURE:68](../docs/ARCHITECTURE.md#L68), [125–127](../docs/ARCHITECTURE.md#L125-L127); [RESEARCH:9](../docs/RESEARCH.md#L9), [29–42](../docs/RESEARCH.md#L29-L42), [63–68](../docs/RESEARCH.md#L63-L68), [96](../docs/RESEARCH.md#L96).
- **Requirement:** HOST-2, HOST-3, REC-1; one live writer per Conversation.
- **Evidence and impact:** Rex creation deduplication is brief, restored blocks can be shells, and two Pi writers diverged in the probe. A lost create reply or missing restore state is not proof of process death. Rebuilding from current Role files also need not reproduce the original restrictions.
- **Acceptance:** Reconcile a stable, fenced launch identity; verify death before replacement and the recovered Conversation, Workspace and effective restrictions before instruction delivery. Test lost create replies past the dedup window, no restored block, abrupt Rex loss and Role edits between launches.

### DR-12 · Separate quiescence from a pause, cancel or Plan amendment request

- **Location:** [ARCHITECTURE:59–64](../docs/ARCHITECTURE.md#L59-L64), [87–96](../docs/ARCHITECTURE.md#L87-L96); [ADR 0012:3](../docs/adr/0012-plan-names-roles-kernel-dispatches.md#L3); [RESEARCH:53–70](../docs/RESEARCH.md#L53-L70).
- **Requirement:** EXE-1, EXE-8, EXE-9, REC-6; [VISION:45](../docs/VISION.md#L45).
- **Evidence and impact:** Pause is an overlay and cancellation is steered after current tools. Even abort acknowledgements precede termination. A reassigned Task can still have an old writer; its late success can unblock dependents. Paused work can keep running despite the recovery exclusion.
- **Acceptance:** Define attempt invalidation, confirmed stop/quiescence, late-result rejection, and hierarchical pause/cancel rules. Test active shell work, stale completions, and restart during pause; retain and report external effects without replaying them.

### DR-13 · Define what counts as a stall or a user wait

- **Location:** [ADR 0016:5–10](../docs/adr/0016-recovery-ladder.md#L5-L10); [RESEARCH:11](../docs/RESEARCH.md#L11), [51–53](../docs/RESEARCH.md#L51-L53).
- **Requirement:** REC-3–REC-5, ATT-1, ATT-2.
- **Evidence and impact:** Rex status has no heartbeat; Pi's dialog event covers a UI prompt, not all login waits or quiet long-running commands. Silence can be misclassified as a stall, or a live process can remain stuck indefinitely.
- **Acceptance:** Define observable progress, recognised login/user waits, and the fallback for unknown status. Test quiet healthy work, an actual hang, a login wait and an extension dialog. Nudge/restart at most as specified, and preserve the retry count across outages.

### DR-14 · Keep Chief reachable while attention is pending

- **Location:** [ARCHITECTURE:68–76](../docs/ARCHITECTURE.md#L68-L76), [129–131](../docs/ARCHITECTURE.md#L129-L131); [WALKTHROUGH:24](../docs/WALKTHROUGH.md#L24); [RESEARCH:13](../docs/RESEARCH.md#L13).
- **Requirement:** ATT-1–ATT-3, CHF-1, CHF-2, PLAT-5; Chief remains available ([VISION:11](../docs/VISION.md#L11)).
- **Evidence and impact:** All Agents launch hidden and stop when idle; every attention trigger opens a dialog. There may be no Chief pane to report in, and a modal readiness prompt blocks the example's question and requested revision before acceptance. The phone probe verified pane state, not a notification.
- **Acceptance:** Define Chief's always-reachable pane and replacement behaviour. Show pending attention without blocking conversation; allow an explicitly invoked approval prompt that survives or is reissued after restart. Test two simultaneous triggers and the Walkthrough on Rex mobile.

### DR-15 · Define the Milestone cut and what may dispatch during verification

- **Location:** [GLOSSARY:21–26](../docs/GLOSSARY.md#L21-L26); [ARCHITECTURE:102–105](../docs/ARCHITECTURE.md#L102-L105); [ADR 0013:17](../docs/adr/0013-gates-run-at-milestones.md#L17).
- **Requirement:** EXE-8, EXE-9, GATE-2, GATE-3, GATE-9.
- **Evidence and impact:** Dispatch tests Task dependencies, but “Task 5 done” is not a barrier in a DAG. The kernel stops dispatching at the Milestone yet must dispatch verdict and fix Tasks. Already-running Tasks may complete while evidence is gathered; unrestricted Plan amendments could reset the round count.
- **Acceptance:** Define Milestone membership and eligible work per state, including in-flight results, verdicts and fixes. Test a later dependency-free Task, a late completion, and repeated fixes after an amendment without resetting the Milestone's Limit.

### DR-16 · Isolate reused Workspaces across Tasks and repositories

- **Location:** [ARCHITECTURE:68–76](../docs/ARCHITECTURE.md#L68-L76), [110–112](../docs/ARCHITECTURE.md#L110-L112); [ADR 0010:3](../docs/adr/0010-own-workspace-per-agent-one-branch-per-operation.md#L3).
- **Requirement:** EXE-1, EXE-5, EXE-6, GATE-4.
- **Evidence and impact:** Every Task starts at the latest Operation head, but an Agent retains its Workspace and can be picked just for matching Role. Uncommitted or ignored files from the last Task can influence the next. A single Workspace cannot represent a second repository, and one SHA cannot describe a cross-repository Gate.
- **Acceptance:** Specify Task-to-repository binding, safe Workspace reuse without discarding changes, and per-repository Gate evidence (or an explicit revision set for cross-repository Gates). Test same-Role Tasks in different repositories and dirty Workspace reuse.

### DR-17 · Conformance must test the actual sandbox runtime and its worktree policy

- **Location:** [ARCHITECTURE:112–123](../docs/ARCHITECTURE.md#L112-L123); [ADR 0011:14–17](../docs/adr/0011-workspaces-are-worktrees-of-teg-owned-checkouts.md#L14-L17).
- **Requirement:** ISO-1–ISO-6, HOST-3, PLAT-2.
- **Evidence and impact:** [RESEARCH:108–110](../docs/RESEARCH.md#L108-L110) distinguishes native Bubblewrap from the library: denying all worktree entries denies one's own; denying existing peers allows worktree creation. The [runtime source](https://github.com/anthropic-experimental/sandbox-runtime/blob/v0.0.84/src/sandbox/sandbox-manager.ts) confirms filesystem policies do not update in running sandboxes, so a launch-time list does not protect later peers.
- **Acceptance:** Pin a known runtime/profile; fail closed if unavailable. Prove permitted Git and prohibited cross-Agent writes with staggered launches on both platforms. Keep worktree creation kernel-only where possible; otherwise bound and safely reconcile unauthorised worktrees.

### DR-18 · Resolve write-scope exceptions explicitly

- **Location:** [ARCHITECTURE:114–131](../docs/ARCHITECTURE.md#L114-L131); [REQUIREMENTS:31](../docs/REQUIREMENTS.md#L31), [63](../docs/REQUIREMENTS.md#L63), [161](../docs/REQUIREMENTS.md#L161).
- **Requirement:** ISO-1, ISO-5, EXE-5, CHF-3.
- **Evidence and impact:** ISO-1 admits only the Workspace and its Git storage; the design grants a writable private home. EXE-5 says every working Agent has a worktree; Chief explicitly has none but still needs to persist its Conversation. There is no conforming file layout as stated for Chief.
- **Acceptance:** Bound the private writable session/runtime area and state which Roles get a repository Workspace. Test Chief persistence without repository writes and prevent Agents sharing private state.

### DR-19 · Qualify browser-based Roles on macOS rather than assuming parity

- **Location:** [ARCHITECTURE:123](../docs/ARCHITECTURE.md#L123); [ADR 0007:14](../docs/adr/0007-whole-agent-in-the-sandbox.md#L14); [WALKTHROUGH:11–12](../docs/WALKTHROUGH.md#L11-L12), [21](../docs/WALKTHROUGH.md#L21).
- **Requirement:** PLAT-2, ISO-1–ISO-5; frontend verification scenario.
- **Evidence and impact:** [RESEARCH:86–94](../docs/RESEARCH.md#L86-L94) rendered on Linux only without Chromium's inner sandbox; Chrome did not start on macOS even with that flag. Starting Pi with `allowPty` does not prove a browser QA Role can run.
- **Acceptance:** Prove a representative browser Gate under the final profile on each supported platform, or explicitly mark browser Roles unavailable where unverified and block affected Operations instead of silently omitting QA.

### DR-20 · Attribute forge evidence to the exact candidate and policy

- **Location:** [ARCHITECTURE:105–106](../docs/ARCHITECTURE.md#L105-L106); [ADR 0014:9](../docs/adr/0014-gate-evidence-bound-to-a-commit.md#L9); [RESEARCH:112](../docs/RESEARCH.md#L112), [126](../docs/RESEARCH.md#L126).
- **Requirement:** GATE-4, GATE-7, GATE-8, DLV-4.
- **Evidence and impact:** GitLab can hide pipeline data and merged-results CI tests a synthetic SHA. A literal SHA match rejects valid evidence; reading an MR's latest green status can accept stale evidence after a push. Neither proves all required downstream checks passed.
- **Acceptance:** Each adapter binds required checks to the candidate revision and verifies synthetic-commit provenance where applicable. Missing visibility, pending checks, and stale successes must not pass; test those cases and delayed CI events after a fix.

### DR-21 · Reconcile unknown forge writes by a stable delivery identity

- **Location:** [ARCHITECTURE:105](../docs/ARCHITECTURE.md#L105), [127](../docs/ARCHITECTURE.md#L127); [ADR 0015:15](../docs/adr/0015-kernel-delivers.md#L15); [TESTING:23–32](../docs/TESTING.md#L23-L32).
- **Requirement:** DLV-1, DLV-3, REC-2.
- **Evidence and impact:** “Finds the existing merge request” names no persistent identity or response to an ambiguous lookup. A create can succeed before timeout but not yet appear in a lookup; blindly retrying can duplicate it. A restart can also see a different remote head than the one the kernel intended to push.
- **Acceptance:** Specify adapter lookup identity, push preconditions and fail-closed handling of indeterminate writes. Test an ambiguous create plus delayed visibility on each forge; recover without a second MR or overwriting an unexpected remote head.

### DR-22 · Route mirrors and local or standalone delivery explicitly

- **Location:** [ARCHITECTURE:86](../docs/ARCHITECTURE.md#L86), [100–110](../docs/ARCHITECTURE.md#L100-L110); [REQUIREMENTS:12](../docs/REQUIREMENTS.md#L12), [49](../docs/REQUIREMENTS.md#L49), [150](../docs/REQUIREMENTS.md#L150); [WALKTHROUGH:29](../docs/WALKTHROUGH.md#L27-L29).
- **Requirement:** PLAT-4, GOV-4, DLV-1; v1 local-branch delivery.
- **Evidence and impact:** The design unconditionally fetches from a forge and delivers an Operation via MR; the standalone example only creates a Task. Neither path says who identifies a mirror, selects local delivery, or records a standalone result as ready without inventing an Operation.
- **Acceptance:** Define explicit delivery eligibility and readiness for mirror, local branch, and standalone work. Prove an MR is never created against a mirror, including on recovery.

### DR-23 · Enforce Limits across relaunch, concurrency and kernel downtime

- **Location:** [ARCHITECTURE:62–74](../docs/ARCHITECTURE.md#L62-L74), [125–127](../docs/ARCHITECTURE.md#L125-L127); [RESEARCH:74](../docs/RESEARCH.md#L74).
- **Requirement:** LIM-1–LIM-3, REC-4, EXE-2, HOST-2.
- **Evidence and impact:** Pi usage is per Conversation, not a shared Operation cap. Multiple Agents, automatic retries, and Agents still running during a kernel outage can exceed a token or time Limit if accounting happens on reconnect. No cost-estimate or stop contract is specified.
- **Acceptance:** Define durable accounting, when attempts and tokens are charged, pre-request control or explicitly bounded overshoot, and what continues offline. Test concurrent exhaustion, a restart at the Limit and a visible non-enforced money estimate.

### DR-24 · Enforce no compaction during a Task

- **Location:** [ARCHITECTURE:72–75](../docs/ARCHITECTURE.md#L72-L75); [ADR 0009:15–16](../docs/adr/0009-agents-reused-and-rotated.md#L14-L16); [RESEARCH:53–59](../docs/RESEARCH.md#L53-L59).
- **Requirement:** EXE-3, EXE-4.
- **Evidence and impact:** Refusing the next assignment cannot stop compaction during a long Task or a resumed follow-up. Pi's [compaction hook](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/docs/extensions.md#session_before_compact--session_compact) distinguishes manual, threshold and overflow compaction; the design provides no overflow outcome when compaction is forbidden.
- **Acceptance:** Test all three paths with a real active Task, including a resumed one. Retain the Conversation and specify bounded failure/reassignment if the Task cannot continue within context.

### DR-25 · Persist the authorised model combination and prove preflight

- **Location:** [ARCHITECTURE:36](../docs/ARCHITECTURE.md#L36), [68](../docs/ARCHITECTURE.md#L68); [ADR 0019:3–14](../docs/adr/0019-role-model-is-pinned.md#L3-L14); [RESEARCH:74](../docs/RESEARCH.md#L74).
- **Requirement:** MOD-1–MOD-3, HOST-3.
- **Evidence and impact:** Launch picks the first combination and checks the “model”; the ADR also allows failover and a user override. Pi can fall back or clamp reasoning effort. Checking a model ID does not verify provider and effort; relaunch can discard an authorised override or restart an exhausted provider loop.
- **Acceptance:** Persist the effective authorised tuple and failover position. Demonstrate that no disallowed request leaves Pi on restore, retry or interactive model change, and that `teg` overrides survive relaunch within Role policy.

### DR-26 · Reconcile asset ownership before removal

- **Location:** [ARCHITECTURE:62–76](../docs/ARCHITECTURE.md#L62-L76), [112–127](../docs/ARCHITECTURE.md#L112-L127); [ADR 0011:16–17](../docs/adr/0011-workspaces-are-worktrees-of-teg-owned-checkouts.md#L16-L17).
- **Requirement:** ISO-6, REC-6; preserve user changes and uncertain assets ([VISION:35, 45](../docs/VISION.md#L35-L45)).
- **Evidence and impact:** The design removes unrecorded worktrees but Git creation can succeed before the Record write. “Everything committed” is also not proof of ownership or reachability after branch removal. [RESEARCH:102](../docs/RESEARCH.md#L102) observed unforced removal deleting ignored files.
- **Acceptance:** Reconcile durable creation intent, actual contents and retained deliverable refs before deleting. Test lost creation acknowledgement and cancellation with ignored user files, unpublished commits and a paused sibling; report retained assets.

### DR-27 · Make suppression, erasure and archive expiry part of the recall path

- **Location:** [ARCHITECTURE:76](../docs/ARCHITECTURE.md#L76), [135](../docs/ARCHITECTURE.md#L135); [ADR 0018:3–17](../docs/adr/0018-memory-is-markdown-files.md#L3-L17); [RESEARCH:125](../docs/RESEARCH.md#L125).
- **Requirement:** MEM-3–MEM-7.
- **Evidence and impact:** Ripgrep searches files that include suppressed Memory; the listed statuses are only confirmed/provisional. Chief may retain a stale excerpt after a manual edit or erasure. Archiving is specified, but expiry and exclusion from recall are not assigned an enforcement path.
- **Acceptance:** Define suppression and fresh reads, the scope of erasure versus already-shown Conversation text, the source-record deletion offer, and archive expiry. Test fresh and live Chief recall after edit/deletion, and after the configured retention deadline.

### DR-28 · Prove the documented runtime configuration through the supported entry point

- **Location:** [ARCHITECTURE:123](../docs/ARCHITECTURE.md#L123); [RESEARCH:82–90](../docs/RESEARCH.md#L82-L90), [124](../docs/RESEARCH.md#L124).
- **Requirement:** PLAT-2, ISO-3–ISO-5, HOST-3.
- **Evidence and impact:** Discovery omitted `network.allowedDomains`, not necessarily the entire `network` object. The v0.0.84 [schema](https://github.com/anthropic-experimental/sandbox-runtime/blob/v0.0.84/src/sandbox/sandbox-config.ts) requires `network` and puts Unix-socket options inside it. The proposed profile cannot simply be passed to the typed initialiser; supplying an empty allowlist instead disables provider access.
- **Acceptance:** Pin and demonstrate the exact library entry point/configuration with a launch and relaunch, Role-scoped provider authentication and remote MCP where granted, without using the user's profile or relaxing isolation.

### DR-29 · Bind live Pi to the Conversation authorised by the Record

- **Location:** [ARCHITECTURE:51](../docs/ARCHITECTURE.md#L51), [68–94](../docs/ARCHITECTURE.md#L68-L94); [ADR 0002:3](../docs/adr/0002-interactive-pi-in-rex-blocks.md#L3).
- **Requirement:** HOST-3, CHF-1, CHF-2; Conversation-based deduplication.
- **Evidence and impact:** Pi's [extension lifecycle](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/docs/extensions.md#lifecycle-overview) documents runtime replacement for `/new`, `/resume`, `/fork` and `/reload`, and active branch changes through `/tree`. Launch pins the initial ID only. A surviving Agent could reconnect under the same socket with a different Conversation or branch and lose its delivery history or Chief brief.
- **Acceptance:** Restrict or reconcile these paths while preserving the launch identity and applicable restrictions. Verify that a switch cannot create a second active Chief Conversation or attach stale work to another Task.

### DR-30 · Define what makes a Goal ready and what makes it open again

- **Location:** [ARCHITECTURE:55–62](../docs/ARCHITECTURE.md#L55-L62), [100–106](../docs/ARCHITECTURE.md#L100-L106); [WALKTHROUGH:24](../docs/WALKTHROUGH.md#L24); [VISION:33](../docs/VISION.md#L33).
- **Requirement:** GOV-1, GATE-8; a Goal is ready when its agreed criteria are met.
- **Evidence and impact:** The Operation flow marks the whole Goal ready as soon as its delivered commit passes. No rule aggregates remaining work or invalidates readiness when Chief agrees a follow-up before acceptance. A ready indication can survive while the requested revision is unverified.
- **Acceptance:** Define readiness against current Goal criteria and all contributing work, or explicitly constrain Goal cardinality. Test reopening a ready Goal for the button change and withholding readiness until that revision qualifies.

### DR-31 · Specify the sandbox for kernel-run command Gates

- **Location:** [ARCHITECTURE:33–38](../docs/ARCHITECTURE.md#L33-L38), [104–123](../docs/ARCHITECTURE.md#L104-L123); [ADR 0014:8](../docs/adr/0014-gate-evidence-bound-to-a-commit.md#L8).
- **Requirement:** GATE-4, GATE-6; DLV-2's forge credential boundary.
- **Evidence and impact:** The kernel runs outside the sandbox with forge access; the only concrete launch profile is for an Agent. No command Gate profile or clean input rule is stated. Repository code such as `npm test` could inherit kernel credentials or read mutable inputs, invalidating the evidence.
- **Acceptance:** Pin a clean candidate snapshot, restricted environment and write scope for command Gates. Test that the Gate sees the requested commit, cannot access kernel credentials, and cannot change the authorised result.

## Minor

### DR-32 · State the v1 boundaries where the documents disagree

- **Location:** [VISION:13–33](../docs/VISION.md#L13-L33); [REQUIREMENTS:60](../docs/REQUIREMENTS.md#L60), [146–151](../docs/REQUIREMENTS.md#L146-L151); [ARCHITECTURE:70–76](../docs/ARCHITECTURE.md#L70-L76).
- **Invariant:** One agreed v1 contract; CHF-3 and ADR 0005 already show how to record an explicit narrowing.
- **Evidence and impact:** Vision describes staffing minima, supporting delegation, delivery through deployment and optional automated acceptance. Requirements exclude the last three, and dispatch implements only maxima. Readers cannot tell whether a minimum is a required floor or a later ambition.
- **Acceptance:** Explicitly mark the deferred Vision behaviours and resolve staffing minima; if a minimum is in v1, require an observable dispatch contract for it.

### DR-33 · Define Supervisor independently of dispatch

- **Location:** [GLOSSARY:69–70](../docs/GLOSSARY.md#L69-L70); [ARCHITECTURE:90–102](../docs/ARCHITECTURE.md#L90-L102); [ADR 0012:3](../docs/adr/0012-plan-names-roles-kernel-dispatches.md#L3).
- **Requirement:** EXE-10, REC-4.
- **Evidence and impact:** The Glossary defines the Supervisor as the Agent that assigned the Task; the deterministic kernel assigns it and is not an Agent. Routing a terminal failure is ambiguous for standalone Tasks and Tasks reassigned by the kernel.
- **Acceptance:** Define and retain the reporting relationship when a Task is created or reassigned; verify that Operation and standalone outcomes go to the right Supervisor after a restart.

## Suggestions: mechanisms without a requirement

### DR-34 · Do not depend on mutating Rex's resume token without evidence

- **Location:** [ARCHITECTURE:68](../docs/ARCHITECTURE.md#L68); [ADR 0002:12](../docs/adr/0002-interactive-pi-in-rex-blocks.md#L12); [RESEARCH:36–42](../docs/RESEARCH.md#L36-L42), [84–90](../docs/RESEARCH.md#L84-L90).
- **Invariant:** HOST-3 requires sandboxed relaunch, not token manipulation.
- **Evidence and impact:** Both runtime probes already produced no resume record. Depending on an additional Rex environment convention adds a second launch compatibility condition without demonstrated benefit.
- **Acceptance:** Require an end-to-end assertion that the supported launcher never resumes Pi unsandboxed. Keep token stripping only if that test demonstrates it is needed.

### DR-35 · Defer dependency-affinity scheduling

- **Location:** [ADR 0012:3](../docs/adr/0012-plan-names-roles-kernel-dispatches.md#L3); [ARCHITECTURE:72–75](../docs/ARCHITECTURE.md#L70-L75).
- **Invariant:** EXE-8 requires any free eligible Agent; EXE-3 and EXE-4 govern rotation and stopping.
- **Evidence and impact:** Preferring the Agent that finished a dependency adds historical assignment lookups and a tie-break to the finish/stop path. It cannot provide affinity when that Agent has rotated or stopped; Role-based reuse already preserves context when available.
- **Acceptance:** Use a free eligible Agent without an affinity guarantee unless a measured workflow justifies the extra scheduling rule.
