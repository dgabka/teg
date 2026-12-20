import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, realpath, rm, stat } from "node:fs/promises";
import { createConnection } from "node:net";
import { test } from "node:test";
import { piModelLogin } from "../adapters/model-login/index.ts";
import { agentsDirectory, programs, repositoryPaths, testPaths, testRootPrefix } from "../paths.ts";
import { encode, lines, messages, receive, version } from "../protocol/index.ts";
import { createKernel } from "../kernel/index.ts";
import { openRecord } from "../record/index.ts";
import { bareRepository, fakeClock, fakeHost, fakeModelLogin, fakeSandbox, fixtureGit, passStartupProbe } from "../testkit/index.ts";
import { startDaemon } from "./index.ts";

const roles = new Map([["engineer", { env: {} }]]);

function options(paths: ReturnType<typeof testPaths>) {
  return { roles, rexSession: "session:test", launcherSocket: paths.launcherSocket,
    state: paths.state, recordPath: paths.record, home: paths.home, agentsDirectory: agentsDirectory(paths.state),
    modelLogin: fakeModelLogin().modelLogin, sandbox: fakeSandbox() };
}

test("a failed model login refuses launch and records the error without creating a block", async t => {
  const root = await mkdtemp(testRootPrefix());
  t.after(() => rm(root, { recursive: true, force: true }));
  const paths = testPaths(root);
  await mkdir(paths.runtime);
  await mkdir(paths.piProfile);
  const { host, blocks } = fakeHost();
  const daemon = await startDaemon({ ...options(paths), host, piProfile: paths.piProfile,
    modelLogin: piModelLogin(paths.piProfile, { HOME: paths.home, PATH: process.env.PATH }) });
  try {
    assert.deepEqual(await daemon.launch({ role: "engineer" }), { ok: false, reason: "model-login-failed" });
    assert.equal(blocks.size, 0);
    const record = openRecord(paths.record);
    try {
      assert.deepEqual(record.events().at(-1)?.kind, "model-token-failed");
      assert.match(JSON.stringify(record.events().at(-1)), /print-bearer-token failed \(1\)/);
    } finally { record.close(); }
  } finally { await daemon.close(); }
});

test("two running Agents due before expiry share one renewal command", async t => {
  const root = await mkdtemp(testRootPrefix());
  t.after(() => rm(root, { recursive: true, force: true }));
  const paths = testPaths(root);
  await mkdir(paths.runtime);
  const clock = fakeClock();
  const { modelLogin, requests } = fakeModelLogin(async () => ({ expires: clock.now() + 600_000 }));
  const daemon = await startDaemon({ ...options(paths), clock, modelLogin, host: fakeHost().host });
  try {
    const agents = [];
    for (let i = 0; i < 2; i++) {
      const launch = await daemon.launch({ role: "engineer" });
      assert.ok(launch.ok);
      agents.push(launch.value.agentId);
      const launcher = createConnection(paths.launcherSocket);
      const reader = lines(launcher);
      launcher.write(encode({ ...launch.value, kind: "launch-request", version }));
      await receive(messages.launchSpec, reader);
      launcher.write(encode({ ...launch.value, kind: "hello", version }));
      await receive(messages.helloReply, reader);
    }
    clock.advance(239_999);
    await daemon.renewModelTokens();
    assert.equal(requests.length, 2);
    clock.advance(1);
    await Promise.all([daemon.renewModelTokens(), daemon.renewModelTokens()]);
    assert.deepEqual(requests.slice(2), [{ provider: "openai-codex", minimumValidityMs: 420_000,
      agentDirs: agents.map(agent => daemon.agent(agent)!.spec.agentDir) }]);
    assert.deepEqual(agents.map(agent => daemon.agent(agent)?.modelExpires), [840_000, 840_000]);
  } finally { await daemon.close(); }
});

