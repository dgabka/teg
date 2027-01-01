import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { lstat, mkdir, mkdtemp, realpath, rename, rm, unlink, writeFile } from "node:fs/promises";
import { createConnection, createServer } from "node:net";
import type { Socket } from "node:net";
import { dirname, isAbsolute, join } from "node:path";
import { githubForge } from "../adapters/forge-github/index.ts";
import { git, remoteLimits } from "../adapters/git/index.ts";
import { rexHost } from "../adapters/host-rex/index.ts";
import { piModelLogin } from "../adapters/model-login/index.ts";
import { sandbox } from "../adapters/sandbox/index.ts";
import { createKernel, minimumValidityMs } from "../kernel/index.ts";
import type { Forge, Host, Kernel, KernelOptions, Launch, ModelLogin, Sandbox } from "../kernel/index.ts";
import { agentDirectory, agentsDirectory, gateCopyPrefix, piProfileDirectory, programs, repositoryPaths, tegPaths } from "../paths.ts";
import { openRecord } from "../record/index.ts";
import type { AgentFile, CommandGateEffect, DraftResult, ForgeLogTails, ForgeMessageFiles, PullRequestDelivery, PullRequestResult, RerunResult } from "../record/index.ts";
import {
  decodeAgentCommand, encode, lines, maxFrameBytes, maxLaunchFrameBytes, messages, ProtocolError, receive, sameLaunch, userCommand, version,
} from "../protocol/index.ts";
import type { CreateGoalRequest, DiscussionReply, Hello, JournalReport, LaunchIdentity, ReadDiscussion, RejectionReason, ReportOutcome } from "../protocol/index.ts";
import { loadConfiguration } from "./configuration.ts";
import { runStartupProbe } from "./sandbox-probe.ts";

function crash(error: unknown): never {
  console.error("Teg daemon:", error);
  process.exit(1);
}

async function writeAgentFile(directory: string, { name, text }: AgentFile) {
  // Replace, rather than follow, anything already at the destination in the Agent's writable directory.
  const temporary = join(directory, `.attachment-${randomUUID()}.tmp`);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  try {
    await writeFile(temporary, text, { flag: "wx", mode: 0o600 });
    await rename(temporary, join(directory, name));
  } catch (error) {
    await unlink(temporary).catch(() => {});
    throw error;
  }
}

async function writeForgeFiles(directory: string, files: ForgeMessageFiles, tails: ForgeLogTails) {
  for (const { name, jobId } of files.logs) {
    const tail = tails[jobId];
    if (tail == null) throw new Error("Missing recorded job log tail");
    await writeAgentFile(directory, { name, text: tail });
  }
  if (files.report) await writeAgentFile(directory, files.report);
}

type Connection = { identity: LaunchIdentity; socket: Socket; ready: boolean; delivery?: Promise<void> };
type IdentifyOperation = (command: Extract<JournalReport, { kind: "start-operation" }>) => Promise<{
  repositories: Awaited<ReturnType<typeof git.identify>>[]; gateRepositories: Record<string, string>;
}>;

async function readDiscussion(socket: Socket, kernel: Kernel, forge: Forge, identity: LaunchIdentity, chief: boolean,
  { repository, number }: ReadDiscussion): Promise<DiscussionReply | undefined> {
  const reply = { version, kind: "discussion-reply" } as const;
  const unavailable = { ...reply, error: "Repository unavailable for this Agent or not on a readable forge." };
  if (chief && repository !== undefined) {
    const identified = await git.identify(repository);
    if (socket.destroyed) return;
    if ("error" in identified) return unavailable;
    repository = identified.repository;
  }
  const target = kernel.discussionTarget(identity, repository);
  if (!target.ok) return unavailable;
  const address = target.value.repository;
  const result = await forge.readDiscussion({ repository: address, number }).catch(() => ({ error: "Forge read failed" }));
  if (socket.destroyed) return;
  const current = kernel.discussionTarget(identity, repository);
  if (!current.ok || current.value.repository !== address) return unavailable;
  const inline = { ...reply, ...result };
  if (Buffer.byteLength(encode(inline)) - 1 <= maxFrameBytes) return inline;
  if ("error" in result) return { ...reply, error: "Forge read failed" };

  const name = `discussion-${randomUUID()}.json`;
  try {
    await writeAgentFile(current.value.agentDir, { name, text: JSON.stringify(result.discussion) });
    return { ...reply, file: join(current.value.agentDir, name) };
  } catch {
    return { ...reply, error: "Could not write the discussion file." };
  }
}

