import { isDeepStrictEqual } from "node:util";
import { join } from "node:path";
import { encode, maxFrameBytes, version } from "../../protocol/index.ts";
import type { ForgeGateFailure, JournalReport, Notice, OperationMessage, TaskMessage, WaiveForgeGateRequest } from "../../protocol/index.ts";
import type { FetchForgeLogs, ForgeLogTails, ForgeMessageFiles, RerunResult, Tx } from "../../record/index.ts";
import { forgeGateDefaults } from "../configuration.ts";
import type { CIReadResult } from "../ports.ts";
import { recordClosure, releaseDrafts } from "./delivery.ts";
import type { KernelOptions } from "./launch.ts";
import { ok, reject } from "./result.ts";
import { stopAtReviewCycleLimit } from "./review-cycle-limit.ts";

export function currentResult(work: ReturnType<Tx["workRepositoryById"]>, commit: string) {
  // Operation branches are reserved only after the final Milestone and outcome.
  return work?.resultCommit === commit && (work.state === "done" || (work.state === null && work.branch !== null));
}

export function currentDelivery(tx: Tx, { id, workRepositoryId, commit }: { id: string; workRepositoryId: number; commit: string }) {
  return currentResult(tx.workRepositoryById(workRepositoryId), commit) && tx.goalForRepository(workRepositoryId)?.state === "open" &&
    tx.latestPush(workRepositoryId)?.request.id === id;
}

export function waiveOperationForgeGate(tx: Tx, directorId: string,
  { operationId, commit, reason }: Extract<JournalReport, { kind: "waive-operation-forge-gate" }>, options: KernelOptions) {
  const operation = tx.operation(operationId);
  if (operation?.directorId !== directorId) return reject("invalid-message");
  if (operation.definition.allowForgeGateWaiver !== true) return reject("forge-gate-waiver-not-granted");
  return waiveForgeGate(tx, { goalId: operation.goalId, commit }, options, { directorId, reason });
}

export function waiveForgeGate(tx: Tx, { goalId, commit }: WaiveForgeGateRequest, options: KernelOptions,
  director?: { directorId: string; reason: string }) {
  const goal = tx.goalById(goalId);
  if (!goal) return reject("unknown-goal");
  const works = goal.taskId ? [tx.workRepositoryForGoal(goalId)] : tx.operationWorkRepositories(tx.operationIdForGoal(goalId)!);
  const matches = works.flatMap(work => {
    const push = work && tx.latestPush(work.id);
    return push?.result?.status === "pushed" && push.request.commit === commit && currentResult(work, commit) ? [push] : [];
  });
  if (matches.length > 1) return reject("forge-gate-unavailable", "More than one repository delivered this commit.");
  const [push] = matches;
  if (!push) {
    return reject("commit-mismatch");
  }
  const { id, workRepositoryId } = push.request;
  const delivery = tx.pullRequestEffect(id);
  switch (delivery?.ci?.state) {
    case "waiting": return reject("forge-gate-waiting");
    case "pending": return reject("forge-gate-pending");
    case "passed": return reject("forge-gate-passed");
    case "waived": return reject("forge-gate-already-waived");
    case "failed": break;
    default: return reject("forge-gate-unavailable");
  }
  if (goal.state !== "open" || delivery.stage !== "draft") return reject("forge-gate-unavailable");
  const at = options.clock.now();
  // A queued or in-flight rerun must not replace the waiver with a pending Gate.
  if (delivery.rerun?.state === "requested") tx.setForgeRerun(id, null);
  const waiver = director ? { commit, at, author: "director" as const, ...director } : { commit, at, author: "user" as const };
  tx.setForgeGate(id, { state: "waived", waiver }, "draft", at + 30_000);
  releaseDrafts(tx, workRepositoryId, id, at);
  tx.appendEvent({ kind: "forge-gate-waived", workRepositoryId, at });
  return ok({ goalId, commit });
}

/** The evidence of a forge Gate that still fails at the delivered commit. A send-back leaves the Gate as it was. */
export function standingForgeFailure(tx: Tx, taskId: string) {
  const work = tx.workRepository(taskId);
  const push = work && tx.latestPush(work.id);
  if (push && tx.pullRequestEffect(push.request.id)?.ci?.state === "failed") return tx.latestForgeFailure(push.request.workRepositoryId);
}

