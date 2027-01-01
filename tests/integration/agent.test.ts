import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { git } from "../../src/adapters/git/index.ts";
import { piModelLogin } from "../../src/adapters/model-login/index.ts";
import { startDaemon } from "../../src/daemon/index.ts";
import { createKernel } from "../../src/kernel/index.ts";
import { agentDirectory, agentsDirectory, programs, repositoryPaths, tegPaths } from "../../src/paths.ts";
import { maxFrameBytes } from "../../src/protocol/index.ts";
import { openRecord } from "../../src/record/index.ts";
import { bareRepository, fakeClock, fakeForge, fakeModelLogin, fixtureGit, fixtureGitConfig, passStartupProbe, startPrivateRex, startScriptedModel } from "../../src/testkit/index.ts";

process.env.GIT_CONFIG_GLOBAL = fixtureGitConfig;
process.env.GIT_CONFIG_NOSYSTEM = "1";

const linux = process.platform !== "linux" && "Local socket confinement requires Linux";

test("the kernel launches sandboxed Pi in a detached Rex block and the Agent becomes idle", {
  timeout: 20_000, skip: linux,
}, async t => {
  const rex = await startPrivateRex();
  t.after(() => rex.close());
  const { paths } = rex;
  const rexSession = await rex.createSession("teg");
  const extension = fileURLToPath(new URL("./agent-sandbox.ts", import.meta.url));
  const roles = new Map([["engineer", { extensions: [extension], env: {
    PATH: rex.env.PATH, TERM: "xterm-256color", PI_OFFLINE: "1", PI_TELEMETRY: "0",
    TEG_TEST_REX_SOCKET: paths.rexSocket, TEG_TEST_OUTSIDE_DIR: paths.runtime,
  } }]]);
  const daemon = await startDaemon({ ...paths, recordPath: paths.record, roles,
    modelLogin: fakeModelLogin().modelLogin, host: { ...rex.host,
      async createBlock(request) {
        const redirected = { ...request, command: ["sh", "-c",
          'log=$1; shift; export TEG_TEST_UNLISTED=canary; exec "$@" 2>"$log"', "sh", paths.agentLog, ...request.command] };
        const block = await rex.host.createBlock(redirected);
        assert.equal(await rex.host.createBlock(redirected), block);
        return block;
      },
    },
  });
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
    const { stdout } = await promisify(execFile)(process.execPath, [programs.cli, "status"], { env: rex.env, timeout: 5000 });
    assert.ok(stdout.includes(`${agentId}: idle`));
    assert.match(log, /^Sandbox check: Rex socket (EPERM|EACCES|EAFNOSUPPORT)$/m);
    assert.match(log, /^Sandbox check: outside write (EROFS|EPERM|EACCES)$/m);
    assert.match(log, /^Sandbox check: unlisted environment absent$/m);
    assert.equal(await readFile(join(agent.spec.agentDir, "canary"), "utf8"), "written by Pi");
  } finally {
    await daemon.close();
  }
});

test("visible Chief reads the Checkout, cannot write repositories and renews its token without relaunching", {
  timeout: 20_000, skip: linux,
}, async t => {
  const rex = await startPrivateRex();
  t.after(() => rex.close());
  const { paths } = rex;
  const profileAuth = join(paths.piProfile, "auth.json");
  const { author, source } = await bareRepository(paths.home);
  const { gitDir, kernelDir } = repositoryPaths(paths.state, source);
  for (const dir of [gitDir, kernelDir]) fixtureGit(paths.root, "clone", "--bare", source, dir);
  const endpoint = await startScriptedModel([{ tool: "bash", args: {
    command: `if test -r '${profileAuth}'; then printf visible; else printf hidden; fi; ` +
      `printf ':'; cat '${author}/file.txt'; ` +
      `for dir in '${author}' '${gitDir}' '${kernelDir}'; do ` +
      `if (echo changed > "$dir/chief-write") 2>/dev/null; then printf ':writable'; else printf ':denied'; fi; done`,
  } }, "First answer", "Second answer"]);
  t.after(() => endpoint.close());
  const rexSession = await rex.createSession("teg");
  const conversation = "a11a1b37-7cea-4f4a-9a05-de7df8010303";
  const ids = ["probe-1", "agent-1", conversation, "launch-1", "renewal-1"];
  const agentDir = agentDirectory(paths.state, conversation);
  await mkdir(agentDir, { recursive: true, mode: 0o700 });
  await writeFile(join(agentDir, "models.json"), JSON.stringify({ providers: { "openai-codex": { baseUrl: endpoint.url } } }));
  await writeFile(join(agentDir, "settings.json"), JSON.stringify({ transport: "sse" }));
  const env = { PATH: rex.env.PATH, TERM: "xterm-256color", PI_OFFLINE: "1", PI_TELEMETRY: "0",
    HTTPS_PROXY: "http://127.0.0.1:1", NO_PROXY: "127.0.0.1" };
  const roles = new Map([["lead", { kind: "chief" as const, env, provider: "openai-codex" }]]);
  const clock = fakeClock(Date.now());
  // Codex reads this claim to form its account header. These are unsigned fixture strings, not real tokens.
  const claim = Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "fixture" } })).toString("base64url");
  const first = { type: "oauth", access: `fixture.${claim}.first`, refresh: "fixture-secret", expires: clock.now() + 3_600_000,
    accountId: "fixture", extra: "kept" };
  const second = { ...first, access: `fixture.${claim}.second`, expires: first.expires + 3_600_000 };
  const writeProfile = (entry: typeof first) => writeFile(profileAuth, JSON.stringify({ "openai-codex": entry }), { mode: 0o600 });
  await writeProfile(first);
  const daemon = await startDaemon({ ...paths, recordPath: paths.record, roles, clock, newId: () => ids.shift()!,
    userCheckouts: [author], modelLogin: piModelLogin(paths.piProfile, rex.env), host: { ...rex.host,
      async createBlock(request) {
        const block = await rex.host.createBlock(request);
        assert.equal(await rex.host.createBlock(request), block);
        return block;
      },
    } });
  async function waitFor(condition: () => boolean, message: string) {
    for (let attempt = 0; attempt < 160; attempt++) {
      if (condition()) return;
      await delay(50);
    }
    assert.fail(message);
  }
  try {
    const { agentId, launchNumber, blockId } = daemon.agent("agent-1")!;
    assert.ok(blockId);
    const [block, ...extra] = await rex.listBlocks(rexSession);
    assert.deepEqual(extra, []);
    assert.equal(block.block_id, blockId);
    assert.equal(block.placement, "placed");
    assert.ok(block.window_id);
    await waitFor(() => daemon.agent(agentId)?.state === "idle", "Pi did not reach idle");
    const agentAuth = join(agentDir, "auth.json");
    assert.deepEqual(JSON.parse(await readFile(agentAuth, "utf8")), {
      "openai-codex": { ...first, refresh: "not-issued-by-teg" },
    });
    await rex.submitPrompt(rexSession, blockId, "First typed prompt");
    await waitFor(() => !!endpoint.requests[1]?.body, "Pi did not submit its prompt and tool result");
    assert.equal(endpoint.requests[0].headers.authorization, `Bearer ${first.access}`);
    assert.match(endpoint.requests[0].body, /First typed prompt/);
    const toolResult = JSON.parse(endpoint.requests[1].body).input.find((item: { type: string }) => item.type === "function_call_output");
    assert.equal(toolResult?.output, "hidden:first:denied:denied:denied");
    for (const dir of [author, gitDir, kernelDir]) await assert.rejects(stat(join(dir, "chief-write")), { code: "ENOENT" });

    await writeProfile(second);
    clock.advance(3_600_000 - 360_000);
    await waitFor(() => daemon.agent(agentId)?.modelExpires === second.expires, "the daemon did not renew the token");
    assert.deepEqual(JSON.parse(await readFile(agentAuth, "utf8")), {
      "openai-codex": { ...second, refresh: "not-issued-by-teg" },
    });
    await rex.submitPrompt(rexSession, blockId, "Second typed prompt");
    await waitFor(() => !!endpoint.requests[2]?.body, "Pi did not submit its next prompt");
    assert.equal(endpoint.requests[2].headers.authorization, `Bearer ${second.access}`);
    assert.match(endpoint.requests[2].body, /Second typed prompt/);
    assert.equal(daemon.agent(agentId)?.launchNumber, launchNumber);
    assert.equal(daemon.agent(agentId)?.blockId, blockId);
  } finally { await daemon.close(); }
});

function scriptedLogin(baseUrl: string) {
  return fakeModelLogin(async ({ agentDirs: [dir] }) => {
    const claim = Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "fixture" } })).toString("base64url");
    const expires = Date.now() + 3_600_000;
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "auth.json"), JSON.stringify({ "openai-codex": {
      type: "oauth", access: `fixture.${claim}.test`, refresh: "not-issued-by-teg", expires,
    } }), { mode: 0o600 });
    await writeFile(join(dir, "models.json"), JSON.stringify({ providers: { "openai-codex": { baseUrl } } }));
    await writeFile(join(dir, "settings.json"), JSON.stringify({ transport: "sse", cacheWarming: "off" }));
    return { expires };
  }).modelLogin;
}

test("Chief reads a complete oversized forge issue from a private file", { timeout: 20_000, skip: linux }, async t => {
  const rex = await startPrivateRex();
  t.after(() => rex.close());
  const { paths } = rex;
  const session = await rex.createSession("teg");
  const { author } = await bareRepository(paths.home);
  const repository = "https://github.com/example/project.git";
  fixtureGit(author, "remote", "add", "origin", repository);
  const discussion = { kind: "issue" as const, number: 42, title: "Report", state: "open" as const,
    author: "reporter", body: "é".repeat(maxFrameBytes / 2) + " complete", comments: [{ author: "reviewer", body: "Last comment" }] };
  const output = (body: string) => JSON.parse(body).input.filter((item: { type: string }) =>
    item.type === "function_call_output").at(-1)?.output as string;
  const endpoint = await startScriptedModel([
    { tool: "read_discussion", args: { number: 42, repository: author } },
    body => {
      const { file } = JSON.parse(output(body));
      return { tool: "read", args: { path: file } };
    },
    "Read the issue",
  ]);
  t.after(() => endpoint.close());
  const roles = new Map([["lead", { kind: "chief" as const, env: { PATH: rex.env.PATH, TERM: "xterm-256color",
    PI_OFFLINE: "1", PI_TELEMETRY: "0", HTTPS_PROXY: "http://127.0.0.1:1", NO_PROXY: "127.0.0.1" } }]]);
  const reads: unknown[] = [];
  const { forge } = fakeForge(async input => {
    reads.push(input);
    return { discussion };
  });
  const daemon = await startDaemon({ ...paths, recordPath: paths.record, roles, userCheckouts: [author],
    host: rex.host, modelLogin: scriptedLogin(endpoint.url), forge });
  const record = openRecord(paths.record);
  try {
    const [chief] = record.agentStatuses();
    const deadline = Date.now() + 12_000;
    while (daemon.agent(chief.agentId)?.state !== "idle" && Date.now() < deadline) await delay(50);
    const agent = daemon.agent(chief.agentId)!;
    await rex.submitPrompt(session, agent.blockId!, "Read issue #42");
    while (!endpoint.requests[2]?.body && Date.now() < deadline) await delay(50);
    assert.ok(endpoint.requests[1]?.body, "Chief did not receive the tool reply");
    const { file } = JSON.parse(output(endpoint.requests[1].body));
    assert.equal(dirname(file), agent.spec.agentDir);
    assert.deepEqual(reads, [{ repository, number: 42 }]);
    assert.ok(endpoint.requests[2]?.body, "Chief did not read the file");
    assert.deepEqual(JSON.parse(output(endpoint.requests[2].body)), discussion);
  } finally { record.close(); await daemon.close(); }
});

