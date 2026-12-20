import type { LaunchIdentity } from "../../protocol/index.ts";
import type { CopyCommitResult, DoneReport, Tx } from "../../record/index.ts";
import type { KernelOptions } from "./launch.ts";
import { ok, reject } from "./result.ts";

export type ReportOutcome = DoneReport & { attemptId: string };

export function reportOutcome(tx: Tx, identity: LaunchIdentity, input: ReportOutcome, options: KernelOptions) {
  const { agentId, launchNumber } = identity;
  if (tx.agent(agentId)?.launchNumber !== launchNumber) return reject("launch-mismatch");
  const { attemptId, result, summary, commit } = input;
  if (typeof attemptId !== "string" || result !== "done" || typeof summary !== "string" || typeof commit !== "string" ||
    !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit)) return reject("invalid-message");
  const attempt = tx.attempt(attemptId);
  if (!attempt || attempt.agentId !== agentId) return reject("invalid-message");
  const task = tx.task(attempt.taskId);
  if (!task?.checkout || !task.resultCommit || task.attemptId !== attemptId) return reject("invalid-message");
  if (attempt.reported) return attempt.reported.commit === commit && attempt.reported.summary === summary
    ? ok(undefined) : reject("invalid-message");

  const { repository, gitDir } = task.checkout;
  tx.setReported(attemptId, { result, summary, commit });
  tx.requestGit({ kind: "copy-commit", id: options.newId(), taskId: task.id, attemptId, repository, gitDir,
    commit, base: task.resultCommit });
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
  if (task?.attemptId !== attemptId || task.state !== "open" || task.resultCommit !== base ||
    attempt?.reported?.commit !== commit || attempt.outcome !== null) return reject("invalid-message");

  const { status } = result;
  const accepted = status === "accepted";
  tx.finishGit(id, result);
  tx.finishOutcome(attemptId, accepted ? "done" : status);
  if (accepted) tx.completeTask(taskId, commit);
  tx.appendEvent({ kind: accepted ? "outcome-accepted" : "outcome-rejected", taskId, agentId: attempt.agentId,
    at: options.clock.now() });
  return ok(undefined);
}
