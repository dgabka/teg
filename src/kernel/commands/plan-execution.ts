import { isDeepStrictEqual } from "node:util";
import type { Task, Tx, WorkspaceMove } from "../../record/index.ts";
import { dispatch } from "./dispatch.ts";
import type { KernelOptions } from "./launch.ts";
import { requestTaskNotice } from "./notice.ts";
import { ok, reject } from "./result.ts";
import { workspaceSources } from "./task.ts";

export function dispatchPlanTasks(tx: Tx, options: KernelOptions) {
  for (const operationId of tx.runningOperations()) {
    const milestone = tx.currentMilestone(operationId);
    if (milestone?.state !== "pending") continue;
    const tasks = tx.planTasks(operationId);
    const segment = tasks.filter(task => task.planTask!.milestone === milestone.position);
    if (segment.some(task => task.state === "assigned" || task.state === "failed")) continue;
    const done = new Set(tasks.filter(task => task.state === "done").map(task => task.planTask!.key));
    const next = segment.find(task => task.state === "ready") ??
      segment.find(task => task.state === "pending" && task.planTask!.dependencies.every(key => done.has(key)));
    if (!next) continue;
    tx.readyPlanTask(next.id);
    const dispatched = prepareAssignment(tx, next, operationId, options);
    if (!dispatched.ok) return dispatched;
  }
  return ok(undefined);
}

function prepareAssignment(tx: Tx, task: Task, operationId: string, options: KernelOptions) {
  const moves = tx.workspaceMoves(task.id);
  if (moves.some(move => move.result === null)) return ok(undefined);
  const refused = new Set(moves.filter(move => move.result?.moved === false).map(move => move.request.agentId));
  const prepared = moves.find(move => !refused.has(move.request.agentId))?.request;
  if (prepared) {
    if (tx.stopPhase(prepared.agentId) !== "stopped" || tx.agent(prepared.agentId)?.launchNumber !== prepared.launchNumber) {
      throw new Error("Workspace moves no longer belong to a stopped Agent");
    }
    return dispatch(tx, task.id, [], options, { stoppedAgentId: prepared.agentId });
  }
  const sources = workspaceSources(tx, task);
  if (!sources) return reject("invalid-message");
  const candidates = tx.planAgents(operationId, task.role).flatMap(agent => {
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
    tx.requestGit({ ...workspace, id: options.newId(), kind: "move-workspace", taskId: task.id, agentId, launchNumber });
  }
  return ok(undefined);
}

export function workspaceMoved(tx: Tx, id: string, result: WorkspaceMove) {
  const effect = tx.gitEffect(id);
  if (effect?.request.kind !== "move-workspace") return reject("invalid-message");
  if (effect.result) return isDeepStrictEqual(effect.result, result) ? ok(undefined) : reject("invalid-message");
  const { agentId, launchNumber, taskId } = effect.request;
  if (tx.stopPhase(agentId) !== "stopped" || tx.agent(agentId)?.launchNumber !== launchNumber || tx.task(taskId)?.state !== "ready") {
    return reject("invalid-message");
  }
  tx.finishGit(id, result);
  return ok(undefined);
}

export function finishPlanSegment(tx: Tx, task: Task, options: KernelOptions) {
  if (!task.planTask || !task.operationId) return;
  const milestone = tx.currentMilestone(task.operationId);
  if (milestone?.state !== "pending" || milestone.position !== task.planTask.milestone ||
    tx.planTasks(task.operationId).some(candidate => candidate.planTask!.milestone === milestone.position && candidate.state !== "done")) return;
  const passed = tx.operation(task.operationId)!.definition.gates.length === 0;
  tx.reachMilestone(task.operationId, milestone.position, passed);
  requestTaskNotice(tx, task.id, `Milestone ${JSON.stringify(milestone.name)}: all Tasks done; ${passed ? "passed" : "waiting for Gates"}.`, options);
}