/** Reads a Gate again that a send-back stopped. Its limits count from now. */
export function resumeForgeGate(tx: Tx, id: string, options: KernelOptions) {
  const delivery = tx.pullRequestEffect(id);
  if (delivery?.stage !== "draft" || delivery.ci?.state === "failed") return;
  const { ci, request: { workRepositoryId } } = delivery;
  const at = options.clock.now();
  tx.restartForgeLimits(id, at);
  if (ci?.state === "waiting" || ci?.state === "pending") {
    tx.setForgeGate(id, ci.state === "pending" ? { state: "pending", replacedRuns: ci.replacedRuns } : ci, "waiting", at);
    tx.appendEvent({ kind: `forge-gate-${ci.state}`, workRepositoryId, at });
  } else tx.setPullRequestStage(id, null); // The Task was sent back before its workflows were inspected.
}

export function rerunFailedCI(tx: Tx, agentId: string, input: Extract<JournalReport, { kind: "rerun-failed-ci" | "rerun-operation-ci" }>,
  options: KernelOptions) {
  if (input.kind === "rerun-operation-ci" && tx.operation(input.operationId)?.directorId !== agentId) return reject("invalid-message");
  const work = input.kind === "rerun-failed-ci" ? tx.workRepository(input.taskId) :
    tx.operationWorkRepositories(input.operationId).find(work => work.repository === input.repository);
  const push = work && tx.latestPush(work.id);
  const delivery = push && tx.pullRequestEffect(push.request.id);
  if (!delivery || delivery.stage !== "draft" || delivery.ci?.state !== "failed" || !delivery.ci.failedRuns?.length ||
    delivery.rerun?.state === "requested" || !currentDelivery(tx, delivery.request)) return reject("ci-not-rerunnable");
  tx.setForgeRerun(delivery.request.id, { state: "requested", rerunId: options.newId(), runs: delivery.ci.failedRuns });
  return ok(undefined);
}

export function ciRerunFinished(tx: Tx, id: string, rerunId: string, results: readonly RerunResult[], options: KernelOptions) {
  const delivery = tx.pullRequestEffect(id);
  if (!delivery) return reject("invalid-message");
  const { ci, rerun } = delivery;
  if (rerun?.state !== "requested" || rerun.rerunId !== rerunId) return ok(undefined);
  if (ci?.state !== "failed" || results.length !== rerun.runs.length) return reject("invalid-message");
  const errors = results.flatMap((result, index) => "error" in result ? [`Run ${rerun.runs[index].id}: ${result.error}`] : []);
  const runs = rerun.runs.filter((_, index) => !("error" in results[index]));
  if (runs.length === 0) {
    tx.setForgeRerun(id, { state: "refused", error: errors.join("; ") });
  } else {
    const at = options.clock.now();
    const replacedRuns = [...new Map([...(ci.replacedRuns ?? []), ...runs].map(run => [run.id, run])).values()];
    tx.setForgeRerun(id, { state: "started", at, ...(errors.length && { error: errors.join("; ") }) });
    tx.setForgeGate(id, { state: "pending", replacedRuns }, "waiting", at);
    tx.appendEvent({ kind: "forge-gate-pending", workRepositoryId: delivery.request.workRepositoryId, at });
  }
  return ok(undefined);
}

