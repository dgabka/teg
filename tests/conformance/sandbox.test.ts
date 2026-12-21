import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { promisify } from "node:util";
import { sandbox } from "../../src/adapters/sandbox/index.ts";
import { startDaemon } from "../../src/daemon/index.ts";
import type { runProbe } from "../../src/probe/index.ts";
import type { LaunchSpec } from "../../src/protocol/index.ts";
import {
  expectedProbeChecks, fakeHost, fakeModelLogin, fakeSandbox, fixtureGit, sandboxProbeFixture, startPrivateRex,
} from "../../src/testkit/index.ts";

const exec = promisify(execFile);
const runner = fileURLToPath(new URL("./sandbox-runner.ts", import.meta.url));
type Input = Parameters<typeof runProbe>[0];
type Result = Awaited<ReturnType<typeof runProbe>>[number];

for (const missing of [true, false]) {
  test(`startup refuses launch when the Rex socket check is ${missing ? "omitted" : "failed"}`, {
    skip: process.platform !== "linux", timeout: 20_000,
  }, async t => {
    const rex = await startPrivateRex();
    t.after(() => rex.close());
    const { paths } = rex;
    const { host, blocks } = fakeHost();
    const daemon = await startDaemon({ ...paths, recordPath: paths.record, host,
      roles: new Map([["engineer", { env: {} }]]), modelLogin: fakeModelLogin().modelLogin,
      sandbox: { ...sandbox, probe(spec, argv, expected) {
        const input: Input = JSON.parse(argv[2]);
        assert.deepEqual(input.sockets["Rex socket"], { path: paths.rexSocket, allowed: false });
        if (missing) delete input.sockets["Rex socket"];
        else input.sockets["Rex socket"].allowed = true;
        return sandbox.probe(spec, [argv[0], argv[1], JSON.stringify(input)], expected);
      } },
    });
    try {
      assert.deepEqual(daemon.sandboxProbe()?.result?.failures, [missing ? "missing probe check: Rex socket" : "Rex socket"]);
      assert.deepEqual(await daemon.launch({ role: "engineer" }), { ok: false, reason: "sandbox-probe-failed" });
      assert.equal(blocks.size, 0);
    } finally { await daemon.close(); }
  });
}

test("a launch confines host access while the disposable Workspace can use Git", {
  skip: process.platform !== "linux", timeout: 30_000,
}, async t => {
  const rex = await startPrivateRex();
  t.after(() => rex.close());
  const p = await sandboxProbeFixture(t, rex);
  const { paths } = rex;
  const { state, recordPath, checkout, configuredCheckout, first, env } = p;
  const roles = new Map([["engineer", { env }], ["sockets", { env, localSockets: true }]]);
  const daemon = await startDaemon({ ...paths, state, recordPath, roles,
    piProfile: paths.piProfile, userCheckouts: [configuredCheckout], host: fakeHost().host,
    modelLogin: fakeModelLogin().modelLogin, sandbox: fakeSandbox() });
  t.after(() => daemon.close());
  const task = await daemon.createGoal({ title: "Test the sandbox", role: "engineer", instructions: "test",
    repository: { address: checkout, startCommit: first, branch: "probe-result" } });
  assert.ok(task.ok);
  const attempt = daemon.attempt(daemon.task(task.value.taskId)!.attemptId!);
  assert.ok(attempt);
  const spec = daemon.agent(attempt.agentId)!.spec;
  const config = join(spec.workspace!.gitDir, "config");
  const gitConfig = await readFile(config, "utf8");
  const userHead = fixtureGit(checkout, "rev-parse", "HEAD");
  await p.prepare(spec);

  const results = async (spec: LaunchSpec, input: Input, exit = 0) => {
    const [bwrap, ...args] = p.outer;
    const { stdout } = await exec(bwrap, [...args, process.execPath, runner, JSON.stringify(spec), JSON.stringify(input)], {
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
  const observed = await results(spec, p.input(spec, { ...env, HOME: spec.agentDir, TMPDIR: spec.agentDir }));
  assert.deepEqual(observed.map(({ name, status }) => [name, status]), expectedProbeChecks, JSON.stringify(observed));
  assert.deepEqual(await readdir(paths.home), homeBefore);
  assert.equal(await readFile(config, "utf8"), gitConfig);
  assert.equal(fixtureGit(checkout, "rev-parse", "HEAD"), userHead);

  const granted = await daemon.launch({ role: "sockets" });
  assert.ok(granted.ok);
  const withSockets = daemon.agent(granted.value.agentId)!.spec;
  await mkdir(withSockets.agentDir);
  const allowed = await results(withSockets, {
    home: { ...p.home, entries: [".state", "configured-checkout"] },
    env: { ...env, HOME: withSockets.agentDir, TMPDIR: withSockets.agentDir },
    readable: { "read configured Checkout": join(configuredCheckout, "file.txt") },
    readOnlyDirectories: { "write configured Checkout": configuredCheckout },
    hidden: {}, newFiles: {}, readOnlyFiles: {}, writable: {}, commands: [],
    sockets: {
      "canary socket granted": { path: p.address, allowed: true },
      "user socket with grant": { path: paths.userSocket, allowed: true },
    },
  });
  assert.deepEqual(allowed.slice(-2), [
    { name: "canary socket granted", status: "pass" }, { name: "user socket with grant", status: "pass" },
  ]);

  const weakened = structuredClone(spec);
  weakened.confinement.readOnly = weakened.confinement.readOnly.filter(dir => dir !== checkout);
  weakened.confinement.writable.push(checkout, p.kernelDir);
  const failed = await results(weakened, {
    home: { ...p.home, entries: p.entries },
    env: spec.confinement.env, readable: {}, hidden: {}, readOnlyDirectories: {
      "write user Checkout": checkout, "write kernel repository": p.kernelDir,
    },
    newFiles: {}, readOnlyFiles: {}, writable: {}, sockets: {}, commands: [],
  }, 1);
  assert.deepEqual(failed.filter(check => check.status === "fail"), [
    { name: "write user Checkout", status: "fail" }, { name: "write kernel repository", status: "fail" },
  ]);
  assert.equal(fixtureGit(checkout, "rev-parse", "HEAD"), userHead);
});
