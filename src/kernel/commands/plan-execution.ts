import { isDeepStrictEqual } from "node:util";
import type { Agent, Task, Tx, WorkspaceMove } from "../../record/index.ts";
import { ensureVerdictTasks, recordMilestoneBases, verifyMilestone } from "./command-gate.ts";
import { requestOperationOutcome } from "./delivery.ts";
import { dispatch } from "./dispatch.ts";
import type { KernelOptions } from "./launch.ts";
import { requestTaskNotice } from "./notice.ts";
import { ok, reject } from "./result.ts";
import { stopAtReviewCycleLimit } from "./review-cycle-limit.ts";
import { workspaceSources } from "./task.ts";

export function dispatchPlanTasks(tx: Tx, options: KernelOptions) {
  for (const operationId of tx.runningOperations()) {
    if (tx.pendingPlanMoves(operationId)) continue;
    const { version, plan } = tx.latestPlan(operationId)!;
    const tasks = tx.planTasks(operationId);
    const byKey = new Map(tasks.map(task => [task.planTask!.key, task]));
    const reserved = new Set(tasks.flatMap(task => {
      const retry = retryAgent(tx, task);
      return retry ? [retry] : [];
    }));
    for (let milestone = tx.currentMilestone(operationId); milestone; milestone = tx.currentMilestone(operationId)) {
      if (milestone.stopCause) {
        if (milestone.stopCause !== "failed-round") {
          verifyMilestone(tx, operationId, milestone, options);
          if (tx.currentMilestone(operationId)?.position !== milestone.position) continue;
        }
        break;
      }
      const round = milestone.state === "reached" ? tx.latestGateRound(operationId, milestone.position) : undefined;
      if (round?.state === "running") {
        const dispatched = dispatchVerdicts(tx, operationId, milestone.position, round, options);
        if (!dispatched.ok) return dispatched;
        break;
      }
      const segment = plan.segments[milestone.position - 1].tasks.map(({ key }) => byKey.get(key)!);
      const complete = segment.every(task => task.state === "done" || task.state === "cancelled");
      // A Record upgraded at a finished round may not have a recorded stop yet.
      if (round && (round.state === "failed" || !complete) && stopAtReviewCycleLimit(tx, operationId, milestone, round.number,
        round.state === "failed" ? "failed-round" : "open-tasks", options)) break;
      if (complete) {
        if (tx.pendingAdditions(operationId).length) break;
        if (milestone.state === "reached") {
          verifyMilestone(tx, operationId, milestone, options);
          if (tx.currentMilestone(operationId)?.position === milestone.position &&
            tx.latestGateRound(operationId, milestone.position)?.state !== "running") break;
        } else finishPlanSegment(tx, segment[0], options);
        continue;
      }
      recordMilestoneBases(tx, operationId, milestone);
      if (segment.some(task => task.state === "assigned" || task.state === "failed")) break;
      const next = segment.find(task => (task.state === "pending" || task.state === "ready") &&
        task.planTask!.dependencies.every(key => byKey.get(key)?.state === "done"));
      if (!next) break;
      tx.readyPlanTask(next.id);
      const dispatched = prepareAssignment(tx, next, operationId, version, reserved, options);
      if (!dispatched.ok) return dispatched;
      break;
    }
  }
  return ok(undefined);
}

function retryAgent(tx: Tx, task: Task) {
  if ((task.state !== "pending" && task.state !== "ready") || !task.attemptId) return;
  const attempt = tx.attempt(task.attemptId)!;
  if (attempt.failureReason === "run-error" || attempt.failureReason === "context-full") return;
  if (tx.agent(attempt.agentId)?.role === task.role && coversRepositories(tx, task, attempt.agentId)) return attempt.agentId;
}

function coversRepositories(tx: Tx, task: Task, agentId: string) {
  return workspaceSources(tx, task)?.every(({ checkout }) => tx.workspaceIntent(agentId, checkout.repository));
}

function prepareAssignment(tx: Tx, task: Task, operationId: string, planVersion: number, reserved: Set<string>, options: KernelOptions) {
  if (task.attemptId) {
    const attempt = tx.attempt(task.attemptId)!;
    const previous = tx.agent(attempt.agentId)!;
    if (tx.stopPhase(previous.agentId) !== "stopped" && tx.launchModelStatus(previous) !== "failed") return ok(undefined);
    const resume = retryAgent(tx, task);
    if (resume) return dispatch(tx, task.id, [], options, { stoppedAgentId: resume });
    if (attempt.failureReason === "run-error" || attempt.failureReason === "context-full") return dispatch(tx, task.id, [], options, {});
  }
  return prepareWorkspaces(tx, task, tx.planAgents(operationId, task.role).filter(agent => !reserved.has(agent.agentId)), options, planVersion);
}

