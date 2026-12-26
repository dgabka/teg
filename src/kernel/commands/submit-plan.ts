import { maxFrameBytes, version } from "../../protocol/index.ts";
import type { JournalReport, Plan, PlanTask } from "../../protocol/index.ts";
import type { Tx } from "../../record/index.ts";
import type { KernelOptions } from "./launch.ts";
import { ok, reject } from "./result.ts";

export function submitPlan(tx: Tx, agentId: string, input: Extract<JournalReport, { kind: "submit-plan" }>, options: KernelOptions) {
  const { attemptId, segments } = input;
  const attempt = tx.attempt(attemptId);
  const task = attempt && tx.task(attempt.taskId);
  if (attempt?.agentId !== agentId || task?.attemptId !== attemptId || !task.planning || !task.operationId) {
    return reject("not-current-attempt");
  }
  if (attempt.reported || attempt.outcome || task.state !== "assigned") return reject("already-reported");
  const operation = tx.operation(task.operationId)!;
  const checked = validatePlan(tx, operation.id, segments);
  if (!checked.ok) return checked;
  const plan = checked.value;
  const planVersion = tx.insertPlan(operation.id, attemptId, plan);
  const summary = `Plan version ${planVersion} submitted.`;
  const file = `plan-${planVersion}.json`;
  tx.setReported(attemptId, { result: "done", summary });
  tx.finishOutcome(attemptId, "done");
  tx.finishTask(task.id, "done");
  tx.appendEvent({ kind: "outcome-reported", taskId: task.id, agentId, at: options.clock.now() });
  tx.requestMessage(operation.directorId, { version, kind: "operation-notice", id: options.newId(),
    operationId: operation.id, goalId: operation.goalId, text: summary, file }, { name: file, text: JSON.stringify(plan, null, 2) });
  return ok(undefined);
}

export function validatePlan(tx: Tx, operationId: string, segments: { milestone?: string; tasks: PlanTask[] }[]) {
  const operation = tx.operation(operationId)!;
  const invalid = (detail: string) => reject("invalid-plan", detail);
  const invalidTask = (key: string, detail: string) => invalid(`Task ${JSON.stringify(key)}: ${detail}`);
  if (!segments.length) return invalid("The Plan has no segments.");
  const repositories = new Set(tx.operationWorkRepositories(operation.id).flatMap(({ address, repository }) => [address, repository]));
  const tasks = new Map<string, { segment: number; dependencies: string[]; cancelled?: true }>();
  const plan: Plan = { segments: [] };
  for (const [index, segment] of segments.entries()) {
    if (!segment.tasks.length) {
      const name = segment.milestone === undefined ? "" : ` (${JSON.stringify(segment.milestone.slice(0, 256))})`;
      return invalid(`Segment ${index + 1}${name} has no Tasks.`);
    }
    if (segment.milestone === undefined && index !== segments.length - 1) {
      return invalid(`Segment ${index + 1} needs a Milestone name.`);
    }
    plan.segments.push({ ...segment, milestone: segment.milestone ?? "Final" });
    for (const { key, role, repository, instructions, dependencies, cancelled } of segment.tasks) {
      if (tasks.has(key)) return invalidTask(key, "duplicate key.");
      if (!Object.hasOwn(operation.definition.staffing, role)) return invalidTask(key, "Role is outside the Operation's staffing.");
      if (repository !== undefined && !repositories.has(repository)) return invalidTask(key, "repository is outside the Operation.");
      // Use the ordinary Task instructions allowance, leaving space for the delivery envelope and Workspace brief.
      if (Buffer.byteLength(JSON.stringify(instructions)) > maxFrameBytes / 2) return invalidTask(key, "instructions are too large for a Task message.");
      tasks.set(key, { segment: index, dependencies, cancelled });
    }
  }
  for (const [key, task] of tasks) {
    for (const dependency of task.dependencies) {
      const dependencyTask = tasks.get(dependency);
      if (!dependencyTask) return invalidTask(key, "unknown dependency key.");
      if (!task.cancelled && dependencyTask.cancelled) return invalidTask(key, "cancelled dependency.");
      if (dependencyTask.segment > task.segment) return invalidTask(key, "dependency is in a later segment.");
    }
  }
  // Walk the dependency graph without using the JS call stack for long chains.
  const finished = new Set<string>();
  const active = new Map<string, Iterator<string>>();
  for (const key of tasks.keys()) {
    if (finished.has(key)) continue;
    const stack = [key];
    active.set(key, tasks.get(key)!.dependencies.values());
    while (stack.length) {
      const current = stack.at(-1)!;
      const next = active.get(current)!.next();
      if (next.done) {
        active.delete(current);
        finished.add(stack.pop()!);
      } else if (active.has(next.value)) {
        return invalidTask(next.value, "dependency cycle.");
      } else if (!finished.has(next.value)) {
        stack.push(next.value);
        active.set(next.value, tasks.get(next.value)!.dependencies.values());
      }
    }
  }
  return ok(plan);
}
