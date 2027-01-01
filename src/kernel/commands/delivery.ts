import type { JournalReport } from "../../protocol/index.ts";
import type { Tx } from "../../record/index.ts";
import type { Git } from "../ports.ts";
import type { KernelOptions } from "./launch.ts";
import { requestOperationNotice } from "./notice.ts";
import { ok, reject } from "./result.ts";
import { mentionsInternalReference, validBranch } from "./task.ts";

type Outcome = Extract<JournalReport, { kind: "report-operation-outcome" | "deliver-again" }>;
type Branch = Parameters<Git["checkBranch"]>[0];
export type BranchChecks = { branches: (Branch & { status: Awaited<ReturnType<Git["checkBranch"]>> })[] };

function changedRepositories(tx: Tx, operationId: string) {
  return tx.operationWorkRepositories(operationId).filter(work => work.resultCommit !== work.startCommit);
}

export function requestOperationOutcome(tx: Tx, operationId: string, options: KernelOptions) {
  if (tx.currentMilestone(operationId)) return;
  const { directorId, goalId } = tx.operation(operationId)!;
  const { version, plan } = tx.latestPlan(operationId)!;
  const repositories = changedRepositories(tx, operationId).filter(work => !work.branch).map(work => work.repository);
  if (tx.operationOutcome(operationId) && !repositories.length) {
    deliverVerifiedHeads(tx, operationId, options);
    return;
  }
  requestOperationNotice(tx, { operationId, goalId }, `Final Milestone passed. Use report_operation_outcome with planVersion ${version}. ` +
    `Repositories needing delivery details: ${JSON.stringify(repositories)}. Or add Tasks to segment ${plan.segments.length} with amend_plan.`, options, directorId);
}

// Run both before reading remotes and in the transaction accepting the report.
export function prepareDeliveries(tx: Tx, directorId: string, report: Outcome) {
  const { operationId } = report;
  const operation = tx.operation(operationId);
  if (operation?.directorId !== directorId) return reject("invalid-message");
  if (operation.state !== "delivering" || tx.pendingAdditions(operationId).length) return reject("operation-not-deliverable");
  if (report.kind === "deliver-again") {
    const { repository } = report;
    const work = changedRepositories(tx, operationId).find(work => work.repository === repository);
    const push = work && tx.latestPush(work.id);
    if (!work || !push?.request.pullRequest || push.request.commit !== work.resultCommit) return reject("operation-not-deliverable");
    const previous = tx.pullRequestEffect(push.request.id);
    const branch = report.branch ?? push.request.branch;
    const checkBranch = branch !== push.request.branch;
    if (push.result?.status !== "remote-branch-changed" && !(previous?.closed && checkBranch)) return reject("operation-not-deliverable");
    if (checkBranch) {
      if (!validBranch(branch) || mentionsInternalReference(branch, [...tx.goalWorkIds(), ...tx.attemptAndAgentIds()])) {
        return reject("invalid-branch", repository);
      }
      if (tx.branchReserved(repository, branch)) return reject("branch-in-use", repository);
    }
    return ok([{ work, repository, branch, checkBranch, ...push.request.pullRequest }]);
  }
  const { planVersion, deliveries } = report;
  if (tx.latestPlan(operationId)!.version !== planVersion) return reject("plan-version-mismatch");
  const changed = changedRepositories(tx, operationId).filter(work => !work.branch);
  if (!changed.length && tx.operationOutcome(operationId)) return reject("operation-not-deliverable");
  const names = new Map(deliveries.map(entry => [entry.repository, entry]));
  if (changed.length !== deliveries.length || names.size !== deliveries.length) return reject("invalid-deliveries");
  const ids = [...tx.goalWorkIds(), ...tx.attemptAndAgentIds()];
  const result = [];
  for (const work of changed) {
    const repository = work.repository!;
    const entry = names.get(repository);
    if (!entry) return reject("invalid-deliveries", repository);
    const { branch, title, description } = entry;
    if (!validBranch(branch) || mentionsInternalReference(branch, ids)) return reject("invalid-branch", repository);
    if (title.includes("\0") || mentionsInternalReference(title, ids)) return reject("invalid-title", repository);
    if (description.includes("\0") || mentionsInternalReference(description, ids)) {
      return reject("pull-request-summary-mentions-teg-or-id", repository);
    }
    if (tx.branchReserved(repository, branch)) return reject("branch-in-use", repository);
    result.push({ work, repository, branch, title, body: description, checkBranch: true });
  }
  return ok(result);
}