async function handle(socket: Socket, kernel: Kernel, forge: Forge, connected: Map<string, Connection>, runEffects: () => Promise<void>,
  disconnected: (agentId: string) => void, identifyOperation: IdentifyOperation) {
  const reader = lines(socket.iterator({ destroyOnReturn: false }), maxLaunchFrameBytes, maxFrameBytes);
  const reject = (reason: RejectionReason) => {
    if (socket.writable) socket.end(encode({ version, kind: "reject", reason }));
  };
  let connection: Connection;
  let hello: Hello;
  try {
    const { agentId, launchNumber } = await receive(messages.launchRequest, reader);
    const request = { agentId, launchNumber };
    const launch = kernel.launchSpec(request);
    if (!launch.ok) { reject(launch.reason); return; }
    if (connected.has(request.agentId)) { reject("launch-mismatch"); return; }
    connection = { identity: request, socket, ready: false };
    connected.set(request.agentId, connection);
    socket.once("close", () => {
      connected.delete(request.agentId);
      disconnected(request.agentId);
    });
    socket.write(encode({ version, kind: "launch-spec", ...launch.value }));
    hello = await receive(messages.hello, reader, maxFrameBytes);
    if (!sameLaunch(request, hello)) { reject("launch-mismatch"); return; }
  } catch (error) {
    if (!(error instanceof ProtocolError)) throw error;
    reject("invalid-message");
    return;
  }
  const result = kernel.hello(hello);
  if (!result.ok) { reject(result.reason); return; }
  socket.setTimeout(0);
  socket.write(encode({ ...hello, kind: "hello-reply", roleKind: result.value }));
  connection.ready = true;
  // The effect queue serves every Agent, so this Agent's commands are read while it runs.
  const requestEffects = () => { void runEffects().catch(crash); };
  try {
    requestEffects();
    for await (const line of reader) {
      const command = decodeAgentCommand(line);
      // An Agent can reply before the write callback has recorded the send.
      await connection.delivery;
      if (socket.destroyed) return;
      if (command.kind === "list-goals") {
        const reply = kernel.listGoals(connection.identity, command.includeOperationDefinitions, command.includeOperations);
        if (!reply.ok) { reject(reply.reason); return; }
        socket.write(encode(reply.value));
      } else if (command.kind === "read-discussion") {
        const reply = await readDiscussion(socket, kernel, forge, connection.identity, result.value === "chief", command);
        if (reply && !socket.destroyed) socket.write(encode(reply));
      } else if (command.kind !== "message-ack") {
        const identified = result.value === "director" && (command.kind === "report-operation-outcome" || command.kind === "deliver-again")
          ? { branches: await Promise.all(kernel.operationBranches(hello, command).map(async target =>
            ({ ...target, status: await git.checkBranch(target) }))) }
          : result.value === "chief" && command.kind === "start-operation" && kernel.needsOperationIdentification(hello, command)
          ? await identifyOperation(command) : result.value === "chief" && (command.kind === "create-goal" || command.kind === "add-operation-repository") && command.repository
            ? await git.identify(command.repository.address) : undefined;
        if (socket.destroyed) return;
        const applied = kernel.applyReport(connection.identity, command, identified);
        if (!applied.ok && applied.reason === "launch-mismatch") { reject(applied.reason); return; }
        // An attachment is part of the receipt delivery, not a prerequisite for committing the report.
        // Its intent lives in the applied result, so replay can materialize it again without fetching or launching.
        if (applied.ok && applied.value && "nonApplicableGatesFile" in applied.value) {
          const launch = kernel.launchSpec(connection.identity);
          if (!launch.ok) return;
          await writeAgentFile(launch.value.agentDir, kernel.operationReceiptFile(applied.value));
        }
        if (!socket.destroyed) socket.write(encode({ kind: "report-receipt", version, sequence: command.sequence,
          ...(applied.ok ? { status: "applied", result: applied.value } : { status: "rejected", reason: applied.reason, detail: applied.detail }) }));
        if (applied.ok) requestEffects();
        if (socket.destroyed) return;
      } else {
        const result = kernel.acknowledgeMessage(connection.identity, command.id);
        if (!result.ok) { reject(result.reason); return; }
      }
    }
  } catch (error) {
    if (!(error instanceof ProtocolError)) throw error;
    reject("invalid-message");
  }
}

async function staleSocket(path: string): Promise<boolean> {
  const before = await lstat(path);
  if (!before.isSocket()) return false;
  const probe = createConnection(path);
  probe.setTimeout(1000, () => probe.destroy(new Error("Socket probe timed out")));
  try {
    await once(probe, "connect");
    return false;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ECONNREFUSED") return false;
  } finally {
    probe.destroy();
  }
  const after = await lstat(path);
  return after.dev === before.dev && after.ino === before.ino;
}

