import { isDeepStrictEqual } from "node:util";
import { parseDocument } from "yaml";
import { agentCommandFrameLimit, composedDefinitionError, journalReport, ProtocolError, reportOutcome as outcomeSchema, validate } from "../../protocol/index.ts";
import type { CopyRejection, JournalReport, LaunchIdentity, ReportOutcome } from "../../protocol/index.ts";
import type { BranchDelivery, CopyCommitResult, DraftResult, PullRequestResult, PushResult, Tx } from "../../record/index.ts";
import type { Git } from "../ports.ts";
import { recordSettled } from "./agent-stop.ts";
import { amendPlan } from "./amend-plan.ts";
import { finishVerdictTask, recordVerdict, repeatFailedGates } from "./command-gate.ts";
import { finishOperationDelivery, recordClosure, releaseDrafts, reportDeliveryBlocker, reportOperationOutcome, requestDelivery, resumeOperationCI } from "./delivery.ts";
import type { BranchChecks } from "./delivery.ts";
import { currentDelivery, currentResult, rerunFailedCI, resumeForgeGate, waiveOperationForgeGate } from "./forge-gate.ts";
import type { KernelOptions } from "./launch.ts";
import { requestTaskNotice } from "./notice.ts";
import { addOperationRepository, escalateOperation, sendOperationInstruction, startOperation } from "./operation.ts";
import type { OperationRepositories } from "./operation.ts";
import { finishPlanSegment } from "./plan-execution.ts";
import { ok, reject } from "./result.ts";
import { reviewPlan } from "./review-plan.ts";
import { submitPlan } from "./submit-plan.ts";
import { createGoal, mentionsInternalReference, sendBackTask } from "./task.ts";

function authorize(tx: Tx, { agentId, launchNumber }: LaunchIdentity, role: "chief" | "director" | "specialist" | "any") {
  const agent = tx.agent(agentId);
  if (agent?.launchNumber !== launchNumber) return reject("launch-mismatch");
  return role === "any" || agent.roleKind === role ? ok(undefined) : reject("invalid-message");
}

export type ReportPreflight = Awaited<ReturnType<Git["identify"]>> | OperationRepositories | BranchChecks;

