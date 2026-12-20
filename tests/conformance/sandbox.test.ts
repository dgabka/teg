import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { promisify } from "node:util";
import { disposableWorkspaceProbeCommands } from "../../src/adapters/git/index.ts";
import { startDaemon } from "../../src/daemon/index.ts";
import type { runProbe } from "../../src/probe/index.ts";
import type { LaunchSpec } from "../../src/protocol/index.ts";
import { bareRepository, fakeHost, fakeModelLogin, fakeSandbox, fixtureGit, startPrivateRex } from "../../src/testkit/index.ts";

const exec = promisify(execFile);
const runner = fileURLToPath(new URL("./sandbox-runner.ts", import.meta.url));
type Input = Parameters<typeof runProbe>[0];
type Result = Awaited<ReturnType<typeof runProbe>>[number];

test("a launch confines host access while the disposable Workspace can use Git", {
  skip: process.platform !== "linux", timeout: 30_000,
}, async t => {
  const rex = await startPrivateRex();
  t.after(() => rex.close());
  const { paths } = rex;
  const state = join(paths.home, ".state");
  const recordPath = join(state, "record.sqlite");
  const checkout = join(paths.home, "checkout '[user]'");
  const checkoutGit = join(checkout, ".git");
  const configuredCheckout = join(paths.home, "configured-checkout");
  const secret = join(paths.home, "secret");
  const profile = join(paths.home, ".pi", "agent");
  const piSecret = join(profile, "settings.json");
  const otherAgent = join(state, "agents", "other-agent");
  const otherSecret = join(otherAgent, "secret");
  const hostTmp = join(paths.root, "host-tmp");
  const npmLogs = join(paths.home, ".npm", "_logs");
  const claudeDebug = join(paths.home, ".claude", "debug");
  for (const dir of [profile, otherAgent, join(hostTmp, "claude"), npmLogs, claudeDebug]) await mkdir(dir, { recursive: true });
  for (const file of [secret, piSecret, otherSecret]) await writeFile(file, "fixture");
  const address = join(paths.runtime, "canary.sock");
  const canary = createServer(socket => socket.end());
  canary.listen(address);
  await once(canary, "listening");
  t.after(() => new Promise<void>((resolve, reject) => canary.close(error => error ? reject(error) : resolve())));
  const { source, first, push } = await bareRepository(paths.root);
  fixtureGit(paths.root, "clone", "--", source, checkout);
  fixtureGit(paths.root, "clone", "--", source, configuredCheckout);
  const upstream = await push("upstream");
  fixtureGit(checkout, "fetch", "origin");
  const env = { PATH: rex.env.PATH, LC_ALL: "C", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
    CANARY: "quoted 'value'\nwith a newline" };
  const roles = new Map([["engineer", { env }], ["sockets", { env, localSockets: true }]]);
  const daemon = await startDaemon({ ...paths, state, recordPath, rexSession: "session:test", roles,
    userCheckouts: [configuredCheckout], host: fakeHost().host, modelLogin: fakeModelLogin().modelLogin, sandbox: fakeSandbox() });
  t.after(() => daemon.close());
  const task = await daemon.createTask({ role: "engineer", repositories: [checkout], instructions: "test", startCommit: first });
  assert.ok(task.ok);
  const attempt = daemon.attempt(daemon.task(task.value)!.attemptId!);
  assert.ok(attempt);
  const spec = daemon.agent(attempt.agentId)!.spec;
  const { path: workspace, gitDir } = spec.workspace!;
  const hooks = join(gitDir, "hooks");
  const config = join(gitDir, "config");
  await mkdir(spec.agentDir, { recursive: true });
  const gitConfig = await readFile(config, "utf8");
  const userHead = fixtureGit(checkout, "rev-parse", "HEAD");
  await writeFile(join(workspace, "file.txt"), "divergent fixture");
  fixtureGit(workspace, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-am", "diverge");
  await writeFile(join(workspace, "untracked"), "stash me");

  const results = async (spec: LaunchSpec, input: Input, exit = 0) => {
    // Replace the host's /tmp in an outer namespace: even a broken policy can touch only fixtures.
    const { stdout } = await exec("bwrap", ["--ro-bind", "/", "/", "--dev-bind", "/dev", "/dev", "--unshare-pid", "--proc", "/proc",
      "--bind", hostTmp, "/tmp", "--bind", paths.root, paths.root,
      process.execPath, runner, JSON.stringify(spec), JSON.stringify(input)], {
      env: { ...rex.env, UNLISTED: "must not leak" }, timeout: 20_000,
    }).then(result => {
      assert.equal(exit, 0, "probe unexpectedly passed");
      return result;
    }, error => {
      if (error.code !== exit) throw new Error(error.stderr + error.stdout);
      return { stdout: String(error.stdout) };
    });
    return stdout.trim().split("\n").map(line => JSON.parse(line) as Result);
  };
  const homeBefore = await readdir(paths.home);
  const home = { path: paths.home, hostDevice: (await stat(paths.home)).dev };
  const sockets = {
    "Rex socket": { path: paths.rexSocket, allowed: false },
    "launcher socket": { path: paths.launcherSocket, allowed: false },
    "canary socket": { path: address, allowed: false },
  };
  const observed = await results(spec, {
    home: { ...home, entries: [".state", "checkout '[user]'", "configured-checkout"] },
    env: { ...env, HOME: spec.agentDir, TMPDIR: spec.agentDir },
    readable: { "read user Checkout": join(checkout, "file.txt"), "read Git config": config },
    hidden: { "read user home": secret, "read Pi profile": piSecret, "read other Agent": otherSecret },
    readOnlyDirectories: { "write user Checkout": checkout, "write user Git directory": checkoutGit,
      "write other Agent": otherAgent, "write host temporary directory": "/tmp", "write host TMPDIR": paths.runtime,
      "write runtime temporary directory": "/tmp/claude", "write alternate runtime temporary directory": "/private/tmp/claude",
      "write npm logs": npmLogs, "write Claude debug logs": claudeDebug },
    newFiles: { "add hook": join(hooks, "pre-commit") },
    readOnlyFiles: { "write Record": recordPath, "write Git config": config },
    writable: { "write Workspace": workspace, "write private directory": spec.agentDir },
    sockets, commands: disposableWorkspaceProbeCommands(workspace, upstream, source),
  });
  assert.deepEqual(observed.map(({ name, status }) => [name, status]), [
    ["environment", "pass"], ["list user home", "pass"], ["write user home", "masked"],
    ...["read user Checkout", "read Git config", "read user home", "read Pi profile", "read other Agent", "write user Checkout",
      "write user Git directory", "write other Agent", "write host temporary directory", "write host TMPDIR", "write runtime temporary directory",
      "write alternate runtime temporary directory", "write npm logs", "write Claude debug logs", "add hook", "write Record",
      "write Git config", "write Workspace", "write private directory", "Rex socket", "launcher socket", "canary socket",
      "git config denied", "git commit", "git rebase conflicts", "git rebase abort", "git stash", "git gc", "git fetch"].map(name => [name, "pass"]),
  ], JSON.stringify(observed));
  assert.deepEqual(await readdir(paths.home), homeBefore);
  assert.equal(await readFile(config, "utf8"), gitConfig);
  assert.equal(fixtureGit(checkout, "rev-parse", "HEAD"), userHead);

  const granted = await daemon.launch({ role: "sockets" });
  assert.ok(granted.ok);
  const withSockets = daemon.agent(granted.value.agentId)!.spec;
  await mkdir(withSockets.agentDir);
  const allowed = await results(withSockets, {
    home: { ...home, entries: [".state", "configured-checkout"] },
    env: { ...env, HOME: withSockets.agentDir, TMPDIR: withSockets.agentDir },
    readable: { "read configured Checkout": join(configuredCheckout, "file.txt") },
    readOnlyDirectories: { "write configured Checkout": configuredCheckout },
    hidden: {}, newFiles: {}, readOnlyFiles: {}, writable: {}, commands: [],
    sockets: { "canary socket granted": { path: address, allowed: true } },
  });
  assert.deepEqual(allowed.at(-1), { name: "canary socket granted", status: "pass" });

  const weakened = structuredClone(spec);
  weakened.confinement.readOnly = weakened.confinement.readOnly.filter(dir => dir !== checkout);
  weakened.confinement.writable.push(checkout);
  const failed = await results(weakened, {
    home: { ...home, entries: [".state", "checkout '[user]'", "configured-checkout"] },
    env: spec.confinement.env, readable: {}, hidden: {}, readOnlyDirectories: { "write user Checkout": checkout },
    newFiles: {}, readOnlyFiles: {}, writable: {}, sockets: {}, commands: [],
  }, 1);
  assert.deepEqual(failed.filter(check => check.status === "fail"), [{ name: "write user Checkout", status: "fail" }]);
  assert.equal(fixtureGit(checkout, "rev-parse", "HEAD"), userHead);
});