test("Chief receives a queued notice after connecting and acknowledges it only after persistence", {
  timeout: 20_000, skip: linux,
}, async t => {
  const rex = await startPrivateRex();
  t.after(() => rex.close());
  const { paths } = rex;
  const endpoint = await startScriptedModel(["I saw the failure."]);
  t.after(() => endpoint.close());
  const gate = join(paths.root, "start-chief");
  const env = { PATH: rex.env.PATH, TERM: "xterm-256color", PI_OFFLINE: "1", PI_TELEMETRY: "0",
    HTTPS_PROXY: "http://127.0.0.1:1", NO_PROXY: "127.0.0.1" };
  const roles = new Map([["lead", { kind: "chief" as const, env }], ["engineer", { kind: "specialist" as const, env }]]);
  const daemon = await startDaemon({ ...paths, recordPath: paths.record, roles, modelLogin: scriptedLogin(endpoint.url),
    host: { ...rex.host, createBlock: request => rex.host.createBlock({ ...request, command: ["sh", "-c",
      'gate=$1; shift; until test -f "$gate"; do sleep 0.05; done; exec "$@"', "sh", gate, ...request.command] }) },
  });
  const record = openRecord(paths.record);
  try {
    const [chief] = record.agentStatuses();
    assert.equal(chief.roleKind, "chief");
    const created = await daemon.createGoal({ title: "Update file", role: "engineer", instructions: "Edit file.txt",
      repository: { address: join(paths.home, "missing-checkout"), branch: "fix/file" } });
    assert.ok(created.ok);
    const { goalId, taskId } = created.value;
    assert.equal(daemon.agent(chief.agentId)?.state, "starting");
    assert.equal(daemon.task(taskId)?.state, "failed");
    const [queued, ...extra] = record.pendingEffects();
    assert.deepEqual(extra, []);
    assert.ok(queued?.kind === "send-message" && queued.message.kind === "notice");
    assert.equal(queued.agentId, chief.agentId);
    assert.equal(record.message(queued.id)?.sentAt, null);
    assert.equal(record.message(queued.id)?.acknowledgedAt, null);
    await writeFile(gate, "");

    const deadline = Date.now() + 8000;
    while (record.message(queued.id)?.acknowledgedAt === null) {
      assert.ok(Date.now() < deadline, "Chief did not acknowledge the notice");
      await delay(20);
    }
    // Read the complete Conversation entries at the first observation of the acknowledgement.
    const sessions = join(daemon.agent(chief.agentId)!.spec.agentDir, "sessions");
    const [file] = readdirSync(sessions, { recursive: true, encoding: "utf8" }).filter(path => path.endsWith(".jsonl"));
    assert.ok(file);
    const entries = readFileSync(join(sessions, file), "utf8").split("\n").slice(0, -1).map(line => JSON.parse(line));
    const stored = entries.filter(entry => entry.type === "custom_message" && entry.details?.id === queued.id);
    assert.equal(stored.length, 1);
    assert.equal(stored[0].customType, "teg-notice");
    assert.equal(stored[0].content, `Goal: ${goalId}\nTask: ${taskId}\n\nTask failed before starting: repository-unavailable.`);
    assert.equal(record.events().filter(event => event.kind === "message-acknowledged" && event.messageId === queued.id).length, 1);
    while (!endpoint.requests[0]?.body && Date.now() < deadline) await delay(20);
    assert.ok(endpoint.requests[0]?.body.includes(goalId));
    assert.ok(endpoint.requests[0].body.includes(taskId));
    assert.match(endpoint.requests[0].body, /Task failed before starting: repository-unavailable/);
  } finally {
    record.close();
    await daemon.close();
  }
});

test("a Director stops after an immediate answer and resumes a notice queued during the stop", {
  timeout: 20_000, skip: linux,
}, async t => {
  const rex = await startPrivateRex();
  t.after(() => rex.close());
  const { paths } = rex;
  const session = await rex.createSession("teg");
  const release = Promise.withResolvers<string>();
  const endpoint = await startScriptedModel(["Immediate answer", () => release.promise]);
  t.after(() => endpoint.close());
  const notice = (agentId: string, id: string, text: string) => record.transaction(tx => {
    tx.requestMessage(agentId, { version: 1, kind: "notice", id, goalId: "goal-1", taskId: "task-1", text });
    return { ok: true };
  });
  let agentId: string;
  let closes = 0;
  let firstBlock: string | null = null;
  const env = { PATH: rex.env.PATH, TERM: "xterm-256color", PI_OFFLINE: "1", PI_TELEMETRY: "0",
    HTTPS_PROXY: "http://127.0.0.1:1", NO_PROXY: "127.0.0.1" };
  const daemon = await startDaemon({ ...paths, recordPath: paths.record, modelLogin: scriptedLogin(endpoint.url),
    roles: new Map([["director", { kind: "director", env }]]), host: { ...rex.host, async closeBlock(block) {
      if (++closes === 1) {
        firstBlock = block.blockId;
        assert.equal(record.agent(agentId)?.state, "idle");
        notice(agentId, "slow", "Take your time");
      }
      await rex.host.closeBlock(block);
    } },
  });
  const record = openRecord(paths.record);
  try {
    const launched = await daemon.launch({ role: "director" });
    assert.ok(launched.ok);
    agentId = launched.value.agentId;
    notice(agentId, "fast", "Answer immediately");
    await daemon.renewModelTokens();
    const deadline = Date.now() + 12_000;
    async function waitFor(done: () => boolean, message: string) {
      while (!done()) {
        assert.ok(Date.now() < deadline, message);
        await delay(20);
      }
    }
    await waitFor(() => endpoint.requests.length === 2 && record.message("slow")?.acknowledgedAt != null,
      "The Director did not stop, resume and acknowledge the next notice");
    const resumed = daemon.agent(agentId)!;
    assert.equal(resumed.launchNumber, 2);
    assert.equal(resumed.state, "idle");
    assert.notEqual(resumed.blockId, firstBlock);
    assert.deepEqual((await rex.listBlocks(session)).map(block => block.block_id), [resumed.blockId]);
    assert.match(endpoint.requests[1].body, /Take your time/);
    assert.equal(record.events().filter(event => event.kind === "message-sent" && event.messageId === "slow").length, 1);
    release.resolve("Slow answer");
    await waitFor(() => daemon.agent(agentId)?.state === "stopped", "The Director did not stop after the slow answer");
    assert.deepEqual(await rex.listBlocks(session), []);
  } finally {
    release.resolve("Slow answer");
    await daemon.close();
    record.close();
  }
});

test("a typed prompt in Chief's tab creates a Goal and starts its Specialist at the default branch head", {
  timeout: 20_000, skip: linux,
}, async t => {
  const rex = await startPrivateRex();
  t.after(() => rex.close());
  const { paths } = rex;
  const session = await rex.createSession("teg");
  const { source, author, first } = await bareRepository(paths.home);
  fixtureGit(author, "remote", "add", "origin", source);
  const endpoint = await startScriptedModel([{ tool: "list_goals", args: {} }, { tool: "create_goal", args: {
    title: "Update file", role: "engineer", instructions: "Edit file.txt", repository: { address: author, branch: "fix/file" },
  } }, "Created", "Working", "Noted"]);
  t.after(() => endpoint.close());
  const env = { PATH: rex.env.PATH, TERM: "xterm-256color", PI_OFFLINE: "1", PI_TELEMETRY: "0",
    HTTPS_PROXY: "http://127.0.0.1:1", NO_PROXY: "127.0.0.1" };
  const roles = new Map([["lead", { kind: "chief" as const, env }], ["engineer", { kind: "specialist" as const, env }]]);
  const daemon = await startDaemon({ ...paths, recordPath: paths.record, roles, userCheckouts: [author],
    host: rex.host, modelLogin: scriptedLogin(endpoint.url) });
  try {
    const record = openRecord(paths.record);
    const [chief] = record.agentStatuses();
    record.close();
    const deadline = Date.now() + 12000;
    while (daemon.agent(chief.agentId)?.state !== "idle" && Date.now() < deadline) await delay(50);
    await rex.submitPrompt(session, daemon.agent(chief.agentId)!.blockId!, "Please update the file");
    while (!endpoint.requests[3]?.body && Date.now() < deadline) await delay(50);
    assert.match(endpoint.requests[0].body, /Please update the file/);
    const inputs = endpoint.requests.slice(0, 4).map(request => JSON.parse(request.body).input);
    const output = (index: number) => JSON.parse(inputs[index].filter((item: { type: string }) => item.type === "function_call_output").at(-1).output);
    assert.deepEqual(output(1).roles, ["engineer"]);
    const { goalId, taskId } = output(2);
    assert.match(JSON.stringify(inputs[3]), /Edit file.txt/);
    const { stdout } = await promisify(execFile)(process.execPath, [programs.cli, "status"], { env: rex.env });
    assert.ok(stdout.includes(`${goalId}: open | Title: Update file | Task: ${taskId}`), stdout);
    const task = daemon.task(taskId)!;
    const specialist = daemon.agent(daemon.attempt(task.attemptId!)!.agentId)!;
    assert.equal(specialist.roleKind, "specialist");
    assert.equal(fixtureGit(specialist.spec.workspace!.path, "rev-parse", "HEAD"), first);
  } finally { await daemon.close(); }
});