async function listen(path: string, handleConnection: (socket: Socket) => Promise<void>) {
  const sockets = new Set<Socket>();
  const server = createServer(socket => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    // Stream iteration reports peer disconnects; later writes can still emit an error.
    const connectionError = (error: unknown) => {
      if (error instanceof Error && "code" in error &&
        (error.code === "ECONNRESET" || error.code === "EPIPE" || error.code === "ERR_STREAM_PREMATURE_CLOSE")) {
        socket.destroy();
      } else {
        crash(error);
      }
    };
    socket.on("error", connectionError);
    socket.setTimeout(10_000, () => socket.destroy());
    void handleConnection(socket).catch(error => {
      if (error instanceof ProtocolError) socket.destroy();
      else connectionError(error);
    });
  });
  async function bind() {
    server.listen(path);
    await once(server, "listening");
  }
  try {
    await bind();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE" || !await staleSocket(path)) throw error;
    await unlink(path);
    await bind();
  }
  server.on("error", crash);
  return async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  };
}

async function listenForLauncher(path: string, kernel: Kernel, forge: Forge, runEffects: () => Promise<void>,
  disconnected: (agentId: string) => void, identifyOperation: IdentifyOperation) {
  const connected = new Map<string, Connection>();
  const close = await listen(path, socket => handle(socket, kernel, forge, connected, runEffects, disconnected, identifyOperation));
  return {
    hasLauncher: (agentId: string) => connected.has(agentId),
    running: () => [...connected.keys()],
    deliveryChannel(agentId: string) {
      const connection = connected.get(agentId);
      if (connection?.ready && connection.socket.writable && !connection.socket.destroyed) return connection;
    },
    close,
  };
}

function listenForUser(path: string, kernel: Kernel,
  createGoal: (input: CreateGoalRequest) => Promise<ReturnType<Kernel["createGoal"]>>, runEffects: () => Promise<void>) {
  return listen(path, async socket => {
    let command;
    try {
      command = await receive(userCommand, lines(socket.iterator({ destroyOnReturn: false })));
    } catch (error) {
      if (!(error instanceof ProtocolError)) throw error;
      if (socket.writable) socket.end(encode({ version, kind: "reject", reason: "invalid-message" }));
      return;
    }
    if (command.kind === "status-request") {
      socket.end(encode({ version, kind: "status-reply", ...kernel.status() }));
      return;
    }
    if (command.kind === "accept-goal") {
      const result = kernel.acceptGoal(command);
      if (socket.writable) socket.end(encode(result.ok ? { version, kind: "goal-accepted", ...result.value }
        : { version, kind: "reject", reason: result.reason }));
      if (result.ok) void runEffects().catch(crash);
      return;
    }
    if (command.kind === "waive-forge-gate") {
      const result = kernel.waiveForgeGate(command);
      if (socket.writable) socket.end(encode(result.ok ? { version, kind: "forge-gate-waived", ...result.value }
        : { version, kind: "reject", reason: result.reason }));
      if (result.ok) void runEffects().catch(crash);
      return;
    }
    if (command.kind === "waive-milestone-gate") {
      const result = kernel.waiveMilestoneGate(command);
      if (socket.writable) socket.end(encode(result.ok ? { version, kind: "milestone-gate-waived", ...result.value }
        : { version, kind: "reject", reason: result.reason }));
      if (result.ok) void runEffects().catch(crash);
      return;
    }
    if (command.kind === "raise-limit") {
      const result = kernel.raiseLimit(command);
      if (socket.writable) socket.end(encode(result.ok ? { version, kind: "limit-raised", ...result.value }
        : { version, kind: "reject", reason: result.reason }));
      if (result.ok) void runEffects().catch(crash);
      return;
    }
    const { title, role, repository, instructions } = command;
    const result = await createGoal({ title, role, repository, instructions });
    if (socket.writable) socket.end(encode(result.ok ? { version, kind: "goal-created", ...result.value }
      : { version, kind: "reject", reason: result.reason }));
    if (result.ok) void runEffects().catch(crash);
  });
}

const closed = (url: string) => ({ closed: true as const, error: `${url} was closed or merged` });

