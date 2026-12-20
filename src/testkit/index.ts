import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { lstat, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createSession, listBlocks, rexHost, submitPrompt } from "../adapters/host-rex/index.ts";
import type { Host, Kernel, ModelLogin, Sandbox } from "../kernel/index.ts";
import { testPaths, testRootPrefix, within } from "../paths.ts";

export { startScriptedModel } from "./scripted-model.ts";

export const fakeClock = (at = 0) => ({ now: () => at, advance: (ms: number) => { at += ms; } });

export function fakeModelLogin(issue: ModelLogin["issue"] = async () => ({ expires: Date.now() + 3_600_000 })) {
  const requests: Parameters<ModelLogin["issue"]>[0][] = [];
  const modelLogin: ModelLogin = { issue(request) { requests.push(request); return issue(request); } };
  return { modelLogin, requests };
}

export const fakeSandbox = (probe: Sandbox["probe"] = async () => []): Sandbox => ({
  runtimeVersion: () => "test-runtime", probe,
});

export function passStartupProbe(kernel: Kernel) {
  const intent = kernel.requestSandboxProbe();
  const result = kernel.sandboxProbeFinished(intent.value, { runtimeVersion: "test-runtime", failures: [] });
  if (!result.ok) throw new Error(result.reason);
}

export function fakeHost() {
  const blocks = new Map<string, Parameters<Host["createBlock"]>[0]>();
  const host: Host = {
    async createBlock(request) {
      if (!blocks.has(request.id)) blocks.set(request.id, request);
      return `block:${request.id}`;
    },
  };
  return { host, blocks };
}

export function fixtureGit(cwd: string, ...args: string[]) {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" } }).trim();
}

export async function bareRepository(root: string) {
  const source = join(root, "source.git");
  const author = join(root, "author");
  fixtureGit(root, "init", "--bare", "--initial-branch=main", source);
  fixtureGit(root, "init", "--initial-branch=main", author);
  fixtureGit(author, "config", "user.name", "Teg fixture");
  fixtureGit(author, "config", "user.email", "teg@example.invalid");
  const push = async (contents: string) => {
    await writeFile(join(author, "file.txt"), contents);
    fixtureGit(author, "add", "file.txt");
    fixtureGit(author, "commit", "-m", contents);
    fixtureGit(author, "push", source, "main");
    return fixtureGit(author, "rev-parse", "HEAD");
  };
  return { source, author, first: await push("first"), push };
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