for (const fullContext of [false, true]) test(`an Agent that settles ${fullContext ? "with a full context" : "without an outcome"} fails its attempt`, {
  timeout: 25_000, skip: linux,
}, async t => {
  const rex = await startPrivateRex();
  t.after(() => rex.close());
  const { paths } = rex;
  const session = await rex.createSession("teg");
  const firstInstructions = "Write an initial report";
  const secondInstructions = "Report the outcome this time";
  const prompt = "Send the Task back";
  const unreported = "An answer with no outcome";
  const reason = fullContext ? "Agent run ended in an error: model context is full" : "Agent stopped without reporting an outcome";
  let taskId: string;
  const answer = (body: string) => {
    const { input } = JSON.parse(body) as { input: { role?: string; type?: string; content?: { text?: string }[] }[] };
    if (input.at(-1)?.type === "function_call_output") return "Noted";
    const text = input.at(-1)?.content?.map(part => part.text).join("\n") ?? "";
    if (text === prompt) return { tool: "send_back_task", args: { taskId, instructions: secondInstructions } };
    if (text.includes(secondInstructions)) return { tool: "report_task_outcome", args: {
      attemptId: /^Attempt: (.+)$/m.exec(text)![1], result: "done", summary: "Reported on send-back",
    } };
    if (text.includes(firstInstructions)) return fullContext ? { error: "context_length_exceeded" as const } : unreported;
    return "Noted";
  };
  const endpoint = await startScriptedModel(Array.from({ length: 10 }, () => answer));
  t.after(() => endpoint.close());
  const env = { PATH: rex.env.PATH, TERM: "xterm-256color", PI_OFFLINE: "1", PI_TELEMETRY: "0",
    HTTPS_PROXY: "http://127.0.0.1:1", NO_PROXY: "127.0.0.1" };
  const roles = new Map([["lead", { kind: "chief" as const, env }], ["engineer", { kind: "specialist" as const, env }]]);
  const daemon = await startDaemon({ ...paths, recordPath: paths.record, roles, host: rex.host, modelLogin: scriptedLogin(endpoint.url) });
  t.after(() => daemon.close());
  const record = openRecord(paths.record);
  t.after(() => record.close());
  const [chief] = record.agentStatuses();
  const created = await daemon.createGoal({ title: "Write a report", role: "engineer", instructions: firstInstructions });
  assert.ok(created.ok);
  taskId = created.value.taskId;
  const deadline = Date.now() + 15_000;
  async function waitFor(condition: () => boolean, message: string) {
    while (!condition()) {
      assert.ok(Date.now() < deadline, `${message}: ${JSON.stringify({ task: daemon.task(taskId),
        agents: record.agentStatuses(), modelRequests: endpoint.requests.length, probe: daemon.sandboxProbe()?.result })}`);
      await delay(25);
    }
  }
  await waitFor(() => daemon.task(taskId)?.state === "failed", "The attempt did not fail");
  const failed = daemon.attempt(daemon.task(taskId)!.attemptId!)!;
  assert.equal(failed.outcome, "failed");
  assert.equal(failed.reported, null);
  await waitFor(() => endpoint.requests.some(request => request.body.includes(reason)), "Chief did not receive the failure reason");
  const { stdout } = await promisify(execFile)(process.execPath, [programs.cli, "status"], { env: rex.env });
  assert.ok(stdout.includes(reason), stdout);
  await waitFor(() => daemon.agent(failed.agentId)?.state === "stopped", "Specialist did not stop");
  const chiefBlock = daemon.agent(chief.agentId)!.blockId!;
  assert.deepEqual((await rex.listBlocks(session)).map(block => block.block_id), [chiefBlock]);
  if (!fullContext) {
    const agent = daemon.agent(failed.agentId)!;
    await rex.submitPrompt(session, chiefBlock, prompt);
    await waitFor(() => daemon.task(taskId)?.state === "done", "Send-back did not complete");
    const retry = daemon.attempt(daemon.task(taskId)!.attemptId!)!;
    assert.notEqual(retry.id, failed.id);
    assert.equal(retry.agentId, failed.agentId);
    assert.equal(daemon.agent(retry.agentId)?.launchNumber, agent.launchNumber + 1);
    const resumed = endpoint.requests.find(request => request.body.includes(`Attempt: ${retry.id}`));
    assert.ok(resumed);
    assert.ok(resumed.body.includes(secondInstructions));
    assert.ok(resumed.body.includes(unreported), "The previous answer was not in the resumed Conversation");
  }
});

for (const composed of [false, true]) test(`Chief starts a two-repository Operation (${composed ? "composed" : "configured"}) and its hidden Director escalates to Chief`, {
  timeout: 25_000, skip: linux,
}, async t => {
  const rex = await startPrivateRex();
  t.after(() => rex.close());
  const { paths } = rex;
  const rexSession = await rex.createSession("teg");
  const roots = [join(paths.home, "one"), join(paths.home, "two")];
  const repositories = await Promise.all(roots.map(async root => {
    await mkdir(root);
    const repo = await bareRepository(root);
    fixtureGit(repo.author, "remote", "add", "origin", repo.source);
    return repo;
  }));
  const [one, two] = repositories;
  const title = "Improve the libraries";
  const instructions = "Review both libraries for flaky tests";
  const prompt = "Start the library review";
  const question = "Which library should take priority?";
  const userAnswer = "Prioritize the second library";
  let operationToAnswer = "";
  const definition = { name: "review", director: "director", planner: "engineer", staffing: { engineer: 1 }, reviewCycleLimit: 2,
    gates: [{ kind: "command" as const, name: "Check the second library", command: "true", repository: two.author },
      { kind: "command" as const, name: "Check a third library", command: "true", repository: join(paths.home, "three") },
      ...(composed ? [{ kind: "verdict" as const, name: "Review", role: "engineer", instructions: "Inspect the changes carefully" }] : [])] };
  const { name: _name, ...composedDefinition } = definition;
  const answer = (body: string) => {
    const { input } = JSON.parse(body) as { input: { content?: { text?: string }[] }[] };
    const text = input.at(-1)?.content?.map(part => part.text).join("\n") ?? "";
    if (text === userAnswer) return { tool: "send_operation_instruction", args: { operationId: operationToAnswer, text: userAnswer } };
    if (text === prompt) return { tool: "start_operation", args: { title, instructions,
      ...(composed ? { composedDefinition } : { definition: definition.name }),
      repositories: [{ address: one.author }, { address: two.source, keepLocal: true }] } };
    const operationId = /^Operation: (.+)$/m.exec(text)?.[1];
    if (operationId && text.includes(instructions)) return { tool: "escalate_operation", args: { operationId, text: question } };
    if (operationId && text.includes(question)) return { tool: "list_goals", args: {} };
    return "Noted";
  };
  const endpoint = await startScriptedModel(Array.from({ length: 20 }, () => answer));
  t.after(() => endpoint.close());
  const env = { PATH: rex.env.PATH, TERM: "xterm-256color", PI_OFFLINE: "1", PI_TELEMETRY: "0",
    HTTPS_PROXY: "http://127.0.0.1:1", NO_PROXY: "127.0.0.1" };
  const roles = new Map([["lead", { kind: "chief" as const, env }], ["director", { kind: "director" as const, env }],
    ["engineer", { kind: "specialist" as const, env }]]);
  const daemon = await startDaemon({ ...paths, recordPath: paths.record, roles, operationDefinitions: composed ? [] : [definition],
    host: rex.host, modelLogin: scriptedLogin(endpoint.url) });
  const record = openRecord(paths.record);
  try {
    const [chief] = record.agentStatuses();
    const deadline = Date.now() + 15_000;
    async function waitFor(condition: () => boolean, message: string) {
      while (!condition()) {
        assert.ok(Date.now() < deadline, `${message}: ${JSON.stringify({ operations: record.operationStatuses(),
          agents: record.agentStatuses(), requests: endpoint.requests.length })}`);
        await delay(25);
      }
    }
    await waitFor(() => daemon.agent(chief.agentId)?.state === "idle", "Chief did not connect");
    const chiefBlock = daemon.agent(chief.agentId)!.blockId!;
    await rex.submitPrompt(rexSession, chiefBlock, prompt);
    await waitFor(() => endpoint.requests.some(request => request.body.includes(question) && request.body.includes("directorId")),
      "Chief did not receive the escalation and read back the Operation");
    const [operation] = record.operationStatuses();
    const modelInputs = endpoint.requests.filter(request => request.body).flatMap(request => JSON.parse(request.body).input);
    const toolResults = modelInputs.filter((item: { type: string }) => item.type === "function_call_output");
    const receipt = toolResults.map((item: { output: string }) => { try { return JSON.parse(item.output); } catch { return undefined; } })
      .find((item: { operationId?: string } | undefined) => item?.operationId === operation.id);
    assert.deepEqual(receipt, { goalId: operation.goalId, operationId: operation.id, nonApplicableGates: ["Check a third library"] });
    const directorRequest = endpoint.requests.find(request => request.body.includes(instructions) &&
      request.body.includes(`Operation: ${operation.id}`) && !request.body.includes(prompt));
    assert.ok(directorRequest?.body.includes(one.author) && directorRequest.body.includes(two.source));
    if (composed) {
      assert.ok(directorRequest?.body.includes("Inspect the changes carefully"));
      assert.deepEqual(operation.composedDefinition, composedDefinition);
    }
    assert.equal(daemon.agent(operation.directorId)?.roleKind, "director");
    assert.equal(daemon.agent(operation.directorId)?.spec.workspace, undefined);
    assert.equal(operation.state, "planning");
    assert.deepEqual(operation.repositories.map(({ startCommit, baseBranch }) => [startCommit, baseBranch]),
      repositories.map(({ first }) => [first, "main"]));
    const { stdout } = await promisify(execFile)(process.execPath, [programs.cli, "status"], { env: rex.env });
    assert.ok(stdout.includes(`${operation.id}: planning`) && stdout.includes(operation.directorId));
    assert.match(stdout, /Command Gate does not apply: "Check a third library"/);
    if (composed) assert.match(stdout, /Composed definition.*Review-cycle Limit: 2/);
    assert.doesNotMatch(stdout, /Command Gate does not apply: "Check the second library"/);
    await waitFor(() => {
      const agents = record.agentStatuses().filter(agent => agent.roleKind !== "chief");
      return agents.length === 2 && agents.every(agent => agent.state === "stopped");
    }, "Director or Planner did not settle");
    assert.deepEqual((await rex.listBlocks(rexSession)).map(block => block.block_id), [chiefBlock]);
    operationToAnswer = operation.id;
    const previousLaunch = daemon.agent(operation.directorId)!.launchNumber;
    await rex.submitPrompt(rexSession, chiefBlock, userAnswer);
    await waitFor(() => endpoint.requests.some(request => request.body.includes(question) && request.body.includes(userAnswer) &&
      request.body.includes(instructions) && !request.body.includes(prompt)), "Director did not resume with its Conversation and the answer");
    assert.equal(daemon.agent(operation.directorId)!.launchNumber, previousLaunch + 1);
  } finally {
    record.close();
    await daemon.close();
  }
});

