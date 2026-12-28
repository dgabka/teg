import type { LaunchIdentity, RejectionReason } from "../../protocol/index.ts";
import type { Agent, CreateBlockEffect, ModelProvider, ModelTokenEffect, ModelTokenResult, Tx } from "../../record/index.ts";
import type { Clock } from "../ports.ts";
import type { KernelOptions } from "./launch.ts";
import { requestOperationNotice, requestTaskNotice } from "./notice.ts";
import { ok, reject } from "./result.ts";

// Pi starts refreshing OAuth credentials itself at five minutes. Export with a
// larger minimum, and start renewal while there is still time to retry.
const renewBeforeMs = 6 * 60_000;
export const minimumValidityMs = 7 * 60_000;

// Seven consecutive failures reach the cap (5, 10, 20, 40, 80, 160, 300 seconds).
const backoffHistory = 7;
function loginBackoff(completions: { at: number; error: string | null }[]) {
  const latest = completions[0];
  if (!latest || latest.error === null) return;
  const success = completions.findIndex(completion => completion.error === null);
  const failures = success < 0 ? completions.length : success;
  return { error: latest.error, nextAt: latest.at + Math.min(300_000, 5_000 * 2 ** (failures - 1)) };
}

export function waitingLaunchRetries(record: Pick<Tx, "waitingOperationLaunches" | "launchCompletions">) {
  return record.waitingOperationLaunches().flatMap(launch => {
    const retry = loginBackoff(record.launchCompletions(launch.id, backoffHistory));
    return retry ? [{ ...launch, retry }] : [];
  });
}

export function retryLaunchLogins(tx: Tx, connected: readonly string[], clock: Clock) {
  const at = clock.now();
  for (const { id, agentId, failed, retry } of waitingLaunchRetries(tx)) {
    if (!failed || retry.nextAt > at || connected.includes(agentId)) continue;
    // Retry authentication for the same launch; the Agent's process has not started.
    tx.retryModelToken(id);
    tx.appendEvent({ kind: "model-token-requested", modelEffectId: id, at });
  }
}

function request(tx: Tx, effect: ModelTokenEffect, at: number) {
  tx.requestModelToken(effect);
  tx.appendEvent({ kind: "model-token-requested", modelEffectId: effect.id, at });
}

export function requestAuthenticatedBlock(tx: Tx, block: Omit<CreateBlockEffect, "sessionLabel">, provider: ModelProvider, at: number) {
  tx.requestBlock({ ...block, sessionLabel: "teg" });
  const { agentId, launchNumber, id } = block;
  request(tx, { id, kind: "model-token", provider, targets: [{ agentId, launchNumber }], blockEffectId: id }, at);
}

export function authenticationRejection(status: ReturnType<Tx["launchModelStatus"]>): RejectionReason | undefined {
  if (status === "failed") return "model-login-failed";
  if (status === "pending") return "launch-mismatch";
}

export function renewModelTokens(tx: Tx, running: readonly string[], clock: Clock, newId: () => string) {
  const providers = new Map<ModelProvider, Agent[]>();
  for (const id of new Set(running)) {
    const agent = tx.agent(id);
    if (!agent || tx.retirement(id) || tx.launchModelStatus(agent) !== "ready") continue;
    if (!providers.has(agent.provider)) providers.set(agent.provider, []);
    providers.get(agent.provider)!.push(agent);
  }
  const now = clock.now();
  for (const [provider, agents] of providers) {
    if (!agents.some(agent => (agent.modelExpires ?? 0) <= now + renewBeforeMs) || tx.hasPendingRenewal(provider)) continue;
    const retry = loginBackoff(tx.renewalCompletions(provider, backoffHistory));
    if (retry && now < retry.nextAt) continue;
    const targets: LaunchIdentity[] = agents.map(({ agentId, launchNumber }) => ({ agentId, launchNumber }));
    request(tx, { id: newId(), kind: "model-token", provider, targets, blockEffectId: null }, now);
  }
  return ok(undefined);
}

export function prepareAuthenticatedBlock(tx: Tx, id: string, clock: Clock) {
  const effect = tx.modelTokenEffect(id);
  if (!effect?.result || "error" in effect.result || effect.blockEffectId === null) return reject("invalid-message");
  const at = clock.now();
  if (effect.result.expires > at + renewBeforeMs) {
    const block = tx.effect(effect.blockEffectId)!;
    const visible = tx.agent(block.agentId)!.roleKind === "chief";
    return ok({ visible, replaceBlockId: visible ? tx.previousBlock(block) : undefined });
  }
  // An unfinished block effect can outlive the credentials from its original launch.
  tx.retryModelToken(id);
  tx.appendEvent({ kind: "model-token-requested", modelEffectId: id, at });
  return ok(undefined);
}

function settleFailedAssignment(tx: Tx, agentId: string, at: number, options: KernelOptions) {
  // An outcome already reported by a previous launch can still finish independently.
  const attempt = tx.unreportedAssignment(agentId);
  if (!attempt || tx.task(attempt.taskId)?.operationId !== undefined) return;
  tx.finishOutcome(attempt.id, "failed");
  tx.finishTask(attempt.taskId, "failed");
  tx.cancelTaskDelivery(agentId, attempt.id, at);
  tx.appendEvent({ kind: "task-launch-failed", taskId: attempt.taskId, agentId, error: "model-login-failed", at });
  requestTaskNotice(tx, attempt.taskId, "Task launch failed: model-login-failed.", options);
}

export function recoverFailedLaunches(tx: Tx, options: KernelOptions) {
  const at = options.clock.now();
  for (const { id } of tx.failedLaunchAgents()) settleFailedAssignment(tx, id, at, options);
  return ok(undefined);
}

export function modelTokenFinished(tx: Tx, id: string, result: ModelTokenResult, options: KernelOptions) {
  const effect = tx.modelTokenEffect(id);
  if (!effect) return reject("invalid-message");
  if (effect.result) return JSON.stringify(effect.result) === JSON.stringify(result) ? ok(undefined) : reject("invalid-message");
  const at = options.clock.now();
  if ("expires" in result && result.expires <= at + renewBeforeMs) result = { error: "issued model token expires too soon" };
  tx.finishModelToken(effect, result);
  if ("error" in result && effect.blockEffectId !== null) {
    const block = tx.effect(effect.blockEffectId);
    if (block?.blockId === null && tx.agent(block.agentId)?.launchNumber === block.launchNumber) {
      const [waiting] = tx.waitingOperationLaunches(id);
      if (waiting) {
        const [previous] = tx.launchCompletions(id, 1);
        if (previous?.error == null) {
          const detail = `Model login failed for ${waiting.role}: ${result.error}. Waiting to retry; check the user's Pi login.`;
          requestOperationNotice(tx, { goalId: waiting.goalId, operationId: waiting.operationId }, detail, options);
          const assignment = tx.unreportedAssignment(block.agentId);
          if (assignment) requestTaskNotice(tx, assignment.taskId, detail, options);
        }
      } else settleFailedAssignment(tx, block.agentId, at, options);
    }
  }
  const marker = { modelEffectId: id, at };
  tx.appendEvent("error" in result ? { ...marker, kind: "model-token-failed", error: result.error }
    : { ...marker, kind: "model-token-issued" });
  return ok(undefined);
}