export function ciReadFinished(tx: Tx, id: string, readAt: number, reply: CIReadResult, options: KernelOptions) {
  const delivery = tx.pullRequestEffect(id);
  if (!delivery) return reject("invalid-message");
  // A replay, or a read overtaken by a send-back, has no new evidence.
  if (delivery.stage !== "waiting" || readAt !== delivery.retryAt || !currentDelivery(tx, delivery.request) ||
    !tx.forgeDeliveryActive(delivery.request.workRepositoryId)) return ok(undefined);
  const { ci, rerun, request: { workRepositoryId, commit } } = delivery;
  let startedAt = rerun?.state === "started" ? rerun.at : delivery.deliveredAt;
  if (startedAt === null || (ci?.state !== "waiting" && ci?.state !== "pending" && ci?.state !== "passed")) {
    throw new Error("Waiting forge Gate has no recorded delivery");
  }
  const at = Math.max(readAt, options.clock.now());
  if ("error" in reply) {
    // A failed read is no evidence about CI, so it leaves the Gate and any earlier matching read as they are.
    if (reply.closed) recordClosure(tx, id, reply.error, options);
    tx.deferPullRequest(id, reply.error, at + 30_000);
    return ok(undefined);
  }
  const { firstResultTimeoutMs, completionTimeoutMs } = { ...forgeGateDefaults, ...options.forgeGate };
  const replacedRuns = ci.state === "pending" ? ci.replacedRuns : undefined;
  const previousAttempts = new Map(replacedRuns?.map(run => [run.id, run.attempt]));
  const observed = new Set<number>();
  const results = reply.commit !== commit ? [] : reply.results.filter(({ run }) => {
    if (!run) return true;
    const previous = previousAttempts.get(run.id);
    if (previous === undefined) return true;
    if (run.attempt <= previous) return false;
    observed.add(run.id);
    return true;
  });
  const seenResults = ci.state !== "waiting" || results.length > 0;
  if (ci.state === "passed") startedAt = at;
  const failed = results.filter(result => result.status === "failed");
  const incomplete = observed.size < previousAttempts.size || results.length === 0 || results.some(result => result.status === "pending");
  let reason: ForgeGateFailure["reason"] | undefined;
  if (!incomplete && failed.length) reason = "ci-failed";
  else if (!seenResults && at - startedAt >= firstResultTimeoutMs) reason = "first-result-timeout";
  else if (incomplete && at - startedAt >= completionTimeoutMs) reason = "completion-timeout";
  if (reason) {
    if (!delivery.result || "error" in delivery.result) throw new Error("Failed forge Gate has no delivered pull request");
    const failedRuns = [...new Map(failed.flatMap(({ run }) => run ? [[run.id, run] as const] : [])).values()];
    tx.setForgeGate(id, { state: "failed", failure: { reason, results: failed.map(({ name, url }) => ({ name, url })) },
      failedRuns, replacedRuns }, "draft", tx.goalForRepository(workRepositoryId)?.taskId ? null : at + 30_000);
    tx.appendEvent({ kind: "forge-gate-failed", workRepositoryId, at });
    const operationId = tx.operationIdForGoal(tx.goalForRepository(workRepositoryId)!.id);
    if (operationId) {
      const final = tx.finalMilestone(operationId)!;
      const round = tx.latestGateRound(operationId, final.position);
      if (round) stopAtReviewCycleLimit(tx, operationId, final, round.number, "failed-ci", options);
    }
    tx.requestForgeLogs({ kind: "fetch-forge-logs", id: options.newId(), workRepositoryId, repository: delivery.request.repository,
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
  const previous = ci.state === "passed" ? ci.results : ci.state === "pending" ? ci.previousPass : undefined;
  if (passing && previous && isDeepStrictEqual(keys(passing), keys(previous))) {
    tx.setForgeGate(id, { state: "passed", results: passing }, "waiting", at + 30_000);
    if (ci.state !== "passed") tx.appendEvent({ kind: "forge-gate-passed", workRepositoryId, at });
    releaseDrafts(tx, workRepositoryId, id, at);
  } else {
    if (ci.state === "passed") tx.restartForgeLimits(id, at);
    const nextReadAt = Math.min(at + 30_000, !seenResults ? startedAt + firstResultTimeoutMs :
      incomplete ? startedAt + completionTimeoutMs : Infinity);
    tx.setForgeGate(id, seenResults ? { state: "pending", previousPass: passing, replacedRuns } : { state: "waiting" }, "waiting", nextReadAt);
    if (seenResults && ci.state !== "pending") tx.appendEvent({ kind: "forge-gate-pending", workRepositoryId, at });
  }
  return ok(undefined);
}

export function forgeLogsFetched(tx: Tx, id: string, tails: ForgeLogTails, options: KernelOptions) {
  const failure = tx.forgeFailure(id);
  if (!failure) return reject("invalid-message");
  if (failure.tails !== null) return ok(undefined);
  tx.finishForgeLogs(id, tails);
  const goal = tx.goalForRepository(failure.request.workRepositoryId);
  if (!goal) return ok(undefined);
  const operationId = tx.operationIdForGoal(goal.id);
  const supervisor = operationId ? tx.agent(tx.operation(operationId)!.directorId) : tx.chief();
  if (supervisor) {
    const base = { version, id: options.newId(), goalId: goal.id, text: "" } as const;
    const { message, files } = withForgeFailure<Notice | OperationMessage>(operationId
      ? { ...base, kind: "operation-notice", operationId } : { ...base, kind: "notice", taskId: goal.taskId! },
      supervisor.spec.agentDir, failure.request, tails);
    tx.requestMessage(supervisor.agentId, message, files);
  }
  return ok(undefined);
}

export function withForgeFailure<T extends Notice | OperationMessage | TaskMessage>(base: T, directory: string, failure: FetchForgeLogs, tails: ForgeLogTails) {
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
  const append = (text: string): T => base.kind !== "task-message" ? { ...base, text } : { ...base, instructions: `${base.instructions}\n\n${text}` };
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
