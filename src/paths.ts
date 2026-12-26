import { createHash } from "node:crypto";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export function tegPaths(root?: string) {
  const home = root ?? homedir();
  const runtime = root ? join(root, "run") : process.env.XDG_RUNTIME_DIR;
  if (!runtime || !isAbsolute(runtime)) throw new Error("An absolute runtime directory is required");
  const state = join(home, ".local", "state", "teg");
  const config = join(home, ".config", "teg");
  return {
    home,
    config, configFile: join(config, "config.json"),
    state, record: join(state, "record.sqlite"),
    memory: join(home, ".local", "share", "teg"),
    launcherSocket: join(runtime, "teg.sock"),
    userSocket: join(runtime, "teg-user.sock"),
  };
}

export function piProfileDirectory(home: string): string {
  const configured = process.env.PI_CODING_AGENT_DIR;
  if (!configured) return join(home, ".pi", "agent");
  if (configured === "~") return home;
  if (configured.startsWith("~/")) return resolve(home, configured.slice(2));
  return resolve(configured);
}

export function agentsDirectory(state: string): string {
  return join(state, "agents");
}

export function agentDirectory(state: string, conversationId: string): string {
  return join(agentsDirectory(state), conversationId);
}

export function repositoryPaths(state: string, repository: string) {
  const key = createHash("sha256").update(repository).digest("hex");
  const directory = join(state, "repositories", key);
  return {
    gitDir: join(directory, "checkout.git"),
    kernelDir: join(directory, "kernel.git"),
    workspace: (agentId: string) => join(directory, "workspaces", agentId),
  };
}

export const programs = {
  cli: fileURLToPath(new URL("./cli/index.ts", import.meta.url)),
  launcher: fileURLToPath(new URL("./launcher/index.ts", import.meta.url)),
  extension: fileURLToPath(new URL("./extension/index.ts", import.meta.url)),
  probe: fileURLToPath(new URL("./probe/index.ts", import.meta.url)),
};

export const tegInstallation = resolve(fileURLToPath(new URL("../", import.meta.url)));
export const extensionRuntimePaths = [
  programs.extension,
  join(tegInstallation, "src/protocol/index.ts"),
  join(tegInstallation, "package.json"),
  join(tegInstallation, "node_modules/@sinclair/typebox"),
];

export const gateCopyPrefix = () => join(tmpdir(), "teg-gate-copy-");

export const startupProbePrefix = () => join(tmpdir(), "teg-probe-");

export function startupProbePaths(root: string) {
  const home = join(root, "home");
  const state = join(home, ".state");
  const checkout = join(home, "checkout");
  const agents = agentsDirectory(state);
  const sessionId = "00000000-0000-0000-0000-000000000000";
  return {
    home, state, checkout, agents, sessionId, socket: join(root, "canary.sock"),
    agentDir: agentDirectory(state, sessionId), otherAgent: agentDirectory(state, "other"),
    readCheckout: join(checkout, "file.txt"), checkoutGit: join(checkout, ".git"),
    secret: join(home, "secret"), profile: join(home, ".pi", "settings.json"),
    otherSecret: join(agents, "other", "secret"), record: join(state, "record.sqlite"),
    workspace: { path: join(state, "workspace"), gitDir: join(state, "checkout.git") },
    kernelDir: join(state, "kernel.git"),
    hostTmp: tmpdir(),
  };
}

export function testRootPrefix(directory = tmpdir()): string {
  return join(directory, "teg-");
}

export function testPaths(root: string) {
  const runtime = join(root, "run");
  const home = join(root, "home");
  return {
    ...tegPaths(root), root, home, runtime,
    rexSocket: join(runtime, "rex.sock"),
    rexState: join(root, "rex"),
    piProfile: join(root, "pi"),
    xdgConfig: join(root, "config"),
    xdgCache: join(root, "cache"),
    xdgData: join(root, "data"),
    xdgState: join(root, "state"),
    agentLog: join(root, "agent.log"),
    rexConfig: join(root, "rex.lua"),
  };
}

export function within(path: string, root: string): boolean {
  const fromRoot = relative(root, path);
  return fromRoot !== ".." && !fromRoot.startsWith(`..${sep}`) && !isAbsolute(fromRoot);
}
