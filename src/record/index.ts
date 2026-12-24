import { DatabaseSync } from "node:sqlite";
import type {
  CheckoutError, CIResultRef, CopyRejection, ForgeGateFailure, ForgeGateWaiver, JournalReport, LaunchIdentity, LaunchSpec, ReportOutcome, SandboxProbeResult, Status,
  Notice, TaskMessage, TaskState,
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

export type ModelProvider = "openai-codex" | "github-copilot";
export type ModelTokenResult = { expires: number } | { error: string };
export type ModelTokenEffect = { kind: "model-token"; id: string; provider: ModelProvider;
  targets: LaunchIdentity[]; blockEffectId: string | null };

export type RoleKind = Status["agents"][number]["roleKind"];
export type Agent = LaunchIdentity & {
  role: string;
  roleKind: RoleKind;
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
};
type WorkRepository = {
  repository: string | null; source: string;
  baseBranch: string | null; startCommit: string | null; resultCommit: string | null;
  checkout: Checkout | null; deliveryKind: "local" | "github";
};
type OutcomeReport = Omit<ReportOutcome, "attemptId">;
export type CommitMetadata = { author: GitIdentity; committer: GitIdentity; message: string };
export type CopyCommitResult = { status: "accepted"; commits: readonly CommitMetadata[] } |
  { status: Exclude<CopyRejection, "invalid-commit-identity" | "invalid-commit-message"> };
type Assignment = { id: string; taskId: string; agentId: string };
export type Attempt = Assignment & { reported: OutcomeReport | null; outcome: OutcomeReport["result"] | CopyRejection | null };
type AgentMessage = TaskMessage | Notice;
export type ForgeMessageFiles = { failureId: string; logs: { name: string; jobId: number }[]; report?: { name: string; text: string } };
export type SendMessageEffect = { kind: "send-message"; id: string; agentId: string | null; message: AgentMessage;
  forgeFiles?: ForgeMessageFiles };
// Effects from Records predating Goals lack the resolved repository.
export type FetchCheckoutEffect = { kind: "fetch-checkout"; id: string; taskId: string; source: string; repository?: string };
export type CreateWorkspaceEffect = Workspace & {
  kind: "create-workspace"; id: string; taskId: string; agentId: string; repository: string;
  commit: string; launchNumber: number; identity?: GitIdentity;
};
type CopyCommitEffect = {
  kind: "copy-commit"; id: string; taskId: string; attemptId: string; repository: string;
  gitDir: string; commit: string; base: string;
};
export type BranchDelivery = { branch: string; gitDir: string; commit: string };
type DeliverBranchEffect = BranchDelivery & { kind: "deliver-branch"; id: string; taskId: string; repository: string };
type RemoveWorkspaceEffect = Workspace & { kind: "remove-workspace"; id: string; taskId: string; agentId: string };
export type WorkspaceRemoval = { removed: true } | { removed: false; changes: string[] };
export type PushBranch = { repository: string; branch: string; commit: string; lastPushed: string | null };
export type PushResult = { status: "pushed" | "remote-branch-changed" | "push-failed" };
type PushEffect = PushBranch & { kind: "push-branch"; id: string; taskId: string; after: string | null };
type GitEffect = FetchCheckoutEffect | CreateWorkspaceEffect | CopyCommitEffect | DeliverBranchEffect | PushEffect | RemoveWorkspaceEffect;
type GitResult = Workspace | CheckoutResult | { status: "accepted" | CopyRejection } | BranchDelivery | { superseded: true } | WorkspaceRemoval | PushResult;
export type PullRequestDelivery = { kind: "deliver-pull-request"; id: string; taskId: string; repository: string;
  branch: string; baseBranch: string; commit: string; title: string; body: string;
  /** The number of the Task's pull request, once an earlier delivery has recorded it. */
  recorded?: number };
export type PullRequestRef = { number: number; nodeId: string; url: string };
export type PullRequestResult = PullRequestRef | { error: string };
export type DraftResult = { draft: boolean } | { error: string };
export type FetchForgeLogs = { kind: "fetch-forge-logs"; id: string; taskId: string; attemptId: string; repository: string;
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
type Retirement = { agentId: string; taskId: string; blockClosed: 0 | 1; finished: 0 | 1 };
type Goal = { id: string; taskId: string; title: string; repository: string | null; branch: string | null };
type Event = { at: number } & (
  | (LaunchIdentity & { kind: "agent-launch" | "block-created" | "agent-idle" | "agent-working" |
    "agent-settled" | "agent-stop-requested" | "agent-stop-block-closed" | "agent-stopped" })
  | { kind: "task-created" | "goal-created" | "goal-ready" | "goal-accepted" | "checkout-fetched"; taskId: string }
  | { kind: "checkout-failed"; taskId: string; error: CheckoutError }
  | { kind: "branch-pushed" | "pull-request-delivered" | "forge-gate-waiting" |
    "forge-gate-pending" | "forge-gate-passed" | "forge-gate-failed" | "forge-gate-waived" | "pull-request-ready" | "pull-request-drafted"; taskId: string }
  | { kind: "branch-push-failed"; taskId: string; error: "remote-branch-changed" | "push-failed" }
  | { kind: "pull-request-failed" | "branch-delivery-failed"; taskId: string; error: string }
  | { kind: "task-launch-failed"; taskId: string; agentId: string; error: "model-login-failed" }
  | { kind: "workspace-requested" | "workspace-created" | "task-assigned" | "task-sent-back" |
    "outcome-reported" | "outcome-accepted" | "outcome-rejected" | "agent-block-closed" | "agent-retired" |
    "workspace-kept" | "workspace-removed"; taskId: string; agentId: string }
  | (LaunchIdentity & { kind: "message-send-requested" | "message-sent" | "message-acknowledged"; messageId: string })
  | { kind: "sandbox-probe-requested" | "sandbox-probe-finished"; probeId: string }
  | { kind: "model-token-requested" | "model-token-issued"; modelEffectId: string }
  | { kind: "model-token-failed"; modelEffectId: string; error: string }
);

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
  const retirementColumns = "agent_id AS agentId, task_id AS taskId, block_closed AS blockClosed, finished";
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
      provider, model_expires AS modelExpires,
      conversation_id, launch_spec, block_id AS blockId FROM agents WHERE id = ?`).get(id) as
      (Omit<Agent, "spec"> & { conversation_id: string; launch_spec: string }) | undefined;
    if (!row) return;
    const { conversation_id, launch_spec, ...agent } = row;
    return { ...agent, spec: { ...JSON.parse(launch_spec) as Omit<LaunchSpec, "sessionId">, sessionId: conversation_id } };
  }
  function task(id: string): Task | undefined {
    const row = db.prepare("SELECT id, role, instructions, attempt_id AS attemptId, state FROM tasks WHERE id = ?").get(id) as Task | undefined;
    if (row) return { ...row };
  }
  function workRepository(taskId: string): WorkRepository | undefined {
    const row = db.prepare(`SELECT repository, source, base_branch AS baseBranch, start_commit AS startCommit,
      result_commit AS resultCommit, checkout, delivery_kind AS deliveryKind FROM work_repositories WHERE task_id = ?`).get(taskId) as
      (Omit<WorkRepository, "checkout" | "repository"> & ({ checkout: null; repository: string | null } |
        { checkout: string; repository: string })) | undefined;
    if (row) return { ...row, checkout: row.checkout === null ? null :
      { ...JSON.parse(row.checkout) as Omit<Checkout, "repository">, repository: row.repository } };
  }
  function forgeFailureRow(row: { request: string; tails: string | null } | undefined) {
    if (row) return { request: JSON.parse(row.request) as FetchForgeLogs,
      tails: row.tails === null ? null : JSON.parse(row.tails) as ForgeLogTails };
  }
  function forgeFailure(id: string) {
    return forgeFailureRow(db.prepare("SELECT request, tails FROM forge_failures WHERE id = ?")
      .get(id) as { request: string; tails: string | null } | undefined);
  }
  function taskPush(taskId: string, order: "latest" | "active") {
    const row = db.prepare(`SELECT request, result, retry_at AS retryAt FROM git_effects
      WHERE task_id = ? AND json_extract(request, '$.kind') = 'push-branch'
      ORDER BY ${order === "latest" ? "rowid DESC" : "result IS NOT NULL, CASE WHEN result IS NULL THEN rowid ELSE -rowid END"}
      LIMIT 1`).get(taskId) as { request: string; result: string | null; retryAt: number | null } | undefined;
    if (row) return { request: JSON.parse(row.request) as PushEffect, retryAt: row.retryAt,
      result: row.result === null ? null : JSON.parse(row.result) as PushResult };
  }
  // Serialize descriptions for a Task, including when an older update is deferred.
  const firstPullRequest = `NOT EXISTS (SELECT 1 FROM pull_request_effects previous
    WHERE previous.task_id = pr.task_id AND previous.result IS NULL AND previous.rowid < pr.rowid)`;
  // A push must not overtake an unfinished change to the pull request's draft state.
  const changingDraft = `SELECT 1 FROM pull_request_effects pr
    WHERE pr.task_id = git_effects.task_id AND pr.stage IN ('mark-ready', 'return-to-draft')`;
  function goalForTask(taskId: string) {
    return db.prepare("SELECT id, branch, state, title FROM goals WHERE task_id = ?")
      .get(taskId) as { id: string; branch: string | null; state: Status["goals"][number]["state"]; title: string } | undefined;
  }
  function attempt(id: string): Attempt | undefined {
    const row = db.prepare(`SELECT id, task_id AS taskId, agent_id AS agentId, reported, outcome FROM attempts WHERE id = ?`)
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
    return !!db.prepare("SELECT 1 FROM git_effects WHERE agent_id = ? AND result IS NULL").get(agentId);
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
  function launchModelStatus({ agentId, launchNumber }: LaunchIdentity) {
    const row = db.prepare(`SELECT m.result FROM model_effects m JOIN effects b ON b.id = m.block_effect_id
      WHERE b.agent_id = ? AND b.launch_number = ?`).get(agentId, launchNumber);
    if (!row) return "ready"; // A block recorded before credential issuance was introduced.
    if (row.result === null) return "pending";
    return "error" in JSON.parse(row.result as string) ? "failed" : "ready";
  }
  const tx = {
    agent, task, workRepository, attempt, message, workspaceIntent, waitingForWorkspace, sandboxProbe, launchModelStatus, retirement,
    stopPhase,
    lastMessageSent({ agentId, launchNumber }: LaunchIdentity) {
      return db.prepare(`SELECT message_id FROM events WHERE agent_id = ? AND launch_number = ? AND kind = 'message-sent'
        ORDER BY sequence DESC LIMIT 1`).get(agentId, launchNumber)?.message_id as string | undefined;
    },
    setSettled(agentId: string, error: boolean | null) {
      db.prepare("UPDATE agents SET settled_error = ? WHERE id = ?").run(error === null ? null : Number(error), agentId);
    },
    stopCandidates() {
      return db.prepare(`SELECT id AS agentId, launch_number AS launchNumber FROM agents
        WHERE role_kind <> 'chief' AND state = 'idle' AND block_id IS NOT NULL AND settled_error IS NOT NULL
          AND stop_phase IS NULL AND NOT ${pendingMessages}
          AND NOT EXISTS (SELECT 1 FROM attempts a WHERE a.agent_id = agents.id AND a.outcome IS NULL)
          AND NOT EXISTS (SELECT 1 FROM retirements r WHERE r.agent_id = agents.id) ORDER BY rowid`).all() as LaunchIdentity[];
    },
    setStopPhase(agentId: string, phase: StopPhase) {
      db.prepare(`UPDATE agents SET stop_phase = ?, block_id = CASE WHEN ? = 'stopped' THEN NULL ELSE block_id END
        WHERE id = ?`).run(phase, phase, agentId);
    },
    stoppedAgentsWithMessages() {
      return db.prepare(`SELECT id AS agentId FROM agents WHERE stop_phase = 'stopped' AND ${pendingMessages}
        AND NOT EXISTS (SELECT 1 FROM retirements r WHERE r.agent_id = agents.id) ORDER BY rowid`).all() as { agentId: string }[];
    },
    chief() {
      const row = db.prepare("SELECT id FROM agents WHERE role_kind = 'chief'").get();
      return row && agent(row.id as string);
    },
    previousBlock({ agentId, launchNumber }: LaunchIdentity) {
      return db.prepare(`SELECT block_id FROM effects WHERE agent_id = ? AND launch_number < ? AND block_id IS NOT NULL
        ORDER BY launch_number DESC LIMIT 1`).get(agentId, launchNumber)?.block_id as string | undefined;
    },
    idleAgents(role: string) {
      return (db.prepare(`SELECT id FROM agents WHERE role = ? AND state = 'idle' AND stop_phase IS NULL AND NOT ${assigned}
        AND NOT EXISTS (SELECT 1 FROM retirements r WHERE r.agent_id = agents.id) ORDER BY rowid`)
        .all(role) as { id: string }[]).map(({ id }) => agent(id)!);
    },
    failedLaunchAgents() {
      return db.prepare(`SELECT id FROM agents WHERE ${failedLaunch} AND ${assigned}`).all() as { id: string }[];
    },
    unreportedAssignment(agentId: string) {
      return db.prepare(`SELECT a.id, a.task_id AS taskId FROM attempts a JOIN tasks t ON t.attempt_id = a.id
        WHERE a.agent_id = ? AND t.state = 'assigned' AND a.reported IS NULL AND a.outcome IS NULL`).get(agentId) as
        Pick<Assignment, "id" | "taskId"> | undefined;
    },
    assignTask(attempt: Assignment) {
      db.prepare("INSERT INTO attempts (id, task_id, agent_id) VALUES (?, ?, ?)").run(attempt.id, attempt.taskId, attempt.agentId);
      db.prepare("UPDATE tasks SET attempt_id = ?, state = 'assigned' WHERE id = ?").run(attempt.id, attempt.taskId);
    },
    attemptAndAgentIds() {
      return db.prepare("SELECT id FROM attempts UNION SELECT id FROM agents").all().map(row => row.id as string);
    },
    goalAndTaskIds() {
      return db.prepare("SELECT id FROM goals UNION SELECT id FROM tasks").all().map(row => row.id as string);
    },
    lastAppliedReport(agentId: string) {
      return db.prepare("SELECT sequence FROM applied_reports WHERE agent_id = ? ORDER BY sequence DESC LIMIT 1")
        .get(agentId)?.sequence as number | undefined;
    },
    appliedReport(agentId: string, sequence: number) {
      const row = db.prepare(`SELECT r.report, g.id AS goalId, g.task_id AS taskId FROM applied_reports r
        LEFT JOIN goals g ON g.id = r.goal_id WHERE r.agent_id = ? AND r.sequence = ?`).get(agentId, sequence);
      if (row) return { report: JSON.parse(row.report as string) as JournalReport,
        result: row.goalId === null ? undefined : { goalId: row.goalId as string, taskId: row.taskId as string } };
    },
    recordAppliedReport(agentId: string, report: JournalReport, goalId?: string) {
      db.prepare("INSERT INTO applied_reports (agent_id, sequence, report, goal_id) VALUES (?, ?, ?, ?)")
        .run(agentId, report.sequence, JSON.stringify(report), goalId ?? null);
    },
    setReported(attemptId: string, report: OutcomeReport) {
      db.prepare("UPDATE attempts SET reported = ? WHERE id = ?").run(JSON.stringify(report), attemptId);
    },
    finishOutcome(attemptId: string, outcome: NonNullable<Attempt["outcome"]>) {
      db.prepare("UPDATE attempts SET outcome = ? WHERE id = ?").run(outcome, attemptId);
    },
    reopenTask(taskId: string, instructions: string) {
      db.prepare("UPDATE tasks SET state = 'ready', instructions = ? WHERE id = ?").run(instructions, taskId);
      db.prepare("UPDATE goals SET state = 'open', delivered_checkout = NULL WHERE task_id = ?").run(taskId);
    },
    finishTask(taskId: string, state: "done" | "failed", commit?: string) {
      if (commit !== undefined) db.prepare("UPDATE work_repositories SET result_commit = ? WHERE task_id = ?").run(commit, taskId);
      db.prepare("UPDATE tasks SET state = ? WHERE id = ?").run(state, taskId);
    },
    requestMessage(agentId: string | null, message: AgentMessage, files?: ForgeMessageFiles) {
      db.prepare("INSERT INTO messages (id, agent_id, message, forge_files) VALUES (?, ?, ?, ?)")
        .run(message.id, agentId, JSON.stringify(message), files ? JSON.stringify(files) : null);
    },
    addressChiefNotices(agentId: string) {
      db.prepare("UPDATE messages SET agent_id = ? WHERE agent_id IS NULL").run(agentId);
    },
    cancelTaskDelivery(agentId: string, attemptId: string, at: number) {
      db.prepare(`UPDATE messages SET requested = 0, cancelled_at = ? WHERE agent_id = ? AND acknowledged_at IS NULL
        AND cancelled_at IS NULL AND json_extract(message, '$.attemptId') = ?`).run(at, agentId, attemptId);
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
    insertGoal(goal: Goal) {
      db.prepare("INSERT INTO goals (id, task_id, title, repository, branch) VALUES (?, ?, ?, ?, ?)")
        .run(goal.id, goal.taskId, goal.title, goal.repository, goal.branch);
    },
    goalForTask,
    goalById(id: string) {
      return db.prepare("SELECT task_id AS taskId, state FROM goals WHERE id = ?")
        .get(id) as { taskId: string; state: Status["goals"][number]["state"] } | undefined;
    },
    goalAcceptance(id: string) {
      return db.prepare(`SELECT g.task_id AS taskId, g.state,
        CASE WHEN a.outcome = 'done' AND (g.delivered_checkout IS NOT NULL OR
          (SELECT pr.stage = 'ready' AND json_extract(pr.request, '$.commit') = w.result_commit
           FROM pull_request_effects pr WHERE pr.task_id = t.id ORDER BY pr.rowid DESC LIMIT 1))
        THEN w.result_commit END AS commitId
        FROM goals g JOIN tasks t ON t.id = g.task_id LEFT JOIN attempts a ON a.id = t.attempt_id
        LEFT JOIN work_repositories w ON w.task_id = t.id WHERE g.id = ?`)
        .get(id) as { taskId: string; state: Status["goals"][number]["state"]; commitId: string | null } | undefined;
    },
    acceptGoal(id: string) {
      db.prepare("UPDATE goals SET state = 'accepted' WHERE id = ?").run(id);
    },
    retirementCandidates(taskId: string) {
      return db.prepare(`SELECT s.id AS agentId FROM agents s WHERE s.role_kind = 'specialist'
        AND EXISTS (SELECT 1 FROM attempts a WHERE a.agent_id = s.id AND a.task_id = ?)
        AND NOT EXISTS (SELECT 1 FROM retirements r WHERE r.agent_id = s.id)
        AND NOT EXISTS (SELECT 1 FROM goals g JOIN tasks t ON t.id = g.task_id JOIN attempts a ON a.id = t.attempt_id
          WHERE a.agent_id = s.id AND g.state <> 'accepted') ORDER BY s.rowid`).all(taskId) as { agentId: string }[];
    },
    requestRetirement(agentId: string, taskId: string) {
      db.prepare("INSERT INTO retirements (agent_id, task_id, block_closed) VALUES (?, ?, ?)")
        .run(agentId, taskId, Number(stopPhase(agentId) === "stopped"));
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
      return !!db.prepare(`SELECT 1 FROM goals WHERE repository = ? AND ((branch = ? AND state <> 'accepted') OR
        ((substr(branch, 1, length(?) + 1) = ? || '/' OR substr(?, 1, length(branch) + 1) = branch || '/') AND
          (state <> 'accepted' OR EXISTS (SELECT 1 FROM git_effects e WHERE e.task_id = goals.task_id
            AND json_extract(e.request, '$.kind') = 'deliver-branch' AND json_extract(e.result, '$.commit') IS NOT NULL))))`)
        .get(repository, branch, branch, branch, branch);
    },
    readyGoal(taskId: string, checkout: string | null) {
      db.prepare("UPDATE goals SET state = 'ready', delivered_checkout = ? WHERE task_id = ?").run(checkout, taskId);
    },
    insertTask({ id, role, instructions, state }: Omit<Task, "attemptId">) {
      db.prepare("INSERT INTO tasks (id, role, instructions, state) VALUES (?, ?, ?, ?)").run(id, role, instructions, state);
    },
    insertWorkRepository(taskId: string, { repository, source, startCommit, deliveryKind }:
      Pick<WorkRepository, "repository" | "source" | "startCommit" | "deliveryKind">) {
      db.prepare(`INSERT INTO work_repositories (task_id, repository, source, start_commit, result_commit, delivery_kind)
        VALUES (?, ?, ?, ?, ?, ?)`).run(taskId, repository, source, startCommit, startCommit, deliveryKind);
    },
    setCheckout(taskId: string, { repository, baseBranch, startCommit, ...checkout }: PreparedCheckout) {
      db.prepare(`UPDATE work_repositories SET repository = ?, checkout = ?, base_branch = ?, start_commit = ?, result_commit = ? WHERE task_id = ?`)
        .run(repository, JSON.stringify(checkout), baseBranch, startCommit, startCommit, taskId);
      db.prepare("UPDATE tasks SET state = 'ready' WHERE id = ?").run(taskId);
    },
    requestGit(effect: GitEffect) {
      db.prepare("INSERT INTO git_effects (id, task_id, agent_id, repository, request) VALUES (?, ?, ?, ?, ?)")
        .run(effect.id, effect.taskId, effect.kind === "create-workspace" ? effect.agentId : null,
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
    acceptedSummary(taskId: string, commit: string) {
      // A newer attempt may already be assigned when a queued push completes.
      const row = db.prepare(`SELECT json_extract(reported, '$.summary') AS summary FROM attempts
        WHERE task_id = ? AND outcome = 'done' AND json_extract(reported, '$.commit') = ? ORDER BY rowid LIMIT 1`)
        .get(taskId, commit);
      return row?.summary as string | undefined;
    },
    requestPullRequest(effect: PullRequestDelivery, at: number, blocked?: { error: string }) {
      // A revision is already at the draft when the push finishes, before its description is updated.
      db.prepare(`INSERT INTO pull_request_effects (id, task_id, request, result, delivered_at) VALUES (?, ?, ?, ?,
        CASE WHEN EXISTS (SELECT 1 FROM pull_request_effects WHERE task_id = ? AND json_extract(result, '$.nodeId') IS NOT NULL)
          THEN ? END)`)
        .run(effect.id, effect.taskId, JSON.stringify(effect), blocked ? JSON.stringify(blocked) : null, effect.taskId, at);
    },
    pullRequestEffect(id: string) {
      const row = db.prepare(`SELECT request, result, stage, ci, rerun, delivered_at AS deliveredAt, retry_at AS retryAt,
        ${firstPullRequest} AS first FROM pull_request_effects pr WHERE id = ?`)
        .get(id) as { request: string; result: string | null; stage: PullRequestStage | null; first: number;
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
      db.prepare("UPDATE pull_request_effects SET stage = ?, ci = ?, retry_at = ?, error = NULL WHERE id = ?")
        .run(stage, JSON.stringify(gate), nextReadAt, id);
    },
    requestForgeLogs(effect: FetchForgeLogs) {
      db.prepare("INSERT INTO forge_failures (id, attempt_id, request) VALUES (?, ?, ?)")
        .run(effect.id, effect.attemptId, JSON.stringify(effect));
    },
    forgeFailure,
    finishForgeLogs(id: string, tails: ForgeLogTails) {
      db.prepare("UPDATE forge_failures SET tails = ? WHERE id = ?").run(JSON.stringify(tails), id);
    },
    latestForgeFailure(taskId: string) {
      return forgeFailureRow(db.prepare(`SELECT request, tails FROM forge_failures
        WHERE attempt_id IN (SELECT id FROM attempts WHERE task_id = ?) ORDER BY rowid DESC LIMIT 1`)
        .get(taskId) as { request: string; tails: string | null } | undefined);
    },
    stopForgeGate(taskId: string) {
      // The Gate is kept, so that reading can resume if the attempt adds no commit.
      db.prepare(`UPDATE pull_request_effects SET stage = 'draft', retry_at = NULL, error = NULL, rerun = NULL
        WHERE task_id = ? AND (stage = 'waiting' OR json_extract(rerun, '$.state') = 'requested')`).run(taskId);
    },
    restartForgeLimits(id: string, at: number) {
      db.prepare("UPDATE pull_request_effects SET delivered_at = ? WHERE id = ?").run(at, id);
    },
    deferPullRequest(id: string, error: string, retryAt: number) {
      db.prepare("UPDATE pull_request_effects SET error = ?, retry_at = ? WHERE id = ?").run(error, retryAt, id);
    },
    setPullRequestStage(id: string, stage: PullRequestStage | null) {
      db.prepare("UPDATE pull_request_effects SET stage = ?, error = NULL, retry_at = NULL WHERE id = ?").run(stage, id);
    },
    requestReturnToDraft(taskId: string) {
      db.prepare("UPDATE pull_request_effects SET stage = 'return-to-draft' WHERE task_id = ? AND stage = 'ready'").run(taskId);
    },
    pushBlockedByDraft(id: string) {
      return db.prepare(`SELECT 1 FROM git_effects WHERE id = ? AND EXISTS (${changingDraft})`).get(id) !== undefined;
    },
    latestPush: (taskId: string) => taskPush(taskId, "latest"),
    deferPush(id: string, retryAt: number) {
      db.prepare("UPDATE git_effects SET retry_at = ? WHERE id = ?").run(retryAt, id);
    },
    deferBranchDelivery(id: string, error: string, retryAt: number) {
      db.prepare("UPDATE git_effects SET error = ?, retry_at = ? WHERE id = ?").run(error, retryAt, id);
    },
    latestBranchDelivery(taskId: string) {
      const row = db.prepare(`SELECT request, result FROM git_effects WHERE task_id = ?
        AND json_extract(request, '$.kind') = 'deliver-branch' ORDER BY rowid DESC LIMIT 1`)
        .get(taskId) as { request: string; result: string | null } | undefined;
      if (row) return { request: JSON.parse(row.request) as DeliverBranchEffect,
        result: row.result === null ? null : JSON.parse(row.result) as BranchDelivery };
    },
    supersedeBranchDelivery(taskId: string) {
      db.prepare(`UPDATE git_effects SET result = '{"superseded":true}' WHERE task_id = ? AND result IS NULL
        AND json_extract(request, '$.kind') = 'deliver-branch'`).run(taskId);
    },
    stopPushes(taskId: string, result: PushResult) {
      db.prepare(`UPDATE git_effects SET result = ? WHERE task_id = ? AND result IS NULL
        AND json_extract(request, '$.kind') = 'push-branch'`).run(JSON.stringify(result), taskId);
    },
    insertAgent(agent: Agent) {
      const { sessionId, ...spec } = agent.spec;
      db.prepare(`INSERT INTO agents (id, role, role_kind, state, launch_number, conversation_id, launch_spec, provider)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(agent.agentId, agent.role, agent.roleKind, agent.state, agent.launchNumber,
        sessionId, JSON.stringify(spec), agent.provider);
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
      db.prepare(`INSERT INTO events (agent_id, task_id, launch_number, probe_id, model_effect_id, message_id, error, kind, at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run("agentId" in event ? event.agentId : null, "taskId" in event ? event.taskId : null,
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
      if (typeof version === "number" && version >= 0 && version <= 28) {
        db.exec(agentStops);
        if (db.prepare("PRAGMA foreign_key_check").get()) throw new Error("Record migration violated foreign keys");
      } else if (version !== 29) throw new Error(`Unsupported Record schema: ${version}`);
      return { ok: true };
    });
    db.exec("PRAGMA foreign_keys = ON");
  } catch (error) {
    db.close();
    throw error;
  }
  return {
    agent, task, workRepository, goalForTask, attempt, message, transaction, waitingForWorkspace, sandboxProbe, launchModelStatus, retirement,
    stopPhase,
    forgeLogTails: (id: string) => forgeFailure(id)?.tails,
    agentBlocks: (agentId: string) => db.prepare(`SELECT id, session_label AS sessionLabel, block_id AS blockId
      FROM effects WHERE agent_id = ? ORDER BY launch_number`).all(agentId) as
      { id: string; sessionLabel: string; blockId: string | null }[],
    keptWorkspaces: (): Status["keptWorkspaces"] => db.prepare(`SELECT request, result FROM git_effects
      WHERE json_extract(result, '$.removed') = 0 ORDER BY rowid`).all().map(row => {
      const { agentId, path, branch } = JSON.parse(row.request as string) as RemoveWorkspaceEffect;
      return { agentId, path, branch, changes: JSON.parse(row.result as string).changes as string[] };
    }),
    goalStatuses: (): Status["goals"] => (db.prepare(`SELECT g.id, g.title, g.state, g.task_id AS taskId,
      g.branch, g.delivered_checkout AS checkout,
      (SELECT e.error FROM git_effects e WHERE e.task_id = t.id AND e.result IS NULL
        AND json_extract(e.request, '$.kind') = 'deliver-branch') AS deliveryError,
      CASE WHEN a.outcome = 'done' THEN COALESCE(json_extract(a.reported, '$.commit'),
        CASE WHEN EXISTS (SELECT 1 FROM git_effects e WHERE e.task_id = t.id
          AND json_extract(e.request, '$.kind') IN ('deliver-branch', 'push-branch')) THEN w.result_commit END) END AS resultCommit
      FROM goals g JOIN tasks t ON t.id = g.task_id LEFT JOIN attempts a ON a.id = t.attempt_id
      LEFT JOIN work_repositories w ON w.task_id = t.id ORDER BY g.rowid`).all() as
      (Omit<Status["goals"][number], "delivery" | "deliveryError"> & { branch: string | null; checkout: string | null; deliveryError: string | null })[])
      .map(({ branch, checkout, deliveryError, ...row }) => ({ ...row, delivery: branch && checkout ? { branch, checkout } : null,
        ...(deliveryError !== null && { deliveryError }) })),
    pushStatus(taskId: string): Status["tasks"][number]["push"] {
      const push = taskPush(taskId, "active");
      if (!push) return;
      const { request: { branch, commit }, retryAt, result } = push;
      return { branch, commit, state: result?.status === "pushed" ? "pushed" : result ? "stopped" : retryAt !== null ? "retrying" : "pending" };
    },
    pullRequestStatus(taskId: string): Status["tasks"][number]["pullRequest"] {
      const row = db.prepare(`SELECT result, stage, error, ci, rerun FROM pull_request_effects WHERE task_id = ?
        ORDER BY CASE WHEN stage IN ('mark-ready', 'return-to-draft') THEN 0 WHEN result IS NULL THEN 1 ELSE 2 END,
          CASE WHEN result IS NULL THEN rowid ELSE -rowid END LIMIT 1`)
        .get(taskId) as { result: string | null; stage: PullRequestStage | null; error: string | null;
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
      if (row.error !== null && row.stage !== "waiting") return { state: "retrying", error: row.error, ...cleared, ...status };
      if (row.result === null) return { state: "pending" };
      const result = JSON.parse(row.result) as PullRequestResult;
      if ("error" in result) return { state: "stopped", error: result.error };
      const { url } = result;
      if (row.stage === "ready" || row.stage === "return-to-draft") return { state: "ready", url, ...cleared, ...status };
      if (gate?.state === "waived") return { state: "draft", url, forgeGate: "waived", forgeGateWaiver: gate.waiver, ...status };
      if (gate?.state === "failed") return { state: "draft", url, forgeGate: "failed", forgeGateFailure: gate.failure, ...status };
      return { state: "draft", url, ...(gate && { forgeGate: gate.state }),
        ...(row.error !== null && { forgeGateError: row.error }), ...status };
    },
    /** The link of the Task's pull request, also while a later delivery to it is unfinished. */
    pullRequestUrl(taskId: string) {
      return db.prepare(`SELECT json_extract(result, '$.url') AS url FROM pull_request_effects
        WHERE task_id = ? AND json_extract(result, '$.url') IS NOT NULL ORDER BY rowid DESC LIMIT 1`).get(taskId)?.url as string | undefined;
    },
    taskStatuses: () => db.prepare(`SELECT t.id, t.state, t.role, a.agent_id AS agentId,
      t.attempt_id AS attemptId, w.base_branch AS baseBranch, w.start_commit AS startCommit,
      w.result_commit AS resultCommit, e.error AS checkoutError,
      json_extract(a.reported, '$.result') AS reportedResult, a.outcome FROM tasks t
      LEFT JOIN work_repositories w ON w.task_id = t.id LEFT JOIN attempts a ON a.id = t.attempt_id
      LEFT JOIN events e ON e.task_id = t.id AND e.kind = 'checkout-failed' ORDER BY t.rowid`).all()
      .map(({ checkoutError, ...row }) => checkoutError === null ? row : { ...row, resultCommit: null, checkoutError }) as Omit<Status["tasks"][number], "push" | "pullRequest">[],
    agentStatuses: () => {
      const agents = db.prepare(`SELECT ${agentStatus}, role_kind AS roleKind, provider, ${failedLaunch} AS launchFailed
        FROM agents ORDER BY rowid`).all() as (Status["agents"][number] & { provider: ModelProvider; launchFailed: 0 | 1 })[];
      const errors = new Map<ModelProvider, string | null>();
      return agents.map(({ provider, launchFailed, ...agent }): Status["agents"][number] => {
        if (!errors.has(provider)) errors.set(provider, renewalCompletions(provider, 1)[0]?.error ?? null);
        const renewalError = errors.get(provider) ?? null;
        return { ...agent, ...(launchFailed ? { launchError: "model-login-failed" } : {}),
          ...(renewalError === null ? {} : { renewalError }) };
      });
    },
    readyTasks: () => (db.prepare("SELECT id FROM tasks WHERE state = 'ready' ORDER BY rowid")
      .all() as { id: string }[]).map(({ id }) => id),
    workspace: (agentId: string, repository: string) => workspaceIntent(agentId, repository) ?? undefined,
    ciReadPending: (id: string, readAt: number) => db.prepare(`SELECT 1 FROM pull_request_effects
      WHERE id = ? AND stage = 'waiting' AND retry_at = ?`).get(id, readAt) !== undefined,
    ciRerunPending: (id: string, rerunId: string) => db.prepare(`SELECT 1 FROM pull_request_effects
      WHERE id = ? AND json_extract(rerun, '$.state') = 'requested' AND json_extract(rerun, '$.rerunId') = ?`)
      .get(id, rerunId) !== undefined,
    pendingEffects: (now = Number.MAX_SAFE_INTEGER) => [
      ...db.prepare(`SELECT ${modelColumns} FROM model_effects WHERE result IS NULL ORDER BY rowid`)
        .all().map(row => { const { result: _, ...effect } = modelRow(row); return effect; }),
      ...db.prepare(`SELECT ${effectColumns} FROM effects WHERE block_id IS NULL AND NOT EXISTS (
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
      ...db.prepare(`SELECT request, result, stage, retry_at, (SELECT json_extract(previous.result, '$.number') FROM pull_request_effects previous
          WHERE previous.task_id = pr.task_id AND json_extract(previous.result, '$.nodeId') IS NOT NULL
          ORDER BY previous.rowid DESC LIMIT 1) AS recorded FROM pull_request_effects pr WHERE (retry_at IS NULL OR retry_at <= ?)
        AND ((result IS NULL AND ${firstPullRequest}) OR (json_extract(result, '$.nodeId') IS NOT NULL
          AND (stage IS NULL OR stage IN ('waiting', 'mark-ready', 'return-to-draft')))) ORDER BY rowid`).all(now).map(row => {
        const request = JSON.parse(row.request as string) as PullRequestDelivery;
        if (row.result === null) return { ...request, ...(row.recorded !== null && { recorded: row.recorded as number }) };
        if (row.stage === null) return { ...request, kind: "inspect-workflows" as const };
        if (row.stage === "waiting") return { ...request, kind: "read-ci" as const, readAt: row.retry_at as number };
        const { number, nodeId } = JSON.parse(row.result as string) as PullRequestRef;
        return { ...request, kind: "set-pull-request-draft" as const, number, nodeId, draft: row.stage === "return-to-draft" };
      }),
      ...db.prepare(`SELECT request, rerun FROM pull_request_effects WHERE json_extract(rerun, '$.state') = 'requested' ORDER BY rowid`)
        .all().map(row => {
          const { id, taskId, repository, commit } = JSON.parse(row.request as string) as PullRequestDelivery;
          const { rerunId, runs } = JSON.parse(row.rerun as string) as Extract<ForgeRerun, { state: "requested" }>;
          return { kind: "rerun-failed-ci" as const, id, taskId, repository, commit, rerunId, runs };
        }),
      ...db.prepare("SELECT request FROM forge_failures WHERE tails IS NULL ORDER BY rowid")
        .all().map(row => JSON.parse(row.request as string) as FetchForgeLogs),
      ...db.prepare(`SELECT id, agent_id AS agentId, message, forge_files FROM messages
        WHERE requested = 1 AND cancelled_at IS NULL ORDER BY rowid`).all().map(({ id, agentId, message, forge_files }): SendMessageEffect => ({
        kind: "send-message", id: id as string, agentId: agentId as string | null, message: JSON.parse(message as string) as AgentMessage,
        ...(forge_files !== null && { forgeFiles: JSON.parse(forge_files as string) as ForgeMessageFiles }),
      })),
    ],
    events: () => db.prepare(`SELECT kind, agent_id AS agentId, task_id AS taskId,
      launch_number AS launchNumber, probe_id AS probeId, model_effect_id AS modelEffectId, message_id AS messageId,
      error, at FROM events ORDER BY sequence`)
      .all().map(row => Object.fromEntries(Object.entries(row).filter(([, value]) => value !== null)) as Event),
    close: () => db.close(),
  };
}

export type RecordStore = ReturnType<typeof openRecord>;
export type Tx = Parameters<Parameters<RecordStore["transaction"]>[0]>[0];
