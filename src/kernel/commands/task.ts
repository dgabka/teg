import { isDeepStrictEqual } from "node:util";
import { maxFrameBytes } from "../../protocol/index.ts";
import type { CheckoutError, CreateGoalRequest, SendBackTask } from "../../protocol/index.ts";
import type { Checkout, CheckoutResult, Task, Tx, Workspace } from "../../record/index.ts";
import { finishOperationDelivery } from "./delivery.ts";
import type { KernelOptions } from "./launch.ts";
import { requestAuthenticatedBlock } from "./model-token.ts";
import { requestOperationNotice, requestTaskNotice } from "./notice.ts";
import { ok, reject } from "./result.ts";

export type CreateGoal = Omit<CreateGoalRequest, "repository"> & {
  repository?: { source: string; branch: string; startCommit?: string; keepLocal?: boolean } &
    ({ repository: string } | { error: "repository-unavailable" });
};

const exactCommit = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const mentionsTeg = /(?:^|[^\p{L}\p{M}\p{N}])teg(?:$|[^\p{L}\p{M}\p{N}])/iu;

export function mentionsInternalReference(text: string, ids: readonly string[]) {
  const lower = text.toLowerCase();
  return mentionsTeg.test(text) || ids.some(id => lower.includes(id.toLowerCase()));
}