test("the Director returns a 100-Task Plan and accepts the revision in the same Planner Conversation", {
  timeout: 35_000, skip: linux,
}, async t => {
  const rex = await startPrivateRex();
  t.after(() => rex.close());
  const { paths } = rex;
  const session = await rex.createSession("teg");
  const { source } = await bareRepository(paths.home);
  const prompt = "Start planning the source review";
  const definition = { name: "review", director: "director", planner: "planner", staffing: { planner: 1 }, reviewCycleLimit: 2, gates: [] };
  const start = { title: "Review source", instructions: "Prepare the source review", definition: definition.name,
    repositories: [{ address: source }] };
  const tasks = Array.from({ length: 100 }, (_, i) => ({ key: `review-${i}`, role: "planner", repository: source,
    instructions: `Inspect source area ${i} and document potential follow-up work. `.repeat(3), dependencies: i ? [`review-${i - 1}`] : [] }));
  const segments = [{ tasks }];
  const expected = { segments: [{ milestone: "Final", tasks }] };
  const revision = "Make the first Task review the shared interface";
  const revisedTasks = [{ ...tasks[0], instructions: revision }, ...tasks.slice(1)];
  const revised = { segments: [{ milestone: "Final", tasks: revisedTasks }] };
  assert.ok(Buffer.byteLength(JSON.stringify(segments)) > maxFrameBytes);
  let modelAssertion: unknown;
  const endpoint = await startScriptedModel(Array.from({ length: 24 }, () => (body: string) => {
    const { input } = JSON.parse(body) as { input: { role?: string; type?: string;
      content?: { text?: string }[]; output?: string }[] };
    const text = (entry: typeof input[number]) => entry.content?.map(part => part.text).join("\n") ?? "";
    const last = input.at(-1)!;
    if (text(last) === prompt) return { tool: "start_operation", args: { ...start, instructions: "x".repeat(20_000) } };
    if (last.output?.includes("Command too large for a Teg message")) return { tool: "start_operation", args: start };
    const brief = input.findLast(entry => entry.role === "user" && /^Attempt: /m.test(text(entry)));
    if (brief) {
      const attemptId = /^Attempt: (.+)$/m.exec(text(brief))![1];
      if (last === brief && text(brief).includes("Repository this Task changes:")) {
        return { tool: "report_task_outcome", args: { attemptId, result: "blocked", summary: "Need the target interface" } };
      }
      if (last === brief && text(brief).includes(revision)) {
        try {
          assert.ok(input.some(entry => entry.output === "Plan submitted to the Director."), "The previous Plan submission is in the Conversation");
          assert.ok(input.some(entry => entry.role === "user" && /^Attempt: /m.test(text(entry)) && entry !== brief && !text(entry).includes(attemptId)));
        } catch (error) { modelAssertion = error; }
        return { tool: "submit_plan", args: { attemptId, segments: [{ tasks: revisedTasks }] } };
      }
      if (last === brief) return { tool: "report_task_outcome", args: { attemptId, result: "done", summary: "Planned" } };
      if (last.output?.includes("Complete a planning Task with submit_plan")) return { tool: "submit_plan", args: {
        attemptId, segments: [{ tasks: [{ ...tasks[0], role: "unknown" }, ...tasks.slice(1)] }],
      } };
      if (last.output?.includes('Task "review-0": Role is outside')) return { tool: "submit_plan", args: { attemptId, segments } };
      return "Planned";
    }
    const noticeIndex = input.findLastIndex(entry => entry.role === "user" && /Plan version \d+ submitted\./.test(text(entry)));
    if (noticeIndex !== -1) {
      const notice = text(input[noticeIndex]);
      const [, version, file] = /Plan version (\d+) submitted\.\nAttachment in your private directory: (.+)/.exec(notice)!;
      const operationId = /^Operation: (.+)$/m.exec(notice)![1];
      const outputs = input.slice(noticeIndex + 1).filter(entry => entry.type === "function_call_output");
      if (outputs.length === 0) return { tool: "read", args: { path: file } };
      if (outputs.length === 1) {
        try { assert.deepEqual(JSON.parse(outputs[0].output!), version === "1" ? expected : revised); }
        catch (error) { modelAssertion = error; }
        return version === "1" ? { tool: "return_plan", args: { operationId, planVersion: 1, instructions: revision } }
          : { tool: "accept_plan", args: { operationId, planVersion: 2 } };
      }
    }
    return "Noted";
  }));
  t.after(() => endpoint.close());
  const env = { PATH: rex.env.PATH, TERM: "xterm-256color", PI_OFFLINE: "1", PI_TELEMETRY: "0",
    HTTPS_PROXY: "http://127.0.0.1:1", NO_PROXY: "127.0.0.1" };
  const roles = new Map([["lead", { kind: "chief" as const, env }], ["director", { kind: "director" as const, env }],
    ["planner", { kind: "specialist" as const, env }]]);
  const daemon = await startDaemon({ ...paths, recordPath: paths.record, roles, operationDefinitions: [definition],
    host: rex.host, modelLogin: scriptedLogin(endpoint.url) });
  const record = openRecord(paths.record);
  const deadline = Date.now() + 17_000;
  async function waitFor(condition: () => boolean, message: string) {
    while (!condition()) {
      assert.ok(Date.now() < deadline, `${message}: ${JSON.stringify({ tasks: record.taskStatuses(),
        agents: record.agentStatuses(), requests: endpoint.requests.length })}`);
      await delay(25);
    }
  }
  try {
    const [chief] = record.agentStatuses();
    await waitFor(() => record.agent(chief.agentId)?.state === "idle", "Chief did not connect");
    await rex.submitPrompt(session, record.agent(chief.agentId)!.blockId!, prompt);
    await waitFor(() => {
      if (modelAssertion) throw modelAssertion;
      return record.taskStatuses().some(task => task.planTask?.key === "review-0" && task.outcome === "blocked");
    }, "The Director did not accept and start the revised Plan");
    const [operation] = record.operationStatuses();
    assert.equal(record.operationStatuses().length, 1);
    const [planning, ...accepted] = record.taskStatuses();
    assert.equal(planning.outcome, "done");
    assert.equal(accepted.length, 100);
    assert.equal(accepted[0].agentId, planning.agentId);
    assert.ok(accepted.slice(1).every(task => task.state === "pending" && task.agentId === null));
    assert.deepEqual(record.latestPlan(operation.id), { version: 2, attemptId: planning.attemptId, plan: revised });
    assert.deepEqual(record.events().filter(event => event.kind === "task-assigned").map(({ agentId }) => agentId),
      [planning.agentId, planning.agentId, planning.agentId]);
    const { stdout } = await promisify(execFile)(process.execPath, [programs.cli, "status"], { env: rex.env });
    assert.match(stdout, /Plan version 2 accepted\n\s+Milestone 1: "Final"\n\s+\S+: assigned \| Role: planner \| Key: "review-0"/);
    assert.ok(stdout.includes(`Key: "review-0" | Repository: ${JSON.stringify(source)}`));
  } finally {
    await daemon.close();
    record.close();
  }
});