async function deliverPullRequest(forge: Forge, effect: PullRequestDelivery): Promise<PullRequestResult> {
  const { repository, branch, baseBranch, title, body, recorded } = effect;
  const expectedDraft = (pr: { open: boolean; draft: boolean; baseBranch: string }) =>
    pr.open && pr.draft && pr.baseBranch === baseBranch;
  const conflict = { error: "Pull request is not an open draft targeting the recorded base branch" };
  // Until a pull request is recorded, look up the head again: the previous call may have created the draft before failing.
  const existing = recorded === undefined ? await forge.findPullRequest({ repository, branch })
    : await forge.readPullRequest({ repository, number: recorded });
  if (existing && "error" in existing) return existing;
  if (existing && !existing.open) return closed(existing.url);
  if (existing && !expectedDraft(existing)) return conflict;
  const pr = existing === null ? await forge.openDraft({ repository, branch, baseBranch, title, body })
    : existing.body !== body ? await forge.updateDescription({ repository, number: existing.number, body }) : existing;
  if ("error" in pr) return pr;
  if (!expectedDraft(pr)) return conflict;
  const { number, nodeId, url } = pr;
  return { number, nodeId, url };
}

async function setPullRequestDraft(forge: Forge, request: {
  repository: string; number: number; baseBranch: string; nodeId: string; draft: boolean;
}, pending: () => boolean): Promise<DraftResult | undefined> {
  const { repository, number, baseBranch, nodeId, draft } = request;
  const pr = await forge.readPullRequest({ repository, number });
  if ("error" in pr) return pr;
  if (!pr.open) return closed(pr.url);
  if (pr.nodeId !== nodeId || pr.baseBranch !== baseBranch) {
    return { error: "Pull request no longer matches the recorded pull request" };
  }
  // The mutation may have succeeded before its result reached the Record.
  if (!pending()) return undefined;
  return pr.draft === draft ? { draft } : forge.setDraft({ repository, nodeId, draft });
}

type DaemonOptions = Pick<KernelOptions, "home"> &
  Partial<Pick<KernelOptions, "clock" | "newId">> &
  (Pick<KernelOptions, "roles" | "userCheckouts" | "forges" | "forgeGate" | "operationDefinitions"> |
    { roles?: never; userCheckouts?: never; forges?: never; forgeGate?: never; operationDefinitions?: never; root?: string }) & {
  state: string;
  recordPath: string;
  launcherSocket: string;
  userSocket: string;
  rexSocket: string;
  host: Host;
  sandbox?: Sandbox;
  modelLogin?: ModelLogin;
  forge?: Forge;
  piProfile?: string;
  /** Aborted to stop the kernel, also while it starts. close() aborts it too. */
  stopping?: AbortController;
};

