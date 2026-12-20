import { join } from "node:path";
import { identitySchema, messages, validate, version } from "../../protocol/index.ts";
import type { LaunchIdentity, LaunchSpec } from "../../protocol/index.ts";
import type { Task, Tx, Workspace } from "../../record/index.ts";
import type { Clock } from "../ports.ts";
import { ok, reject } from "./result.ts";
import { planWorkspace, requestWorkspace } from "./task.ts";

export type Launch = { role: string } | { agentId: string } | { taskId: string };
type Role = { env: Record<string, string>; localSockets?: boolean };
export type KernelOptions = {
  roles: ReadonlyMap<string, Role>;
  home: string;
  userCheckouts?: readonly string[];
  agentsDirectory: string;
  clock: Clock;
  newId: () => string;
  agentDirectory: (conversationId: string) => string;
  rexSession: string;
  workspaceDirectory: (repository: string, agentId: string) => string;
};

export function agentConfinement(options: Pick<KernelOptions, "home" | "agentsDirectory" | "userCheckouts">,
  role: Role, agentDir: string, workspace?: LaunchSpec["workspace"], userCheckout?: string): LaunchSpec["confinement"] {
  const readOnly = [...(options.userCheckouts ?? [])];
  if (userCheckout && !readOnly.includes(userCheckout)) readOnly.push(userCheckout);
  return {
    env: { ...role.env, HOME: agentDir, TMPDIR: agentDir },
    hidden: [options.home, options.agentsDirectory], readOnly,
    writable: workspace ? [agentDir, workspace.path, workspace.gitDir] : [agentDir],
    writeProtected: workspace ? [join(workspace.gitDir, "config"), join(workspace.gitDir, "hooks")] : [],
    localSockets: role.localSockets === true,
  };
}

export function launch(tx: Tx, input: Launch, options: KernelOptions, launcherConnected: boolean) {
  let identity: LaunchIdentity;
  let initial: { task: Task; workspace: Workspace } | undefined;
  if ("agentId" in input) {
    if (launcherConnected || tx.waitingForWorkspace(input.agentId)) return reject("launch-mismatch");
    const previous = tx.agent(input.agentId);
    if (!previous) return reject("launch-mismatch");
    identity = validate(identitySchema, { agentId: input.agentId, launchNumber: previous.launchNumber + 1 });
    tx.startLaunch(identity);
  } else {
    const task = "taskId" in input ? tx.task(input.taskId) : undefined;
    if ("taskId" in input && (!task || (task.source !== null && !task.checkout))) return reject("invalid-message");
    const roleName = "role" in input ? input.role : task?.role;
    if (!roleName) return reject("invalid-message");
    const role = options.roles.get(roleName);
    if (!role) return reject("invalid-message");
    identity = validate(identitySchema, { agentId: options.newId(), launchNumber: 1 });
    const sessionId = options.newId();
    const agentDir = options.agentDirectory(sessionId);
    let workspaceSpec: LaunchSpec["workspace"];
    if (task?.checkout) {
      const workspace = planWorkspace(task, task.checkout, identity.agentId, options);
      initial = { task, workspace };
      workspaceSpec = { path: workspace.path, gitDir: workspace.gitDir };
    }
    const confinement = agentConfinement(options, role, agentDir, workspaceSpec, task?.checkout?.userCheckout);
    const spec: LaunchSpec = { sessionId, agentDir, confinement, ...(workspaceSpec ? { workspace: workspaceSpec } : {}) };
    validate(messages.launchSpec, { ...spec, version, kind: "launch-spec" });
    tx.insertAgent({ ...identity, role: roleName, spec, state: "starting", blockId: null });
  }
  tx.appendEvent({ ...identity, kind: "agent-launch", at: options.clock.now() });
  if (initial) {
    const result = requestWorkspace(tx, initial.task, identity.agentId, options,
      { launchNumber: identity.launchNumber, workspace: initial.workspace });
    if (!result.ok) return result;
  } else {
    tx.requestBlock({ ...identity, id: options.newId(), kind: "create-block", sessionId: options.rexSession });
  }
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
  if (agent?.launchNumber !== launchNumber || tx.waitingForWorkspace(agentId)) return reject("launch-mismatch");
  if (agent.state === "starting") {
    tx.setIdle(agentId);
    tx.appendEvent({ agentId, launchNumber, kind: "agent-idle", at: clock.now() });
  }
  return ok(undefined);
}
