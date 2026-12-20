import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { createConnection } from "node:net";
import { test } from "node:test";
import { programs, testPaths, testRootPrefix } from "../paths.ts";
import { lines, messages, receive } from "../protocol/index.ts";
import { createKernel } from "../kernel/index.ts";
import { openRecord } from "../record/index.ts";
import { fakeClock, fakeHost } from "../testkit/index.ts";
import { startDaemon } from "./index.ts";

const roles = new Map([["engineer", { env: {} }]]);

function options(paths: ReturnType<typeof testPaths>) {
  return { roles, rexSession: "session:test", launcherSocket: paths.launcherSocket,
    state: paths.state, recordPath: paths.record };
}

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

test("daemon startup repeats an unfinished block effect and records the result", { timeout: 5000 }, async () => {
  const root = await mkdtemp(testRootPrefix());
  const paths = testPaths(root);
  try {
    await mkdir(paths.runtime, { mode: 0o700 });
    await mkdir(paths.state, { recursive: true });
    const ids = ["agent-1", "a11a1b37-7cea-4f4a-9a05-de7df8010303", "effect-1"];
    const { host, blocks } = fakeHost();
    const record = openRecord(paths.record);
    try {
      const kernel = createKernel(record, { ...options(paths), agentDirectory: () => paths.piProfile,
        newId: () => ids.shift()!, clock: fakeClock() });
      assert.ok(kernel.launch({ role: "engineer" }).ok);
      // The Host succeeded but the daemon stopped before reporting the result.
      const effect = record.pendingEffects()[0];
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
    const retried: string[] = [];
    const daemon = await startDaemon({ ...options(paths), host: { async createBlock(request) {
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
