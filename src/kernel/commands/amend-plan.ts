import type { JournalReport, PlanTask } from "../../protocol/index.ts";
import type { Tx } from "../../record/index.ts";
import type { KernelOptions } from "./launch.ts";
import { ok, reject } from "./result.ts";
import { stopAtReviewCycleLimit } from "./review-cycle-limit.ts";
import { validatePlan } from "./submit-plan.ts";

export function amendPlan(tx: Tx, directorId: string, input: Extract<JournalReport, { kind: "amend-plan" }>, options: KernelOptions) {
  const { operationId, planVersion, changes } = input;
  const operation = tx.operation(operationId);
  if (operation?.directorId !== directorId) return reject("invalid-message");
  const reopening = operation.state === "delivering";
  const delivered = tx.operationOutcome(operationId) !== undefined;
  if (!reopening && !tx.currentMilestone(operationId)) return reject("invalid-plan", "The Operation has no open segment.");
  const accepted = tx.latestPlan(operationId)!;
  if (accepted.version !== planVersion) return reject("plan-version-mismatch");
  const { segments } = accepted.plan;
  const oldSegmentCount = segments.length;
  if (reopening) {
    if (changes.some(change => change.kind !== "add-task" || change.at.segment !== oldSegmentCount)) {
      return reject("invalid-plan", "Only Tasks in the final segment can be added after it passed.");
    }
    tx.reopenFinalMilestone(operationId, oldSegmentCount, delivered || operation.definition.gates.length > 0);
    if (delivered) {
      for (const work of tx.operationWorkRepositories(operationId)) {
        const push = tx.latestPush(work.id);
        if (push && tx.pullRequestEffect(push.request.id)?.rerun?.state === "requested") tx.setForgeRerun(push.request.id, null);
      }
    }
  }
  const current = tx.currentMilestone(operationId)!;
  const stored = new Map(tx.planTasks(operationId).map(task => [task.planTask!.key, task]));
  const changed = new Set<string>();
  const invalid = (key: string, detail: string) => reject("invalid-plan", `Task ${JSON.stringify(key)}: ${detail}`);
  const segmentAt = (position: number) => position >= current.position ? segments[position - 1] : undefined;
  const place = (task: PlanTask, { segment, position }: { segment: number; position?: number }) => {
    const target = segmentAt(segment);
    if (!target || (position !== undefined && position > target.tasks.length + 1)) return false;
    target.tasks.splice(position === undefined ? target.tasks.length : position - 1, 0, task);
    return true;
  };
  for (const change of changes) {
    if (change.kind === "add-segment") {
      if (delivered) return reject("invalid-plan", "Cannot add a segment after delivery began.");
      segments.push({ milestone: change.milestone, tasks: [] });
      continue;
    }
    if (change.kind === "add-task") {
      if (segments.some(segment => segment.tasks.some(task => task.key === change.task.key))) return invalid(change.task.key, "duplicate key.");
      if (!place(change.task, change.at)) return invalid(change.task.key, "invalid destination.");
      changed.add(change.task.key);
      continue;
    }
    const { key } = change;
    const segment = segments.findIndex(segment => segment.tasks.some(task => task.key === key));
    if (segment < 0) return invalid(key, "unknown key.");
    if (segment + 1 < current.position) return invalid(key, "Milestone has passed.");
    const old = stored.get(key);
    const tasks = segments[segment].tasks;
    const index = tasks.findIndex(task => task.key === key);
    const task = tasks[index];
    if (task.cancelled || old?.state === "done" ||
      (old?.state === "assigned" && !tx.attempt(old.attemptId!)?.outcome)) return invalid(key, "Task cannot be changed.");
    changed.add(key);
    if (change.kind === "cancel-task") {
      tasks[index] = { ...task, cancelled: true };
      continue;
    }
    const { kind: _, key: _key, at, repository, ...fields } = change;
    if (at === undefined && repository === undefined && !Object.keys(fields).length) return invalid(key, "no changes specified.");
    const updated = { ...task, ...fields };
    if (repository === null) delete updated.repository;
    else if (repository !== undefined) updated.repository = repository;
    if (!at) tasks[index] = updated;
    else {
      tasks.splice(index, 1);
      if (!place(updated, at)) return invalid(key, "invalid destination.");
    }
  }
  const checked = validatePlan(tx, operationId, segments);
  if (!checked.ok) return checked;

  const repositories = tx.operationWorkRepositories(operationId);
  const at = options.clock.now();
  tx.resetPlanReadiness(operationId);
  for (const [index, segment] of checked.value.segments.entries()) {
    const milestone = index + 1;
    if (index >= oldSegmentCount) tx.insertMilestone(operationId, milestone, segment.milestone);
    for (const { key, role, repository, instructions, dependencies, cancelled } of segment.tasks) {
      if (!changed.has(key)) continue;
      const work = repository === undefined ? undefined : repositories.find(work => work.repository === repository) ??
        repositories.find(work => work.address === repository);
      if (repository !== undefined && !work?.checkout) return invalid(key, "repository is not ready.");
      const previous = stored.get(key);
      const task = { id: previous?.id ?? options.newId(), role, instructions, operationId, workRepositoryId: work?.id,
        state: cancelled ? "cancelled" as const : "pending" as const, planTask: { key, milestone, dependencies } };
      if (previous) tx.updatePlanTask(task);
      else {
        tx.insertTask(task);
        tx.appendEvent({ kind: "task-created", taskId: task.id, at });
      }
    }
  }
  tx.acceptPlan(operationId, tx.insertPlan(operationId, null, checked.value));
  tx.appendEvent({ kind: "plan-amended", goalId: operation.goalId, agentId: directorId, at });
  if (reopening) {
    const round = tx.latestGateRound(operationId, current.position);
    if (round) stopAtReviewCycleLimit(tx, operationId, current, round.number, "open-tasks", options);
  }
  return ok(undefined);
}
