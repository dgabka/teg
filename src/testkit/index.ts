import { spawn } from "node:child_process";
import { once } from "node:events";
import { lstat, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir, userInfo } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { createSession, listBlocks, listSessions, rexHost, submitPrompt } from "../adapters/host-rex/index.ts";
import type { CIReadResult, CIResult, Forge, ForgePullRequest, Host, Kernel, ModelLogin, Sandbox } from "../kernel/index.ts";
import { testPaths, testRootPrefix, within } from "../paths.ts";

export { scriptedModelLogin, startScriptedModel } from "./scripted-model.ts";
export { bareRepository, fixtureGit, fixtureGitConfig } from "./repositories.ts";
export { expectedProbeChecks, sandboxProbeFixture } from "./sandbox-probe.ts";

export const fakeClock = (at = 0) => ({ now: () => at, advance: (ms: number) => { at += ms; } });

export function fakeModelLogin(issue: ModelLogin["issue"] = async () => ({ expires: Date.now() + 3_600_000 })) {
  const requests: Parameters<ModelLogin["issue"]>[0][] = [];
  const modelLogin: ModelLogin = { issue(request) { requests.push(request); return issue(request); } };
  return { modelLogin, requests };
}

export function fakeForge(readDiscussion: Forge["readDiscussion"] = async () => ({ error: "Discussion not found" })) {
  const pullRequests: (ForgePullRequest & Parameters<Forge["openDraft"]>[0])[] = [];
  const ci = new Map<string, Map<string, readonly CIResult[]>>();
  const reads: { repository: string; commit: string }[] = [];
  const jobLogs = new Map<number, string>();
  const logReads: Parameters<Forge["readJobLogTail"]>[0][] = [];
  const reruns: Parameters<Forge["rerunFailedJobs"]>[0][] = [];
  const forge = {
    readDiscussion,
    async readJobLogTail(request) {
      logReads.push(request);
      const tail = jobLogs.get(request.jobId);
      return tail === undefined ? { error: "Job log unavailable" } : { tail };
    },
    async readCI({ repository, commit }): Promise<CIReadResult> {
      reads.push({ repository, commit });
      return { commit, results: ci.get(repository)?.get(commit) ?? [] };
    },
    async rerunFailedJobs(request) {
      const { repository, commit, run } = request;
      const commits = ci.get(repository);
      const results = commits?.get(commit);
      const latest = results?.find(result => result.run?.id === run.id);
      if (!commits || !results || !latest?.run || latest.run.attempt < run.attempt) return { error: "Run attempt not found" };
      if (latest.run.attempt === run.attempt) {
        if (latest.status !== "failed") return { error: "Run is not failed" };
        reruns.push(request);
        commits.set(commit, results.map(result => result === latest ? { ...result, status: "pending",
          run: { id: run.id, attempt: run.attempt + 1 } } : result));
      }
      return { started: true };
    },
    async findPullRequest({ repository, branch }) {
      return pullRequests.find(pr => pr.repository === repository && pr.branch === branch && pr.open) ?? null;
    },
    async readPullRequest({ repository, number }) {
      return pullRequests.find(pr => pr.repository === repository && pr.number === number) ?? { error: "Pull request not found" };
    },
    async openDraft(request) {
      if (pullRequests.some(pr => pr.repository === request.repository && pr.branch === request.branch && pr.open)) {
        return { error: "Pull request already exists" };
      }
      const number = pullRequests.length + 1;
      const pr = { ...request, number, url: `https://forge.example/owner/project/pull/${number}`,
        nodeId: `PR_${number}`, open: true, draft: true };
      pullRequests.push(pr);
      return pr;
    },
    async setDraft({ repository, nodeId, draft }) {
      const pr = pullRequests.find(pr => pr.repository === repository && pr.nodeId === nodeId && pr.open);
      if (!pr) return { error: "Pull request not found" };
      pr.draft = draft;
      return { draft };
    },
    async updateDescription({ repository, number, body }) {
      const pr = pullRequests.find(pr => pr.repository === repository && pr.number === number);
      if (!pr) return { error: "Pull request not found" };
      pr.body = body;
      return pr;
    },
  } satisfies Forge;
  return { forge, pullRequests, reads, jobLogs, logReads, reruns, setCI(repository: string, commit: string, results: readonly CIResult[]) {
    if (!ci.has(repository)) ci.set(repository, new Map());
    ci.get(repository)!.set(commit, results);
  } };
}

export const fakeSandbox = (probe: Sandbox["probe"] = async () => [],
  run: Sandbox["run"] = async () => ({ exitCode: 0, tail: "" })): Sandbox => ({
  runtimeVersion: () => "test-runtime", probe, run,
});

