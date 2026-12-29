import { join } from "node:path";
import { identitySchema, messages, validate, version } from "../../protocol/index.ts";
import type { LaunchIdentity, LaunchSpec } from "../../protocol/index.ts";
import type { CreateWorkspaceEffect, RoleKind, Tx } from "../../record/index.ts";
import type { forgeGateDefaults, OperationDefinition } from "../configuration.ts";
import type { Clock } from "../ports.ts";
import { authenticationRejection, requestAuthenticatedBlock } from "./model-token.ts";
import { ok, reject } from "./result.ts";
import { planWorkspace, workspaceSources } from "./task.ts";

export type Launch = { role: string } | { agentId: string } | { taskId: string };
type Role = Pick<LaunchSpec, "extensions" | "mcpServers" | "model" | "instructions"> & {
  env: Record<string, string>; kind?: RoleKind; localSockets?: boolean; provider?: string;
};
export type KernelOptions = {
  roles: ReadonlyMap<string, Role>;
  home: string;
  userCheckouts?: readonly string[];
  forges?: readonly { host: string; kind?: "github"; mirrorOnly?: boolean }[];
  forgeGate?: Partial<typeof forgeGateDefaults>;
  operationDefinitions?: readonly OperationDefinition[];
  piProfile?: string;
  agentsDirectory: string;
  clock: Clock;
  newId: () => string;
  agentDirectory: (conversationId: string) => string;
  workspaceDirectory: (repository: string, agentId: string) => string;
};

export function agentConfinement(options: Pick<KernelOptions, "home" | "agentsDirectory" | "userCheckouts" | "piProfile">,
  role: Role, agentDir: string, workspaces: readonly { path: string; gitDir: string; userCheckout?: string }[] = []): LaunchSpec["confinement"] {
  const readOnly = new Set(options.userCheckouts);
  for (const { userCheckout } of workspaces) if (userCheckout) readOnly.add(userCheckout);
  for (const extension of role.extensions ?? []) readOnly.add(extension);
  const hidden = [options.home, options.agentsDirectory];
  // Mask auth.json even when a checkout grant makes a parent directory readable.
  if (options.piProfile) hidden.push(options.piProfile, join(options.piProfile, "auth.json"));
  return {
    env: { ...role.env, HOME: agentDir, TMPDIR: agentDir }, hidden, readOnly: [...readOnly],
    writable: [agentDir, ...workspaces.flatMap(({ path, gitDir }) => [path, gitDir])],
    writeProtected: workspaces.flatMap(({ gitDir }) => [join(gitDir, "config"), join(gitDir, "hooks"), join(gitDir, "identities")]),
    localSockets: false,
  };
}

export function ensureChief(tx: Tx, connected: readonly string[], options: KernelOptions) {
  const chief = tx.chief();
  if (chief) {
    // Replay unfinished creation by label, even if Rex already started the launcher.
    if (connected.includes(chief.agentId) || (chief.blockId === null && tx.launchModelStatus(chief) !== "failed")) {
      return ok(undefined);
    }
    return launch(tx, { agentId: chief.agentId }, options, false);
  }
  const role = [...options.roles].find(([, role]) => role.kind === "chief");
  return role ? launch(tx, { role: role[0] }, options, false) : ok(undefined);
}

