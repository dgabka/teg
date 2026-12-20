import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { startDaemon } from "../../src/daemon/index.ts";
import { createKernel } from "../../src/kernel/index.ts";
import { agentDirectory, agentsDirectory, programs, repositoryPaths } from "../../src/paths.ts";
import { openRecord } from "../../src/record/index.ts";
import { fakeClock, passStartupProbe, startPrivateRex } from "../../src/testkit/index.ts";

const linux = process.platform !== "linux" && "Local socket confinement requires Linux";

test("the kernel launches sandboxed Pi in a detached Rex block and the Agent becomes idle", {
  timeout: 20_000, skip: linux,
}, async t => {
  const rex = await startPrivateRex();
  t.after(() => rex.close());
  const { paths } = rex;
  const rexSession = await rex.createSession("teg-test");
  const extension = fileURLToPath(new URL("./agent-sandbox.ts", import.meta.url));
  const roles = new Map([["engineer", { env: {
    PATH: `${paths.piProfile}:${rex.env.PATH}`, TERM: "xterm-256color", PI_OFFLINE: "1", PI_TELEMETRY: "0",
    TEG_TEST_EXTENSION: extension, TEG_TEST_REX_SOCKET: paths.rexSocket, TEG_TEST_OUTSIDE_DIR: paths.runtime,
  } }]]);
  // Add a test extension to real Pi without changing the launcher's production extension list.
  await writeFile(join(paths.piProfile, "pi"), `#!/bin/sh
exec "$(PATH=\${PATH#*:} command -v pi)" "$@" -e "$TEG_TEST_EXTENSION"
`, { mode: 0o700 });
  const daemon = await startDaemon({ ...paths, recordPath: paths.record, rexSession, roles, host: {
    async createBlock(request) {
      const redirected = { ...request, command: ["sh", "-c",
        'log=$1; shift; export TEG_TEST_UNLISTED=canary; exec "$@" 2>"$log"', "sh", paths.agentLog, ...request.command] };
      const block = await rex.host.createBlock(redirected);
      assert.equal(await rex.host.createBlock(redirected), block);
      return block;
    },
  } });
  try {
    assert.deepEqual(daemon.sandboxProbe()?.result?.failures, []);
    const launch = await daemon.launch({ role: "engineer" });
    assert.ok(launch.ok);
    const { agentId, launchNumber } = launch.value;
    const ack = `Teg: kernel acknowledged ${agentId} launch ${launchNumber}`;
    let log = "";
    for (let attempt = 0; attempt < 160; attempt++) {
      log = await readFile(paths.agentLog, "utf8").catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        return "";
      });
      if (log.includes(ack) && log.includes("Sandbox check: unlisted environment ")) break;
      await delay(50);
    }
    const agent = daemon.agent(agentId)!;
    assert.equal(agent.state, "idle", log);
    const [block, ...extra] = await rex.listBlocks(rexSession);
    assert.deepEqual(extra, []);
    assert.equal(block.block_id, agent.blockId);
    assert.equal(block.placement, "detached");
    assert.equal(block.window_id ?? null, null);
    assert.ok(log.split("\n").includes(ack), log);
    assert.match(log, /^Sandbox check: Rex socket (EPERM|EACCES|EAFNOSUPPORT)$/m);
    assert.match(log, /^Sandbox check: outside write (EROFS|EPERM|EACCES)$/m);
    assert.match(log, /^Sandbox check: unlisted environment absent$/m);
    assert.equal(await readFile(join(agent.spec.agentDir, "canary"), "utf8"), "written by Pi");
  } finally {
    await daemon.close();
  }
});

test("a stale launcher exits without starting Pi or creating its Conversation directory", {
  timeout: 10_000,
}, async t => {
  const rex = await startPrivateRex();
  t.after(() => rex.close());
  const { paths } = rex;
  const rexSession = await rex.createSession("teg-test");
  await writeFile(join(paths.piProfile, "pi"), '#!/bin/sh\n: > "$HOME/pi-started"\n', { mode: 0o700 });
  const roles = new Map([["engineer", { env: { PATH: `${paths.piProfile}:${rex.env.PATH}` } }]]);
  const ids = ["probe-1", "agent-1", "a11a1b37-7cea-4f4a-9a05-de7df8010303", "effect-1", "effect-2"];
  // Seed the Record with the newest launch but no connected process to mask a stale-launch check.
  await mkdir(paths.state, { recursive: true });
  const record = openRecord(paths.record);
  let agentDir: string;
  try {
    const kernel = createKernel(record, { roles, rexSession, clock: fakeClock(), newId: () => ids.shift()!,
      home: paths.home, agentsDirectory: agentsDirectory(paths.state),
      agentDirectory: id => agentDirectory(paths.state, id),
      workspaceDirectory: (repo, agent) => repositoryPaths(paths.state, repo).workspace(agent) });
    passStartupProbe(kernel);
    assert.ok(kernel.launch({ role: "engineer" }).ok);
    assert.ok(kernel.blockCreated("effect-1", "block:first").ok);
    assert.ok(kernel.launch({ agentId: "agent-1" }).ok);
    assert.ok(kernel.blockCreated("effect-2", "block:latest").ok);
    agentDir = record.agent("agent-1")!.spec.agentDir;
  } finally { record.close(); }
  const daemon = await startDaemon({ ...paths, recordPath: paths.record, roles, rexSession, host: rex.host });
  try {
    await assert.rejects(promisify(execFile)(process.execPath, [programs.launcher, paths.launcherSocket, "agent-1", "1"],
      { env: rex.env, cwd: paths.home, timeout: 5000 }), { code: 1, stderr: /Launch rejected: launch-mismatch/ });
    await assert.rejects(stat(join(agentDir, "pi-started")), { code: "ENOENT" });
    await assert.rejects(stat(agentDir), { code: "ENOENT" });
    assert.deepEqual(await rex.listBlocks(rexSession), []);
  } finally { await daemon.close(); }
});
