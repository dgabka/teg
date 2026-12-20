import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { startDaemon } from "../../src/daemon/index.ts";
import { programs, repositoryPaths } from "../../src/paths.ts";
import { bareRepository, fakeModelLogin, fixtureGit, startPrivateRex, startScriptedModel } from "../../src/testkit/index.ts";

const exec = promisify(execFile);
const linux = process.platform !== "linux" && "Local socket confinement requires Linux";
const instructions = "Update file.txt and report the resulting commit.";

async function scratch(t: TestContext) {
  const rex = await startPrivateRex();
  t.after(() => rex.close());
  const { paths } = rex;
  const { source, first } = await bareRepository(paths.root);
  await mkdir(paths.config, { recursive: true });
  await writeFile(join(paths.config, "engineer.md"), "Work only in the Workspace and report your outcome.");
  await writeFile(paths.configFile, JSON.stringify({ checkouts: [], roles: [{
    name: "engineer", kind: "specialist", instructions: "engineer.md",
    model: { provider: "openai-codex", id: "gpt-6.2-sol", thinking: "low" },
  }] }));
  const env = { ...rex.env, HOME: paths.root, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
  const cli = async (...args: string[]) => (await exec(process.execPath, [programs.cli, ...args], {
    cwd: paths.root, env, timeout: 5000,
  })).stdout;
  return { rex, paths, env, source, first, cli, async submit() {
    const taskId = /^Task (\S+) created\n$/.exec(await cli("dev-create-task", "engineer", "./source.git", first, instructions))?.[1];
    assert.ok(taskId, "the CLI must return the new Task ID");
    return taskId;
  } };
}

test("a development Task runs in a hidden, sandboxed Pi and appears in status at the accepted commit", {
  timeout: 25_000, skip: linux,
}, async t => {
  const { rex, paths, source, first, cli, submit } = await scratch(t);
  const canary = join(paths.home, "private.txt");
  await writeFile(canary, "not available to Pi");
  const git = (await exec("sh", ["-c", "command -v git"], { env: rex.env })).stdout.trim();
  let commit: string | undefined;
  let toolOutput: string | undefined;
  const endpoint = await startScriptedModel([{ tool: "bash", args: {
    command: `set -e; test ! -r ${JSON.stringify(canary)}; printf 'updated\n' >file.txt; ` +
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
  const { modelLogin } = fakeModelLogin(async ({ agentDirs }) => {
    // The local Codex fixture uses an unsigned placeholder, not a real login.
    const claim = Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "fixture" } })).toString("base64url");
    const expires = Date.now() + 3_600_000;
    for (const dir of agentDirs) {
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "auth.json"), JSON.stringify({ "openai-codex": {
        type: "oauth", access: `fixture.${claim}.test`, refresh: "not-issued-by-teg", expires,
      } }), { mode: 0o600 });
      await writeFile(join(dir, "models.json"), JSON.stringify({ providers: { "openai-codex": { baseUrl: endpoint.url } } }));
      await writeFile(join(dir, "settings.json"), JSON.stringify({ transport: "sse", cacheWarming: "off" }));
    }
    return { expires };
  });
  const daemon = await startDaemon({ ...paths, recordPath: paths.record, host: rex.host, modelLogin });
  try {
    assert.deepEqual(await rex.listSessions(), []);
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
    const attempt = daemon.attempt(daemon.task(taskId)!.attemptId!)!;
    const agent = daemon.agent(attempt.agentId)!;
    const [session, ...extra] = await rex.listSessions();
    assert.equal(session.label, "teg");
    assert.deepEqual(extra, []);
    const blocks = await rex.listBlocks(session.session_id);
    assert.deepEqual(blocks.map(block => [block.block_id, block.placement]), [[agent.blockId, "detached"]]);
    assert.ok(endpoint.requests[0]?.body.includes(instructions));
    assert.ok(endpoint.requests[0].body.includes(taskId));
    assert.ok(commit);
    assert.notEqual(commit, first);
    assert.equal(fixtureGit(agent.spec.workspace!.path, "rev-parse", "HEAD"), commit);
    assert.equal(attempt.reported?.commit, commit);
    assert.equal(fixtureGit(repositoryPaths(paths.state, source).kernelDir, "show", `${commit}:file.txt`), "updated");
    assert.ok(status.includes(`Result commit: ${commit}`), status);
  } finally { await daemon.close(); }
});

test("a failed foreground startup probe leaves the development Task unassigned and explains why", {
  timeout: 25_000, skip: linux,
}, async t => {
  const { rex, paths, env, cli, submit } = await scratch(t);
  const bin = join(paths.root, "bin");
  await mkdir(bin);
  // Fail the real sandbox invocation without modifying the developer's dependencies.
  await writeFile(join(bin, "bwrap"), "#!/bin/sh\nexit 2\n", { mode: 0o700 });
  const kernel = spawn(process.execPath, [fileURLToPath(new URL("../../src/daemon/index.ts", import.meta.url)), "--rex-socket", paths.rexSocket], {
    cwd: paths.home, env: { ...env, PATH: `${bin}${delimiter}${env.PATH}` }, stdio: ["ignore", "pipe", "pipe"],
  });
  const exited = once(kernel, "exit");
  let diagnostics = "";
  kernel.stderr.on("data", chunk => { diagnostics += chunk; });
  try {
    const ready = once(kernel.stdout, "data");
    const result = await Promise.race([ready.then(([output]) => String(output)), exited.then(() => diagnostics)]);
    assert.match(result, /Teg kernel listening/);
    const taskId = await submit();
    const status = await cli("status");
    assert.match(status, new RegExp(`${taskId}: open \\| Role: engineer \\| Agent: — \\| Attempt: —`));
    assert.match(status, /Startup probe: failed/);
    assert.match(status, /^- probe crashed or could not start$/m);
  } finally {
    kernel.kill("SIGTERM");
    const [code, signal] = await exited;
    assert.deepEqual([code, signal], [0, null], diagnostics);
  }
  assert.deepEqual(await rex.listSessions(), []);
});
