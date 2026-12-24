import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { repositoryPaths, tegPaths } from "../../src/paths.ts";
import { openRecord } from "../../src/record/index.ts";
import { bareRepository, fixtureGit, fixtureGitConfig, startPrivateRex, startScriptedModel } from "../../src/testkit/index.ts";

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

async function scratch(t: TestContext, github = false) {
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
  const runner = join(checkout, "tests/scenarios/kernel.ts");
  await cp(fileURLToPath(new URL("./kernel.ts", import.meta.url)), runner);
  const { source, author, first } = await bareRepository(paths.root);
  await mkdir(paths.config, { recursive: true });
  await writeFile(join(paths.config, "engineer.md"), "Work only in the Workspace and report your outcome.");
  await writeFile(paths.configFile, JSON.stringify({ checkouts: github ? [author] : [], roles: [{
    name: "lead", kind: "chief", instructions: "engineer.md",
    model: { provider: "openai-codex", id: "gpt-6.2-sol", thinking: "low" },
  }, {
    name: "engineer", kind: "specialist", instructions: "engineer.md",
    model: { provider: "openai-codex", id: "gpt-6.2-sol", thinking: "low" },
  }] }));
  const env = { ...rex.env, GIT_CONFIG_GLOBAL: fixtureGitConfig, GIT_CONFIG_NOSYSTEM: "1" };
  const cli = async (...args: string[]) => (await exec(process.execPath, [join(checkout, "src/cli/index.ts"), ...args], {
    cwd: paths.root, env, timeout: 5000,
  })).stdout;
  return { rex, paths, env, checkout, runner, daemonEntry, source, author, first, cli, async submit() {
    const taskId = /^Task (\S+) created$/m.exec(await cli("dev-create-task", "engineer", "./source.git", first, "fix/file", instructions))?.[1];
    assert.ok(taskId, "the CLI must return the new Task ID");
    return taskId;
  } };
}

test("a sandboxed development Task appears in status at the accepted commit and its Specialist stops", {
  timeout: 25_000, skip: linux,
}, async t => {
  const { rex, paths, env, checkout, runner, source, first, cli, submit } = await scratch(t);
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
      `"${git}" add file.txt; "${git}" commit -m 'Update file'; ` +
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
      if (status.includes(`${taskId}: done`) && /: stopped .*Role kind: specialist/.test(status)) break;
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
    assert.equal(agent.state, "stopped");
    assert.deepEqual(blocks.map(block => block.block_id), [record.agent(chief.agentId)!.blockId]);
    assert.equal(blocks[0].placement, "placed");
    assert.ok(endpoint.requests[0]?.body.includes(instructions));
    assert.ok(endpoint.requests[0].body.includes(taskId));
    assert.ok(commit);
    assert.notEqual(commit, first);
    assert.equal(fixtureGit(agent.spec.workspace!.path, "rev-parse", "HEAD"), commit);
    assert.equal(attempt.reported?.commit, commit);
    assert.equal(fixtureGit(repositoryPaths(paths.state, source).kernelDir, "show", `${commit}:file.txt`), "updated");
  } finally { record.close(); }
});