export function reportOperationOutcome(tx: Tx, directorId: string, report: Outcome, checks: BranchChecks | undefined, options: KernelOptions) {
  const prepared = prepareDeliveries(tx, directorId, report);
  if (!prepared.ok) return prepared;
  for (const [index, { repository, branch }] of prepared.value.filter(entry => entry.checkBranch).entries()) {
    const check = checks?.branches[index];
    if (check?.repository !== repository || check.branch !== branch) return reject("invalid-message");
    if (check.status !== "available") return reject(check.status, repository);
  }
  const previousOutcome = tx.operationOutcome(report.operationId);
  if (report.kind === "report-operation-outcome" && !previousOutcome) {
    tx.recordOperationOutcome(report.operationId, report.summary, options.clock.now());
  }
  for (const { work, repository, branch, title, body } of prepared.value) {
    if (report.kind === "deliver-again") {
      const previous = tx.latestPush(work.id)!.request;
      const priorDraft = tx.pullRequestEffect(previous.id);
      if (priorDraft && branch !== previous.branch) tx.abandonPullRequest(previous.id);
      else if (priorDraft) tx.setPullRequestStage(previous.id, "draft");
      // A stopped push never acquired a lease. A new branch must still be absent at push time.
      tx.requestGit({ kind: "push-branch", id: options.newId(), workRepositoryId: work.id, repository, branch,
        commit: previous.commit, lastPushed: branch === previous.branch ? previous.lastPushed : null, after: null, pullRequest: { title, body } });
      tx.reserveBranch(work.id, branch);
      continue;
    }
    tx.reserveBranch(work.id, branch);
    requestDelivery(tx, { workRepositoryId: work.id, repository, branch, gitDir: work.checkout!.gitDir,
      commit: work.resultCommit!, github: work.deliveryKind === "github" }, options, { title, body });
  }
  if (report.kind === "report-operation-outcome") {
    deliverVerifiedHeads(tx, report.operationId, options, !!previousOutcome && prepared.value.length > 0);
  }
  return ok(undefined);
}

function deliverVerifiedHeads(tx: Tx, operationId: string, options: KernelOptions, addedDelivery = false) {
  const at = options.clock.now();
  const works = changedRepositories(tx, operationId);
  const revised = addedDelivery || works.some(work => (work.deliveryKind === "github"
    ? tx.latestPush(work.id) : tx.latestBranchDelivery(work.id))?.request.commit !== work.resultCommit);
  for (const work of works) {
    const { id: workRepositoryId, branch, repository, resultCommit: commit, checkout } = work;
    if (!branch || !repository || !commit || !checkout) throw new Error("Missing verified delivery target");
    const github = work.deliveryKind === "github";
    const target = { workRepositoryId, repository, branch, gitDir: checkout.gitDir, commit, github };
    if (!github) {
      if (tx.latestBranchDelivery(work.id)?.request.commit !== commit) requestDelivery(tx, target, options);
      continue;
    }
    const push = tx.latestPush(work.id)!;
    const pr = tx.pullRequestEffect(push.request.id);
    // Initial deliveries and already queued pushes need no second request.
    if (push.request.commit !== commit) {
      if (pr?.rerun?.state === "requested") tx.setForgeRerun(pr.request.id, null);
      if (pr && (pr.stage === "mark-ready" || pr.stage === "waiting" || pr.stage === "draft")) tx.setPullRequestStage(pr.request.id, "draft");
      if (push.result?.status === "remote-branch-changed") {
        const id = options.newId();
        tx.requestGit({ ...push.request, id, commit, after: null });
        tx.finishGit(id, push.result);
      } else requestDelivery(tx, target, options, push.request.pullRequest);
    } else if (pr?.stage === "ready") {
      tx.setPullRequestStage(pr.request.id, "return-to-draft");
    } else if (pr?.stage === "waiting" || pr?.stage === "mark-ready" || pr?.stage === "draft") {
      resumeOperationCI(tx, pr, at, revised);
    }
  }
  finishOperationDelivery(tx, operationId, options);
}

export function resumeOperationCI(tx: Tx, pr: NonNullable<ReturnType<Tx["pullRequestEffect"]>>, at: number, revised = false) {
  const { ci, request: { id } } = pr;
  // A read already in flight must not be accepted as the first read after the pause.
  const next = Math.max(at, (pr.retryAt ?? -1) + 1);
  if (ci?.state === "waived" || (ci?.state === "failed" && !revised)) {
    if (pr.stage === "draft") tx.deferPullRequest(id, null, next);
    else tx.setPullRequestStage(id, "draft", next);
  } else if (ci) {
    tx.restartForgeLimits(id, at);
    tx.setForgeRerun(id, null);
    tx.setForgeGate(id, ci.state === "pending" ? { state: "pending", replacedRuns: ci.replacedRuns } : { state: "waiting" }, "waiting", next);
  } else {
    tx.setPullRequestStage(id, null); // The commit may not have been inspected before the pause.
  }
}

export function requestDelivery(tx: Tx, target: Branch & { workRepositoryId: number; gitDir: string; commit: string; github: boolean },
  options: KernelOptions, pullRequest?: { title: string; body: string }) {
  const { workRepositoryId, repository, branch, gitDir, commit, github } = target;
  if (github) {
    const previous = tx.latestPush(workRepositoryId);
    if (previous?.result?.status === "remote-branch-changed") return;
    // A queued revision runs only after its predecessor has been recorded as pushed.
    tx.requestGit({ kind: "push-branch", id: options.newId(), workRepositoryId, repository, branch, commit,
      lastPushed: previous?.request.commit ?? null, after: previous?.request.id ?? null, ...(pullRequest && { pullRequest }) });
    tx.requestReturnToDraft(workRepositoryId);
  } else {
    // A late retry of the previous commit would move the branch back.
    tx.supersedeBranchDelivery(workRepositoryId);
    tx.requestGit({ kind: "deliver-branch", id: options.newId(), workRepositoryId, repository, gitDir, branch, commit });
  }
}