export async function startDaemon(options: DaemonOptions) {
  const profile = options.piProfile ?? (options.modelLogin ? undefined : piProfileDirectory(options.home));
  const piProfile = profile ? await realpath(profile).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return profile;
  }) : undefined;
  const agents = agentsDirectory(options.state);
  const configuration = options.roles ? options : await loadConfiguration(tegPaths(options.root).configFile,
    piProfile ? [agents, piProfile] : [agents]);
  const gateRepositories: Record<string, string> = Object.create(null);
  for (const definition of configuration.operationDefinitions ?? []) {
    for (const gate of definition.gates) {
      if (gate.kind !== "command" || !gate.repository || Object.hasOwn(gateRepositories, gate.repository)) continue;
      if (!isAbsolute(gate.repository) && !gate.repository.startsWith("file://") && /^[^/]+:/.test(gate.repository)) continue;
      const identified = await git.identify(gate.repository);
      gateRepositories[gate.repository] = "repository" in identified ? identified.repository : gate.repository;
    }
  }
  const identifyOperation: IdentifyOperation = async ({ repositories, composedDefinition }) => {
    const identified = new Map<string, Awaited<ReturnType<typeof git.identify>>>();
    for (const { address } of repositories) if (!identified.has(address)) identified.set(address, await git.identify(address));
    const operationGateRepositories = { ...gateRepositories };
    for (const gate of composedDefinition?.gates ?? []) {
      if (gate.kind !== "command" || !gate.repository || Object.hasOwn(operationGateRepositories, gate.repository)) continue;
      if (!isAbsolute(gate.repository) && !gate.repository.startsWith("file://") && /^[^/]+:/.test(gate.repository)) continue;
      const result = await git.identify(gate.repository);
      operationGateRepositories[gate.repository] = "repository" in result ? result.repository : gate.repository;
    }
    return { repositories: repositories.map(({ address }) => identified.get(address)!), gateRepositories: operationGateRepositories };
  };
  const modelLogin = options.modelLogin ?? piModelLogin(piProfile!);
  const forge = options.forge ?? githubForge();
  await mkdir(dirname(options.recordPath), { recursive: true, mode: 0o700 });
  const record = openRecord(options.recordPath);
  const kernel = createKernel(record, {
    ...options, ...configuration, piProfile, clock: options.clock ?? { now: Date.now }, newId: options.newId ?? randomUUID,
    agentsDirectory: agents,
    agentDirectory: id => agentDirectory(options.state, id),
    workspaceDirectory: (repo, agent) => repositoryPaths(options.state, repo).workspace(agent),
  });
  let effects = Promise.resolve();
  const stopping = options.stopping ?? new AbortController();
  const stop = stopping.signal;
  const remoteOptions = { ...remoteLimits, abort: stop };
  async function createGoal({ repository, ...input }: CreateGoalRequest) {
    if (stop.aborted) return { ok: false, reason: "invalid-message" } as const;
    if (!repository) return kernel.createGoal(input);
    const { address, branch, startCommit } = repository;
    const identified = await git.identify(address);
    if (stop.aborted) return { ok: false, reason: "invalid-message" } as const;
    return kernel.createGoal({ ...input, repository: { branch, startCommit,
      ...("error" in identified ? { source: address, ...identified } : identified) } });
  }
  let activeGate: Promise<void> | undefined;
  async function runCommandGate(effect: CommandGateEffect) {
    const path = await mkdtemp(gateCopyPrefix());
    try {
      stop.throwIfAborted();
      const { kernelDir } = repositoryPaths(options.state, effect.repository);
      await git.exportCommit({ kernelDir, commit: effect.commit, path });
    } catch (error) {
      await rm(path, { recursive: true, force: true });
      throw error;
    }
    const hidden = [options.home, options.state, options.recordPath, ...(configuration.userCheckouts ?? []),
      ...record.repositorySources().filter(isAbsolute), ...(piProfile ? [piProfile] : [])];
    const result = await (options.sandbox ?? sandbox).run({ path, hidden, command: effect.command, timeoutMs: effect.timeoutMs, signal: stop });
    if (stop.aborted) return;
    const recorded = kernel.commandGateFinished(effect.id, effect.commit, result);
    if (!recorded.ok) throw new Error(`Command Gate result rejected: ${recorded.reason}`);
  }
  function runEffects(): Promise<void> {
    if (stop.aborted) return effects;
    effects = effects.then(async () => {
      for (;;) {
        if (stop.aborted) return;
        if (kernel.launchesAllowed()) {
          kernel.preparePlanningTasks();
          const dispatched = kernel.dispatchPlanTasks();
          if (!dispatched.ok) throw new Error(`Plan dispatch rejected: ${dispatched.reason}`);
          const connected = listener.running().filter(id => listener.deliveryChannel(id));
          for (const id of record.readyTasks()) kernel.dispatch(id, connected);
          const resumed = kernel.resumeWaitingAgents(listener.running());
          if (!resumed.ok) throw new Error(`Agent resume rejected: ${resumed.reason}`);
        }
        kernel.requestIdleStops();
        // Leave launch effects pending if the probe failed, and deliveries pending without a channel.
        const requested = kernel.pendingEffects();
        if (!activeGate && kernel.launchesAllowed()) {
          const gate = requested.find(effect => effect.kind === "run-command-gate");
          if (gate) {
            // A command must not occupy the ordinary effect queue or overlap another sandbox policy.
            activeGate = runCommandGate(gate).catch(error => {
              if (!stop.aborted || error !== stop.reason) crash(error);
            }).finally(() => {
              activeGate = undefined;
              if (!stop.aborted) void runEffects().catch(crash);
            });
          }
        }
        const pending = requested.filter(effect => effect.kind !== "run-command-gate").filter(effect => effect.kind === "fetch-checkout" || effect.kind === "copy-commit" ||
          effect.kind === "deliver-branch" || effect.kind === "push-branch" || effect.kind === "remove-workspace" ||
          effect.kind === "deliver-pull-request" || effect.kind === "inspect-workflows" || effect.kind === "set-pull-request-draft" ||
          effect.kind === "read-pull-request" || effect.kind === "read-ci" || effect.kind === "rerun-failed-ci" || effect.kind === "fetch-forge-logs" ||
          (effect.kind === "stop-agent" ? !effect.blockClosed || !listener.hasLauncher(effect.agentId)
            : effect.kind === "retire-agent" ?
              (!record.stopPhase(effect.agentId) || record.stopPhase(effect.agentId) === "stopped") &&
              (!effect.blockClosed || !listener.hasLauncher(effect.agentId))
            : kernel.launchesAllowed() && (effect.kind !== "send-message" ||
              (effect.agentId !== null && !record.retirement(effect.agentId) && !record.stopPhase(effect.agentId) &&
                listener.deliveryChannel(effect.agentId)))));
        if (!pending.length) return;
        for (const effect of pending) {
          if (stop.aborted) return;
          let result;
          switch (effect.kind) {
            case "model-token": {
              const agentDirs = effect.targets.map(({ agentId }) => record.agent(agentId)!.spec.agentDir);
              const issued = await modelLogin.issue({ provider: effect.provider, minimumValidityMs, agentDirs });
              if (stop.aborted && "error" in issued) return;
              result = kernel.modelTokenFinished(effect.id, issued);
              break;
            }
            case "create-block": {
              if (record.retirement(effect.agentId)) continue;
              result = kernel.prepareAuthenticatedBlock(effect.id);
              if (!result.ok || !result.value) break;
              // The block intent also names the session to provision if absent.
              const sessionId = await options.host.ensureSession(effect.sessionLabel);
              const blockId = await options.host.createBlock({
                id: effect.id, sessionId, ...result.value,
                command: [process.execPath, programs.launcher, options.launcherSocket, effect.agentId, String(effect.launchNumber)],
              });
              result = kernel.blockCreated(effect.id, blockId);
              break;
            }
            case "fetch-checkout": {
              const work = "workRepositoryId" in effect ? record.workRepositoryById(effect.workRepositoryId) : record.workRepository(effect.taskId);
              if (!work) throw new Error("Checkout effect has no repository entry");
              // Only effects written before Goal creation moved identification into preflight need this lookup.
              const identified = work.repository === null ? await git.identify(work.source) :
                { repository: work.repository, source: work.source };
              if ("error" in identified) {
                result = kernel.checkoutFinished(effect.id, identified);
                break;
              }
              const { repository, source } = identified;
              const { gitDir, kernelDir } = repositoryPaths(options.state, repository);
              const branch = work.branch ?? undefined;
              const fetched = await git.fetchCheckout({ repository, branch, gitDir, source, fetchFromAddress: !work.startCommit }, remoteOptions);
              if ("error" in fetched) {
                result = kernel.checkoutFinished(effect.id, fetched);
                break;
              }
              const startCommit = work.startCommit ?? fetched.head;
              // An unfinished effect can see a new default head after restart. Each seed copy pins its own commit.
              const id = work.startCommit ? effect.id : `${effect.id}:${startCommit}`;
              const copied = await git.copyCommit({ id, gitDir, kernelDir, commit: startCommit, base: startCommit });
              if (copied.status !== "accepted" && copied.status !== "missing-commit") throw new Error("Could not seed the repository's start commit");
              result = kernel.checkoutFinished(effect.id, copied.status === "missing-commit" ? { error: "missing-start-commit" }
                : { repository, gitDir, startCommit, baseBranch: fetched.baseBranch, identity: fetched.identity,
                  ...(isAbsolute(source) ? { userCheckout: source } : {}) });
              break;
            }
            case "create-workspace":
              result = kernel.workspaceCreated(effect.id, await git.createWorkspace(effect));
              break;
            case "move-workspace": {
              if (record.stopPhase(effect.agentId) !== "stopped" || record.agent(effect.agentId)?.launchNumber !== effect.launchNumber ||
                listener.hasLauncher(effect.agentId)) throw new Error("Workspace move requires a stopped Agent");
              const { kernelDir } = repositoryPaths(options.state, effect.repository);
              result = kernel.workspaceMoved(effect.id, await git.moveWorkspace({ ...effect, kernelDir }));
              break;
            }
            case "copy-commit": {
              const { kernelDir } = repositoryPaths(options.state, effect.repository);
              result = kernel.copyCommitFinished(effect.id, await git.copyCommit({ ...effect, kernelDir }));
              break;
            }
            case "deliver-branch": {
              const { kernelDir } = repositoryPaths(options.state, effect.repository);
              result = kernel.branchDelivered(effect.id, await git.deliverBranch({ ...effect, kernelDir }));
              break;
            }
            case "push-branch": {
              const { kernelDir } = repositoryPaths(options.state, effect.repository);
              result = kernel.pushBranchFinished(effect.id, await git.pushBranch({ ...effect, kernelDir }, remoteOptions));
              break;
            }
            case "deliver-pull-request": {
              const reply = await deliverPullRequest(forge, effect);
              if (stop.aborted && "error" in reply) return;
              result = kernel.pullRequestFinished(effect.id, reply);
              break;
            }
            case "inspect-workflows": {
              const { kernelDir } = repositoryPaths(options.state, effect.repository);
              result = kernel.workflowsInspected(effect.id, await git.readWorkflows({ ...effect, kernelDir }));
              break;
            }
            case "read-pull-request": {
              if (!record.pullRequestStagePending(effect.id, "draft", effect.readAt)) continue;
              const pr = await forge.readPullRequest(effect);
              if (stop.aborted && "error" in pr) return;
              result = kernel.pullRequestChecked(effect.id, effect.readAt, "error" in pr ? pr : pr.open ? { open: true } : closed(pr.url));
              break;
            }
            case "read-ci": {
              const { id, readAt, repository, commit } = effect;
              if (!record.ciReadPending(id, readAt)) continue;
              const pr = effect.number === undefined ? undefined : await forge.readPullRequest({ repository, number: effect.number });
              if (!record.ciReadPending(id, readAt)) continue;
              const reply = pr && "error" in pr ? pr : pr && !pr.open ? closed(pr.url) : await forge.readCI({ repository, commit });
              if (stop.aborted && "error" in reply) return;
              result = kernel.ciReadFinished(id, readAt, reply);
              break;
            }
            case "rerun-failed-ci": {
              const { id, rerunId, repository, commit, runs } = effect;
              const replies: RerunResult[] = [];
              for (const run of runs) {
                if (stop.aborted) return;
                if (!record.ciRerunPending(id, rerunId)) break;
                const reply = await forge.rerunFailedJobs({ repository, commit, run });
                if (stop.aborted && "error" in reply) return;
                replies.push(reply);
              }
              if (!record.ciRerunPending(id, rerunId)) continue;
              result = kernel.ciRerunFinished(id, rerunId, replies);
              break;
            }
            case "fetch-forge-logs": {
              const tails: ForgeLogTails = {};
              for (const jobId of effect.jobIds) {
                if (stop.aborted) return;
                const log = await forge.readJobLogTail({ repository: effect.repository, jobId });
                if (stop.aborted && "error" in log) return;
                tails[jobId] = "tail" in log ? log.tail : null;
              }
              result = kernel.forgeLogsFetched(effect.id, tails);
              break;
            }
            case "set-pull-request-draft": {
              const pending = () => effect.draft || record.pullRequestStagePending(effect.id, "mark-ready");
              if (!pending()) continue;
              const reply = await setPullRequestDraft(forge, effect, pending);
              if (!reply) continue;
              if (stop.aborted && "error" in reply) return;
              result = kernel.pullRequestDraftFinished(effect.id, effect.draft, reply);
              break;
            }
            case "stop-agent":
            case "retire-agent": {
              const { agentId } = effect;
              if (!effect.blockClosed) {
                for (const block of record.agentBlocks(agentId)) await options.host.closeBlock(block);
                result = effect.kind === "stop-agent" ? kernel.stopBlockClosed(effect) : kernel.agentBlockClosed(agentId);
              } else {
                result = effect.kind === "stop-agent" ? kernel.stopDisconnected(effect) : kernel.agentDisconnected(agentId);
              }
              break;
            }
            case "remove-workspace": {
              result = kernel.workspaceRemovalFinished(effect.id, await git.removeWorkspace(effect));
              break;
            }
            case "send-message": {
              const { agentId } = effect;
              if (agentId === null || record.retirement(agentId) || record.stopPhase(agentId)) continue;
              const connection = listener.deliveryChannel(agentId);
              if (!connection) continue;
              const { socket, identity } = connection;
              connection.delivery = (async () => {
                if (effect.forgeFiles || effect.attachment || effect.attachments) {
                  const directory = record.agent(agentId)!.spec.agentDir;
                  if (effect.forgeFiles) {
                    const tails = record.forgeLogTails(effect.forgeFiles.failureId);
                    if (!tails) throw new Error("Missing recorded forge Gate evidence");
                    await writeForgeFiles(directory, effect.forgeFiles, tails);
                  }
                  if (effect.attachment) await writeAgentFile(directory, effect.attachment);
                  for (const file of effect.attachments ?? []) await writeAgentFile(directory, file);
                  if (listener.deliveryChannel(agentId) !== connection || record.retirement(agentId) ||
                    record.message(effect.id)?.cancelledAt !== null) return;
                }
                const sent = await new Promise<boolean>(resolve => socket.write(encode(effect.message), error => resolve(!error)));
                if (!sent) { socket.destroy(); return; }
                if (listener.deliveryChannel(agentId) !== connection) return;
                const result = kernel.messageSent(identity, effect.id);
                if (!result.ok) throw new Error(`send-message result rejected: ${result.reason}`);
              })();
              await connection.delivery;
              connection.delivery = undefined;
              continue;
            }
          }
          if (!result.ok) throw new Error(`${effect.kind} result rejected: ${result.reason}`);
        }
      }
    }).catch(error => {
      // An interrupted remote command has no result, so its effect stays pending for the next start.
      if (!stop.aborted || error !== stop.reason) throw error;
    });
    return effects;
  }
  let listener: Awaited<ReturnType<typeof listenForLauncher>>;
  try {
    const unsafeAgent = record.agentWithLocalSocketGrant();
    if (unsafeAgent !== undefined) {
      throw new Error(`Agent ${JSON.stringify(unsafeAgent)} has a persisted localSockets grant. ` +
        "Stop any blocks from the old kernel; preserve the Record and Workspaces and contact the maintainer for recovery.");
    }
    kernel.recoverFailedLaunches();
    kernel.recoverAgents();
    listener = await listenForLauncher(options.launcherSocket, kernel, forge, runEffects, agentId => {
      if (!stop.aborted && (record.retirement(agentId) || record.stopPhase(agentId))) void runEffects().catch(crash);
    }, identifyOperation);
    let closeUser: (() => Promise<void>) | undefined;
    const closeSockets = () => Promise.all([listener.close(), closeUser?.()]);
    try {
      closeUser = await listenForUser(options.userSocket, kernel, createGoal, runEffects);
      const intent = kernel.requestSandboxProbe();
      const outcome = await runStartupProbe(options.sandbox ?? sandbox, options);
      if (!kernel.sandboxProbeFinished(intent.value, outcome).ok) throw new Error("Startup probe result rejected");
      if (kernel.launchesAllowed() && !kernel.ensureChief(listener.running()).ok) throw new Error("Chief launch rejected");
      await runEffects();
    } catch (error) {
      stopping.abort();
      await activeGate;
      await closeSockets();
      throw error;
    }
    async function execute<T extends { ok: boolean }>(command: () => T) {
      if (stop.aborted) throw new Error("Daemon is closing");
      try {
        const result = command();
        if (result.ok) await runEffects();
        return result;
      } catch (error) { crash(error); }
    }
    const renewModelTokens = () => execute(() => kernel.renewModelTokens(listener.running()));
    let renewing = false;
    const timer = setInterval(() => {
      if (renewing) return;
      renewing = true;
      void renewModelTokens().finally(() => { renewing = false; });
    }, 5000);
    timer.unref();
    return {
      agent: record.agent,
      task: record.task,
      workRepository: record.workRepository,
      attempt: record.attempt,
      workspace: record.workspace,
      sandboxProbe: record.sandboxProbe,
      async createGoal(input: CreateGoalRequest) {
        const result = await createGoal(input);
        if (result.ok) await runEffects().catch(crash);
        return result;
      },
      reportOutcome: (identity: LaunchIdentity, input: ReportOutcome) => execute(() => kernel.reportOutcome(identity, input)),
      renewModelTokens,
      async launch(input: Launch) {
        const result = await execute(() => kernel.launch(input, "agentId" in input && listener.hasLauncher(input.agentId)));
        if (result.ok && record.launchModelStatus(result.value) === "failed") {
          return { ok: false as const, reason: "model-login-failed" as const };
        }
        return result;
      },
      async close() {
        stopping.abort();
        clearInterval(timer);
        try {
          await Promise.all([effects, activeGate]);
        } finally {
          try { await closeSockets(); } finally { record.close(); }
        }
      },
    };
  } catch (error) {
    record.close();
    throw error;
  }
}

