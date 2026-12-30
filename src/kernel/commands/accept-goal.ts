import { isDeepStrictEqual } from "node:util";
import type { AcceptGoalRequest } from "../../protocol/index.ts";
import type { Tx, WorkspaceRemoval } from "../../record/index.ts";
import type { KernelOptions } from "./launch.ts";
import { ok, reject } from "./result.ts";

export function acceptGoal(tx: Tx, { goalId, commit, commits = commit === undefined ? [] : [commit] }: AcceptGoalRequest, options: KernelOptions) {
  const goal = tx.goalById(goalId);
  if (!goal) return reject("unknown-goal");
  if (goal.state === "accepted") return reject("goal-already-accepted");
  if (goal.state !== "ready") return reject("goal-not-ready");
  const expected = tx.deliveredCommits(goalId);
  if (!expected.length && commits.length) return reject("unexpected-commit");
  if (commits.length < expected.length) return reject("commit-required");
  if (!isDeepStrictEqual([...commits].sort(), expected.sort())) return reject("commit-mismatch");
  tx.acceptGoal(goalId);
  tx.appendEvent({ kind: "goal-accepted", goalId, at: options.clock.now() });
  for (const { agentId } of tx.retirementCandidates(goalId)) tx.requestRetirement(agentId, goalId);
  return ok({ goalId });
}

export function agentBlockClosed(tx: Tx, agentId: string, options: KernelOptions) {
  const retirement = tx.retirement(agentId);
  if (!retirement) return reject("invalid-message");
  if (!retirement.blockClosed) {
    tx.markBlockClosed(agentId);
    tx.appendEvent({ kind: "agent-block-closed", goalId: retirement.goalId, agentId, at: options.clock.now() });
  }
  return ok(undefined);
}

export function agentDisconnected(tx: Tx, agentId: string, options: KernelOptions) {
  const retirement = tx.retirement(agentId);
  if (!retirement?.blockClosed) return reject("invalid-message");
  if (retirement.finished) return ok(undefined);
  const at = options.clock.now();
  tx.finishRetirement(agentId, at);
  const { goalId } = retirement;
  tx.appendEvent({ kind: "agent-retired", goalId, agentId, at });
  for (const workspace of tx.agentWorkspaces(agentId)) {
    tx.requestGit({ ...workspace, kind: "remove-workspace", id: options.newId(), goalId, agentId });
  }
  return ok(undefined);
}

export function workspaceRemovalFinished(tx: Tx, id: string, result: WorkspaceRemoval, options: KernelOptions) {
  const effect = tx.gitEffect(id);
  if (effect?.request.kind !== "remove-workspace") return reject("invalid-message");
  if (effect.result) return ok(undefined);
  tx.finishGit(id, result);
  const { goalId, agentId } = effect.request;
  tx.appendEvent({ kind: result.removed ? "workspace-removed" : "workspace-kept", goalId, agentId, at: options.clock.now() });
  return ok(undefined);
}
