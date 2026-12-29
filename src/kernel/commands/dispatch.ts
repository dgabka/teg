import { join } from "node:path";
import { encode, maxFrameBytes, messages, validate, version } from "../../protocol/index.ts";
import type { LaunchIdentity } from "../../protocol/index.ts";
import type { Agent, Tx } from "../../record/index.ts";
import type { Clock } from "../ports.ts";
import { standingForgeFailure, withForgeFailure } from "./forge-gate.ts";
import { launch } from "./launch.ts";
import type { KernelOptions } from "./launch.ts";
import { ok, reject } from "./result.ts";
import { planWorkspace, workspaceSources } from "./task.ts";

export function dispatch(tx: Tx, taskId: string, connected: readonly string[], options: KernelOptions, plan?: { stoppedAgentId?: string }) {
  const task = tx.task(taskId);
  if (task?.state !== "ready") return reject("invalid-message");
  const verdict = tx.verdictTask(taskId);
  if (!!(task.planTask || verdict) !== !!plan) return reject("invalid-message");
  const previous = task.attemptId ? tx.attempt(task.attemptId)! : undefined;
  const original = previous && tx.agent(previous.agentId);
  const failure = standingForgeFailure(tx, taskId);
  if (failure?.tails === null || (previous && (!original || original.operationId !== task.operationId))) return reject("invalid-message");
  const sources = workspaceSources(tx, task);
  if (!sources) return reject("invalid-message");
  // The launch specification is immutable, including its Workspace grants.
  const coversWorkspaces = (agent: Agent) => {
    const grants = agent.spec.workspaces ?? (agent.spec.workspace ? [agent.spec.workspace] : []);
    return grants.length === sources.length && sources.every(({ checkout }) => {
      const workspace = tx.workspaceIntent(agent.agentId, checkout.repository);
      return workspace?.branch === planWorkspace(task, checkout, agent.agentId, options).branch &&
        grants.some(grant => workspace.path === grant.path && workspace.gitDir === grant.gitDir);
    });
  };
  const replacePlanner = !!(task.planning && original && !coversWorkspaces(original));
  const idle = !plan && !replacePlanner && tx.idleAgents(task.role, task.operationId).find(agent =>
    agent.roleKind === "specialist" && connected.includes(agent.agentId) &&
    (original ? agent.agentId === original.agentId : coversWorkspaces(agent)));
  if (!plan && original && !idle && tx.stopPhase(original.agentId) !== "stopped" &&
    !(task.planning && tx.launchModelStatus(original) === "failed")) return reject("invalid-message");
  if (replacePlanner || (plan && previous && !plan.stoppedAgentId)) tx.clearTaskAssignment(taskId);
  const resumeId = plan ? plan.stoppedAgentId : replacePlanner ? undefined : original?.agentId;
  const selected = idle ? ok(idle) : resumeId
    ? launch(tx, { agentId: resumeId }, options, connected.includes(resumeId))
    : launch(tx, { taskId }, options, false);
  if (!selected.ok) return selected;
  const { agentId } = selected.value;
  const attempt = { id: options.newId(), taskId, agentId };
  const spec = tx.agent(agentId)!.spec;
  const workspaces = spec.workspaces ?? (task.operationId && spec.workspace && sources.length === 1
    ? [{ repository: sources[0].checkout.repository, path: spec.workspace.path }] : []);
  const locations = workspaces.map(({ repository, path }) => `${JSON.stringify(repository)}: ${JSON.stringify(path)}`).join("\n");
  const workspaceBrief = (locations ? `\n\nRepositories and Workspaces:\n${locations}` : "") +
    (spec.workspaces ? "\nBefore starting the Task, read AGENTS.md in each Workspace where it exists." : "");
  const returnedPlan = replacePlanner ? tx.latestPlan(task.operationId!) : undefined;
  const target = task.planTask && tx.taskWorkRepository(task)?.checkout;
  const repositoryBrief = !plan ? "" : target ? `\n\nRepository this Task changes: ${JSON.stringify(target.repository)}. Commit only in its Workspace.`
    : "\n\nThis Task changes no repository. Do not commit.";
  const instructions = (verdict ? task.instructions : task.planning
    ? `${task.instructions}\n\nPrepare the Operation's Plan and submit it with submit_plan. Staffing: ${JSON.stringify(tx.operation(task.operationId!)!.definition.staffing)}. Leave nothing uncommitted or untracked in any Workspace.`
    : `${task.instructions}\n\nYour commits are intended for publication. Do not mention Teg or any Goal, ${plan ? "Operation, " : ""}Task, attempt, or Agent ID in commit messages.`) + (verdict ? "" : repositoryBrief) + workspaceBrief +
    (plan ? "\nLeave nothing uncommitted or untracked in any Workspace." : "") +
    (returnedPlan ? `\n\nReturned Plan version ${returnedPlan.version}:\n${JSON.stringify(returnedPlan.plan, null, 2)}` : "");
  const base = validate(messages.taskMessage, { version, kind: "task-message", id: options.newId(), taskId,
    attemptId: attempt.id, workspace: plan ? (target ? workspaces.find(workspace => workspace.repository === target.repository)!.path : null)
      : spec.workspace?.path ?? null, instructions });
  const { message, files } = failure?.tails ? withForgeFailure(base, spec.agentDir, failure.request, failure.tails) : { message: base };
  const oversized = Buffer.byteLength(encode(message)) - 1 > maxFrameBytes;
  if (oversized && !task.operationId) return reject("invalid-message");
  tx.assignTask(attempt);
  if (oversized || returnedPlan) {
    const name = verdict ? `verdict-${attempt.id}.txt` : task.planning ? "planning-task.txt" : "task.txt";
    tx.requestMessage(agentId, { ...message, instructions: `Read the Task instructions at ${join(spec.agentDir, name)}.` },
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
