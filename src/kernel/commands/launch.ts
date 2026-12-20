import { identitySchema, messages, validate, version } from "../../protocol/index.ts";
import type { LaunchIdentity, RejectionReason } from "../../protocol/index.ts";
import type { Tx } from "../../record/index.ts";
import type { Clock } from "../ports.ts";

export type Launch = { role: string } | { agentId: string };
export type KernelOptions = {
  roles: ReadonlyMap<string, { env: Record<string, string> }>;
  clock: Clock;
  newId: () => string;
  agentDirectory: (conversationId: string) => string;
  rexSession: string;
};

export const ok = <T>(value: T) => ({ ok: true as const, value });
export const reject = (reason: RejectionReason) => ({ ok: false as const, reason });

export function launch(tx: Tx, input: Launch, options: KernelOptions, launcherConnected: boolean) {
  let identity: LaunchIdentity;
  if ("agentId" in input) {
    if (launcherConnected) return reject("launch-mismatch");
    const previous = tx.agent(input.agentId);
    if (!previous) return reject("launch-mismatch");
    identity = validate(identitySchema, { agentId: input.agentId, launchNumber: previous.launchNumber + 1 });
    tx.startLaunch(identity);
  } else {
    const role = options.roles.get(input.role);
    if (!role) return reject("invalid-message");
    identity = validate(identitySchema, { agentId: options.newId(), launchNumber: 1 });
    const sessionId = options.newId();
    const agentDir = options.agentDirectory(sessionId);
    const spec = { sessionId, agentDir, confinement: { env: { ...role.env, HOME: agentDir } } };
    validate(messages.launchSpec, { ...spec, version, kind: "launch-spec" });
    tx.insertAgent({ ...identity, role: input.role, spec, state: "starting", blockId: null });
  }
  tx.appendEvent({ ...identity, kind: "agent-launch", at: options.clock.now() });
  tx.requestBlock({ ...identity, id: options.newId(), kind: "create-block", sessionId: options.rexSession });
  return ok(identity);
}

export function blockCreated(tx: Tx, id: string, blockId: string, clock: Clock) {
  const effect = tx.effect(id);
  if (!effect || !blockId) return reject("invalid-message");
  if (effect.blockId !== null) return effect.blockId === blockId ? ok(undefined) : reject("invalid-message");
  tx.finishBlock(effect, blockId);
  tx.appendEvent({ agentId: effect.agentId, launchNumber: effect.launchNumber, kind: "block-created", at: clock.now() });
  return ok(undefined);
}

export function hello(tx: Tx, { agentId, launchNumber }: LaunchIdentity, clock: Clock) {
  const agent = tx.agent(agentId);
  if (agent?.launchNumber !== launchNumber) return reject("launch-mismatch");
  if (agent.state === "starting") {
    tx.setIdle(agentId);
    tx.appendEvent({ agentId, launchNumber, kind: "agent-idle", at: clock.now() });
  }
  return ok(undefined);
}
