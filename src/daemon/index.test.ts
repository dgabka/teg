import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { execFile, execFileSync, spawn } from "node:child_process";
import { mkdtemp, mkdir, readFile, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createConnection, createServer as createSocketServer } from "node:net";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { git } from "../adapters/git/index.ts";
import { piModelLogin } from "../adapters/model-login/index.ts";
import { agentsDirectory, programs, repositoryPaths, testPaths, testRootPrefix } from "../paths.ts";
import { decode, encode, lines, maxFrameBytes, messages, receive, version } from "../protocol/index.ts";
import { createKernel } from "../kernel/index.ts";
import { openRecord } from "../record/index.ts";
import { bareRepository, fakeClock, fakeForge, fakeHost, fakeModelLogin, fakeSandbox, fixtureGit, fixtureGitConfig, passStartupProbe } from "../testkit/index.ts";
import { startDaemon } from "./index.ts";

process.env.GIT_CONFIG_GLOBAL = fixtureGitConfig;
process.env.GIT_CONFIG_NOSYSTEM = "1";

const roles = new Map([["engineer", { env: {} }]]);
const exec = promisify(execFile);
const cli = (paths: ReturnType<typeof testPaths>, ...args: string[]) => exec(process.execPath, [programs.cli, ...args], {
  env: { ...process.env, HOME: paths.root, XDG_RUNTIME_DIR: paths.runtime }, timeout: 5000,
});

const status = (paths: ReturnType<typeof testPaths>) => cli(paths, "status");

const plan = { role: "engineer", title: "Make a plan", instructions: "Make a plan" };
const editGoal = (address: string, startCommit: string, branch = "fix/file") => ({
  role: "engineer", title: "Edit file.txt.", instructions: "Edit file.txt.", repository: { address, startCommit, branch },
});

function options(paths: ReturnType<typeof testPaths>) {
  return { roles, launcherSocket: paths.launcherSocket, userSocket: paths.userSocket, rexSocket: paths.rexSocket,
    state: paths.state, recordPath: paths.record, home: paths.home, agentsDirectory: agentsDirectory(paths.state),
    modelLogin: fakeModelLogin().modelLogin, sandbox: fakeSandbox() };
}

test("startup loads the configured Specialist and Checkout into the launch specification", async t => {
  const root = await realpath(await mkdtemp(testRootPrefix()));
  t.after(() => rm(root, { recursive: true, force: true }));
  const paths = testPaths(root);
  const checkout = join(root, "checkout");
  await Promise.all([paths.runtime, paths.config, checkout].map(path => mkdir(path, { recursive: true })));
  const instructions = "# Engineer\nReview before editing.\n";
  await writeFile(join(paths.config, "engineer.md"), instructions);
  const model = { provider: "github-copilot", id: "gpt-5.4", thinking: "high" };
  const extensions = [join(checkout, "extension.ts")];
  await writeFile(extensions[0], "export default function () {}\n");
  const mcpServers = { tools: { command: "node", args: [join(checkout, "server.ts")] } };
  await writeFile(join(paths.config, "config.json"), JSON.stringify({ checkouts: [checkout], roles: [
    { name: "lead", kind: "chief", model, instructions: "engineer.md" },
    { name: "reviewer", kind: "specialist", model, instructions: "engineer.md", extensions, mcpServers, localSockets: false },
  ] }));
  const { roles: _roles, ...wiring } = options(paths);
  const { modelLogin, requests } = fakeModelLogin();
  const { host, blocks } = fakeHost();
  const startup = { ...wiring, root, modelLogin, host };
  const daemon = await startDaemon(startup);
  try {
    const launch = await daemon.launch({ role: "reviewer" });
    assert.ok(launch.ok);
    const agent = daemon.agent(launch.value.agentId)!;
    assert.equal(agent.roleKind, "specialist");
    assert.equal(requests[1].provider, "github-copilot");
    assert.deepEqual([...blocks.values()].map(block => block.visible), [true, false]);
    const { stdout } = await status(paths);
    assert.match(stdout, /Role kind: chief/);
    assert.match(stdout, /Role kind: specialist/);
    assert.deepEqual(agent.spec.model, model);
    assert.equal(agent.spec.instructions, instructions);
    assert.deepEqual(agent.spec.extensions, extensions);
    assert.deepEqual(agent.spec.mcpServers, mcpServers);
    assert.deepEqual(agent.spec.confinement.readOnly, [checkout, ...extensions]);
    assert.equal(agent.spec.confinement.localSockets, false);
  } finally { await daemon.close(); }
  const [oldChief, specialist] = blocks.keys();
  const restarted = await startDaemon(startup);
  try {
    assert.ok(!blocks.has(oldChief));
    assert.ok(!blocks.has(specialist));
    assert.deepEqual([...blocks.values()].map(block => block.visible), [true]);
  } finally { await restarted.close(); }
});

test("Chief reads the configured forge Gate waiver grant but not verdict instructions", async t => {
  const root = await mkdtemp(testRootPrefix());
  t.after(() => rm(root, { recursive: true, force: true }));
  const paths = testPaths(root);
  await Promise.all([paths.runtime, paths.config].map(path => mkdir(path, { recursive: true })));
  const model = { provider: "openai-codex", id: "gpt-6.2-sol", thinking: "low" };
  const definition = { name: "review", director: "lead", planner: "engineer", staffing: { engineer: 1 },
    reviewCycleLimit: 2, allowForgeGateWaiver: true };
  const gate = { name: "review diff", kind: "verdict", role: "engineer" };
  await writeFile(join(paths.config, "role.md"), "# Role\n");
  await writeFile(join(paths.config, "review.md"), "é".repeat(32 * 1024)); // Exactly 64 KiB.
  await writeFile(paths.configFile, JSON.stringify({ checkouts: [], roles: [
    { name: "chief", kind: "chief", model, instructions: "role.md" },
    { name: "lead", kind: "director", model, instructions: "role.md" },
    { name: "engineer", kind: "specialist", model, instructions: "role.md" },
  ], operationDefinitions: [{ ...definition, gates: [{ ...gate, instructions: "review.md" }] }] }));
  const { roles: _roles, ...wiring } = options(paths);
  const daemon = await startDaemon({ ...wiring, root, host: fakeHost().host });
  const socket = createConnection(paths.launcherSocket);
  try {
    const record = openRecord(paths.record);
    const { agentId, launchNumber } = record.agentStatuses().find(agent => agent.roleKind === "chief")!;
    record.close();
    const reader = lines(socket);
    socket.write(encode({ version, kind: "launch-request", agentId, launchNumber }));
    await receive(messages.launchSpec, reader);
    socket.write(encode({ version, kind: "hello", agentId, launchNumber }));
    await receive(messages.helloReply, reader);
    socket.write(encode({ version, kind: "list-goals" }));
    const legacy = { version, kind: "goals-reply", roles: ["engineer"], goals: [], truncated: false };
    assert.deepEqual(await receive(messages.goalsReply, reader), legacy);
    socket.write(encode({ version, kind: "list-goals", includeOperationDefinitions: true }));
    assert.deepEqual(await receive(messages.goalsReply, reader), {
      ...legacy, operationDefinitions: [{ ...definition, gates: [gate] }],
    });
  } finally { socket.destroy(); await daemon.close(); }
});

test("an overflowing Operation receipt and Director request use complete, replayable attachments", { timeout: 15_000 }, async t => {
  const root = await mkdtemp(testRootPrefix());
  t.after(() => rm(root, { recursive: true, force: true }));
  const paths = testPaths(root);
  await mkdir(paths.runtime);
  const names = Array.from({ length: 100 }, (_, i) => `Unmatched ${i} ${"x".repeat(200)}`);
  const definition = { name: "review", director: "director", planner: "engineer", staffing: { engineer: 1 }, reviewCycleLimit: 2,
    gates: [...names.map(name => ({ name, kind: "command" as const, command: "true", repository: "https://github.com/acme/other" })),
      { name: "Inspect the diff", kind: "verdict" as const, role: "engineer", instructions: "é".repeat(32 * 1024) }] };
  const repositories = Array.from({ length: 20 }, (_, i) => ({ address: join(root, `repository-${i}`), keepLocal: i === 0 }));
  fixtureGit(root, "init", "--bare", repositories[0].address);
  const request = { version, kind: "start-operation", sequence: 1, title: "Inspect the libraries", definition: definition.name,
    instructions: "x".repeat(maxFrameBytes / 2 - 2), repositories };
  repositories.at(-1)!.address += "x".repeat(maxFrameBytes - (Buffer.byteLength(encode(request)) - 1));
  assert.equal(Buffer.byteLength(encode(request)) - 1, maxFrameBytes);
  const { host, blocks } = fakeHost();
  const wiring = { ...options(paths), host,
    roles: new Map([["engineer", { kind: "specialist" as const, env: {} }], ["chief", { kind: "chief" as const, env: {} }],
      ["director", { kind: "director" as const, env: {} }]]) };
  async function connect({ agentId, launchNumber }: { agentId: string; launchNumber: number }) {
    const identity = { agentId, launchNumber };
    const socket = createConnection(paths.launcherSocket);
    const reader = lines(socket);
    socket.write(encode({ ...identity, version, kind: "launch-request" }));
    const spec = await receive(messages.launchSpec, reader);
    socket.write(encode({ ...identity, version, kind: "hello" }));
    await receive(messages.helloReply, reader);
    return { socket, reader, spec };
  }
  async function start(edited: boolean) {
    const daemon = await startDaemon({ ...wiring, operationDefinitions: edited ? [{ ...definition, gates: [] }] : [definition] });
    try {
      const record = openRecord(paths.record);
      try {
        const chief = await connect(record.agentStatuses().find(agent => agent.roleKind === "chief")!);
        chief.socket.write(encode(request));
        let receipt;
        let notice;
        while (!receipt) {
          const { value } = await chief.reader.next();
          assert.ok(value);
          const message = JSON.parse(value);
          if (message.kind === "report-receipt") receipt = decode(messages.reportReceipt, value);
          else notice = decode(messages.operationNotice, value);
        }
        assert.ok(receipt.status === "applied" && receipt.result && "nonApplicableGatesFile" in receipt.result);
        assert.equal(receipt.result.nonApplicableGateCount, names.length);
        const file = join(chief.spec.agentDir, receipt.result.nonApplicableGatesFile);
        assert.deepEqual(JSON.parse(await readFile(file, "utf8")), names);
        assert.equal((await stat(file)).mode & 0o777, 0o600);
        const [operation, ...others] = record.operationStatuses();
        assert.deepEqual(others, []);
        assert.deepEqual(operation.nonApplicableGates, names);
        if (!edited) {
          await daemon.renewModelTokens();
          const director = await connect(daemon.agent(operation.directorId)!);
          assert.deepEqual([...blocks.values()].map(block => block.visible), [true, false]);
          assert.equal(director.spec.workspace, undefined);
          const message = await receive(messages.operationMessage, director.reader);
          assert.ok(message.file);
          assert.deepEqual(JSON.parse(await readFile(join(director.spec.agentDir, message.file), "utf8")), {
            title: request.title, instructions: request.instructions, repositories, definition,
          });
          if (!notice) notice = await receive(messages.operationNotice, chief.reader);
          assert.equal(notice.operationId, operation.id);
          assert.match(notice.text, /Checkout failed for/);
          const [failed] = record.operationStatuses()[0].repositories;
          assert.equal(failed.checkoutError, "no-default-branch");
          assert.deepEqual(record.readyTasks(), []);
          const output = (await status(paths)).stdout;
          assert.ok(output.includes(operation.id));
          assert.deepEqual(output.split("\n").filter(line => line.includes("Command Gate does not apply:"))
            .map(line => JSON.parse(line.slice(line.indexOf(":") + 2))), names);
          // Simulate the receipt being lost and the file needing to be materialized again.
          await rm(file);
        }
        return receipt;
      } finally { record.close(); }
    } finally { await daemon.close(); }
  }
  const receipt = await start(false);
  assert.deepEqual(await start(true), receipt);
});

test("a command Gate leaves the queue free, ignores Workspace refs, and retries unfinished work on restart", { timeout: 15_000 }, async t => {
  const root = await mkdtemp(testRootPrefix());
  t.after(() => rm(root, { recursive: true, force: true }));
  const paths = testPaths(root);
  await mkdir(paths.runtime);
  const { source, author, first, push } = await bareRepository(root);
  const moved = await push("moved");
  const remote = "git@example.test:owner/project.git";
  fixtureGit(author, "remote", "add", "origin", remote);
  const identified = await git.identify(author);
  assert.deepEqual(identified, { source: author, repository: remote });
  const { gitDir, kernelDir, workspace } = repositoryPaths(paths.state, remote);
  const fetched = await git.fetchCheckout({ source, repository: source, gitDir });
  assert.ok(!("error" in fetched));
  assert.equal((await git.copyCommit({ id: "seed", gitDir, kernelDir, commit: first, base: first })).status, "accepted");
  const branch = "teg/test/engineer";
  await git.createWorkspace({ gitDir, path: workspace("engineer"), branch, commit: first });

  const roles = new Map([["chief", { kind: "chief" as const, env: {} }], ["director", { kind: "director" as const, env: {} }],
    ["engineer", { kind: "specialist" as const, env: {} }]]);
  const https = "https://example.test/owner/project";
  const definition = { name: "review", director: "director", planner: "engineer", staffing: { engineer: 1 }, reviewCycleLimit: 1,
    gates: [{ kind: "command" as const, name: "Exact head", command: "first", repository: https },
      { kind: "command" as const, name: "Slow check", command: "second", repository: https, timeoutMs: 200 },
      { kind: "command" as const, name: "Other repository", command: "false", repository: `${https}-other` }] };
  const clock = fakeClock();
  const { modelLogin, requests } = fakeModelLogin(async () => ({ expires: clock.now() + 600_000 }));
  const settings = { ...options(paths), roles, clock, operationDefinitions: [definition], modelLogin, host: fakeHost().host };
  const record = openRecord(paths.record);
  const kernel = createKernel(record, { ...settings, newId: randomUUID,
    workspaceDirectory: (_repo, agent) => workspace(agent), agentDirectory: id => join(settings.agentsDirectory, id) });
  passStartupProbe(kernel);
  assert.ok(kernel.ensureChief([]).ok);
  const [chief] = record.agentStatuses();
  const started = kernel.applyReport(chief, { version, kind: "start-operation", sequence: 1, title: "Check the project", instructions: "Prepare a Plan",
    definition: definition.name, repositories: [{ address: author, keepLocal: true }] }, { repositories: [identified], gateRepositories: {} });
  assert.ok(started.ok && started.value && "operationId" in started.value);
  const { operationId } = started.value;
  const checkout = kernel.pendingEffects().find(effect => effect.kind === "fetch-checkout")!;
  assert.ok(kernel.checkoutFinished(checkout.id, { ...fetched, repository: remote, gitDir, startCommit: first, userCheckout: author }).ok);
  assert.ok(kernel.preparePlanningTasks().ok);
  const planner = kernel.dispatch(record.readyTasks()[0], []);
  assert.ok(planner.ok);
  assert.ok(kernel.applyReport({ agentId: planner.value.agentId, launchNumber: 1 }, { version, kind: "submit-plan", sequence: 1,
    attemptId: planner.value.id, segments: [{ tasks: [{ key: "review", role: "engineer", instructions: "Review", dependencies: [] }] }] }).ok);
  const director = record.agent(record.operation(operationId)!.directorId)!;
  assert.ok(kernel.applyReport(director, { version, kind: "accept-plan", sequence: 1, operationId, planVersion: 1 }).ok);
  assert.ok(kernel.applyReport(director, { version, kind: "amend-plan", sequence: 2, operationId, planVersion: 1,
    changes: [{ kind: "cancel-task", key: "review" }] }).ok);
  record.close();

  const entered = Promise.withResolvers<string>();
  let aborted = false;
  const received: string[] = [];
  const daemon = await startDaemon({ ...settings, sandbox: fakeSandbox(undefined, async ({ path, command, signal }) => {
    received.push(command);
    entered.resolve(path);
    try { await delay(30_000, undefined, { signal }); }
    catch { aborted = signal.aborted; signal.throwIfAborted(); }
    finally { await rm(path, { recursive: true, force: true }); }
    return { exitCode: 0, tail: "" };
  }) });
  const socket = createConnection(paths.launcherSocket);
  try {
    const path = await entered.promise;
    fixtureGit(gitDir, "update-ref", `refs/heads/${branch}`, moved);
    assert.equal(await readFile(join(path, "file.txt"), "utf8"), "first");
    assert.deepEqual(received, ["first"]);
    const reader = lines(socket);
    const { agentId, launchNumber } = daemon.agent(director.agentId)!;
    socket.write(encode({ agentId, launchNumber, kind: "launch-request", version }));
    await receive(messages.launchSpec, reader);
    socket.write(encode({ agentId, launchNumber, kind: "hello", version }));
    await receive(messages.helloReply, reader);
    for (const message of [await receive(messages.operationMessage, reader), await receive(messages.operationNotice, reader),
      await receive(messages.notice, reader)]) {
      socket.write(encode({ version, kind: "message-ack", id: message.id }));
    }
    const before = requests.length;
    clock.advance(240_000);
    await daemon.renewModelTokens();
    assert.equal(requests.length, before + 1);
    assert.match((await status(paths)).stdout, /Command Gate "Exact head": pending/);
  } finally { socket.destroy(); await daemon.close(); }
  assert.equal(aborted, true);

  const retried: { command: string; timeoutMs: number; contents: string }[] = [];
  const resumeGate = Promise.withResolvers<void>();
  const restarted = await startDaemon({ ...settings, sandbox: fakeSandbox(undefined, async ({ path, command, timeoutMs }) => {
    await resumeGate.promise;
    try { retried.push({ command, timeoutMs, contents: await readFile(join(path, "file.txt"), "utf8") }); }
    finally { await rm(path, { recursive: true, force: true }); }
    return command === "first" ? { exitCode: 0, tail: "" } : { timedOut: true, tail: "partial output\n" };
  }) });
  const resumed = createConnection(paths.launcherSocket);
  try {
    const reader = lines(resumed);
    resumeGate.resolve();
    assert.equal(restarted.agent(director.agentId)?.state, "stopped");
    for (let i = 0; i < 200 && !restarted.agent(director.agentId)?.blockId; i++) await delay(10);
    const { agentId, launchNumber } = restarted.agent(director.agentId)!;
    assert.equal(launchNumber, director.launchNumber + 1);
    resumed.write(encode({ agentId, launchNumber, kind: "launch-request", version }));
    const spec = await receive(messages.launchSpec, reader);
    assert.equal(spec.sessionId, director.spec.sessionId);
    resumed.write(encode({ agentId, launchNumber, kind: "hello", version }));
    await receive(messages.helloReply, reader);
    let notice;
    while (!notice) {
      const { value } = await reader.next();
      assert.ok(value);
      if (JSON.parse(value).kind === "operation-notice") {
        const candidate = decode(messages.operationNotice, value);
        if (candidate.text.startsWith("Command Gate verification failed")) notice = candidate;
      }
    }
    assert.ok(notice.file);
    const report = await readFile(join(spec.agentDir, notice.file), "utf8");
    assert.match(report, /"Slow check".*time limit reached/);
    const output = /Output: (\S+)/.exec(report)![1];
    assert.equal(await readFile(join(spec.agentDir, output), "utf8"), "partial output\n");
    assert.deepEqual(retried, [{ command: "first", timeoutMs: 1_800_000, contents: "first" },
      { command: "second", timeoutMs: 200, contents: "first" }]);
    const { stdout } = await status(paths);
    assert.match(stdout, /Command Gate "Exact head": passed/);
    assert.match(stdout, /Command Gate "Slow check": failed \(time limit reached\)/);
    assert.match(stdout, /Command Gate does not apply: "Other repository"/);
    assert.match(stdout, /Stopped at the review-cycle Limit \(cycles used: 1; Limit: 1\): Gate verification failed/);
    const { goalId } = started.value;
    assert.ok(stdout.includes(`teg raise-limit ${goalId} 2 ${first}`));
    await assert.rejects(cli(paths, "raise-limit", goalId, "2"), { code: 1, stderr: "teg: commit-required\n" });
    await assert.rejects(cli(paths, "raise-limit", goalId, "2", moved), { code: 1, stderr: "teg: commit-mismatch\n" });
    assert.match((await cli(paths, "raise-limit", goalId, "2", first)).stdout, /review-cycle Limit raised to 2/);
    await assert.rejects(cli(paths, "raise-limit", goalId, "3", first), { code: 1, stderr: "teg: milestone-not-stopped\n" });
    assert.doesNotMatch((await status(paths)).stdout, /Stopped at the review-cycle Limit/);
    using audit = new DatabaseSync(paths.record, { readOnly: true });
    const raises = audit.prepare("SELECT operation_id, previous_limit, new_limit, author, at, commits FROM review_cycle_raises").all();
    assert.deepEqual(raises.map(row => ({ ...row })), [{ operation_id: operationId, previous_limit: 1, new_limit: 2,
      author: "user", at: clock.now(), commits: JSON.stringify([first]) }]);
    const waiverCommand = `teg waive ${goalId} ${first} --gate 'Slow check'`;
    assert.ok(stdout.includes(waiverCommand));
    await assert.rejects(cli(paths, "waive", goalId, "--gate", "Slow check"), { code: 1, stderr: "teg: commit-required\n" });
    await assert.rejects(cli(paths, "waive", goalId, moved, "--gate", "Slow check"), { code: 1, stderr: "teg: commit-mismatch\n" });
    assert.match((await cli(paths, "waive", goalId, first, "--gate", "Slow check")).stdout, /Gate "Slow check" waived/);
    const waived = (await status(paths)).stdout;
    assert.ok(waived.includes(`Gate "Slow check": waived by user at ${new Date(clock.now()).toISOString()} for these heads`));
    assert.doesNotMatch(waived, /"Slow check": failed/);
    assert.ok(!waived.includes(waiverCommand));
    assert.match(waived, /Round 1: passed/);
  } finally { resumed.destroy(); await restarted.close(); }
});

