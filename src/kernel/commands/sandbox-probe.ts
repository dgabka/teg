import type { SandboxProbeResult } from "../../protocol/index.ts";
import type { Tx } from "../../record/index.ts";
import type { Clock } from "../ports.ts";
import { ok, reject } from "./result.ts";

export function requestSandboxProbe(tx: Tx, clock: Clock, newId: () => string) {
  const previous = tx.sandboxProbe();
  if (previous?.result === null) return ok(previous.id);
  const probeId = newId();
  tx.requestSandboxProbe(probeId);
  tx.appendEvent({ kind: "sandbox-probe-requested", probeId, at: clock.now() });
  return ok(probeId);
}

export function sandboxProbeFinished(tx: Tx, id: string, result: SandboxProbeResult, clock: Clock) {
  const probe = tx.sandboxProbe();
  if (probe?.id !== id) return reject("invalid-message");
  if (probe.result) {
    const { runtimeVersion, failures } = probe.result;
    return runtimeVersion === result.runtimeVersion && failures.length === result.failures.length &&
      failures.every((failure, i) => failure === result.failures[i]) ? ok(undefined) : reject("invalid-message");
  }
  tx.finishSandboxProbe(id, result);
  tx.appendEvent({ kind: "sandbox-probe-finished", probeId: id, at: clock.now() });
  return ok(undefined);
}
