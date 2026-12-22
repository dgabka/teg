import { isDeepStrictEqual } from "node:util";
import { join } from "node:path";
import { encode, maxFrameBytes, version } from "../../protocol/index.ts";
import type { ForgeGateFailure, Notice, TaskMessage } from "../../protocol/index.ts";
import type { FetchForgeLogs, ForgeLogTails, ForgeMessageFiles, Tx } from "../../record/index.ts";
import { forgeGateDefaults } from "../configuration.ts";
import type { CIReadResult } from "../ports.ts";
import type { KernelOptions } from "./launch.ts";
import { ok, reject } from "./result.ts";

export function ciReadFinished(tx: Tx, id: string, readAt: number, reply: CIReadResult, options: KernelOptions) {
  const delivery = tx.pullRequestEffect(id);
  if (!delivery) return reject("invalid-message");
  // A replay, or a read overtaken by a send-back, has no new evidence.
  if (delivery.stage !== "waiting" || readAt !== delivery.retryAt) return ok(undefined);
  const { ci, deliveredAt, request: { taskId, commit } } = delivery;
  if (deliveredAt === null || (ci?.state !== "waiting" && ci?.state !== "pending")) {
    throw new Error("Waiting forge Gate has no recorded delivery");
  }
  const at = Math.max(readAt, options.clock.now());
  const { firstResultTimeoutMs, completionTimeoutMs } = { ...forgeGateDefaults, ...options.forgeGate };
  const results = "error" in reply || reply.commit !== commit ? [] : reply.results;
  const seenResults = ci.state === "pending" || results.length > 0;
  const failed = results.filter(result => result.status === "failed");
  const incomplete = results.length === 0 || results.some(result => result.status === "pending");
  let reason: ForgeGateFailure["reason"] | undefined;
  if (!incomplete && failed.length) reason = "ci-failed";
  else if (!seenResults && at - deliveredAt >= firstResultTimeoutMs) reason = "first-result-timeout";
  else if (incomplete && at - deliveredAt >= completionTimeoutMs) reason = "completion-timeout";
  if (reason) {
    const attemptId = tx.task(taskId)?.attemptId;
    if (!attemptId || !delivery.result || "error" in delivery.result) throw new Error("Failed forge Gate has no delivered attempt");
    tx.setForgeGate(id, { state: "failed", failure: { reason, results: failed.map(({ name, url }) => ({ name, url })) } }, "draft", null);
    tx.appendEvent({ kind: "forge-gate-failed", taskId, at });
    tx.requestForgeLogs({ kind: "fetch-forge-logs", id: options.newId(), taskId, attemptId, repository: delivery.request.repository,
      pullRequest: delivery.result, reason, jobIds: [...new Set(failed.flatMap(result => result.failingJobs?.map(job => job.id) ?? []))],
      timeoutMs: reason === "first-result-timeout" ? firstResultTimeoutMs : reason === "completion-timeout" ? completionTimeoutMs : undefined,
      results: failed.map(({ name, url, conclusion, description, failingJobs }) =>
        ({ name, url, conclusion: conclusion ?? "unknown", description, failingJobs })),
    });
    return ok(undefined);
  }
  const passing = !incomplete ? results.map(({ name, url }) => ({ name, url })) : undefined;
  // Forge ordering can vary without any change in the results.
  const keys = (refs: NonNullable<typeof passing>) => refs.map(({ name, url }) => JSON.stringify([name, url])).sort();
  if (passing && ci.state === "pending" && ci.previousPass && isDeepStrictEqual(keys(passing), keys(ci.previousPass))) {
    tx.setForgeGate(id, { state: "passed", results: passing }, "mark-ready", null);
    tx.appendEvent({ kind: "forge-gate-passed", taskId, at });
  } else {
    const nextReadAt = Math.min(at + 30_000, !seenResults ? deliveredAt + firstResultTimeoutMs :
      incomplete ? deliveredAt + completionTimeoutMs : Infinity);
    tx.setForgeGate(id, seenResults ? { state: "pending", previousPass: passing } : { state: "waiting" }, "waiting", nextReadAt);
    if (seenResults && ci.state === "waiting") tx.appendEvent({ kind: "forge-gate-pending", taskId, at });
  }
  return ok(undefined);
}

export function forgeLogsFetched(tx: Tx, id: string, tails: ForgeLogTails, options: KernelOptions) {
  const failure = tx.forgeFailure(id);
  if (!failure) return reject("invalid-message");
  if (failure.tails !== null) return ok(undefined);
  tx.finishForgeLogs(id, tails);
  const chief = tx.chief();
  if (chief) {
    const taskId = failure.request.taskId;
    const goal = tx.goalForTask(taskId)!;
    const { message, files } = withForgeFailure<Notice>(
      { version, kind: "notice", id: options.newId(), taskId, goalId: goal.id, text: "" }, chief.spec.agentDir, failure.request, tails);
    tx.requestMessage(chief.agentId, message, files);
  }
  return ok(undefined);
}

export function withForgeFailure<T extends Notice | TaskMessage>(base: T, directory: string, failure: FetchForgeLogs, tails: ForgeLogTails) {
  const prefix = `forge-${encodeURIComponent(base.id)}`;
  const logName = (jobId: number) => `${prefix}-${jobId}.log`;
  const files: ForgeMessageFiles = { failureId: failure.id,
    logs: failure.jobIds.filter(jobId => tails[jobId] != null).map(jobId => ({ jobId, name: logName(jobId) })) };
  const { number, url } = failure.pullRequest;
  const pr = `Pull request #${number} (${url})`;
  const detail = failure.reason === "first-result-timeout" ? `No CI result arrived before the first-result limit (${failure.timeoutMs} ms).`
    : failure.reason === "completion-timeout" ? `CI did not finish before the completion limit (${failure.timeoutMs} ms).` : "Forge Gate failed.";
  const report = [`${pr}: ${detail}`, ...failure.results.flatMap(({ name, conclusion, url, description, failingJobs }) => [
    `${name} [${conclusion}]: ${url}`,
    ...(description === undefined ? [] : [`  Description: ${description}`]),
    ...(failingJobs ?? []).map(job => `  ${job.name} (job ${job.id}): ${tails[job.id] == null ? "log unavailable" : join(directory, logName(job.id))}`),
  ])].join("\n");
  const append = (text: string): T => base.kind === "notice" ? { ...base, text } : { ...base, instructions: `${base.instructions}\n\n${text}` };
  const fits = (message: T) => Buffer.byteLength(encode(message)) - 1 <= maxFrameBytes;
  let message = append(report);
  if (!fits(message)) {
    files.report = { name: `${prefix}.txt`, text: report + "\n" };
    const summary = `forge Gate failed; ${failure.results.length} failing results, ${failure.jobIds.length} failing jobs. Report:`;
    const path = join(directory, files.report.name);
    message = append(`${pr}: ${summary} ${path}`);
    if (!fits(message)) message = append(`Pull request #${number}: ${summary} ${path}`);
    if (!fits(message)) message = append(`Pull request #${number}: ${summary} $HOME/${files.report.name}`);
  }
  return { message, files };
}
