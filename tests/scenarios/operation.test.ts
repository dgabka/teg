import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { startDaemon } from "../../src/daemon/index.ts";
import { programs } from "../../src/paths.ts";
import { openRecord } from "../../src/record/index.ts";
import { bareRepository, fakeClock, fakeForge, fixtureGit, fixtureGitConfig, scriptedModelLogin, startPrivateRex, startScriptedModel } from "../../src/testkit/index.ts";

process.env.GIT_CONFIG_GLOBAL = fixtureGitConfig;
process.env.GIT_CONFIG_NOSYSTEM = "1";

const linux = process.platform !== "linux" && "Local socket confinement requires Linux";
const prompt = "Update the sample file";
const roles = new Map<string, "chief" | "director" | "specialist">([
  ["chief", "chief"], ["lead", "director"], ["planner", "specialist"],
  ["engineer", "specialist"], ["reviewer", "specialist"], ["qa", "specialist"],
]);
const review = { kind: "verdict" as const, name: "review", role: "reviewer", instructions: "Review the changes" };
const definition = { name: "reviewed-change", director: "lead", planner: "planner",
  staffing: { planner: 1, engineer: 1, reviewer: 1, qa: 1 }, reviewCycleLimit: 1, gates: [review] };

type ModelInput = { role?: string; type?: string; output?: string; content?: { text?: string }[] };
const message = (item?: ModelInput) => item?.content?.map(part => part.text).join("\n") ?? "";
const field = (text: string, label: string) => new RegExp(`^${label}: (.+)$`, "m").exec(text)?.[1];
type Reply = string | { tool: string; args: Record<string, unknown> } | Promise<string>;
const tool = (name: string, args: Record<string, unknown>) => ({ tool: name, args });

async function scenario(t: TestContext, reply: (brief: string, outputs: ModelInput[], input: ModelInput[]) => Reply) {
  const rex = await startPrivateRex();
  t.after(() => rex.close());
  const { paths } = rex;
  const session = await rex.createSession("teg");
  let modelError: unknown;
  const endpoint = await startScriptedModel(Array.from({ length: 100 }, () => (body: string) => {
    try {
      const { input } = JSON.parse(body) as { input: ModelInput[] };
      const last = input.findLastIndex(item => item.role === "user");
      return reply(message(input[last]), input.slice(last).filter(item => item.type === "function_call_output"), input);
    } catch (error) { modelError = error; return "Test assertion failed"; }
  }));
  t.after(() => endpoint.close());
  await mkdir(paths.state, { recursive: true });
  const record = openRecord(paths.record);
  t.after(() => record.close());
  const operation = () => record.operationStatuses()[0];
  const cli = async (...args: string[]) => (await promisify(execFile)(process.execPath, [programs.cli, ...args], { env: rex.env, timeout: 5000 })).stdout;
  async function waitFor(condition: () => boolean, why: string, timeout = 20_000) {
    const deadline = Date.now() + timeout;
    while (!condition()) {
      if (modelError) throw modelError;
      if (Date.now() >= deadline) assert.fail(`${why}\n${await cli("status")}\nModel requests: ${endpoint.requests.length}`);
      await delay(50);
    }
    if (modelError) throw modelError;
  }
  const start = (overrides: Partial<Parameters<typeof startDaemon>[0]> = {}) => startDaemon({ ...paths,
    recordPath: paths.record, host: rex.host, modelLogin: scriptedModelLogin(endpoint.url), ...overrides,
    roles: new Map([...roles].map(([name, kind]) => [name, { kind, env: { PATH: rex.env.PATH, TERM: "xterm-256color", PI_OFFLINE: "1" } }])),
    operationDefinitions: overrides.operationDefinitions ?? [definition],
  });
  async function submit() {
    const chief = () => record.agentStatuses().find(agent => agent.roleKind === "chief");
    await waitFor(() => chief()?.state === "idle", "Chief did not connect");
    const block = record.agent(chief()!.agentId)!.blockId!;
    await rex.submitPrompt(session, block, prompt);
    return block;
  }
  return { rex, session, paths, record, operation, cli, waitFor, start, submit };
}