export function validBranch(branch: string) {
  // The rules for refs/heads/<branch>, plus Git's restrictions on branch shorthand.
  // eslint-disable-next-line no-control-regex -- Git forbids ASCII control characters and spaces in refs.
  const invalid = /[\x00-\x20\x7f~^:?*[\\]|\.\.|@\{/;
  return branch !== "HEAD" && !branch.startsWith("-") && !branch.endsWith(".") && !invalid.test(branch) &&
    branch.split("/").every(part => part && !part.startsWith(".") && !part.endsWith(".lock"));
}

export function deliveryKind(repository: string | null, keepLocal: boolean | undefined, options: KernelOptions) {
  if (!repository || keepLocal) return "local";
  const host = (/^(?:https?|ssh|git):\/\//i.test(repository) ? URL.parse(repository)?.hostname
    : /^(?:[^/@:\s]+@)?([\w.-]+):(?!(?:\/\/|:))/.exec(repository)?.[1])?.toLowerCase().replace(/\.$/, "");
  const forge = options.forges?.find(configured => configured.host.toLowerCase() === host);
  return !forge?.mirrorOnly && (host === "github.com" || forge?.kind === "github") ? "github" : "local";
}

export function createGoal(tx: Tx, input: CreateGoal, options: KernelOptions) {
  const { title, role, repository, instructions } = input;
  if (typeof title !== "string" || !title.trim() || title.includes("\0") || mentionsTeg.test(title)) return reject("invalid-title");
  const specialist = options.roles.get(role);
  // Reserve room in the Task frame for the Workspace and IDs, after JSON escaping.
  if (typeof instructions !== "string" || Buffer.byteLength(JSON.stringify(instructions)) > maxFrameBytes / 2 ||
    !specialist || (specialist.kind ?? "specialist") !== "specialist") return reject("invalid-message");
  const source = repository?.source ?? null;
  const startCommit = repository?.startCommit ?? null;
  const identity = repository && "repository" in repository ? repository.repository : null;
  if (repository) {
    const { branch } = repository;
    if (!source || source.includes("\0") || (repository.startCommit !== undefined &&
      (typeof repository.startCommit !== "string" || !exactCommit.test(repository.startCommit))) ||
      identity === "" || identity?.includes("\0")) return reject("invalid-message");
    if (typeof branch !== "string" || !validBranch(branch) || mentionsTeg.test(branch)) return reject("invalid-branch");
    if (identity !== null && tx.branchReserved(identity, branch)) return reject("branch-in-use");
  }
  const goalId = options.newId();
  const taskId = options.newId();
  const delivery = deliveryKind(identity, repository?.keepLocal, options);
  if (repository && delivery === "github") {
    const ids = [goalId, taskId, ...tx.goalWorkIds(), ...tx.attemptAndAgentIds()];
    if (mentionsInternalReference(title, ids)) return reject("invalid-title");
    if (mentionsInternalReference(repository.branch, ids)) return reject("invalid-branch");
  }
  const failure = repository && "error" in repository ? repository.error : undefined;
  const at = options.clock.now();
  tx.insertTask({ id: taskId, role, instructions, state: failure ? "failed" : source === null ? "ready" : "pending" });
  tx.insertGoal({ id: goalId, taskId, title });
  if (source !== null) tx.insertWorkRepository(taskId, {
    goalId, repository: identity, source, branch: repository?.branch ?? null, startCommit, deliveryKind: delivery,
  });
  tx.appendEvent({ kind: "goal-created", taskId, at });
  tx.appendEvent({ kind: "task-created", taskId, at });
  if (failure) recordCheckoutFailure(tx, taskId, failure, options);
  if (source !== null && identity !== null) {
    tx.requestGit({ kind: "fetch-checkout", id: options.newId(), taskId, source, repository: identity });
  }
  return ok({ goalId, taskId });
}

export function sendBackTask(tx: Tx, { taskId, instructions }: SendBackTask, options: KernelOptions) {
  const task = tx.task(taskId);
  const goal = tx.goalForTask(taskId);
  const attempt = task?.attemptId ? tx.attempt(task.attemptId) : undefined;
  if (!attempt?.outcome || task?.state === "ready" || task?.operationId !== undefined || !goal) return reject("invalid-message");
  if (goal.state === "accepted") return reject("goal-already-accepted");
  const agent = tx.agent(attempt.agentId);
  if (!agent || (agent.state === "stopped" && tx.stopPhase(agent.agentId) !== "stopped") || tx.retirement(attempt.agentId) ||
    Buffer.byteLength(JSON.stringify(instructions)) > maxFrameBytes / 2) return reject("invalid-message");
  tx.reopenTask(taskId, instructions);
  const work = tx.workRepository(taskId);
  if (work) tx.stopForgeGate(work.id);
  tx.appendEvent({ kind: "task-sent-back", taskId, agentId: attempt.agentId, at: options.clock.now() });
  return ok(undefined);
}

function recordCheckoutFailure(tx: Tx, taskId: string, error: CheckoutError, options: KernelOptions) {
  tx.appendEvent({ kind: "checkout-failed", taskId, error, at: options.clock.now() });
  requestTaskNotice(tx, taskId, `Task failed before starting: ${error}.`, options);
}

function validCheckout(work: { repository: string | null; startCommit: string | null }, result: Exclude<CheckoutResult, { error: CheckoutError }>) {
  return !!result.repository && (work.repository === null || work.repository === result.repository) &&
    result.gitDir.startsWith("/") && !!result.baseBranch && exactCommit.test(result.startCommit) &&
    (work.startCommit === null || work.startCommit === result.startCommit) &&
    (result.userCheckout === undefined || result.userCheckout.startsWith("/"));
}

function operationCheckoutFinished(tx: Tx, id: string, workRepositoryId: number, result: CheckoutResult,
  previous: unknown, options: KernelOptions, addition?: string) {
  if (previous !== null) return isDeepStrictEqual(previous, result) ? ok(undefined) : reject("invalid-message");
  const work = tx.workRepositoryById(workRepositoryId);
  const owner = tx.operationRepositoryOwner(workRepositoryId, addition);
  if (!work || !owner) return reject("invalid-message");
  const at = options.clock.now();
  const { address, ...operation } = owner;
  const director = addition && tx.operation(addition)!.directorId;
  if ("error" in result) {
    tx.appendEvent({ kind: "checkout-failed", workRepositoryId, error: result.error, at });
    const text = `Checkout failed for ${JSON.stringify(address)}: ${result.error}.`;
    requestOperationNotice(tx, operation, text, options);
    if (director) requestOperationNotice(tx, operation, text, options, director);
  } else {
    if (!validCheckout(work, result)) return reject("invalid-message");
    tx.setWorkCheckout(workRepositoryId, result);
    if (director) {
      const milestone = tx.currentMilestone(owner.operationId) ?? tx.finalMilestone(owner.operationId);
      tx.attachRepository(workRepositoryId, owner.goalId, owner.operationId, milestone?.position);
      requestOperationNotice(tx, operation, `Repository added: ${JSON.stringify(result.repository)} at ${result.startCommit}. You can now add Tasks in it.`, options, director);
    }
    tx.appendEvent({ kind: "checkout-fetched", workRepositoryId, at });
  }
  tx.finishGit(id, result);
  if (addition && tx.operationOutcome(addition)) finishOperationDelivery(tx, addition, options);
  return ok(undefined);
}

export function checkoutFinished(tx: Tx, id: string, result: CheckoutResult, options: KernelOptions) {
  const effect = tx.gitEffect(id);
  if (effect?.request.kind !== "fetch-checkout") return reject("invalid-message");
  if ("workRepositoryId" in effect.request) return operationCheckoutFinished(tx, id, effect.request.workRepositoryId, result, effect.result, options, effect.request.addToOperation);
  const { taskId } = effect.request;
  const previous = effect.result;
  const task = tx.task(taskId);
  const work = tx.workRepository(taskId);
  if (!task || !work || (!previous && task.state !== "pending")) return reject("invalid-message");
  if ("error" in result) {
    if (previous) return "error" in previous && previous.error === result.error ? ok(undefined) : reject("invalid-message");
    tx.finishGit(id, result);
    tx.finishTask(taskId, "failed");
    recordCheckoutFailure(tx, taskId, result.error, options);
  } else {
    if (!validCheckout(work, result)) return reject("invalid-message");
    if (previous) return "repository" in previous && previous.repository === result.repository &&
      previous.gitDir === result.gitDir && previous.userCheckout === result.userCheckout &&
      previous.baseBranch === result.baseBranch && previous.startCommit === result.startCommit &&
      isDeepStrictEqual(previous.identity, result.identity) ? ok(undefined) : reject("invalid-message");
    tx.finishGit(id, result);
    tx.setWorkCheckout(work.id, result);
    tx.appendEvent({ kind: "checkout-fetched", taskId, at: options.clock.now() });
  }
  return ok(undefined);
}

export function planWorkspace(task: Task, checkout: Checkout, agentId: string, options: KernelOptions): Workspace {
  return { path: options.workspaceDirectory(checkout.repository, agentId), gitDir: checkout.gitDir,
    branch: `teg/${task.operationId ?? task.id}/${agentId}` };
}

export function workspaceSources(tx: Tx, task: Task) {
  const work = task.operationId ? tx.operationWorkRepositories(task.operationId) : [tx.taskWorkRepository(task)];
  const sources: { checkout: Checkout; commit: string }[] = [];
  for (const repository of work) {
    if (!repository) continue;
    const commit = task.planning ? repository.startCommit : repository.resultCommit;
    if (!repository.checkout || !commit) return undefined;
    sources.push({ checkout: repository.checkout, commit });
  }
  return sources;
}

export function requestWorkspace(tx: Tx, task: Task, agentId: string) {
  const work = tx.taskWorkRepository(task);
  const commit = task.planning ? work?.startCommit : work?.resultCommit;
  const agent = tx.agent(agentId);
  if (!work?.checkout || !commit || agent?.role !== task.role || agent.roleKind !== "specialist" ||
    agent.operationId !== task.operationId) return reject("invalid-message");
  const existing = tx.workspaceIntent(agentId, work.checkout.repository);
  return existing === undefined ? reject("invalid-message") : ok(existing ?? undefined);
}

export function workspaceCreated(tx: Tx, id: string, workspace: Workspace, options: KernelOptions) {
  const effect = tx.gitEffect(id);
  if (effect?.request.kind !== "create-workspace") return reject("invalid-message");
  const { path, branch, gitDir, agentId, taskId, launchNumber } = effect.request;
  if (workspace.path !== path || workspace.branch !== branch || workspace.gitDir !== gitDir) return reject("invalid-message");
  if (effect.result) return ok(undefined);
  tx.finishGit(id, { path, branch, gitDir });
  tx.appendEvent({ kind: "workspace-created", taskId, agentId, at: options.clock.now() });
  if (!tx.waitingForWorkspace(agentId)) {
    requestAuthenticatedBlock(tx, { agentId, launchNumber, id: options.newId(), kind: "create-block" },
      tx.agent(agentId)!.provider, options.clock.now());
  }
  return ok(undefined);
}