for (const [scenario, name] of [
  ["clean", "one Engineer completes a two-repository Plan across command Gates in the same Conversation"],
  ["dirty", "an Engineer that leaves an untracked file is not reused"],
  ["restart", "the Director amends an interrupted Task and the same Engineer uses its uncommitted draft after restart"],
  ["blocked", "the Director amends a blocked Task and the same Conversation completes it"],
  ["fix", "the Director reads a failed command Gate output and adds a fix that passes the Milestone"],
  ["addition", "Chief adds the missing consumer repository after escalation and both branches are delivered"],
  ["ci-fix", "the Director reads failed CI logs and delivers a verified fix to the same draft"],
  ["verdict", "a reviewer and QA resume their Conversations and verify a fix in two repositories"],
  ["verdict-dirty", "QA with an edited Workspace is replaced by an Agent at the exact heads"],
]) test(name, { timeout: 45_000, skip: linux }, async t => {
  const restart = scenario === "restart";
  const draft = restart || scenario === "blocked";
  const interrupted = Promise.withResolvers<string>();
  let interruptedAttempt: string | undefined;
  const dirty = scenario === "dirty";
  const needsFix = scenario === "fix";
  const ciFix = scenario === "ci-fix";
  const addition = scenario === "addition";
  const verdicts = scenario.startsWith("verdict");
  const dirtyQA = scenario === "verdict-dirty";
  const addFix = needsFix || verdicts || ciFix;
  const rex = await startPrivateRex();
  t.after(() => rex.close());
  const { paths } = rex;
  const session = await rex.createSession("teg");
  const repositories = await Promise.all(["library", "consumer"].map(async name => {
    const root = join(paths.home, name);
    await mkdir(root);
    const repo = await bareRepository(root);
    const repository = ciFix ? `https://forge.example.invalid/work/${name}` : repo.source;
    if (ciFix) {
      await mkdir(join(repo.author, ".github/workflows"), { recursive: true });
      await writeFile(join(repo.author, ".github/workflows/check.yml"), "on: push\n");
      fixtureGit(repo.author, "add", ".github");
      fixtureGit(repo.author, "commit", "-m", "Define CI");
      fixtureGit(repo.author, "push", repo.source, "main");
      fixtureGit(repo.author, "remote", "add", "origin", repository);
    }
    return { ...repo, repository, address: ciFix ? repo.author : repo.source };
  }));
  const [library, consumer] = repositories;
  if (ciFix) {
    const config = process.env.GIT_CONFIG_GLOBAL;
    t.after(() => { process.env.GIT_CONFIG_GLOBAL = config!; });
    process.env.GIT_CONFIG_GLOBAL = join(paths.home, "gitconfig");
    await writeFile(process.env.GIT_CONFIG_GLOBAL, repositories.map(({ source, repository }) =>
      `[url "${source}"]\n  insteadOf = ${repository}\n`).join(""));
  }
  const clock = ciFix ? fakeClock(Date.now()) : undefined;
  const mock = fakeForge();
  mock.jobLogs.set(100, "Expected shared API in CI");
  const forge = { ...mock.forge, async readCI({ repository, commit }: Parameters<typeof mock.forge.readCI>[0]) {
    const target = repositories.find(repo => repo.repository === repository)!;
    const failed = target === library && fixtureGit(target.source, "show", `${commit}:api.txt`) === "broken API";
    const url = repository + "/actions/runs/99";
    mock.setCI(repository, commit, [{ name: "API check", url, status: failed ? "failed" : "passed",
      ...(failed && { conclusion: "failure", failingJobs: [{ id: 100, name: "API test" }] }) }]);
    return mock.forge.readCI({ repository, commit });
  } };
  const branch = "fix/shared-api";
  const qaInstructions = dirtyQA ? "x".repeat(64 * 1024) : "Test the library and consumer";
  const goalRequest = dirtyQA ? "q".repeat(maxFrameBytes / 2 - 2) : "Plan the library and consumer";
  const definition = { name: "build", director: "director", planner: "planner", staffing: { planner: 1, engineer: 1, review: 1, qa: 1 }, reviewCycleLimit: 2,
    gates: verdicts ? [{ kind: "verdict" as const, name: "Review", role: "review", instructions: "Review the shared API" },
      { kind: "verdict" as const, name: "QA", role: "qa", instructions: qaInstructions }]
      : scenario === "clean" || needsFix ? [{ kind: "command" as const, name: "Shared API", repository: library.source,
        command: `IFS= read -r line < api.txt && test "$line" = 'shared API' && test ! -e .git || { echo 'Expected shared API'; exit 1; }`,
        timeoutMs: 8_000 }] : ciFix ? [{ kind: "command" as const, name: "API file", command: "test -s api.txt", timeoutMs: 8_000 }] : [] };
  const firstTask = { key: "library", role: "engineer", repository: library.repository, instructions: "Write the shared API", dependencies: [] };
  const secondTask = { key: "consumer", role: "engineer", repository: consumer.repository, instructions: "Use the shared API", dependencies: ["library"] };
  const segments = addition ? [{ tasks: [firstTask] }] : verdicts || ciFix ? [{ tasks: [firstTask, secondTask] }]
    : [{ milestone: "Library", tasks: [firstTask] }, { tasks: [secondTask] }];
  const prompt = "Start the library and consumer work";
  let modelAssertion: unknown;
  const endpoint = await startScriptedModel(Array.from({ length: verdicts || ciFix || addition ? 54 : needsFix ? 36 : 24 }, () => (body: string) => {
    const { input } = JSON.parse(body) as { input: { role?: string; type?: string; content?: { text?: string }[]; output?: string }[] };
    const text = (entry: typeof input[number]) => entry.content?.map(part => part.text).join("\n") ?? "";
    try {
      const last = text(input.at(-1)!);
      if (last === prompt) return { tool: "start_operation", args: { title: "Build the client", instructions: goalRequest,
        definition: definition.name, repositories: (addition ? [library] : repositories).map(({ address }) => ({ address })) } };
      if (addition && /^Operation: .+$/m.test(last)) {
        const operationId = /^Operation: (.+)$/m.exec(last)![1];
        if (last.includes("Final Milestone passed") && last.includes("planVersion 1")) {
          return { tool: "escalate_operation", args: { operationId, text: "The consumer repository is needed" } };
        }
        if (last.includes("The consumer repository is needed")) {
          return { tool: "add_operation_repository", args: { operationId, repository: { address: consumer.address, keepLocal: true } } };
        }
        if (last.includes("Repository added:")) {
          assert.ok(last.includes(consumer.repository));
          return { tool: "amend_plan", args: { operationId, planVersion: 1,
            changes: [{ kind: "add-task", at: { segment: 1 }, task: secondTask }] } };
        }
      }
      if (/Plan version 1 submitted\./.test(last)) return { tool: "accept_plan", args: { operationId: /^Operation: (.+)$/m.exec(last)![1], planVersion: 1 } };
      if (last.includes('Plan Task "library": Attempt reported blocked') ||
        (restart && last.includes('Plan Task "library": Attempt failed: Kernel restarted'))) {
        const submitted = input.find(entry => entry.role === "user" && text(entry).includes("Plan version 1 submitted."))!;
        return { tool: "amend_plan", args: { operationId: /^Operation: (.+)$/m.exec(text(submitted))![1], planVersion: 1,
          changes: [{ kind: "update-task", key: "library", instructions: "Use the API draft" }] } };
      }
      const lastMessage = input.findLastIndex(entry => entry.role === "user");
      const notice = text(input[lastMessage]);
      if ((ciFix || verdicts || addition) && /^Operation: .+$/m.test(notice)) {
        const operationId = /^Operation: (.+)$/m.exec(notice)![1];
        const outputs = input.slice(lastMessage + 1).filter(entry => entry.type === "function_call_output");
        if (notice.includes("Final Milestone passed") && !outputs.length) {
          return { tool: "report_operation_outcome", args: { operationId, planVersion: verdicts || addition ? 2 : 1, summary: "Update both APIs",
            deliveries: repositories.map(({ repository }, i) => ({ repository, branch, title: `Update API ${i}`, description: "Repair the shared API" })) } };
        }
        if (ciFix && notice.includes("Forge Gate failed.")) {
          if (!outputs.length) return { tool: "read", args: { path: /API test \(job 100\): (.+)$/m.exec(notice)![1] } };
          if (outputs.length === 1) {
            assert.match(outputs[0].output!, /Expected shared API in CI/);
            return { tool: "amend_plan", args: { operationId, planVersion: 1,
              changes: [{ kind: "add-task", at: { segment: 1 }, task: { ...firstTask, key: "fix", instructions: "Fix the shared API" } }] } };
          }
        }
      }
      if (notice.includes("Gate verification passed")) return "Noted";
      if (notice.includes("Command Gate verification failed") || notice.includes("Gate verification failed")) {
        const report = /^Attachment in your private directory: (.+)$/m.exec(notice)![1];
        const outputs = input.slice(lastMessage + 1).filter(entry => entry.type === "function_call_output");
        if (!outputs.length) return { tool: "read", args: { path: report } };
        if (verdicts && outputs.length === 1) {
          assert.match(outputs[0].output!, /Verdict Gate "Review": reject\s+Library API is broken/);
          assert.match(outputs[0].output!, /Verdict Gate "QA": accept\s+Both repositories tested/);
          return { tool: "amend_plan", args: { operationId: /^Operation: (.+)$/m.exec(notice)![1], planVersion: 1,
            changes: [{ kind: "add-task", at: { segment: 1 }, task: { ...firstTask, key: "fix", instructions: "Fix the shared API" } }] } };
        }
        if (verdicts) return "Noted";
        if (outputs.length === 1) {
          assert.match(outputs[0].output!, /Milestone "Library", round 1/);
          const file = /exit code 1\. Output: (.+)/.exec(outputs[0].output!)![1];
          return { tool: "read", args: { path: join(dirname(report), file) } };
        }
        if (outputs.length === 2) {
          assert.match(outputs[1].output!, /Expected shared API/);
          return { tool: "amend_plan", args: { operationId: /^Operation: (.+)$/m.exec(notice)![1], planVersion: 1,
            changes: [{ kind: "add-task", at: { segment: 1 }, task: { key: "fix", role: "engineer", repository: library.source,
              instructions: "Fix the shared API", dependencies: ["library"] } }] } };
        }
        return "Noted";
      }
      const taskIndex = input.findLastIndex(entry => entry.role === "user" && /^Attempt: /m.test(text(entry)));
      if (taskIndex === -1) return "Noted";
      let brief = text(input[taskIndex]);
      const attemptId = /^Attempt: (.+)$/m.exec(brief)![1];
      const outputs = input.slice(taskIndex).filter(entry => entry.type === "function_call_output");
      const attachment = /^Read the Task instructions at (.+)\.$/m.exec(brief)?.[1];
      if (attachment && dirtyQA) {
        if (!outputs.length) return { tool: "bash", args: { command: `wc -c < ${JSON.stringify(attachment)}` } };
        brief = readFileSync(attachment, "utf8");
        assert.equal(Number(outputs.shift()!.output), Buffer.byteLength(brief));
        assert.ok(brief.includes(`Gate instructions:\n${qaInstructions}\n\n`));
        assert.ok(brief.includes(`\n${goalRequest}\n\n`));
      }
      if (brief.includes("submit_plan")) return outputs.length ? "Planned" : { tool: "submit_plan", args: { attemptId, segments } };
      if (brief.includes("Use report_verdict")) {
        const qa = brief.includes('Verdict Gate "QA"');
        const firstRound = brief.includes(", round 1.");
        const gate = qa ? "QA" : "Review";
        const resumed = input.slice(0, taskIndex).some(entry => entry.role === "user" && text(entry).includes(`Verdict Gate "${gate}", round 1.`));
        assert.equal(resumed, !firstRound && !(qa && dirtyQA));
        const expected = [firstRound ? "broken API" : "shared API", "client API"];
        if (!outputs.length) {
          const commands = repositories.map(({ source, first }, index) => {
            const prefix = `${JSON.stringify(source)}: `;
            const range = brief.split("\n").find(line => line.startsWith(`${prefix}${first}..`))!;
            const head = range.slice(prefix.length + first.length + 2);
            assert.match(head, /^[a-f0-9]{40}$/);
            const location = brief.split("\n").find(line => line.startsWith(`${prefix}"`))!;
            const workspace = JSON.parse(location.slice(prefix.length)) as string;
            return `cd ${JSON.stringify(workspace)}; test "$(git rev-parse HEAD)" = '${head}'; ` +
              `test -z "$(git status --porcelain)"; test "$(cat api.txt)" = '${expected[index]}'`;
          });
          const edit = qa && dirtyQA && firstRound ? "; printf 'QA scratch' > api.txt" : "";
          return { tool: "bash", args: { command: `set -e; ${commands.join("; ")}${edit}; echo verified` } };
        }
        if (outputs.length === 1) {
          assert.equal(outputs[0].output!.trim(), "verified");
          const reject = !qa && firstRound;
          return { tool: "report_verdict", args: { attemptId, decision: reject ? "reject" : "accept",
            findings: reject ? "Library API is broken" : "Both repositories tested" } };
        }
        assert.match(outputs[1].output!, /Verdict recorded/);
        return "Reported";
      }
      const second = brief.includes("Use the shared API");
      const retry = brief.includes("Use the API draft");
      const fix = brief.includes("Fix the shared API");
      const repo = second ? consumer.repository : library.repository;
      assert.ok(brief.includes(`Repository this Task changes: ${JSON.stringify(repo)}`));
      if (!outputs.length) {
        const workspace = /^Workspace: (.+)$/m.exec(brief)![1];
        const from = brief.split("\n").find(line => line.startsWith(`${JSON.stringify(library.repository)}: `))!;
        const libraryWorkspace = JSON.parse(from.slice(`${JSON.stringify(library.repository)}: `.length)) as string;
        if (second) assert.equal(input.slice(0, taskIndex).some(entry => entry.role === "user" && text(entry).includes("Write the shared API")), !dirty && !addition);
        if (draft && !second && !retry) {
          return { tool: "bash", args: { command: `printf 'shared API\\n' > ${JSON.stringify(join(workspace, "draft.txt"))}` } };
        }
        if (retry) assert.ok(input.slice(0, taskIndex).some(entry => entry.role === "user" && text(entry).includes("Write the shared API")));
        const write = second ? verdicts || ciFix ? "printf 'client API\\n' > api.txt" : `cp ${JSON.stringify(join(libraryWorkspace, "api.txt"))} api.txt`
          : retry ? "mv draft.txt api.txt" : `printf '${addFix && !fix ? "broken API" : "shared API"}\\n' > api.txt${dirty ? "; printf 'keep me' > scratch.txt" : ""}`;
        return { tool: "bash", args: { command: `set -e; cd ${JSON.stringify(workspace)}; ${write}; git add api.txt; ` +
          `git commit -m 'Add ${second ? "consumer" : "library"} API'; git rev-parse HEAD` } };
      }
      if (outputs.length === 1) {
        if (draft && !second && !retry) {
          if (restart) {
            interruptedAttempt = attemptId;
            return interrupted.promise;
          }
          return { tool: "report_task_outcome", args: { attemptId, result: "blocked", summary: "Need approval to use the draft" } };
        }
        const commit = outputs[0].output!.trim().split("\n").at(-1);
        assert.match(commit ?? "", /^[a-f0-9]{40}$/);
        return { tool: "report_task_outcome", args: { attemptId, result: "done", summary: "Updated API", commit } };
      }
      return "Reported";
    } catch (error) { modelAssertion = error; return "Test failed"; }
  }));
  t.after(() => endpoint.close());
  const env = { PATH: rex.env.PATH, TERM: "xterm-256color", PI_OFFLINE: "1", PI_TELEMETRY: "0",
    HTTPS_PROXY: "http://127.0.0.1:1", NO_PROXY: "127.0.0.1" };
  const roles = new Map([["lead", { kind: "chief" as const, env }], ["director", { kind: "director" as const, env }],
    ["planner", { kind: "specialist" as const, env }], ["engineer", { kind: "specialist" as const, env }],
    ["review", { kind: "specialist" as const, env }], ["qa", { kind: "specialist" as const, env }]]);
  const start = () => startDaemon({ ...paths, recordPath: paths.record, roles, operationDefinitions: [definition],
    host: rex.host, modelLogin: scriptedLogin(endpoint.url),
    ...(ciFix && { clock, forge, forges: [{ host: "forge.example.invalid", kind: "github" as const }] }) });
  let daemon = await start();
  const record = openRecord(paths.record);
  const deadline = Date.now() + (verdicts || ciFix || addition ? 38_000 : needsFix ? 29_000 : 22_000);
  const tasks = () => record.taskStatuses().filter(task => task.planTask);
  async function waitFor(condition: () => boolean, message: string) {
    while (!condition()) {
      if (modelAssertion) throw modelAssertion;
      assert.ok(Date.now() < deadline, `${message}: ${JSON.stringify({ tasks: record.taskStatuses(),
        agents: record.agentStatuses(), requests: endpoint.requests.length })}`);
      await delay(25);
    }
  }
  try {
    const [chief] = record.agentStatuses();
    await waitFor(() => record.agent(chief.agentId)?.state === "idle", "Chief did not connect");
    await rex.submitPrompt(session, record.agent(chief.agentId)!.blockId!, prompt);
    if (restart) {
      await waitFor(() => !!interruptedAttempt, "The Engineer did not write the draft");
      await daemon.close();
      interrupted.resolve("Interrupted");
      daemon = await start();
      assert.equal(record.attempt(interruptedAttempt!)?.failureReason, "kernel-restart");
      assert.equal(record.agent(chief.agentId)?.launchNumber, chief.launchNumber + 1);
    }
    await waitFor(() => tasks().length === (addFix ? 3 : 2) && tasks().every(task => task.state === "done"), "The Engineer did not complete the Plan");
    if (modelAssertion) throw modelAssertion;
    const [first, second, fix] = tasks();
    assert.equal(first.agentId === second.agentId, !dirty && !addition);
    assert.notEqual(first.attemptId, second.attemptId);
    assert.equal(record.agent(second.agentId!)!.launchNumber, dirty || addition ? 1 : draft || addFix ? 3 : 2);
    assert.equal(record.operationStatuses()[0].planVersion, draft || addFix || addition ? 2 : 1);
    const libraryHead = fix?.resultCommit ?? first.resultCommit;
    if (ciFix) {
      await waitFor(() => mock.reads.some(read => read.repository === library.repository && read.commit === libraryHead), "Fixed CI was not read");
      for (let i = 0; i < 3 && record.operationStatuses()[0].state !== "ready"; i++) {
        clock!.advance(30_001);
        await daemon.renewModelTokens();
      }
      await waitFor(() => record.operationStatuses()[0].state === "ready", "Both pull requests did not become ready");
      assert.deepEqual(mock.pullRequests.map(pr => [pr.repository, pr.branch, pr.draft]),
        repositories.map(repo => [repo.repository, branch, false]));
      assert.deepEqual(mock.logReads, [{ repository: library.repository, jobId: 100 }]);
      const original = record.attempt(first.attemptId!)!.reported!.commit;
      assert.deepEqual(record.operationStatuses()[0].milestones![0].round?.heads.map(head => head.commit), [libraryHead, second.resultCommit]);
      assert.equal(record.operationStatuses()[0].milestones![0].round?.number, 2);
      assert.equal(record.events().filter(event => event.kind === "branch-pushed").length, 3);
      assert.ok(mock.reads.some(read => read.commit === original));
      assert.equal(fixtureGit(library.source, "rev-parse", branch), libraryHead);
      assert.equal(fixtureGit(consumer.source, "rev-parse", branch), second.resultCommit);
    }
    if (addition) {
      await waitFor(() => record.operationStatuses()[0].state === "ready", "Both local branches were not delivered");
      assert.deepEqual(record.operationStatuses()[0].repositories.map(work => work.localBranch?.commit),
        [libraryHead, second.resultCommit]);
    }
    if (scenario === "clean" || needsFix) {
      await waitFor(() => record.operationStatuses()[0].state === "delivering", "Command Gates did not pass");
      const milestones = record.operationStatuses()[0].milestones!;
      assert.deepEqual(milestones.map(milestone => milestone.round?.state), ["passed", "passed"]);
      assert.deepEqual(milestones.map(milestone => milestone.bases?.find(base => base.repository === library.source)?.base),
        [library.first, libraryHead]);
      assert.deepEqual(milestones.map(milestone => milestone.round?.runs.map(run => run.commit)), [[libraryHead], [libraryHead]]);
      assert.deepEqual(milestones.map(milestone => milestone.round?.number), [needsFix ? 2 : 1, 1]);
      const { stdout } = await promisify(execFile)(process.execPath, [programs.cli, "status"], { env: rex.env });
      assert.match(stdout, /Round 1: passed/);
      assert.match(stdout, /Command Gate "Shared API": passed/);
      if (needsFix) assert.match(stdout, /Round 2: passed \(2 rounds total\)/);
    }
    if (verdicts) {
      await waitFor(() => record.operationStatuses()[0].state === "ready", "Both local branches were not delivered");
      const [milestone] = record.operationStatuses()[0].milestones!;
      assert.equal(milestone.state, "passed");
      assert.equal(milestone.round?.number, 2);
      assert.deepEqual(milestone.round?.verdicts?.map(({ gate, result }) => [gate, result]), [["Review", "accept"], ["QA", "accept"]]);
      assert.deepEqual(milestone.round?.heads.map(({ commit }) => commit), [libraryHead, second.resultCommit]);
      for (const role of ["review", "qa"]) {
        const rounds = record.taskStatuses().filter(task => task.role === role);
        assert.equal(rounds.length, 2);
        assert.equal(rounds[0].agentId === rounds[1].agentId, !(role === "qa" && dirtyQA));
        assert.equal(record.agent(rounds[1].agentId!)!.launchNumber, role === "qa" && dirtyQA ? 1 : 2);
      }
      const { stdout } = await promisify(execFile)(process.execPath, [programs.cli, "status"], { env: rex.env });
      assert.match(stdout, /Verdict Gate "Review": passed/);
      assert.match(stdout, /Verdict Gate "QA": passed/);
    }
    if (modelAssertion) throw modelAssertion;
    const kept = record.keptWorkspaces();
    if (dirtyQA) {
      assert.equal(kept.length, 1);
      assert.equal(kept[0].agentId, record.taskStatuses().find(task => task.role === "qa")?.agentId);
      assert.equal(readFileSync(join(kept[0].path, "api.txt"), "utf8"), "QA scratch");
    } else if (dirty) {
      assert.equal(kept.length, 1);
      assert.equal(kept[0].agentId, first.agentId);
      assert.deepEqual(kept[0].changes, ["?? scratch.txt"]);
      assert.equal(readFileSync(join(kept[0].path, "scratch.txt"), "utf8"), "keep me");
    } else assert.deepEqual(kept, []);
    for (const [i, task] of [fix ?? first, second].entries()) {
      const { kernelDir } = repositoryPaths(paths.state, repositories[i].repository);
      const content = i === 1 && (verdicts || ciFix) ? "client API" : "shared API";
      assert.equal(fixtureGit(kernelDir, "show", `${task.resultCommit}:api.txt`), content);
      const parent = addFix && i === 0 ? record.attempt(first.attemptId!)?.reported?.commit :
        ciFix ? fixtureGit(repositories[i].source, "rev-parse", "main") : repositories[i].first;
      assert.equal(fixtureGit(kernelDir, "rev-parse", `${task.resultCommit}^`), parent);
    }
    if (verdicts || ciFix) {
      const [{ goalId }] = record.operationStatuses();
      const retiring = record.agentStatuses().filter(agent => agent.roleKind !== "chief");
      const workspaces = retiring.flatMap(({ agentId }) => repositories.flatMap(({ repository }) => {
        const workspace = record.workspace(agentId, repository);
        return workspace ? [{ ...workspace, agentId }] : [];
      }));
      for (const { path } of workspaces) assert.ok(existsSync(path));
      if (dirtyQA) assert.equal(workspaces.filter(({ agentId }) => agentId === kept[0].agentId).length, 2);
      const run = (...args: string[]) => promisify(execFile)(process.execPath, [programs.cli, ...args], { env: rex.env });
      const commits = [libraryHead!, second.resultCommit!];
      assert.ok((await run("status")).stdout.includes(`    teg accept ${goalId} ${commits.join(" ")}\n`));
      assert.equal((await run("accept", goalId, commits[1], commits[0])).stdout, `Goal ${goalId} accepted\n`);
      await waitFor(() => retiring.every(({ agentId }) => record.agent(agentId)?.state === "retired") &&
        record.events().filter(event => event.kind === "workspace-removed" || event.kind === "workspace-kept").length === workspaces.length,
      "Acceptance did not finish cleanup");
      for (const { path } of workspaces) assert.equal(existsSync(path), kept.some(workspace => workspace.path === path), path);
      assert.deepEqual((await rex.listBlocks(session)).map(block => block.block_id), [record.agent(chief.agentId)!.blockId]);
      const { stdout } = await run("status");
      assert.match(stdout, /: accepted \| Goal:/);
      assert.ok(!stdout.includes(`teg accept ${goalId}`));
      if (dirtyQA) {
        assert.match(stdout, /Kept Workspaces:\n[^\n]+\n\s+" M api\.txt"/);
        assert.equal(readFileSync(join(kept[0].path, "api.txt"), "utf8"), "QA scratch");
      } else assert.deepEqual(record.keptWorkspaces(), []);
    }
  } finally {
    await daemon.close();
    record.close();
  }
});

