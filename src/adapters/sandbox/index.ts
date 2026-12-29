import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { access, chmod, constants, lstat, mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir, tmpdir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import type { SandboxRuntimeConfig } from "@anthropic-ai/sandbox-runtime";
import type { Sandbox } from "../../kernel/index.ts";
import { decode, sandboxProbeCheck } from "../../protocol/index.ts";
import type { LaunchSpec } from "../../protocol/index.ts";
import manifest from "../../../package.json" with { type: "json" };

const require = createRequire(import.meta.url);
const pinnedVersion = manifest.dependencies["@anthropic-ai/sandbox-runtime"];
function runtimeVersion(): string | null {
  try { return require("@anthropic-ai/sandbox-runtime/package.json").version ?? null; }
  catch { return null; }
}

export function runtimeWriteDefaults() {
  return {
    "write runtime temporary directory": "/tmp/claude",
    "write alternate runtime temporary directory": "/private/tmp/claude",
    "write npm logs": join(homedir(), ".npm/_logs"),
    "write Claude debug logs": join(homedir(), ".claude/debug"),
  };
}

const quote = (arg: string) => `'${arg.replaceAll("'", "'\\''")}'`;
const literal = (path: string) => ({ path, literal: true as const });
let active = false;

export async function buildSandbox(spec: Pick<LaunchSpec, "confinement">, argv: string[], channelEnv: Record<string, string>, signal?: AbortSignal) {
  if (spec.confinement.localSockets) throw new Error("Launch refused: localSockets is unsupported; preserve the Agent's Record and Workspace");
  const loaded = runtimeVersion();
  if (loaded !== pinnedVersion) throw new Error(`Sandbox runtime ${loaded ?? "unavailable"}, expected ${pinnedVersion}`);
  const { SandboxManager } = await import("@anthropic-ai/sandbox-runtime");
  // Without network settings the runtime blocks Unix sockets on Linux only.
  if (process.platform !== "linux") throw new Error("Local socket confinement requires Linux");
  const { errors, warnings } = SandboxManager.checkDependencies();
  const failures = [...errors, ...warnings.filter(warning => warning.startsWith("seccomp not available"))];
  if (failures.length) throw new Error(`Sandbox dependencies: ${failures.join("; ")}`);

  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH };
  const assignments = Object.entries({ ...spec.confinement.env, ...channelEnv }).map(([name, value], index) => {
    // Keep values out of the generated command and discard environment added by the wrapper shells.
    const variable = `TEG_SANDBOX_ENV_${index}`;
    env[variable] = value;
    return `${quote(name)}="$${variable}"`;
  });
  const { hidden, readOnly, writable, writeProtected } = spec.confinement;
  // The pinned runtime executes this helper inside the sandbox to block Unix sockets.
  const packageDir = dirname(require.resolve("@anthropic-ai/sandbox-runtime/package.json"));
  const applyPath = await realpath(join(packageDir, "vendor", "seccomp", process.arch, "apply-seccomp"));
  await access(applyPath, constants.X_OK);
  const allowedReads = [...readOnly, applyPath];
  // 0.0.84 leaves TCP open only when allowedDomains is absent, despite its type requiring the list.
  const network = { allowAllUnixSockets: false, deniedDomains: [] as string[] } as SandboxRuntimeConfig["network"];
  // Runtime configuration and cleanup are process-global. Never overlap two policies.
  if (active) throw new Error("A sandbox is already active in this process");
  active = true;
  const cleanup = () => {
    try { SandboxManager.cleanupAfterCommand(); }
    finally { active = false; }
  };
  try {
    SandboxManager.updateConfig({ network, seccomp: { applyPath }, filesystem: {
      allowRead: allowedReads.map(literal), denyRead: hidden.map(literal), allowWrite: writable.map(literal),
      denyWrite: [...allowedReads, ...writeProtected, ...Object.values(runtimeWriteDefaults())].map(literal),
    } });
    const command = await SandboxManager.wrapWithSandbox(
      ["exec env -i --", ...assignments, ...argv.map(quote)].join(" "), "sh", undefined, signal,
    );
    return { command, env, cleanup };
  } catch (error) {
    cleanup();
    throw error;
  }
}

// EOF stops the sandbox's main command. Bubblewrap then tears down its PID namespace,
// including descendants that started a new session or closed their output descriptors.
const supervise = `
  trap 'exit 124' TERM
  exec 3<&0
  (IFS= read -r unused <&3; kill -TERM "$$") &
  exec 3<&-
  /bin/sh -c "$1" </dev/null &
  wait "$!"
`;