export function applyReport(tx: Tx, identity: LaunchIdentity, input: JournalReport, options: KernelOptions,
  identified?: ReportPreflight, launchesAllowed = false) {
  try { validate(journalReport, input); }
  catch (error) {
    if (error instanceof ProtocolError) {
      if (input.kind === "start-operation" && input.composedDefinition !== undefined) {
        const detail = composedDefinitionError(input.composedDefinition);
        if (detail) return reject("invalid-message", detail.slice(0, 2048));
      }
      return reject("invalid-message");
    }
    throw error;
  }
  if (Buffer.byteLength(JSON.stringify(input)) > agentCommandFrameLimit(input.kind)) return reject("invalid-message");
  const caller = authorize(tx, identity, input.kind === "agent-settled" ? "any"
    : input.kind === "report-outcome" || input.kind === "submit-plan" || input.kind === "report-verdict" ? "specialist"
      : input.kind === "escalate-operation" || input.kind === "accept-plan" || input.kind === "return-plan" ||
        input.kind === "amend-plan" || input.kind === "repeat-failed-gates" || input.kind === "report-operation-outcome" ||
        input.kind === "deliver-again" || input.kind === "rerun-operation-ci" || input.kind === "waive-operation-forge-gate" ? "director" : "chief");
  if (!caller.ok) return caller;
  const { agentId } = identity;
  const previous = tx.appliedReport(agentId, input.sequence);
  if (previous) return isDeepStrictEqual(previous.report, input) ? ok(previous.result) : reject("invalid-message");
  // Rejected entries may leave gaps; only exact replays can go backwards.
  if (input.sequence <= (tx.lastAppliedReport(agentId) ?? 0)) return reject("invalid-message");
  if (input.kind === "report-operation-outcome" || input.kind === "deliver-again") {
    const result = reportOperationOutcome(tx, agentId, input, identified && "branches" in identified ? identified : undefined, options);
    if (result.ok) tx.recordAppliedReport(agentId, input);
    return result;
  }
  if (identified && "branches" in identified) return reject("invalid-message");
  if (input.kind === "create-goal") {
    const { title, role, instructions, repository } = input;
    if (repository && (!identified || "repositories" in identified)) return reject("invalid-message");
    const result = createGoal(tx, { title, role, instructions, repository: repository && identified && !("repositories" in identified) ? {
      source: repository.address, branch: repository.branch, keepLocal: repository.keepLocal, ...identified,
    } : undefined }, options);
    if (result.ok) tx.recordAppliedReport(agentId, input, result.value.goalId);
    return result;
  }
  if (input.kind === "start-operation") {
    if (!launchesAllowed) return reject("sandbox-probe-failed");
    if (!identified || !("repositories" in identified)) return reject("invalid-message");
    const result = startOperation(tx, input, identified, options);
    if (result.ok) tx.recordAppliedReport(agentId, input, result.value.goalId, result.value);
    return result;
  }
  if (input.kind === "add-operation-repository") {
    if (!identified || "repositories" in identified) return reject("invalid-message");
    const result = addOperationRepository(tx, input, identified, options);
    if (result.ok) tx.recordAppliedReport(agentId, input);
    return result;
  }
  if (input.kind === "send-operation-instruction") {
    const result = sendOperationInstruction(tx, input, options);
    if (result.ok) tx.recordAppliedReport(agentId, input);
    return result;
  }
  if (input.kind === "escalate-operation" || input.kind === "accept-plan" || input.kind === "return-plan" || input.kind === "amend-plan") {
    const result = input.kind === "escalate-operation" ? escalateOperation(tx, identity, input, options)
      : input.kind === "amend-plan" ? amendPlan(tx, agentId, input, options) : reviewPlan(tx, agentId, input, options);
    if (result.ok) tx.recordAppliedReport(agentId, input);
    return result;
  }
  if (input.kind === "repeat-failed-gates" || input.kind === "waive-operation-forge-gate") {
    const result = input.kind === "repeat-failed-gates" ? repeatFailedGates(tx, agentId, input, options)
      : waiveOperationForgeGate(tx, agentId, input, options);
    if (result.ok) tx.recordAppliedReport(agentId, input);
    return result;
  }
  if (input.kind === "send-back-task" || input.kind === "rerun-failed-ci" || input.kind === "rerun-operation-ci") {
    const result = input.kind === "send-back-task" ? sendBackTask(tx, input, options) : rerunFailedCI(tx, agentId, input, options);
    if (result.ok) tx.recordAppliedReport(agentId, input);
    return result;
  }
  if (input.kind === "agent-settled" || input.kind === "submit-plan") {
    const result = input.kind === "agent-settled" ? recordSettled(tx, identity, input, options) : submitPlan(tx, agentId, input, options);
    if (result.ok) tx.recordAppliedReport(agentId, input);
    return result;
  }
  if (input.kind === "report-verdict") {
    const result = recordVerdict(tx, agentId, input, options);
    if (result.ok) tx.recordAppliedReport(agentId, input);
    return result;
  }
  const { version: _, kind: _kind, sequence: _sequence, ...outcome } = input;
  const result = recordOutcome(tx, agentId, outcome, options);
  if (result.ok) tx.recordAppliedReport(agentId, input);
  return result;
}

export function reportOutcome(tx: Tx, identity: LaunchIdentity, input: ReportOutcome, options: KernelOptions) {
  const caller = authorize(tx, identity, "specialist");
  if (!caller.ok) return caller;
  try { validate(outcomeSchema, input); }
  catch (error) { if (error instanceof ProtocolError) return reject("invalid-message"); throw error; }
  return recordOutcome(tx, identity.agentId, input, options, true);
}