for (const count of [1, 2]) test(`the Planner reads ${count} start commit(s) and only the Director receives its blocker`, {
  timeout: 25_000, skip: linux,
}, async t => {
  const rex = await startPrivateRex();
  t.after(() => rex.close());
  const { paths } = rex;
  const session = await rex.createSession("teg");
  const repositories = await Promise.all(Array.from({ length: count }, async (_, i) => {
    const root = join(paths.home, `repo-${i}`);
    await mkdir(root);
    const { source, author, first, push } = await bareRepository(root);
    if (count === 1) return { address: source, source, start: first, contents: "first" };
    const name = `Author ${i}`, email = `author-${i}@example.invalid`, contents = `start-${i}`, agentsMd = `Instructions ${i}`;
    await writeFile(join(author, "AGENTS.md"), agentsMd);
    fixtureGit(author, "add", "AGENTS.md");
    fixtureGit(author, "remote", "add", "origin", source);
    fixtureGit(author, "config", "user.name", name);
    fixtureGit(author, "config", "user.email", email);
    const start = await push(contents);
    const { gitDir, workspace } = repositoryPaths(paths.state, source);
    const checkout = await git.fetchCheckout({ source: author, repository: source, gitDir });
    assert.ok(!("error" in checkout));
    const peer = workspace("earlier-agent");
    await git.createWorkspace({ gitDir, path: peer, branch: "teg/other-task/earlier-agent", commit: first, identity: checkout.identity });
    return { address: author, source, start, contents, agentsMd, name, email, peer, gitDir };
  }));
  const prompt = "Start the source review";
  const instructions = "Review the source and prepare a Plan";
  const blocker = "Planning cannot proceed without a target platform";
  const definition = { name: "review", director: "director", planner: "planner", staffing: { planner: 1 }, reviewCycleLimit: 2, gates: [] };
  const endpoint = await startScriptedModel(Array.from({ length: 16 }, () => (body: string) => {
    const { input } = JSON.parse(body) as { input: { role?: string; type?: string;
      content?: { text?: string }[]; output?: string }[] };
    const text = (entry: typeof input[number]) => entry.content?.map(part => part.text).join("\n") ?? "";
    if (text(input.at(-1)!) === prompt) return { tool: "start_operation", args: { title: "Review source", instructions,
      definition: definition.name, repositories: repositories.map(({ address }) => ({ address })) } };
    const taskIndex = input.findLastIndex(entry => entry.role === "user" && /^Attempt: /m.test(text(entry)));
    if (taskIndex === -1) return "Noted";
    const brief = text(input[taskIndex]);
    const outputs = input.slice(taskIndex).filter(entry => entry.type === "function_call_output");
    if (outputs.length === 0) {
      assert.ok(brief.includes(instructions));
      assert.match(brief, /uncommitted or untracked/);
      if (count === 1) return { tool: "bash", args: { command: "set -e; cat file.txt; printf '\\n'; git rev-parse HEAD" } };
      assert.match(brief, /read AGENTS\.md in each Workspace/);
      const commands = repositories.map(({ source, peer, gitDir }) => {
        const line = brief.split("\n").find(line => line.startsWith(`${JSON.stringify(source)}: `));
        assert.ok(line, `No Workspace listed for ${source}`);
        const path = JSON.parse(line.slice(JSON.stringify(source).length + 2)) as string;
        const protectedFiles = [join(peer!, "file.txt"), join(gitDir!, "hooks", "pre-commit"),
          join(gitDir!, "config"), join(gitDir!, "identities", path.split("/").at(-1)!)];
        return `cd ${JSON.stringify(path)}; cat file.txt; echo; cat AGENTS.md; echo; git rev-parse HEAD; ` +
          protectedFiles.map(file => `if (echo probe >> ${JSON.stringify(file)}) 2>/dev/null; then exit 90; fi; `).join("") +
          "git commit -q --allow-empty -m 'Check repository identity'; git log -1 --format='%an <%ae> / %cn <%ce>'";
      });
      return { tool: "bash", args: { command: ["set -e", 'test "$PWD" = "$HOME"', ...commands].join("; ") } };
    }
    if (outputs.length === 1) {
      const expected = repositories.flatMap(({ contents, agentsMd, start, name, email }) => count === 1 ? [contents, start]
        : [contents, agentsMd, start, `${name} <${email}> / ${name} <${email}>`]);
      assert.deepEqual(outputs[0].output!.trim().split("\n"), expected);
      return { tool: "report_task_outcome", args: { attemptId: /^Attempt: (.+)$/m.exec(brief)![1], result: "blocked", summary: blocker } };
    }
    return "Reported";
  }));
  t.after(() => endpoint.close());
  const env = { PATH: rex.env.PATH, TERM: "xterm-256color", PI_OFFLINE: "1", PI_TELEMETRY: "0",
    HTTPS_PROXY: "http://127.0.0.1:1", NO_PROXY: "127.0.0.1" };
  const roles = new Map([["lead", { kind: "chief" as const, env }], ["director", { kind: "director" as const, env }],
    ["planner", { kind: "specialist" as const, env }]]);
  const daemon = await startDaemon({ ...paths, recordPath: paths.record, roles, operationDefinitions: [definition],
    host: rex.host, modelLogin: scriptedLogin(endpoint.url) });
  const record = openRecord(paths.record);
  const deadline = Date.now() + 17_000;
  async function waitFor(condition: () => boolean, message: string) {
    while (!condition()) {
      assert.ok(Date.now() < deadline, `${message}: ${JSON.stringify({ tasks: record.taskStatuses(),
        agents: record.agentStatuses(), requests: endpoint.requests.length })}`);
      await delay(25);
    }
  }
  try {
    const [chief] = record.agentStatuses();
    await waitFor(() => record.agent(chief.agentId)?.state === "idle", "Chief did not connect");
    await rex.submitPrompt(session, record.agent(chief.agentId)!.blockId!, prompt);
    await waitFor(() => record.agentStatuses().filter(agent => agent.state === "stopped").length === 2 &&
      endpoint.requests.some(request => request.body.includes(`Attempt reported blocked: ${blocker}`)), "Planner or Director did not finish");
    const [{ id: operationId, directorId }] = record.operationStatuses();
    const [task] = record.taskStatuses();
    assert.equal(record.agent(task.agentId!)?.state, "stopped");
    assert.equal(record.agent(directorId)?.state, "stopped");
    assert.deepEqual((await rex.listBlocks(session)).map(block => block.block_id), [record.agent(chief.agentId)!.blockId]);
    assert.equal(record.attempt(task.attemptId!)?.outcome, "blocked");
    const notice = endpoint.requests.filter(request => request.body.includes(`Attempt reported blocked: ${blocker}`));
    assert.equal(notice.length, 1);
    assert.ok(notice[0].body.includes(`Operation: ${operationId}`));
    const { stdout } = await promisify(execFile)(process.execPath, [programs.cli, "status"], { env: rex.env });
    const [operations, otherTasks] = stdout.split("Operations:\n")[1].split("Tasks:\n");
    assert.ok(operations.includes(`  ${operationId}: planning`));
    assert.ok(operations.split("\n").some(line => line.startsWith(`    ${task.id}:`) && line.includes("Outcome: blocked")));
    assert.ok(!otherTasks.includes(task.id));
  } finally {
    await daemon.close();
    record.close();
  }
});

