import { attemptFailureText } from "../../protocol/index.ts";
import type { AttemptFailure, JournalReport, LaunchIdentity } from "../../protocol/index.ts";
import type { Tx } from "../../record/index.ts";
import { finishVerdictTask } from "./command-gate.ts";
import { launch } from "./launch.ts";
import type { KernelOptions } from "./launch.ts";
import { requestTaskNotice } from "./notice.ts";
import { ok, reject } from "./result.ts";

export function recordSettled(tx: Tx, identity: LaunchIdentity, report: Extract<JournalReport, { kind: "agent-settled" }>, options: KernelOptions) {
  const { agentId, launchNumber } = identity;
  // Replaying the journal must not make an earlier launch (or turn) count as idle.
  const last = tx.lastMessageSent(identity) ?? null;
  if (report.agentId !== agentId || report.launchNumber > launchNumber) return reject("launch-mismatch");
  if (report.launchNumber === launchNumber && report.lastMessageId === last &&
    (last === null || tx.message(last)?.acknowledgedAt != null) && !tx.stopPhase(agentId)) {
    const at = options.clock.now();
    tx.setSettled(agentId, report.error);
    tx.appendEvent({ ...identity, kind: "agent-settled", at });
    const attempt = last === null ? undefined : tx.unreportedAssignment(agentId);
    if (attempt && tx.acknowledgedTaskMessage(agentId, attempt.id)) {
      const reason = report.error ? (report.contextFull ? "context-full" : "run-error") : "stopped-without-report";
      failAttempt(tx, agentId, attempt, reason, options);
      // Record the stop before dispatch can reuse this now-idle Agent.
      requestIdleStops(tx, options, agentId);
    }
  }
  return ok(undefined);
}

function failAttempt(tx: Tx, agentId: string, attempt: { id: string; taskId: string }, reason: AttemptFailure, options: KernelOptions) {
  const at = options.clock.now();
  tx.failUnreportedAttempt(attempt.id, reason);
  tx.appendEvent({ kind: "attempt-failed", agentId, taskId: attempt.taskId, error: reason, at });
  const verdict = tx.verdictTask(attempt.taskId);
  if (verdict) finishVerdictTask(tx, verdict, { reason: attemptFailureText[reason] }, options);
  else {
    tx.finishTask(attempt.taskId, "failed");
    requestTaskNotice(tx, attempt.taskId, `Attempt failed: ${attemptFailureText[reason]}.`, options);
  }
}

export function recoverAgents(tx: Tx, options: KernelOptions) {
  for (const identity of tx.interruptedAgents()) {
    const attempt = tx.unreportedAssignment(identity.agentId);
    if (attempt) failAttempt(tx, identity.agentId, attempt, "kernel-restart", options);
    // A reported attempt can still have an unacknowledged brief. Only its effect should replay.
    tx.cancelTaskDelivery(identity.agentId, null, options.clock.now());
    requestStop(tx, identity, options);
  }
  return ok(undefined);
}

function requestStop(tx: Tx, identity: LaunchIdentity, options: KernelOptions) {
  tx.setStopPhase(identity.agentId, "closing");
  tx.appendEvent({ ...identity, kind: "agent-stop-requested", at: options.clock.now() });
}

export function requestIdleStops(tx: Tx, options: KernelOptions, agentId?: string) {
  for (const identity of tx.stopCandidates(agentId)) {
    requestStop(tx, identity, options);
  }
  return ok(undefined);
}

export function stopBlockClosed(tx: Tx, identity: LaunchIdentity, options: KernelOptions) {
  const { agentId, launchNumber } = identity;
  if (tx.agent(agentId)?.launchNumber !== launchNumber) return reject("launch-mismatch");
  const phase = tx.stopPhase(agentId);
  if (!phase) return reject("invalid-message");
  if (phase === "closing") {
    tx.setStopPhase(agentId, "disconnecting");
    tx.appendEvent({ ...identity, kind: "agent-stop-block-closed", at: options.clock.now() });
  }
  return ok(undefined);
}

export function stopDisconnected(tx: Tx, identity: LaunchIdentity, options: KernelOptions) {
  const { agentId, launchNumber } = identity;
  if (tx.agent(agentId)?.launchNumber !== launchNumber) return reject("launch-mismatch");
  const phase = tx.stopPhase(agentId);
  if (phase === "stopped") return ok(undefined);
  if (phase !== "disconnecting") return reject("invalid-message");
  tx.setStopPhase(agentId, "stopped");
  if (tx.retirement(agentId)) tx.markBlockClosed(agentId);
  tx.appendEvent({ ...identity, kind: "agent-stopped", at: options.clock.now() });
  return ok(undefined);
}

export function resumeWaitingAgents(tx: Tx, connected: readonly string[], options: KernelOptions) {
  for (const agent of tx.stoppedAgentsWithMessages()) {
    const result = launch(tx, agent, options, connected.includes(agent.agentId));
    if (!result.ok) return result;
  }
  return ok(undefined);
}