test("invalid configuration prevents startup and identifies the field", async t => {
  const root = await realpath(await mkdtemp(testRootPrefix()));
  t.after(() => rm(root, { recursive: true, force: true }));
  const paths = testPaths(root);
  await Promise.all([paths.runtime, paths.config, paths.piProfile].map(path => mkdir(path, { recursive: true })));
  await writeFile(join(paths.config, "role.md"), "# Specialist\n");
  const alias = join(paths.config, "profile.ts");
  const privateFile = join(paths.piProfile, "private.json");
  await writeFile(privateFile, "{}");
  await symlink(privateFile, alias);
  await writeFile(join(paths.config, "oversize.md"), "x".repeat(1024 * 1024));
  const role = { name: "reviewer", kind: "specialist", instructions: "role.md",
    model: { provider: "openai-codex", id: "gpt-6.2-sol", thinking: "high" } };
  const { roles: _roles, ...wiring } = options(paths);
  const startup = { ...wiring, root, piProfile: paths.piProfile, host: fakeHost().host };
  const chief = { ...role, kind: "chief" };
  await assert.rejects(startDaemon(startup), /config\.json.*ENOENT/);
  for (const [json, diagnostic] of [
    ["{", /Invalid JSON/],
    [JSON.stringify({ checkouts: [], roles: [role] }), /\/roles.*chief/],
    [JSON.stringify({ checkouts: [], roles: [chief, { ...chief, name: "other" }] }), /\/roles\/1\/kind/],
    [JSON.stringify({ checkouts: [], roles: [{ ...chief, localSockets: true }] }), /\/roles\/0\/localSockets.*remove/i],
    ...(["director", "specialist"] as const).map(kind => [JSON.stringify({ checkouts: [], roles: [chief,
      { ...role, name: "other", kind, localSockets: true }] }), /\/roles\/1\/localSockets.*remove/i] as const),
    [JSON.stringify({ checkouts: [], roles: [{ ...role, kind: "unknown" }] }), /\/roles\/0\/kind/],
    [JSON.stringify({ checkouts: [], roles: [{ ...role, model: undefined }] }), /\/roles\/0\/model/],
    [JSON.stringify({ checkouts: [], roles: [{ ...chief, instructions: "missing.md" }] }), /\/roles\/0\/instructions/],
    [JSON.stringify({ checkouts: [], roles: [{ ...chief, instructions: "oversize.md" }] }), /\/roles\/0.*Too large/],
    [JSON.stringify({ checkouts: [], roles: [{ ...chief, extensions: [join(root, "missing.ts")] }] }), /\/roles\/0\/extensions\/0/],
    [JSON.stringify({ checkouts: [], roles: [{ ...chief, extensions: [paths.config] }] }), /\/roles\/0\/extensions\/0/],
    [JSON.stringify({ checkouts: [], roles: [{ ...chief, extensions: [alias] }] }), /\/roles\/0\/extensions\/0.*protected directory/],
    [JSON.stringify({ checkouts: ["missing-checkout"], roles: [chief] }), /\/checkouts\/0/],
    [JSON.stringify({ checkouts: ["role.md"], roles: [chief] }), /\/checkouts\/0/],
    [JSON.stringify({ checkouts: [], roles: [role, role] }), /\/roles\/1\/name/],
    [JSON.stringify({ checkouts: [], roles: [chief], forges: [{ host: "https://github.com", kind: "github" }] }), /\/forges\/0\/host/],
    [JSON.stringify({ checkouts: [], roles: [chief], forges: [{ host: "forge.example", kind: "gitlab" }] }), /\/forges\/0\/kind/],
    [JSON.stringify({ checkouts: [], roles: [chief], forges: [{ host: "forge.example" }] }), /\/forges\/0\/kind/],
    [JSON.stringify({ checkouts: [], roles: [chief], forges: [{ host: "GitHub.com", kind: "github" },
      { host: "github.com", mirrorOnly: true }] }), /\/forges\/1\/host/],
    [JSON.stringify({ checkouts: [], roles: [chief], forgeGate: { firstResultTimeoutMs: 0 } }), /\/forgeGate\/firstResultTimeoutMs/],
    [JSON.stringify({ checkouts: [], roles: [chief], forgeGate: { completionTimeoutMs: 1 } }), /\/forgeGate\/completionTimeoutMs/],
  ] as const) {
    await writeFile(paths.configFile, json);
    await assert.rejects(startDaemon(startup), diagnostic);
    for (const path of [paths.record, paths.userSocket, paths.launcherSocket]) {
      await assert.rejects(stat(path), { code: "ENOENT" });
    }
  }
});

for (const phase of [null, "stopped"]) test(`startup refuses a persisted socket grant (${phase ?? "pending launch"}) without rewriting it`, async t => {
  const root = await mkdtemp(testRootPrefix());
  t.after(() => rm(root, { recursive: true, force: true }));
  const paths = testPaths(root);
  await mkdir(paths.runtime);
  const initialHost = fakeHost();
  const daemon = await startDaemon({ ...options(paths), host: initialHost.host });
  const result = await daemon.launch({ role: "engineer" });
  assert.ok(result.ok);
  const { agentId, launchNumber } = result.value;
  await daemon.close();
  using legacy = new DatabaseSync(paths.record);
  legacy.prepare(`UPDATE agents SET launch_spec = json_set(launch_spec, '$.confinement.localSockets', json('true')),
    stop_phase = ? WHERE id = ?`).run(phase, agentId);
  const read = legacy.prepare("SELECT launch_spec, launch_number, stop_phase FROM agents WHERE id = ?");
  const original = read.get(agentId);
  assert.equal(original?.launch_number, launchNumber);

  const restartHost = fakeHost();
  await assert.rejects(async () => {
    const restarted = await startDaemon({ ...options(paths), host: restartHost.host });
    await restarted.close();
  }, error => error instanceof Error && error.message.includes(agentId) && /localSockets.*preserve/i.test(error.message));
  assert.deepEqual(read.get(agentId), original);
  assert.equal(restartHost.blocks.size, 0);
  for (const path of [paths.userSocket, paths.launcherSocket]) await assert.rejects(stat(path), { code: "ENOENT" });
});

test("invalid Operation definitions prevent startup at the field at fault", async t => {
  const root = await mkdtemp(testRootPrefix());
  t.after(() => rm(root, { recursive: true, force: true }));
  const paths = testPaths(root);
  await mkdir(paths.config, { recursive: true });
  await writeFile(join(paths.config, "role.md"), "# Role\n");
  await writeFile(join(paths.config, "empty.md"), "");
  await writeFile(join(paths.config, "oversize.md"), "é".repeat(32 * 1024) + "x");
  const role = { model: { provider: "openai-codex", id: "gpt-6.2-sol", thinking: "low" }, instructions: "role.md" };
  const config = { checkouts: [], roles: [
    { ...role, name: "chief", kind: "chief" }, { ...role, name: "lead", kind: "director" },
    { ...role, name: "planner", kind: "specialist" }, { ...role, name: "reviewer", kind: "specialist" },
  ] };
  const { roles: _roles, ...wiring } = options(paths);
  const startup = { ...wiring, root, host: fakeHost().host };
  const verdict = { name: "review", kind: "verdict", role: "reviewer", instructions: "role.md" };
  const command = { name: "test", kind: "command", command: "npm test" };
  const definition = { name: "review", director: "lead", planner: "planner", staffing: { planner: 1, reviewer: 2 },
    gates: [verdict, command], reviewCycleLimit: 1 };
  for (const [patch, field] of [
    [{ director: "missing" }, "/director"],
    [{ director: "reviewer" }, "/director"],
    [{ planner: "lead" }, "/planner"],
    [{ staffing: { reviewer: 1 } }, "/planner"],
    [{ staffing: { planner: 1, lead: 1 } }, "/staffing/lead"],
    [{ staffing: { planner: 1, "missing/role": 1 } }, "/staffing/missing~1role"],
    [{ staffing: { planner: 1, reviewer: 0 } }, "/staffing/reviewer"],
    [{ reviewCycleLimit: 0 }, "/reviewCycleLimit"],
    [{ reviewCycleLimit: undefined }, "/reviewCycleLimit"],
    [{ permissions: {} }, "/permissions"],
    [{ allowForgeGateWaiver: "true" }, "/allowForgeGateWaiver"],
    [{ gates: [verdict, { ...command, name: "review" }] }, "/gates/1/name"],
    [{ gates: [{ ...verdict, role: "planner" }], staffing: { reviewer: 1 }, planner: "reviewer" }, "/gates/0/role"],
    [{ gates: [{ ...verdict, role: "missing" }] }, "/gates/0/role"],
    [{ gates: [{ ...verdict, role: "lead" }] }, "/gates/0/role"],
    [{ gates: [{ ...verdict, kind: "forge" }] }, "/gates/0/kind"],
    [{ gates: [{ ...command, command: "" }] }, "/gates/0/command"],
    [{ gates: [{ ...command, command: " \t\n" }] }, "/gates/0/command"],
    [{ gates: [{ ...command, timeoutMs: 0 }] }, "/gates/0/timeoutMs"],
    [{ gates: [{ ...command, timeoutMs: 2_147_483_648 }] }, "/gates/0/timeoutMs"],
    [{ gates: [{ ...command, instructions: "role.md" }] }, "/gates/0/instructions"],
    [{ gates: [{ ...verdict, instructions: "missing.md" }] }, "/gates/0/instructions"],
    [{ gates: [{ ...verdict, instructions: "empty.md" }] }, "/gates/0/instructions"],
    [{ gates: [{ ...verdict, instructions: "oversize.md" }] }, "/gates/0/instructions"],
    [{ gates: [{ ...verdict, instructions: "." }] }, "/gates/0/instructions"],
  ] as const) {
    await writeFile(paths.configFile, JSON.stringify({ ...config, operationDefinitions: [{ ...definition, ...patch }] }));
    await assert.rejects(startDaemon(startup), new RegExp(`config\\.json.* /operationDefinitions/0${field}:`), JSON.stringify(patch));
  }
  await writeFile(paths.configFile, JSON.stringify({ ...config, operationDefinitions: [definition, definition] }));
  await assert.rejects(startDaemon(startup), /config\.json.* \/operationDefinitions\/1\/name: Duplicate/);
  for (const path of [paths.record, paths.userSocket, paths.launcherSocket]) {
    await assert.rejects(stat(path), { code: "ENOENT" });
  }
});

test("status shows failing probe checks and requires the kernel", { timeout: 10_000 }, async t => {
  const root = await mkdtemp(testRootPrefix());
  t.after(() => rm(root, { recursive: true, force: true }));
  const paths = testPaths(root);
  await mkdir(paths.runtime);
  const daemon = await startDaemon({ ...options(paths), host: fakeHost().host,
    sandbox: fakeSandbox(async (_spec, _argv, checks) => checks.filter(check => check === "user socket" || check === "write Record")) });
  try {
    const { stdout } = await status(paths);
    assert.match(stdout, /Startup probe: failed \(test-runtime\)/);
    assert.match(stdout, /^- user socket$/m);
    assert.match(stdout, /^- write Record$/m);
    const { source, first } = await bareRepository(root);
    const submit = (role: string) => exec(process.execPath,
      [programs.cli, "dev-create-task", role, source, first, "fix/file", "Edit file.txt."], {
        env: { ...process.env, HOME: paths.root, XDG_RUNTIME_DIR: paths.runtime }, timeout: 5000,
      });
    await assert.rejects(submit("unknown"), { code: 1, stderr: /invalid-message/ });
    const { stdout: submitted } = await submit("engineer");
    const taskId = /^Task (\S+) created$/m.exec(submitted)?.[1];
    assert.ok(taskId);
    await daemon.renewModelTokens(); // Drain the Checkout effect queued by submission.
    assert.match((await status(paths)).stdout, new RegExp(`${taskId}: ready \\| Role: engineer \\| Agent: —`));
    const client = createConnection(paths.userSocket);
    try {
      client.write(encode({ version, kind: "launch-request", agentId: "agent-1", launchNumber: 1 }));
      assert.equal((await receive(messages.rejection, lines(client))).reason, "invalid-message");
    } finally { client.destroy(); }
  } finally { await daemon.close(); }
  await assert.rejects(status(paths), { code: 1, stderr: /Teg kernel is not running/ });
  await assert.rejects(exec(process.execPath, [programs.cli]), { code: 1, stderr: "teg: Usage: teg status | teg accept GOAL [COMMIT...] | teg waive GOAL COMMIT | teg waive GOAL COMMIT... --gate NAME | teg raise-limit GOAL CYCLES COMMIT...\n" });
});

