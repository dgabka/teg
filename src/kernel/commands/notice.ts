import { encode, maxFrameBytes, messages, validate, version } from "../../protocol/index.ts";
import type { Tx } from "../../record/index.ts";
import type { KernelOptions } from "./launch.ts";

// Keep ordinary notices concise and within a frame even with worst-case JSON escaping.
const maxNoticeText = 1500;

export function requestTaskNotice(tx: Tx, taskId: string, text: string, options: KernelOptions) {
  const task = tx.task(taskId);
  const operation = task?.operationId === undefined ? undefined : tx.operation(task.operationId)!;
  if (task?.planTask && task.state !== "done" && task.state !== "cancelled") {
    text = `Plan Task ${JSON.stringify(task.planTask.key)}: ${text}`;
  }
  const goalId = operation?.goalId ?? tx.goalForTask(taskId)?.id;
  if (goalId === undefined) return;
  const supervisorId = operation?.directorId ?? tx.chief()?.agentId;
  if (!supervisorId && ![...options.roles.values()].some(role => role.kind === "chief")) return;
  if (text.length > maxNoticeText) {
    const suffix = "… (see Goal details)";
    text = text.slice(0, maxNoticeText - suffix.length).replace(/[\uD800-\uDBFF]$/u, "") + suffix;
  }
  // Goal failures can be recorded before startup has created the Chief Agent.
  tx.requestMessage(supervisorId ?? null, validate(messages.notice, {
    version, kind: "notice", id: options.newId(), goalId, taskId, text,
  }));
}

export function requestOperationNotice(tx: Tx, work: { goalId: string; operationId: string }, text: string, options: KernelOptions) {
  const chief = tx.chief();
  const message = { version, kind: "operation-notice", id: options.newId(), ...work, text } as const;
  if (Buffer.byteLength(encode(message)) - 1 <= maxFrameBytes) {
    tx.requestMessage(chief?.agentId ?? null, validate(messages.operationNotice, message));
  } else {
    const file = `operation-notice-${message.id}.txt`;
    tx.requestMessage(chief?.agentId ?? null, validate(messages.operationNotice, { ...message, file, text: "Read the attached Operation notice." }),
      { name: file, text });
  }
}
