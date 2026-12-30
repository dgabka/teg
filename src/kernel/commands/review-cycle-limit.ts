import { isDeepStrictEqual } from "node:util";
import { reviewCycleStopText } from "../../protocol/index.ts";
import type { RaiseLimitRequest } from "../../protocol/index.ts";
import type { Tx } from "../../record/index.ts";
import type { KernelOptions } from "./launch.ts";
import { requestOperationNotice } from "./notice.ts";
import { ok, reject } from "./result.ts";

type Milestone = NonNullable<ReturnType<Tx["currentMilestone"]>>;
type StopCause = NonNullable<Milestone["stopCause"]>;

export function stopAtReviewCycleLimit(tx: Tx, operationId: string, milestone: Milestone, count: number, cause: StopCause, options: KernelOptions) {
  const limit = tx.reviewCycleLimit(operationId);
  if (count < limit) return false;
  if (tx.stopForReviewCycleLimit(operationId, milestone.position, cause)) {
    const { directorId, goalId } = tx.operation(operationId)!;
    const text = `Milestone ${milestone.position} stopped at the review-cycle Limit (cycles used: ${count}; Limit: ${limit}): ` +
      `${reviewCycleStopText[cause]}. Only the user can raise the Limit; see teg status.`;
    requestOperationNotice(tx, { goalId, operationId }, text, options, directorId);
    requestOperationNotice(tx, { goalId, operationId }, text, options);
  }
  return true;
}

export function raiseLimit(tx: Tx, { goalId, cycles, commits }: RaiseLimitRequest, options: KernelOptions) {
  if (!tx.goalById(goalId)) return reject("unknown-goal");
  const operationId = tx.operationIdForGoal(goalId);
  const milestone = operationId && (tx.currentMilestone(operationId) ?? tx.finalMilestone(operationId));
  if (!operationId || !milestone || !milestone.stopCause) return reject("milestone-not-stopped");
  const heads = tx.operationWorkRepositories(operationId).map(work => work.resultCommit!);
  if (commits.length < heads.length) return reject("commit-required");
  if (!isDeepStrictEqual([...commits].sort(), [...heads].sort())) return reject("commit-mismatch");
  const previous = tx.reviewCycleLimit(operationId);
  if (!Number.isSafeInteger(cycles) || cycles <= previous) return reject("limit-not-increased");
  tx.recordReviewCycleRaise(operationId, milestone.position, { previous, cycles, commits: heads, at: options.clock.now() });
  const { directorId } = tx.operation(operationId)!;
  requestOperationNotice(tx, { goalId, operationId }, `The user raised the review-cycle Limit from ${previous} to ${cycles}.`, options, directorId);
  return ok({ goalId, cycles });
}
