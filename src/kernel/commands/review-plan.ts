import type { JournalReport } from "../../protocol/index.ts";
import type { Tx } from "../../record/index.ts";
import type { KernelOptions } from "./launch.ts";
import { ok, reject } from "./result.ts";

export function reviewPlan(tx: Tx, directorId: string, input: Extract<JournalReport, { kind: "accept-plan" | "return-plan" }>, options: KernelOptions) {
  const { operationId, planVersion } = input;
  const operation = tx.operation(operationId);
  if (operation?.directorId !== directorId) return reject("invalid-message");
  if (operation.state !== "planning") return reject("plan-not-pending");
  const task = tx.planningTask(operationId);
  const attempt = task?.attemptId ? tx.attempt(task.attemptId) : undefined;
  if (!task || !attempt || task.state === "ready") return reject("plan-not-pending");
  const submitted = tx.latestPlan(operationId);
  if (planVersion !== undefined && submitted?.version !== planVersion) return reject("plan-version-mismatch");
  const currentPlan = submitted?.attemptId === attempt.id && attempt.outcome === "done";
  const at = options.clock.now();
  if (input.kind === "return-plan") {
    if (planVersion !== undefined ? !currentPlan : attempt.outcome !== "blocked" && attempt.outcome !== "failed") {
      return reject("plan-not-pending");
    }
    tx.reopenTask(task.id, `${operation.instructions}\n\nDirector's instructions:\n${input.instructions}`);
    tx.appendEvent({ kind: "task-sent-back", taskId: task.id, agentId: attempt.agentId, at });
    return ok(undefined);
  }
  if (!currentPlan) return reject("plan-not-pending");

  const repositories = tx.operationWorkRepositories(operationId);
  for (const [index, segment] of submitted.plan.segments.entries()) {
    const milestone = index + 1;
    tx.insertMilestone(operationId, milestone, segment.milestone);
    for (const { key, role, repository, instructions, dependencies } of segment.tasks) {
      const work = repository === undefined ? undefined : repositories.find(work => work.repository === repository) ??
        repositories.find(work => work.address === repository);
      if (repository !== undefined && !work?.checkout) return reject("invalid-plan");
      const id = options.newId();
      tx.insertTask({ id, role, instructions, operationId, workRepositoryId: work?.id, state: "pending",
        planTask: { key, milestone, dependencies } });
      tx.appendEvent({ kind: "task-created", taskId: id, at });
    }
  }
  tx.acceptPlan(operationId, input.planVersion);
  tx.appendEvent({ kind: "outcome-accepted", taskId: task.id, agentId: attempt.agentId, at });
  return ok(undefined);
}
