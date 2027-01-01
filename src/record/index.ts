import { DatabaseSync } from "node:sqlite";
import type {
  AttemptFailure, CheckoutError, CIResultRef, CopyRejection, ForgeGateFailure, ForgeGateWaiver, JournalReport, LaunchIdentity, LaunchSpec, MilestoneGateWaiver, ReportOutcome, ReportVerdict, SandboxProbeResult, Status,
  Notice, OperationDefinition, OperationMessage, OperationStarted, Plan, TaskMessage, TaskState,
} from "../protocol/index.ts";
import { initial } from "./migrations/001-initial.ts";
import { workspaces } from "./migrations/002-workspaces.ts";
import { sandboxProbes } from "./migrations/003-sandbox-probes.ts";
import { modelTokens } from "./migrations/004-model-tokens.ts";
import { taskMessages } from "./migrations/005-task-messages.ts";
import { taskOutcomes } from "./migrations/006-task-outcomes.ts";
import { reportJournal } from "./migrations/007-report-journal.ts";
import { rexSessionLabel } from "./migrations/008-rex-session-label.ts";
import { checkoutFailures } from "./migrations/009-checkout-failures.ts";
import { cancelledDelivery } from "./migrations/010-cancelled-delivery.ts";
import { taskStates } from "./migrations/011-task-states.ts";
import { taskLaunchFailures } from "./migrations/012-task-launch-failures.ts";
import { goals } from "./migrations/013-goals.ts";
import { taskBase } from "./migrations/014-task-base.ts";
import { goalAcceptance } from "./migrations/015-goal-acceptance.ts";
import { reportGoal } from "./migrations/016-report-goal.ts";
import { notices } from "./migrations/017-notices.ts";
import { sendBack } from "./migrations/018-send-back.ts";
import { commitPolicy } from "./migrations/019-commit-policy.ts";
import { forgeDelivery } from "./migrations/020-forge-delivery.ts";
import { pullRequests } from "./migrations/021-pull-requests.ts";
import { forgeGate } from "./migrations/022-forge-gate.ts";
import { ciReads } from "./migrations/023-ci-reads.ts";
import { forgeLogs } from "./migrations/024-forge-logs.ts";
import { ciReruns } from "./migrations/025-ci-reruns.ts";
import { forgeGateWaivers } from "./migrations/026-forge-gate-waivers.ts";
import { branchDeliveryFailures } from "./migrations/027-branch-delivery-failures.ts";
import { workRepositories } from "./migrations/028-work-repositories.ts";
import { agentStops } from "./migrations/029-agent-stops.ts";
import { workDelivery } from "./migrations/030-work-delivery.ts";
import { settledAttemptFailures } from "./migrations/031-settled-attempt-failures.ts";
import { operations } from "./migrations/032-operations.ts";
import { planningTasks } from "./migrations/033-planning-tasks.ts";
import { plans } from "./migrations/034-plans.ts";
import { acceptPlans } from "./migrations/035-accept-plans.ts";
import { planExecution } from "./migrations/036-plan-execution.ts";
import { planAmendments } from "./migrations/037-plan-amendments.ts";
import { commandGates } from "./migrations/038-command-gates.ts";
import { gateRepeats } from "./migrations/039-gate-repeats.ts";
import { verdictGates } from "./migrations/040-verdict-gates.ts";
import { reviewCycleLimits } from "./migrations/041-review-cycle-limits.ts";
import { closedPullRequests } from "./migrations/044-closed-pull-requests.ts";
import { ciReviewCycleStops } from "./migrations/045-ci-review-cycle-stops.ts";
import { interruptedAttempts } from "./migrations/046-interrupted-attempts.ts";
import { operationOutcomes } from "./migrations/043-operation-outcomes.ts";
import { milestoneGateWaivers } from "./migrations/042-milestone-gate-waivers.ts";

export type ModelProvider = "openai-codex" | "github-copilot";
export type ModelTokenResult = { expires: number } | { error: string };
export type ModelTokenEffect = { kind: "model-token"; id: string; provider: ModelProvider;
  targets: LaunchIdentity[]; blockEffectId: string | null };

export type RoleKind = Status["agents"][number]["roleKind"];
export type Agent = LaunchIdentity & {
  role: string;
  roleKind: RoleKind;
  operationId?: string;
  provider: ModelProvider;
  modelExpires: number | null;
  state: "starting" | "idle" | "working" | "stopped" | "retired";
  spec: LaunchSpec;
  blockId: string | null;
};
export type CreateBlockEffect = LaunchIdentity & { kind: "create-block"; id: string; sessionLabel: string };
type Effect = CreateBlockEffect & { blockId: string | null };
export type GitIdentity = { name: string; email: string };
// Checkouts prepared before commit policy was introduced have no recorded identity.
export type Checkout = { repository: string; gitDir: string; userCheckout?: string; identity?: GitIdentity };
type PreparedCheckout = Checkout & { baseBranch: string; startCommit: string; identity: GitIdentity };
export type CheckoutResult = PreparedCheckout | { error: CheckoutError };
export type Workspace = { path: string; gitDir: string; branch: string };
export type Task = {
  id: string; role: string; instructions: string; attemptId: string | null; state: TaskState;
  operationId?: string; workRepositoryId?: number; planning?: true;
  planTask?: { key: string; milestone: number; dependencies: string[] };
};
type WorkRepository = {
  id: number; state: TaskState | null; branch: string | null; repository: string | null; source: string;
  baseBranch: string | null; startCommit: string | null; resultCommit: string | null;
  checkout: Checkout | null; deliveryKind: "local" | "github";
};
type OutcomeReport = Omit<ReportOutcome, "attemptId">;
export type CommitMetadata = { author: GitIdentity; committer: GitIdentity; message: string };
export type CopyCommitResult = { status: "accepted"; commits: readonly CommitMetadata[] } |
  { status: Exclude<CopyRejection, "invalid-commit-identity" | "invalid-commit-message"> };
type Assignment = { id: string; taskId: string; agentId: string };
export type Attempt = Assignment & { reported: OutcomeReport | null; outcome: OutcomeReport["result"] | CopyRejection | null;
  failureReason: AttemptFailure | null };
type AgentMessage = TaskMessage | Notice | OperationMessage;
export type AgentFile = { name: string; text: string };
export type ForgeMessageFiles = { failureId: string; logs: { name: string; jobId: number }[]; report?: { name: string; text: string } };
export type SendMessageEffect = { kind: "send-message"; id: string; agentId: string | null; message: AgentMessage;
  forgeFiles?: ForgeMessageFiles; attachment?: AgentFile; attachments?: AgentFile[] };
// Effects from Records predating Goals lack the resolved repository.
export type FetchCheckoutEffect = { kind: "fetch-checkout"; id: string } & (
  { taskId: string; source: string; repository?: string } | { workRepositoryId: number; addToOperation?: string });
export type CreateWorkspaceEffect = Workspace & {
  kind: "create-workspace"; id: string; taskId: string; agentId: string; repository: string;
  commit: string; launchNumber: number; identity?: GitIdentity;
};
type CopyCommitEffect = {
  kind: "copy-commit"; id: string; taskId: string; attemptId: string; repository: string;
  gitDir: string; commit: string; base: string;
};
export type BranchDelivery = { branch: string; gitDir: string; commit: string };
type DeliverBranchEffect = BranchDelivery & { kind: "deliver-branch"; id: string; workRepositoryId: number; repository: string };
type RemoveWorkspaceEffect = Workspace & { kind: "remove-workspace"; id: string; goalId: string; agentId: string };
export type WorkspaceRemoval = { removed: true } | { removed: false; changes: string[] };
export type WorkspaceMove = { moved: true } | { moved: false; changes: string[] };
type MoveWorkspaceEffect = Workspace & LaunchIdentity & {
  kind: "move-workspace"; id: string; taskId: string; repository: string; commit: string; planVersion?: number;
};
export type PushBranch = { repository: string; branch: string; commit: string; lastPushed: string | null };
export type PushResult = { status: "pushed" | "remote-branch-changed" | "push-failed" };
type PushEffect = PushBranch & { kind: "push-branch"; id: string; workRepositoryId: number; after: string | null;
  pullRequest?: { title: string; body: string } };
type GitEffect = FetchCheckoutEffect | CreateWorkspaceEffect | MoveWorkspaceEffect | CopyCommitEffect | DeliverBranchEffect | PushEffect | RemoveWorkspaceEffect;
type GitResult = Workspace | CheckoutResult | { status: "accepted" | CopyRejection } | BranchDelivery | { superseded: true } | WorkspaceRemoval | WorkspaceMove | PushResult;
export type PullRequestDelivery = { kind: "deliver-pull-request"; id: string; workRepositoryId: number; repository: string;
  branch: string; baseBranch: string; commit: string; title: string; body: string;
  /** The pull request number, once an earlier delivery has recorded it. */
  recorded?: number };
export type PullRequestRef = { number: number; nodeId: string; url: string };
export type PullRequestResult = PullRequestRef | { error: string; closed?: true; superseded?: true };
export type DraftResult = { draft: boolean } | { error: string; closed?: true };
export type FetchForgeLogs = { kind: "fetch-forge-logs"; id: string; workRepositoryId: number; repository: string;
  pullRequest: PullRequestRef; reason: ForgeGateFailure["reason"]; timeoutMs?: number; jobIds: number[];
  results: (CIResultRef & { conclusion: string; description?: string; failingJobs?: readonly { id: number; name: string }[] })[] };
export type ForgeLogTails = Record<number, string | null>;
type PullRequestStage = "waiting" | "mark-ready" | "ready" | "return-to-draft" | "draft";
export type WorkflowRun = { id: number; attempt: number };
export type RerunResult = { started: true } | { error: string };
type ForgeGate = { state: "waiting" } | { state: "passed"; results: CIResultRef[] } | { state: "waived"; waiver: ForgeGateWaiver } |
  ({ replacedRuns?: WorkflowRun[] } & ({ state: "pending"; previousPass?: CIResultRef[] } |
    { state: "failed"; failure: ForgeGateFailure; failedRuns?: WorkflowRun[] }));
type ForgeRerun = { state: "requested"; rerunId: string; runs: WorkflowRun[] } |
  { state: "started"; at: number; error?: string } | { state: "refused"; error: string };
type StopPhase = "closing" | "disconnecting" | "stopped";
type Retirement = { agentId: string; goalId: string; blockClosed: 0 | 1; finished: 0 | 1 };
type Goal = { id: string; taskId: string | null; title: string; state: Status["goals"][number]["state"] };
type OperationStatus = NonNullable<Status["operations"]>[number];
type Milestone = NonNullable<OperationStatus["milestones"]>[number];
type GateRound = NonNullable<Milestone["round"]>;
type ReviewCycleStopCause = NonNullable<Milestone["reviewCycleStop"]>["cause"];
export type CommandGateEffect = { kind: "run-command-gate"; id: string; operationId: string; position: number; round: number;
  gate: string; repository: string; commit: string; command: string; timeoutMs: number };
export type CommandGateResult = ({ exitCode: number } | { timedOut: true }) & { tail: string };
type CommandGateEvidence = { at: number; result: CommandGateResult };
export type VerdictResult = Omit<ReportVerdict, "attemptId"> | { reason: string };
type VerdictTask = { taskId: string; operationId: string; position: number; round: number; gate: string;
  evidence: { at: number; result: VerdictResult } | null };
type Operation = Pick<OperationStatus, "id" | "goalId" | "directorId" | "state" | "nonApplicableGates"> & {
  definition: OperationDefinition; instructions: string; gateRepositories: Record<string, string>;
};
type Event = { at: number } & (
  | (LaunchIdentity & { kind: "agent-launch" | "block-created" | "agent-idle" | "agent-working" |
    "agent-settled" | "agent-stop-requested" | "agent-stop-block-closed" | "agent-stopped" })
  | { kind: "task-created" | "goal-created" | "checkout-fetched"; taskId: string }
  | { kind: "goal-ready" | "goal-accepted" | "operation-started" | "gate-round-started" | "command-gate-finished" | "gate-round-finished"; goalId: string }
  | { kind: "operation-escalated" | "plan-amended"; goalId: string; agentId: string }
  | { kind: "checkout-fetched"; workRepositoryId: number }
  | ({ kind: "checkout-failed"; error: CheckoutError } & ({ taskId: string } | { workRepositoryId: number }))
  | { kind: "branch-pushed" | "pull-request-delivered" | "forge-gate-waiting" |
    "forge-gate-pending" | "forge-gate-passed" | "forge-gate-failed" | "forge-gate-waived" | "pull-request-ready" | "pull-request-drafted"; workRepositoryId: number }
  | { kind: "branch-push-failed"; workRepositoryId: number; error: "remote-branch-changed" | "push-failed" }
  | { kind: "pull-request-failed" | "branch-delivery-failed"; workRepositoryId: number; error: string }
  | { kind: "task-launch-failed"; taskId: string; agentId: string; error: "model-login-failed" }
  | { kind: "attempt-failed"; taskId: string; agentId: string; error: AttemptFailure }
  | { kind: "workspace-requested" | "workspace-created" | "task-assigned" | "task-sent-back" |
    "outcome-reported" | "outcome-accepted" | "outcome-rejected"; taskId: string; agentId: string }
  | { kind: "agent-block-closed" | "agent-retired" | "workspace-kept" | "workspace-removed"; goalId: string; agentId: string }
  | (LaunchIdentity & { kind: "message-send-requested" | "message-sent" | "message-acknowledged"; messageId: string })
  | { kind: "sandbox-probe-requested" | "sandbox-probe-finished"; probeId: string }
  | { kind: "model-token-requested" | "model-token-issued"; modelEffectId: string }
  | { kind: "model-token-failed"; modelEffectId: string; error: string }
);
type RecordedEvent = { kind: Event["kind"]; at: number; taskId?: string; workRepositoryId?: number; goalId?: string;
  agentId?: string; launchNumber?: number; probeId?: string; modelEffectId?: string; messageId?: string; error?: string };