function recordOutcome(tx: Tx, agentId: string, { attemptId, ...report }: ReportOutcome, options: KernelOptions,
  allowDuplicate = false) {
  const { result, commit } = report;
  const attempt = tx.attempt(attemptId);
  if (!attempt || attempt.agentId !== agentId) return reject("not-current-attempt");
  const task = tx.task(attempt.taskId);
  if (!task || task.attemptId !== attemptId) return reject("not-current-attempt");
  if (attempt.reported) return allowDuplicate && isDeepStrictEqual(attempt.reported, report)
    ? ok(undefined) : reject("already-reported");
  if (task.state !== "assigned") return reject("invalid-message");
  if (task.planning && result === "done") return reject("use-submit-plan");
  const verdict = tx.verdictTask(task.id);
  if (verdict) {
    if (commit !== undefined) return reject("invalid-message");
    if (result === "done") return reject("use-report-verdict");
    tx.setReported(attemptId, report);
    tx.finishOutcome(attemptId, result);
    tx.appendEvent({ kind: "outcome-reported", taskId: task.id, agentId, at: options.clock.now() });
    finishVerdictTask(tx, verdict, { reason: `${result === "blocked" ? "Blocked" : "Failed"}: ${report.summary}` }, options);
    return ok(undefined);
  }
  const work = tx.taskWorkRepository(task);
  if (commit !== undefined && (!work?.checkout || !work.resultCommit)) return reject("invalid-message");
  if (result === "done" && !task.planTask && work?.deliveryKind === "github") {
    const goal = tx.goalForTask(task.id);
    const ids = referenceIds(tx, task.id, goal?.id);
    if (mentionsInternalReference(report.summary, ids)) return reject("pull-request-summary-mentions-teg-or-id");
    if (report.summary.includes("\0")) return reject("invalid-message");
  }
  tx.setReported(attemptId, report);
  if (result === "done" && commit && work?.checkout && work.resultCommit) {
    const { repository, gitDir } = work.checkout;
    tx.requestGit({ kind: "copy-commit", id: options.newId(), taskId: task.id, attemptId, repository, gitDir,
      commit, base: work.resultCommit });
  } else {
    tx.finishOutcome(attemptId, result);
    if (result !== "blocked") tx.finishTask(task.id, result);
  }
  const at = options.clock.now();
  tx.appendEvent({ kind: "outcome-reported", taskId: task.id, agentId, at });
  if (!task.planTask || result !== "done") requestTaskNotice(tx, task.id, result === "done" ? `Attempt reported done${commit ? ` with commit ${commit}` : ""}.`
    : `Attempt reported ${result}: ${report.summary}`, options);
  if (result === "done" && !commit) {
    finishPlanSegment(tx, task, options);
    const goal = tx.goalForTask(task.id);
    if (goal) finishWithoutNewCommit(tx, goal, work?.id, options);
  }
  return ok(undefined);
}

function referenceIds(tx: Tx, taskId: string, goalId: string | undefined) {
  return [taskId, ...(goalId ? [goalId] : []), ...tx.attemptAndAgentIds()];
}

type Goal = NonNullable<ReturnType<Tx["goalById"]>>;

function goalReady(tx: Tx, goal: Goal, result: string, options: KernelOptions) {
  if (goal.taskId === null) return finishOperationDelivery(tx, tx.operationIdForGoal(goal.id)!, options);
  tx.readyGoal(goal.id);
  tx.appendEvent({ kind: "goal-ready", goalId: goal.id, at: options.clock.now() });
  requestTaskNotice(tx, goal.taskId, `Goal ready; ${result}`, options);
}

function localBranchReady(tx: Tx, goal: Goal, { workRepositoryId, branch, gitDir }: BranchDelivery & { workRepositoryId: number },
  options: KernelOptions) {
  tx.setDeliveredCheckout(workRepositoryId, gitDir);
  goalReady(tx, goal, `branch ${branch} in ${gitDir}.`, options);
}