test("concurrent Goal requests through a Checkout and its origin reserve the branch only once", async t => {
  const root = await realpath(await mkdtemp(testRootPrefix()));
  t.after(() => rm(root, { recursive: true, force: true }));
  const paths = testPaths(root);
  await mkdir(paths.runtime);
  const { source, author, first } = await bareRepository(root);
  fixtureGit(author, "remote", "add", "origin", source);
  const daemon = await startDaemon({ ...options(paths), host: fakeHost().host });
  const submit = (repository: string) => exec(process.execPath, [programs.cli, "dev-create-task", "engineer",
    repository, first, "fix/integration-tests", "Fix integration tests\nMore instructions."], {
    env: { ...process.env, HOME: paths.root, XDG_RUNTIME_DIR: paths.runtime }, timeout: 5000,
  });
  try {
    const results = await Promise.allSettled([submit(author), submit(source)]);
    const [accepted] = results.filter(result => result.status === "fulfilled");
    const [refused] = results.filter(result => result.status === "rejected");
    assert.ok(accepted && refused);
    const ids = /^Goal (\S+) created\nTask (\S+) created\n$/.exec(accepted.value.stdout);
    assert.ok(ids);
    assert.match(refused.reason.stderr, /branch-in-use/);
    for (const address of [author, source]) await assert.rejects(submit(address), { stderr: /branch-in-use/ });
    await daemon.renewModelTokens();
    const observed = openRecord(paths.record);
    try {
      assert.equal(observed.events().filter(event => event.kind === "task-created").length, 1);
      assert.equal(observed.workRepository(ids[2])?.checkout?.repository, source);
    } finally { observed.close(); }
    assert.ok((await status(paths)).stdout.includes(`${ids[1]}: open | Title: Fix integration tests | Task: ${ids[2]}`));
  } finally { await daemon.close(); }
});

test("the kernel creates the teg Rex session once and puts every Agent's block there", async t => {
  const root = await mkdtemp(testRootPrefix());
  t.after(() => rm(root, { recursive: true, force: true }));
  const paths = testPaths(root);
  await mkdir(paths.runtime);
  const { host, sessions, blocks } = fakeHost();
  const daemon = await startDaemon({ ...options(paths), host });
  try {
    assert.equal(sessions.size, 0);
    assert.ok((await daemon.launch({ role: "engineer" })).ok);
    const sessionId = sessions.get("teg");
    assert.ok(sessionId);
    assert.ok((await daemon.launch({ role: "engineer" })).ok);
    assert.deepEqual([...sessions], [["teg", sessionId]]);
    assert.equal(blocks.size, 2);
    assert.deepEqual([...blocks.values()].map(block => block.sessionId), [sessionId, sessionId]);
  } finally { await daemon.close(); }
});

// Use the real pi and gh adapters with disposable executables, without requiring Rex or a sandbox runtime.
async function startKernelGroup(t: { after(run: () => unknown): void }, paths: ReturnType<typeof testPaths>) {
  const bin = join(paths.root, "bin");
  const child = spawn(process.execPath, ["--input-type=module", "--eval", `
    import { startDaemon } from './index.ts';
    import { testPaths } from '../paths.ts';
    import { fakeHost, fakeSandbox } from '../testkit/index.ts';
    const paths = testPaths(process.argv[1]);
    const stopping = new AbortController();
    for (const signal of ['SIGINT', 'SIGHUP', 'SIGTERM']) process.on(signal, () => stopping.abort());
    const daemon = await startDaemon({ ...paths, recordPath: paths.record, stopping,
      roles: new Map([['engineer', { env: {} }]]), piProfile: paths.piProfile,
      host: fakeHost().host, sandbox: fakeSandbox() });
    const close = () => { void daemon.close(); };
    if (stopping.signal.aborted) close();
    else {
      stopping.signal.addEventListener('abort', close);
      console.log('listening');
    }
  `, paths.root], {
    cwd: import.meta.dirname, detached: true, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, HOME: paths.home, PATH: `${bin}:${process.env.PATH}` },
  });
  const active = () => child.pid !== undefined && child.exitCode === null && child.signalCode === null;
  t.after(() => { if (active()) process.kill(-child.pid!, "SIGKILL"); });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", chunk => { output += chunk; });
  const until = async (condition: () => boolean | Promise<boolean>) => {
    for (let tries = 0; tries < 200; tries++) {
      assert.ok(active(), output);
      if (await condition()) return;
      await delay(25);
    }
    assert.fail(`Timed out waiting for kernel: ${output}`);
  };
  return {
    until, ready: () => until(() => output.includes("listening")),
    async stop(signal: NodeJS.Signals) {
      assert.ok(active(), output);
      const exited = once(child, "exit", { signal: AbortSignal.timeout(5000) });
      process.kill(-child.pid!, signal);
      assert.deepEqual(await exited, [0, null], output);
    },
  };
}

function readRecord<T>(paths: ReturnType<typeof testPaths>, read: (record: ReturnType<typeof openRecord>) => T) {
  const record = openRecord(paths.record);
  try { return read(record); } finally { record.close(); }
}

async function waitForCommand(path: string) {
  return stat(path).then(() => true, error => {
    if (error.code === "ENOENT") return false;
    throw error;
  });
}

for (const signal of ["SIGINT", "SIGHUP"] as const) {
  test(`${signal} during model login leaves the Task assigned and launches its Agent on restart`, { timeout: 20_000 }, async t => {
    const root = await realpath(await mkdtemp(testRootPrefix()));
    t.after(() => rm(root, { recursive: true, force: true }));
    const paths = testPaths(root);
    const bin = join(root, "bin");
    await Promise.all([paths.runtime, paths.piProfile, bin].map(path => mkdir(path)));
    const marker = join(root, "pi-started");
    const pi = join(bin, "pi");
    await writeFile(pi, `#!/bin/sh\n: > '${marker}'\nexec sleep 60\n`, { mode: 0o700 });
    await writeFile(join(paths.piProfile, "auth.json"), JSON.stringify({
      "openai-codex": { type: "oauth", expires: Date.now() + 3_600_000 },
    }));
    const { source, first } = await bareRepository(root);
    const kernel = await startKernelGroup(t, paths);
    await kernel.ready();
    const { stdout } = await cli(paths, "dev-create-task", "engineer", source, first, "fix/file", "Edit file.txt.");
    const taskId = /^Task (\S+) created$/m.exec(stdout)?.[1];
    assert.ok(taskId, stdout);
    await kernel.until(() => waitForCommand(marker));
    await kernel.stop(signal);

    const agentId = readRecord(paths, record => {
      const task = record.task(taskId)!;
      assert.equal(task.state, "assigned");
      const { agentId } = record.attempt(task.attemptId!)!;
      assert.ok(record.pendingEffects().some(effect => effect.kind === "model-token" &&
        effect.targets.some(target => target.agentId === agentId)));
      return agentId;
    });
    await writeFile(pi, "#!/bin/sh\necho fixture-access-token\n");
    const restarted = await startKernelGroup(t, paths);
    await restarted.ready();
    await restarted.stop("SIGTERM");
    readRecord(paths, record => {
      assert.equal(record.task(taskId)?.state, "assigned");
      assert.ok(record.agentBlocks(agentId).some(block => block.blockId !== null));
      assert.ok(!record.pendingEffects().some(effect => effect.kind === "model-token"));
    });
  });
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

test("model login failure settles an automatically dispatched Task and its delivery across restart", {
  timeout: 10_000,
}, async t => {
  const root = await mkdtemp(testRootPrefix());
  t.after(() => rm(root, { recursive: true, force: true }));
  const paths = testPaths(root);
  await mkdir(paths.runtime);
  const { source, first } = await bareRepository(root);
  const { host, blocks } = fakeHost();
  const wiring = { ...options(paths), host };
  const daemon = await startDaemon({ ...wiring, modelLogin: fakeModelLogin(async () => ({ error: "login unavailable" })).modelLogin });
  let taskId: string;
  let agentId: string;
  try {
    const { stdout } = await exec(process.execPath,
      [programs.cli, "dev-create-task", "engineer", source, first, "fix/file", "Edit file.txt."], {
        env: { ...process.env, HOME: paths.root, XDG_RUNTIME_DIR: paths.runtime }, timeout: 5000,
      });
    const submitted = /^Task (\S+) created$/m.exec(stdout)?.[1];
    assert.ok(submitted);
    taskId = submitted;
    await daemon.renewModelTokens(); // Drain the effects queued by the user socket.
    const task = daemon.task(taskId)!;
    const attempt = daemon.attempt(task.attemptId!)!;
    agentId = attempt.agentId;
    assert.equal(task.state, "failed");
    assert.equal(attempt.outcome, "failed");
    assert.equal(attempt.reported, null);
    assert.equal(blocks.size, 0);
    const observed = (await status(paths)).stdout;
    assert.ok(observed.includes(`${taskId}: failed`));
    assert.ok(observed.includes(`${agentId}: stopped | Launch: 1 | Error: model-login-failed`));
    const record = openRecord(paths.record);
    try { assert.deepEqual(record.pendingEffects(), []); }
    finally { record.close(); }
  } finally { await daemon.close(); }

  const restarted = await startDaemon(wiring);
  try {
    assert.equal(restarted.task(taskId)?.state, "failed");
    assert.equal(restarted.agent(agentId)?.state, "stopped");
    assert.equal(blocks.size, 0);
    const launch = await restarted.launch({ agentId });
    assert.ok(launch.ok);
    const launcher = createConnection(paths.launcherSocket);
    const reader = lines(launcher);
    launcher.write(encode({ ...launch.value, kind: "launch-request", version }));
    await receive(messages.launchSpec, reader);
    launcher.write(encode({ ...launch.value, kind: "hello", version }));
    await receive(messages.helloReply, reader);
    // Wait for any delivery the hello queued, so a resent Task message would arrive before the rejection.
    await restarted.renewModelTokens();
    launcher.write(encode({ version, kind: "message-ack", id: "unknown" }));
    assert.equal((await receive(messages.rejection, reader)).reason, "invalid-message");
    const next = await restarted.createGoal(plan);
    assert.ok(next.ok);
    assert.ok(restarted.task(next.value.taskId)?.attemptId);
    assert.equal(blocks.size, 2);
    assert.equal(restarted.task(taskId)?.state, "failed");
    const record = openRecord(paths.record);
    try {
      assert.deepEqual(record.events().filter(event => event.kind === "model-token-failed").map(event => event.error), ["login unavailable"]);
    } finally { record.close(); }
  } finally { await restarted.close(); }
});

test("status shows a Director's login backoff and shutdown leaves its interrupted retry pending", { timeout: 10_000 }, async t => {
  const root = await mkdtemp(testRootPrefix());
  t.after(() => rm(root, { recursive: true, force: true }));
  const paths = testPaths(root);
  await Promise.all([mkdir(paths.runtime), mkdir(dirname(paths.record), { recursive: true })]);
  const { source } = await bareRepository(root);
  const clock = fakeClock(42);
  const roles = new Map([["chief", { kind: "chief" as const, env: {} }],
    ["director", { kind: "director" as const, provider: "github-copilot", env: {} }], ["engineer", { kind: "specialist" as const, env: {} }]]);
  const definition = { name: "review", director: "director", planner: "engineer", staffing: { engineer: 1 }, reviewCycleLimit: 2, gates: [] };
  const entered = Promise.withResolvers<void>();
  const interrupted = Promise.withResolvers<{ error: string }>();
  let calls = 0;
  const { modelLogin } = fakeModelLogin(async ({ provider }) => {
    if (provider === "github-copilot") {
      if (++calls === 1) return { error: "login unavailable" };
      if (calls === 2) { entered.resolve(); return interrupted.promise; }
    }
    return { expires: clock.now() + 600_000 };
  });
  const wiring = { ...options(paths), clock, roles, operationDefinitions: [definition], modelLogin, host: fakeHost().host };
  const director = readRecord(paths, record => {
    const kernel = createKernel(record, { ...wiring, newId: randomUUID,
      workspaceDirectory: (_repo, agentId) => join(root, "workspace", agentId), agentDirectory: id => join(wiring.agentsDirectory, id) });
    passStartupProbe(kernel);
    assert.ok(kernel.ensureChief([]).ok);
    const [chief] = record.agentStatuses();
    const started = kernel.applyReport(chief, { version, kind: "start-operation", sequence: 1, title: "Check the project",
      definition: definition.name, instructions: "Prepare a Plan", repositories: [{ address: source }] },
    { repositories: [{ source, repository: source }], gateRepositories: {} });
    assert.ok(started.ok && started.value && "operationId" in started.value);
    return record.operation(started.value.operationId)!.directorId;
  });
  const daemon = await startDaemon(wiring);
  let closing: Promise<void> | undefined;
  try {
    const { stdout } = await status(paths);
    assert.ok(stdout.includes(`${director}: stopped | Launch: 1 | Login error: login unavailable | Next try: 1970-01-01T00:00:05.042Z`), stdout);
    clock.advance(4_999);
    await daemon.renewModelTokens();
    assert.equal(calls, 1);
    clock.advance(1);
    const running = daemon.renewModelTokens();
    assert.equal(await Promise.race([entered.promise.then(() => "entered"), running.then(() => "finished")]), "entered");
    closing = daemon.close();
    interrupted.resolve({ error: "interrupted login" });
    await running;
  } finally { await (closing ?? daemon.close()); }

  readRecord(paths, record => {
    assert.deepEqual(record.events().filter(event => event.kind === "model-token-failed").map(event => event.error), ["login unavailable"]);
    assert.ok(record.pendingEffects().some(effect => effect.kind === "model-token" && effect.targets.some(target => target.agentId === director)));
  });
  const restarted = await startDaemon(wiring);
  try {
    assert.equal(calls, 3);
    assert.ok(restarted.agent(director)?.blockId);
    assert.doesNotMatch((await status(paths)).stdout, /Login error|Next try/);
  } finally { await restarted.close(); }
});

test("two running Agents due before expiry share one renewal command", async t => {
  const root = await mkdtemp(testRootPrefix());
  t.after(() => rm(root, { recursive: true, force: true }));
  const paths = testPaths(root);
  await mkdir(paths.runtime);
  const clock = fakeClock();
  let failRenewal = false;
  const { modelLogin, requests } = fakeModelLogin(async () =>
    failRenewal ? { error: "login unavailable" } : { expires: clock.now() + 600_000 });
  const configuredRoles = new Map([
    ["engineer", { env: {}, provider: "openai-codex" as const }],
    ["reviewer", { env: {}, provider: "github-copilot" as const }],
  ]);
  const daemon = await startDaemon({ ...options(paths), roles: configuredRoles, clock, modelLogin, host: fakeHost().host });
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
    const other = await daemon.launch({ role: "reviewer" });
    assert.ok(other.ok);
    clock.advance(239_999);
    await daemon.renewModelTokens();
    assert.equal(requests.length, 3);
    clock.advance(1);
    failRenewal = true;
    await Promise.all([daemon.renewModelTokens(), daemon.renewModelTokens()]);
    assert.deepEqual(requests.slice(3), [{ provider: "openai-codex", minimumValidityMs: 420_000,
      agentDirs: agents.map(agent => daemon.agent(agent)!.spec.agentDir) }]);
    const { stdout } = await status(paths);
    for (const agent of agents) {
      assert.ok(stdout.split("\n").some(line => line.startsWith(`  ${agent}:`) &&
        line.endsWith(" | Renewal error: login unavailable")), stdout);
    }
    assert.ok(stdout.split("\n").some(line => line.startsWith(`  ${other.value.agentId}:`) &&
      !line.includes("Renewal error")), stdout);
    clock.advance(4_999);
    await daemon.renewModelTokens();
    assert.equal(requests.length, 4);
    clock.advance(1);
    failRenewal = false;
    await daemon.renewModelTokens();
    assert.equal(requests.length, 5);
    assert.deepEqual(agents.map(agent => daemon.agent(agent)?.modelExpires), [845_000, 845_000]);
    assert.doesNotMatch((await status(paths)).stdout, /Renewal error/);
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
    const task = await daemon.createGoal(plan);
    assert.ok(task.ok);
    const message = await delivery;
    assert.equal(message.taskId, task.value.taskId);
    assert.ok(message.instructions.startsWith(`${plan.instructions}\n\n`));
    assert.match(message.instructions, /Do not mention Teg or any Goal, Task, attempt, or Agent ID/);
    assert.equal(blocks.size, 1);
    assert.equal(daemon.attempt(message.attemptId)?.agentId, launch.value.agentId);
    assert.equal((await receive(messages.rejection, reader)).reason, "invalid-message");
    assert.ok((await status(paths)).stdout.includes(`${task.value.taskId}: assigned | Role: engineer | Agent: ${launch.value.agentId}`));
    const record = openRecord(paths.record);
    try { assert.notEqual(record.message(message.id)?.acknowledgedAt ?? null, null); }
    finally { record.close(); }
  } finally { await daemon.close(); }
});