export function openRecord(path: string) {
  const db = new DatabaseSync(path);
  function transaction<T extends { ok: boolean }>(run: (tx: Tx) => T): T {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = run(tx);
      db.exec(result.ok ? "COMMIT" : "ROLLBACK");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  const assigned = `EXISTS (SELECT 1 FROM tasks t JOIN attempts a ON a.id = t.attempt_id WHERE a.agent_id = agents.id AND t.state = 'assigned')`;
  const failedLaunch = `EXISTS (SELECT 1 FROM effects b JOIN model_effects m ON m.block_effect_id = b.id
    WHERE b.agent_id = agents.id AND b.launch_number = agents.launch_number
    AND b.block_id IS NULL AND json_extract(m.result, '$.error') IS NOT NULL)`;
  const retirementColumns = "agent_id AS agentId, goal_id AS goalId, block_closed AS blockClosed, finished";
  function retirement(agentId: string) {
    return db.prepare(`SELECT ${retirementColumns} FROM retirements WHERE agent_id = ?`).get(agentId) as Retirement | undefined;
  }
  const pendingMessages = `EXISTS (SELECT 1 FROM messages m WHERE m.agent_id = agents.id AND m.cancelled_at IS NULL
    AND (m.requested = 1 OR m.acknowledged_at IS NULL))`;
  function stopPhase(agentId: string) {
    return db.prepare("SELECT stop_phase FROM agents WHERE id = ?").get(agentId)?.stop_phase as StopPhase | null | undefined;
  }
  const agentStatus = `id AS agentId, launch_number AS launchNumber,
    CASE WHEN EXISTS (SELECT 1 FROM retirements r WHERE r.agent_id = agents.id AND r.finished = 1) THEN 'retired'
      WHEN stop_phase = 'stopped' OR ${failedLaunch} THEN 'stopped'
      WHEN state = 'idle' AND ${assigned} THEN 'working' ELSE state END AS state`;
  function agent(id: string): Agent | undefined {
    const row = db.prepare(`SELECT ${agentStatus}, role, role_kind AS roleKind,
      provider, model_expires AS modelExpires, operation_id,
      conversation_id, launch_spec, block_id AS blockId FROM agents WHERE id = ?`).get(id) as
      (Omit<Agent, "spec"> & { conversation_id: string; launch_spec: string; operation_id: string | null }) | undefined;
    if (!row) return;
    const { conversation_id, launch_spec, operation_id, ...agent } = row;
    return { ...agent, ...(operation_id !== null && { operationId: operation_id }),
      spec: { ...JSON.parse(launch_spec) as Omit<LaunchSpec, "sessionId">, sessionId: conversation_id } };
  }
  function task(id: string): Task | undefined {
    const row = db.prepare(`SELECT id, role, instructions, attempt_id AS attemptId, state, operation_id, work_repository_id, planning,
      plan_key, milestone_position, plan_dependencies FROM tasks WHERE id = ?`).get(id) as
      (Omit<Task, "operationId" | "workRepositoryId" | "planning" | "planTask"> & { operation_id: string | null; work_repository_id: number | null; planning: 0 | 1 } &
        ({ plan_key: null; milestone_position: null; plan_dependencies: null } |
          { plan_key: string; milestone_position: number; plan_dependencies: string })) | undefined;
    if (!row) return;
    const { operation_id, work_repository_id, planning, plan_key, milestone_position, plan_dependencies, ...task } = row;
    return { ...task, ...(operation_id !== null && { operationId: operation_id }),
      ...(work_repository_id !== null && { workRepositoryId: work_repository_id }), ...(planning === 1 && { planning: true }),
      ...(plan_key !== null && { planTask: { key: plan_key, milestone: milestone_position, dependencies: JSON.parse(plan_dependencies) as string[] } }) };
  }
  function readWorkRepository(key: "id" | "task_id" | "goal_id", value: number | string): WorkRepository | undefined {
    // For Chief-managed work, the Task's state is the state of the work.
    const row = db.prepare(`SELECT w.id, t.state, w.branch, w.repository, w.source, w.base_branch AS baseBranch,
      w.start_commit AS startCommit, w.result_commit AS resultCommit, w.checkout, w.delivery_kind AS deliveryKind
      FROM work_repositories w LEFT JOIN tasks t ON t.id = w.task_id WHERE w.${key} = ?`).get(value) as
      (Omit<WorkRepository, "checkout" | "repository"> & ({ checkout: null; repository: string | null } |
        { checkout: string; repository: string })) | undefined;
    if (row) return { ...row, checkout: row.checkout === null ? null :
      { ...JSON.parse(row.checkout) as Omit<Checkout, "repository">, repository: row.repository } };
  }
  const workRepository = (taskId: string) => readWorkRepository("task_id", taskId);
  const workRepositoryById = (id: number) => readWorkRepository("id", id);
  const taskWorkRepository = (task: Task) => task.workRepositoryId === undefined
    ? workRepository(task.id) : workRepositoryById(task.workRepositoryId);
  // The Goal closes the Operation. Until then, its first unpassed Milestone determines execution.
  const operationState = `CASE (SELECT state FROM goals WHERE id = o.goal_id)
    WHEN 'ready' THEN 'ready' WHEN 'accepted' THEN 'accepted'
    ELSE CASE WHEN o.state = 'planning' THEN 'planning' ELSE COALESCE(
      (SELECT CASE m.state WHEN 'reached' THEN 'verifying' ELSE 'running' END FROM milestones m
       WHERE m.operation_id = o.id AND m.state <> 'passed' ORDER BY m.position LIMIT 1), 'delivering') END END`;
  function operation(id: string): Operation | undefined {
    const row = db.prepare(`SELECT id, goal_id AS goalId, director_id AS directorId, ${operationState} AS state, definition, instructions,
      non_applicable_gates, gate_repositories FROM operations o WHERE id = ?`).get(id) as
      (Omit<Operation, "definition" | "nonApplicableGates" | "gateRepositories"> &
        { definition: string; non_applicable_gates: string; gate_repositories: string }) | undefined;
    if (row) {
      const { definition, non_applicable_gates, gate_repositories, ...data } = row;
      return { ...data, definition: JSON.parse(definition) as OperationDefinition,
        nonApplicableGates: JSON.parse(non_applicable_gates) as string[], gateRepositories: JSON.parse(gate_repositories) as Record<string, string> };
    }
  }
  function operationWorkRepositories(operationId: string) {
    return (db.prepare(`SELECT w.id, w.address FROM work_repositories w JOIN operations o ON o.goal_id = w.goal_id
      WHERE o.id = ? ORDER BY w.id`).all(operationId) as { id: number; address: string }[])
      .map(({ id, address }) => ({ ...workRepositoryById(id)!, address }));
  }
  function planVersion(operationId: string, version?: number) {
    const row = db.prepare(`SELECT version, attempt_id AS attemptId, plan FROM plans WHERE operation_id = ?
      ${version === undefined ? "ORDER BY version DESC LIMIT 1" : "AND version = ?"}`)
      .get(operationId, ...(version === undefined ? [] : [version])) as { version: number; attemptId: string | null; plan: string } | undefined;
    if (row) return { ...row, plan: JSON.parse(row.plan) as Plan };
  }
  const latestPlan = (operationId: string) => planVersion(operationId);
  function gateEffectRow(row: { request: string; evidence: string | null }) {
    return { request: JSON.parse(row.request) as CommandGateEffect,
      evidence: row.evidence === null ? null : JSON.parse(row.evidence) as CommandGateEvidence };
  }
  function gateRuns(operationId: string, position: number, number: number) {
    return (db.prepare(`SELECT request, evidence FROM command_gate_effects WHERE operation_id = ? AND position = ? AND round = ? ORDER BY rowid`)
      .all(operationId, position, number) as { request: string; evidence: string | null }[]).map(gateEffectRow);
  }
  const verdictColumns = "task_id AS taskId, operation_id AS operationId, position, round, gate, evidence";
  const verdictRow = ({ evidence, ...row }: Omit<VerdictTask, "evidence"> & { evidence: string | null }): VerdictTask =>
    ({ ...row, evidence: evidence === null ? null : JSON.parse(evidence) as VerdictTask["evidence"] });
  function verdictTasks(operationId: string, position: number, round: number) {
    return (db.prepare(`SELECT ${verdictColumns} FROM verdict_tasks WHERE operation_id = ? AND position = ? AND round = ? ORDER BY rowid`)
      .all(operationId, position, round) as Parameters<typeof verdictRow>[0][]).map(verdictRow);
  }
  function gateWaivers(operationId: string, position: number, heads: GateRound["heads"]) {
    return db.prepare(`SELECT gate, author, at FROM milestone_gate_waivers
      WHERE operation_id = ? AND position = ? AND heads = ? ORDER BY rowid`)
      .all(operationId, position, JSON.stringify(heads)) as MilestoneGateWaiver[];
  }
  function latestGateRound(operationId: string, position: number) {
    const row = db.prepare(`SELECT number, state, heads, waiting_for_verdicts, unresolved_repositories, done_tasks, carried_passes, director_note
      FROM gate_rounds WHERE operation_id = ? AND position = ? ORDER BY number DESC LIMIT 1`).get(operationId, position) as
      { number: number; state: GateRound["state"]; heads: string; waiting_for_verdicts: string; unresolved_repositories: string;
        done_tasks: number; carried_passes: string; director_note: string | null } | undefined;
    if (row) return { number: row.number, state: row.state, heads: JSON.parse(row.heads) as GateRound["heads"],
      verdictGates: JSON.parse(row.waiting_for_verdicts) as string[], unresolvedRepositories: JSON.parse(row.unresolved_repositories) as string[],
      doneTasks: row.done_tasks, carriedPasses: JSON.parse(row.carried_passes) as string[], directorNote: row.director_note };
  }
  const milestoneColumns = "position, name, state, bases, review_cycle_stop AS stopCause";
  function milestoneRow({ bases, stopCause, ...row }: { position: number; name: string; state: Milestone["state"];
    bases: string | null; stopCause: ReviewCycleStopCause | null }) {
    return { ...row, ...(stopCause !== null && { stopCause }),
      ...(bases !== null && { bases: JSON.parse(bases) as NonNullable<Milestone["bases"]> }) };
  }
  function reviewCycleLimit(operationId: string) {
    return db.prepare(`SELECT COALESCE((SELECT MAX(new_limit) FROM review_cycle_raises WHERE operation_id = o.id),
      json_extract(o.definition, '$.reviewCycleLimit')) AS cycles FROM operations o WHERE o.id = ?`).get(operationId)!.cycles as number;
  }
  function pushStatus(workRepositoryId: number): Status["tasks"][number]["push"] {
    const push = workPush(workRepositoryId, "active");
    if (!push) return;
    const { request: { branch, commit }, retryAt, result } = push;
    return { branch, commit, state: result?.status === "pushed" ? "pushed" : result ? "stopped" : retryAt !== null ? "retrying" : "pending" };
  }
  function pullRequestStatus(workRepositoryId: number): Status["tasks"][number]["pullRequest"] {
    const row = db.prepare(`SELECT result, stage, error, ci, rerun, closed FROM pull_request_effects
      WHERE work_repository_id = ? AND json_extract(request, '$.branch') = (SELECT branch FROM work_repositories WHERE id = work_repository_id)
      ORDER BY CASE WHEN stage IN ('mark-ready', 'return-to-draft') THEN 0 WHEN result IS NULL THEN 1 ELSE 2 END,
        CASE WHEN result IS NULL THEN rowid ELSE -rowid END LIMIT 1`)
      .get(workRepositoryId) as { closed: number; result: string | null; stage: PullRequestStage | null; error: string | null;
        ci: string | null; rerun: string | null } | undefined;
    if (!row) return;
    const recorded = row.ci === null ? null : JSON.parse(row.ci) as ForgeGate;
    // A send-back stops the reads and leaves the Gate at the draft stage.
    const stopped = row.stage === "draft" && (recorded?.state === "waiting" || recorded?.state === "pending");
    const gate = stopped ? null : recorded;
    const rerun = row.rerun === null ? null : JSON.parse(row.rerun) as ForgeRerun;
    const status = rerun && { forgeRerun: rerun.state === "requested" ? { state: rerun.state } : rerun };
    const cleared = gate?.state === "waived" ? { forgeGate: "waived" as const, forgeGateWaiver: gate.waiver }
      : gate?.state === "passed" ? { forgeGate: "passed" as const } : {};
    if (row.error !== null && (row.closed || gate?.state === "passed" || row.stage !== "waiting")) return { state: "retrying", error: row.error, ...cleared, ...status };
    if (row.result === null) return { state: "pending" };
    const result = JSON.parse(row.result) as PullRequestResult;
    if ("error" in result) return { state: "stopped", error: result.error };
    const { url } = result;
    if (row.stage === "ready" || row.stage === "return-to-draft") return { state: "ready", url, ...cleared, ...status };
    if (gate?.state === "waived") return { state: "draft", url, forgeGate: "waived", forgeGateWaiver: gate.waiver, ...status };
    if (gate?.state === "failed") return { state: "draft", url, forgeGate: "failed", forgeGateFailure: gate.failure, ...status };
    return { state: "draft", url, ...(gate && { forgeGate: gate.state }),
      ...(row.error !== null && { forgeGateError: row.error }), ...status };
  }
  function operationStatuses(includeDeliveries = true): OperationStatus[] {
    return (db.prepare(`SELECT o.id, o.goal_id AS goalId, o.director_id AS directorId, ${operationState} AS state,
      json_extract(o.definition, '$.name') AS definition, o.definition AS definition_json, g.title, o.non_applicable_gates, o.accepted_plan_version AS planVersion
      FROM operations o JOIN goals g ON g.id = o.goal_id ORDER BY o.rowid`).all() as
      (Omit<OperationStatus, "repositories" | "nonApplicableGates" | "planVersion" | "milestones" | "acceptCommits" | "composedDefinition"> &
        { definition_json: string; non_applicable_gates: string; planVersion: number | null })[])
      .map(({ definition_json, non_applicable_gates, planVersion, ...row }) => {
        const { name: _name, composed, ...definition } = JSON.parse(definition_json);
        return { ...row, ...(composed && { composedDefinition: definition as NonNullable<OperationStatus["composedDefinition"]> }),
        nonApplicableGates: JSON.parse(non_applicable_gates) as string[],
        ...(planVersion !== null && { planVersion, milestones: (db.prepare(
          `SELECT ${milestoneColumns} FROM milestones WHERE operation_id = ? ORDER BY position`)
          .all(row.id) as Parameters<typeof milestoneRow>[0][]).map(milestoneRow).map(({ stopCause, ...milestone }) => {
          const latest = latestGateRound(row.id, milestone.position);
          if (!latest) return milestone;
          const { doneTasks: _, directorNote: _note, carriedPasses, verdictGates, ...round } = latest;
          const waivers = gateWaivers(row.id, milestone.position, round.heads);
          const verdicts = verdictTasks(row.id, milestone.position, round.number).map(({ taskId, gate, evidence }) => ({ taskId, gate,
            ...(evidence && { result: "decision" in evidence.result ? evidence.result.decision : "failed" as const }) }));
          const runs = gateRuns(row.id, milestone.position, round.number).map(({ request: { gate, repository, commit }, evidence }) => {
            if (!evidence) return { gate, repository, commit };
            const { tail: _, ...result } = evidence.result;
            return { gate, repository, commit, evidence: { at: evidence.at, result } };
          });
          return { ...milestone, ...(stopCause && { reviewCycleStop: { cause: stopCause, limit: reviewCycleLimit(row.id),
            commits: operationWorkRepositories(row.id).map(work => work.resultCommit!) } }), round: { ...round, runs,
            waitingForVerdicts: verdictGates.filter(gate => !verdicts.some(verdict => verdict.gate === gate && verdict.result)),
            ...(verdicts.length > 0 && { verdicts }), ...(carriedPasses.length > 0 && { carriedPasses }),
            ...(waivers.length > 0 && { waivers }) } };
        }) }),
        repositories: (db.prepare(`SELECT w.id, w.address, w.base_branch AS baseBranch, w.start_commit AS startCommit,
          w.delivery_kind AS deliveryKind, e.error AS checkoutError FROM work_repositories w
          LEFT JOIN events e ON e.work_repository_id = w.id AND e.kind = 'checkout-failed'
          WHERE w.goal_id = ? ORDER BY w.id`).all(row.goalId) as
          (Omit<OperationStatus["repositories"][number], "checkoutError" | "push" | "pullRequest" | "localBranch"> & { id: number; checkoutError: CheckoutError | null })[])
          .map(({ id, checkoutError, ...repository }) => ({ ...repository, ...(checkoutError !== null && { checkoutError }),
            ...(includeDeliveries && deliveryStatus(id, repository.deliveryKind)) })),
      }; });
  }
  function deliveryStatus(id: number, kind: "local" | "github") {
    if (kind === "github") {
      const push = pushStatus(id);
      const pullRequest = pullRequestStatus(id);
      return { ...(push && { push }), ...(pullRequest && { pullRequest }) };
    }
    const row = db.prepare(`SELECT branch, result_commit AS "commit", delivered_checkout AS checkout,
      (SELECT error FROM git_effects WHERE work_repository_id = w.id AND result IS NULL
        AND json_extract(request, '$.kind') = 'deliver-branch') AS error
      FROM work_repositories w WHERE id = ? AND branch IS NOT NULL`).get(id) as
      { branch: string; commit: string; checkout: string | null; error: string | null } | undefined;
    if (!row) return {};
    const { branch, commit, checkout, error } = row;
    return { localBranch: { branch, commit, ...(checkout && { checkout }), ...(error && { error }) } };
  }
  function forgeFailureRow(row: { request: string; tails: string | null } | undefined) {
    if (row) return { request: JSON.parse(row.request) as FetchForgeLogs,
      tails: row.tails === null ? null : JSON.parse(row.tails) as ForgeLogTails };
  }
  function forgeFailure(id: string) {
    return forgeFailureRow(db.prepare("SELECT request, tails FROM forge_failures WHERE id = ?")
      .get(id) as { request: string; tails: string | null } | undefined);
  }
  function workPush(workRepositoryId: number, order: "latest" | "active") {
    const row = db.prepare(`SELECT request, result, retry_at AS retryAt FROM git_effects
      WHERE work_repository_id = ? AND json_extract(request, '$.kind') = 'push-branch'
      ORDER BY ${order === "latest" ? "rowid DESC" : "result IS NOT NULL, CASE WHEN result IS NULL THEN rowid ELSE -rowid END"}
      LIMIT 1`).get(workRepositoryId) as { request: string; result: string | null; retryAt: number | null } | undefined;
    if (row) return { request: JSON.parse(row.request) as PushEffect, retryAt: row.retryAt,
      result: row.result === null ? null : JSON.parse(row.result) as PushResult };
  }
  // Serialize descriptions for a repository, including when an older update is deferred.
  const firstPullRequest = `NOT EXISTS (SELECT 1 FROM pull_request_effects previous
    WHERE previous.work_repository_id = pr.work_repository_id AND previous.result IS NULL AND previous.rowid < pr.rowid)`;
  // A push must not overtake an unfinished change to the pull request's draft state.
  const changingDraft = `SELECT 1 FROM pull_request_effects pr
    WHERE pr.work_repository_id = git_effects.work_repository_id AND pr.stage IN ('mark-ready', 'return-to-draft')`;
  const forgeDeliveryActive = (workId: string) => `NOT EXISTS (
    SELECT 1 FROM work_repositories w JOIN operations o ON o.goal_id = w.goal_id
    JOIN milestones m ON m.operation_id = o.id WHERE w.id = ${workId} AND m.state <> 'passed')`;
  function deliveredCommits(goalId: string): string[] {
    return db.prepare(`SELECT w.result_commit AS commitId FROM work_repositories w
      WHERE w.goal_id = ? AND w.result_commit IS NOT NULL AND (w.delivered_checkout IS NOT NULL OR
        (SELECT pr.stage = 'ready' AND json_extract(pr.request, '$.commit') = w.result_commit
         FROM pull_request_effects pr WHERE pr.work_repository_id = w.id ORDER BY pr.rowid DESC LIMIT 1))
      ORDER BY w.id`).all(goalId).map(row => row.commitId as string);
  }
  function readGoal(key: "id" | "task_id", value: string) {
    return db.prepare(`SELECT id, task_id AS taskId, state, title FROM goals WHERE ${key} = ?`).get(value) as Goal | undefined;
  }
  const goalForTask = (taskId: string) => readGoal("task_id", taskId);
  const goalById = (id: string) => readGoal("id", id);
  function goalForRepository(id: number) {
    const row = db.prepare(`SELECT g.id, g.task_id AS taskId, g.state, g.title FROM goals g
      JOIN work_repositories w ON w.goal_id = g.id WHERE w.id = ?`).get(id);
    return row as Goal | undefined;
  }
  function attempt(id: string): Attempt | undefined {
    const row = db.prepare(`SELECT id, task_id AS taskId, agent_id AS agentId, reported, outcome, failure_reason AS failureReason
      FROM attempts WHERE id = ?`)
      .get(id) as (Omit<Attempt, "reported"> & { reported: string | null }) | undefined;
    if (row) return { ...row, reported: row.reported === null ? null : JSON.parse(row.reported) as OutcomeReport };
  }
  function message(id: string) {
    const row = db.prepare(`SELECT agent_id AS agentId, message, requested, sent_at AS sentAt,
      acknowledged_at AS acknowledgedAt, cancelled_at AS cancelledAt FROM messages WHERE id = ?`).get(id) as
      { agentId: string | null; message: string; requested: number; sentAt: number | null;
        acknowledgedAt: number | null; cancelledAt: number | null } | undefined;
    if (row) return { ...row, message: JSON.parse(row.message) as AgentMessage };
  }
  function workspaceIntent(agentId: string, repository: string) {
    const row = db.prepare(`SELECT created.result FROM git_effects created WHERE created.agent_id = ? AND created.repository = ?
      AND NOT EXISTS (SELECT 1 FROM git_effects removed WHERE json_extract(removed.result, '$.removed') = 1
        AND json_extract(removed.request, '$.path') = json_extract(created.request, '$.path'))`)
      .get(agentId, repository) as { result: string | null } | undefined;
    if (row) return row.result === null ? null : JSON.parse(row.result) as Workspace;
  }
  function waitingForWorkspace(agentId: string) {
    return !!db.prepare(`SELECT 1 FROM git_effects WHERE result IS NULL AND (agent_id = ? OR
      (json_extract(request, '$.kind') = 'move-workspace' AND json_extract(request, '$.agentId') = ?))`).get(agentId, agentId);
  }
  function sandboxProbe() {
    const row = db.prepare("SELECT id, result FROM sandbox_probes ORDER BY rowid DESC LIMIT 1").get() as
      { id: string; result: string | null } | undefined;
    if (row) return { id: row.id, result: row.result === null ? null : JSON.parse(row.result) as SandboxProbeResult };
  }
  const effectColumns = "id, kind, agent_id AS agentId, launch_number AS launchNumber, session_label AS sessionLabel";
  const modelColumns = "id, provider, targets, block_effect_id AS blockEffectId, result";
  function modelRow(row: object) {
    const { targets, result, ...data } = row as Omit<ModelTokenEffect, "kind" | "targets"> & { targets: string; result: string | null };
    return { ...data, kind: "model-token" as const, targets: JSON.parse(targets) as LaunchIdentity[],
      result: result === null ? null : JSON.parse(result) as ModelTokenResult };
  }
  function renewalCompletions(provider: ModelProvider, limit: number) {
    return db.prepare(`SELECT e.at, e.error FROM events e JOIN model_effects m ON m.id = e.model_effect_id
      WHERE m.provider = ? AND m.block_effect_id IS NULL AND e.kind IN ('model-token-issued', 'model-token-failed')
      ORDER BY e.sequence DESC LIMIT ?`).all(provider, limit) as { at: number; error: string | null }[];
  }
  function launchCompletions(id: string, limit: number) {
    return db.prepare(`SELECT at, error FROM events WHERE model_effect_id = ? AND kind IN ('model-token-issued', 'model-token-failed')
      ORDER BY sequence DESC LIMIT ?`).all(id, limit) as { at: number; error: string | null }[];
  }
  function waitingOperationLaunches(id?: string) {
    return db.prepare(`SELECT m.id, agents.id AS agentId, agents.role, o.id AS operationId, o.goal_id AS goalId,
        m.result IS NOT NULL AS failed
      FROM agents JOIN effects b ON b.agent_id = agents.id AND b.launch_number = agents.launch_number
      JOIN model_effects m ON m.block_effect_id = b.id
      JOIN operations o ON o.id = agents.operation_id OR o.director_id = agents.id
      WHERE b.block_id IS NULL AND (m.result IS NULL OR json_extract(m.result, '$.error') IS NOT NULL)
        AND (? IS NULL OR m.id = ?) AND (${assigned} OR ${pendingMessages})
        AND NOT EXISTS (SELECT 1 FROM retirements r WHERE r.agent_id = agents.id)
      ORDER BY agents.rowid`).all(id ?? null, id ?? null) as
      { id: string; agentId: string; role: string; operationId: string; goalId: string; failed: 0 | 1 }[];
  }
  function launchModelStatus({ agentId, launchNumber }: LaunchIdentity) {
    const row = db.prepare(`SELECT m.result FROM model_effects m JOIN effects b ON b.id = m.block_effect_id
      WHERE b.agent_id = ? AND b.launch_number = ?`).get(agentId, launchNumber);
    if (!row) return "ready"; // A block recorded before credential issuance was introduced.
    if (row.result === null) return "pending";
    return "error" in JSON.parse(row.result as string) ? "failed" : "ready";
  }
  const tx = {
    agent, task, workRepository, workRepositoryById, operation, attempt, message, workspaceIntent, waitingForWorkspace, sandboxProbe, launchModelStatus, retirement,
    stopPhase, taskWorkRepository, operationWorkRepositories, latestPlan, waitingOperationLaunches, launchCompletions,
    directedOperationId(agentId: string) {
      return db.prepare("SELECT id FROM operations WHERE director_id = ?").get(agentId)?.id as string | undefined;
    },
    planningTask(operationId: string) {
      const row = db.prepare("SELECT id FROM tasks WHERE operation_id = ? AND planning = 1").get(operationId);
      if (row) return task(row.id as string);
    },
    lastMessageSent({ agentId, launchNumber }: LaunchIdentity) {
      return db.prepare(`SELECT message_id FROM events WHERE agent_id = ? AND launch_number = ? AND kind = 'message-sent'
        ORDER BY sequence DESC LIMIT 1`).get(agentId, launchNumber)?.message_id as string | undefined;
    },
    setSettled(agentId: string, error: boolean | null) {
      db.prepare("UPDATE agents SET settled_error = ? WHERE id = ?").run(error === null ? null : Number(error), agentId);
    },
    interruptedAgents() {
      // Before login succeeds no block can exist. Afterwards Rex may have created it even without a recorded ID.
      return db.prepare(`SELECT id AS agentId, launch_number AS launchNumber FROM agents
        WHERE role_kind <> 'chief' AND stop_phase IS NULL AND (block_id IS NOT NULL OR EXISTS (
          SELECT 1 FROM effects b JOIN model_effects m ON m.block_effect_id = b.id
          WHERE b.agent_id = agents.id AND b.launch_number = agents.launch_number AND json_extract(m.result, '$.expires') IS NOT NULL))
          AND NOT EXISTS (SELECT 1 FROM retirements r WHERE r.agent_id = agents.id) ORDER BY rowid`).all() as LaunchIdentity[];
    },
    stopCandidates(agentId?: string) {
      return db.prepare(`SELECT id AS agentId, launch_number AS launchNumber FROM agents
        WHERE (? IS NULL OR id = ?) AND role_kind <> 'chief' AND state = 'idle' AND block_id IS NOT NULL AND settled_error IS NOT NULL
          AND stop_phase IS NULL AND NOT ${pendingMessages}
          AND NOT EXISTS (SELECT 1 FROM attempts a WHERE a.agent_id = agents.id AND a.outcome IS NULL)
          AND NOT EXISTS (SELECT 1 FROM retirements r WHERE r.agent_id = agents.id) ORDER BY rowid`).all(agentId ?? null, agentId ?? null) as LaunchIdentity[];
    },
    setStopPhase(agentId: string, phase: StopPhase) {
      db.prepare(`UPDATE agents SET stop_phase = ?, block_id = CASE WHEN ? = 'stopped' THEN NULL ELSE block_id END
        WHERE id = ?`).run(phase, phase, agentId);
    },
    stoppedAgentsWithMessages() {
      const stopped = db.prepare(`SELECT id AS agentId FROM agents WHERE stop_phase = 'stopped' AND ${pendingMessages}
        AND NOT EXISTS (SELECT 1 FROM retirements r WHERE r.agent_id = agents.id) ORDER BY rowid`).all() as { agentId: string }[];
      return stopped.filter(({ agentId }) => !waitingForWorkspace(agentId));
    },
    chief() {
      const row = db.prepare("SELECT id FROM agents WHERE role_kind = 'chief'").get();
      return row && agent(row.id as string);
    },
    previousBlock({ agentId, launchNumber }: LaunchIdentity) {
      return db.prepare(`SELECT block_id FROM effects WHERE agent_id = ? AND launch_number < ? AND block_id IS NOT NULL
        ORDER BY launch_number DESC LIMIT 1`).get(agentId, launchNumber)?.block_id as string | undefined;
    },
    idleAgents(role: string, operationId?: string) {
      return (db.prepare(`SELECT id FROM agents WHERE role = ? AND operation_id IS ? AND state = 'idle'
        AND stop_phase IS NULL AND NOT ${assigned}
        AND NOT EXISTS (SELECT 1 FROM retirements r WHERE r.agent_id = agents.id) ORDER BY rowid`)
        .all(role, operationId ?? null) as { id: string }[]).map(({ id }) => agent(id)!);
    },
    failedLaunchAgents() {
      return db.prepare(`SELECT id FROM agents WHERE ${failedLaunch} AND ${assigned}`).all() as { id: string }[];
    },
    unreportedAssignment(agentId: string) {
      return db.prepare(`SELECT a.id, a.task_id AS taskId FROM attempts a JOIN tasks t ON t.attempt_id = a.id
        WHERE a.agent_id = ? AND t.state = 'assigned' AND a.reported IS NULL AND a.outcome IS NULL`).get(agentId) as
        Pick<Assignment, "id" | "taskId"> | undefined;
    },
    acknowledgedTaskMessage(agentId: string, attemptId: string) {
      return !!db.prepare(`SELECT 1 FROM messages WHERE agent_id = ? AND acknowledged_at IS NOT NULL AND cancelled_at IS NULL
        AND json_extract(message, '$.kind') = 'task-message' AND json_extract(message, '$.attemptId') = ?`).get(agentId, attemptId);
    },
    failUnreportedAttempt(attemptId: string, reason: AttemptFailure) {
      db.prepare("UPDATE attempts SET outcome = 'failed', failure_reason = ? WHERE id = ?").run(reason, attemptId);
    },
    assignTask(attempt: Assignment) {
      db.prepare("INSERT INTO attempts (id, task_id, agent_id) VALUES (?, ?, ?)").run(attempt.id, attempt.taskId, attempt.agentId);
      db.prepare("UPDATE tasks SET attempt_id = ?, state = 'assigned' WHERE id = ?").run(attempt.id, attempt.taskId);
    },
    attemptAndAgentIds() {
      return db.prepare("SELECT id FROM attempts UNION SELECT id FROM agents").all().map(row => row.id as string);
    },
    operationIds() {
      return db.prepare("SELECT id FROM operations").all().map(row => row.id as string);
    },
    goalWorkIds() {
      return db.prepare("SELECT id FROM goals UNION SELECT id FROM tasks UNION SELECT id FROM operations").all().map(row => row.id as string);
    },
    lastAppliedReport(agentId: string) {
      return db.prepare("SELECT sequence FROM applied_reports WHERE agent_id = ? ORDER BY sequence DESC LIMIT 1")
        .get(agentId)?.sequence as number | undefined;
    },
    appliedReport(agentId: string, sequence: number) {
      const row = db.prepare(`SELECT r.report, g.id AS goalId, g.task_id AS taskId, r.operation_result FROM applied_reports r
        LEFT JOIN goals g ON g.id = r.goal_id WHERE r.agent_id = ? AND r.sequence = ?`).get(agentId, sequence);
      if (row) return { report: JSON.parse(row.report as string) as JournalReport,
        result: row.operation_result !== null ? JSON.parse(row.operation_result as string) as OperationStarted
          : row.goalId === null ? undefined : { goalId: row.goalId as string, taskId: row.taskId as string } };
    },
    recordAppliedReport(agentId: string, report: JournalReport, goalId?: string, operationResult?: OperationStarted) {
      db.prepare("INSERT INTO applied_reports (agent_id, sequence, report, goal_id, operation_result) VALUES (?, ?, ?, ?, ?)")
        .run(agentId, report.sequence, JSON.stringify(report), goalId ?? null, operationResult ? JSON.stringify(operationResult) : null);
    },
    setReported(attemptId: string, report: OutcomeReport) {
      db.prepare("UPDATE attempts SET reported = ? WHERE id = ?").run(JSON.stringify(report), attemptId);
    },
    finishOutcome(attemptId: string, outcome: NonNullable<Attempt["outcome"]>) {
      db.prepare("UPDATE attempts SET outcome = ? WHERE id = ?").run(outcome, attemptId);
    },
    reopenTask(taskId: string, instructions: string) {
      db.prepare("UPDATE tasks SET state = 'ready', instructions = ? WHERE id = ?").run(instructions, taskId);
      db.prepare("UPDATE goals SET state = 'open' WHERE task_id = ?").run(taskId);
      db.prepare("UPDATE work_repositories SET delivered_checkout = NULL WHERE task_id = ?").run(taskId);
    },
    clearTaskAssignment(taskId: string) {
      db.prepare("UPDATE tasks SET attempt_id = NULL WHERE id = ?").run(taskId);
    },
    finishTask(taskId: string, state: "done" | "failed") {
      db.prepare("UPDATE tasks SET state = ? WHERE id = ?").run(state, taskId);
    },
    setResultCommit(workRepositoryId: number, commit: string) {
      db.prepare("UPDATE work_repositories SET result_commit = ? WHERE id = ?").run(commit, workRepositoryId);
    },
    requestMessage(agentId: string | null, message: AgentMessage, files?: ForgeMessageFiles | AgentFile | AgentFile[]) {
      db.prepare("INSERT INTO messages (id, agent_id, message, forge_files, attachment) VALUES (?, ?, ?, ?, ?)")
        .run(message.id, agentId, JSON.stringify(message), files && "logs" in files ? JSON.stringify(files) : null,
          files && !("logs" in files) ? JSON.stringify(files) : null);
    },
    addressChiefNotices(agentId: string) {
      db.prepare("UPDATE messages SET agent_id = ? WHERE agent_id IS NULL").run(agentId);
    },
    cancelTaskDelivery(agentId: string, attemptId: string | null, at: number) {
      db.prepare(`UPDATE messages SET requested = 0, cancelled_at = ? WHERE agent_id = ? AND acknowledged_at IS NULL
        AND cancelled_at IS NULL AND json_extract(message, '$.kind') = 'task-message'
        AND (? IS NULL OR json_extract(message, '$.attemptId') = ?)`).run(at, agentId, attemptId, attemptId);
    },
    resendMessages(agentId: string) {
      return db.prepare(`UPDATE messages SET requested = 1 WHERE agent_id = ? AND acknowledged_at IS NULL
        AND cancelled_at IS NULL AND requested = 0 RETURNING id`).all(agentId) as { id: string }[];
    },
    markMessageSent(id: string, at: number) {
      db.prepare("UPDATE messages SET requested = 0, sent_at = ? WHERE id = ?").run(at, id);
    },
    acknowledgeMessage(id: string, at: number) {
      db.prepare("UPDATE messages SET requested = 0, acknowledged_at = ? WHERE id = ?").run(at, id);
    },
    requestModelToken(effect: ModelTokenEffect) {
      db.prepare("INSERT INTO model_effects (id, provider, targets, block_effect_id) VALUES (?, ?, ?, ?)")
        .run(effect.id, effect.provider, JSON.stringify(effect.targets), effect.blockEffectId);
    },
    modelTokenEffect(id: string) {
      const row = db.prepare(`SELECT ${modelColumns} FROM model_effects WHERE id = ?`).get(id);
      if (row) return modelRow(row);
    },
    retryModelToken(id: string) {
      db.prepare("UPDATE model_effects SET result = NULL WHERE id = ?").run(id);
    },
    renewalCompletions,
    hasPendingRenewal(provider: ModelProvider) {
      return !!db.prepare("SELECT 1 FROM model_effects WHERE provider = ? AND block_effect_id IS NULL AND result IS NULL")
        .get(provider);
    },
    finishModelToken(effect: ModelTokenEffect, result: ModelTokenResult) {
      db.prepare("UPDATE model_effects SET result = ? WHERE id = ?").run(JSON.stringify(result), effect.id);
      if ("expires" in result) {
        const update = db.prepare("UPDATE agents SET model_expires = ? WHERE id = ? AND launch_number = ?");
        for (const { agentId, launchNumber } of effect.targets) update.run(result.expires, agentId, launchNumber);
      }
    },
    requestSandboxProbe(id: string) {
      db.prepare("INSERT INTO sandbox_probes (id) VALUES (?)").run(id);
    },
    finishSandboxProbe(id: string, result: SandboxProbeResult) {
      db.prepare("UPDATE sandbox_probes SET result = ? WHERE id = ?").run(JSON.stringify(result), id);
    },
    insertGoal({ id, taskId, title }: Omit<Goal, "state">) {
      db.prepare("INSERT INTO goals (id, task_id, title) VALUES (?, ?, ?)").run(id, taskId, title);
    },
    insertOperation({ id, goalId, directorId, definition, instructions, nonApplicableGates, gateRepositories }: Omit<Operation, "state">) {
      db.prepare(`INSERT INTO operations (id, goal_id, director_id, definition, instructions, non_applicable_gates, gate_repositories)
        VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .run(id, goalId, directorId, JSON.stringify(definition), instructions, JSON.stringify(nonApplicableGates), JSON.stringify(gateRepositories));
    },
    goalForTask, goalById, goalForRepository, deliveredCommits,
    forgeDeliveryActive: (id: number) => db.prepare(`SELECT 1 WHERE ${forgeDeliveryActive("?")}`).get(id) !== undefined,
    insertPlan(operationId: string, attemptId: string | null, plan: Plan) {
      return db.prepare(`INSERT INTO plans (operation_id, version, attempt_id, plan)
        SELECT ?, COALESCE(MAX(version), 0) + 1, ?, ? FROM plans WHERE operation_id = ? RETURNING version`)
        .get(operationId, attemptId, JSON.stringify(plan), operationId)!.version as number;
    },
    acceptPlan(operationId: string, planVersion: number) {
      db.prepare("UPDATE operations SET state = 'running', accepted_plan_version = ? WHERE id = ?").run(planVersion, operationId);
    },
    insertMilestone(operationId: string, position: number, name: string) {
      db.prepare("INSERT INTO milestones (operation_id, position, name) VALUES (?, ?, ?)").run(operationId, position, name);
    },
    runningOperations() {
      return db.prepare(`SELECT o.id FROM operations o JOIN goals g ON g.id = o.goal_id
        WHERE o.state = 'running' AND g.state <> 'accepted' ORDER BY o.rowid`).all().map(row => row.id as string);
    },
    operationIdForGoal(goalId: string) {
      return db.prepare("SELECT id FROM operations WHERE goal_id = ?").get(goalId)?.id as string | undefined;
    },
    reviewCycleLimit,
    stopForReviewCycleLimit(operationId: string, position: number, cause: ReviewCycleStopCause) {
      return db.prepare(`UPDATE milestones SET review_cycle_stop = ? WHERE operation_id = ? AND position = ?
        AND state = ? AND review_cycle_stop IS NULL`).run(cause, operationId, position, cause === "failed-ci" ? "passed" : "reached").changes === 1;
    },
    clearDeliveryCycleStop(operationId: string) {
      db.prepare("UPDATE milestones SET review_cycle_stop = NULL WHERE operation_id = ? AND review_cycle_stop = 'failed-ci'").run(operationId);
    },
    recordReviewCycleRaise(operationId: string, position: number, raise: { previous: number; cycles: number; at: number; commits: string[] }) {
      db.prepare(`INSERT INTO review_cycle_raises (operation_id, position, previous_limit, new_limit, author, at, commits)
        VALUES (?, ?, ?, ?, 'user', ?, ?)`)
        .run(operationId, position, raise.previous, raise.cycles, raise.at, JSON.stringify(raise.commits));
      db.prepare("UPDATE milestones SET review_cycle_stop = NULL WHERE operation_id = ? AND position = ?").run(operationId, position);
    },
    reopenFinalMilestone(operationId: string, position: number, gated: boolean) {
      db.prepare("UPDATE milestones SET state = ? WHERE operation_id = ? AND position = ? AND state = 'passed'")
        .run(gated ? "reached" : "pending", operationId, position);
    },
    finalMilestone(operationId: string) {
      const row = db.prepare(`SELECT ${milestoneColumns} FROM milestones WHERE operation_id = ? ORDER BY position DESC LIMIT 1`)
        .get(operationId) as Parameters<typeof milestoneRow>[0] | undefined;
      if (row) return milestoneRow(row);
    },
    currentMilestone(operationId: string) {
      const row = db.prepare(`SELECT ${milestoneColumns} FROM milestones WHERE operation_id = ? AND state <> 'passed' ORDER BY position LIMIT 1`)
        .get(operationId) as Parameters<typeof milestoneRow>[0] | undefined;
      if (row) return milestoneRow(row);
    },
    reachMilestone(operationId: string, position: number, passed: boolean) {
      db.prepare("UPDATE milestones SET state = ? WHERE operation_id = ? AND position = ? AND state = 'pending'")
        .run(passed ? "passed" : "reached", operationId, position);
    },
    milestoneBases(operationId: string, position: number) {
      // An upgraded segment may already have accepted commits: the first accepted copy supplies its original base.
      return db.prepare(`SELECT w.repository, COALESCE((SELECT json_extract(e.request, '$.base') FROM git_effects e
        JOIN tasks t ON e.task_id = t.id WHERE t.operation_id = o.id AND t.milestone_position = ? AND t.work_repository_id = w.id
          AND json_extract(e.request, '$.kind') = 'copy-commit' AND json_extract(e.result, '$.status') = 'accepted'
        ORDER BY e.rowid LIMIT 1), w.result_commit) AS base
        FROM work_repositories w JOIN operations o ON o.goal_id = w.goal_id WHERE o.id = ? ORDER BY w.id`)
        .all(position, operationId) as NonNullable<Milestone["bases"]>;
    },
    recordMilestoneBases(operationId: string, position: number, bases: NonNullable<Milestone["bases"]>) {
      db.prepare("UPDATE milestones SET bases = ? WHERE operation_id = ? AND position = ? AND bases IS NULL")
        .run(JSON.stringify(bases), operationId, position);
    },
    latestGateRound, gateRuns, verdictTasks, gateWaivers,
    recordGateWaiver(operationId: string, position: number, heads: GateRound["heads"], gate: string, at: number) {
      db.prepare(`INSERT INTO milestone_gate_waivers (operation_id, position, heads, gate, author, at)
        VALUES (?, ?, ?, ?, 'user', ?)`).run(operationId, position, JSON.stringify(heads), gate, at);
    },
    reviewCycleStopAfterWaiving(operationId: string, position: number) {
      db.prepare(`UPDATE milestones SET review_cycle_stop = 'open-tasks'
        WHERE operation_id = ? AND position = ? AND review_cycle_stop = 'failed-round'`).run(operationId, position);
    },
    verdictTask(taskId: string) {
      const row = db.prepare(`SELECT ${verdictColumns} FROM verdict_tasks WHERE task_id = ?`).get(taskId) as Parameters<typeof verdictRow>[0] | undefined;
      if (row) return verdictRow(row);
    },
    insertVerdictTask(taskId: string, operationId: string, position: number, round: number, gate: string) {
      db.prepare("INSERT INTO verdict_tasks (task_id, operation_id, position, round, gate) VALUES (?, ?, ?, ?, ?)")
        .run(taskId, operationId, position, round, gate);
    },
    finishVerdictTask(taskId: string, result: VerdictResult, at: number) {
      db.prepare("UPDATE verdict_tasks SET evidence = ? WHERE task_id = ?").run(JSON.stringify({ result, at }), taskId);
    },
    earlierVerdictAgents(operationId: string, gate: string) {
      return (db.prepare(`SELECT a.agent_id AS agentId FROM verdict_tasks v JOIN attempts a ON a.task_id = v.task_id
        WHERE v.operation_id = ? AND v.gate = ? AND v.evidence IS NOT NULL GROUP BY a.agent_id ORDER BY MAX(v.rowid) DESC`)
        .all(operationId, gate) as { agentId: string }[]).map(({ agentId }) => agentId);
    },
    milestoneContributor(operationId: string, position: number, agentId: string) {
      // Accepted copies extend the result monotonically; normal Tasks and fixes in this segment are exactly the range.
      return !!db.prepare(`SELECT 1 FROM git_effects e JOIN tasks t ON e.task_id = t.id
        JOIN attempts a ON a.id = json_extract(e.request, '$.attemptId')
        WHERE t.operation_id = ? AND t.milestone_position = ? AND a.agent_id = ?
          AND json_extract(e.request, '$.kind') = 'copy-commit' AND json_extract(e.result, '$.status') = 'accepted'
          AND json_extract(e.request, '$.base') <> json_extract(e.request, '$.commit')`).get(operationId, position, agentId);
    },
    startGateRound(operationId: string, position: number, round: {
      heads: GateRound["heads"]; verdicts: string[]; unresolved: string[]; doneTasks: number; carriedPasses: string[]; directorNote?: string;
    }) {
      return db.prepare(`INSERT INTO gate_rounds (operation_id, position, number, heads, waiting_for_verdicts, unresolved_repositories,
        done_tasks, carried_passes, director_note) SELECT ?, ?, COALESCE(MAX(number), 0) + 1, ?, ?, ?, ?, ?, ?
        FROM gate_rounds WHERE operation_id = ? AND position = ? RETURNING number`)
        .get(operationId, position, JSON.stringify(round.heads), JSON.stringify(round.verdicts), JSON.stringify(round.unresolved),
          round.doneTasks, JSON.stringify(round.carriedPasses), round.directorNote ?? null, operationId, position)!.number as number;
    },
    requestCommandGate(effect: CommandGateEffect) {
      db.prepare("INSERT INTO command_gate_effects (id, operation_id, position, round, request) VALUES (?, ?, ?, ?, ?)")
        .run(effect.id, effect.operationId, effect.position, effect.round, JSON.stringify(effect));
    },
    commandGateEffect(id: string) {
      const row = db.prepare("SELECT request, evidence FROM command_gate_effects WHERE id = ?")
        .get(id) as Parameters<typeof gateEffectRow>[0] | undefined;
      if (row) return gateEffectRow(row);
    },
    finishCommandGate(id: string, evidence: CommandGateEvidence) {
      db.prepare("UPDATE command_gate_effects SET evidence = ? WHERE id = ?").run(JSON.stringify(evidence), id);
    },
    finishGateRound(operationId: string, position: number, number: number, passed: boolean) {
      db.prepare("UPDATE gate_rounds SET state = ? WHERE operation_id = ? AND position = ? AND number = ?")
        .run(passed ? "passed" : "failed", operationId, position, number);
    },
    passVerifiedMilestone(operationId: string, position: number) {
      db.prepare(`UPDATE milestones SET state = 'passed', review_cycle_stop = CASE WHEN review_cycle_stop = 'failed-ci' THEN review_cycle_stop END
        WHERE operation_id = ? AND position = ? AND state = 'reached'`)
        .run(operationId, position);
    },
    planTasks(operationId: string) {
      return db.prepare("SELECT id FROM tasks WHERE operation_id = ? AND plan_key IS NOT NULL ORDER BY rowid")
        .all(operationId).map(row => task(row.id as string)!);
    },
    updatePlanTask({ id, role, instructions, workRepositoryId, planTask, state }: Omit<Task, "attemptId">) {
      db.prepare(`UPDATE tasks SET role = ?, instructions = ?, work_repository_id = ?, milestone_position = ?, plan_dependencies = ?, state = ?
        WHERE id = ?`).run(role, instructions, workRepositoryId ?? null, planTask!.milestone, JSON.stringify(planTask!.dependencies), state, id);
    },
    resetPlanReadiness(operationId: string) {
      db.prepare("UPDATE tasks SET state = 'pending' WHERE operation_id = ? AND plan_key IS NOT NULL AND state = 'ready'").run(operationId);
    },
    planAgents(operationId: string, role: string) {
      return db.prepare(`SELECT id FROM agents WHERE operation_id = ? AND role = ? AND role_kind = 'specialist'
        AND NOT EXISTS (SELECT 1 FROM retirements WHERE agent_id = agents.id) ORDER BY rowid DESC`)
        .all(operationId, role).map(row => agent(row.id as string)!);
    },
    pendingPlanMoves(operationId: string) {
      return !!db.prepare(`SELECT 1 FROM git_effects e JOIN tasks t ON e.task_id = t.id
        WHERE t.operation_id = ? AND e.result IS NULL AND json_extract(e.request, '$.kind') = 'move-workspace'`).get(operationId);
    },
    workspaceMoves(taskId: string, planVersion?: number) {
      return db.prepare(`SELECT request, result FROM git_effects WHERE task_id = ? AND json_extract(request, '$.kind') = 'move-workspace'
        AND json_extract(request, '$.planVersion') IS ? ORDER BY rowid`).all(taskId, planVersion ?? null).map(row => ({ request: JSON.parse(row.request as string) as MoveWorkspaceEffect,
        result: row.result === null ? null : JSON.parse(row.result as string) as WorkspaceMove }));
    },
    readyPlanTask(taskId: string) {
      db.prepare("UPDATE tasks SET state = 'ready' WHERE id = ? AND state = 'pending' AND plan_key IS NOT NULL").run(taskId);
    },
    operationsReadyForPlanning() {
      return db.prepare(`SELECT o.id AS operationId FROM operations o
        WHERE o.state = 'planning'
          AND EXISTS (SELECT 1 FROM work_repositories w WHERE w.goal_id = o.goal_id)
          AND NOT EXISTS (SELECT 1 FROM work_repositories w WHERE w.goal_id = o.goal_id AND w.checkout IS NULL)
          AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.operation_id = o.id AND t.planning = 1)
        ORDER BY o.rowid`).all() as { operationId: string }[];
    },
    pendingAdditions(operationId: string) {
      return db.prepare(`SELECT w.address, w.repository FROM git_effects e JOIN work_repositories w ON w.id = e.work_repository_id
        WHERE e.result IS NULL AND json_extract(e.request, '$.addToOperation') = ?`).all(operationId) as
        { address: string; repository: string }[];
    },
    attachRepository(id: number, goalId: string, operationId: string, position: number | undefined) {
      db.prepare("UPDATE work_repositories SET goal_id = ? WHERE id = ?").run(goalId, id);
      if (position !== undefined) db.prepare(`UPDATE milestones SET bases = json_insert(bases, '$[#]',
        json_object('repository', w.repository, 'base', w.start_commit)) FROM work_repositories w
        WHERE w.id = ? AND operation_id = ? AND position = ? AND bases IS NOT NULL`).run(id, operationId, position);
    },
    operationRepositoryOwner(workRepositoryId: number, addition?: string) {
      return db.prepare(`SELECT w.address, o.goal_id AS goalId, o.id AS operationId
        FROM work_repositories w JOIN operations o ON o.goal_id = w.goal_id OR o.id = ?
        WHERE w.id = ?`).get(addition ?? null, workRepositoryId) as
        { address: string; goalId: string; operationId: string } | undefined;
    },
    workRepositoryForGoal: (goalId: string) => readWorkRepository("goal_id", goalId),
    acceptGoal(id: string) {
      db.prepare("UPDATE goals SET state = 'accepted' WHERE id = ?").run(id);
      db.prepare("UPDATE work_repositories SET branch_reserved = 0 WHERE goal_id = ?").run(id);
    },
    retirementCandidates(goalId: string) {
      const operation = db.prepare("SELECT id, director_id FROM operations WHERE goal_id = ?").get(goalId);
      if (operation) return db.prepare(`SELECT id AS agentId FROM agents WHERE (id = ? OR operation_id = ?)
        AND NOT EXISTS (SELECT 1 FROM retirements WHERE agent_id = agents.id) ORDER BY rowid`)
        .all(operation.director_id, operation.id) as { agentId: string }[];
      return db.prepare(`SELECT s.id AS agentId FROM agents s WHERE s.role_kind = 'specialist'
        AND EXISTS (SELECT 1 FROM attempts a JOIN goals g ON g.task_id = a.task_id WHERE a.agent_id = s.id AND g.id = ?)
        AND NOT EXISTS (SELECT 1 FROM retirements r WHERE r.agent_id = s.id)
        AND NOT EXISTS (SELECT 1 FROM goals g JOIN tasks t ON t.id = g.task_id JOIN attempts a ON a.id = t.attempt_id
          WHERE a.agent_id = s.id AND g.state <> 'accepted') ORDER BY s.rowid`).all(goalId) as { agentId: string }[];
    },
    requestRetirement(agentId: string, goalId: string) {
      db.prepare("INSERT INTO retirements (agent_id, goal_id, block_closed) VALUES (?, ?, ?)")
        .run(agentId, goalId, Number(stopPhase(agentId) === "stopped"));
    },
    markBlockClosed(agentId: string) {
      db.prepare("UPDATE retirements SET block_closed = 1 WHERE agent_id = ?").run(agentId);
    },
    finishRetirement(agentId: string, at: number) {
      db.prepare("UPDATE retirements SET finished = 1 WHERE agent_id = ?").run(agentId);
      db.prepare("UPDATE agents SET block_id = NULL WHERE id = ?").run(agentId);
      db.prepare(`UPDATE messages SET requested = 0, cancelled_at = ? WHERE agent_id = ?
        AND acknowledged_at IS NULL AND cancelled_at IS NULL`).run(at, agentId);
    },
    agentWorkspaces(agentId: string) {
      return db.prepare("SELECT result FROM git_effects WHERE agent_id = ? AND result IS NOT NULL ORDER BY rowid")
        .all(agentId).map(row => JSON.parse(row.result as string) as Workspace);
    },
    branchReserved(repository: string, branch: string) {
      // Git cannot store both a ref and a directory of refs under that name.
      // A delivered branch stays in Teg's checkout after its Goal is accepted; only the exact name can be reused.
      return !!db.prepare(`SELECT 1 FROM work_repositories w WHERE repository = ? AND ((branch = ? AND branch_reserved = 1) OR
        ((substr(branch, 1, length(?) + 1) = ? || '/' OR substr(?, 1, length(branch) + 1) = branch || '/') AND
          (branch_reserved = 1 OR EXISTS (SELECT 1 FROM git_effects e WHERE e.work_repository_id = w.id
            AND json_extract(e.request, '$.kind') = 'deliver-branch' AND json_extract(e.result, '$.commit') IS NOT NULL))))`)
        .get(repository, branch, branch, branch, branch);
    },
    operationOutcome(operationId: string) {
      return db.prepare("SELECT summary FROM operation_outcomes WHERE operation_id = ?").get(operationId) as { summary: string } | undefined;
    },
    recordOperationOutcome(operationId: string, summary: string, at: number) {
      db.prepare("INSERT INTO operation_outcomes (operation_id, summary, at) VALUES (?, ?, ?)").run(operationId, summary, at);
    },
    reserveBranch(workRepositoryId: number, branch: string) {
      db.prepare("UPDATE work_repositories SET branch = ?, branch_reserved = 1 WHERE id = ?").run(branch, workRepositoryId);
    },
    readyGoal(goalId: string) {
      db.prepare("UPDATE goals SET state = 'ready' WHERE id = ?").run(goalId);
    },
    setDeliveredCheckout(workRepositoryId: number, checkout: string) {
      db.prepare("UPDATE work_repositories SET delivered_checkout = ? WHERE id = ?").run(checkout, workRepositoryId);
    },
    insertTask({ id, role, instructions, state, operationId, workRepositoryId, planning, planTask }: Omit<Task, "attemptId">) {
      db.prepare(`INSERT INTO tasks (id, role, instructions, state, operation_id, work_repository_id, planning,
        milestone_position, plan_key, plan_dependencies) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, role, instructions, state, operationId ?? null, workRepositoryId ?? null, Number(planning === true),
          planTask?.milestone ?? null, planTask?.key ?? null, planTask ? JSON.stringify(planTask.dependencies) : null);
    },
    insertWorkRepository(taskId: string | null, { goalId, repository, source, branch, startCommit, deliveryKind, address }:
      Pick<WorkRepository, "repository" | "source" | "branch" | "startCommit" | "deliveryKind"> & { goalId: string | null; address?: string }) {
      return Number(db.prepare(`INSERT INTO work_repositories
        (task_id, goal_id, repository, source, branch, branch_reserved, start_commit, result_commit, delivery_kind, address)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(taskId, goalId, repository, source, branch, Number(repository !== null && branch !== null),
          startCommit, startCommit, deliveryKind, address ?? null).lastInsertRowid);
    },
    setWorkCheckout(workRepositoryId: number, { repository, baseBranch, startCommit, ...checkout }: PreparedCheckout) {
      const work = db.prepare(`UPDATE work_repositories SET repository = ?, checkout = ?, base_branch = ?, start_commit = ?, result_commit = ?
        WHERE id = ? RETURNING task_id`).get(repository, JSON.stringify(checkout), baseBranch, startCommit, startCommit, workRepositoryId);
      if (work?.task_id) db.prepare("UPDATE tasks SET state = 'ready' WHERE id = ?").run(work.task_id);
    },
    requestGit(effect: GitEffect) {
      db.prepare(`INSERT INTO git_effects (id, task_id, work_repository_id, goal_id, agent_id, repository, request)
        VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .run(effect.id, "taskId" in effect ? effect.taskId : null, "workRepositoryId" in effect ? effect.workRepositoryId : null,
          "goalId" in effect ? effect.goalId : null, effect.kind === "create-workspace" ? effect.agentId : null,
          effect.kind === "create-workspace" ? effect.repository : null, JSON.stringify(effect));
    },
    gitEffect(id: string) {
      const row = db.prepare("SELECT request, result FROM git_effects WHERE id = ?").get(id) as
        { request: string; result: string | null } | undefined;
      if (row) return { request: JSON.parse(row.request) as GitEffect,
        result: row.result === null ? null : JSON.parse(row.result) as GitResult };
    },
    finishGit(id: string, result: GitResult) {
      db.prepare("UPDATE git_effects SET result = ? WHERE id = ?").run(JSON.stringify(result), id);
    },
    acceptedSummary(workRepositoryId: number, commit: string) {
      // A newer attempt may already be assigned when a queued push completes.
      const row = db.prepare(`SELECT json_extract(a.reported, '$.summary') AS summary FROM attempts a
        JOIN work_repositories w ON w.task_id = a.task_id
        WHERE w.id = ? AND a.outcome = 'done' AND json_extract(a.reported, '$.commit') = ? ORDER BY a.rowid LIMIT 1`)
        .get(workRepositoryId, commit);
      return row?.summary as string | undefined;
    },
    requestPullRequest(effect: PullRequestDelivery, at: number, blocked?: { error: string }) {
      // A revision is already at the draft when the push finishes, before its description is updated.
      db.prepare(`INSERT INTO pull_request_effects (id, work_repository_id, request, result, delivered_at) VALUES (?, ?, ?, ?,
        CASE WHEN EXISTS (SELECT 1 FROM pull_request_effects WHERE work_repository_id = ? AND json_extract(request, '$.branch') = ?
          AND json_extract(result, '$.nodeId') IS NOT NULL)
          THEN ? END)`)
        .run(effect.id, effect.workRepositoryId, JSON.stringify(effect), blocked ? JSON.stringify(blocked) : null, effect.workRepositoryId, effect.branch, at);
    },
    pullRequestEffect(id: string) {
      const row = db.prepare(`SELECT request, result, stage, ci, rerun, closed, delivered_at AS deliveredAt, retry_at AS retryAt,
        ${firstPullRequest} AS first FROM pull_request_effects pr WHERE id = ?`)
        .get(id) as { request: string; result: string | null; stage: PullRequestStage | null; first: number; closed: number;
          ci: string | null; rerun: string | null; deliveredAt: number | null; retryAt: number | null } | undefined;
      if (row) return { ...row, request: JSON.parse(row.request) as PullRequestDelivery,
        ci: row.ci === null ? null : JSON.parse(row.ci) as ForgeGate,
        rerun: row.rerun === null ? null : JSON.parse(row.rerun) as ForgeRerun,
        result: row.result === null ? null : JSON.parse(row.result) as PullRequestResult };
    },
    setForgeRerun(id: string, rerun: ForgeRerun | null) {
      db.prepare("UPDATE pull_request_effects SET rerun = ? WHERE id = ?").run(rerun === null ? null : JSON.stringify(rerun), id);
    },
    finishPullRequest(id: string, result: PullRequestRef, at: number) {
      db.prepare(`UPDATE pull_request_effects SET result = ?, error = NULL, retry_at = NULL,
        delivered_at = COALESCE(delivered_at, ?) WHERE id = ?`).run(JSON.stringify(result), at, id);
    },
    setForgeGate(id: string, gate: ForgeGate, stage: PullRequestStage, nextReadAt: number | null) {
      db.prepare("UPDATE pull_request_effects SET stage = ?, ci = ?, retry_at = ?, error = NULL, closed = 0 WHERE id = ?")
        .run(stage, JSON.stringify(gate), nextReadAt, id);
    },
    requestForgeLogs(effect: FetchForgeLogs) {
      db.prepare("INSERT INTO forge_failures (id, work_repository_id, request) VALUES (?, ?, ?)")
        .run(effect.id, effect.workRepositoryId, JSON.stringify(effect));
    },
    forgeFailure,
    finishForgeLogs(id: string, tails: ForgeLogTails) {
      db.prepare("UPDATE forge_failures SET tails = ? WHERE id = ?").run(JSON.stringify(tails), id);
    },
    latestForgeFailure(workRepositoryId: number) {
      return forgeFailureRow(db.prepare(`SELECT request, tails FROM forge_failures WHERE work_repository_id = ? ORDER BY rowid DESC LIMIT 1`)
        .get(workRepositoryId) as { request: string; tails: string | null } | undefined);
    },
    stopForgeGate(workRepositoryId: number) {
      // The Gate is kept, so that reading can resume if the attempt adds no commit.
      db.prepare(`UPDATE pull_request_effects SET stage = 'draft', retry_at = NULL, error = NULL, rerun = NULL
        WHERE work_repository_id = ? AND (stage = 'waiting' OR json_extract(rerun, '$.state') = 'requested')`).run(workRepositoryId);
    },
    restartForgeLimits(id: string, at: number) {
      db.prepare("UPDATE pull_request_effects SET delivered_at = ? WHERE id = ?").run(at, id);
    },
    closePullRequest(id: string) {
      db.prepare("UPDATE pull_request_effects SET closed = 1 WHERE id = ?").run(id);
    },
    deferPullRequest(id: string, error: string | null, retryAt: number) {
      db.prepare("UPDATE pull_request_effects SET error = ?, retry_at = ? WHERE id = ?").run(error, retryAt, id);
    },
    abandonPullRequest(id: string) {
      // An unfinished update must not block delivery to the replacement branch.
      db.prepare(`UPDATE pull_request_effects SET stage = 'draft', retry_at = NULL,
        result = COALESCE(result, '{"error":"Replaced by delivery to a new branch","superseded":true}') WHERE id = ?`).run(id);
    },
    setPullRequestStage(id: string, stage: PullRequestStage | null, retryAt: number | null = null) {
      db.prepare("UPDATE pull_request_effects SET stage = ?, error = NULL, retry_at = ?, closed = 0 WHERE id = ?").run(stage, retryAt, id);
    },
    requestReturnToDraft(workRepositoryId: number) {
      db.prepare("UPDATE pull_request_effects SET stage = 'return-to-draft' WHERE work_repository_id = ? AND stage = 'ready'").run(workRepositoryId);
    },
    pushBlockedByDraft(id: string) {
      return db.prepare(`SELECT 1 FROM git_effects WHERE id = ? AND EXISTS (${changingDraft})`).get(id) !== undefined;
    },
    latestPush: (workRepositoryId: number) => workPush(workRepositoryId, "latest"),
    deferPush(id: string, retryAt: number) {
      db.prepare("UPDATE git_effects SET retry_at = ? WHERE id = ?").run(retryAt, id);
    },
    deferBranchDelivery(id: string, error: string, retryAt: number) {
      db.prepare("UPDATE git_effects SET error = ?, retry_at = ? WHERE id = ?").run(error, retryAt, id);
    },
    latestBranchDelivery(workRepositoryId: number) {
      const row = db.prepare(`SELECT request, result FROM git_effects WHERE work_repository_id = ?
        AND json_extract(request, '$.kind') = 'deliver-branch' ORDER BY rowid DESC LIMIT 1`)
        .get(workRepositoryId) as { request: string; result: string | null } | undefined;
      if (row) return { request: JSON.parse(row.request) as DeliverBranchEffect,
        result: row.result === null ? null : JSON.parse(row.result) as BranchDelivery };
    },
    supersedeBranchDelivery(workRepositoryId: number) {
      db.prepare(`UPDATE git_effects SET result = '{"superseded":true}' WHERE work_repository_id = ? AND result IS NULL
        AND json_extract(request, '$.kind') = 'deliver-branch'`).run(workRepositoryId);
    },
    stopPushes(workRepositoryId: number, result: PushResult) {
      db.prepare(`UPDATE git_effects SET result = ? WHERE work_repository_id = ? AND result IS NULL
        AND json_extract(request, '$.kind') = 'push-branch'`).run(JSON.stringify(result), workRepositoryId);
    },
    insertAgent(agent: Agent) {
      const { sessionId, ...spec } = agent.spec;
      db.prepare(`INSERT INTO agents (id, role, role_kind, state, launch_number, conversation_id, launch_spec, provider, operation_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(agent.agentId, agent.role, agent.roleKind, agent.state, agent.launchNumber,
        sessionId, JSON.stringify(spec), agent.provider, agent.operationId ?? null);
    },
    startLaunch({ agentId, launchNumber }: LaunchIdentity) {
      db.prepare(`UPDATE agents SET launch_number = ?, state = 'starting', block_id = NULL, model_expires = NULL,
        settled_error = NULL, stop_phase = NULL WHERE id = ?`).run(launchNumber, agentId);
    },
    requestBlock(effect: CreateBlockEffect) {
      db.prepare("INSERT INTO effects (id, kind, agent_id, launch_number, session_label) VALUES (?, ?, ?, ?, ?)")
        .run(effect.id, effect.kind, effect.agentId, effect.launchNumber, effect.sessionLabel);
    },
    effect(id: string): Effect | undefined {
      return db.prepare(`SELECT ${effectColumns}, block_id AS blockId FROM effects WHERE id = ?`).get(id) as Effect | undefined;
    },
    finishBlock(effect: CreateBlockEffect, blockId: string) {
      db.prepare("UPDATE effects SET block_id = ? WHERE id = ?").run(blockId, effect.id);
      db.prepare("UPDATE agents SET block_id = ? WHERE id = ? AND launch_number = ?")
        .run(blockId, effect.agentId, effect.launchNumber);
    },
    setIdle(agentId: string) {
      db.prepare("UPDATE agents SET state = 'idle' WHERE id = ?").run(agentId);
    },
    appendEvent(event: Event) {
      db.prepare(`INSERT INTO events (agent_id, task_id, work_repository_id, goal_id, launch_number, probe_id, model_effect_id, message_id, error, kind, at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run("agentId" in event ? event.agentId : null, "taskId" in event ? event.taskId : null,
          "workRepositoryId" in event ? event.workRepositoryId : null, "goalId" in event ? event.goalId : null,
          "launchNumber" in event ? event.launchNumber : null, "probeId" in event ? event.probeId : null,
          "modelEffectId" in event ? event.modelEffectId : null, "messageId" in event ? event.messageId : null,
          "error" in event ? event.error : null, event.kind, event.at);
    },
  };
  type Tx = typeof tx;
  try {
    // SQLite requires foreign keys off while replacing a referenced table.
    db.exec("PRAGMA foreign_keys = OFF");
    transaction(() => {
      const version = db.prepare("PRAGMA user_version").get()?.user_version;
      if (version === 0) db.exec(initial);
      if (version === 0 || version === 1) db.exec(workspaces);
      if (version === 0 || version === 1 || version === 2) db.exec(sandboxProbes);
      if (version === 0 || version === 1 || version === 2 || version === 3) db.exec(modelTokens);
      if (version === 0 || version === 1 || version === 2 || version === 3 || version === 4) db.exec(`${taskMessages}\nPRAGMA user_version = 5;`);
      if (typeof version === "number" && version >= 0 && version <= 5) db.exec(`${taskOutcomes}\nPRAGMA user_version = 6;`);
      if (typeof version === "number" && version >= 0 && version <= 6) db.exec(`${reportJournal}\nPRAGMA user_version = 7;`);
      if (typeof version === "number" && version >= 0 && version <= 7) db.exec(rexSessionLabel);
      if (typeof version === "number" && version >= 0 && version <= 8) db.exec(checkoutFailures);
      if (typeof version === "number" && version >= 0 && version <= 9) db.exec(cancelledDelivery);
      if (typeof version === "number" && version >= 0 && version <= 10) db.exec(taskStates);
      if (typeof version === "number" && version >= 0 && version <= 11) db.exec(taskLaunchFailures);
      if (typeof version === "number" && version >= 0 && version <= 12) db.exec(goals);
      if (typeof version === "number" && version >= 0 && version <= 13) db.exec(taskBase);
      if (typeof version === "number" && version >= 0 && version <= 14) {
        db.exec(goalAcceptance);
      }
      if (typeof version === "number" && version >= 0 && version <= 15) db.exec(reportGoal);
      if (typeof version === "number" && version >= 0 && version <= 16) db.exec(notices);
      if (typeof version === "number" && version >= 0 && version <= 17) db.exec(sendBack);
      if (typeof version === "number" && version >= 0 && version <= 18) db.exec(commitPolicy);
      if (typeof version === "number" && version >= 0 && version <= 19) db.exec(forgeDelivery);
      if (typeof version === "number" && version >= 0 && version <= 20) {
        db.exec(pullRequests);
      }
      if (typeof version === "number" && version >= 0 && version <= 21) db.exec(forgeGate);
      if (typeof version === "number" && version >= 0 && version <= 22) db.exec(ciReads);
      if (typeof version === "number" && version >= 0 && version <= 23) db.exec(forgeLogs);
      if (typeof version === "number" && version >= 0 && version <= 24) db.exec(ciReruns);
      if (typeof version === "number" && version >= 0 && version <= 25) {
        db.exec(forgeGateWaivers);
      }
      if (typeof version === "number" && version >= 0 && version <= 26) db.exec(branchDeliveryFailures);
      if (typeof version === "number" && version >= 0 && version <= 27) db.exec(workRepositories);
      if (typeof version === "number" && version >= 0 && version <= 28) db.exec(agentStops);
      if (typeof version === "number" && version >= 0 && version <= 29) {
        db.exec(workDelivery);
        if (db.prepare("PRAGMA foreign_key_check").get()) throw new Error("Record migration violated foreign keys");
      }
      if (typeof version === "number" && version >= 0 && version <= 30) db.exec(settledAttemptFailures);
      if (typeof version === "number" && version >= 0 && version <= 31) db.exec(operations);
      if (typeof version === "number" && version >= 0 && version <= 32) db.exec(planningTasks);
      if (typeof version === "number" && version >= 0 && version <= 33) db.exec(plans);
      if (typeof version === "number" && version >= 0 && version <= 34) {
        db.exec(acceptPlans);
        if (db.prepare("PRAGMA foreign_key_check").get()) throw new Error("Record migration violated foreign keys");
      }
      if (typeof version === "number" && version >= 0 && version <= 35) db.exec(planExecution);
      if (typeof version === "number" && version >= 0 && version <= 36) {
        db.exec(planAmendments);
        if (db.prepare("PRAGMA foreign_key_check").get()) throw new Error("Record migration violated foreign keys");
      }
      if (typeof version === "number" && version >= 0 && version <= 37) {
        db.exec(commandGates);
        if (db.prepare("PRAGMA foreign_key_check").get()) throw new Error("Record migration violated foreign keys");
      }
      if (typeof version === "number" && version >= 0 && version <= 38) db.exec(gateRepeats);
      if (typeof version === "number" && version >= 0 && version <= 39) db.exec(verdictGates);
      if (typeof version === "number" && version >= 0 && version <= 40) db.exec(reviewCycleLimits);
      if (typeof version === "number" && version >= 0 && version <= 41) db.exec(milestoneGateWaivers);
      if (typeof version === "number" && version >= 0 && version <= 42) db.exec(operationOutcomes);
      if (typeof version === "number" && version >= 0 && version <= 43) db.exec(closedPullRequests);
      if (typeof version === "number" && version >= 0 && version <= 44) db.exec(ciReviewCycleStops);
      if (typeof version === "number" && version >= 0 && version <= 45) db.exec(interruptedAttempts);
      else if (version !== 46) throw new Error(`Unsupported Record schema: ${version}`);
      return { ok: true };
    });
    db.exec("PRAGMA foreign_keys = ON");
  } catch (error) {
    db.close();
    throw error;
  }
  return {
    agent, task, workRepository, workRepositoryById, operation, operationWorkRepositories, operationStatuses, deliveredCommits, attempt, message, transaction,
    waitingForWorkspace, sandboxProbe, launchModelStatus, retirement,
    stopPhase, latestPlan, planVersion, waitingOperationLaunches, launchCompletions,
    repositorySources: () => (db.prepare("SELECT DISTINCT source FROM work_repositories ORDER BY source").all() as { source: string }[])
      .map(row => row.source),
    forgeLogTails: (id: string) => forgeFailure(id)?.tails,
    agentBlocks: (agentId: string) => db.prepare(`SELECT id, session_label AS sessionLabel, block_id AS blockId
      FROM effects WHERE agent_id = ? ORDER BY launch_number`).all(agentId) as
      { id: string; sessionLabel: string; blockId: string | null }[],
    keptWorkspaces: (): Status["keptWorkspaces"] => db.prepare(`SELECT e.request, e.result FROM git_effects e
      WHERE (json_extract(e.result, '$.removed') = 0 OR json_extract(e.result, '$.moved') = 0)
        AND NOT EXISTS (SELECT 1 FROM git_effects later WHERE later.rowid > e.rowid AND later.result IS NOT NULL
          AND json_extract(later.request, '$.kind') IN ('move-workspace', 'remove-workspace')
          AND json_extract(later.request, '$.path') = json_extract(e.request, '$.path')) ORDER BY e.rowid`).all().map(row => {
      const { agentId, path, branch } = JSON.parse(row.request as string) as RemoveWorkspaceEffect | MoveWorkspaceEffect;
      return { agentId, path, branch, changes: JSON.parse(row.result as string).changes as string[] };
    }),
    goalStatuses: (): Status["goals"] => (db.prepare(`SELECT g.id, g.title, g.state, g.task_id AS taskId,
      w.branch, w.delivered_checkout AS checkout,
      (SELECT e.error FROM git_effects e WHERE e.work_repository_id = w.id AND e.result IS NULL
        AND json_extract(e.request, '$.kind') = 'deliver-branch') AS deliveryError,
      CASE WHEN a.outcome = 'done' THEN COALESCE(json_extract(a.reported, '$.commit'),
        CASE WHEN EXISTS (SELECT 1 FROM git_effects e WHERE e.work_repository_id = w.id) THEN w.result_commit END) END AS resultCommit
      FROM goals g JOIN tasks t ON t.id = g.task_id LEFT JOIN attempts a ON a.id = t.attempt_id
      LEFT JOIN work_repositories w ON w.goal_id = g.id ORDER BY g.rowid`).all() as
      (Omit<Status["goals"][number], "delivery" | "deliveryError" | "acceptCommits"> & { branch: string | null; checkout: string | null; deliveryError: string | null })[])
      .map(({ branch, checkout, deliveryError, ...row }) => ({ ...row, delivery: branch && checkout ? { branch, checkout } : null,
        ...(deliveryError !== null && { deliveryError }) })),
    pushStatus(taskId: string) {
      const work = workRepository(taskId);
      return work && pushStatus(work.id);
    },
    pullRequestStatus(taskId: string) {
      const work = workRepository(taskId);
      return work && pullRequestStatus(work.id);
    },
    /** The pull request link, also while a later delivery to it is unfinished. */
    pullRequestUrl(taskId: string) {
      return db.prepare(`SELECT json_extract(result, '$.url') AS url FROM pull_request_effects
        WHERE work_repository_id = (SELECT id FROM work_repositories WHERE task_id = ?)
          AND json_extract(result, '$.url') IS NOT NULL ORDER BY rowid DESC LIMIT 1`).get(taskId)?.url as string | undefined;
    },
    taskStatuses: () => db.prepare(`SELECT t.id, t.state, t.role, a.agent_id AS agentId, t.operation_id AS operationId,
      t.attempt_id AS attemptId, t.plan_key AS planKey, t.milestone_position AS milestone, w.repository,
      w.base_branch AS baseBranch, w.start_commit AS startCommit,
      w.result_commit AS resultCommit, e.error AS checkoutError,
      json_extract(a.reported, '$.result') AS reportedResult, a.outcome, a.failure_reason AS failureReason FROM tasks t
      LEFT JOIN work_repositories w ON w.task_id = t.id OR w.id = t.work_repository_id
      LEFT JOIN attempts a ON a.id = t.attempt_id
      LEFT JOIN events e ON e.task_id = t.id AND e.kind = 'checkout-failed' ORDER BY t.rowid`).all()
      .map(({ checkoutError, failureReason, operationId, planKey, milestone, repository, ...row }) => ({ ...row,
        ...(checkoutError !== null && { resultCommit: null, checkoutError }), ...(failureReason !== null && { failureReason }),
        ...(operationId !== null && { operationId }), ...(planKey !== null && { planTask: { key: planKey, milestone, repository } }),
      })) as Omit<Status["tasks"][number], "push" | "pullRequest">[],
    agentWithLocalSocketGrant: () => db.prepare(`SELECT id FROM agents
      WHERE json_type(launch_spec, '$.confinement.localSockets') = 'true' ORDER BY rowid LIMIT 1`).get()?.id as string | undefined,
    agentStatuses: () => {
      const agents = db.prepare(`SELECT ${agentStatus}, role_kind AS roleKind, provider, ${failedLaunch} AS launchFailed
        FROM agents ORDER BY rowid`).all() as (Omit<Status["agents"][number], "launchRetry"> & { provider: ModelProvider; launchFailed: 0 | 1 })[];
      const errors = new Map<ModelProvider, string | null>();
      return agents.map(({ provider, launchFailed, ...agent }): Status["agents"][number] => {
        if (!errors.has(provider)) errors.set(provider, renewalCompletions(provider, 1)[0]?.error ?? null);
        const renewalError = errors.get(provider) ?? null;
        return { ...agent, ...(launchFailed ? { launchError: "model-login-failed" } : {}),
          ...(renewalError === null ? {} : { renewalError }) };
      });
    },
    readyTasks: () => (db.prepare(`SELECT id FROM tasks WHERE state = 'ready' AND plan_key IS NULL
      AND NOT EXISTS (SELECT 1 FROM verdict_tasks v WHERE v.task_id = tasks.id) ORDER BY rowid`)
      .all() as { id: string }[]).map(({ id }) => id),
    workspace: (agentId: string, repository: string) => workspaceIntent(agentId, repository) ?? undefined,
    ciReadPending: (id: string, readAt: number) => db.prepare(`SELECT 1 FROM pull_request_effects
      WHERE id = ? AND stage = 'waiting' AND retry_at = ? AND ${forgeDeliveryActive("work_repository_id")}`).get(id, readAt) !== undefined,
    pullRequestStagePending: (id: string, stage: "mark-ready" | "draft", readAt?: number) => db.prepare(`SELECT 1 FROM pull_request_effects
      WHERE id = ? AND stage = ? AND (? IS NULL OR retry_at = ?) AND ${forgeDeliveryActive("work_repository_id")}`)
      .get(id, stage, readAt ?? null, readAt ?? null) !== undefined,
    ciRerunPending: (id: string, rerunId: string) => db.prepare(`SELECT 1 FROM pull_request_effects
      WHERE id = ? AND json_extract(rerun, '$.state') = 'requested' AND json_extract(rerun, '$.rerunId') = ?`)
      .get(id, rerunId) !== undefined,
    pendingEffects: (now = Number.MAX_SAFE_INTEGER) => [
      ...db.prepare(`SELECT ${modelColumns} FROM model_effects WHERE result IS NULL ORDER BY rowid`)
        .all().map(row => { const { result: _, ...effect } = modelRow(row); return effect; }),
      ...db.prepare(`SELECT ${effectColumns} FROM effects WHERE block_id IS NULL AND EXISTS (
        SELECT 1 FROM agents a WHERE a.id = effects.agent_id AND a.launch_number = effects.launch_number AND a.stop_phase IS NULL)
        AND NOT EXISTS (
        SELECT 1 FROM model_effects m WHERE m.block_effect_id = effects.id
          AND (m.result IS NULL OR json_extract(m.result, '$.error') IS NOT NULL))
        AND NOT EXISTS (SELECT 1 FROM retirements r WHERE r.agent_id = effects.agent_id) ORDER BY rowid`)
        .all().map(row => ({ ...row }) as CreateBlockEffect),
      ...(db.prepare(`SELECT id AS agentId, launch_number AS launchNumber, stop_phase = 'disconnecting' AS blockClosed
        FROM agents WHERE stop_phase IN ('closing', 'disconnecting') ORDER BY rowid`).all() as (LaunchIdentity & { blockClosed: 0 | 1 })[])
        .map(stop => ({ ...stop, id: stop.agentId, kind: "stop-agent" as const })),
      ...(db.prepare(`SELECT ${retirementColumns} FROM retirements WHERE finished = 0 ORDER BY rowid`).all() as Retirement[])
        .map(retirement => ({ ...retirement, id: retirement.agentId, kind: "retire-agent" as const })),
      ...db.prepare(`SELECT request FROM git_effects WHERE result IS NULL AND (retry_at IS NULL OR retry_at <= ?)
        AND (json_extract(request, '$.after') IS NULL OR (NOT EXISTS (${changingDraft}) AND EXISTS (SELECT 1 FROM git_effects previous
          WHERE previous.id = json_extract(git_effects.request, '$.after') AND json_extract(previous.result, '$.status') = 'pushed')))
        ORDER BY rowid`).all(now).map(row => JSON.parse(row.request as string) as GitEffect),
      ...db.prepare(`SELECT request, result, stage, retry_at,
          (SELECT task_id IS NULL FROM work_repositories WHERE id = pr.work_repository_id) AS operation,
          (SELECT json_extract(previous.result, '$.number') FROM pull_request_effects previous
          WHERE previous.work_repository_id = pr.work_repository_id
          AND json_extract(previous.request, '$.branch') = json_extract(pr.request, '$.branch')
          AND json_extract(previous.result, '$.nodeId') IS NOT NULL
          ORDER BY previous.rowid DESC LIMIT 1) AS recorded FROM pull_request_effects pr WHERE (retry_at IS NULL OR retry_at <= ?)
        AND ((result IS NULL AND ${firstPullRequest}) OR (json_extract(result, '$.nodeId') IS NOT NULL
          AND (stage IS NULL OR stage = 'return-to-draft' OR (${forgeDeliveryActive("pr.work_repository_id")}
            AND (stage IN ('waiting', 'mark-ready') OR (stage = 'draft' AND retry_at IS NOT NULL)))))) ORDER BY rowid`).all(now).map(row => {
        const request = JSON.parse(row.request as string) as PullRequestDelivery;
        if (row.result === null) return { ...request, ...(row.recorded !== null && { recorded: row.recorded as number }) };
        if (row.stage === null) return { ...request, kind: "inspect-workflows" as const };
        const { number, nodeId } = JSON.parse(row.result as string) as PullRequestRef;
        if (row.stage === "draft") return { ...request, kind: "read-pull-request" as const, number, readAt: row.retry_at as number };
        if (row.stage === "waiting") return { ...request, kind: "read-ci" as const, readAt: row.retry_at as number,
          ...(row.operation && { number }) };
        return { ...request, kind: "set-pull-request-draft" as const, number, nodeId, draft: row.stage === "return-to-draft" };
      }),
      ...db.prepare(`SELECT request, rerun FROM pull_request_effects WHERE json_extract(rerun, '$.state') = 'requested' ORDER BY rowid`)
        .all().map(row => {
          const { id, workRepositoryId, repository, commit } = JSON.parse(row.request as string) as PullRequestDelivery;
          const { rerunId, runs } = JSON.parse(row.rerun as string) as Extract<ForgeRerun, { state: "requested" }>;
          return { kind: "rerun-failed-ci" as const, id, workRepositoryId, repository, commit, rerunId, runs };
        }),
      ...db.prepare("SELECT request FROM forge_failures WHERE tails IS NULL ORDER BY rowid")
        .all().map(row => JSON.parse(row.request as string) as FetchForgeLogs),
      ...db.prepare("SELECT request FROM command_gate_effects WHERE evidence IS NULL ORDER BY rowid")
        .all().map(row => JSON.parse(row.request as string) as CommandGateEffect),
      ...db.prepare(`SELECT id, agent_id AS agentId, message, forge_files, attachment FROM messages
        WHERE requested = 1 AND cancelled_at IS NULL ORDER BY rowid`).all().map(({ id, agentId, message, forge_files, attachment }): SendMessageEffect => {
        const files = attachment === null ? null : JSON.parse(attachment as string) as AgentFile | AgentFile[];
        return {
          kind: "send-message", id: id as string, agentId: agentId as string | null, message: JSON.parse(message as string) as AgentMessage,
          ...(forge_files !== null && { forgeFiles: JSON.parse(forge_files as string) as ForgeMessageFiles }),
          ...(files && (Array.isArray(files) ? { attachments: files } : { attachment: files })),
        };
      }),
    ],
    // Keep the existing event view for Chief-managed Tasks; task-free events expose their owner.
    events: () => db.prepare(`SELECT e.kind, e.agent_id AS agentId, COALESCE(e.task_id, w.task_id, g.task_id) AS taskId,
      CASE WHEN w.task_id IS NULL THEN e.work_repository_id END AS workRepositoryId,
      CASE WHEN g.task_id IS NULL THEN e.goal_id END AS goalId,
      e.launch_number AS launchNumber, e.probe_id AS probeId, e.model_effect_id AS modelEffectId, e.message_id AS messageId,
      e.error, e.at FROM events e LEFT JOIN work_repositories w ON w.id = e.work_repository_id
      LEFT JOIN goals g ON g.id = e.goal_id ORDER BY e.sequence`)
      .all().map(row => Object.fromEntries(Object.entries(row).filter(([, value]) => value !== null)) as RecordedEvent),
    close: () => db.close(),
  };
}

export type RecordStore = ReturnType<typeof openRecord>;
export type Tx = Parameters<Parameters<RecordStore["transaction"]>[0]>[0];