for (const flow of ["pass", "send-back"]) test(`Chief delivers a GitHub pull request (${flow}) and the user accepts`, {
  timeout: 75_000, skip: linux,
}, async t => {
  const { rex, paths, env, checkout, runner, source, author, cli } = await scratch(t, true);
  const repository = "https://github.com/owner/project.git";
  const branch = "fix/file";
  const prompt = `Fix file.txt in ${author}`;
  const workflow = ".github/workflows/test.yml";
  await mkdir(join(author, ".github/workflows"), { recursive: true });
  await writeFile(join(author, workflow), "on: push\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: test -s file.txt\n");
  fixtureGit(author, "add", workflow);
  fixtureGit(author, "commit", "-m", "Test file");
  fixtureGit(author, "push", source, "main");
  fixtureGit(author, "remote", "add", "origin", repository);
  env.GIT_CONFIG_GLOBAL = join(paths.root, "gitconfig");
  await writeFile(env.GIT_CONFIG_GLOBAL, `[url "${source}"]\ninsteadOf = ${repository}\n`);
  const git = (await exec("sh", ["-c", "command -v git"], { env })).stdout.trim();
  const commits: string[] = [];
  let ready = "", failure = "", toolOutput = "";
  const endpoint = await startScriptedModel(Array.from({ length: 20 }, () => (body: string) => {
    const { input } = JSON.parse(body) as { input: { role?: string; type?: string; output?: string; content?: { text?: string }[] }[] };
    const index = input.findLastIndex(item => item.role === "user");
    const text = input[index]?.content?.map(part => part.text).join("\n") ?? "";
    const outputs = input.slice(index).filter(item => item.type === "function_call_output");
    if (text.includes(prompt) && !outputs.length) return { tool: "create_goal", args: {
      title: "Fix file", role: "engineer", instructions, repository: { address: author, branch },
    } };
    const attemptId = /^Attempt: (\S+)$/m.exec(text)?.[1];
    if (!attemptId) {
      if (text.includes("Goal ready;")) ready = text;
      if (text.includes("Forge Gate failed.") && !outputs.length) {
        failure = text;
        return { tool: "send_back_task", args: { taskId: /^Task: (\S+)$/m.exec(text)?.[1], instructions: "Fix the failing test" } };
      }
      return "Noted";
    }
    const revision = text.includes("Fix the failing test") ? "corrected" : "updated";
    if (!outputs.length) return { tool: "bash", args: { command: `set -e
      test -z "\${GH_TOKEN+x}\${GITHUB_TOKEN+x}\${GH_ENTERPRISE_TOKEN+x}\${GITHUB_ENTERPRISE_TOKEN+x}"
      echo ${revision} >file.txt
      "${git}" add file.txt
      "${git}" commit -m 'File ${revision}'
      if "${git}" push "${source}" HEAD:refs/heads/forbidden; then exit 1; fi
      "${git}" rev-parse HEAD` } };
    if (outputs.length > 1) return "Reported";
    toolOutput = outputs[0].output ?? "";
    const commit = toolOutput.trim().split("\n").at(-1)!;
    if (!/^[a-f0-9]{40}$/.test(commit)) return "Commit failed";
    commits.push(commit);
    return { tool: "report_task_outcome", args: { attemptId, result: "done", summary: `File ${revision}`, commit } };
  }));
  t.after(() => endpoint.close());
  const snapshot = join(paths.root, "forge.json");
  async function waitFor(done: () => boolean | Promise<boolean>, timeout = 15_000) {
    const deadline = Date.now() + timeout;
    while (!await done()) {
      if (Date.now() > deadline) assert.fail(`${await cli("status")}\nRequests: ${endpoint.requests.length}\n${toolOutput}`);
      await delay(50);
    }
  }
  await withKernel(checkout, { ...env, GH_TOKEN: "fixture-only", GITHUB_TOKEN: "fixture-only" },
    [runner, paths.rexSocket, endpoint.url, flow, source, snapshot], async () => {
      await waitFor(async () => /: idle .*Role kind: chief/.test(await cli("status")));
      const [session] = await rex.listSessions();
      const [chief] = await rex.listBlocks(session.session_id);
      assert.equal(chief.placement, "placed");
      await rex.submitPrompt(session.session_id, chief.block_id, prompt);
      await waitFor(() => !!ready, 50_000);
      const status = await cli("status");
      const goalId = /^Goal: (\S+)$/m.exec(ready)?.[1];
      assert.ok(goalId, ready);
      assert.match(ready, /Goal ready; pull request https:\/\/forge.example\/owner\/project\/pull\/1/);
      assert.equal(commits.length, flow === "pass" ? 1 : 2);
      const commit = commits.at(-1)!;
      if (flow === "send-back") {
        const log = /test \(job 7\): (.+)/.exec(failure)?.[1];
        assert.ok(log, failure);
        assert.equal(await readFile(log, "utf8"), "file test failed");
      }
      assert.ok(status.includes(`${goalId}: ready | Title: Fix file`), status);
      assert.ok(status.includes(`GitHub delivery: ${branch} at ${commit} | pushed`), status);
      assert.match(status, /ready \| forge Gate passed/);

      await t.test("only the named branch and reviewed metadata reach the remote", async () => {
        const { reads, pullRequests } = JSON.parse(await readFile(snapshot, "utf8"));
        assert.deepEqual(reads, [...commits, commit].map(sha => ({ repository, commit: sha, draft: true, head: sha })));
        assert.equal(pullRequests.length, 1);
        const [pr] = pullRequests;
        assert.deepEqual([pr.branch, pr.baseBranch, pr.title, pr.body, pr.draft],
          [branch, "main", "Fix file", flow === "pass" ? "File updated" : "File corrected", false]);
        assert.doesNotMatch(JSON.stringify(pr), /teg/i);
        assert.equal(fixtureGit(source, "show-ref"), `${commit} refs/heads/${branch}\n${fixtureGit(author, "rev-parse", "HEAD")} refs/heads/main`);
        assert.deepEqual(fixtureGit(source, "rev-list", "--reverse", `main..${branch}`).split("\n"), commits);
        assert.doesNotMatch(fixtureGit(source, "log", "--all", "--format=%B"), /teg/i);
        const identity = "Fixture Author <author@example.invalid>";
        for (const line of fixtureGit(source, "log", "--all", "--format=%an <%ae> / %cn <%ce>").split("\n")) {
          assert.equal(line, `${identity} / ${identity}`);
        }
      });

      const agentId = /^  (\S+): .*Role kind: specialist/m.exec(status)?.[1];
      assert.ok(agentId, status);
      const workspace = repositoryPaths(paths.state, repository).workspace(agentId);
      assert.equal(fixtureGit(workspace, "rev-parse", "HEAD"), commit);
      await waitFor(async () => (await cli("status")).includes(`${agentId}: stopped`));
      assert.deepEqual((await rex.listBlocks(session.session_id)).map(block => block.block_id), [chief.block_id]);
      assert.equal((await cli("accept", goalId, commit)).trim(), `Goal ${goalId} accepted`);
      await waitFor(() => !existsSync(workspace));
      assert.deepEqual((await rex.listBlocks(session.session_id)).map(block => block.block_id), [chief.block_id]);
      const accepted = await cli("status");
      assert.ok(accepted.includes(`${goalId}: accepted`), accepted);
      assert.ok(accepted.includes(`${agentId}: retired`), accepted);
    });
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