test("the daemon sends a Task to the already connected idle Specialist", { timeout: 5000 }, async t => {
  const root = await mkdtemp(testRootPrefix());
  t.after(() => rm(root, { recursive: true, force: true }));
  const paths = testPaths(root);
  await mkdir(paths.runtime);
  const { host, blocks } = fakeHost();
  const daemon = await startDaemon({ ...options(paths), host });
  try {
    const launch = await daemon.launch({ role: "engineer" });
    assert.ok(launch.ok);
    const launcher = createConnection(paths.launcherSocket);
    const reader = lines(launcher);
    launcher.write(encode({ ...launch.value, kind: "launch-request", version }));
    await receive(messages.launchSpec, reader);
    launcher.write(encode({ ...launch.value, kind: "hello", version }));
    await receive(messages.helloReply, reader);
    const delivery = receive(messages.taskMessage, reader).then(message => {
      launcher.write(encode({ version, kind: "message-ack", id: message.id }));
      // A subsequent invalid ID is rejected after the valid acknowledgement has been processed.
      launcher.write(encode({ version, kind: "message-ack", id: "unknown" }));
      return message;
    });
    const task = await daemon.createTask({ role: "engineer", instructions: "Make a plan" });
    assert.ok(task.ok);
    const message = await delivery;
    assert.equal(message.taskId, task.value);
    assert.equal(message.instructions, "Make a plan");
    assert.equal(blocks.size, 1);
    assert.equal(daemon.attempt(message.attemptId)?.agentId, launch.value.agentId);
    assert.equal((await receive(messages.rejection, reader)).reason, "invalid-message");
    const record = openRecord(paths.record);
    try { assert.notEqual(record.message(message.id)?.acknowledgedAt ?? null, null); }
    finally { record.close(); }
  } finally { await daemon.close(); }
});

