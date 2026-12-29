import type { JournalReport } from "../../protocol/index.ts";
import type { Tx } from "../../record/index.ts";
import type { Git } from "../ports.ts";
import type { KernelOptions } from "./launch.ts";
import { requestOperationNotice } from "./notice.ts";
import { ok, reject } from "./result.ts";
import { mentionsInternalReference, validBranch } from "./task.ts";

type Outcome = Extract<JournalReport, { kind: "report-operation-outcome" }>;
type Branch = Parameters<Git["checkBranch"]>[0];
export type BranchChecks = { branches: (Branch & { status: Awaited<ReturnType<Git["checkBranch"]>> })[] };

function changedRepositories(tx: Tx, operationId: string) {
  return tx.operationWorkRepositories(operationId).filter(work => work.resultCommit !== work.startCommit);
}

export function requestOperationOutcome(tx: Tx, operationId: string, options: KernelOptions) {
  if (tx.currentMilestone(operationId)) return;
  const { directorId, goalId } = tx.operation(operationId)!;
  const { version, plan } = tx.latestPlan(operationId)!;
  const repositories = changedRepositories(tx, operationId).map(work => work.repository);
  requestOperationNotice(tx, { operationId, goalId }, `Final Milestone passed. Use report_operation_outcome with planVersion ${version}. ` +
    `Changed repositories: ${JSON.stringify(repositories)}. Or add Tasks to segment ${plan.segments.length} with amend_plan.`, options, directorId);
}

// Run both before reading remotes and in the transaction accepting the report.
export function prepareDeliveries(tx: Tx, directorId: string, { operationId, planVersion, deliveries }: Outcome) {
  const operation = tx.operation(operationId);
  if (operation?.directorId !== directorId) return reject("invalid-message");
  if (operation.state !== "delivering" || tx.operationOutcome(operationId)) return reject("operation-not-deliverable");
  if (tx.latestPlan(operationId)!.version !== planVersion) return reject("plan-version-mismatch");
  const changed = changedRepositories(tx, operationId);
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
    result.push({ work, repository, branch, title, body: description });
  }
  return ok(result);
}

export function reportOperationOutcome(tx: Tx, directorId: string, report: Outcome, checks: BranchChecks | undefined, options: KernelOptions) {
  const prepared = prepareDeliveries(tx, directorId, report);
  if (!prepared.ok) return prepared;
  for (const [index, { repository, branch }] of prepared.value.entries()) {
    const check = checks?.branches[index];
    if (check?.repository !== repository || check.branch !== branch) return reject("invalid-message");
    if (check.status !== "available") return reject(check.status, repository);
  }
  tx.recordOperationOutcome(report.operationId, report.summary, options.clock.now());
  for (const { work, repository, branch, title, body } of prepared.value) {
    tx.reserveBranch(work.id, branch);
    requestDelivery(tx, { workRepositoryId: work.id, repository, branch, gitDir: work.checkout!.gitDir,
      commit: work.resultCommit!, github: work.deliveryKind === "github" }, options, { title, body });
  }
  if (!prepared.value.length) finishOperationDelivery(tx, report.operationId, options);
  return ok(undefined);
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

export function finishOperationDelivery(tx: Tx, operationId: string, options: KernelOptions) {
  const { goalId, state } = tx.operation(operationId)!;
  if (state !== "delivering") return;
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
      links.push(`${work.repository}: ${pr.result.url}`);
    }
  }
  tx.readyGoal(goalId);
  tx.appendEvent({ kind: "goal-ready", goalId, at: options.clock.now() });
  requestOperationNotice(tx, { operationId, goalId }, [`Goal ready. ${tx.operationOutcome(operationId)!.summary}`, ...links].join("\n"), options);
}
