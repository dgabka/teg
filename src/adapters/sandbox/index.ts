import { SandboxManager } from "@anthropic-ai/sandbox-runtime";
import type { LaunchSpec } from "../../protocol/index.ts";

const quote = (arg: string) => `'${arg.replaceAll("'", "'\\''")}'`;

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
  const command = await SandboxManager.wrapWithSandbox(
    ["exec env -i --", ...assignments, ...argv.map(quote)].join(" "), "sh",
    { filesystem: { allowWrite: [{ path: spec.agentDir, literal: true }], denyWrite: [], denyRead: [] } },
  );
  return { command, env, cleanup: () => SandboxManager.cleanupAfterCommand() };
}