/** The commit delivered before, if any, stays the result. An unfinished delivery makes the Goal ready when it completes. */
function finishWithoutNewCommit(tx: Tx, goal: Goal, workRepositoryId: number | undefined, options: KernelOptions) {
  const branch = workRepositoryId === undefined ? undefined : tx.latestBranchDelivery(workRepositoryId);
  const push = workRepositoryId === undefined ? undefined : tx.latestPush(workRepositoryId);
  if (branch) {
    if (branch.result) localBranchReady(tx, goal, branch.request, options);
  } else if (push) {
    const { id } = push.request;
    if (!currentDelivery(tx, push.request)) return; // A newer commit was withheld because pushes have stopped.
    const pr = tx.pullRequestEffect(id);
    if (pr?.stage === "ready" && pr.result && "url" in pr.result) goalReady(tx, goal, `pull request ${pr.result.url}.`, options);
    else resumeForgeGate(tx, id, options);
  } else goalReady(tx, goal, "no branch delivered. See the Task report.", options);
}

export function copyCommitFinished(tx: Tx, id: string, result: CopyCommitResult, options: KernelOptions) {
  const effect = tx.gitEffect(id);
  if (effect?.request.kind !== "copy-commit") return reject("invalid-message");
  if (effect.result) {
    if (!("status" in effect.result)) return reject("invalid-message");
    const { status } = effect.result;
    const copied = status === "invalid-commit-identity" || status === "invalid-commit-message" ? "accepted" : status;
    return copied === result.status ? ok(undefined) : reject("invalid-message");
  }
  const { attemptId, taskId, repository, gitDir, commit, base } = effect.request;
  if (result.status === "accepted" && (result.commits.length === 0) !== (commit === base)) return reject("invalid-message");
  const task = tx.task(taskId);
  const work = task && tx.taskWorkRepository(task);
  const attempt = tx.attempt(attemptId);
  if (task?.attemptId !== attemptId || task.state !== "assigned" || work?.resultCommit !== base ||
    work.checkout?.repository !== repository || work.checkout.gitDir !== gitDir ||
    attempt?.reported?.result !== "done" || attempt.reported.commit !== commit || attempt.outcome !== null) {
    return reject("invalid-message");
  }

  const goal = tx.goalForTask(taskId);
  let status: "accepted" | CopyRejection = result.status;
  if (result.status === "accepted" && result.commits.length) {
    const identity = work.checkout?.identity;
    const matches = (actual: { name: string; email: string }) => actual.name === identity?.name && actual.email === identity?.email;
    const goalId = task.operationId ? tx.operation(task.operationId)?.goalId : goal?.id;
    const ids = task.operationId ? [...tx.goalWorkIds(), ...tx.attemptAndAgentIds()] : [...referenceIds(tx, taskId, goalId), ...tx.operationIds()];
    for (const { author, committer, message } of result.commits) {
      if (!matches(author) || !matches(committer)) { status = "invalid-commit-identity"; break; }
      if (mentionsInternalReference(message, ids)) { status = "invalid-commit-message"; break; }
    }
  }
  const accepted = status === "accepted";
  tx.finishGit(id, { status });
  tx.finishOutcome(attemptId, status === "accepted" ? "done" : status);
  if (accepted) {
    tx.setResultCommit(work.id, commit);
    tx.finishTask(taskId, "done");
  }
  tx.appendEvent({ kind: accepted ? "outcome-accepted" : "outcome-rejected", taskId, agentId: attempt.agentId,
    at: options.clock.now() });
  if (!accepted) requestTaskNotice(tx, taskId, `Commit ${commit} rejected: ${status}.`, options);
  else if (task.planTask) finishPlanSegment(tx, task, options);
  else if (goal && work.branch) {
    const { id: workRepositoryId, branch } = work;
    const github = work.deliveryKind === "github";
    if (commit === base && (github || tx.latestBranchDelivery(workRepositoryId))) finishWithoutNewCommit(tx, goal, workRepositoryId, options);
    else requestDelivery(tx, { workRepositoryId, repository, branch, gitDir, commit, github }, options);
  }
  return ok(undefined);
}

