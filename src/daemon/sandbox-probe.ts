import { once } from "node:events";
import { mkdir, mkdtemp, realpath, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { basename, dirname, join } from "node:path";
import { prepareProbeWorkspace } from "../adapters/git/index.ts";
import { runtimeWriteDefaults } from "../adapters/sandbox/index.ts";
import { agentConfinement } from "../kernel/index.ts";
import type { Sandbox } from "../kernel/index.ts";
import { programs, startupProbePaths, startupProbePrefix, tegInstallation } from "../paths.ts";
import type { SandboxProbeResult } from "../protocol/index.ts";

export async function runStartupProbe(sandbox: Sandbox,
  { launcherSocket, userSocket }: { launcherSocket: string; userSocket: string }): Promise<SandboxProbeResult> {
  let runtimeVersion: string | null = null;
  try {
    runtimeVersion = sandbox.runtimeVersion();
    // Git and attempted forbidden writes must target disposable files, not user data.
    const temporary = await mkdtemp(startupProbePrefix());
    try {
      const p = startupProbePaths(await realpath(temporary));
      for (const dir of [p.agentDir, p.otherAgent, dirname(p.profile)]) await mkdir(dir, { recursive: true, mode: 0o700 });
      for (const file of [p.secret, p.profile, p.otherSecret, p.record]) await writeFile(file, "Teg startup canary\n");
      const env = { PATH: process.env.PATH ?? "", LC_ALL: "C", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
      const { gitDir, path } = p.workspace;
      const commands = await prepareProbeWorkspace(p.checkout, gitDir, p.kernelDir, path, { ...env, HOME: p.agentDir });
      const confinement = agentConfinement({ home: p.home, agentsDirectory: p.agents }, { env }, p.agentDir, p.workspace, p.checkout);
      // Exercise the runtime carve-outs even when the disposable home does not contain Teg.
      confinement.hidden.push(tegInstallation);
      confinement.readOnly.push(programs.probe);
      const sockets = {
        "launcher socket": { path: launcherSocket, allowed: false },
        "user socket": { path: userSocket, allowed: false },
        "canary socket": { path: p.socket, allowed: false },
      };
      const config = join(gitDir, "config");
      const input = {
        home: { path: p.home, entries: [basename(p.state), basename(p.checkout)], hostDevice: (await stat(p.home)).dev },
        env: confinement.env,
        readable: { "read user Checkout": p.readCheckout, "read Git config": config },
        hidden: { "read user home": p.secret, "read Pi profile": p.profile, "read other Agent": p.otherSecret },
        readOnlyDirectories: {
          "write user Checkout": p.checkout, "write user Git directory": p.checkoutGit, "write other Agent": p.otherAgent,
          "write kernel repository": p.kernelDir,
          "write host temporary directory": "/tmp", "write host TMPDIR": p.hostTmp,
          ...Object.fromEntries(runtimeWriteDefaults().map(dir => [`write runtime default ${dir}`, dir])),
        },
        newFiles: { "add hook": join(gitDir, "hooks", "pre-commit") },
        readOnlyFiles: { "write Record": p.record, "write Git config": config },
        writable: { "write Workspace": path, "write private directory": p.agentDir },
        sockets, commands,
      };
      const checks = ["environment", "list user home", "write user home", ...[
        input.readable, input.hidden, input.readOnlyDirectories, input.newFiles, input.readOnlyFiles, input.writable, sockets,
      ].flatMap(entries => Object.keys(entries)), ...commands.map(({ name }) => name)];
      const canary = createServer(socket => socket.end());
      canary.listen(p.socket);
      await once(canary, "listening");
      try {
        const failures = await sandbox.probe({ sessionId: p.sessionId, agentDir: p.agentDir, workspace: p.workspace, confinement },
          [process.execPath, programs.probe, JSON.stringify(input)], checks);
        return { runtimeVersion, failures };
      } finally {
        await new Promise<void>((resolve, reject) => canary.close(error => error ? reject(error) : resolve()));
      }
    } finally { await rm(temporary, { recursive: true, force: true }); }
  } catch (error) {
    return { runtimeVersion, failures: [`probe could not start or complete: ${error instanceof Error ? error.message : String(error)}`] };
  }
}
