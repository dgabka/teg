import { isDeepStrictEqual } from "node:util";
import { messages, ProtocolError, reportOutcome as outcomeSchema, validate } from "../../protocol/index.ts";
import type { JournalReport, LaunchIdentity, ReportOutcome } from "../../protocol/index.ts";
import type { CopyCommitResult, Tx } from "../../record/index.ts";
import type { KernelOptions } from "./launch.ts";
import { ok, reject } from "./result.ts";

function authorize(tx: Tx, { agentId, launchNumber }: LaunchIdentity) {
  const agent = tx.agent(agentId);
  if (agent?.launchNumber !== launchNumber) return reject("launch-mismatch");
  return agent.roleKind === "specialist" ? ok(undefined) : reject("invalid-message");
}

export function applyReport(tx: Tx, identity: LaunchIdentity, input: JournalReport, options: KernelOptions) {
  const caller = authorize(tx, identity);
  if (!caller.ok) return caller;
  try { validate(messages.reportOutcome, input); }
  catch (error) { if (error instanceof ProtocolError) return reject("invalid-message"); throw error; }
  const { agentId } = identity;
  const previous = tx.appliedReport(agentId, input.sequence);
  if (previous) return isDeepStrictEqual(previous, input) ? ok(undefined) : reject("invalid-message");
  // Rejected entries may leave gaps; only exact replays can go backwards.
  if (input.sequence <= (tx.lastAppliedReport(agentId) ?? 0)) return reject("invalid-message");
  const { version: _, kind: _kind, sequence: _sequence, ...outcome } = input;
  const result = recordOutcome(tx, agentId, outcome, options);
  if (result.ok) tx.recordAppliedReport(agentId, input);
  return result;
}

export function reportOutcome(tx: Tx, identity: LaunchIdentity, input: ReportOutcome, options: KernelOptions) {
  const caller = authorize(tx, identity);
  if (!caller.ok) return caller;
  try { validate(outcomeSchema, input); }
  catch (error) { if (error instanceof ProtocolError) return reject("invalid-message"); throw error; }
  return recordOutcome(tx, identity.agentId, input, options, true);
}

function recordOutcome(tx: Tx, agentId: string, { attemptId, ...report }: ReportOutcome, options: KernelOptions,
  allowDuplicate = false) {
  const { result, commit } = report;
  const attempt = tx.attempt(attemptId);
  if (!attempt || attempt.agentId !== agentId) return reject("not-current-attempt");
  const task = tx.task(attempt.taskId);
  if (!task || task.attemptId !== attemptId) return reject("not-current-attempt");
  if (attempt.reported) return allowDuplicate && isDeepStrictEqual(attempt.reported, report)
    ? ok(undefined) : reject("already-reported");
  if (result === "done" && task.source !== null && !commit) return reject("commit-required");
  if (task.state !== "assigned" || (commit !== undefined && !task.checkout) ||
    (result === "done" && task.source !== null && (!task.checkout || !task.resultCommit))) {
    return reject("invalid-message");
  }
  tx.setReported(attemptId, report);
  if (result === "done" && commit && task.checkout && task.resultCommit) {
    const { repository, gitDir } = task.checkout;
    tx.requestGit({ kind: "copy-commit", id: options.newId(), taskId: task.id, attemptId, repository, gitDir,
      commit, base: task.resultCommit });
  } else {
    tx.finishOutcome(attemptId, result);
    if (result !== "blocked") tx.finishTask(task.id, result);
  }
  tx.appendEvent({ kind: "outcome-reported", taskId: task.id, agentId, at: options.clock.now() });
  return ok(undefined);
}

export function copyCommitFinished(tx: Tx, id: string, result: CopyCommitResult, options: KernelOptions) {
  const effect = tx.gitEffect(id);
  if (effect?.request.kind !== "copy-commit") return reject("invalid-message");
  if (effect.result) return "status" in effect.result && effect.result.status === result.status
    ? ok(undefined) : reject("invalid-message");
  const { attemptId, taskId, commit, base } = effect.request;
  const task = tx.task(taskId);
  const attempt = tx.attempt(attemptId);
  if (task?.attemptId !== attemptId || task.state !== "assigned" || task.resultCommit !== base ||
    attempt?.reported?.result !== "done" || attempt.reported.commit !== commit || attempt.outcome !== null) {
    return reject("invalid-message");
  }

  const { status } = result;
  const accepted = status === "accepted";
  tx.finishGit(id, result);
  tx.finishOutcome(attemptId, accepted ? "done" : status);
  if (accepted) tx.finishTask(taskId, "done", commit);
  tx.appendEvent({ kind: accepted ? "outcome-accepted" : "outcome-rejected", taskId, agentId: attempt.agentId,
    at: options.clock.now() });
  return ok(undefined);
}