export function pushBranchFinished(tx: Tx, id: string, result: PushResult, options: KernelOptions) {
  const effect = tx.gitEffect(id);
  if (effect?.request.kind !== "push-branch") return reject("invalid-message");
  if (effect.result) return isDeepStrictEqual(effect.result, result) ? ok(undefined) : reject("invalid-message");
  const { workRepositoryId, after, repository, branch, commit } = effect.request;
  if (after && (!isDeepStrictEqual(tx.gitEffect(after)?.result, { status: "pushed" }) || tx.pushBlockedByDraft(id))) {
    return reject("invalid-message");
  }
  const at = options.clock.now();
  if (result.status === "pushed") {
    tx.finishGit(id, result);
    tx.appendEvent({ kind: "branch-pushed", workRepositoryId, at });
    const baseBranch = tx.workRepositoryById(workRepositoryId)?.baseBranch;
    const goal = tx.goalForRepository(workRepositoryId);
    const title = effect.request.pullRequest?.title ?? goal?.title;
    const body = effect.request.pullRequest?.body ?? tx.acceptedSummary(workRepositoryId, commit);
    if (!goal || !baseBranch || title === undefined || body === undefined) throw new Error("Pushed commit has no delivery metadata");
    const ids = goal.taskId ? referenceIds(tx, goal.taskId, goal.id) : [...tx.goalWorkIds(), ...tx.attemptAndAgentIds()];
    // A push requested before pull request delivery was introduced may carry an unchecked summary.
    const blocked = mentionsInternalReference(title, ids) || mentionsInternalReference(body, ids) || body.includes("\0")
      ? { error: "Pull request title or summary contains an internal reference or invalid text" } : undefined;
    tx.requestPullRequest({ kind: "deliver-pull-request", id, workRepositoryId, repository, branch, baseBranch,
      commit, title, body }, at, blocked);
    if (blocked) tx.appendEvent({ kind: "pull-request-failed", workRepositoryId, at, ...blocked });
  } else {
    if (result.status === "remote-branch-changed") {
      tx.stopPushes(workRepositoryId, result);
      reportDeliveryBlocker(tx, workRepositoryId, "Push stopped: the remote branch changed or was deleted outside Teg", options);
    } else tx.deferPush(id, at + 30_000);
    tx.appendEvent({ kind: "branch-push-failed", workRepositoryId, at, error: result.status });
  }
  return ok(undefined);
}

export function pullRequestFinished(tx: Tx, id: string, result: PullRequestResult, options: KernelOptions) {
  const effect = tx.pullRequestEffect(id);
  if (!effect) return reject("invalid-message");
  if (effect.result) return "superseded" in effect.result || isDeepStrictEqual(effect.result, result) ? ok(undefined) : reject("invalid-message");
  if (!effect.first) return reject("invalid-message");
  const { workRepositoryId } = effect.request;
  const at = options.clock.now();
  if ("error" in result) {
    if (result.closed && !tx.goalForRepository(workRepositoryId)?.taskId) recordClosure(tx, id, result.error, options);
    deferPullRequest(tx, id, workRepositoryId, result.error, at);
  } else {
    tx.finishPullRequest(id, result, at);
    tx.appendEvent({ kind: "pull-request-delivered", workRepositoryId, at });
  }
  return ok(undefined);
}

function deferPullRequest(tx: Tx, id: string, workRepositoryId: number, error: string, at: number) {
  tx.deferPullRequest(id, error, at + 30_000);
  tx.appendEvent({ kind: "pull-request-failed", workRepositoryId, at, error });
}

function runsCI(source: string | null) {
  if (source === null) return true;
  try {
    const document = parseDocument(source, { schema: "core" });
    if (document.errors.length) return true;
    const workflow = document.toJS() as { on?: unknown } | null;
    const trigger = workflow?.on;
    return ["push", "pull_request", "pull_request_target"].some(event => typeof trigger === "string" ? trigger === event :
      Array.isArray(trigger) ? trigger.includes(event) : trigger !== null && typeof trigger === "object" && Object.hasOwn(trigger, event));
  } catch {
    return true; // An unreadable workflow must not let delivery bypass CI.
  }
}

