import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

export function tegPaths(root?: string) {
  const home = root ?? homedir();
  const runtime = root ? join(root, "run") : process.env.XDG_RUNTIME_DIR;
  if (!runtime || !isAbsolute(runtime)) throw new Error("An absolute runtime directory is required");
  return {
    config: join(home, ".config", "teg"),
    state: join(home, ".local", "state", "teg"),
    memory: join(home, ".local", "share", "teg"),
    launcherSocket: join(runtime, "teg.sock"),
  };
}

export const programs = {
  launcher: fileURLToPath(new URL("./launcher/index.ts", import.meta.url)),
  extension: fileURLToPath(new URL("./extension/index.ts", import.meta.url)),
};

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
