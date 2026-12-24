import type { JournalReport, LaunchIdentity } from "../../protocol/index.ts";
import type { Tx } from "../../record/index.ts";
import { launch } from "./launch.ts";
import type { KernelOptions } from "./launch.ts";
import { ok, reject } from "./result.ts";

export function recordSettled(tx: Tx, identity: LaunchIdentity, report: Extract<JournalReport, { kind: "agent-settled" }>, options: KernelOptions) {
  const { agentId, launchNumber } = identity;
  // Replaying the journal must not make an earlier launch (or turn) count as idle.
  const last = tx.lastMessageSent(identity) ?? null;
  if (report.agentId !== agentId || report.launchNumber > launchNumber) return reject("launch-mismatch");
  if (report.launchNumber === launchNumber && report.lastMessageId === last &&
    (last === null || tx.message(last)?.acknowledgedAt != null) && !tx.stopPhase(agentId)) {
    tx.setSettled(agentId, report.error);
    tx.appendEvent({ ...identity, kind: "agent-settled", at: options.clock.now() });
  }
  return ok(undefined);
}

export function requestIdleStops(tx: Tx, options: KernelOptions) {
  for (const identity of tx.stopCandidates()) {
    tx.setStopPhase(identity.agentId, "closing");
    tx.appendEvent({ ...identity, kind: "agent-stop-requested", at: options.clock.now() });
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