export function workflowsInspected(tx: Tx, id: string, workflows: readonly (string | null)[], options: KernelOptions) {
  const effect = tx.pullRequestEffect(id);
  if (!effect?.result || "error" in effect.result) return reject("invalid-message");
  if (effect.stage !== null) return ok(undefined);
  const { workRepositoryId } = effect.request;
  if (!currentDelivery(tx, effect.request) || !tx.forgeDeliveryActive(workRepositoryId)) tx.setPullRequestStage(id, "draft");
  else if (workflows.some(runsCI)) {
    const at = options.clock.now();
    tx.setForgeGate(id, { state: "waiting" }, "waiting", at);
    tx.appendEvent({ kind: "forge-gate-waiting", workRepositoryId, at });
  } else {
    const at = options.clock.now();
    tx.setPullRequestStage(id, "draft", at + 30_000);
    releaseDrafts(tx, workRepositoryId, id, at);
  }
  return ok(undefined);
}

export function pullRequestDraftFinished(tx: Tx, id: string, draft: boolean, result: DraftResult, options: KernelOptions) {
  const effect = tx.pullRequestEffect(id);
  if (!effect?.result || "error" in effect.result) return reject("invalid-message");
  if (effect.stage !== (draft ? "return-to-draft" : "mark-ready")) return reject("invalid-message");
  const { workRepositoryId } = effect.request;
  const at = options.clock.now();
  if ("error" in result) {
    if (!draft && !tx.goalForRepository(workRepositoryId)?.taskId) {
      // Recheck the Gate (or just the recorded draft) before retrying a failed mutation.
      tx.setPullRequestStage(id, effect.ci?.state === "passed" ? "waiting" : "draft");
    }
    if (result.closed) recordClosure(tx, id, result.error, options);
    deferPullRequest(tx, id, workRepositoryId, result.error, at);
  } else {
    if (result.draft !== draft) return reject("invalid-message");
    if (draft) {
      tx.setPullRequestStage(id, "draft");
      tx.appendEvent({ kind: "pull-request-drafted", workRepositoryId, at });
      if (!tx.goalForRepository(workRepositoryId)?.taskId && currentDelivery(tx, effect.request)) {
        resumeOperationCI(tx, effect, at);
      }
    } else {
      const push = tx.latestPush(workRepositoryId);
      // Chief may have sent the Task back while the forge call was in flight.
      tx.setPullRequestStage(id, push && push.request.id !== id && !push.result ? "return-to-draft" : "ready");
      tx.appendEvent({ kind: "pull-request-ready", workRepositoryId, at });
      const goal = tx.goalForRepository(workRepositoryId);
      if (goal && currentDelivery(tx, effect.request)) goalReady(tx, goal, `pull request ${effect.result.url}.`, options);
    }
  }
  return ok(undefined);
}

export function branchDelivered(tx: Tx, id: string, result: BranchDelivery | { error: string }, options: KernelOptions) {
  const effect = tx.gitEffect(id);
  if (effect?.request.kind !== "deliver-branch") return reject("invalid-message");
  const { workRepositoryId, branch, gitDir, commit } = effect.request;
  if ("error" in result) {
    if (effect.result) return ok(undefined);
    const at = options.clock.now();
    tx.deferBranchDelivery(id, result.error, at + 30_000);
    tx.appendEvent({ kind: "branch-delivery-failed", workRepositoryId, at, error: result.error });
    return ok(undefined);
  }
  if (result.branch !== branch || result.gitDir !== gitDir || result.commit !== commit) return reject("invalid-message");
  if (effect.result) return ok(undefined);
  const work = tx.workRepositoryById(workRepositoryId);
  tx.finishGit(id, result);
  // Delivery may finish after Chief has already sent the Task back.
  if (!currentResult(work, commit)) return ok(undefined);
  // Earlier kernels could make the Goal ready while its delivery was still being retried.
  const goal = tx.goalForRepository(workRepositoryId);
  if (!goal || goal.state === "accepted") return reject("invalid-message");
  localBranchReady(tx, goal, effect.request, options);
  return ok(undefined);
}
