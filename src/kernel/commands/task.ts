import { maxFrameBytes } from "../../protocol/index.ts";
import type { Checkout, CheckoutResult, Task, Tx, Workspace } from "../../record/index.ts";
import type { KernelOptions } from "./launch.ts";
import { requestAuthenticatedBlock } from "./model-token.ts";
import { ok, reject } from "./result.ts";

export type CreateTask = { role: string; repositories?: readonly string[]; instructions: string; startCommit?: string };

export function createTask(tx: Tx, input: CreateTask, options: KernelOptions) {
  const { role, repositories = [], instructions, startCommit = null } = input;
  const source = repositories[0] ?? null;
  // Reserve room in the Task frame for the Workspace and IDs, after JSON escaping.
  if (typeof instructions !== "string" || Buffer.byteLength(JSON.stringify(instructions)) > maxFrameBytes / 2 ||
    !options.roles.has(role) || repositories.length > 1 ||
    (source === null ? startCommit !== null : !source || source.includes("\0") ||
      startCommit === null || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(startCommit))) return reject("invalid-message");
  const id = options.newId();
  tx.insertTask({ id, role, source, instructions, startCommit, resultCommit: startCommit, checkout: null,
    state: source === null ? "ready" : "pending" });
  tx.appendEvent({ kind: "task-created", taskId: id, at: options.clock.now() });
  if (source !== null) tx.requestGit({ kind: "fetch-checkout", id: options.newId(), taskId: id, source });
  return ok(id);
}

export function checkoutFinished(tx: Tx, id: string, result: CheckoutResult, options: KernelOptions) {
  const effect = tx.gitEffect(id);
  if (effect?.request.kind !== "fetch-checkout") return reject("invalid-message");
  const { taskId } = effect.request;
  const previous = effect.result;
  if (!previous && tx.task(taskId)?.state !== "pending") return reject("invalid-message");
  const at = options.clock.now();
  if ("error" in result) {
    if (previous) return "error" in previous && previous.error === result.error ? ok(undefined) : reject("invalid-message");
    tx.finishGit(id, result);
    tx.finishTask(taskId, "failed");
    tx.appendEvent({ kind: "checkout-failed", taskId, error: result.error, at });
  } else {
    if (!result.repository || !result.gitDir.startsWith("/") ||
      (result.userCheckout !== undefined && !result.userCheckout.startsWith("/"))) return reject("invalid-message");
    if (previous) return "repository" in previous && previous.repository === result.repository &&
      previous.gitDir === result.gitDir && previous.userCheckout === result.userCheckout ? ok(undefined) : reject("invalid-message");
    tx.finishGit(id, result);
    tx.setCheckout(taskId, result);
    tx.appendEvent({ kind: "checkout-fetched", taskId, at });
  }
  return ok(undefined);
}

export function planWorkspace(task: Task, checkout: Checkout, agentId: string, options: KernelOptions): Workspace {
  return { path: options.workspaceDirectory(checkout.repository, agentId), gitDir: checkout.gitDir,
    branch: `teg/${task.id}/${agentId}` };
}

export function requestWorkspace(tx: Tx, task: Task, agentId: string, options: KernelOptions,
  initial?: { launchNumber: number; workspace: Workspace }) {
  const checkout = task.checkout;
  if (!checkout || !task.resultCommit || tx.agent(agentId)?.role !== task.role) return reject("invalid-message");
  const existing = tx.workspaceIntent(agentId, checkout.repository);
  if (existing !== undefined) return ok(existing ?? undefined);
  // A new Workspace goes into the initial launch specification, which cannot change later.
  if (!initial) return reject("invalid-message");
  tx.requestGit({ kind: "create-workspace", id: options.newId(), taskId: task.id, agentId,
    repository: checkout.repository, commit: task.resultCommit, ...initial.workspace, launchNumber: initial.launchNumber });
  tx.appendEvent({ kind: "workspace-requested", taskId: task.id, agentId, at: options.clock.now() });
  return ok(undefined);
}

export function workspaceCreated(tx: Tx, id: string, workspace: Workspace, options: KernelOptions) {
  const effect = tx.gitEffect(id);
  if (effect?.request.kind !== "create-workspace") return reject("invalid-message");
  const { path, branch, gitDir, agentId, taskId, launchNumber } = effect.request;
  if (workspace.path !== path || workspace.branch !== branch || workspace.gitDir !== gitDir) return reject("invalid-message");
  if (effect.result) return ok(undefined);
  tx.finishGit(id, { path, branch, gitDir });
  tx.appendEvent({ kind: "workspace-created", taskId, agentId, at: options.clock.now() });
  requestAuthenticatedBlock(tx, { agentId, launchNumber, id: options.newId(), kind: "create-block" },
    tx.agent(agentId)!.provider, options.clock.now());
  return ok(undefined);
}
