import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { promisify } from "node:util";
import { programs, testRootPrefix } from "../paths.ts";
import { decode, encode, launchResponse, version } from "../protocol/index.ts";
import { openRecord } from "../record/index.ts";
import { passStartupProbe } from "../testkit/index.ts";
import { createKernel } from "./index.ts";

const baseline = (extension: string) => readFileSync(new URL(`./fixtures/record-4b0b5ac.${extension}`, import.meta.url), "utf8");
const gitIdentity = { name: "Fixture User", email: "fixture@example.invalid" };
const start = "1".repeat(40);
const result = "2".repeat(40);

async function cliStatus(root: string, kernel: ReturnType<typeof createKernel>) {
  const server = createServer(socket => socket.once("data", () => socket.end(encode({ version, kind: "status-reply", ...kernel.status() }))));
  server.listen(join(root, "teg-user.sock"));
  try {
    await once(server, "listening");
    const { stdout } = await promisify(execFile)(process.execPath, [programs.cli, "status"],
      { env: { ...process.env, XDG_RUNTIME_DIR: root } });
    return stdout;
  } finally { server.close(); }
}

test("a 4b0b5ac Record keeps its CLI status and resumes unfinished work after migration", async t => {
  const root = mkdtempSync(testRootPrefix());
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "record.sqlite");
  using legacy = new DatabaseSync(path, { enableForeignKeyConstraints: false });
  legacy.exec(baseline("sql"));
  const record = openRecord(path);
  using _closeRecord = { [Symbol.dispose]: record.close };
  assert.equal(legacy.prepare("PRAGMA user_version").get()?.user_version, 45);
  assert.deepEqual(legacy.prepare("PRAGMA foreign_key_check").all(), []);

  let nextId: string | undefined;
  const kernel = createKernel(record, {
    roles: new Map([["engineer", { env: {} }]]), home: "/home/fixture", agentsDirectory: "/agents",
    agentDirectory: id => `/agents/${id}`, workspaceDirectory: (repository, id) => `/workspaces${repository}/${id}`,
    clock: { now: () => 43 }, newId: () => nextId ?? randomUUID(),
  });
  assert.equal(await cliStatus(root, kernel), baseline("status.txt"));

  const taskId = (title: string) => kernel.status().goals.find(goal => goal.title === title)!.taskId;
  const status = (id: string) => kernel.status().tasks.find(task => task.id === id)!;
  const effects = kernel.pendingEffects();
  const fetch = effects.find(effect => effect.kind === "fetch-checkout" && "taskId" in effect)!;
  assert.equal(fetch.taskId, taskId("Checkout to fetch"));
  assert.equal(fetch.repository, "/origin/fetch");
  assert.equal(record.workRepository(fetch.taskId)?.source, fetch.source);
  assert.ok(kernel.checkoutFinished(fetch.id, { repository: fetch.repository, gitDir: "/checkouts/fetch.git",
    userCheckout: fetch.source, identity: gitIdentity, baseBranch: "main", startCommit: start }).ok);
  assert.equal(status(fetch.taskId).state, "ready");
  assert.equal(status(fetch.taskId).resultCommit, start);
  assert.equal(status(taskId("Checkout failed")).checkoutError, "missing-start-commit");
  assert.ok(!kernel.pendingEffects().some(effect => effect.kind === "fetch-checkout"));

  const workspace = effects.find(effect => effect.kind === "create-workspace")!;
  assert.equal(workspace.taskId, taskId("Workspace to create"));
  assert.equal(workspace.commit, start);
  const { path: workspacePath, branch, gitDir } = workspace;
  assert.ok(kernel.workspaceCreated(workspace.id, { path: workspacePath, branch, gitDir }).ok);
  assert.equal(record.workspace(workspace.agentId, workspace.repository)?.path, workspacePath);

  const copy = effects.find(effect => effect.kind === "copy-commit")!;
  assert.equal(copy.taskId, taskId("Commit to copy"));
  assert.equal(copy.base, start);
  const accepted = { status: "accepted", commits: [{ author: gitIdentity, committer: gitIdentity, message: "Update file" }] } as const;
  // Failing to record delivery must roll back both the result and Task completion.
  const before = status(copy.taskId);
  nextId = copy.id;
  assert.throws(() => kernel.copyCommitFinished(copy.id, accepted), /UNIQUE constraint failed: git_effects.id/);
  nextId = undefined;
  assert.deepEqual(status(copy.taskId), before);
  assert.ok(kernel.copyCommitFinished(copy.id, accepted).ok);
  assert.equal(status(copy.taskId).state, "done");
  assert.equal(status(copy.taskId).resultCommit, result);
  const events = record.events();
  assert.ok(kernel.copyCommitFinished(copy.id, accepted).ok);
  assert.deepEqual(record.events(), events);

  passStartupProbe(kernel);
  const revision = taskId("Task sent back");
  const agentId = status(revision).agentId!;
  const stored = record.agent(agentId)!.spec;
  assert.ok(stored.workspace);
  const resumed = kernel.launch({ agentId });
  assert.ok(resumed.ok);
  assert.equal(resumed.value.launchNumber, 2);
  const token = kernel.pendingEffects().find(effect => effect.kind === "model-token" &&
    effect.targets.some(target => target.agentId === agentId));
  assert.ok(token?.kind === "model-token" && token.blockEffectId);
  assert.ok(kernel.modelTokenFinished(token.id, { expires: 600_000 }).ok);
  assert.ok(kernel.blockCreated(token.blockEffectId, "resumed-block").ok);
  const spec = kernel.launchSpec(resumed.value);
  assert.ok(spec.ok);
  assert.deepEqual(decode(launchResponse, encode({ ...spec.value, version, kind: "launch-spec" }).trimEnd()),
    { ...stored, version, kind: "launch-spec" });
  assert.ok(kernel.hello(resumed.value).ok);
  const dispatched = kernel.dispatch(revision, [agentId]);
  assert.ok(dispatched.ok);
  assert.equal(dispatched.value.agentId, agentId);
  assert.ok(kernel.reportOutcome(resumed.value, { attemptId: dispatched.value.id,
    result: "done", commit: result, summary: "Checked revision" }).ok);
  const revisionCopy = kernel.pendingEffects().find(effect => effect.kind === "copy-commit" && effect.taskId === revision);
  assert.equal(revisionCopy?.kind === "copy-commit" && revisionCopy.base, result);

  const repositoryFree = taskId("Task without a repository");
  assert.equal(record.workRepository(repositoryFree), undefined);
  assert.ok(kernel.dispatch(repositoryFree, []).ok);
  assert.ok(!kernel.pendingEffects().some(effect => "taskId" in effect && effect.taskId === repositoryFree));
  assert.deepEqual(legacy.prepare("PRAGMA foreign_key_check").all(), []);
});

