import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { cp, mkdir, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { repositoryPaths, tegPaths } from "../../src/paths.ts";
import { openRecord } from "../../src/record/index.ts";
import { bareRepository, fixtureGit, startPrivateRex, startScriptedModel } from "../../src/testkit/index.ts";

const exec = promisify(execFile);
const linux = process.platform !== "linux" && "Local socket confinement requires Linux";
const instructions = "Update file.txt and report the resulting commit.";

async function withKernel<T>(cwd: string, env: NodeJS.ProcessEnv, argv: string[], run: () => Promise<T>) {
  const kernel = spawn(process.execPath, argv, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
  const exited = once(kernel, "exit");
  let diagnostics = "";
  kernel.stderr.on("data", chunk => { diagnostics += chunk; });
  try {
    const ready = once(kernel.stdout, "data");
    const result = await Promise.race([ready.then(([output]) => String(output)), exited.then(() => diagnostics)]);
    assert.match(result, /Teg kernel listening/);
    return await run();
  } finally {
    kernel.kill("SIGTERM");
    const [code, signal] = await exited;
    assert.deepEqual([code, signal], [0, null], diagnostics);
  }
}

async function scratch(t: TestContext) {
  const rex = await startPrivateRex();
  t.after(() => rex.close());
  const { launcherSocket, userSocket } = rex.paths;
  const paths = { ...rex.paths, ...tegPaths(rex.paths.home), launcherSocket, userSocket };
  const checkout = join(paths.home, "repos", "teg");
  const installation = fileURLToPath(new URL("../../", import.meta.url));
  for (const artifact of ["src", "node_modules", "package.json"]) {
    await cp(join(installation, artifact), join(checkout, artifact), { recursive: true });
  }
  const daemonEntry = join(checkout, "src/daemon/index.ts");
  const { source, first } = await bareRepository(paths.root);
  await mkdir(paths.config, { recursive: true });
  await writeFile(join(paths.config, "engineer.md"), "Work only in the Workspace and report your outcome.");
  await writeFile(paths.configFile, JSON.stringify({ checkouts: [], roles: [{
    name: "lead", kind: "chief", instructions: "engineer.md",
    model: { provider: "openai-codex", id: "gpt-6.2-sol", thinking: "low" },
  }, {
    name: "engineer", kind: "specialist", instructions: "engineer.md",
    model: { provider: "openai-codex", id: "gpt-6.2-sol", thinking: "low" },
  }] }));
  const env = { ...rex.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
  const cli = async (...args: string[]) => (await exec(process.execPath, [join(checkout, "src/cli/index.ts"), ...args], {
    cwd: paths.root, env, timeout: 5000,
  })).stdout;
  return { rex, paths, env, checkout, daemonEntry, source, first, cli, async submit() {
    const taskId = /^Task (\S+) created$/m.exec(await cli("dev-create-task", "engineer", "./source.git", first, "fix/file", instructions))?.[1];
    assert.ok(taskId, "the CLI must return the new Task ID");
    return taskId;
  } };
}

test("a development Task runs in a hidden, sandboxed Pi and appears in status at the accepted commit", {
  timeout: 25_000, skip: linux,
}, async t => {
  const { rex, paths, env, checkout, source, first, cli, submit } = await scratch(t);
  const runner = join(checkout, "tests/scenarios/m1-kernel.ts");
  await cp(fileURLToPath(new URL("./m1-kernel.ts", import.meta.url)), runner);
  const canary = join(paths.home, "private.txt");
  const checkoutCanary = join(checkout, "unrelated.txt");
  const extension = JSON.stringify(join(checkout, "src/extension/index.ts"));
  for (const file of [canary, checkoutCanary]) await writeFile(file, "not available to Pi");
  const git = (await exec("sh", ["-c", "command -v git"], { env: rex.env })).stdout.trim();
  let commit: string | undefined;
  let toolOutput: string | undefined;
  const endpoint = await startScriptedModel([{ tool: "bash", args: {
    command: `set -e; test ! -r ${JSON.stringify(canary)}; test ! -r ${JSON.stringify(checkoutCanary)}; ` +
      `test -r ${extension}; if ( : >> ${extension} ); then exit 1; fi; printf 'updated\n' >file.txt; ` +
      `"${git}" add file.txt; "${git}" -c user.name=Teg -c user.email=teg@example.invalid commit -m 'Update file'; ` +
      `"${git}" rev-parse HEAD`,
  } }, body => {
    const { input } = JSON.parse(body);
    const result = input.find((item: { type: string }) => item.type === "function_call_output");
    const userText = input.filter((item: { role?: string }) => item.role === "user")
      .flatMap((item: { content: { text?: string }[] }) => item.content.map(part => part.text)).join("\n");
    const attemptId = /^Attempt: (\S+)$/m.exec(userText)?.[1];
    toolOutput = result?.output;
    const sha = toolOutput?.trim().split("\n").at(-1);
    if (!attemptId || !/^[a-f0-9]{40}$/.test(sha ?? "")) throw new Error("Missing Workspace commit or Task attempt");
    commit = sha;
    return { tool: "report_task_outcome", args: { attemptId, result: "done", summary: "Updated file.txt", commit } };
  }, "Reported the commit."]);
  t.after(() => endpoint.close());
  const { taskId, blocks } = await withKernel(checkout, env, [runner, paths.rexSocket, endpoint.url], async () => {
    assert.deepEqual((await rex.listSessions()).map(session => session.label), ["teg"]);
    const taskId = await submit();
    const deadline = Date.now() + 10_000;
    let status: string;
    for (;;) {
      status = await cli("status");
      if (status.includes(`${taskId}: done`)) break;
      assert.ok(Date.now() < deadline, `${status}\nModel requests: ${endpoint.requests.length}\n${toolOutput ?? "No tool output"}`);
      await delay(50);
    }
    assert.match(status, /Startup probe: passed/);
    assert.ok(commit);
    assert.ok(status.includes(`Result commit: ${commit}`), status);
    const [session, ...extra] = await rex.listSessions();
    assert.equal(session.label, "teg");
    assert.deepEqual(extra, []);
    return { taskId, blocks: await rex.listBlocks(session.session_id) };
  });
  const record = openRecord(paths.record);
  try {
    const attempt = record.attempt(record.task(taskId)!.attemptId!)!;
    const agent = record.agent(attempt.agentId)!;
    const chief = record.agentStatuses().find(agent => agent.roleKind === "chief")!;
    assert.equal(blocks.length, 2);
    assert.equal(blocks.find(block => block.block_id === record.agent(chief.agentId)!.blockId)?.placement, "placed");
    assert.equal(blocks.find(block => block.block_id === agent.blockId)?.placement, "detached");
    assert.ok(endpoint.requests[0]?.body.includes(instructions));
    assert.ok(endpoint.requests[0].body.includes(taskId));
    assert.ok(commit);
    assert.notEqual(commit, first);
    assert.equal(fixtureGit(agent.spec.workspace!.path, "rev-parse", "HEAD"), commit);
    assert.equal(attempt.reported?.commit, commit);
    assert.equal(fixtureGit(repositoryPaths(paths.state, source).kernelDir, "show", `${commit}:file.txt`), "updated");
  } finally { record.close(); }
});

test("a failed foreground startup probe leaves the development Task unassigned and explains why", {
  timeout: 25_000, skip: linux,
}, async t => {
  const { rex, paths, env, checkout, daemonEntry, cli, submit } = await scratch(t);
  const bin = join(paths.root, "bin");
  await mkdir(bin);
  // Fail the real sandbox invocation without modifying the developer's dependencies.
  await writeFile(join(bin, "bwrap"), "#!/bin/sh\nexit 2\n", { mode: 0o700 });
  await withKernel(checkout, { ...env, PATH: `${bin}${delimiter}${env.PATH}` },
    [daemonEntry, "--rex-socket", paths.rexSocket], async () => {
      const taskId = await submit();
      const deadline = Date.now() + 5000;
      let status = await cli("status");
      while (status.includes(`${taskId}: pending`) && Date.now() < deadline) {
        await delay(50);
        status = await cli("status");
      }
      assert.match(status, new RegExp(`${taskId}: ready \\| Role: engineer \\| Agent: — \\| Attempt: —`));
      assert.match(status, /Startup probe: failed/);
      assert.match(status, /^- probe crashed or could not start$/m);
    });
  assert.deepEqual(await rex.listSessions(), []);
});