const change = (repository: string, key = "sample", instructions = "Update file.txt") =>
  ({ key, role: "engineer", repository, instructions, dependencies: [] });

function engineer(attemptId: string, brief: string, outputs: ModelInput[], value = "updated") {
  if (!outputs.length) return tool("bash", { command: `set -e; cd ${JSON.stringify(field(brief, "Workspace"))}; ` +
    `printf '%s\\n' '${value}' > file.txt; git add file.txt; git commit -m 'Update sample'; git rev-parse HEAD` });
  const commit = outputs[0].output?.trim().split("\n").at(-1);
  assert.match(commit ?? "", /^[a-f0-9]{40}$/);
  return tool("report_task_outcome", { attemptId, result: "done", summary: "Updated sample", commit });
}

test("a reviewer that settles without a verdict stops the Milestone until the user raises its Limit", { skip: linux, timeout: 60_000 }, async t => {
  let source: string;
  const run = await scenario(t, (brief, outputs) => {
    if (outputs.length > 1) return "Done";
    const operationId = field(brief, "Operation");
    const attemptId = field(brief, "Attempt");
    if (brief === prompt && !outputs.length) return tool("start_operation", { title: prompt, instructions: prompt,
      definition: definition.name, repositories: [{ address: source }] });
    if (brief.includes("Plan version 1 submitted.") && !outputs.length) return tool("accept_plan", { operationId, planVersion: 1 });
    if (brief.includes("The user raised the review-cycle Limit") && !outputs.length) return tool("repeat_failed_gates", { operationId });
    if (attemptId && brief.includes("submit_plan") && !outputs.length) return tool("submit_plan", { attemptId, segments: [{ tasks: [change(source)] }] });
    if (attemptId && brief.includes("Use report_verdict")) {
      if (brief.includes("round 1.")) return "I finished without reporting a verdict";
      if (!outputs.length) return tool("report_verdict", { attemptId, decision: "accept", findings: "Sample looks good" });
    }
    if (attemptId && brief.includes("Repository this Task changes:")) return engineer(attemptId, brief, outputs);
    return "Noted";
  });
  ({ source } = await bareRepository(run.paths.root));
  const daemon = await run.start();
  try {
    await run.submit();
    await run.waitFor(() => !!run.operation()?.milestones?.[0].reviewCycleStop, "Milestone was not stopped by its Limit");
    const { goalId, milestones } = run.operation();
    const round = milestones![0].round!;
    assert.equal(round.number, 1);
    assert.equal(round.state, "failed");
    const attempts = run.record.taskStatuses().filter(task => task.role === "reviewer");
    assert.deepEqual(attempts.map(task => task.state), ["failed"]);
    assert.deepEqual(round.waitingForVerdicts, []);
    const commits = round.heads.map(head => head.commit);
    assert.ok((await run.cli("status")).includes(`teg raise-limit ${goalId} 2 ${commits.join(" ")}`));
    assert.equal(run.operation().milestones![0].round?.number, 1);
    await run.cli("raise-limit", goalId, "2", ...commits);
    await run.waitFor(() => run.operation()?.milestones?.[0].state === "passed", "Raised Limit did not let verification finish");
    const passed = run.operation().milestones![0].round!;
    assert.equal(passed.number, 2);
    assert.deepEqual(passed.heads, round.heads);
    assert.equal(passed.verdicts?.[0].result, "accept");
  } finally { await daemon.close(); }
});

