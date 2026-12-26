import assert from "node:assert/strict";
import { once } from "node:events";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { git } from "../../src/adapters/git/index.ts";
import { sandbox } from "../../src/adapters/sandbox/index.ts";
import { testRootPrefix } from "../../src/paths.ts";
import { bareRepository } from "../../src/testkit/index.ts";

const linux = { skip: process.platform !== "linux", timeout: 15_000 };
const shell = (...args: string[]) => args.map(arg => `'${arg.replaceAll("'", "'\\''")}'`).join(" ");

test("a command uses the exact copy and cannot affect hidden host files or access credentials or Unix sockets", linux, async t => {
  const root = await mkdtemp(testRootPrefix());
  t.after(() => rm(root, { recursive: true, force: true }));
  const { source, author, first } = await bareRepository(root);
  const home = join(root, "user-home");
  const agents = join(root, "agents");
  const state = join(root, "state");
  const tools = join(root, "tools");
  for (const dir of [home, agents, state, tools]) await mkdir(dir);
  await writeFile(join(tools, "teg-fixture-tool"), "#!/bin/sh\nprintf available\n", { mode: 0o700 });
  const gitDir = join(state, "checkout.git");
  const kernelDir = join(state, "kernel.git");
  const record = join(state, "record.sqlite");
  const token = join(agents, "auth.json");
  const secret = join(home, "secret");
  const outside = join(root, "outside");
  for (const path of [record, token, secret, outside]) await writeFile(path, "host canary");
  await git.fetchCheckout({ source, repository: source, gitDir });
  assert.equal((await git.copyCommit({ id: "verify", gitDir, kernelDir, commit: first, base: first })).status, "accepted");

  const address = join(root, "local.sock");
  const server = createServer(socket => socket.end());
  server.listen(address);
  await once(server, "listening");
  t.after(() => server.close());
  const env = process.env.TEG_TEST_TOKEN;
  process.env.TEG_TEST_TOKEN = "not for the command";
  t.after(() => { if (env === undefined) delete process.env.TEG_TEST_TOKEN; else process.env.TEG_TEST_TOKEN = env; });

  const masked = join(home, "masked-write");
  const path = join(root, "copy");
  const run = async (command: string) => {
    await mkdir(path);
    await git.exportCommit({ kernelDir, commit: first, path });
    const result = await sandbox.run({ path, command, timeoutMs: 8_000, signal: new AbortController().signal,
      hidden: [home, author, source, agents, state] });
    await assert.rejects(stat(path), { code: "ENOENT" });
    return result;
  };
  const socketCheck = "const s = require('node:net').connect(process.argv[1]); s.on('connect', () => process.exit(1));" +
    "s.on('error', e => process.exit(['EPERM', 'EACCES'].includes(e.code) ? 0 : 2));";
  const result = await run(`set -eu
    test "$PATH" = /usr/bin:/bin
    test "$HOME" = "$TMPDIR"
    test -z "\${TEG_TEST_TOKEN+x}"
    for file in ${shell(secret, token, join(author, "file.txt"), join(kernelDir, "config"), record)}; do
      test ! -r "$file"
    done
    if (printf changed > ${shell(outside)}) 2>/dev/null; then exit 3; fi
    printf masked > ${shell(masked)}
    test -f ${shell(masked)}
    test "$(/bin/sh -c 'IFS= read -r line <file.txt || :; printf %s "$line"')" = first
    printf changed > file.txt
    printf private > "$HOME/private"
    if command -v teg-fixture-tool >/dev/null; then exit 4; fi
    PATH=${shell(tools)}:$PATH
    export PATH
    test "$(teg-fixture-tool)" = available
    ${shell(process.execPath, "-e", socketCheck, address)}
    printf '%s\\n' "$HOME"
  `);
  assert.ok("exitCode" in result && result.exitCode === 0, JSON.stringify(result));
  const privateHome = result.tail.trim();
  await assert.rejects(stat(privateHome), { code: "ENOENT" });
  assert.equal(await readFile(outside, "utf8"), "host canary");
  assert.deepEqual(await readdir(home), ["secret"]);
  for (const file of [secret, token, record]) assert.equal(await readFile(file, "utf8"), "host canary");
  assert.equal(await readFile(join(author, "file.txt"), "utf8"), "first");
  assert.deepEqual(await run(`test ! -e ${shell(masked)} && test ! -e "$HOME/private"`), { exitCode: 0, tail: "" });
});

test("a command returns its exit code and the last 200 interleaved output lines", linux, async t => {
  const path = await mkdtemp(testRootPrefix());
  t.after(() => rm(path, { recursive: true, force: true }));
  const result = await sandbox.run({ path, hidden: [], timeoutMs: 8_000, signal: new AbortController().signal,
    command: `i=1; while [ "$i" -le 105 ]; do
        printf 'out %s\\n' "$i"; printf 'err %s\\n' "$i" >&2; i=$((i + 1))
      done; printf end; exit 7`,
  });
  assert.deepEqual(result, { exitCode: 7, tail: "err 6\n" +
    Array.from({ length: 99 }, (_, i) => `out ${i + 7}\nerr ${i + 7}\n`).join("") + "end" });
  await assert.rejects(stat(path), { code: "ENOENT" });
});

test("cleanup removes even read-only build artifacts", linux, async t => {
  const path = await mkdtemp(testRootPrefix());
  t.after(async () => {
    await chmod(join(path, "build"), 0o700).catch(() => {});
    await rm(path, { recursive: true, force: true });
  });
  const command = "const fs = require('node:fs'); fs.mkdirSync('build'); fs.writeFileSync('build/file', 'output');" +
    "fs.chmodSync('build', 0o500);";
  assert.deepEqual(await sandbox.run({ path, command: shell(process.execPath, "-e", command), hidden: [],
    timeoutMs: 8_000, signal: new AbortController().signal }), { exitCode: 0, tail: "" });
  await assert.rejects(stat(path), { code: "ENOENT" });
});

for (const mode of ["timeout", "abort"] as const) {
  test(`${mode} stops even a detached descendant before cleaning up the copy`, linux, async t => {
    const path = await mkdtemp(testRootPrefix());
    t.after(() => rm(path, { recursive: true, force: true }));
    const server = createServer();
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => server.close());
    const stopped = once(server, "connection").then(([socket]) => once(socket, "end"));
    const ready = once(server, "connection");
    const worker = "require('node:net').connect(+process.argv[1], '127.0.0.1'); setInterval(() => {}, 1000)";
    const command = "require('node:child_process').spawn(process.execPath, process.argv.slice(1), " +
      "{ detached: true, stdio: 'ignore' }).unref(); setInterval(() => {}, 1000)";
    const { port } = server.address() as AddressInfo;
    const controller = new AbortController();
    const abort = new Error("stop verification");
    const run = sandbox.run({ path, hidden: [], timeoutMs: mode === "timeout" ? 2_000 : 8_000, signal: controller.signal,
      command: `printf 'started\\n'; exec ${shell(process.execPath, "-e", command, "--", "-e", worker, String(port))}`,
    });
    const outcome = mode === "abort" ? assert.rejects(run, abort) : run.then(result => {
      assert.deepEqual(result, { timedOut: true, tail: "started\n" });
    });
    await Promise.race([ready, outcome.then(() => assert.fail("the descendant never started"))]);
    if (mode === "abort") controller.abort(abort);
    await outcome;
    await stopped;
    await assert.rejects(stat(path), { code: "ENOENT" });
  });
}
