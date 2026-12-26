import { join } from "node:path";
import { encode, maxFrameBytes, messages, validate, version } from "../../protocol/index.ts";
import type { LaunchIdentity } from "../../protocol/index.ts";
import type { Tx } from "../../record/index.ts";
import type { Clock } from "../ports.ts";
import { standingForgeFailure, withForgeFailure } from "./forge-gate.ts";
import { launch } from "./launch.ts";
import type { KernelOptions } from "./launch.ts";
import { ok, reject } from "./result.ts";
import { planWorkspace } from "./task.ts";

export function dispatch(tx: Tx, taskId: string, connected: readonly string[], options: KernelOptions) {
  const task = tx.task(taskId);
  if (task?.state !== "ready") return reject("invalid-message");
  // A ready Task with an earlier attempt is waiting for its original Agent.
  const previous = task.attemptId ? tx.attempt(task.attemptId)! : undefined;
  const failure = standingForgeFailure(tx, taskId);
  if (failure?.tails === null) return reject("invalid-message");
  if (previous && tx.agent(previous.agentId)?.operationId !== task.operationId) return reject("invalid-message");
  const checkout = tx.taskWorkRepository(task)?.checkout;
  const idle = tx.idleAgents(task.role, task.operationId).find(agent => {
    if (agent.roleKind !== "specialist" || !connected.includes(agent.agentId)) return false;
    if (previous) return agent.agentId === previous.agentId;
    // The launch specification is immutable, including the Task's Workspace grant.
    if (!checkout) return agent.spec.workspace === undefined;
    const workspace = tx.workspaceIntent(agent.agentId, checkout.repository);
    return workspace?.branch === planWorkspace(task, checkout, agent.agentId, options).branch &&
      workspace.path === agent.spec.workspace?.path && workspace.gitDir === agent.spec.workspace?.gitDir;
  });
  if (previous && !idle && tx.stopPhase(previous.agentId) !== "stopped") return reject("invalid-message");
  const selected = idle ? ok(idle) : previous
    ? launch(tx, { agentId: previous.agentId }, options, connected.includes(previous.agentId))
    : launch(tx, { taskId }, options, false);
  if (!selected.ok) return selected;
  const { agentId } = selected.value;
  const attempt = { id: options.newId(), taskId, agentId };
  const instructions = task.planning
    ? `${task.instructions}\n\nPrepare the Operation's Plan. Staffing: ${JSON.stringify(tx.operation(task.operationId!)!.definition.staffing)}. Leave nothing uncommitted or untracked in the Workspace.`
    : `${task.instructions}\n\nYour commits are intended for publication. Do not mention Teg or any Goal, Task, attempt, or Agent ID in commit messages.`;
  const spec = tx.agent(agentId)!.spec;
  const base = validate(messages.taskMessage, { version, kind: "task-message", id: options.newId(), taskId,
    attemptId: attempt.id, workspace: spec.workspace?.path ?? null, instructions });
  const { message, files } = failure?.tails ? withForgeFailure(base, spec.agentDir, failure.request, failure.tails) : { message: base };
  const oversized = Buffer.byteLength(encode(message)) - 1 > maxFrameBytes;
  if (oversized && !task.planning) return reject("invalid-message");
  tx.assignTask(attempt);
  if (oversized) {
    const name = "planning-task.txt";
    tx.requestMessage(agentId, { ...message, instructions: `Read the planning Task instructions at ${join(spec.agentDir, name)}.` },
      { name, text: instructions });
  } else tx.requestMessage(agentId, message, files);
  tx.appendEvent({ kind: "task-assigned", taskId, agentId, at: options.clock.now() });
  return ok(attempt);
}

export function messageSent(tx: Tx, identity: LaunchIdentity, messageId: string, clock: Clock) {
  const message = tx.message(messageId);
  if (tx.agent(identity.agentId)?.launchNumber !== identity.launchNumber) return reject("launch-mismatch");
  if (message?.agentId !== identity.agentId || message.cancelledAt !== null) return reject("invalid-message");
  if (!message.requested) return ok(undefined);
  const at = clock.now();
  tx.markMessageSent(messageId, at);
  tx.setSettled(identity.agentId, null);
  tx.appendEvent({ ...identity, messageId, kind: "message-sent", at });
  return ok(undefined);
}

export function acknowledgeMessage(tx: Tx, identity: LaunchIdentity, messageId: string, clock: Clock) {
  const message = tx.message(messageId);
  if (tx.agent(identity.agentId)?.launchNumber !== identity.launchNumber) return reject("launch-mismatch");
  if (message?.agentId !== identity.agentId || message.sentAt === null || message.cancelledAt !== null) return reject("invalid-message");
  if (message.acknowledgedAt !== null) return ok(undefined);
  const at = clock.now();
  tx.acknowledgeMessage(messageId, at);
  tx.appendEvent({ ...identity, messageId, kind: "message-acknowledged", at });
  return ok(undefined);
}