test("an Agent's report is answered while another Agent's effect runs", { timeout: 5000 }, async t => {
  const root = await mkdtemp(testRootPrefix());
  t.after(() => rm(root, { recursive: true, force: true }));
  const paths = testPaths(root);
  await mkdir(paths.runtime);
  const started = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  const { modelLogin, requests } = fakeModelLogin(async () => {
    // The second Agent's token request holds the shared effect queue until the gate opens.
    if (requests.length > 1) {
      started.resolve();
      await gate.promise;
    }
    return { expires: Date.now() + 3_600_000 };
  });
  const daemon = await startDaemon({ ...options(paths), modelLogin, host: fakeHost().host });
  try {
    const first = await daemon.launch({ role: "engineer" });
    assert.ok(first.ok);
    let secondSettled = false;
    const second = daemon.launch({ role: "engineer" }).finally(() => { secondSettled = true; });
    await started.promise;
    const launcher = createConnection(paths.launcherSocket);
    t.after(() => launcher.destroy());
    const reader = lines(launcher);
    launcher.write(encode({ ...first.value, kind: "launch-request", version }));
    await receive(messages.launchSpec, reader);
    launcher.write(encode({ ...first.value, kind: "hello", version }));
    await receive(messages.helloReply, reader);
    launcher.write(encode({ version, kind: "report-outcome", sequence: 1, attemptId: "unknown", result: "failed",
      summary: "No Task yet" }));
    assert.deepEqual(await receive(messages.reportReceipt, reader),
      { version, kind: "report-receipt", sequence: 1, status: "rejected", reason: "not-current-attempt" });
    assert.equal(secondSettled, false, "the other Agent's effect is still running");
    gate.resolve();
    assert.ok((await second).ok);
  } finally {
    gate.resolve();
    await daemon.close();
  }
});

test("forge reads leave the effect queue free and do not record forge errors", { timeout: 5000 }, async t => {
  const root = await mkdtemp(testRootPrefix());
  t.after(() => rm(root, { recursive: true, force: true }));
  const paths = testPaths(root);
  await mkdir(paths.runtime);
  const started = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  const discussion = { kind: "issue" as const, number: 42, title: "Test", state: "open" as const, author: "author",
    body: "A small issue", comments: [] };
  const stopping = Promise.withResolvers<void>();
  const stopped = Promise.withResolvers<void>();
  const { forge } = fakeForge(async ({ number }) => {
    if (number === 42) return { discussion };
    if (number === 405) {
      stopping.resolve();
      await stopped.promise;
    } else {
      started.resolve();
      await gate.promise;
    }
    return { error: "Issue not found" };
  });
  const daemon = await startDaemon({ ...options(paths), roles: new Map([["engineer", { env: {} }], ["lead", { kind: "chief" as const, env: {} }]]),
    forge, host: fakeHost().host });
  const record = openRecord(paths.record);
  const db = new DatabaseSync(paths.record, { readOnly: true });
  const socket = createConnection(paths.launcherSocket);
  const reader = lines(socket);
  const repository = "https://github.com/example/project";
  const request = { version, kind: "read-discussion", repository };
  const reply = { version, kind: "discussion-reply" };
  let closing: Promise<void> | undefined;
  try {
    const [chief] = record.agentStatuses();
    const identity = { agentId: chief.agentId, launchNumber: chief.launchNumber };
    socket.write(encode({ ...identity, version, kind: "launch-request" }));
    await receive(messages.launchSpec, reader);
    socket.write(encode({ ...identity, version, kind: "hello" }));
    await receive(messages.helloReply, reader);
    socket.write(encode({ ...request, number: 404 }));
    await Promise.race([started.promise, delay(1000, "not started", { ref: false }).then(() => assert.fail("Forge read did not start"))]);
    const launch = await Promise.race([daemon.launch({ role: "engineer" }), delay(1000, "blocked", { ref: false })]);
    assert.ok(typeof launch !== "string" && launch.ok, "Forge read held up the launch effect");
    const revision = () => db.prepare("PRAGMA data_version").get()?.data_version;
    const before = revision();
    gate.resolve();
    assert.deepEqual(await receive(messages.discussionReply, reader), { ...reply, error: "Issue not found" });
    assert.equal(revision(), before, "Forge failure changed the Record");
    socket.write(encode({ ...request, number: 42 }));
    assert.deepEqual(await receive(messages.discussionReply, reader), { ...reply, discussion });
    assert.equal(revision(), before, "Forge response changed the Record");

    socket.write(encode({ ...request, number: 405 }));
    await stopping.promise;
    closing = daemon.close();
    await closing;
    stopped.resolve();
    await delay(0); // Let the pending read finish after the daemon closed its Record.
  } finally { gate.resolve(); stopped.resolve(); socket.destroy(); db.close(); record.close(); await (closing ?? daemon.close()); }
});