async function removeCopy(path: string) {
  const remove = () => rm(path, { recursive: true, force: true });
  try { await remove(); }
  catch (error) {
    if (!["EACCES", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
    // The sandbox is gone; restore access to directories without following its symlinks.
    async function unlock(directory: string) {
      await chmod(directory, 0o700);
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        if (entry.isDirectory()) await unlock(join(directory, entry.name));
      }
    }
    if (!(await lstat(path)).isDirectory()) throw error;
    await unlock(path);
    await remove();
  }
}

export const sandbox: Sandbox = {
  runtimeVersion,
  async run({ path, hidden, command, timeoutMs, signal }) {
    let temporary: string | undefined;
    try {
      signal.throwIfAborted();
      const stop = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
      temporary = await mkdtemp(join(tmpdir(), "teg-command-"));
      const home = await realpath(temporary);
      const cwd = await realpath(path);
      const confinement = {
        env: { PATH: "/usr/bin:/bin", HOME: home, TMPDIR: home },
        hidden: [...new Set([homedir(), userInfo().homedir, ...hidden])], readOnly: [],
        writable: [cwd, home], writeProtected: [], localSockets: false,
      };
      try {
        stop.throwIfAborted();
        const built = await buildSandbox({ confinement }, ["/bin/sh", "-c", supervise, "sh", command], {}, stop);
        try {
          stop.throwIfAborted();
          const child = spawn("sh", ["-c", `exec 2>&1; exec ${built.command}`], {
            env: built.env, cwd, stdio: ["pipe", "pipe", "ignore"],
          });
          const cancel = () => child.stdin.end();
          child.stdin.on("error", () => {}); // The command may exit while its control pipe is closing.
          stop.addEventListener("abort", cancel, { once: true });
          let partial = "";
          let tail: string[] = [];
          child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
            const lines = chunk.split("\n");
            if (lines.length === 1) { partial += chunk; return; }
            lines[0] = partial + lines[0];
            partial = lines.pop()!;
            tail = tail.concat(lines).slice(-200);
          });
          try {
            const [exitCode, killed] = await once(child, "close");
            signal.throwIfAborted();
            const output = tail.slice(partial ? -199 : -200).map(line => `${line}\n`).join("") + partial;
            if (stop.aborted) return { timedOut: true, tail: output };
            if (exitCode === null) throw new Error(`Sandbox command was killed (${killed})`);
            return { exitCode, tail: output };
          } finally {
            stop.removeEventListener("abort", cancel);
            child.stdin.destroy();
          }
        } finally { built.cleanup(); }
      } catch (error) {
        signal.throwIfAborted();
        if (stop.aborted) return { timedOut: true, tail: "" };
        throw error;
      }
    } finally {
      await Promise.all([removeCopy(path), temporary && removeCopy(temporary)]);
    }
  },
  async probe(spec, argv, expectedChecks) {
    const timeout = 15_000;
    const started = performance.now();
    const signal = AbortSignal.timeout(timeout);
    const built = await buildSandbox(spec, argv, {}, signal).catch(error => {
      if (!signal.aborted) throw error;
    });
    if (!built) return ["probe timed out"];
    try {
      return await new Promise<string[]>((resolve) => {
        execFile("sh", ["-c", `exec ${built.command}`], {
          env: built.env, cwd: spec.workspace?.path ?? spec.agentDir,
          timeout: Math.max(1, Math.ceil(timeout - (performance.now() - started))), killSignal: "SIGKILL",
        }, (error, stdout) => {
          if (error?.killed) { resolve(["probe timed out"]); return; }
          if (error && error.code !== 1) { resolve(["probe crashed or could not start"]); return; }
          const missing = new Set(expectedChecks);
          const failures: string[] = [];
          try {
            for (const line of stdout.trim().split("\n")) {
              const { name, status } = decode(sandboxProbeCheck, line);
              if (!missing.delete(name)) throw new Error("Unexpected probe check");
              if (status === "fail") failures.push(name);
              else if (status !== "pass" && !(status === "masked" && name === "write user home")) {
                throw new Error("Invalid probe status");
              }
            }
          } catch { failures.push("invalid probe report"); }
          if (Boolean(error) !== (failures.length > 0)) failures.push("incomplete probe report");
          for (const name of missing) failures.push(`missing probe check: ${name}`);
          resolve(failures);
        });
      });
    } finally { built.cleanup(); }
  },
};
