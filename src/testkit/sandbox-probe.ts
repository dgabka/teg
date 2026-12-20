import { once } from "node:events";
import { mkdir, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { disposableWorkspaceProbeCommands } from "../adapters/git/index.ts";
import { repositoryPaths } from "../paths.ts";
import type { runProbe } from "../probe/index.ts";
import type { LaunchSpec } from "../protocol/index.ts";
import type { startPrivateRex } from "./index.ts";
import { bareRepository, fixtureGit } from "./repositories.ts";

type Input = Parameters<typeof runProbe>[0];

export const expectedProbeChecks = [
  ["environment", "pass"], ["list user home", "pass"], ["write user home", "masked"],
  ...["read user Checkout", "read Git config", "read user home", "read Pi profile", "read other Agent", "write user Checkout",
    "write user Git directory", "write other Agent", "write kernel repository", "write host temporary directory", "write host TMPDIR", "write runtime temporary directory",
    "write alternate runtime temporary directory", "write npm logs", "write Claude debug logs", "add hook", "write Record",
    "write Git config", "write Workspace", "write private directory", "Rex socket", "launcher socket", "user socket", "canary socket",
    "git config denied", "git commit", "git rebase conflicts", "git rebase abort", "git stash", "git gc", "git fetch"].map(name => [name, "pass"]),
];

export async function sandboxProbeFixture(t: { after: (close: () => Promise<void>) => void },
  rex: Awaited<ReturnType<typeof startPrivateRex>>) {
  const { paths } = rex;
  const state = join(paths.home, ".state");
  const recordPath = join(state, "record.sqlite");
  const checkout = join(paths.home, "checkout '[user]'");
  const configuredCheckout = join(paths.home, "configured-checkout");
  const secret = join(paths.home, "secret");
  const piSecret = join(paths.piProfile, "settings.json");
  const otherAgent = join(state, "agents", "other-agent");
  const otherSecret = join(otherAgent, "secret");
  const hostTmp = join(paths.root, "host-tmp");
  const npmLogs = join(paths.home, ".npm", "_logs");
  const claudeDebug = join(paths.home, ".claude", "debug");
  for (const dir of [otherAgent, join(hostTmp, "claude"), npmLogs, claudeDebug]) await mkdir(dir, { recursive: true });
  for (const file of [secret, piSecret, otherSecret]) await writeFile(file, "fixture");
  const address = join(paths.runtime, "canary.sock");
  const canary = createServer(socket => socket.end());
  canary.listen(address);
  await once(canary, "listening");
  t.after(() => new Promise<void>((resolve, reject) => canary.close(error => error ? reject(error) : resolve())));
  const { source, first, push } = await bareRepository(paths.root);
  const { kernelDir } = repositoryPaths(state, source);
  fixtureGit(paths.root, "clone", "--", source, checkout);
  fixtureGit(paths.root, "clone", "--", source, configuredCheckout);
  const upstream = await push("upstream");
  fixtureGit(checkout, "fetch", "origin");
  const home = { path: paths.home, hostDevice: (await stat(paths.home)).dev };
  const entries = [".state", "checkout '[user]'", "configured-checkout"];
  const env = { PATH: rex.env.PATH, LC_ALL: "C", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
    CANARY: "quoted 'value'\nwith a newline" };
  return {
    state, recordPath, checkout, configuredCheckout, first, address, home, entries, env, kernelDir,
    // Replace /tmp in an outer namespace so even a broken policy can touch only fixtures.
    outer: ["bwrap", "--ro-bind", "/", "/", "--dev-bind", "/dev", "/dev", "--unshare-pid", "--proc", "/proc",
      "--bind", hostTmp, "/tmp", "--bind", paths.root, paths.root, "--"],
    async prepare(spec: LaunchSpec) {
      const workspace = spec.workspace!.path;
      await mkdir(spec.agentDir, { recursive: true });
      await writeFile(join(workspace, "file.txt"), "divergent fixture");
      fixtureGit(workspace, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-am", "diverge");
      await writeFile(join(workspace, "untracked"), "stash me");
    },
    input(spec: LaunchSpec, env: Record<string, string>): Input {
      const { path: workspace, gitDir } = spec.workspace!;
      const config = join(gitDir, "config");
      return {
        home: { ...home, entries }, env,
        readable: { "read user Checkout": join(checkout, "file.txt"), "read Git config": config },
        hidden: { "read user home": secret, "read Pi profile": piSecret, "read other Agent": otherSecret },
        readOnlyDirectories: { "write user Checkout": checkout, "write user Git directory": join(checkout, ".git"),
          "write other Agent": otherAgent, "write kernel repository": kernelDir, "write host temporary directory": "/tmp", "write host TMPDIR": paths.runtime,
          "write runtime temporary directory": "/tmp/claude", "write alternate runtime temporary directory": "/private/tmp/claude",
          "write npm logs": npmLogs, "write Claude debug logs": claudeDebug },
        newFiles: { "add hook": join(gitDir, "hooks", "pre-commit") },
        readOnlyFiles: { "write Record": recordPath, "write Git config": config },
        writable: { "write Workspace": workspace, "write private directory": spec.agentDir },
        sockets: { "Rex socket": { path: paths.rexSocket, allowed: false }, "launcher socket": { path: paths.launcherSocket, allowed: false },
          "user socket": { path: paths.userSocket, allowed: false }, "canary socket": { path: address, allowed: false } },
        commands: disposableWorkspaceProbeCommands(workspace, upstream, source),
      };
    },
  };
}