test("Chief sends a Task back to a stopped Specialist and its Conversation delivers a second commit", {
  timeout: 25_000, skip: linux,
}, async t => {
  const rex = await startPrivateRex();
  t.after(() => rex.close());
  const { paths } = rex;
  const session = await rex.createSession("teg");
  const { source } = await bareRepository(paths.home);
  const initial = "Write the first revision";
  const instructions = "Write the second revision";
  const prompt = "Send the Task back for revision";
  let taskId: string;
  const endpoint = await startScriptedModel(Array.from({ length: 16 }, () => (body: string) => {
    const { input } = JSON.parse(body) as { input: { role?: string; type?: string;
      content?: { text?: string }[]; output?: string }[] };
    const text = (entry: typeof input[number]) => entry.content?.map(part => part.text).join("\n") ?? "";
    const taskIndex = input.findLastIndex(entry => entry.role === "user" && /^Attempt: /m.test(text(entry)));
    if (taskIndex === -1) {
      const promptIndex = input.findIndex(entry => entry.role === "user" && text(entry).includes(prompt));
      if (promptIndex !== -1 && !input.slice(promptIndex).some(entry => entry.type === "function_call_output")) {
        return { tool: "send_back_task", args: { taskId, instructions } };
      }
      return "Noted";
    }
    const task = text(input[taskIndex]);
    const attemptId = /^Attempt: (.+)$/m.exec(task)![1];
    const outputs = input.slice(taskIndex).filter(entry => entry.type === "function_call_output");
    if (outputs.length === 0) {
      const revision = task.includes(instructions) ? "second" : "first";
      if (revision === "second") assert.ok(input.slice(0, taskIndex).some(entry => entry.role === "user" && text(entry).includes(initial)));
      return { tool: "bash", args: { command: `set -e; echo ${revision} >file.txt; git add file.txt; ` +
        `git commit -m 'Write ${revision} revision'; git rev-parse HEAD` } };
    }
    if (outputs.length === 1) {
      const commit = outputs[0].output!.trim().split("\n").at(-1);
      assert.match(commit ?? "", /^[a-f0-9]{40}$/);
      return { tool: "report_task_outcome", args: { attemptId, result: "done", summary: "Updated file", commit } };
    }
    return "Reported";
  }));
  t.after(() => endpoint.close());
  const env = { PATH: rex.env.PATH, TERM: "xterm-256color", PI_OFFLINE: "1", PI_TELEMETRY: "0",
    HTTPS_PROXY: "http://127.0.0.1:1", NO_PROXY: "127.0.0.1" };
  const roles = new Map([["lead", { kind: "chief" as const, env }], ["engineer", { kind: "specialist" as const, env }]]);
  const daemon = await startDaemon({ ...paths, recordPath: paths.record, roles, host: rex.host, modelLogin: scriptedLogin(endpoint.url) });
  const record = openRecord(paths.record);
  try {
    const [chief] = record.agentStatuses();
    const created = await daemon.createGoal({ title: "Update file", role: "engineer", instructions: initial,
      repository: { address: source, branch: "fix/file" } });
    assert.ok(created.ok);
    taskId = created.value.taskId;
    const goal = () => record.goalStatuses()[0];
    const deadline = Date.now() + 15_000;
    async function waitFor(condition: () => boolean, message: string) {
      while (!condition()) {
        assert.ok(Date.now() < deadline, `${message}: ${JSON.stringify({ goal: goal(), task: daemon.task(taskId),
          agents: record.agentStatuses(), modelRequests: endpoint.requests.length })}`);
        await delay(25);
      }
    }
    await waitFor(() => goal().state === "ready" && daemon.agent(chief.agentId)?.state === "idle", "First delivery or Chief missing");
    const first = goal().resultCommit!;
    const firstAttempt = daemon.attempt(daemon.task(taskId)!.attemptId!)!;
    await waitFor(() => daemon.agent(firstAttempt.agentId)?.state === "stopped", "Specialist did not stop");
    const agent = daemon.agent(firstAttempt.agentId)!;
    const chiefBlock = daemon.agent(chief.agentId)!.blockId!;
    assert.deepEqual((await rex.listBlocks(session)).map(block => block.block_id), [chiefBlock]);
    await rex.submitPrompt(session, chiefBlock, prompt);
    await waitFor(() => goal().state === "ready" && goal().resultCommit !== first, "Second delivery missing");
    const second = goal().resultCommit!;
    const attempt = daemon.attempt(daemon.task(taskId)!.attemptId!)!;
    assert.notEqual(attempt.id, firstAttempt.id);
    assert.equal(attempt.agentId, agent.agentId);
    assert.equal(daemon.agent(agent.agentId)?.launchNumber, agent.launchNumber + 1);
    assert.deepEqual(daemon.agent(agent.agentId)?.spec, agent.spec);
    const workspace = agent.spec.workspace!.path;
    assert.equal(fixtureGit(workspace, "rev-parse", `${second}^`), first);
    assert.equal(fixtureGit(workspace, "rev-parse", "refs/heads/fix/file"), second);
    assert.equal(fixtureGit(workspace, "show", `${second}:file.txt`), "second");
    const globalIdentity = "Fixture Author <author@example.invalid>";
    for (const commit of [first, second]) {
      assert.equal(fixtureGit(workspace, "show", "-s", "--format=%an <%ae> / %cn <%ce>", commit), `${globalIdentity} / ${globalIdentity}`);
    }
    const sessions = join(agent.spec.agentDir, "sessions");
    const [file, ...others] = readdirSync(sessions, { recursive: true, encoding: "utf8" }).filter(path => path.endsWith(".jsonl"));
    assert.deepEqual(others, []);
    const entries = readFileSync(join(sessions, file), "utf8").split("\n").slice(0, -1).map(line => JSON.parse(line));
    const taskMessages = entries.filter(entry => entry.customType === "teg-task");
    assert.equal(taskMessages.length, 2);
    assert.match(taskMessages[1].content, new RegExp(instructions));
  } finally {
    record.close();
    await daemon.close();
  }
});

test("a configured Specialist loads its extension without exposing the rest of the home", {
  timeout: 20_000, skip: linux,
}, async t => {
  const rex = await startPrivateRex();
  t.after(() => rex.close());
  const endpoint = await startScriptedModel(["Ready"]);
  t.after(() => endpoint.close());
  const { paths } = rex;
  const { config, configFile } = tegPaths(paths.home);
  const extension = join(config, "specialist.ts");
  const sibling = join(config, "unrelated.txt");
  const secret = join(paths.home, "private.txt");
  const instructions = "# Specialist instructions\n" + "Review the blue ledger before answering.\n".repeat(420) + "End of instructions.";
  await mkdir(config, { recursive: true });
  await writeFile(join(config, "specialist.md"), instructions);
  for (const canary of [secret, sibling]) await writeFile(canary, "not available to Pi");
  await writeFile(extension, `
    import { closeSync, openSync, writeFileSync } from "node:fs";
    function canOpen(file, mode) {
      try { closeSync(openSync(file, mode)); return true; }
      catch (error) { if (["ENOENT", "EACCES", "EPERM", "EROFS"].includes(error.code)) return false; throw error; }
    }
    export default function(pi) {
      pi.on("session_start", () => {
        writeFileSync(process.env.HOME + "/role-extension.json", JSON.stringify({
          writable: canOpen(${JSON.stringify(extension)}, "r+"),
          sibling: canOpen(${JSON.stringify(sibling)}, "r"),
          home: canOpen(${JSON.stringify(secret)}, "r"),
        }));
      });
    }
  `);
  await writeFile(configFile, JSON.stringify({ checkouts: [], roles: [{
    name: "lead", kind: "chief", instructions: "specialist.md",
    model: { provider: "openai-codex", id: "gpt-6.2-sol", thinking: "high" },
  }, {
    name: "reviewer", kind: "specialist", instructions: "specialist.md", extensions: [extension],
    model: { provider: "openai-codex", id: "gpt-6.2-sol", thinking: "high" },
  }] }));
  const modelLogin = scriptedLogin(endpoint.url);
  const daemon = await startDaemon({ ...paths, root: paths.home, recordPath: paths.record, modelLogin, host: { ...rex.host,
    createBlock: request => rex.host.createBlock({ ...request, command: ["sh", "-c",
      'log=$1; shift; exec "$@" 2>"$log"', "sh", paths.agentLog, ...request.command] }),
  } });
  try {
    // Launch from the startup snapshot, not from the source file inside the sandbox.
    await writeFile(join(config, "specialist.md"), "Changed after startup.");
    const task = await daemon.createGoal({ title: "Check the ledger", role: "reviewer", instructions: "Check the ledger." });
    assert.ok(task.ok);
    const deadline = Date.now() + 8000;
    while (!endpoint.requests[0]?.body && Date.now() < deadline) await delay(25);
    assert.ok(endpoint.requests[0]?.body, await readFile(paths.agentLog, "utf8"));
    const attempt = daemon.attempt(daemon.task(task.value.taskId)!.attemptId!)!;
    const { agentDir } = daemon.agent(attempt.agentId)!.spec;
    const result = await readFile(join(agentDir, "role-extension.json"), "utf8").catch(() => undefined);
    assert.ok(result, await readFile(paths.agentLog, "utf8"));
    assert.deepEqual(JSON.parse(result), { writable: false, sibling: false, home: false });
    const request = JSON.parse(endpoint.requests[0].body);
    const developerMessages = request.input.filter((item: { role?: string }) => item.role === "developer");
    const escapedInstructions = JSON.stringify(instructions).slice(1, -1);
    assert.ok(developerMessages.some((item: unknown) => JSON.stringify(item).includes(escapedInstructions)));
    assert.equal(request.model, "gpt-6.2-sol");
    assert.equal(request.reasoning.effort, "high");
  } finally { await daemon.close(); }
});