export function passStartupProbe(kernel: Kernel) {
  const intent = kernel.requestSandboxProbe();
  const result = kernel.sandboxProbeFinished(intent.value, { runtimeVersion: "test-runtime", failures: [] });
  if (!result.ok) throw new Error(result.reason);
}

export function fakeHost() {
  const sessions = new Map<string, string>();
  const blocks = new Map<string, Parameters<Host["createBlock"]>[0]>();
  const host: Host = {
    async ensureSession(label) {
      if (!sessions.has(label)) sessions.set(label, `session:${sessions.size + 1}`);
      return sessions.get(label)!;
    },
    async createBlock(request) {
      if (request.replaceBlockId) blocks.delete(request.replaceBlockId.slice("block:".length));
      if (!blocks.has(request.id)) blocks.set(request.id, request);
      return `block:${request.id}`;
    },
    async closeBlock({ id, sessionLabel }) {
      if (blocks.get(id)?.sessionId === sessions.get(sessionLabel)) blocks.delete(id);
    },
  };
  return { host, sessions, blocks };
}

export async function startPrivateRex() {
  const temp = await realpath(tmpdir());
  for (const home of [homedir(), userInfo().homedir]) {
    if (within(temp, await realpath(home))) throw new Error("Private Rex must run outside the user's home");
  }
  if (!process.env.PATH) throw new Error("PATH is required for the private Rex harness");
  // No caller-supplied profile, socket, state directory, or child environment.
  const root = await mkdtemp(testRootPrefix(temp));
  const paths = testPaths(root);
  let stop = async () => {};
  const close = async () => {
    await stop();
    await rm(root, { recursive: true, force: true });
  };
  try {
    await Promise.all([paths.home, paths.runtime, paths.piProfile, paths.rexState].map(path => mkdir(path, { mode: 0o700 })));
    await writeFile(paths.rexConfig, "");
    const env = {
      PATH: process.env.PATH, HOME: paths.home, TMPDIR: paths.runtime,
      XDG_RUNTIME_DIR: paths.runtime, XDG_CONFIG_HOME: paths.xdgConfig, XDG_CACHE_HOME: paths.xdgCache,
      XDG_DATA_HOME: paths.xdgData, XDG_STATE_HOME: paths.xdgState,
      PI_CODING_AGENT_DIR: paths.piProfile, PI_OFFLINE: "1", PI_TELEMETRY: "0",
    };
    const rex = spawn("rex", ["server", "run", "--listen", paths.rexSocket,
      "--state-dir", paths.rexState, "--config", paths.rexConfig, "--restore=false"],
    { cwd: paths.home, env, stdio: ["ignore", "pipe", "pipe"] });
    let logs = "";
    rex.stdout.on("data", chunk => { logs = (logs + chunk).slice(-4096); });
    rex.stderr.on("data", chunk => { logs = (logs + chunk).slice(-4096); });
    let exited = false;
    const stopped = once(rex, "exit").catch((error: Error) => { logs += String(error); })
      .finally(() => { exited = true; });
    stop = async () => {
      if (exited) return;
      rex.kill("SIGTERM");
      await Promise.race([stopped, delay(2000, undefined, { ref: false })]);
      if (!exited) rex.kill("SIGKILL");
      await stopped;
    };
    for (let attempt = 0; attempt < 100 && !exited; attempt++) {
      const socket = await lstat(paths.rexSocket).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
      });
      if (socket?.isSocket()) {
        const server = { socket: paths.rexSocket, env };
        const adapter = rexHost(server, paths.home);
        const host: Host = {
          ...adapter,
          createBlock: request => adapter.createBlock({ ...request, command: ["sh", "-c", `
              if [ "$HOME" != "$1" ] || [ "$PWD" != "$1" ] || [ "$XDG_RUNTIME_DIR" != "$2" ] || [ "$PI_CODING_AGENT_DIR" != "$3" ]; then
                echo 'Refusing to launch outside the private Rex and Pi environment' >&2
                exit 1
              fi
              # Rex chooses a terminal PATH; preserve the pinned dev shell tools instead.
              export PATH="$4"
              shift 4
              exec "$@"
            `, "sh", paths.home, paths.runtime, paths.piProfile, env.PATH, ...request.command] }),
        };
        return {
          paths, env, host, close,
          createSession: (label: string) => createSession(server, label),
          listSessions: () => listSessions(server),
          listBlocks: (sessionId: string) => listBlocks(server, sessionId),
          submitPrompt: (sessionId: string, blockId: string, text: string) => submitPrompt(server, sessionId, blockId, text),
        };
      }
      await delay(50);
    }
    throw new Error(`Private Rex failed to start: ${logs}`);
  } catch (error) {
    await close();
    throw error;
  }
}