if (import.meta.main) {
  try {
    const [flag, socket, ...extra] = process.argv.slice(2);
    if (flag !== "--rex-socket" || !socket || !isAbsolute(socket) || extra.length) {
      throw new Error("Usage: node src/daemon/index.ts --rex-socket /absolute/path/to/rex.sock");
    }
    // The local command sockets and foreground kernel's artifacts are user-only.
    process.umask(0o077);
    const paths = tegPaths();
    const { PATH, HOME, XDG_RUNTIME_DIR, PI_CODING_AGENT_DIR } = process.env;
    const stopping = new AbortController();
    // The handlers stay, so that a second signal cannot end the kernel before its remote Git command.
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => stopping.abort());
    const daemon = await startDaemon({ ...paths, stopping, recordPath: paths.record, rexSocket: socket,
      host: rexHost({ socket, env: { PATH, HOME, XDG_RUNTIME_DIR, PI_CODING_AGENT_DIR } }, paths.home),
    });
    const close = () => { void daemon.close().catch(crash); };
    if (stopping.signal.aborted) close();
    else {
      stopping.signal.addEventListener("abort", close);
      console.log(`Teg kernel listening on ${paths.userSocket}`);
    }
  } catch (error) {
    crash(error instanceof Error ? error.message : error);
  }
}
