import { encode, maxFrameBytes, messages, validate, version } from "../../protocol/index.ts";
import type { Tx } from "../../record/index.ts";
import type { KernelOptions } from "./launch.ts";

// Keep ordinary notices concise and within a frame even with worst-case JSON escaping.
const maxNoticeText = 1500;

export function workSupervisor(tx: Tx) {
  // Chief supervises all work currently managed by the kernel.
  return tx.chief();
}

export function requestChiefNotice(tx: Tx, taskId: string, text: string, options: KernelOptions) {
  const goal = tx.goalForTask(taskId);
  if (goal) requestSupervisorNotice(tx, goal, text, options);
}

export function requestSupervisorNotice(tx: Tx, goal: { id: string; taskId: string | null }, text: string, options: KernelOptions) {
  if (goal.taskId === null) return; // A notice in the current protocol names a Task.
  const supervisor = workSupervisor(tx);
  if (!supervisor && ![...options.roles.values()].some(role => role.kind === "chief")) return;
  if (text.length > maxNoticeText) {
    const suffix = "… (see Goal details)";
    text = text.slice(0, maxNoticeText - suffix.length).replace(/[\uD800-\uDBFF]$/u, "") + suffix;
  }
  // Goal failures can be recorded before startup has created the Chief Agent.
  tx.requestMessage(supervisor?.agentId ?? null, validate(messages.notice, {
    version, kind: "notice", id: options.newId(), goalId: goal.id, taskId: goal.taskId, text,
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