test("an interrupted Engineer Task is repaired and delivered after the kernel restarts", { skip: linux, timeout: 60_000 }, async t => {
  let source: string;
  let interrupted: string | undefined;
  const pending = Promise.withResolvers<string>();
  const branch = "fix/sample";
  const run = await scenario(t, (brief, outputs) => {
    const operationId = field(brief, "Operation") ?? run.operation()?.id;
    const attemptId = field(brief, "Attempt");
    if (brief === prompt && !outputs.length) return tool("start_operation", { title: prompt, instructions: prompt,
      definition: definition.name, repositories: [{ address: source }] });
    if (brief.includes("Plan version 1 submitted.") && !outputs.length) return tool("accept_plan", { operationId, planVersion: 1 });
    if (brief.includes('Plan Task "sample": Attempt failed: Kernel restarted') && !outputs.length) {
      return tool("amend_plan", { operationId, planVersion: 1,
        changes: [{ kind: "update-task", key: "sample", instructions: "Finish the sample" }] });
    }
    if (brief.includes("Final Milestone passed") && !outputs.length) {
      return tool("report_operation_outcome", { operationId, planVersion: 2, summary: "Update sample",
        deliveries: [{ repository: source, branch, title: "Update sample", description: "Update file.txt" }] });
    }
    if (attemptId && brief.includes("submit_plan") && !outputs.length) return tool("submit_plan", { attemptId, segments: [{ tasks: [change(source)] }] });
    if (attemptId && brief.includes("Repository this Task changes:")) {
      if (!brief.includes("Finish the sample")) {
        if (!outputs.length) return tool("bash", { command: `printf 'draft\\n' > ${JSON.stringify(join(field(brief, "Workspace")!, "file.txt"))}` });
        interrupted = attemptId;
        return pending.promise;
      }
      if (outputs.length < 2) return engineer(attemptId, brief, outputs, "finished");
    }
    return "Noted";
  });
  ({ source } = await bareRepository(run.paths.root));
  const start = () => run.start({ operationDefinitions: [{ ...definition, gates: [] }] });
  const before = await start();
  try {
    await run.submit();
    await run.waitFor(() => !!interrupted, "Engineer did not start its Task");
  } finally {
    try { await before.close(); } finally { pending.resolve("Interrupted"); }
  }
  const after = await start();
  try {
    assert.equal(run.record.attempt(interrupted!)?.failureReason, "kernel-restart");
    await run.waitFor(() => run.operation()?.state === "ready", "Operation did not deliver after restart");
    const task = run.record.taskStatuses().find(task => task.planTask?.key === "sample")!;
    assert.notEqual(task.attemptId, interrupted);
    assert.equal(task.agentId, run.record.attempt(interrupted!)?.agentId);
    const delivery = run.operation().repositories[0].localBranch!;
    assert.equal(delivery.commit, task.resultCommit);
    assert.equal(fixtureGit(delivery.checkout!, "show", `${branch}:file.txt`), "finished");
  } finally { await after.close(); }
});