test("a 4b0b5ac Record resumes delivery and retirement and reports current CLI status", async t => {
  const fixture = (extension: string) => readFileSync(new URL(`./fixtures/delivery-4b0b5ac.${extension}`, import.meta.url), "utf8");
  const root = mkdtempSync(testRootPrefix());
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "record.sqlite");
  using legacy = new DatabaseSync(path, { enableForeignKeyConstraints: false });
  legacy.exec(fixture("sql"));
  let now = 42;
  const options = {
    roles: new Map([["engineer", { env: {} }]]), home: "/home/fixture", agentsDirectory: "/agents",
    agentDirectory: (id: string) => `/agents/${id}`, workspaceDirectory: (_: string, id: string) => `/workspaces/${id}`,
    clock: { now: () => now }, newId: randomUUID,
  };
  const upgraded = openRecord(path);
  try {
    assert.equal(await cliStatus(root, createKernel(upgraded, options)), fixture("status.txt"));
  } finally { upgraded.close(); }

  const record = openRecord(path);
  using _closeRecord = { [Symbol.dispose]: record.close };
  const kernel = createKernel(record, options);
  const goal = (title: string) => kernel.status().goals.find(goal => goal.title === title)!;
  const noRepo = goal("Repository free retirement");
  assert.equal(record.workRepository(noRepo.taskId), undefined);
  const retirements = kernel.pendingEffects().filter(effect => effect.kind === "retire-agent");
  assert.equal(retirements.length, 2);
  const pending = retirements.find(effect => effect.goalId === noRepo.id)!;
  assert.equal(pending.blockClosed, 1);
  assert.equal("taskId" in pending, false);
  assert.ok(kernel.agentDisconnected(pending.agentId).ok);
  assert.equal(kernel.status().agents.find(agent => agent.agentId === pending.agentId)?.state, "retired");
  assert.ok(!kernel.pendingEffects().some(effect => effect.kind === "remove-workspace"));

  const withRepo = retirements.find(effect => effect.goalId === goal("Retirement unfinished").id)!;
  assert.equal(withRepo.blockClosed, 0);
  assert.ok(kernel.agentBlockClosed(withRepo.agentId).ok);
  assert.ok(kernel.agentDisconnected(withRepo.agentId).ok);
  const remove = kernel.pendingEffects().find(effect => effect.kind === "remove-workspace")!;
  assert.equal(remove.goalId, withRepo.goalId);
  assert.ok(kernel.workspaceRemovalFinished(remove.id, { removed: true }).ok);
  assert.deepEqual(kernel.status().keptWorkspaces.map(workspace => workspace.changes), [["?? draft.txt"]]);

  const workId = (title: string) => record.workRepository(goal(title).taskId)!.id;
  const deliveryEffects = () => kernel.pendingEffects().flatMap(effect => "workRepositoryId" in effect ? [effect] : []);
  assert.deepEqual(deliveryEffects().map(effect => [effect.kind, effect.workRepositoryId]), [
    ["read-ci", workId("Draft waiting")], ["set-pull-request-draft", workId("Return to draft")],
    ["set-pull-request-draft", workId("Forge Gate waived")], ["read-ci", workId("Rerun started")],
    ["rerun-failed-ci", workId("Rerun requested")], ["fetch-forge-logs", workId("Logs pending")],
  ]);
  const effectOf = <K extends ReturnType<typeof deliveryEffects>[number]["kind"]>(kind: K, title: string) =>
    kernel.pendingEffects().find((effect): effect is Extract<ReturnType<typeof deliveryEffects>[number], { kind: K }> =>
      effect.kind === kind && "workRepositoryId" in effect && effect.workRepositoryId === workId(title))!;

  const waiting = effectOf("read-ci", "Draft waiting");
  const success = { commit: result, results: [{ name: "CI", url: "https://github.com/fixture/waiting/runs/1", status: "passed" }] } as const;
  assert.ok(kernel.ciReadFinished(waiting.id, waiting.readAt, success).ok);
  const draft = effectOf("set-pull-request-draft", "Return to draft");
  assert.equal(draft.draft, true);
  assert.ok(kernel.pullRequestDraftFinished(draft.id, true, { draft: true }).ok);
  const revision = effectOf("push-branch", "Return to draft");
  assert.equal(revision.lastPushed, result);
  assert.equal(revision.commit, "3".repeat(40));
  assert.ok(kernel.pushBranchFinished(revision.id, { status: "pushed" }).ok);
  const update = effectOf("deliver-pull-request", "Return to draft");
  assert.equal(update.recorded, 1);
  assert.ok(kernel.pullRequestFinished(update.id, { number: 1, nodeId: draft.nodeId,
    url: "https://github.com/fixture/return-to-draft/pull/1" }).ok);
  assert.ok(kernel.workflowsInspected(update.id, []).ok);
  assert.ok(kernel.pullRequestDraftFinished(update.id, false, { draft: false }).ok);

  const waived = effectOf("set-pull-request-draft", "Forge Gate waived");
  assert.equal(waived.draft, false);
  assert.ok(kernel.pullRequestDraftFinished(waived.id, false, { draft: false }).ok);
  assert.ok(kernel.acceptGoal({ goalId: goal("Forge Gate waived").id, commit: result }).ok);
  const rerun = effectOf("rerun-failed-ci", "Rerun requested");
  assert.deepEqual(rerun.runs, [{ id: 50, attempt: 1 }]);
  assert.ok(kernel.ciRerunFinished(rerun.id, rerun.rerunId, [{ started: true }]).ok);
  const logs = effectOf("fetch-forge-logs", "Logs pending");
  assert.deepEqual(logs.jobIds, [51]);
  assert.equal("attemptId" in logs, false);
  assert.ok(kernel.forgeLogsFetched(logs.id, { 51: "failing output" }).ok);
  assert.ok(kernel.pendingEffects().some(effect => effect.kind === "send-message" && effect.forgeFiles?.failureId === logs.id &&
    kernel.status().agents.some(agent => agent.agentId === effect.agentId && agent.roleKind === "chief")));

  now = 30_043;
  const branch = effectOf("deliver-branch", "Local branch retry");
  const { gitDir, branch: ref, commit } = branch;
  assert.ok(kernel.branchDelivered(branch.id, { gitDir, branch: ref, commit }).ok);
  assert.ok(kernel.acceptGoal({ goalId: goal("Local branch retry").id, commit }).ok);
  assert.equal(goal("Local branch ready").state, "ready");
  const push = effectOf("push-branch", "Push retry");
  assert.equal(push.commit, result);
  assert.ok(kernel.pushBranchFinished(push.id, { status: "pushed" }).ok);
  const pr = effectOf("deliver-pull-request", "Push retry");
  const pullRequest = { number: 2, nodeId: "new", url: "https://github.com/fixture/push-retry/pull/2" };
  assert.ok(kernel.pullRequestFinished(pr.id, pullRequest).ok);
  const events = record.events();
  assert.ok(kernel.pushBranchFinished(push.id, { status: "pushed" }).ok);
  assert.ok(kernel.pullRequestFinished(pr.id, pullRequest).ok);
  assert.ok(kernel.ciRerunFinished(rerun.id, rerun.rerunId, [{ started: true }]).ok);
  assert.deepEqual(record.events(), events);
  assert.ok(!deliveryEffects().some(effect => ["push-branch", "deliver-pull-request", "rerun-failed-ci", "fetch-forge-logs"].includes(effect.kind)));

  const create = (repository: string, branch: string) => kernel.createGoal({ title: "Follow up", role: "engineer",
    instructions: "Update file", repository: { repository, source: repository, branch } });
  assert.deepEqual(create("/origin/local-branch-ready", "fix/local-branch-ready"), { ok: false, reason: "branch-in-use" });
  assert.deepEqual(create("/origin/accepted-goal", "fix"), { ok: false, reason: "branch-in-use" });
  assert.ok(create("/origin/accepted-goal", "fix/accepted-goal").ok);
  assert.deepEqual(legacy.prepare("PRAGMA foreign_key_check").all(), []);
});