test("the launcher socket rejects malformed messages and a hello for another launch", { timeout: 5000 }, async () => {
  const root = await mkdtemp(testRootPrefix());
  const paths = testPaths(root);
  const { launcherSocket } = paths;
  try {
    await mkdir(paths.runtime, { mode: 0o700 });
    const daemon = await startDaemon({ ...options(paths), host: fakeHost().host });
    try {
      await assert.rejects(startDaemon({ ...options(paths), host: fakeHost().host }), { code: "EADDRINUSE" });
      const launch = await daemon.launch({ role: "engineer" });
      assert.ok(launch.ok);
      const { agentId } = launch.value;
      const malformed = createConnection(launcherSocket);
      malformed.write("{\n");
      assert.deepEqual(await receive(messages.rejection, lines(malformed)), {
        version: 1, kind: "reject", reason: "invalid-message",
      });

      const mismatch = createConnection(launcherSocket);
      const reader = lines(mismatch);
      mismatch.write(`${JSON.stringify({ version: 1, kind: "launch-request", ...launch.value })}\n`);
      await receive(messages.launchSpec, reader);
      assert.deepEqual(await daemon.launch({ agentId }), { ok: false, reason: "launch-mismatch" });
      assert.equal(daemon.agent(agentId)?.launchNumber, launch.value.launchNumber);
      mismatch.write(`${JSON.stringify({ version: 1, kind: "hello", agentId, launchNumber: 2 })}\n`);
      assert.deepEqual(await receive(messages.rejection, reader), {
        version: 1, kind: "reject", reason: "launch-mismatch",
      });
      assert.equal(daemon.agent(agentId)?.state, "starting");
    } finally {
      await daemon.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

for (const [failure, probe] of [
  ["could not start", async () => { throw new Error("probe executable unavailable"); }],
  ["crashed", async () => ["probe crashed or could not start"]],
  ["timed out", async () => ["probe timed out"]],
] as const) {
  test(`a probe that ${failure} prevents all launches`, { timeout: 5000 }, async () => {
    const root = await mkdtemp(testRootPrefix());
    const paths = testPaths(root);
    try {
      await mkdir(paths.runtime);
      const { host, blocks } = fakeHost();
      const daemon = await startDaemon({ ...options(paths), host, sandbox: fakeSandbox(probe) });
      try {
        assert.deepEqual(await daemon.launch({ role: "engineer" }), { ok: false, reason: "sandbox-probe-failed" });
        assert.equal(blocks.size, 0);
        assert.match(daemon.sandboxProbe()?.result?.failures[0] ?? "", new RegExp(failure));
      } finally { await daemon.close(); }
    } finally { await rm(root, { recursive: true, force: true }); }
  });
}

test("a recorded Workspace request survives a crash before Git runs and is fulfilled before launch", { timeout: 5000 }, async t => {
  const root = await realpath(await mkdtemp(testRootPrefix()));
  t.after(() => rm(root, { recursive: true, force: true }));
  const paths = testPaths(root);
  await mkdir(paths.runtime, { mode: 0o700 });
  const { host } = fakeHost();
  const { source, first } = await bareRepository(root);
  const { gitDir, workspace } = repositoryPaths(paths.state, source);
  const daemon = await startDaemon({ ...options(paths), host, sandbox: fakeSandbox(async () => ["test probe failure"]) });
  const task = await daemon.createTask({ role: "engineer", repositories: [source], instructions: "edit", startCommit: first });
  await daemon.close();
  assert.ok(task.ok);

  const ids = ["probe-1", "agent-1", "a11a1b37-7cea-4f4a-9a05-de7df8010303", "workspace-1", "attempt-1", "message-1"];
  const record = openRecord(paths.record);
  try {
    const kernel = createKernel(record, { ...options(paths), agentDirectory: () => paths.piProfile,
      workspaceDirectory: (repo, agent) => repositoryPaths(paths.state, repo).workspace(agent),
      newId: () => ids.shift()!, clock: fakeClock() });
    passStartupProbe(kernel);
    assert.ok(kernel.dispatch(task.value, []).ok);
  } finally { record.close(); }
  await assert.rejects(stat(workspace("agent-1")), { code: "ENOENT" });

  const restarted = await startDaemon({ ...options(paths), host: { async createBlock(request) {
    assert.equal(fixtureGit(workspace("agent-1"), "rev-parse", "HEAD"), first);
    assert.equal(fixtureGit(workspace("agent-1"), "branch", "--show-current"), `teg/${task.value}/agent-1`);
    const observed = openRecord(paths.record);
    try { assert.equal(observed.workspace("agent-1", source)?.path, workspace("agent-1")); }
    finally { observed.close(); }
    return host.createBlock(request);
  } } });
  try {
    const agent = restarted.agent("agent-1");
    assert.ok(agent?.blockId);
    assert.deepEqual(agent.spec.workspace, { path: workspace("agent-1"), gitDir });
  } finally { await restarted.close(); }
});

test("daemon startup replays an unfinished block only after the current probe passes", { timeout: 5000 }, async () => {
  const root = await mkdtemp(testRootPrefix());
  const paths = testPaths(root);
  try {
    await mkdir(paths.runtime, { mode: 0o700 });
    await mkdir(paths.state, { recursive: true });
    const ids = ["probe-1", "agent-1", "a11a1b37-7cea-4f4a-9a05-de7df8010303", "effect-1"];
    const { host, blocks } = fakeHost();
    const record = openRecord(paths.record);
    try {
      const kernel = createKernel(record, { ...options(paths), agentDirectory: () => paths.piProfile,
        workspaceDirectory: (repo, agent) => repositoryPaths(paths.state, repo).workspace(agent),
        newId: () => ids.shift()!, clock: fakeClock() });
      passStartupProbe(kernel);
      assert.ok(kernel.launch({ role: "engineer" }).ok);
      assert.ok(kernel.modelTokenFinished("effect-1", { expires: Date.now() + 3_600_000 }).ok);
      // The Host succeeded but the daemon stopped before reporting the result.
      const effect = record.pendingEffects()[0];
      assert.equal(effect.kind, "create-block");
      await host.createBlock({ id: effect.id, sessionId: effect.sessionId,
        command: [process.execPath, programs.launcher, paths.launcherSocket, "agent-1", "1"] });
      assert.equal(record.agent("agent-1")?.blockId, null);
    } finally {
      record.close();
    }
    // A daemon process can exit without Node unlinking its listening socket.
    execFileSync(process.execPath, ["--input-type=module", "-e",
      'import { createServer } from "node:net"; createServer().listen(process.argv[1], () => process.exit())',
      paths.launcherSocket]);
    const failing = await startDaemon({ ...options(paths), sandbox: fakeSandbox(async () => ["write user Checkout"]),
      host: { async createBlock() { assert.fail("failed probe allowed replay"); } } });
    try {
      assert.deepEqual(await failing.launch({ role: "engineer" }), { ok: false, reason: "sandbox-probe-failed" });
      const launcher = createConnection(paths.launcherSocket);
      launcher.write('{"version":1,"kind":"launch-request","agentId":"agent-1","launchNumber":1}\n');
      assert.deepEqual(await receive(messages.rejection, lines(launcher)), {
        version: 1, kind: "reject", reason: "sandbox-probe-failed",
      });
      assert.equal(failing.agent("agent-1")?.blockId, null);
      assert.deepEqual(failing.sandboxProbe()?.result, { runtimeVersion: "test-runtime", failures: ["write user Checkout"] });
    } finally { await failing.close(); }

    const retried: string[] = [];
    const clock = fakeClock(Date.now() + 7_200_000);
    const { modelLogin, requests } = fakeModelLogin(async () => ({ expires: clock.now() + 3_600_000 }));
    const daemon = await startDaemon({ ...options(paths), modelLogin, clock, host: { async createBlock(request) {
      assert.equal(requests.length, 1, "expired credentials must be reissued before replaying block creation");
      retried.push(request.id);
      assert.deepEqual(request.command.slice(-3), [paths.launcherSocket, "agent-1", "1"]);
      return host.createBlock(request);
    } } });
    try {
      assert.deepEqual(retried, ["effect-1"]);
      assert.equal(blocks.size, 1);
      assert.equal(daemon.agent("agent-1")?.blockId, "block:effect-1");
    } finally {
      await daemon.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
