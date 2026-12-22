import { messages, validate, version } from "../../protocol/index.ts";
import type { Tx } from "../../record/index.ts";
import type { KernelOptions } from "./launch.ts";

// Keep ordinary notices concise and within a frame even with worst-case JSON escaping.
const maxNoticeText = 1500;

export function requestChiefNotice(tx: Tx, taskId: string, text: string, options: KernelOptions) {
  const goal = tx.goalForTask(taskId);
  if (!goal) return;
  const chief = tx.chief();
  if (!chief && ![...options.roles.values()].some(role => role.kind === "chief")) return;
  if (text.length > maxNoticeText) {
    const suffix = "… (see Goal details)";
    text = text.slice(0, maxNoticeText - suffix.length).replace(/[\uD800-\uDBFF]$/u, "") + suffix;
  }
  // Goal failures can be recorded before startup has created the Chief Agent.
  tx.requestMessage(chief?.agentId ?? null, validate(messages.notice, {
    version, kind: "notice", id: options.newId(), goalId: goal.id, taskId, text,
  }));
}