function dispatchVerdicts(tx: Tx, operationId: string, position: number, round: NonNullable<ReturnType<Tx["latestGateRound"]>>,
  options: KernelOptions) {
  // An upgraded Record can already have a round waiting on verdicts but no Tasks yet.
  ensureVerdictTasks(tx, operationId, position, options);
  const verdicts = tx.verdictTasks(operationId, position, round.number);
  const staffing = tx.operation(operationId)!.definition.staffing;
  const occupied = new Map<string, number>();
  const reserved = new Set<string>();
  for (const { taskId } of verdicts) {
    const task = tx.task(taskId)!;
    if (task.state !== "assigned") continue;
    occupied.set(task.role, (occupied.get(task.role) ?? 0) + 1);
    reserved.add(tx.attempt(task.attemptId!)!.agentId);
  }
  for (const { taskId, gate } of verdicts) {
    const task = tx.task(taskId)!;
    const count = occupied.get(task.role) ?? 0;
    if (task.state !== "ready" || count >= staffing[task.role]) continue;
    const sources = workspaceSources(tx, task);
    if (!sources || round.heads.some(head =>
      !sources.some(({ checkout, commit }) => head.repository === checkout.repository && head.commit === commit))) return reject("invalid-message");
    const agents = new Map(tx.planAgents(operationId, task.role).map(agent => [agent.agentId, agent]));
    const candidates = tx.earlierVerdictAgents(operationId, gate).flatMap(agentId => {
      const agent = agents.get(agentId);
      return agent && !reserved.has(agentId) && !tx.milestoneContributor(operationId, position, agentId) ? [agent] : [];
    });
    const result = prepareWorkspaces(tx, task, candidates, options);
    if (!result.ok) return result;
    occupied.set(task.role, count + 1);
    const assignment = tx.task(taskId)!.attemptId;
    const agentId = assignment ? tx.attempt(assignment)!.agentId : tx.workspaceMoves(taskId).find(move => !move.result)?.request.agentId;
    if (agentId) reserved.add(agentId);
  }
  return ok(undefined);
}

function prepareWorkspaces(tx: Tx, task: Task, agents: Agent[], options: KernelOptions, planVersion?: number) {
  const moves = tx.workspaceMoves(task.id, planVersion);
  const refused = new Set(moves.filter(move => move.result?.moved === false).map(move => move.request.agentId));
  const prepared = moves.find(move => move.result?.moved && !refused.has(move.request.agentId) && coversRepositories(tx, task, move.request.agentId) &&
    agents.some(agent => agent.agentId === move.request.agentId))?.request;
  if (prepared) {
    if (tx.stopPhase(prepared.agentId) !== "stopped" || tx.agent(prepared.agentId)?.launchNumber !== prepared.launchNumber) {
      throw new Error("Workspace moves no longer belong to a stopped Agent");
    }
    return dispatch(tx, task.id, [], options, { stoppedAgentId: prepared.agentId });
  }
  const sources = workspaceSources(tx, task);
  if (!sources) return reject("invalid-message");
  const candidates = agents.flatMap(agent => {
    const { agentId, launchNumber } = agent;
    const stopped = tx.stopPhase(agentId) === "stopped";
    if (refused.has(agentId) || (!stopped && agent.state === "stopped")) return [];
    const workspaces = sources.flatMap(({ checkout: { repository }, commit }) => {
      const workspace = tx.workspaceIntent(agentId, repository);
      return workspace ? [{ ...workspace, repository, commit }] : [];
    });
    return workspaces.length === sources.length ? [{ agentId, launchNumber, stopped, workspaces }] : [];
  });
  const candidate = candidates.find(agent => agent.stopped);
  if (!candidate) {
    // Let an existing Agent finish settling and stopping before replacing it.
    return candidates.length ? ok(undefined) : dispatch(tx, task.id, [], options, {});
  }
  const { agentId, launchNumber, workspaces } = candidate;
  for (const workspace of workspaces) {
    tx.requestGit({ ...workspace, id: options.newId(), kind: "move-workspace", taskId: task.id, agentId, launchNumber, planVersion });
  }
  return ok(undefined);
}

export function workspaceMoved(tx: Tx, id: string, result: WorkspaceMove) {
  const effect = tx.gitEffect(id);
  if (effect?.request.kind !== "move-workspace") return reject("invalid-message");
  if (effect.result) return isDeepStrictEqual(effect.result, result) ? ok(undefined) : reject("invalid-message");
  // An amendment may replace the assignment, but the already-requested move must still settle.
  const { agentId, launchNumber } = effect.request;
  if (tx.stopPhase(agentId) !== "stopped" || tx.agent(agentId)?.launchNumber !== launchNumber) {
    return reject("invalid-message");
  }
  tx.finishGit(id, result);
  return ok(undefined);
}

export function finishPlanSegment(tx: Tx, task: Task, options: KernelOptions) {
  if (!task.planTask || !task.operationId || tx.pendingAdditions(task.operationId).length) return;
  const milestone = tx.currentMilestone(task.operationId);
  if (milestone?.state !== "pending" || milestone.position !== task.planTask.milestone ||
    tx.planTasks(task.operationId).some(candidate => candidate.planTask!.milestone === milestone.position &&
      candidate.state !== "done" && candidate.state !== "cancelled")) return;
  const needsRound = tx.operation(task.operationId)!.definition.gates.length > 0;
  if (!needsRound) recordMilestoneBases(tx, task.operationId, milestone);
  tx.reachMilestone(task.operationId, milestone.position, !needsRound);
  if (needsRound) verifyMilestone(tx, task.operationId, milestone, options);
  else requestOperationOutcome(tx, task.operationId, options);
  const passed = tx.currentMilestone(task.operationId)?.position !== milestone.position;
  const cancelled = tx.planTasks(task.operationId).some(candidate => candidate.planTask!.milestone === milestone.position && candidate.state === "cancelled");
  requestTaskNotice(tx, task.id, `Milestone ${JSON.stringify(milestone.name)}: all Tasks ${cancelled ? "done or cancelled" : "done"}; ${passed ? "passed" : "waiting for Gates"}.`, options);
}