test("Chief delivers one reviewed Operation in two repositories", { skip: linux, timeout: 150_000 }, async t => {
  const branch = "fix/sample";
  const revision = "Split verification into two segments";
  const findings = "Library: use the stable spelling.\nConsumer: use the stable spelling.";
  const qa = { kind: "verdict" as const, name: "qa", role: "qa", instructions: "Check the sample files in both repositories" };
  const command = { kind: "command" as const, name: "sample", command: "test -s file.txt && test ! -e .git", timeoutMs: 8_000 };
  const spec = { ...definition, reviewCycleLimit: 3, gates: [review, qa, command] };
  const names = ["library", "consumer"];
  const repositories = names.map(name => `https://forge.example.invalid/work/${name}.git`);
  const initial = repositories.map((repository, i) => change(repository, names[i], "Write the draft sample"));
  const fixes = initial.map(task => ({ ...task, key: `${task.key}-fix`, instructions: "Correct the spelling", dependencies: [task.key] }));
  const finalize = change(repositories[0], "finalize", "Finalize the sample");
  const ciFix = { ...finalize, key: "ci-fix", instructions: "Correct the CI failure", dependencies: [finalize.key] };
  let checkouts: string[];
  let ciLogRead = false;
  const run = await scenario(t, (brief, outputs) => {
    const operationId = field(brief, "Operation");
    const attemptId = field(brief, "Attempt");
    if (brief === prompt && !outputs.length) return tool("start_operation", { title: prompt, instructions: prompt,
      definition: spec.name, repositories: checkouts.map(address => ({ address })) });
    if (brief.includes("Plan version 1 submitted.") && !outputs.length) return tool("return_plan", { operationId, planVersion: 1, instructions: revision });
    if (brief.includes("Plan version 2 submitted.") && !outputs.length) return tool("accept_plan", { operationId, planVersion: 2 });
    if (brief.includes("Gate verification failed") && !brief.includes("Forge Gate failed.")) {
      if (!outputs.length) return tool("read", { path: field(brief, "Attachment in your private directory") });
      if (outputs.length === 1) {
        assert.match(outputs[0].output!, /Verdict Gate "review": reject/);
        assert.ok(outputs[0].output!.includes(findings));
        return tool("amend_plan", { operationId, planVersion: 2,
          changes: fixes.map(task => ({ kind: "add-task", at: { segment: 1 }, task })) });
      }
    }
    if (brief.includes("Final Milestone passed") && !outputs.length) {
      const planVersion = Number(/planVersion (\d+)/.exec(brief)![1]);
      return tool("report_operation_outcome", { operationId, planVersion, summary: "Update samples",
        deliveries: repositories.map((repository, i) => ({ repository, branch, title: `Update ${names[i]} sample`, description: "Update file.txt" })) });
    }
    if (brief.includes("Forge Gate failed.")) {
      if (!outputs.length) return tool("read", { path: /Sample test \(job 7\): (.+)$/m.exec(brief)![1] });
      if (outputs.length === 1) {
        assert.match(outputs[0].output!, /Sample does not match the published format/);
        ciLogRead = true;
        return tool("amend_plan", { operationId, planVersion: 3, changes: [{ kind: "add-task", at: { segment: 2 }, task: ciFix }] });
      }
    }
    if (attemptId && brief.includes("submit_plan") && !outputs.length) {
      const segments = brief.includes(revision) ? [{ milestone: "Samples", tasks: initial }, { tasks: [finalize] }] : [{ tasks: initial }];
      return tool("submit_plan", { attemptId, segments });
    }
    if (attemptId && brief.includes("Use report_verdict")) {
      const isQA = brief.includes('Verdict Gate "qa"');
      if (isQA && !outputs.length) {
        const checks = repositories.map(repository => {
          const prefix = `${JSON.stringify(repository)}: `;
          const lines = brief.split("\n").filter(line => line.startsWith(prefix)).map(line => line.slice(prefix.length));
          const workspace = JSON.parse(lines.find(line => line.startsWith('"'))!) as string;
          const head = lines.find(line => line.includes(".."))!.split("..")[1];
          return `cd ${JSON.stringify(workspace)}; test "$(git rev-parse HEAD)" = '${head}'; grep -qxE 'draft|stable|candidate|published' file.txt`;
        });
        return tool("bash", { command: `set -e; ${checks.join("; ")}; echo verified` });
      }
      if ((!isQA && !outputs.length) || (isQA && outputs.length === 1)) {
        if (isQA) assert.equal(outputs[0].output?.trim(), "verified");
        const reject = !isQA && run.operation().milestones![0].state !== "passed" && brief.includes("round 1.");
        return tool("report_verdict", { attemptId, decision: reject ? "reject" : "accept", findings: reject ? findings : "Both samples checked" });
      }
    }
    if (attemptId && brief.includes("Repository this Task changes:") && outputs.length < 2) {
      const value = brief.includes(ciFix.instructions) ? "published" : brief.includes(finalize.instructions) ? "candidate" :
        brief.includes(fixes[0].instructions) ? "stable" : "draft";
      if (value === "candidate" && !outputs.length) {
        const milestone = run.operation().milestones![0];
        const tasks = run.record.taskStatuses();
        assert.equal(milestone.state, "passed");
        const heads = fixes.map(fix => tasks.find(task => task.planTask?.key === fix.key)?.resultCommit);
        assert.ok(heads.every(Boolean));
        assertRound(milestone.round!, 2, heads);
        const events = run.record.events();
        const assigned = events.findIndex(event => event.kind === "task-assigned" &&
          event.taskId === tasks.find(task => task.planTask?.key === finalize.key)?.id);
        assert.ok(assigned > 0);
        assert.equal(events.slice(0, assigned).filter(event => event.kind === "gate-round-finished").length, 2);
      }
      return engineer(attemptId, brief, outputs, value);
    }
    return "Noted";
  });
  const repos = await Promise.all(names.map(async (name, i) => {
    const root = join(run.paths.root, name);
    await mkdir(root);
    const repo = await bareRepository(root);
    await mkdir(join(repo.author, ".github/workflows"), { recursive: true });
    await writeFile(join(repo.author, ".github/workflows/sample.yml"), "on: push\n");
    fixtureGit(repo.author, "add", ".github");
    fixtureGit(repo.author, "commit", "-m", "Define sample CI");
    fixtureGit(repo.author, "push", repo.source, "main");
    fixtureGit(repo.author, "remote", "add", "origin", repositories[i]);
    return repo;
  }));
  checkouts = repos.map(repo => repo.author);
  t.after(() => { process.env.GIT_CONFIG_GLOBAL = fixtureGitConfig; });
  process.env.GIT_CONFIG_GLOBAL = join(run.paths.root, "gitconfig");
  await writeFile(process.env.GIT_CONFIG_GLOBAL, repos.map(({ source }, i) => `[url "${source}"]\n  insteadOf = ${repositories[i]}\n`).join(""));
  const fake = fakeForge();
  fake.jobLogs.set(7, "Sample does not match the published format");
  const clock = fakeClock(Date.now());
  type Round = NonNullable<NonNullable<ReturnType<typeof run.operation>["milestones"]>[number]["round"]>;
  function assertRound(round: Round, number: number, commits: (string | null | undefined)[]) {
    assert.equal(round.number, number);
    assert.equal(round.state, "passed");
    assert.deepEqual(round.heads.map(head => head.commit), commits);
    assert.deepEqual(round.verdicts?.map(({ gate, result }) => [gate, result]), [["review", "accept"], ["qa", "accept"]]);
    assert.deepEqual(round.runs.map(({ gate, repository, commit, evidence }) => [gate, repository, commit, evidence?.result]),
      commits.map((commit, i) => [command.name, repositories[i], commit, { exitCode: 0 }]));
  }
  const readyCalls: string[] = [];
  const daemon = await run.start({ operationDefinitions: [spec], userCheckouts: checkouts, clock,
    forges: [{ host: "forge.example.invalid", kind: "github" }], forge: { ...fake.forge, async readCI(request) {
      const i = repositories.indexOf(request.repository);
      const head = fixtureGit(repos[i].source, "rev-parse", branch);
      assert.equal(head, request.commit);
      const value = fixtureGit(repos[i].source, "show", `${head}:file.txt`);
      const failed = i === 0 && value === "candidate";
      fake.setCI(request.repository, head, [{ name: "Samples", url: "https://forge.example/ci/1", status: failed ? "failed" : "passed",
        ...(failed && { failingJobs: [{ id: 7, name: "Sample test" }] }) }]);
      return fake.forge.readCI(request);
    }, async setDraft(request) {
      if (!request.draft) {
        const statuses = run.operation().repositories.map(({ pullRequest }) => pullRequest);
        assert.ok(statuses.every(pr => pr && "forgeGate" in pr && pr.forgeGate === "passed"), JSON.stringify(statuses));
        readyCalls.push(request.nodeId);
      }
      return fake.forge.setDraft(request);
    } } });
  try {
    const chief = await run.submit();
    await run.waitFor(() => fake.logReads.length > 0, "CI failure did not reach the Director", 65_000);
    const task = (key: string) => run.record.taskStatuses().find(task => task.planTask?.key === key);
    const original = [task(finalize.key)!.resultCommit!, task(fixes[1].key)!.resultCommit!];
    assertRound(run.operation().milestones![1].round!, 1, original);
    const drafts = fake.pullRequests.map(({ nodeId, draft }) => ({ nodeId, draft }));
    assert.equal(drafts.length, 2);
    assert.ok(drafts.every(pr => pr.draft));
    assert.deepEqual(readyCalls, []);
    assert.deepEqual(fake.logReads, [{ repository: repositories[0], jobId: 7 }]);

    await run.waitFor(() => fake.reads.some(read => read.commit === task(ciFix.key)?.resultCommit && read.commit !== original[0]),
      "CI did not read the reverified fix", 50_000);
    assert.ok(ciLogRead);
    const heads = [task(ciFix.key)!.resultCommit!, original[1]];
    assertRound(run.operation().milestones![1].round!, 2, heads);
    for (let i = 0; i < 3 && run.operation().state !== "ready"; i++) {
      clock.advance(30_001);
      await daemon.renewModelTokens();
    }
    await run.waitFor(() => run.operation().state === "ready", "Both pull requests did not become ready");
    const ids = drafts.map(pr => pr.nodeId);
    assert.deepEqual(fake.pullRequests.map(({ nodeId, draft }) => ({ nodeId, draft })), ids.map(nodeId => ({ nodeId, draft: false })));
    assert.deepEqual([...readyCalls].sort(), ids.sort());
    const tasks = run.record.taskStatuses().filter(task => task.planTask);
    assert.equal(tasks.length, 6);
    assert.ok(tasks.every(task => task.state === "done" && task.agentId === tasks[0].agentId));
    assert.equal(run.operation().planVersion, 4);

    const allTasks = run.record.taskStatuses();
    const internalIds = [run.operation().id, run.operation().goalId, ...run.record.agentStatuses().map(agent => agent.agentId),
      ...allTasks.flatMap(task => [task.id, task.attemptId]).filter(Boolean)];
    const internal = new RegExp(`\\bteg\\b|${internalIds.join("|")}`, "i");
    for (const [i, repo] of repos.entries()) {
      const pr = fake.pullRequests.find(pr => pr.repository === repositories[i])!;
      assert.deepEqual([pr.branch, pr.baseBranch, pr.title, pr.body], [branch, "main", `Update ${names[i]} sample`, "Update file.txt"]);
      assert.doesNotMatch([pr.branch, pr.title, pr.body].join("\n"), internal);
      assert.equal(fixtureGit(repo.source, "show-ref"), `${heads[i]} refs/heads/${branch}\n${fixtureGit(repo.author, "rev-parse", "HEAD")} refs/heads/main`);
      assert.doesNotMatch(fixtureGit(repo.source, "log", `main..${branch}`, "--format=%B"), internal);
      const expected = "Fixture Author <author@example.invalid>";
      for (const identity of fixtureGit(repo.source, "log", `main..${branch}`, "--format=%an <%ae> / %cn <%ce>").split("\n")) {
        assert.equal(identity, `${expected} / ${expected}`);
      }
    }
    assert.equal(run.record.events().filter(event => event.kind === "branch-pushed").length, 3);
    const agents = run.record.agentStatuses().filter(agent => agent.roleKind !== "chief");
    const workspaces = agents.flatMap(({ agentId }) => repositories.flatMap(repository => run.record.workspace(agentId, repository)?.path ?? []));
    assert.ok(workspaces.length > 0);
    assert.ok(workspaces.every(path => existsSync(path)));
    await run.cli("accept", run.operation().goalId, ...heads);
    await run.waitFor(() => agents.every(({ agentId }) => run.record.agent(agentId)?.state === "retired") &&
      workspaces.every(path => !existsSync(path)), "Acceptance did not retire the Agents and remove their Workspaces");
    assert.deepEqual((await run.rex.listBlocks(run.session)).map(block => block.block_id), [chief]);
    assert.deepEqual(run.record.keptWorkspaces(), []);
  } finally { await daemon.close(); }
});
