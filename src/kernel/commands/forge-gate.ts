import { isDeepStrictEqual } from "node:util";
import type { ForgeGateFailure } from "../../protocol/index.ts";
import type { Tx } from "../../record/index.ts";
import { forgeGateDefaults } from "../configuration.ts";
import type { CIReadResult } from "../ports.ts";
import type { KernelOptions } from "./launch.ts";
import { ok, reject } from "./result.ts";

export function ciReadFinished(tx: Tx, id: string, readAt: number, reply: CIReadResult, options: KernelOptions) {
  const delivery = tx.pullRequestEffect(id);
  if (!delivery) return reject("invalid-message");
  // A replay, or a read overtaken by a send-back, has no new evidence.
  if (delivery.stage !== "waiting" || readAt !== delivery.retryAt) return ok(undefined);
  const { ci, deliveredAt, request: { taskId, commit } } = delivery;
  if (deliveredAt === null || (ci?.state !== "waiting" && ci?.state !== "pending")) {
    throw new Error("Waiting forge Gate has no recorded delivery");
  }
  const at = Math.max(readAt, options.clock.now());
  const { firstResultTimeoutMs, completionTimeoutMs } = { ...forgeGateDefaults, ...options.forgeGate };
  const results = "error" in reply || reply.commit !== commit ? [] : reply.results;
  const seenResults = ci.state === "pending" || results.length > 0;
  const failed = results.filter(result => result.status === "failed").map(({ name, url }) => ({ name, url }));
  const incomplete = results.length === 0 || results.some(result => result.status === "pending");
  let reason: ForgeGateFailure["reason"] | undefined;
  if (!incomplete && failed.length) reason = "ci-failed";
  else if (!seenResults && at - deliveredAt >= firstResultTimeoutMs) reason = "first-result-timeout";
  else if (incomplete && at - deliveredAt >= completionTimeoutMs) reason = "completion-timeout";
  if (reason) {
    tx.setForgeGate(id, { state: "failed", failure: { reason, results: failed } }, "draft", null);
    tx.appendEvent({ kind: "forge-gate-failed", taskId, at });
    return ok(undefined);
  }
  const passing = !incomplete ? results.map(({ name, url }) => ({ name, url })) : undefined;
  // Forge ordering can vary without any change in the results.
  const keys = (refs: NonNullable<typeof passing>) => refs.map(({ name, url }) => JSON.stringify([name, url])).sort();
  if (passing && ci.state === "pending" && ci.previousPass && isDeepStrictEqual(keys(passing), keys(ci.previousPass))) {
    tx.setForgeGate(id, { state: "passed", results: passing }, "mark-ready", null);
    tx.appendEvent({ kind: "forge-gate-passed", taskId, at });
  } else {
    const nextReadAt = Math.min(at + 30_000, !seenResults ? deliveredAt + firstResultTimeoutMs :
      incomplete ? deliveredAt + completionTimeoutMs : Infinity);
    tx.setForgeGate(id, seenResults ? { state: "pending", previousPass: passing } : { state: "waiting" }, "waiting", nextReadAt);
    if (seenResults && ci.state === "waiting") tx.appendEvent({ kind: "forge-gate-pending", taskId, at });
  }
  return ok(undefined);
}