export function launch(tx: Tx, input: Launch, options: KernelOptions, launcherConnected: boolean) {
  let identity: LaunchIdentity;
  const workspaceRequests: Omit<CreateWorkspaceEffect, "id" | "kind">[] = [];
  if ("agentId" in input) {
    const phase = tx.stopPhase(input.agentId);
    if (launcherConnected || (phase && phase !== "stopped") || tx.waitingForWorkspace(input.agentId) ||
      tx.retirement(input.agentId)) return reject("launch-mismatch");
    const previous = tx.agent(input.agentId);
    if (!previous || previous.spec.confinement.localSockets || tx.launchModelStatus(previous) === "pending") return reject("launch-mismatch");
    identity = validate(identitySchema, { agentId: input.agentId, launchNumber: previous.launchNumber + 1 });
    tx.startLaunch(identity);
  } else {
    const task = "taskId" in input ? tx.task(input.taskId) : undefined;
    if ("taskId" in input && (task?.state !== "ready" || task.attemptId !== null)) {
      return reject("invalid-message");
    }
    const roleName = "role" in input ? input.role : task?.role;
    if (!roleName) return reject("invalid-message");
    const role = options.roles.get(roleName);
    if (!role || role.localSockets || (task && role.kind && role.kind !== "specialist")) return reject("invalid-message");
    if (role.kind === "chief" && tx.chief()) return reject("invalid-message");
    const provider = role.model?.provider ?? role.provider ?? "openai-codex";
    if (provider !== "openai-codex" && provider !== "github-copilot") return reject("invalid-message");
    identity = validate(identitySchema, { agentId: options.newId(), launchNumber: 1 });
    const sessionId = options.newId();
    const agentDir = options.agentDirectory(sessionId);
    const sources = task ? workspaceSources(tx, task) : [];
    if (!sources) return reject("invalid-message");
    const workspaces = task ? sources.map(({ checkout, commit }) => {
      const workspace = planWorkspace(task, checkout, identity.agentId, options);
      const { repository, userCheckout, identity: gitIdentity } = checkout;
      workspaceRequests.push({ ...workspace, ...identity, taskId: task.id, repository, commit,
        ...(gitIdentity && { identity: gitIdentity }) });
      return { repository, path: workspace.path, gitDir: workspace.gitDir, userCheckout };
    }) : [];
    const confinement = agentConfinement(options, role, agentDir, workspaces);
    const spec: LaunchSpec = { sessionId, agentDir, confinement,
      ...(role.model && { model: role.model }),
      ...(role.instructions !== undefined && { instructions: role.instructions }),
      ...(role.extensions && { extensions: role.extensions }),
      ...(role.mcpServers && { mcpServers: role.mcpServers }),
      ...(workspaces.length === 1 && { workspace: { path: workspaces[0].path, gitDir: workspaces[0].gitDir } }),
      ...(workspaces.length > 1 && { workspaces: workspaces.map(({ repository, path, gitDir }) => ({ repository, path, gitDir })) }),
    };
    validate(messages.launchSpec, { ...spec, version, kind: "launch-spec" });
    tx.insertAgent({ ...identity, role: roleName, roleKind: role.kind ?? "specialist", provider,
      operationId: task?.operationId, modelExpires: null, spec, state: "starting", blockId: null });
    if (role.kind === "chief") tx.addressChiefNotices(identity.agentId);
  }
  tx.appendEvent({ ...identity, kind: "agent-launch", at: options.clock.now() });
  if (workspaceRequests.length) {
    for (const request of workspaceRequests) {
      tx.requestGit({ ...request, kind: "create-workspace", id: options.newId() });
      tx.appendEvent({ kind: "workspace-requested", taskId: request.taskId, agentId: identity.agentId, at: options.clock.now() });
    }
  } else {
    requestAuthenticatedBlock(tx, { ...identity, id: options.newId(), kind: "create-block" },
      tx.agent(identity.agentId)!.provider, options.clock.now());
  }
  return ok(identity);
}

export function blockCreated(tx: Tx, id: string, blockId: string, clock: Clock) {
  const effect = tx.effect(id);
  if (!effect || !blockId) return reject("invalid-message");
  if (effect.blockId !== null) return effect.blockId === blockId ? ok(undefined) : reject("invalid-message");
  const rejection = authenticationRejection(tx.launchModelStatus(effect));
  if (rejection) return reject(rejection);
  tx.finishBlock(effect, blockId);
  tx.appendEvent({ agentId: effect.agentId, launchNumber: effect.launchNumber, kind: "block-created", at: clock.now() });
  return ok(undefined);
}

export function hello(tx: Tx, { agentId, launchNumber }: LaunchIdentity, clock: Clock) {
  const agent = tx.agent(agentId);
  if (agent?.launchNumber !== launchNumber || tx.waitingForWorkspace(agentId) || tx.retirement(agentId) || tx.stopPhase(agentId)) {
    return reject("launch-mismatch");
  }
  const rejection = authenticationRejection(tx.launchModelStatus(agent));
  if (rejection) return reject(rejection);
  if (agent.modelExpires === null) return reject("launch-mismatch");
  if (agent.state === "starting") {
    tx.setIdle(agentId);
    const kind = tx.agent(agentId)!.state === "working" ? "agent-working" : "agent-idle";
    tx.appendEvent({ agentId, launchNumber, kind, at: clock.now() });
  }
  for (const { id } of tx.resendMessages(agentId)) {
    tx.appendEvent({ kind: "message-send-requested", agentId, launchNumber, messageId: id, at: clock.now() });
  }
  return ok(agent.roleKind);
}
