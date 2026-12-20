import { homedir } from "node:os";
import { join } from "node:path";
import { SandboxManager } from "@anthropic-ai/sandbox-runtime";
import type { SandboxRuntimeConfig } from "@anthropic-ai/sandbox-runtime";
import type { LaunchSpec } from "../../protocol/index.ts";

const quote = (arg: string) => `'${arg.replaceAll("'", "'\\''")}'`;
const literal = (path: string) => ({ path, literal: true as const });
let active = false;

export async function buildSandbox(spec: LaunchSpec, argv: string[], channelEnv: Record<string, string>) {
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
  const { hidden, readOnly, writable, writeProtected, localSockets } = spec.confinement;
  const runtimeDefaults = ["/tmp/claude", "/private/tmp/claude", join(homedir(), ".npm/_logs"), join(homedir(), ".claude/debug")];
  // 0.0.84 leaves TCP open only when allowedDomains is absent, despite its type requiring the list.
  const network = { allowAllUnixSockets: localSockets, deniedDomains: [] as string[] } as SandboxRuntimeConfig["network"];
  // Runtime configuration and cleanup are process-global. Never overlap two policies.
  if (active) throw new Error("A sandbox is already active in this process");
  active = true;
  const cleanup = () => {
    try { SandboxManager.cleanupAfterCommand(); }
    finally { active = false; }
  };
  try {
    SandboxManager.updateConfig({ network, filesystem: {
      allowRead: readOnly.map(literal), denyRead: hidden.map(literal), allowWrite: writable.map(literal),
      denyWrite: [...readOnly, ...writeProtected, ...runtimeDefaults].map(literal),
    } });
    const command = await SandboxManager.wrapWithSandbox(
      ["exec env -i --", ...assignments, ...argv.map(quote)].join(" "), "sh",
    );
    return { command, env, cleanup };
  } catch (error) {
    cleanup();
    throw error;
  }
}