export function reportDeliveryBlocker(tx: Tx, workRepositoryId: number, reason: string, options: KernelOptions) {
  const goal = tx.goalForRepository(workRepositoryId);
  if (!goal || goal.taskId) return;
  const operationId = tx.operationIdForGoal(goal.id)!;
  const work = tx.workRepositoryById(workRepositoryId)!;
  const text = `${work.repository} (${work.branch}): ${reason}. Use deliver_again to retry a repaired push or choose a new branch. A reopened pull request resumes automatically.`;
  requestOperationNotice(tx, { operationId, goalId: goal.id }, text, options, tx.operation(operationId)!.directorId);
  requestOperationNotice(tx, { operationId, goalId: goal.id }, text, options);
}

export function recordClosure(tx: Tx, id: string, error: string, options: KernelOptions) {
  const delivery = tx.pullRequestEffect(id)!;
  if (delivery.closed) return;
  tx.closePullRequest(id);
  reportDeliveryBlocker(tx, delivery.request.workRepositoryId, error, options);
}

/** Drafts without active CI still need to detect closure and reopening. */
export function pullRequestChecked(tx: Tx, id: string, readAt: number, reply: { open: true } | { error: string; closed?: true },
  options: KernelOptions) {
  const pr = tx.pullRequestEffect(id);
  if (!pr) return reject("invalid-message");
  if (pr.stage !== "draft" || pr.retryAt !== readAt || !tx.forgeDeliveryActive(pr.request.workRepositoryId)) return ok(undefined);
  const next = Math.max(options.clock.now(), readAt) + 30_000;
  if ("error" in reply) {
    if (reply.closed) recordClosure(tx, id, reply.error, options);
    tx.deferPullRequest(id, reply.error, next);
  } else {
    tx.setPullRequestStage(id, "draft", next);
    releaseDrafts(tx, pr.request.workRepositoryId, id, options.clock.now());
  }
  return ok(undefined);
}

/** A passed Gate keeps polling until the last draft qualifies. */
export function releaseDrafts(tx: Tx, workRepositoryId: number, id: string, at: number) {
  const goal = tx.goalForRepository(workRepositoryId)!;
  if (goal.taskId) return tx.setPullRequestStage(id, "mark-ready");
  if (!tx.forgeDeliveryActive(workRepositoryId)) return;
  const waiting = [];
  for (const work of changedRepositories(tx, tx.operationIdForGoal(goal.id)!)) {
    if (work.deliveryKind !== "github") continue;
    const push = tx.latestPush(work.id);
    const pr = push && tx.pullRequestEffect(push.request.id);
    if (!pr || pr.closed || pr.request.commit !== work.resultCommit || !pr.stage || pr.stage === "return-to-draft") return;
    if (pr.stage === "ready" || pr.stage === "mark-ready") continue;
    // Do not cancel a sibling's due CI read just because this read finished first.
    if (pr.stage === "waiting" && pr.retryAt !== null && pr.retryAt <= at) return;
    if (pr.ci && pr.ci.state !== "passed" && pr.ci.state !== "waived") return;
    waiting.push(pr.request.id);
  }
  for (const draft of waiting) tx.setPullRequestStage(draft, "mark-ready");
}

export function finishOperationDelivery(tx: Tx, operationId: string, options: KernelOptions) {
  const { goalId, state } = tx.operation(operationId)!;
  if (state !== "delivering" || tx.pendingAdditions(operationId).length) return;
  const links = [];
  for (const work of changedRepositories(tx, operationId)) {
    if (work.deliveryKind === "local") {
      const delivery = tx.latestBranchDelivery(work.id)?.result;
      if (!delivery || delivery.commit !== work.resultCommit) return;
      links.push(`${work.repository}: branch ${delivery.branch} in ${delivery.gitDir}`);
    } else {
      const push = tx.latestPush(work.id);
      const pr = push && tx.pullRequestEffect(push.request.id);
      if (pr?.stage !== "ready" || pr.request.commit !== work.resultCommit || !pr.result || !("url" in pr.result)) return;
      const waiver = pr.ci?.state === "waived" ? pr.ci.waiver : undefined;
      const detail = waiver?.author === "director"
        ? `\n  Forge Gate waived by Director ${waiver.directorId} at ${new Date(waiver.at).toISOString()} for ${waiver.commit}: ${JSON.stringify(waiver.reason)}`
        : "";
      links.push(`${work.repository}: ${pr.result.url}${detail}`);
    }
  }
  tx.clearDeliveryCycleStop(operationId);
  tx.readyGoal(goalId);
  tx.appendEvent({ kind: "goal-ready", goalId, at: options.clock.now() });
  requestOperationNotice(tx, { operationId, goalId }, [`Goal ready. ${tx.operationOutcome(operationId)!.summary}`, ...links].join("\n"), options);
}