test("a hidden Specialist corrects a rejected report and delivers a Workspace commit", {
  timeout: 20_000, skip: linux,
}, async t => {
  const rex = await startPrivateRex();
  t.after(() => rex.close());
  let reportedCommit: string | undefined;
  let attemptId: string | undefined;
  const endpoint = await startScriptedModel([{ tool: "bash", args: {
    command: "set -e; printf 'updated\\n' >file.txt; git add file.txt; " +
      "git commit -m 'Update file'; git rev-parse HEAD",
  } }, body => {
    const request = JSON.parse(body);
    const messages = request.input.filter((item: { role?: string }) => item.role === "user");
    const text = messages.flatMap((item: { content: { text?: string }[] }) => item.content)
      .map((part: { text?: string }) => part.text).join("\n");
    attemptId = /^Attempt: (.+)$/m.exec(text)?.[1];
    const toolResult = request.input.find((item: { type: string }) => item.type === "function_call_output");
    reportedCommit = toolResult?.output.trim().split("\n").at(-1);
    assert.ok(attemptId);
    assert.match(reportedCommit ?? "", /^[a-f0-9]{40}$/);
    return { tool: "report_task_outcome", args: { attemptId: "wrong-attempt", result: "done", summary: "Updated file.txt" } };
  }, body => {
    const request = JSON.parse(body);
    const rejected = request.input.find((item: { type: string; call_id?: string }) =>
      item.type === "function_call_output" && item.call_id === "fixture_1");
    assert.match(rejected?.output ?? "", /Task outcome rejected: not-current-attempt/);
    return { tool: "report_task_outcome", args: { attemptId, result: "done", summary: "Updated file.txt", commit: reportedCommit } };
  }, "Task reported"]);
  t.after(() => endpoint.close());
  const { paths } = rex;
  const rexSession = await rex.createSession("teg");
  const { author, source, first } = await bareRepository(paths.root);
  fixtureGit(author, "remote", "add", "origin", source);
  fixtureGit(author, "config", "user.name", "Checkout Author");
  fixtureGit(author, "config", "user.email", "checkout@example.invalid");
  const extension = fileURLToPath(new URL("./agent-wrong-attempt.ts", import.meta.url));
  const roles = new Map([["engineer", { extensions: [extension], env: {
    PATH: rex.env.PATH, TERM: "xterm-256color", PI_OFFLINE: "1", PI_TELEMETRY: "0",
    HTTPS_PROXY: "http://127.0.0.1:1", NO_PROXY: "127.0.0.1",
  } }]]);
  const { modelLogin } = fakeModelLogin(async ({ agentDirs }) => {
    const claim = Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "fixture" } })).toString("base64url");
    const expires = Date.now() + 3_600_000;
    for (const dir of agentDirs) {
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "auth.json"), JSON.stringify({ "openai-codex": {
        type: "oauth", access: `fixture.${claim}.test`, refresh: "not-issued-by-teg", expires,
      } }));
      await writeFile(join(dir, "models.json"), JSON.stringify({ providers: { "openai-codex": { baseUrl: endpoint.url } } }));
      await writeFile(join(dir, "settings.json"), JSON.stringify({ transport: "sse" }));
    }
    return { expires };
  });
  const daemon = await startDaemon({ ...paths, recordPath: paths.record, roles, modelLogin, host: { ...rex.host,
    createBlock: request => rex.host.createBlock({ ...request, command: ["sh", "-c",
      'log=$1; shift; exec "$@" 2>"$log"', "sh", paths.agentLog, ...request.command] }),
  } });
  const record = openRecord(paths.record);
  try {
    const instructions = "Update file.txt and report the commit.";
    const task = await daemon.createGoal({ title: "Update file.txt", role: "engineer", instructions,
      repository: { address: author, branch: "fix/file" } });
    assert.ok(task.ok);
    const attempt = daemon.attempt(daemon.task(task.value.taskId)!.attemptId!);
    assert.ok(attempt);
    const agent = daemon.agent(attempt.agentId)!;
    const [block, ...extra] = await rex.listBlocks(rexSession);
    assert.deepEqual(extra, []);
    assert.equal(block.block_id, agent.blockId);
    assert.equal(block.placement, "detached");
    assert.equal(block.window_id ?? null, null);

    const deadline = Date.now() + 8000;
    let conversationFile: string;
    for (;;) {
      const ack = record.events().find(event => event.kind === "message-acknowledged");
      if (ack && "messageId" in ack) {
        // Observe the file synchronously on the first observation of the committed acknowledgement.
        const files = readdirSync(join(agent.spec.agentDir, "sessions"), { recursive: true, encoding: "utf8" });
        const [file, ...others] = files.filter(path => path.endsWith(".jsonl"));
        assert.ok(file);
        assert.deepEqual(others, []);
        conversationFile = join(agent.spec.agentDir, "sessions", file);
        const entries = readFileSync(conversationFile, "utf8").trimEnd().split("\n")
          .map(line => JSON.parse(line));
        const stored = entries.filter(entry => entry.type === "custom_message" && entry.details?.id === ack.messageId);
        assert.equal(stored.length, 1);
        assert.ok(stored[0].content.includes(instructions));
        break;
      }
      assert.ok(Date.now() < deadline, "the kernel did not record the acknowledgement");
      await delay(20);
    }
    assert.ok(endpoint.requests[0]?.body.includes(instructions));
    assert.ok(endpoint.requests[0].body.includes("Do not mention Teg or any Goal, Task, attempt, or Agent ID"));
    assert.ok(endpoint.requests[0].body.includes(task.value.taskId));
    assert.ok(endpoint.requests[0].body.includes(attempt.id));
    assert.ok(endpoint.requests[0].body.includes(agent.spec.workspace!.path));
    while (!record.events().some(event => event.kind === "outcome-reported")) {
      assert.ok(Date.now() < deadline, `the kernel did not receive the report: ${await readFile(paths.agentLog, "utf8")}`);
      await delay(20);
    }
    const entries = readFileSync(conversationFile, "utf8").split("\n").slice(0, -1).map(line => JSON.parse(line));
    assert.deepEqual(entries.filter(entry => entry.type === "custom" && entry.customType === "teg-report" &&
      entry.data?.kind === "report-outcome").map(entry => entry.data),
      [{ version: 1, kind: "report-outcome", sequence: 1, attemptId: "wrong-attempt",
        result: "done", summary: "Updated file.txt" },
      { version: 1, kind: "report-outcome", sequence: 2, attemptId: attempt.id,
        result: "done", summary: "Updated file.txt", commit: reportedCommit }]);
    while (daemon.task(task.value.taskId)?.state !== "done") {
      assert.ok(Date.now() < deadline, "the kernel did not accept the commit");
      await delay(20);
    }
    const completed = daemon.workRepository(task.value.taskId)!;
    assert.ok(reportedCommit);
    assert.notEqual(reportedCommit, first);
    assert.equal(completed.resultCommit, reportedCommit);
    const { kernelDir } = repositoryPaths(paths.state, completed.checkout!.repository);
    assert.equal(fixtureGit(kernelDir, "show", `${reportedCommit}:file.txt`), "updated");
    const checkoutIdentity = "Checkout Author <checkout@example.invalid>";
    assert.equal(fixtureGit(kernelDir, "show", "-s", "--format=%an <%ae> / %cn <%ce>", reportedCommit),
      `${checkoutIdentity} / ${checkoutIdentity}`);
    assert.match(await readFile(paths.agentLog, "utf8"), /Teg: kernel rejected report 99/);
  } finally {
    record.close();
    await daemon.close();
  }
});

test("a stale launcher exits without starting Pi or creating its Conversation directory", {
  timeout: 10_000,
}, async t => {
  const rex = await startPrivateRex();
  t.after(() => rex.close());
  const { paths } = rex;
  const rexSession = await rex.createSession("teg");
  await writeFile(join(paths.piProfile, "pi"), '#!/bin/sh\n: > "$HOME/pi-started"\n', { mode: 0o700 });
  const roles = new Map([["engineer", { env: { PATH: `${paths.piProfile}:${rex.env.PATH}` } }]]);
  const ids = ["probe-1", "agent-1", "a11a1b37-7cea-4f4a-9a05-de7df8010303", "effect-1", "effect-2"];
  // Seed the Record with the newest launch but no connected process to mask a stale-launch check.
  await mkdir(paths.state, { recursive: true });
  const record = openRecord(paths.record);
  let agentDir: string;
  try {
    const kernel = createKernel(record, { roles, clock: fakeClock(), newId: () => ids.shift()!,
      home: paths.home, agentsDirectory: agentsDirectory(paths.state),
      agentDirectory: id => agentDirectory(paths.state, id),
      workspaceDirectory: (repo, agent) => repositoryPaths(paths.state, repo).workspace(agent) });
    passStartupProbe(kernel);
    assert.ok(kernel.launch({ role: "engineer" }).ok);
    assert.ok(kernel.modelTokenFinished("effect-1", { expires: Date.now() + 3_600_000 }).ok);
    assert.ok(kernel.blockCreated("effect-1", "block:first").ok);
    assert.ok(kernel.launch({ agentId: "agent-1" }).ok);
    assert.ok(kernel.modelTokenFinished("effect-2", { expires: Date.now() + 3_600_000 }).ok);
    assert.ok(kernel.blockCreated("effect-2", "block:latest").ok);
    agentDir = record.agent("agent-1")!.spec.agentDir;
  } finally { record.close(); }
  const daemon = await startDaemon({ ...paths, recordPath: paths.record, roles, host: rex.host });
  try {
    await assert.rejects(promisify(execFile)(process.execPath, [programs.launcher, paths.launcherSocket, "agent-1", "1"],
      { env: rex.env, cwd: paths.home, timeout: 5000 }), { code: 1, stderr: /Launch rejected: launch-mismatch/ });
    await assert.rejects(stat(join(agentDir, "pi-started")), { code: "ENOENT" });
    await assert.rejects(stat(agentDir), { code: "ENOENT" });
    assert.deepEqual(await rex.listBlocks(rexSession), []);
  } finally { await daemon.close(); }
});