test("the launcher socket rejects malformed messages, a wrong hello, and oversized non-Plan commands", { timeout: 5000 }, async () => {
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
      const mismatchClosed = once(mismatch, "close");
      mismatch.write(`${JSON.stringify({ version: 1, kind: "hello", agentId, launchNumber: 2 })}\n`);
      assert.deepEqual(await receive(messages.rejection, reader), {
        version: 1, kind: "reject", reason: "launch-mismatch",
      });
      assert.equal(daemon.agent(agentId)?.state, "starting");
      await mismatchClosed;

      const oversized = createConnection(launcherSocket);
      const commands = lines(oversized);
      oversized.write(encode({ version, kind: "launch-request", ...launch.value }));
      await receive(messages.launchSpec, commands);
      oversized.write(encode({ version, kind: "hello", ...launch.value }));
      await receive(messages.helloReply, commands);
      const report = JSON.stringify({ version, kind: "report-outcome", sequence: 1, attemptId: "unknown",
        result: "failed", summary: "No Task yet" });
      oversized.write(`${report.padEnd(maxFrameBytes + 1)}\n`);
      assert.deepEqual(await receive(messages.rejection, commands), { version, kind: "reject", reason: "invalid-message" });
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

test("Tasks without a start commit use the address's default head, while explicit starts are kept", { timeout: 10_000 }, async t => {
  const root = await realpath(await mkdtemp(testRootPrefix()));
  t.after(() => rm(root, { recursive: true, force: true }));
  const paths = testPaths(root);
  await mkdir(paths.runtime);
  const { source, author, first, push } = await bareRepository(root);
  fixtureGit(author, "remote", "add", "origin", source);
  fixtureGit(author, "switch", "-c", "local");
  fixtureGit(author, "commit", "--allow-empty", "-m", "unpushed");
  const localHead = fixtureGit(author, "rev-parse", "HEAD");
  fixtureGit(author, "switch", "main");
  const remoteHead = await push("remote head");
  fixtureGit(source, "branch", "stable/release", remoteHead);
  fixtureGit(source, "symbolic-ref", "HEAD", "refs/heads/stable/release");
  fixtureGit(source, "branch", "-f", "main", first);
  fixtureGit(author, "switch", "local");

  const { host } = fakeHost();
  const daemon = await startDaemon({ ...options(paths), host });
  try {
    const { stdout } = await exec(process.execPath,
      [programs.cli, "dev-create-task", "engineer", author, "fix/default", "Edit file.txt."], {
        env: { ...process.env, HOME: paths.root, XDG_RUNTIME_DIR: paths.runtime }, timeout: 5000,
      });
    const defaultId = /^Task (\S+) created$/m.exec(stdout)?.[1];
    assert.ok(defaultId);
    const explicit = await daemon.createGoal(editGoal(author, localHead, "fix/explicit"));
    assert.ok(explicit.ok);
    const view = (await status(paths)).stdout;
    for (const [id, commit] of [[defaultId, remoteHead], [explicit.value.taskId, localHead]]) {
      const task = daemon.task(id)!;
      assert.equal(task.state, "assigned");
      const work = daemon.workRepository(id)!;
      assert.equal(work.resultCommit, commit);
      assert.equal(work.startCommit, commit);
      assert.equal(work.baseBranch, "stable/release");
      const attempt = daemon.attempt(task.attemptId!)!;
      const workspace = daemon.agent(attempt.agentId)!.spec.workspace!;
      assert.equal(fixtureGit(workspace.path, "rev-parse", "HEAD"), commit);
      assert.match(view, new RegExp(`${id}: assigned[^\n]*Base branch: stable/release[^\n]*Start commit: ${commit}`));
    }
  } finally { await daemon.close(); }
});

test("invalid Task sources finish on replay and on submission without blocking valid Tasks", { timeout: 10_000 }, async t => {
  const root = await realpath(await mkdtemp(testRootPrefix()));
  t.after(() => rm(root, { recursive: true, force: true }));
  const paths = testPaths(root);
  await mkdir(paths.runtime);
  await mkdir(paths.state, { recursive: true });
  const { source, first } = await bareRepository(root);
  const { host, blocks } = fakeHost();
  const daemonOptions = { ...options(paths), host };
  const input = editGoal(source, first);
  const record = openRecord(paths.record);
  let replayId: string;
  try {
    const kernel = createKernel(record, { ...daemonOptions, agentDirectory: () => paths.piProfile,
      workspaceDirectory: () => paths.state, newId: randomUUID, clock: fakeClock() });
    const task = kernel.createGoal({ ...input, repository: { source, repository: source,
      branch: "fix/replay", startCommit: "a".repeat(40) } });
    assert.ok(task.ok);
    replayId = task.value.taskId;
  } finally { record.close(); }

  const submit = async (repository: string, commit: string | undefined, branch: string) => {
    const { stdout } = await exec(process.execPath,
      [programs.cli, "dev-create-task", input.role, repository, ...(commit ? [commit] : []), branch, input.instructions], {
        env: { ...process.env, HOME: paths.root, XDG_RUNTIME_DIR: paths.runtime }, timeout: 5000,
      });
    const id = /^Task (\S+) created$/m.exec(stdout)?.[1];
    assert.ok(id);
    return id;
  };
  const failed = new Map([[replayId, "missing-start-commit"]]);
  const daemon = await startDaemon(daemonOptions);
  try {
    failed.set(await submit(source, "b".repeat(40), "fix/missing-start"), "missing-start-commit");
    failed.set(await submit(join(root, "missing.git"), first, "fix/missing-repo"), "repository-unavailable");
    failed.set(await submit(`file:///${root}/missing%XX`, first, "fix/malformed-url"), "repository-unavailable");
    const unreachable = join(root, "unreachable.git");
    fixtureGit(root, "clone", "--", source, unreachable);
    fixtureGit(unreachable, "remote", "set-url", "origin", join(root, "gone.git"));
    failed.set(await submit(unreachable, undefined, "fix/unreachable"), "repository-unavailable");
    const unborn = join(root, "unborn.git");
    fixtureGit(root, "init", "--bare", unborn);
    failed.set(await submit(unborn, undefined, "fix/unborn"), "no-default-branch");
    fixtureGit(source, "branch", "fix/taken", first);
    failed.set(await submit(source, undefined, "fix/taken"), "remote-branch-in-use");
    assert.equal(blocks.size, 0);
    const valid = await daemon.createGoal(input);
    assert.ok(valid.ok);
    assert.ok(daemon.task(valid.value.taskId)?.attemptId);
    assert.equal(blocks.size, 1);
    const { stdout } = await status(paths);
    for (const [id, error] of failed) {
      assert.equal(daemon.task(id)?.state, "failed");
      assert.equal(daemon.task(id)?.attemptId, null);
      assert.ok(stdout.includes(`${id}: failed`));
      assert.match(stdout, new RegExp(`${id}: failed[^\n]*${error}`));
    }
  } finally { await daemon.close(); }

  const restarted = await startDaemon(daemonOptions);
  try {
    for (const [id] of failed) assert.equal(restarted.task(id)?.state, "failed");
    const valid = await restarted.createGoal(editGoal(source, first, "fix/another"));
    assert.ok(valid.ok);
    assert.ok(restarted.task(valid.value.taskId)?.attemptId);
    assert.equal(blocks.size, 1);
    const observed = openRecord(paths.record);
    try {
      assert.ok(!observed.pendingEffects().some(effect => effect.kind === "fetch-checkout"));
      const failures = observed.events().filter(event => event.kind === "checkout-failed");
      assert.equal(failures.length, failed.size);
      // A repository that cannot be identified fails at submission, ahead of earlier Tasks' queued fetches.
      assert.deepEqual(new Map(failures.map(({ taskId, error }) => [taskId, error])), failed);
    } finally { observed.close(); }
  } finally { await restarted.close(); }
});

test("the kernel provisions a repository with more than 1 MiB of branch names across restart", { timeout: 25_000 }, async t => {
  const root = await realpath(await mkdtemp(testRootPrefix()));
  t.after(() => rm(root, { recursive: true, force: true }));
  const paths = testPaths(root);
  await mkdir(paths.runtime);
  await mkdir(paths.state, { recursive: true });
  const { source, first } = await bareRepository(root);
  const refs = Array.from({ length: 6000 }, (_, i) => `refs/heads/${"long".repeat(45)}-${String(i).padStart(4, "0")}`);
  assert.ok(Buffer.byteLength(refs.join("\n")) > 1024 * 1024);
  // Pack the disposable fixture's branches in one write rather than spawning Git for each ref.
  await writeFile(join(source, "packed-refs"), refs.map(ref => `${first} ${ref}\n`).join(""));
  const last = refs.at(-1)!;
  assert.equal(fixtureGit(source, "rev-parse", last), first);

  const { host, blocks } = fakeHost();
  const wiring = { ...options(paths), host };
  const input = editGoal(source, first);
  const record = openRecord(paths.record);
  let taskId: string;
  try {
    const kernel = createKernel(record, { ...wiring, agentDirectory: () => paths.piProfile,
      workspaceDirectory: () => paths.state, newId: randomUUID, clock: fakeClock() });
    const task = kernel.createGoal({ ...input, repository: { source, repository: source, branch: input.repository.branch, startCommit: first } });
    assert.ok(task.ok);
    taskId = task.value.taskId;
    assert.equal(record.pendingEffects()[0]?.kind, "fetch-checkout");
  } finally { record.close(); }

  // A changed origin must not change the identity recorded by the creation command.
  const changedOrigin = join(root, "different.git");
  fixtureGit(source, "remote", "add", "origin", changedOrigin);
  assert.deepEqual(await git.identify(source), { source, repository: changedOrigin });
  const daemon = await startDaemon(wiring);
  const { gitDir } = repositoryPaths(paths.state, source);
  try {
    const task = daemon.task(taskId)!;
    assert.equal(task.state, "assigned");
    assert.equal(daemon.workRepository(taskId)?.checkout?.repository, source);
    const attempt = daemon.attempt(task.attemptId!)!;
    const agent = daemon.agent(attempt.agentId)!;
    assert.ok(agent.blockId);
    assert.equal(fixtureGit(agent.spec.workspace!.path, "rev-parse", "HEAD"), first);
    assert.equal(fixtureGit(gitDir, "rev-parse", `refs/teg-source/${last.slice("refs/".length)}`), first);
    assert.equal(fixtureGit(gitDir, "for-each-ref", "--format=%(refname)", "refs/heads"), `refs/heads/teg/${taskId}/${attempt.agentId}`);
  } finally { await daemon.close(); }

  const restarted = await startDaemon(wiring);
  try {
    assert.equal(restarted.task(taskId)?.state, "failed");
    assert.equal(blocks.size, 0);
    fixtureGit(source, "remote", "remove", "origin");
    const later = await restarted.createGoal(editGoal(source, first, "fix/another"));
    assert.ok(later.ok);
    assert.equal(restarted.task(later.value.taskId)?.state, "assigned");
    assert.equal(blocks.size, 1);
    const observed = openRecord(paths.record);
    try { assert.ok(!observed.pendingEffects().some(effect => effect.kind === "fetch-checkout")); }
    finally { observed.close(); }
  } finally { await restarted.close(); }
});

test("a Checkout without a Git identity fails the Task before any Specialist launches", async t => {
  const root = await realpath(await mkdtemp(testRootPrefix()));
  t.after(() => rm(root, { recursive: true, force: true }));
  const paths = testPaths(root);
  await mkdir(paths.runtime);
  const { author, first } = await bareRepository(root);
  fixtureGit(author, "config", "user.email", "");
  const { host, blocks } = fakeHost();
  const daemon = await startDaemon({ ...options(paths), host });
  try {
    const created = await daemon.createGoal(editGoal(author, first));
    assert.ok(created.ok);
    const task = daemon.task(created.value.taskId);
    assert.equal(task?.state, "failed");
    assert.equal(task?.attemptId, null);
    assert.equal(blocks.size, 0);
    const { stdout } = await status(paths);
    assert.match(stdout, /missing-git-identity/);
  } finally { await daemon.close(); }
});

test("a recorded Workspace request survives a crash before Git runs and is fulfilled before launch", { timeout: 5000 }, async t => {
  const root = await realpath(await mkdtemp(testRootPrefix()));
  t.after(() => rm(root, { recursive: true, force: true }));
  const paths = testPaths(root);
  await mkdir(paths.runtime, { mode: 0o700 });
  const { host } = fakeHost();
  const { source, first } = await bareRepository(root);
  const { gitDir, workspace } = repositoryPaths(paths.state, source);
  const daemon = await startDaemon({ ...options(paths), host, sandbox: fakeSandbox(async () => ["test probe failure"]) });
  const task = await daemon.createGoal(editGoal(source, first));
  await daemon.close();
  assert.ok(task.ok);

  const ids = ["probe-1", "agent-1", "a11a1b37-7cea-4f4a-9a05-de7df8010303", "workspace-1", "attempt-1", "message-1"];
  const record = openRecord(paths.record);
  try {
    const kernel = createKernel(record, { ...options(paths), agentDirectory: () => paths.piProfile,
      workspaceDirectory: (repo, agent) => repositoryPaths(paths.state, repo).workspace(agent),
      newId: () => ids.shift()!, clock: fakeClock() });
    passStartupProbe(kernel);
    assert.ok(kernel.dispatch(task.value.taskId, []).ok);
  } finally { record.close(); }
  await assert.rejects(stat(workspace("agent-1")), { code: "ENOENT" });

  const restarted = await startDaemon({ ...options(paths), host: { ...host, async createBlock(request) {
    assert.equal(fixtureGit(workspace("agent-1"), "rev-parse", "HEAD"), first);
    assert.equal(fixtureGit(workspace("agent-1"), "branch", "--show-current"), `teg/${task.value.taskId}/agent-1`);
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

test("restart adopts the Planner's first Workspace and creates one block with both", { timeout: 5000 }, async t => {
  const root = await realpath(await mkdtemp(testRootPrefix()));
  t.after(() => rm(root, { recursive: true, force: true }));
  const paths = testPaths(root);
  await Promise.all([paths.state, paths.runtime].map(path => mkdir(path, { recursive: true })));
  const other = join(root, "other");
  await mkdir(other);
  const repositories = await Promise.all([bareRepository(root), bareRepository(other)]);
  const definition = { name: "review", director: "director", planner: "engineer", staffing: { engineer: 1 }, reviewCycleLimit: 2, gates: [] };
  const operationRoles = new Map([["engineer", { kind: "specialist" as const, env: {} }],
    ["lead", { kind: "chief" as const, env: {} }], ["director", { kind: "director" as const, env: {} }]]);
  const { host, blocks } = fakeHost();
  const wiring = { ...options(paths), roles: operationRoles, operationDefinitions: [definition], host };
  const record = openRecord(paths.record);
  const planner = await (async () => {
    try {
      const kernel = createKernel(record, { ...wiring, agentDirectory: id => join(paths.state, id),
        workspaceDirectory: (repo, agentId) => repositoryPaths(paths.state, repo).workspace(agentId), newId: randomUUID, clock: fakeClock() });
      passStartupProbe(kernel);
      assert.ok(kernel.ensureChief([]).ok);
      const [chief] = record.agentStatuses();
      const started = kernel.applyReport(chief, { version: 1, kind: "start-operation", sequence: 1, definition: definition.name,
        title: "Review source", instructions: "Prepare a Plan", repositories: repositories.map(({ source }) => ({ address: source })) },
      { repositories: repositories.map(({ source }) => ({ source, repository: source })), gateRepositories: {} });
      assert.ok(started.ok && started.value && "operationId" in started.value);
      const fetches = kernel.pendingEffects().filter(effect => effect.kind === "fetch-checkout");
      for (const [i, { source, first }] of repositories.entries()) {
        const { gitDir } = repositoryPaths(paths.state, source);
        const fetched = await git.fetchCheckout({ source, repository: source, gitDir });
        assert.ok(!("error" in fetched));
        assert.ok(kernel.checkoutFinished(fetches[i].id, { repository: source, gitDir, baseBranch: fetched.baseBranch,
          startCommit: first, identity: fetched.identity }).ok);
      }
      assert.ok(kernel.preparePlanningTasks().ok);
      const [task] = kernel.status().tasks;
      const attempt = kernel.dispatch(task.id, []);
      assert.ok(attempt.ok);
      const effect = kernel.pendingEffects().find(effect => effect.kind === "create-workspace");
      assert.ok(effect);
      // Git completed; the kernel stopped before recording its result.
      await git.createWorkspace(effect);
      return { attempt: attempt.value, operationId: started.value.operationId };
    } finally { record.close(); }
  })();
  await Promise.all(repositories.map(repo => repo.push("new default head")));
  const daemon = await startDaemon(wiring);
  try {
    const { agentId, taskId } = planner.attempt;
    for (const { source, first } of repositories) {
      const workspace = daemon.workspace(agentId, source);
      assert.ok(workspace);
      assert.equal(fixtureGit(workspace.path, "rev-parse", "HEAD"), first);
      assert.equal(fixtureGit(workspace.path, "branch", "--show-current"), `teg/${planner.operationId}/${agentId}`);
    }
    assert.equal(daemon.task(taskId)?.attemptId, planner.attempt.id);
    const observed = openRecord(paths.record);
    try {
      assert.equal(observed.taskStatuses().length, 1);
      assert.deepEqual(observed.agentStatuses().filter(agent => agent.roleKind === "specialist").map(agent => agent.agentId), [agentId]);
      const [block, ...extra] = observed.agentBlocks(agentId);
      assert.deepEqual(extra, []);
      assert.equal(block.blockId, `block:${block.id}`);
      assert.deepEqual([...blocks.values()].filter(request => request.command.at(-2) === agentId).map(request => request.id), [block.id]);
    } finally { observed.close(); }
  } finally { await daemon.close(); }
});

for (const restartAt of ["before copy", "after copy", "after branch delivery"] as const) {
  test(`local delivery replays ${restartAt} and records the result once`, async t => {
    const root = await realpath(await mkdtemp(testRootPrefix()));
    t.after(() => rm(root, { recursive: true, force: true }));
    const paths = testPaths(root);
    await mkdir(paths.runtime);
    const { source, first } = await bareRepository(root);
    const daemonOptions = { ...options(paths), host: fakeHost().host };
    const { kernelDir, gitDir, workspace } = repositoryPaths(paths.state, source);
    const daemon = await startDaemon(daemonOptions);
    const branch = "fix/delivery";
    const { taskId, goalId, identity, report } = await (async () => {
      try {
        const task = await daemon.createGoal(editGoal(source, first, branch));
        assert.ok(task.ok);
        assert.equal(fixtureGit(kernelDir, "cat-file", "-t", first), "commit");
        const attempt = daemon.attempt(daemon.task(task.value.taskId)!.attemptId!)!;
        const { agentId, launchNumber } = daemon.agent(attempt.agentId)!;
        const path = workspace(agentId);
        fixtureGit(path, "commit", "--allow-empty", "-m", "change");
        const commit = fixtureGit(path, "rev-parse", "HEAD");
        fixtureGit(path, "reset", "--hard", first);
        return { ...task.value, identity: { agentId, launchNumber },
          report: { attemptId: attempt.id, result: "done" as const, summary: "Changed", commit } };
      } finally { await daemon.close(); }
    })();
    const record = openRecord(paths.record);
    try {
      const kernel = createKernel(record, { ...daemonOptions, agentDirectory: () => paths.piProfile,
        workspaceDirectory: () => workspace(identity.agentId), newId: randomUUID, clock: fakeClock() });
      assert.ok(kernel.reportOutcome(identity, report).ok);
      if (restartAt !== "before copy") {
        const effect = record.pendingEffects().find(effect => effect.kind === "copy-commit")!;
        const result = await git.copyCommit({ ...effect, kernelDir });
        assert.equal(result.status, "accepted");
        fixtureGit(gitDir, "reflog", "expire", "--expire=now", "--all");
        fixtureGit(gitDir, "gc", "--prune=now");
        assert.throws(() => fixtureGit(gitDir, "cat-file", "-t", report.commit));
        if (restartAt === "after branch delivery") {
          assert.ok(kernel.copyCommitFinished(effect.id, result).ok);
          const delivery = record.pendingEffects().find(effect => effect.kind === "deliver-branch")!;
          await git.deliverBranch({ ...delivery, kernelDir });
          assert.equal(fixtureGit(gitDir, "rev-parse", `refs/heads/${branch}`), report.commit);
        }
      }
      assert.equal(kernel.status().goals[0].state, "open");
      assert.equal(kernel.status().goals[0].delivery, null);
    } finally { record.close(); }

    const restarted = await startDaemon(daemonOptions);
    try {
      assert.equal(restarted.task(taskId)?.state, "done");
      assert.equal(restarted.workRepository(taskId)?.resultCommit, report.commit);
      assert.equal(restarted.attempt(report.attemptId)?.outcome, "done");
      assert.equal(fixtureGit(kernelDir, "rev-list", report.commit), `${report.commit}\n${first}`);
      assert.equal(fixtureGit(gitDir, "rev-parse", `refs/heads/${branch}`), report.commit);
      const { stdout } = await status(paths);
      assert.ok(stdout.includes(`${goalId}: ready | Title: Edit file.txt. | Task: ${taskId} | Result commit: ${report.commit} | Branch: ${branch} | Teg checkout: ${gitDir}`));
      assert.ok(stdout.includes(`${taskId}: done | Role: engineer | Agent: ${identity.agentId} | Attempt: ${report.attemptId} | Result commit: ${report.commit}`));
      assert.ok(stdout.includes(`${identity.agentId}: stopped | Launch: ${identity.launchNumber}`));
      assert.match(stdout, /Startup probe: passed \(test-runtime\)/);
      fixtureGit(workspace(identity.agentId), "switch", "--detach");
      fixtureGit(gitDir, "update-ref", "-d", `refs/heads/teg/${taskId}/${identity.agentId}`);
      assert.ok((await restarted.reportOutcome(identity, report)).ok);
      assert.equal(restarted.workRepository(taskId)?.resultCommit, report.commit);
      const observed = openRecord(paths.record);
      try {
        assert.equal(observed.events().filter(event => event.kind === "outcome-reported").length, 1);
        assert.equal(observed.events().filter(event => event.kind === "outcome-accepted").length, 1);
        assert.equal(observed.events().filter(event => event.kind === "goal-ready").length, 1);
        assert.ok(!observed.pendingEffects().some(effect => effect.kind === "copy-commit" || effect.kind === "deliver-branch"));
      } finally { observed.close(); }
    } finally { await restarted.close(); }
  });
}

for (const failure of ["branch delivery", "submodule", "locked Workspace", "shared branch"] as const) {
  test(`a Git refusal leaves the kernel running and able to restart: ${failure}`, { timeout: 30_000 }, async t => {
    const root = await realpath(await mkdtemp(testRootPrefix()));
    t.after(() => rm(root, { recursive: true, force: true }));
    const paths = testPaths(root);
    await mkdir(paths.runtime);
    const { source, author, first, push } = await bareRepository(root);
    let base = first;
    if (failure === "submodule") {
      const module = join(root, "module.git");
      fixtureGit(root, "clone", "--bare", source, module);
      fixtureGit(author, "-c", "protocol.file.allow=always", "submodule", "add", module, "module");
      base = await push("with module");
    }
    const clock = fakeClock();
    const wiring = { ...options(paths), clock, host: fakeHost().host };
    const { gitDir, workspace } = repositoryPaths(paths.state, source);
    const deliver = async (daemon: Awaited<ReturnType<typeof startDaemon>>, branch: string, prepare?: (path: string) => void) => {
      const created = await daemon.createGoal(editGoal(source, base, branch));
      assert.ok(created.ok);
      const { goalId, taskId } = created.value;
      const attempt = daemon.attempt(daemon.task(taskId)!.attemptId!)!;
      const path = workspace(attempt.agentId);
      prepare?.(path);
      fixtureGit(path, "commit", "--allow-empty", "-m", "change");
      const commit = fixtureGit(path, "rev-parse", "HEAD");
      assert.ok((await daemon.reportOutcome(daemon.agent(attempt.agentId)!,
        { attemptId: attempt.id, result: "done", summary: "Changed", commit })).ok);
      return { goalId, commit, path };
    };
    const shows = async (pattern: RegExp) => assert.match((await status(paths)).stdout, pattern);
    const reason = { "branch delivery": /Branch delivery failed: ".*'refs\/heads\/docs\/agent' exists.*" \| retry scheduled/,
      submodule: /Kept Workspaces:\n.*\n.*submodules/, "locked Workspace": /Kept Workspaces:\n.*\n.*locked/,
      "shared branch": /Kept Workspaces:\n.*\n.*branch remains: .*elsewhere/ }[failure];

    const daemon = await startDaemon(wiring);
    let blocked: Awaited<ReturnType<typeof deliver>>;
    try {
      blocked = await deliver(daemon, "docs", path => {
        if (failure === "branch delivery") fixtureGit(path, "branch", "docs/agent");
        if (failure === "submodule") fixtureGit(path, "-c", "protocol.file.allow=always", "submodule", "update", "--init");
        if (failure === "locked Workspace") fixtureGit(path, "worktree", "lock", path);
        if (failure === "shared branch") {
          fixtureGit(path, "worktree", "add", "--force", join(root, "elsewhere"), fixtureGit(path, "branch", "--show-current"));
        }
      });
      if (failure !== "branch delivery") {
        await cli(paths, "accept", blocked.goalId, blocked.commit);
        await daemon.renewModelTokens();
      }
      await shows(reason);
      const other = await deliver(daemon, "fix/other");
      await shows(new RegExp(`${other.goalId}: ready`));
    } finally { await daemon.close(); }

    const restarted = await startDaemon(wiring);
    try {
      await shows(reason);
      const later = await deliver(restarted, "fix/later");
      await shows(new RegExp(`${later.goalId}: ready`));
      if (failure === "branch delivery") {
        await shows(new RegExp(`${blocked.goalId}: open`));
        fixtureGit(gitDir, "update-ref", "-d", "refs/heads/docs/agent");
        clock.advance(30_000);
        await restarted.renewModelTokens();
        await shows(new RegExp(`${blocked.goalId}: ready`));
        assert.doesNotMatch((await status(paths)).stdout, /Branch delivery failed/);
        assert.equal(fixtureGit(gitDir, "rev-parse", "refs/heads/docs"), blocked.commit);
      }
    } finally { await restarted.close(); }
  });
}

test("a remote branch above the Goal's branch fails its Task before an Agent launches", async t => {
  const root = await realpath(await mkdtemp(testRootPrefix()));
  t.after(() => rm(root, { recursive: true, force: true }));
  const paths = testPaths(root);
  await mkdir(paths.runtime);
  const { source, first } = await bareRepository(root);
  fixtureGit(source, "branch", "fix", first);
  const { host, blocks } = fakeHost();
  const daemon = await startDaemon({ ...options(paths), host });
  try {
    const created = await daemon.createGoal(editGoal(source, first, "fix/typo"));
    assert.ok(created.ok);
    assert.equal(daemon.task(created.value.taskId)?.state, "failed");
    assert.equal(blocks.size, 0);
    assert.match((await status(paths)).stdout, /: failed [^\n]*remote-branch-in-use/);
  } finally { await daemon.close(); }
});

for (const recovery of ["foreign branch", "before draft creation", "after draft creation"] as const) test(`GitHub delivery recovers: ${recovery}`, async t => {
  const conflict = recovery === "foreign branch";
  const root = await realpath(await mkdtemp(testRootPrefix()));
  t.after(() => rm(root, { recursive: true, force: true }));
  const paths = testPaths(root);
  await Promise.all([paths.runtime, paths.config].map(path => mkdir(path, { recursive: true })));
  const { source, first } = await bareRepository(root);
  fixtureGit(source, "branch", "-m", "release");
  const repository = "https://forge.example/owner/project.git";
  const config = join(root, "global.gitconfig");
  process.env.GIT_CONFIG_GLOBAL = config;
  t.after(() => { process.env.GIT_CONFIG_GLOBAL = fixtureGitConfig; });
  await writeFile(config, `[include]\npath = ${fixtureGitConfig}\n[url "${source}"]\ninsteadOf = ${repository}\n`);
  await writeFile(join(paths.config, "role.md"), "Work only in the Workspace.");
  const model = { provider: "openai-codex", id: "gpt-6.2-sol", thinking: "high" };
  await writeFile(paths.configFile, JSON.stringify({ checkouts: [], forges: [{ host: "Forge.Example", kind: "github" }],
    forgeGate: { firstResultTimeoutMs: 60_000, completionTimeoutMs: 90_000 }, roles: [
      { name: "lead", kind: "chief", model, instructions: "role.md" },
      { name: "engineer", kind: "specialist", model, instructions: "role.md" },
    ] }));
  const { roles: _roles, ...wiring } = options(paths);
  const clock = fakeClock();
  const { forge, pullRequests, reads, setCI } = fakeForge();
  const { setDraft } = forge;
  const hasCI = recovery === "before draft creation";
  const mutations: boolean[] = [];
  forge.setDraft = async request => {
    mutations.push(request.draft);
    const result = await setDraft(request);
    return !hasCI && mutations.length === 1 ? { error: "GitHub API reply lost" } : result;
  };
  const startup = { ...wiring, root, clock, host: fakeHost().host, forge };
  const daemon = await startDaemon(startup);
  const branch = "fix/forge";
  const ref = `refs/heads/${branch}`;
  const hook = join(source, "hooks", "pre-receive");
  let commit: string;
  let taskId: string;
  try {
    const created = await daemon.createGoal(editGoal(repository, first, branch));
    assert.ok(created.ok);
    taskId = created.value.taskId;
    const attempt = daemon.attempt(daemon.task(created.value.taskId)!.attemptId!)!;
    const { workspace } = repositoryPaths(paths.state, repository);
    const path = workspace(attempt.agentId);
    if (hasCI) {
      await mkdir(join(path, ".github/workflows"), { recursive: true });
      await writeFile(join(path, ".github/workflows/ci.yml"), "on: push\n");
      fixtureGit(path, "add", ".github");
    }
    fixtureGit(path, "commit", "--allow-empty", "-m", "change");
    commit = fixtureGit(path, "rev-parse", "HEAD");
    await writeFile(hook, "#!/bin/sh\nexit 1\n", { mode: 0o700 });
    assert.ok((await daemon.reportOutcome(daemon.agent(attempt.agentId)!,
      { attemptId: attempt.id, result: "done", summary: "Changed", commit })).ok);
    assert.match((await status(paths)).stdout, /Git push failed; retry scheduled/);
    assert.equal(fixtureGit(source, "branch", "--list", branch), "");
  } finally { await daemon.close(); }

  await rm(hook);
  if (conflict) fixtureGit(source, "update-ref", ref, first);
  clock.advance(29_999);
  const restarted = await startDaemon(startup);
  try {
    assert.equal(fixtureGit(source, "branch", "--list", branch).trim(), conflict ? branch : "");
    assert.match((await status(paths)).stdout, /Git push failed; retry scheduled/);
    if (conflict) {
      clock.advance(1);
      await restarted.renewModelTokens();
      assert.match((await status(paths)).stdout, /stopped; the remote branch was changed or deleted/);
      assert.equal(pullRequests.length, 0);
      assert.equal(fixtureGit(source, "rev-parse", ref), first);
      fixtureGit(source, "update-ref", "-d", ref);
      clock.advance(30_000);
      await restarted.renewModelTokens();
      assert.equal(fixtureGit(source, "branch", "--list", branch), "");
      return;
    }
  } finally { await restarted.close(); }

  const { kernelDir, workspace } = repositoryPaths(paths.state, repository);
  const withKernel = async (run: (kernel: ReturnType<typeof createKernel>, record: ReturnType<typeof openRecord>) => Promise<void>) => {
    const record = openRecord(paths.record);
    try {
      const kernel = createKernel(record, { ...options(paths), clock, newId: randomUUID,
        agentDirectory: () => paths.piProfile, workspaceDirectory: (_, agentId) => workspace(agentId) });
      await run(kernel, record);
    } finally { record.close(); }
  };
  clock.advance(1);
  await withKernel(async kernel => {
    const push = kernel.pendingEffects().find(effect => effect.kind === "push-branch")!;
    assert.deepEqual(await git.pushBranch({ ...push, kernelDir }), { status: "pushed" });
    assert.ok(kernel.pushBranchFinished(push.id, { status: "pushed" }).ok);
    const intent = kernel.pendingEffects().find(effect => effect.kind === "deliver-pull-request")!;
    assert.deepEqual({ base: intent.baseBranch, title: intent.title, body: intent.body },
      { base: "release", title: "Edit file.txt.", body: "Changed" });
    if (recovery === "after draft creation") assert.ok(!("error" in await forge.openDraft(intent)));
    // Stop with the intent on disk but no recorded result, even if the draft already exists.
  });
  if (!hasCI) {
    const interrupted = await startDaemon(startup);
    try {
      assert.match((await status(paths)).stdout, /: open \| Title: Edit file/);
      assert.match((await status(paths)).stdout, /Pull request: GitHub API reply lost \| retry scheduled/);
      assert.equal(pullRequests[0].draft, false);
      assert.deepEqual(mutations, [false]);
    } finally { await interrupted.close(); }
    clock.advance(30_000);
  }
  const recovered = await startDaemon(startup);
  try {
    const { stdout } = await status(paths);
    assert.match(stdout, hasCI ? /: open \| Title: Edit file/ : /: ready \| Title: Edit file/);
    assert.match(stdout, hasCI ? /Pull request: .*\/pull\/1 \| draft \| forge Gate waiting/ : /Pull request: .*\/pull\/1 \| ready/);
    assert.equal(pullRequests[0].draft, hasCI);
    assert.deepEqual(mutations, hasCI ? [] : [false]);
    assert.equal(pullRequests.length, 1);
    assert.equal(pullRequests[0].baseBranch, "release");
    assert.equal(pullRequests[0].title, "Edit file.txt.");
    assert.equal(fixtureGit(source, "rev-parse", ref), commit);
    assert.equal(fixtureGit(source, "branch", "--list", "teg/*"), "");
    assert.deepEqual(reads, hasCI ? [{ repository, commit }] : []);
    if (hasCI) {
      const { readCI } = forge;
      forge.readCI = async () => ({ error: "GitHub API call failed" });
      clock.advance(30_000);
      await recovered.renewModelTokens();
      assert.match((await status(paths)).stdout, /draft \| forge Gate waiting\n {6}CI read failed: GitHub API call failed \| retry scheduled/);
      forge.readCI = readCI;
      setCI(repository, commit, [{ name: "Tests", url: "https://example.test/ci", status: "passed" }]);
      clock.advance(30_000);
      await recovered.renewModelTokens();
      assert.match((await status(paths)).stdout, /draft \| forge Gate pending/);
    }
  } finally { await recovered.close(); }

  if (hasCI) {
    clock.advance(29_999);
    const polling = await startDaemon(startup);
    try {
      assert.equal(reads.length, 2);
      assert.ok(pullRequests[0].draft);
      clock.advance(1);
      await polling.renewModelTokens();
      assert.match((await status(paths)).stdout, /ready \| forge Gate passed/);
      assert.equal(pullRequests[0].draft, false);
      assert.deepEqual(mutations, [false]);
      clock.advance(30_000);
      await polling.renewModelTokens();
      assert.deepEqual(reads, Array.from({ length: 3 }, () => ({ repository, commit })));
    } finally { await polling.close(); }
  }

  if (recovery === "after draft creation") {
    const pr = pullRequests[0];
    let revised: string;
    await withKernel(async (kernel, record) => {
      assert.equal(record.events().filter(event => event.kind === "goal-ready").length, 1);
      const chief = kernel.status().agents.find(agent => agent.roleKind === "chief")!;
      const firstAttempt = record.attempt(record.task(taskId)!.attemptId!)!;
      assert.equal(record.agent(firstAttempt.agentId)?.state, "stopped");
      assert.ok(kernel.applyReport(chief, { version, kind: "send-back-task", sequence: 1, taskId, instructions: "Revise it." }).ok);
      passStartupProbe(kernel);
      const dispatched = kernel.dispatch(taskId, []);
      assert.ok(dispatched.ok);
      const specialist = record.agent(firstAttempt.agentId)!;
      const login = kernel.pendingEffects().find(effect => effect.kind === "model-token")!;
      assert.ok(kernel.modelTokenFinished(login.id, { expires: clock.now() + 600_000 }).ok);
      assert.ok(kernel.blockCreated(login.id, "revised-block").ok);
      assert.ok(kernel.hello(specialist).ok);
      const path = workspace(specialist.agentId);
      await mkdir(join(path, ".github/workflows"), { recursive: true });
      await writeFile(join(path, ".github/workflows/ci.yaml"), "on: [pull_request]\n");
      fixtureGit(path, "add", ".github");
      fixtureGit(path, "commit", "-m", "revision");
      revised = fixtureGit(path, "rev-parse", "HEAD");
      assert.ok(kernel.reportOutcome(specialist, { attemptId: dispatched.value.id, result: "done", summary: "Revised", commit: revised }).ok);
    });
    let draftAttempts = 0;
    forge.setDraft = async request => {
      assert.equal(request.draft, true);
      assert.equal(fixtureGit(source, "rev-parse", ref), commit);
      return ++draftAttempts === 1 ? { error: "Could not return to draft" } : setDraft(request);
    };
    const updateDescription = forge.updateDescription;
    let updates = 0;
    forge.updateDescription = async request => ++updates === 1 ? { error: "GitHub API call failed" } : updateDescription(request);
    const update = await startDaemon(startup);
    try {
      assert.match((await status(paths)).stdout, /Pull request: Could not return to draft \| retry scheduled/);
      assert.equal(fixtureGit(source, "rev-parse", ref), commit);
      assert.equal(pr.draft, false);
      assert.equal(updates, 0);
      clock.advance(30_000);
      await update.renewModelTokens();
      assert.equal(draftAttempts, 2);
      assert.equal(pr.draft, true);
      assert.equal(fixtureGit(source, "rev-parse", ref), revised!);
      assert.match((await status(paths)).stdout, /Pull request: GitHub API call failed \| retry scheduled/);
      assert.equal(pr.body, "Changed");
      clock.advance(29_999);
      await update.renewModelTokens();
      assert.equal(updates, 1);
      clock.advance(1);
      await update.renewModelTokens();
      assert.deepEqual(pullRequests.map(({ number, body, draft }) => ({ number, body, draft })), [{ number: 1, body: "Revised", draft: true }]);
      assert.match((await status(paths)).stdout, /Pull request: .*\/pull\/1 \| draft \| forge Gate waiting/);
      assert.deepEqual(reads, [{ repository, commit: revised! }]);
      setCI(repository, revised!, [
        { name: "Build", url: "https://example.test/build", status: "failed" },
        { name: "Tests", url: "https://example.test/tests", status: "pending" },
      ]);
      clock.advance(30_000);
      await update.renewModelTokens();
      assert.match((await status(paths)).stdout, /draft \| forge Gate pending/);
      clock.advance(30_000);
      await update.renewModelTokens();
      const failed = (await status(paths)).stdout;
      assert.match(failed, /draft \| forge Gate failed/);
      assert.match(failed, /CI did not finish before the completion limit/);
      assert.match(failed, /"Build": "https:\/\/example\.test\/build"/);
      clock.advance(30_000);
      await update.renewModelTokens();
      assert.deepEqual(reads, Array.from({ length: 3 }, () => ({ repository, commit: revised! })));
    } finally { await update.close(); }
  }
});

for (const overflow of [false, true]) test(`forge Gate evidence reaches Chief and the sent-back Specialist ${overflow ? "via reports" : "inline"}`,
  { timeout: 15_000 }, async t => {
    const root = await realpath(await mkdtemp(testRootPrefix()));
    t.after(() => rm(root, { recursive: true, force: true }));
    const paths = testPaths(root);
    await mkdir(paths.runtime);
    const { source, first } = await bareRepository(root);
    const repository = "https://github.com/owner/project.git";
    const config = join(root, "global.gitconfig");
    process.env.GIT_CONFIG_GLOBAL = config;
    t.after(() => { process.env.GIT_CONFIG_GLOBAL = fixtureGitConfig; });
    await writeFile(config, `[include]\npath = ${fixtureGitConfig}\n[url "${source}"]\ninsteadOf = ${repository}\n`);
    const { forge, pullRequests, setCI, jobLogs, logReads, reruns } = fakeForge();
    const clock = fakeClock();
    const daemon = await startDaemon({ ...options(paths), clock, forge, host: fakeHost().host,
      roles: new Map([["engineer", { env: {} }], ["lead", { kind: "chief", env: {} }]]) });
    t.after(() => daemon.close());

    const observed = openRecord(paths.record);
    t.after(() => observed.close());
    const chief = observed.agentStatuses().find(agent => agent.roleKind === "chief")!;
    async function connect({ agentId, launchNumber }: typeof chief) {
      const socket = createConnection(paths.launcherSocket);
      const reader = lines(socket);
      socket.write(encode({ version, kind: "launch-request", agentId, launchNumber }));
      const spec = await receive(messages.launchSpec, reader);
      socket.write(encode({ version, kind: "hello", agentId, launchNumber }));
      await receive(messages.helloReply, reader);
      const ack = (id: string) => socket.write(encode({ version, kind: "message-ack", id }));
      return { socket, reader, spec, ack };
    }
    const supervisor = await connect(chief);
    const created = await daemon.createGoal(editGoal(repository, first));
    assert.ok(created.ok);
    const { taskId } = created.value;
    const specialist = observed.agentStatuses().find(agent => agent.roleKind === "specialist")!;
    const engineer = await connect(specialist);
    const task = await receive(messages.taskMessage, engineer.reader);
    engineer.ack(task.id);
    const workspace = task.workspace!;
    await mkdir(join(workspace, ".github/workflows"), { recursive: true });
    await writeFile(join(workspace, ".github/workflows/ci.yml"), "on: push\n");
    fixtureGit(workspace, "add", ".github");
    fixtureGit(workspace, "commit", "-m", "Add automation");
    const commit = fixtureGit(workspace, "rev-parse", "HEAD");
    assert.ok((await daemon.reportOutcome(specialist, { attemptId: task.attemptId, result: "done", summary: "Changed", commit })).ok);
    supervisor.ack((await receive(messages.notice, supervisor.reader)).id); // The accepted attempt, before the Gate result.

    const jobs = Array.from({ length: 30 }, (_, i) => ({ id: i + 1, name: `job-${i + 1}` }));
    const tail = Array.from({ length: 200 }, (_, i) => `retained line ${i + 51}\n`).join("");
    for (const { id } of jobs.slice(0, -1)) jobLogs.set(id, `${id}: ${tail}`);
    const description = overflow ? `Exact start ${"\u0001".repeat(3_000)} exact end` : "Tests timed out in queue";
    const failCI = (attempt: number) => setCI(repository, commit, [
      { name: "CI", url: "https://example.test/workflow", status: "failed", conclusion: "failure", failingJobs: jobs,
        run: { id: 101, attempt } },
      { name: "External", url: "https://example.test/status", status: "failed", conclusion: "error", description },
    ]);
    failCI(2);
    clock.advance(30_000);
    await daemon.renewModelTokens();
    const noticeFrame = (await supervisor.reader.next()).value!;
    const notice = decode(messages.notice, noticeFrame);
    const chiefReport = await checkEvidence(notice.text, supervisor.spec.agentDir);
    assert.ok(Buffer.byteLength(noticeFrame) <= maxFrameBytes);
    const inlineNotice = encode({ ...notice, text: chiefReport });
    assert.equal(Buffer.byteLength(inlineNotice) - 1 > maxFrameBytes, overflow);
    assert.ok(chiefReport.length < maxFrameBytes, "JSON escaping, not character count, forces overflow");
    supervisor.ack(notice.id);
    if (!overflow) {
      supervisor.socket.write(encode({ version, kind: "rerun-failed-ci", sequence: 1, taskId }));
      assert.equal((await receive(messages.reportReceipt, supervisor.reader)).status, "applied");
      await daemon.renewModelTokens();
      assert.deepEqual(reruns, [{ repository, commit, run: { id: 101, attempt: 2 } }]);
      const output = (await status(paths)).stdout;
      assert.match(output, /draft \| forge Gate pending/);
      assert.match(output, /CI rerun started/);
      // The rerun fails too, so the failure stands when Chief sends the Task back.
      failCI(3);
      clock.advance(30_000);
      await daemon.renewModelTokens();
      const repeated = await receive(messages.notice, supervisor.reader);
      await checkEvidence(repeated.text, supervisor.spec.agentDir);
      supervisor.ack(repeated.id);
    }
    jobLogs.clear();
    supervisor.socket.write(encode({ version, kind: "send-back-task", sequence: overflow ? 1 : 2, taskId, instructions: "Fix CI." }));
    const receipt = await receive(messages.reportReceipt, supervisor.reader);
    assert.equal(receipt.status, "applied");
    const taskFrame = (await engineer.reader.next()).value!;
    const revision = decode(messages.taskMessage, taskFrame);
    assert.notEqual(revision.attemptId, task.attemptId);
    assert.match(revision.instructions, /^Fix CI\./);
    const specialistReport = await checkEvidence(revision.instructions, engineer.spec.agentDir);
    assert.ok(Buffer.byteLength(taskFrame) <= maxFrameBytes);
    if (overflow) {
      const candidate = { ...revision, instructions: revision.instructions.slice(0, revision.instructions.indexOf("Pull request #")) + specialistReport };
      assert.ok(Buffer.byteLength(encode(candidate)) - 1 > maxFrameBytes);
      assert.equal(decode(messages.taskMessage, taskFrame).instructions.includes(description), false);
    }
    const failures = overflow ? [jobs] : [jobs, jobs];
    assert.deepEqual(logReads, failures.flat().map(({ id }) => ({ repository, jobId: id })));
    assert.notEqual(observed.message(notice.id)?.acknowledgedAt ?? null, null);
    assert.equal(observed.events().filter(event => event.kind === "message-sent" && event.messageId === notice.id).length, 1);

    async function checkEvidence(text: string, agentDir: string) {
      assert.ok(text.includes(pullRequests[0].url));
      const reportPath = text.match(/Report: (.+)$/)?.[1];
      assert.equal(reportPath !== undefined, overflow);
      if (reportPath) {
        assert.match(text, /2 failing results, 30 failing jobs/);
        assert.equal(dirname(reportPath), agentDir);
      }
      const report = reportPath ? (await readFile(reportPath, "utf8")).trimEnd() : text;
      assert.ok(report.includes(pullRequests[0].url));
      assert.match(report, /CI \[failure\]: https:\/\/example\.test\/workflow/);
      assert.match(report, /External \[error\]: https:\/\/example\.test\/status/);
      assert.ok(report.includes(`Description: ${description}`));
      assert.match(report, /job-30 \(job 30\): log unavailable/);
      const logs = [...report.matchAll(/job-\d+ \(job (\d+)\): (\/[^\n]+\.log)$/gm)];
      assert.equal(logs.length, 29);
      for (const [, id, path] of logs) {
        assert.equal(dirname(path), agentDir);
        const contents = await readFile(path, "utf8");
        assert.equal(contents.trimEnd().split("\n").length, 200);
        assert.equal(contents, `${id}: ${tail}`);
      }
      return report;
    }
  });

async function githubFixture(t: { after(run: () => unknown): void }, workflow = false) {
  const root = await realpath(await mkdtemp(testRootPrefix()));
  t.after(() => rm(root, { recursive: true, force: true }));
  const paths = testPaths(root);
  await mkdir(paths.runtime);
  const { source, first } = await bareRepository(root);
  const repository = "https://github.com/owner/project.git";
  const config = join(root, "global.gitconfig");
  process.env.GIT_CONFIG_GLOBAL = config;
  t.after(() => { process.env.GIT_CONFIG_GLOBAL = fixtureGitConfig; });
  await writeFile(config, `[include]\npath = ${fixtureGitConfig}\n[url "${source}"]\ninsteadOf = ${repository}\n`);
  const fake = fakeForge();
  const clock = fakeClock();
  const wiring = { ...options(paths), clock, forge: fake.forge, host: fakeHost().host,
    roles: new Map([["engineer", { env: {} }], ["lead", { kind: "chief" as const, env: {} }]]) };
  const { workspace } = repositoryPaths(paths.state, repository);
  async function deliver(daemon: Awaited<ReturnType<typeof startDaemon>>) {
    const created = await daemon.createGoal(editGoal(repository, first, "fix/typo"));
    assert.ok(created.ok);
    const attempt = daemon.attempt(daemon.task(created.value.taskId)!.attemptId!)!;
    const path = workspace(attempt.agentId);
    if (workflow) {
      await mkdir(join(path, ".github/workflows"), { recursive: true });
      await writeFile(join(path, ".github/workflows/ci.yml"), "on: push\n");
      fixtureGit(path, "add", ".github");
    }
    fixtureGit(path, "commit", "--allow-empty", "-m", "change");
    const commit = fixtureGit(path, "rev-parse", "HEAD");
    assert.ok((await daemon.reportOutcome(daemon.agent(attempt.agentId)!,
      { attemptId: attempt.id, result: "done", summary: "Changed", commit })).ok);
    return { ...created.value, commit, path };
  }
  return { ...fake, paths, source, config, clock, wiring, deliver };
}

for (const signal of ["SIGINT", "SIGHUP"] as const) {
  test(`${signal} during a job log read leaves the log pending and fetches it on restart`, { timeout: 20_000 }, async t => {
    const { paths, wiring, deliver } = await githubFixture(t, true);
    const daemon = await startDaemon(wiring);
    const { commit } = await deliver(daemon).finally(() => daemon.close());
    const effect = readRecord(paths, record => {
      const kernel = createKernel(record, { ...wiring, newId: randomUUID,
        agentDirectory: id => join(agentsDirectory(paths.state), id), workspaceDirectory: () => { throw new Error("Unexpected Workspace"); } });
      const read = record.pendingEffects().find(effect => effect.kind === "read-ci");
      assert.ok(read);
      assert.ok(kernel.ciReadFinished(read.id, read.readAt, { commit, results: [
        { name: "CI", url: "https://example.test/workflow", status: "failed", failingJobs: [{ id: 7, name: "test" }] },
      ] }).ok);
      const request = record.pendingEffects().find(effect => effect.kind === "fetch-forge-logs");
      assert.ok(request);
      return request;
    });
    const bin = join(paths.root, "bin");
    await mkdir(bin);
    const marker = join(paths.root, "gh-started");
    const gh = join(bin, "gh");
    const logRequest = "#!/bin/sh\n[ \"$4\" = repos/owner/project/actions/jobs/7/logs ] || exit 1\n";
    await writeFile(gh, `${logRequest}: > '${marker}'\nexec sleep 60\n`, { mode: 0o700 });
    await writeFile(join(bin, "pi"), "#!/bin/sh\nexit 1\n", { mode: 0o700 });
    const kernel = await startKernelGroup(t, paths);
    await kernel.until(() => waitForCommand(marker));
    await kernel.stop(signal);
    assert.deepEqual(readRecord(paths, record => record.pendingEffects().find(pending => pending.id === effect.id)), effect);

    await writeFile(gh, `${logRequest}echo 'fixture log tail'\n`);
    const restarted = await startKernelGroup(t, paths);
    await restarted.ready();
    await restarted.stop("SIGTERM");
    readRecord(paths, record => {
      assert.ok(!record.pendingEffects().some(pending => pending.id === effect.id));
      assert.deepEqual(record.forgeLogTails(effect.id), { 7: "fixture log tail\n" });
    });
  });
}

test("a push that lacks credentials does not hold up another Agent's message", { timeout: 30_000 }, async t => {
  const { paths, config, clock, wiring, deliver } = await githubFixture(t);
  let pushes = 0;
  const server = createServer((_request, response) => {
    pushes++;
    response.writeHead(401, { "WWW-Authenticate": 'Basic realm="test"' }).end();
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  await writeFile(config, `${await readFile(config, "utf8")}[url "http://127.0.0.1:${(server.address() as AddressInfo).port}/"]\n` +
    "pushInsteadOf = https://github.com/\n");
  const daemon = await startDaemon(wiring);
  const socket = createConnection(paths.launcherSocket);
  try {
    const record = openRecord(paths.record);
    const chief = record.agentStatuses().find(agent => agent.roleKind === "chief")!;
    record.close();
    const { agentId, launchNumber } = chief;
    const reader = lines(socket);
    socket.write(encode({ version, kind: "launch-request", agentId, launchNumber }));
    await receive(messages.launchSpec, reader);
    socket.write(encode({ version, kind: "hello", agentId, launchNumber }));
    await receive(messages.helloReply, reader);

    await deliver(daemon);
    assert.match((await receive(messages.notice, reader)).text, /reported done with commit/);
    assert.match((await status(paths)).stdout, /Git push failed; retry scheduled/);
    const created = await daemon.createGoal(plan);
    assert.ok(created.ok);
    const attempt = daemon.attempt(daemon.task(created.value.taskId)!.attemptId!)!;
    clock.advance(30_000); // The push is retried ahead of the message.
    const before = pushes;
    assert.ok((await daemon.reportOutcome(daemon.agent(attempt.agentId)!, { attemptId: attempt.id, result: "failed", summary: "Could not plan" })).ok);
    assert.equal((await receive(messages.notice, reader)).text, "Attempt reported failed: Could not plan");
    assert.ok(pushes > before);
  } finally {
    socket.destroy();
    await daemon.close();
  }
});

for (const command of ["ls-remote", "clone", "push"] as const) {
  test(`stopping the kernel process during ${command} leaves no Git process and keeps the effect`, { timeout: 180_000 }, async t => {
    const { paths, source, config, wiring, deliver } = await githubFixture(t);
    const reachable = await readFile(config, "utf8");
    let connections = 0;
    const server = createSocketServer(socket => {
      connections++;
      socket.on("error", () => {});
      socket.resume();
    }).listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => server.close());
    const host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
    const silent = `http://${host}/project.git`;

    await mkdir(paths.config, { recursive: true });
    await writeFile(join(paths.config, "engineer.md"), "# Engineer\n");
    const model = { provider: "openai-codex", id: "gpt-5.4", thinking: "high" };
    await writeFile(join(paths.config, "config.json"), JSON.stringify({ checkouts: [], roles: [
      { name: "lead", kind: "chief", model, instructions: "engineer.md" },
      { name: "engineer", kind: "specialist", model, instructions: "engineer.md" },
    ] }));
    // Neither the forge nor a model provider may be contacted.
    const bin = join(paths.root, "bin");
    await mkdir(bin);
    for (const name of ["gh", "pi"]) await writeFile(join(bin, name), "#!/bin/sh\nexit 1\n", { mode: 0o700 });
    // The setup daemon used a fake Host, so there is no Rex session to clean up on restart.
    await writeFile(join(bin, "rex"), '#!/bin/sh\n[ "$6" = session.list ] && echo \'{"sessions":[]}\'\n', { mode: 0o700 });
    async function start() {
      const kernel = spawn(process.execPath, [join(import.meta.dirname, "index.ts"), "--rex-socket", paths.rexSocket], {
        env: { ...process.env, HOME: paths.root, XDG_RUNTIME_DIR: paths.runtime, PATH: `${bin}:${process.env.PATH}` },
        stdio: ["ignore", "pipe", "pipe"],
      });
      t.after(() => kernel.kill("SIGKILL"));
      let output = "";
      for (const stream of [kernel.stdout, kernel.stderr]) stream.on("data", chunk => { output += chunk; });
      const exited = once(kernel, "exit");
      const until = async (condition: () => boolean | Promise<boolean>) => {
        while (!await condition()) {
          assert.equal(kernel.exitCode ?? kernel.signalCode, null, output);
          await delay(50);
        }
      };
      return { kernel, exited, until, output: () => output };
    }
    const inspect = <T>(read: (record: ReturnType<typeof openRecord>) => T) => {
      const record = openRecord(paths.record);
      try { return read(record); } finally { record.close(); }
    };

    let taskId: string | undefined;
    if (command === "push") {
      // A failed push leaves a retry that is due when the next kernel starts.
      await writeFile(config, `${reachable}[url "${join(paths.root, "absent")}/"]\npushInsteadOf = https://github.com/\n`);
      const daemon = await startDaemon(wiring);
      try { taskId = (await deliver(daemon)).taskId; } finally { await daemon.close(); }
      await writeFile(config, `${reachable}[url "http://${host}/"]\npushInsteadOf = https://github.com/\n`);
    } else if (command === "clone") {
      await mkdir(paths.state, { recursive: true });
      inspect(record => {
        const kernel = createKernel(record, { ...wiring, newId: randomUUID, agentDirectory: () => paths.piProfile, workspaceDirectory: () => paths.state });
        // Only the transfer from the source has to wait.
        assert.ok(kernel.createGoal({ ...plan, repository: { source: silent, repository: source, branch: "fix/file",
          startCommit: fixtureGit(source, "rev-parse", "main") } }).ok);
      });
    }

    const kind = command === "push" ? "push-branch" : "fetch-checkout";
    const effects = () => inspect(record => record.pendingEffects().filter(effect => effect.kind === kind));
    const realGit = (await exec("sh", ["-c", "command -v git"])).stdout.trim();
    let created = command !== "ls-remote";
    let before = created ? effects() : [];
    for (const signals of [["SIGINT"], ["SIGTERM"], ["SIGHUP"], ["SIGINT", "SIGINT"]] as const) {
      const seen = connections;
      // Git that is slow to end keeps the kernel running when the second signal arrives.
      if (signals.length > 1) await writeFile(join(bin, "git"), `#!/bin/sh\ntrap '' TERM\n'${realGit}' "$@"\ncode=$?\n[ $code = 0 ] || sleep 1\nexit $code\n`, { mode: 0o700 });
      const { kernel, exited, until, output } = await start();
      if (!created) {
        // The first command runs in a started kernel, and the later ones while it starts.
        await until(() => output().includes("listening"));
        await cli(paths, "dev-create-task", "engineer", silent, "fix/file", "Edit file.txt.");
        created = true;
      }
      await until(() => connections > seen);
      const at = performance.now();
      for (const signal of signals) {
        kernel.kill(signal);
        await delay(50);
      }
      assert.deepEqual(await exited, [0, null], `${signals}: ${output()}`);
      assert.ok(performance.now() - at < 5000, `${signals} took too long`);
      // A killed process stays listed until its new parent has collected it.
      const left = async () => (await exec("ps", ["-A", "-o", "args="])).stdout.split("\n")
        .filter(args => args.includes(host) || args.includes(paths.root));
      for (let attempt = 0; attempt < 20 && (await left()).length; attempt++) await delay(50);
      assert.deepEqual(await left(), [], `${signals}`);
      if (!before.length) before = effects();
      assert.equal(before.length, 1);
      assert.deepEqual(effects(), before);
      assert.ok(inspect(record => !record.events().some(event => event.kind === "checkout-failed")));
      assert.equal(connections, seen + 1, "another command started");
    }

    if (before[0]?.kind === "fetch-checkout" && "taskId" in before[0]) taskId = before[0].taskId;
    assert.ok(taskId);
    await rm(join(bin, "git"));
    const pushes = join(source, "pushes");
    await writeFile(join(source, "hooks", "post-receive"), `#!/bin/sh\ncat >> '${pushes}'\n`, { mode: 0o700 });
    await writeFile(config, `${reachable}[url "${source}"]\ninsteadOf = ${silent}\n`);
    const { kernel, exited, until, output } = await start();
    await until(() => output().includes("listening"));
    // The Record has one writer, so it is read only once the kernel has exited.
    const finished = command === "push" ? /\| pushed$/m : new RegExp(`${taskId}: (?!pending)`);
    await until(async () => finished.test((await status(paths)).stdout));
    kernel.kill("SIGTERM");
    assert.deepEqual(await exited, [0, null], output());
    assert.deepEqual(effects(), []);
    if (command === "push") {
      assert.equal(inspect(record => record.pushStatus(taskId))?.state, "pushed");
      assert.equal((await readFile(pushes, "utf8")).trim().split("\n").length, 1);
    } else {
      assert.ok(inspect(record => record.workRepository(taskId))?.checkout);
    }
  });
}

test("a branch whose pull request was merged gets one new pull request, also after a lost reply and restart", async t => {
  const { forge, pullRequests, paths, source, clock, wiring, deliver } = await githubFixture(t);
  const daemon = await startDaemon(wiring);
  let second: Awaited<ReturnType<typeof deliver>>;
  try {
    const merged = await deliver(daemon);
    await cli(paths, "accept", merged.goalId, merged.commit);
    pullRequests[0].open = false;
    fixtureGit(source, "update-ref", "-d", "refs/heads/fix/typo");
    const { openDraft } = forge;
    forge.openDraft = async request => {
      await openDraft(request);
      forge.openDraft = openDraft;
      return { error: "GitHub API reply lost" };
    };
    second = await deliver(daemon);
    assert.match((await status(paths)).stdout, /Pull request: GitHub API reply lost \| retry scheduled/);
  } finally { await daemon.close(); }
  clock.advance(30_000);
  const restarted = await startDaemon(wiring);
  try {
    assert.deepEqual(pullRequests.map(({ number, open, draft }) => ({ number, open, draft })),
      [{ number: 1, open: false, draft: false }, { number: 2, open: true, draft: false }]);
    const { stdout } = await status(paths);
    assert.ok(stdout.includes(`${second.goalId}: ready`));
    assert.ok(stdout.includes(`Pull request: ${pullRequests[1].url} | ready`));
  } finally { await restarted.close(); }
});

for (const change of ["marking ready", "a revision"] as const) {
  test(`a recorded pull request that the user closed is reported and not replaced by ${change}`, async t => {
    const revision = change === "a revision";
    const { forge, pullRequests, paths, clock, wiring, deliver } = await githubFixture(t, revision);
    if (!revision) forge.setDraft = async () => ({ error: "GitHub API call failed" });
    const daemon = await startDaemon(wiring);
    let delivered: Awaited<ReturnType<typeof deliver>>;
    try { delivered = await deliver(daemon); }
    finally { await daemon.close(); }
    pullRequests[0].open = false;
    if (revision) {
      const { taskId, path } = delivered;
      const record = openRecord(paths.record);
      try {
        const kernel = createKernel(record, { ...wiring, newId: randomUUID,
          agentDirectory: () => paths.piProfile, workspaceDirectory: () => path });
        passStartupProbe(kernel);
        const chief = kernel.status().agents.find(agent => agent.roleKind === "chief")!;
        const specialist = record.agent(record.attempt(record.task(taskId)!.attemptId!)!.agentId)!;
        assert.ok(kernel.hello(specialist).ok);
        assert.ok(kernel.applyReport(chief, { version, kind: "send-back-task", sequence: 1, taskId, instructions: "Revise it." }).ok);
        const dispatched = kernel.dispatch(taskId, [specialist.agentId]);
        assert.ok(dispatched.ok);
        fixtureGit(path, "commit", "--allow-empty", "-m", "revision");
        assert.ok(kernel.reportOutcome(specialist, { attemptId: dispatched.value.id, result: "done", summary: "Revised",
          commit: fixtureGit(path, "rev-parse", "HEAD") }).ok);
      } finally { record.close(); }
    }
    clock.advance(30_000);
    const restarted = await startDaemon(wiring);
    try {
      for (let retry = 0; retry < 2; retry++) {
        assert.ok((await status(paths)).stdout.includes(`Pull request: ${pullRequests[0].url} was closed or merged | retry scheduled`));
        assert.equal(pullRequests.length, 1);
        assert.equal(pullRequests[0].body, "Changed");
        clock.advance(30_000);
        await restarted.renewModelTokens();
      }
    } finally { await restarted.close(); }
  });
}

test("Operation drafts survive closure and a partial ready failure with a recorded Director waiver", async t => {
  const root = await realpath(await mkdtemp(testRootPrefix()));
  t.after(() => rm(root, { recursive: true, force: true }));
  const paths = testPaths(root);
  await Promise.all([paths.runtime, dirname(paths.record)].map(path => mkdir(path, { recursive: true })));
  const clock = fakeClock(42);
  const { forge, pullRequests, setCI } = fakeForge();
  const repositories = ["https://github.com/owner/library", "https://github.com/owner/client"];
  const roles = new Map([["chief", { kind: "chief" as const, env: {} }], ["director", { kind: "director" as const, env: {} }],
    ["engineer", { kind: "specialist" as const, env: {} }]]);
  const definition = { name: "review", director: "director", planner: "engineer", staffing: { engineer: 1 }, reviewCycleLimit: 1,
    gates: [], allowForgeGateWaiver: true };
  const wiring = { ...options(paths), roles, operationDefinitions: [definition], clock, forge, host: fakeHost().host };
  const reason = "Runner outage";
  const waivedCommit = "2".repeat(40);
  let directorId: string;
  const record = openRecord(paths.record);
  try {
    const kernel = createKernel(record, { ...wiring, newId: randomUUID,
      agentDirectory: id => join(wiring.agentsDirectory, id), workspaceDirectory: (_, id) => join(root, id) });
    passStartupProbe(kernel);
    assert.ok(kernel.ensureChief([]).ok);
    const started = kernel.applyReport(record.agentStatuses()[0], { version, kind: "start-operation", sequence: 1, title: "Repair API",
      instructions: "Fix both", definition: definition.name, repositories: repositories.map(address => ({ address })) },
      { repositories: repositories.map(repository => ({ source: repository, repository })), gateRepositories: {} });
    assert.ok(started.ok && started.value && "operationId" in started.value);
    const { operationId } = started.value;
    for (const [i, fetch] of kernel.pendingEffects().filter(effect => effect.kind === "fetch-checkout").entries()) {
      assert.ok(kernel.checkoutFinished(fetch.id, { repository: repositories[i], gitDir: join(root, String(i)), baseBranch: "main",
        startCommit: "1".repeat(40), identity: { name: "User", email: "user@example.test" } }).ok);
    }
    // Resume at the verified heads, without running a Planner or Git.
    record.transaction(tx => {
      tx.acceptPlan(operationId, tx.insertPlan(operationId, null, { segments: [{ milestone: "Verify", tasks: [] }] }));
      tx.insertMilestone(operationId, 1, "Verify");
      tx.reachMilestone(operationId, 1, true);
      for (const [i, work] of tx.operationWorkRepositories(operationId).entries()) tx.setResultCommit(work.id, String(i + 2).repeat(40));
      return { ok: true };
    });
    const director = record.agent(record.operation(operationId)!.directorId)!;
    directorId = director.agentId;
    const deliveries = repositories.map(repository => ({ repository, branch: "fix/api", title: "Fix API", description: "Repair API" }));
    assert.ok(kernel.applyReport(director, { version, sequence: 1, kind: "report-operation-outcome", operationId, planVersion: 1,
      summary: "Done", deliveries }, { branches: deliveries.map(entry => ({ ...entry, status: "available" })) }).ok);
    for (const push of kernel.pendingEffects().filter(effect => effect.kind === "push-branch")) {
      assert.ok(kernel.pushBranchFinished(push.id, { status: "pushed" }).ok);
    }
    for (const draft of kernel.pendingEffects().filter(effect => effect.kind === "deliver-pull-request")) {
      const pr = await forge.openDraft(draft);
      assert.ok(!("error" in pr));
      const { number, nodeId, url } = pr;
      assert.ok(kernel.pullRequestFinished(draft.id, { number, nodeId, url }).ok);
      assert.ok(kernel.workflowsInspected(draft.id, ["on: push"]).ok);
      if (draft.commit === waivedCommit) {
        const read = kernel.pendingEffects().find(effect => effect.kind === "read-ci" && effect.id === draft.id);
        assert.ok(read?.kind === "read-ci");
        assert.ok(kernel.ciReadFinished(read.id, read.readAt, { commit: draft.commit,
          results: [{ name: "Tests", url, status: "failed" }] }).ok);
        assert.ok(kernel.applyReport(director, { version, sequence: 2, kind: "waive-operation-forge-gate", operationId,
          commit: draft.commit, reason }).ok);
      } else setCI(draft.repository, draft.commit, [{ name: "Tests", url, status: "passed" }]);
    }
  } finally { record.close(); }
  pullRequests[1].open = false;
  const daemon = await startDaemon(wiring);
  t.after(() => daemon.close());
  const tick = async () => { clock.advance(30_000); await daemon.renewModelTokens(); };
  await tick();
  assert.match((await status(paths)).stdout, /was closed or merged/);
  assert.deepEqual(pullRequests.map(pr => pr.draft), [true, true]);
  pullRequests[1].open = true;
  const { setDraft } = forge;
  forge.setDraft = async request => request.repository === repositories[1] ? { error: "Unavailable" } : setDraft(request);
  await tick();
  await tick();
  assert.deepEqual(pullRequests.map(pr => pr.draft), [false, true]);
  const partial = (await status(paths)).stdout;
  assert.match(partial, /: delivering /);
  assert.match(partial, /Pull request: Unavailable \| retry scheduled/);
  forge.setDraft = setDraft;
  await tick();
  assert.deepEqual(pullRequests.map(pr => pr.draft), [false, false]);
  const { stdout } = await status(paths);
  assert.match(stdout, /: ready /);
  assert.ok(stdout.includes(`Waived by Director ${directorId} at 1970-01-01T00:00:00.042Z for ${waivedCommit}: "Runner outage"`));
});

test("teg waive acts on a failed Gate in the prepared Record and reports rejection reasons", async t => {
  const root = await realpath(await mkdtemp(testRootPrefix()));
  t.after(() => rm(root, { recursive: true, force: true }));
  const paths = testPaths(root);
  await Promise.all([paths.runtime, dirname(paths.record)].map(path => mkdir(path, { recursive: true })));
  const clock = fakeClock(42);
  const { forge, pullRequests } = fakeForge();
  const wiring = { ...options(paths), clock, forge, host: fakeHost().host };
  const repository = "https://github.com/owner/project.git";
  const first = "1".repeat(40);
  const commit = "2".repeat(40);
  const record = openRecord(paths.record);
  let goalId: string;
  try {
    const kernel = createKernel(record, { ...wiring, newId: randomUUID,
      agentDirectory: id => join(wiring.agentsDirectory, id), workspaceDirectory: (_, id) => join(root, id) });
    passStartupProbe(kernel);
    const goal = kernel.createGoal({ ...editGoal(repository, first), repository: {
      source: repository, repository, startCommit: first, branch: "fix/file",
    } });
    assert.ok(goal.ok);
    const { taskId } = goal.value;
    goalId = goal.value.goalId;
    const identity = { name: "User", email: "user@example.test" };
    const fetch = kernel.pendingEffects().find(effect => effect.kind === "fetch-checkout")!;
    assert.ok(kernel.checkoutFinished(fetch.id, { repository, gitDir: join(root, "repo.git"), baseBranch: "main", startCommit: first, identity }).ok);
    assert.ok(kernel.dispatch(taskId, []).ok);
    const workspace = kernel.pendingEffects().find(effect => effect.kind === "create-workspace")!;
    assert.ok(kernel.workspaceCreated(workspace.id, workspace).ok);
    const attempt = record.attempt(record.task(taskId)!.attemptId!)!;
    assert.ok(kernel.reportOutcome({ agentId: attempt.agentId, launchNumber: 1 },
      { attemptId: attempt.id, result: "done", summary: "Changed", commit }).ok);
    const copy = kernel.pendingEffects().find(effect => effect.kind === "copy-commit")!;
    assert.ok(kernel.copyCommitFinished(copy.id, { status: "accepted", commits: [{ author: identity, committer: identity, message: "Edit file" }] }).ok);
    const push = kernel.pendingEffects().find(effect => effect.kind === "push-branch")!;
    assert.ok(kernel.pushBranchFinished(push.id, { status: "pushed" }).ok);
    const delivery = kernel.pendingEffects().find(effect => effect.kind === "deliver-pull-request")!;
    const pr = await forge.openDraft(delivery);
    assert.ok(!("error" in pr));
    const { number, nodeId, url } = pr;
    assert.ok(kernel.pullRequestFinished(delivery.id, { number, nodeId, url }).ok);
    assert.ok(kernel.workflowsInspected(delivery.id, ["on: push"]).ok);
    const poll = kernel.pendingEffects().find(effect => effect.kind === "read-ci")!;
    assert.ok(kernel.ciReadFinished(poll.id, poll.readAt, { commit, results: [{ name: "Tests", url, status: "failed" }] }).ok);
  } finally { record.close(); }

  const daemon = await startDaemon(wiring);
  t.after(() => daemon.close());
  await assert.rejects(cli(paths, "waive", goalId, first), { code: 1, stderr: "teg: commit-mismatch\n" });
  assert.equal(pullRequests[0].draft, true);
  assert.match((await cli(paths, "waive", goalId, commit)).stdout, /forge Gate waived/);
  await daemon.renewModelTokens();
  assert.equal(pullRequests[0].draft, false);
  const { stdout } = await status(paths);
  assert.ok(stdout.includes(`${goalId}: ready`));
  assert.match(stdout, /\| ready \| forge Gate waived/);
  assert.ok(stdout.includes(`Waived by user at 1970-01-01T00:00:00.042Z for ${commit}`));
  await assert.rejects(cli(paths, "waive", goalId, commit), { code: 1, stderr: "teg: forge-gate-already-waived\n" });
});

for (const restart of [false, true]) {
  test(`acceptance waits for a closed Agent's launcher${restart ? " across restart" : " and reports a kept Workspace"}`,
    { timeout: 15_000 }, async t => {
      const root = await realpath(await mkdtemp(testRootPrefix()));
      t.after(() => rm(root, { recursive: true, force: true }));
      const paths = testPaths(root);
      await mkdir(paths.runtime);
      const { source, first } = await bareRepository(root);
      const { host, blocks } = fakeHost();
      const rolesWithChief = new Map<string, { env: Record<string, string>; kind?: "chief" }>(roles);
      rolesWithChief.set("lead", { env: {}, kind: "chief" });
      const closedBlocks: string[] = [];
      const wiring = { ...options(paths), roles: rolesWithChief, host: { ...host, async closeBlock(request: Parameters<typeof host.closeBlock>[0]) {
        await host.closeBlock(request);
        closedBlocks.push(request.id);
      } } };
      let daemon = await startDaemon(wiring);
      try {
        const goal = await daemon.createGoal(editGoal(source, first));
        assert.ok(goal.ok);
        const { goalId, taskId } = goal.value;
        const attempt = daemon.attempt(daemon.task(taskId)!.attemptId!)!;
        const { agentId, launchNumber, blockId } = daemon.agent(attempt.agentId)!;
        const { workspace, gitDir } = repositoryPaths(paths.state, source);
        const path = workspace(agentId);
        if (restart) {
          fixtureGit(path, "commit", "--allow-empty", "-m", "change");
        }
        const commit = fixtureGit(path, "rev-parse", "HEAD");
        const accept = () => cli(paths, "accept", goalId, ...(restart ? [commit] : []));
        const identity = { agentId, launchNumber };
        const launcher = createConnection(paths.launcherSocket);
        try {
          const reader = lines(launcher);
          launcher.write(encode({ version, kind: "launch-request", ...identity }));
          await receive(messages.launchSpec, reader);
          launcher.write(encode({ version, kind: "hello", ...identity }));
          await receive(messages.helloReply, reader);
          const task = await receive(messages.taskMessage, reader);
          launcher.write(encode({ version, kind: "message-ack", id: task.id }));
          assert.ok((await daemon.reportOutcome(identity, { attemptId: attempt.id, result: "done", summary: "Reviewed",
            ...(restart ? { commit } : {}) })).ok);
          if (!restart) await writeFile(join(path, "scratch.txt"), "keep this");
          await accept();
          await daemon.renewModelTokens();
          assert.deepEqual(closedBlocks, [blockId!.slice("block:".length)]);
          assert.ok(!blocks.has(closedBlocks[0]));
          assert.equal(blocks.size, 1); // Chief
          assert.notEqual(daemon.agent(agentId)?.state, "retired");
          assert.ok((await stat(path)).isDirectory());
          const disconnected = once(launcher, "close");
          if (restart) {
            await daemon.close();
            await disconnected;
            assert.ok((await stat(path)).isDirectory());
            daemon = await startDaemon(wiring);
          } else {
            launcher.end();
            await disconnected;
            await daemon.renewModelTokens();
          }
        } finally { launcher.destroy(); }
        assert.equal(daemon.agent(agentId)?.state, "retired");
        assert.equal(closedBlocks.length, 1);
        const { stdout } = await status(paths);
        assert.ok(stdout.includes(`${goalId}: accepted`));
        assert.ok(stdout.includes(`${agentId}: retired`));
        const branch = `teg/${taskId}/${agentId}`;
        if (restart) {
          assert.equal(fixtureGit(gitDir, "rev-parse", "refs/heads/fix/file"), commit);
          await assert.rejects(stat(path), { code: "ENOENT" });
          assert.equal(fixtureGit(gitDir, "branch", "--list", branch), "");
        } else {
          assert.ok(stdout.includes("?? scratch.txt"));
          assert.ok(stdout.includes(path));
          assert.equal(fixtureGit(gitDir, "rev-parse", branch), commit);
          assert.ok((await stat(join(path, "scratch.txt"))).isFile());
        }
        await assert.rejects(accept(), { stderr: /goal-already-accepted/ });
        const observed = openRecord(paths.record);
        try {
          assert.deepEqual(observed.events().filter(event => ["goal-accepted", "agent-block-closed", "agent-retired",
            "workspace-removed", "workspace-kept"].includes(event.kind)).map(event => event.kind),
          ["goal-accepted", "agent-block-closed", "agent-retired", restart ? "workspace-removed" : "workspace-kept"]);
        } finally { observed.close(); }
      } finally { await daemon.close(); }
    });
}

test("a non-descendant or missing commit does not change the Task or its result", async t => {
  const root = await realpath(await mkdtemp(testRootPrefix()));
  t.after(() => rm(root, { recursive: true, force: true }));
  const paths = testPaths(root);
  await mkdir(paths.runtime);
  const { source, first, push } = await bareRepository(root);
  const base = await push("second");
  const daemon = await startDaemon({ ...options(paths), host: fakeHost().host });
  try {
    for (const [commit, rejection] of [[first, "not-descendant"], ["f".repeat(40), "missing-commit"]]) {
      const task = await daemon.createGoal(editGoal(source, base, `fix/${rejection}`));
      assert.ok(task.ok);
      const before = daemon.task(task.value.taskId)!;
      const attempt = daemon.attempt(before.attemptId!)!;
      const { agentId, launchNumber } = daemon.agent(attempt.agentId)!;
      const report = { attemptId: attempt.id, result: "done" as const, summary: "Changed", commit };
      assert.ok((await daemon.reportOutcome({ agentId, launchNumber }, report)).ok);
      assert.equal(daemon.attempt(attempt.id)?.outcome, rejection);
      assert.deepEqual(daemon.task(task.value.taskId), before);
      const { stdout } = await status(paths);
      const line = stdout.split("\n").find(line => line.startsWith(`  ${task.value.taskId}: assigned`));
      assert.ok(line?.includes(` | Reported: done | Outcome: ${rejection}`), stdout);
    }
  } finally { await daemon.close(); }
});

for (const chief of [false, true]) test(chief ? "startup replays Chief's unfinished block only after the current probe passes"
  : "startup closes a Specialist's unfinished block by label without replaying it", { timeout: 5000 }, async () => {
  const root = await mkdtemp(testRootPrefix());
  const paths = testPaths(root);
  try {
    await mkdir(paths.runtime, { mode: 0o700 });
    await mkdir(paths.state, { recursive: true });
    const ids = ["probe-1", "agent-1", "a11a1b37-7cea-4f4a-9a05-de7df8010303", "effect-1"];
    const { host, blocks } = fakeHost();
    const settings = { ...options(paths), roles: chief ? new Map([["lead", { kind: "chief" as const, env: {} }]]) : roles };
    const record = openRecord(paths.record);
    try {
      const kernel = createKernel(record, { ...settings, agentDirectory: () => paths.piProfile,
        workspaceDirectory: (repo, agent) => repositoryPaths(paths.state, repo).workspace(agent),
        newId: () => ids.shift()!, clock: fakeClock() });
      passStartupProbe(kernel);
      assert.ok(kernel.launch({ role: chief ? "lead" : "engineer" }).ok);
      assert.ok(kernel.modelTokenFinished("effect-1", { expires: Date.now() + 3_600_000 }).ok);
      // The Host succeeded but the daemon stopped before reporting the result.
      const effect = record.pendingEffects()[0];
      assert.equal(effect.kind, "create-block");
      await host.createBlock({ id: effect.id, visible: chief, sessionId: await host.ensureSession(effect.sessionLabel),
        command: [process.execPath, programs.launcher, paths.launcherSocket, "agent-1", "1"] });
      assert.equal(record.agent("agent-1")?.blockId, null);
    } finally {
      record.close();
    }
    // A daemon process can exit without Node unlinking its listening socket.
    execFileSync(process.execPath, ["--input-type=module", "-e",
      'import { createServer } from "node:net"; createServer().listen(process.argv[1], () => process.exit())',
      paths.launcherSocket]);
    const failing = await startDaemon({ ...settings, sandbox: fakeSandbox(async () => ["write user Checkout"]),
      host: { ...host, async createBlock() { assert.fail("failed probe allowed replay"); } } });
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
    const daemon = await startDaemon({ ...settings, modelLogin, clock, host: { ...host, async createBlock(request) {
      assert.equal(requests.length, 1, "expired credentials must be reissued before replaying block creation");
      retried.push(request.id);
      assert.deepEqual(request.command.slice(-3), [paths.launcherSocket, "agent-1", "1"]);
      return host.createBlock(request);
    } } });
    try {
      if (!chief) {
        assert.equal(daemon.agent("agent-1")?.state, "stopped");
        assert.deepEqual(retried, []);
        assert.equal(blocks.size, 0);
        return;
      }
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
