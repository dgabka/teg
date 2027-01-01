import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { git } from "../adapters/git/index.ts";
import { testRootPrefix } from "../paths.ts";
import { encode, maxFrameBytes } from "../protocol/index.ts";
import type { JournalReport } from "../protocol/index.ts";
import { openRecord } from "../record/index.ts";
import { bareRepository, fakeClock, fakeForge, fixtureGit, passStartupProbe } from "../testkit/index.ts";
import { createKernel } from "./index.ts";
import type { CIResult, KernelOptions } from "./index.ts";

const conversation = "a11a1b37-7cea-4f4a-9a05-de7df8010303";
const launchIds = ["agent-1", conversation, "effect-1"];

function setup(t: { after: (close: () => void) => void }, ids = [...launchIds, "effect-2"], probed = true,
  forges?: KernelOptions["forges"], clock = fakeClock(42), path = ":memory:") {
  const record = openRecord(path);
  t.after(() => record.close());
  const roles = new Map<string, KernelOptions["roles"] extends ReadonlyMap<string, infer Role> ? Role : never>([
    ["engineer", { env: { PATH: "/bin" }, provider: "openai-codex" }],
  ]);
  const startupIds = ["probe-1", ...ids.flatMap(id => id.startsWith("task-") ? [id.replace("task-", "goal-"), id] : [id])];
  const options = {
    roles, forges, clock, newId: () => startupIds.shift()!, agentDirectory: () => "/agents/agent-1",
    workspaceDirectory: () => "/workspaces/agent-1",
    home: "/home/user", agentsDirectory: "/agents",
  } satisfies KernelOptions;
  const kernel = createKernel(record, options);
  if (probed) passStartupProbe(kernel);
  return { record, roles, kernel, options };
}

function acceptedPlan(t: Parameters<typeof setup>[0], segments: Extract<JournalReport, { kind: "submit-plan" }>["segments"],
  gates: NonNullable<KernelOptions["operationDefinitions"]>[number]["gates"] = [], path?: string,
  library: Pick<typeof preparedCheckout, "gitDir" | "startCommit"> = preparedCheckout, instructions = "Prepare a Plan", reviewCycleLimit = 2,
  addresses = ["/source", "/another"], allowForgeGateWaiver?: boolean) {
  const { record, roles, options } = setup(t, [], false, undefined, undefined, path);
  roles.set("lead", { kind: "chief", env: {} });
  roles.set("director", { kind: "director", env: {} });
  roles.set("planner", { kind: "specialist", env: {} });
  const definition = { name: "review", director: "director", planner: "planner", staffing: { planner: 1, engineer: 1 }, reviewCycleLimit, gates,
    ...(allowForgeGateWaiver !== undefined && { allowForgeGateWaiver }) };
  const settings = { ...options, newId: randomUUID, operationDefinitions: [definition],
    workspaceDirectory: (repo: string, agentId: string) => `/workspaces${repo}/${agentId}` };
  const kernel = createKernel(record, settings);
  passStartupProbe(kernel);
  assert.ok(kernel.ensureChief([]).ok);
  const [chief] = record.agentStatuses();
  const started = kernel.applyReport(chief, { version: 1, kind: "start-operation", sequence: 1, definition: definition.name,
    title: "Improve source", instructions, repositories: addresses.map(address => ({ address })) },
    { gateRepositories: {}, repositories: addresses.map(address => ({ source: address, repository: address })) });
  assert.ok(started.ok && started.value && "operationId" in started.value);
  const { operationId } = started.value;
  for (const effect of kernel.pendingEffects()) {
    if (effect.kind !== "fetch-checkout") continue;
    assert.ok("workRepositoryId" in effect);
    const repository = record.workRepositoryById(effect.workRepositoryId)!.source;
    const checkout = repository === addresses[0] ? library : { gitDir: "/checkouts/another.git", startCommit: "2".repeat(40) };
    assert.ok(kernel.checkoutFinished(effect.id, { ...preparedCheckout, ...checkout, repository }).ok);
  }
  assert.ok(kernel.preparePlanningTasks().ok);
  const planner = kernel.dispatch(record.readyTasks()[0], []);
  assert.ok(planner.ok);
  assert.ok(kernel.applyReport({ agentId: planner.value.agentId, launchNumber: 1 }, { version: 1, kind: "submit-plan", sequence: 1,
    attemptId: planner.value.id, segments }).ok);
  const director = record.agent(record.operation(operationId)!.directorId)!;
  assert.ok(kernel.applyReport(director, { version: 1, kind: "accept-plan", sequence: 1, operationId, planVersion: 1 }).ok);
  const tasks = () => kernel.status().tasks.filter(task => task.planTask);
  const notices = () => kernel.pendingEffects().flatMap(effect => effect.kind === "send-message" && effect.agentId === director.agentId &&
    effect.message.kind === "notice" ? [effect.message.text] : []);
  return { record, settings, kernel, operationId, directorId: director.agentId, tasks, notices };
}

test("Director and Specialist read only repositories in their Operation, defaulting to the Specialist's Task", t => {
  const repository = "https://github.com/example/project.git";
  const sibling = "https://github.com/example/library";
  const { kernel, record, tasks, directorId } = acceptedPlan(t, [{ tasks: [planTask("work", [], repository)] }],
    [], undefined, preparedCheckout, undefined, undefined, [repository, sibling]);
  assert.ok(kernel.dispatchPlanTasks().ok);
  const specialist = record.agent(tasks()[0].agentId!)!;
  assert.ok(specialist);
  const director = record.agent(directorId)!;
  for (const agent of [director, specialist]) {
    const allowed = kernel.discussionTarget(agent, "git@github.com:example/library.git");
    assert.ok(allowed.ok);
    assert.equal(allowed.value.repository, sibling);
    assert.equal(kernel.discussionTarget(agent, "https://github.com/example/other").ok, false);
  }
  assert.equal(kernel.discussionTarget(director).ok, false);
  const taskRepository = kernel.discussionTarget(specialist);
  assert.ok(taskRepository.ok);
  assert.equal(taskRepository.value.repository, repository);
});

test("Chief's forge reads refuse mirror-only and unknown hosts", t => {
  const { kernel, roles } = setup(t, chiefIds, true, [
    { host: "mirror.example", kind: "github", mirrorOnly: true },
    { host: "forge.example", kind: "github" },
  ]);
  roles.set("lead", { kind: "chief", env: {} });
  assert.ok(kernel.ensureChief([]).ok);
  const chief = { agentId: "chief", launchNumber: 1 };
  for (const host of ["mirror.example", "unknown.example"]) {
    assert.equal(kernel.discussionTarget(chief, `https://${host}/example/project`).ok, false);
  }
  assert.ok(kernel.discussionTarget(chief, "https://forge.example/example/project").ok);
});

test("a standalone Specialist reads its Task repository but no other repository", t => {
  const { kernel } = setup(t, ["task-1", "fetch-1", "agent-1", conversation, "workspace-1", "attempt-1", "message-1"]);
  const repository = "https://github.com/example/project";
  assert.ok(kernel.createGoal({ ...goalInput, repository: { ...start, repository } }).ok);
  assert.ok(kernel.checkoutFinished("fetch-1", { ...preparedCheckout, repository }).ok);
  assert.ok(kernel.dispatch("task-1", []).ok);
  const specialist = { agentId: "agent-1", launchNumber: 1 };
  const allowed = kernel.discussionTarget(specialist);
  assert.ok(allowed.ok);
  assert.equal(allowed.value.repository, repository);
  assert.equal(kernel.discussionTarget(specialist, "https://github.com/example/other").ok, false);
});

test("Chief can compose an Operation definition and the Record retains it on restart", t => {
  const root = mkdtempSync(testRootPrefix());
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "record.sqlite");
  const { record, roles, options } = setup(t, [], false, undefined, undefined, path);
  roles.set("lead", { kind: "chief", env: {} });
  roles.set("director", { kind: "director", env: {} });
  roles.set("planner", { kind: "specialist", env: {} });
  const settings = { ...options, newId: randomUUID };
  const kernel = createKernel(record, settings);
  passStartupProbe(kernel);
  assert.ok(kernel.ensureChief([]).ok);
  const chief = record.agentStatuses()[0];
  const composedDefinition = { director: "director", planner: "planner", staffing: { planner: 1 }, reviewCycleLimit: 2,
    gates: [{ kind: "verdict" as const, name: "review", role: "planner", instructions: "Inspect changes" }] };
  const request = { version: 1 as const, kind: "start-operation" as const, sequence: 1, title: "Review", instructions: "Check",
    composedDefinition, repositories: [{ address: "/source" }] };
  const preflight = { gateRepositories: {}, repositories: [{ source: "/source", repository: "/source" }] };
  const { reviewCycleLimit: _limit, ...withoutLimit } = composedDefinition;
  for (const [bad, field] of [
    [{ ...request, definition: "review" }, "definition"],
    [{ ...request, composedDefinition: { ...composedDefinition, director: "unknown" } }, "director"],
    [{ ...request, composedDefinition: { ...composedDefinition, gates: [{ ...composedDefinition.gates[0], role: "engineer" }] } }, "role"],
    [{ ...request, composedDefinition: withoutLimit }, "reviewCycleLimit"],
    [{ ...request, composedDefinition: { ...composedDefinition, allowForgeGateWaiver: true } }, "allowForgeGateWaiver"],
    [{ ...request, composedDefinition: { ...composedDefinition, gates: [{ kind: "command", name: "test", command: "true", timeoutMs: 0 }] } }, "timeoutMs"],
    [{ ...request, composedDefinition: { ...composedDefinition, gates: [...composedDefinition.gates, composedDefinition.gates[0]] } }, "name"],
  ] as const) {
    const result = kernel.applyReport(chief, bad as JournalReport, preflight);
    assert.equal(result.ok, false);
    assert.ok(!result.ok && result.detail?.includes(field), JSON.stringify(result));
    assert.equal(record.operationStatuses().length, 0);
    assert.equal(record.goalStatuses().length, 0);
  }
  const result = kernel.applyReport(chief, request, preflight);
  assert.ok(result.ok && result.value && "operationId" in result.value);
  const saved = record.operation(result.value.operationId)!;
  assert.equal(saved.definition.gates[0].kind, "verdict");
  const reopened = openRecord(path);
  try {
    assert.deepEqual(createKernel(reopened, settings).status().operations?.[0].composedDefinition, composedDefinition);
    assert.deepEqual(reopened.operation(result.value.operationId)!.definition, saved.definition);
  } finally { reopened.close(); }
});

const planTask = (key: string, dependencies: string[] = [], repository?: string) => ({
  key, role: "engineer", instructions: `Work on ${key}`, dependencies, ...(repository && { repository }),
});

test("the Director can add final work instead of reporting; an unchanged Operation needs only the new outcome", t => {
  const { kernel, operationId, directorId, tasks, record } = acceptedPlan(t, [{ tasks: [planTask("check")] }],
    [{ kind: "command", name: "Tests", command: "true" }]);
  const director = { agentId: directorId, launchNumber: 1 };
  const report = { version: 1, sequence: 2, kind: "report-operation-outcome", operationId, planVersion: 1,
    summary: "No changes needed", deliveries: [] } satisfies JournalReport;
  const [operation] = kernel.status().operations!;
  const notices = () => kernel.pendingEffects().filter(effect => effect.kind === "send-message" &&
    effect.agentId === directorId && effect.message.kind === "operation-notice" && effect.message.text.includes("report_operation_outcome"));
  const pass = () => {
    const gates = kernel.pendingEffects().filter(effect => effect.kind === "run-command-gate");
    assert.equal(gates.length, 2);
    for (const gate of gates) assert.ok(kernel.commandGateFinished(gate.id, gate.commit, { exitCode: 0, tail: "" }).ok);
  };
  assert.ok(kernel.applyReport(director, { version: 1, sequence: 2, kind: "amend-plan", operationId, planVersion: 1,
    changes: [{ kind: "cancel-task", key: "check" }] }).ok);
  assert.ok(kernel.dispatchPlanTasks().ok);
  assert.equal(kernel.applyReport(director, { ...report, sequence: 3, planVersion: 2 }).ok, false);
  assert.equal(notices().length, 0);
  pass();
  assert.equal(notices().length, 1);
  assert.ok(kernel.applyReport(director, { version: 1, sequence: 3, kind: "amend-plan", operationId, planVersion: 2,
    changes: [{ kind: "add-task", at: { segment: 1 }, task: planTask("extra") }] }).ok);
  const final = { ...report, sequence: 4, planVersion: 3 };
  assert.equal(kernel.applyReport(director, final).ok, false);
  assert.ok(kernel.dispatchPlanTasks().ok);
  const task = tasks()[1];
  assert.ok(kernel.reportOutcome({ agentId: task.agentId!, launchNumber: 1 }, { attemptId: task.attemptId!, result: "done", summary: "Done" }).ok);
  assert.ok(kernel.dispatchPlanTasks().ok);
  // No head moved: the new round can carry the earlier command evidence.
  assert.equal(kernel.status().operations![0].milestones![0].round?.number, 2);
  assert.equal(notices().length, 2);
  assert.equal(kernel.applyReport(director, { ...report, sequence: 4 }).ok, false);
  assert.ok(kernel.applyReport(director, final).ok);
  assert.ok(kernel.applyReport(director, final).ok);
  assert.equal(record.operation(operationId)!.state, "ready");
  const repository = "/late";
  assert.equal(kernel.applyReport(record.agentStatuses()[0], { version: 1, kind: "add-operation-repository", sequence: 2,
    operationId, repository: { address: repository } }, { repository, source: repository }).ok, false);
  assert.equal(record.transaction(tx => ({ ok: true, goal: tx.goalById(operation.goalId) })).goal?.state, "ready");
  assert.equal(kernel.pendingEffects().some(effect => effect.kind === "deliver-branch" || effect.kind === "push-branch"), false);
  assert.ok(kernel.acceptGoal({ goalId: operation.goalId }).ok);
  assert.equal(record.operation(operationId)!.state, "accepted");
});

function operationDelivery(t: Parameters<typeof setup>[0], { initialFailure = false, changeBoth = true, limit = 2,
  allowForgeGateWaiver }: { initialFailure?: boolean; changeBoth?: boolean; limit?: number; allowForgeGateWaiver?: boolean } = {}) {
  const addresses = ["https://github.com/acme/library", "https://github.com/acme/client"];
  const { kernel, operationId, directorId, tasks, record, settings } = acceptedPlan(t, [
    { tasks: addresses.map((address, i) => planTask("task" + i, [], address)) },
  ], [{ kind: "command", name: "Tests", command: "true" }], undefined, undefined, undefined, limit, addresses, allowForgeGateWaiver);
  const director = { agentId: directorId, launchNumber: 1 };
  const heads = ["3".repeat(40), (changeBoth ? "4" : "2").repeat(40)];
  for (const [i, commit] of heads.entries()) {
    assert.ok(kernel.dispatchPlanTasks().ok);
    for (const move of kernel.pendingEffects().filter(effect => effect.kind === "move-workspace")) {
      assert.ok(kernel.workspaceMoved(move.id, { moved: true }).ok);
    }
    assert.ok(kernel.dispatchPlanTasks().ok);
    const task = tasks()[i];
    const { identity, messageId } = startAssignedAgent(kernel, task.agentId!, i + 1);
    const edits = i === 0 || changeBoth;
    assert.ok(kernel.reportOutcome(identity, { attemptId: task.attemptId!, result: "done", summary: "Done", ...(edits && { commit }) }).ok);
    if (edits) {
      const [copy] = kernel.pendingEffects().filter(effect => effect.kind === "copy-commit");
      assert.ok(kernel.copyCommitFinished(copy.id, acceptedCopy).ok);
    }
    assert.ok(kernel.applyReport(identity, { version: 1, kind: "agent-settled", sequence: i + 1, ...identity, lastMessageId: messageId, error: false }).ok);
    assert.ok(kernel.requestIdleStops().ok);
    assert.ok(kernel.stopBlockClosed(identity).ok);
    assert.ok(kernel.stopDisconnected(identity).ok);
  }
  const deliveries = addresses.slice(0, changeBoth ? 2 : 1)
    .map((repository, i) => ({ repository, branch: "fix/api", title: "Repair API " + i, description: "Fix " + i }));
  const report = { version: 1, kind: "report-operation-outcome", sequence: initialFailure ? 3 : 2, operationId, planVersion: 1,
    summary: "Updated both", deliveries } satisfies JournalReport;
  const branches = deliveries.map(({ repository, branch }) => ({ repository, branch, status: "available" as const }));
  assert.equal(kernel.applyReport(director, report, { branches }).ok, false);
  const gates = kernel.pendingEffects().filter(effect => effect.kind === "run-command-gate");
  assert.deepEqual(gates.map(gate => gate.commit), heads);
  for (const [i, gate] of gates.entries()) {
    assert.ok(kernel.commandGateFinished(gate.id, gate.commit, { exitCode: initialFailure && i === 0 ? 1 : 0, tail: "" }).ok);
  }
  if (initialFailure) {
    assert.ok(kernel.applyReport(director, { version: 1, kind: "repeat-failed-gates", sequence: 2, operationId }).ok);
    for (const repeat of kernel.pendingEffects().filter(effect => effect.kind === "run-command-gate")) {
      assert.ok(kernel.commandGateFinished(repeat.id, repeat.commit, { exitCode: 0, tail: "" }).ok);
    }
  }
  assert.deepEqual(kernel.operationBranches(director, report), branches.map(({ repository, branch }) => ({ repository, branch })));
  const [first, second] = deliveries;
  if (second) {
    for (const entries of [[first], [first, first], [first, { ...second, branch: "bad..ref" }],
      [first, { ...second, title: tasks()[0].id }], [first, { ...second, branch: "feature/" + operationId }],
      [first, { ...second, description: tasks()[0].attemptId! }], [first, { ...second, description: "Teg" }]]) {
      assert.equal(kernel.applyReport(director, { ...report, deliveries: entries }, { branches }).ok, false);
    }
    for (const status of ["branch-in-use", "repository-unavailable"] as const) {
      assert.deepEqual(kernel.applyReport(director, report, { branches: [branches[0], { ...branches[1], status }] }),
        { ok: false, reason: status, detail: addresses[1] });
    }
    assert.ok(kernel.createGoal({ title: "Other", role: "engineer", instructions: "Other",
      repository: { source: second.repository, repository: second.repository, branch: "taken" } }).ok);
    assert.equal(kernel.applyReport(director, { ...report, deliveries: [first, { ...second, branch: "taken" }] },
      { branches: [branches[0], { ...branches[1], branch: "taken" }] }).ok, false);
  }
  assert.equal(kernel.pendingEffects().some(effect => effect.kind === "push-branch"), false);
  assert.ok(kernel.applyReport(director, report, { branches }).ok);
  assert.ok(kernel.applyReport(director, report).ok);
  assert.deepEqual(kernel.operationBranches(director, report), []);
  const pushes = kernel.pendingEffects().filter(effect => effect.kind === "push-branch");
  assert.deepEqual(pushes.map(push => push.commit), heads.slice(0, deliveries.length));
  const { goalId } = record.operation(operationId)!;
  const goal = () => record.transaction(tx => ({ ok: true, goal: tx.goalById(goalId) })).goal!;
  const open = (id: string, ci = false, number = 1) => {
    const draft = record.pendingEffects().find(effect => effect.kind === "deliver-pull-request" && effect.id === id);
    assert.ok(draft && draft.kind === "deliver-pull-request");
    assert.equal(draft.recorded, undefined);
    assert.ok(kernel.pullRequestFinished(id, { number, nodeId: id, url: draft.repository + "/pull/" + number }).ok);
    assert.ok(kernel.workflowsInspected(id, ci ? ["on: push"] : []).ok);
  };
  const poll = (id: string, status: "passed" | "pending" | "failed", run?: { id: number; attempt: number }) => {
    const read = record.pendingEffects().find(effect => effect.kind === "read-ci" && effect.id === id);
    assert.ok(read && read.kind === "read-ci");
    assert.ok(kernel.ciReadFinished(id, read.readAt, { commit: read.commit,
      results: [{ name: "Test", status, url: "https://ci.example/test", run }] }).ok);
  };
  const readyCalls = () => record.pendingEffects().filter(effect => effect.kind === "set-pull-request-draft");
  const addFix = (repository = addresses[0]) => kernel.applyReport(director, { version: 1, kind: "amend-plan", sequence: report.sequence + 1,
    operationId, planVersion: 1, changes: [{ kind: "add-task", at: { segment: 1 }, task: planTask("repair", [], repository) }] });
  const finishFix = (commit?: string) => {
    assert.ok(kernel.dispatchPlanTasks().ok);
    for (const move of kernel.pendingEffects().filter(effect => effect.kind === "move-workspace")) {
      assert.ok(kernel.workspaceMoved(move.id, { moved: true }).ok);
    }
    assert.ok(kernel.dispatchPlanTasks().ok);
    const fix = tasks().find(task => task.planTask?.key === "repair")!;
    const agent = record.agent(fix.agentId!)!;
    const { identity } = startAssignedAgent(kernel, agent.agentId, agent.launchNumber);
    assert.ok(kernel.reportOutcome(identity, { attemptId: fix.attemptId!, result: "done", summary: "Fixed CI", commit }).ok);
    if (commit) {
      const copy = kernel.pendingEffects().find(effect => effect.kind === "copy-commit")!;
      assert.ok(kernel.copyCommitFinished(copy.id, acceptedCopy).ok);
    }
    assert.ok(kernel.dispatchPlanTasks().ok);
    return kernel.pendingEffects().filter(effect => effect.kind === "run-command-gate");
  };
  return { kernel, director, operationId, record, settings, clock: settings.clock, pushes, open, poll, goal, readyCalls, addresses, deliveries, addFix, finishFix,
    nextSequence: report.sequence + 1 };
}

test("Operation delivery reserves all names together and waits for both verified pull requests", t => {
  const { kernel, operationId, record, pushes, open, poll, goal, readyCalls, addresses, deliveries } = operationDelivery(t);
  for (const push of pushes) assert.ok(kernel.pushBranchFinished(push.id, { status: "pushed" }).ok);
  const drafts = kernel.pendingEffects().filter(effect => effect.kind === "deliver-pull-request");
  assert.deepEqual(drafts.map(({ repository, title, body }) => [repository, title, body]),
    deliveries.map(({ repository, title, description }) => [repository, title, description]));
  open(drafts[0].id);
  open(drafts[1].id, true);
  assert.equal(record.pendingEffects().some(effect => effect.kind === "set-pull-request-draft"), false);
  assert.equal(goal().state, "open");
  assert.equal(record.operation(operationId)!.state, "delivering");
  const goalId = goal().id;
  const [first, second] = pushes.map(push => push.commit);
  const before = kernel.status();
  const beforeEvents = record.events();
  assert.deepEqual(kernel.acceptGoal({ goalId, commits: [first, second] }), { ok: false, reason: "goal-not-ready" });
  assert.deepEqual(kernel.status(), before);
  assert.deepEqual(record.events(), beforeEvents);
  assert.deepEqual(kernel.status().operations![0].repositories.map(repo => repo.pullRequest?.state), ["draft", "draft"]);
  poll(drafts[1].id, "passed");
  poll(drafts[1].id, "passed");
  assert.equal(goal().state, "open");
  assert.equal(readyCalls().length, 2);
  assert.ok(kernel.pullRequestDraftFinished(drafts[0].id, false, { draft: false }).ok);
  assert.ok(kernel.pullRequestDraftFinished(drafts[1].id, false, { error: "unavailable" }).ok);
  assert.equal(goal().state, "open");
  poll(drafts[1].id, "passed");
  assert.deepEqual(readyCalls().map(call => call.id), [drafts[1].id]);
  assert.ok(kernel.pullRequestDraftFinished(drafts[1].id, false, { draft: false }).ok);
  assert.equal(goal().state, "ready");
  assert.equal(record.operation(operationId)!.state, "ready");
  const chief = record.agentStatuses().find(agent => agent.roleKind === "chief")!;
  const ready = kernel.pendingEffects().flatMap(effect => effect.kind === "send-message" && effect.agentId === chief.agentId &&
    effect.message.kind === "operation-notice" ? [effect.message.text] : []);
  assert.equal(ready.length, 1);
  for (const address of addresses) assert.ok(ready[0].includes(address + "/pull/1"));

  const unrelated = kernel.applyReport(chief, { version: 1, kind: "start-operation", sequence: 2, definition: "review",
    title: "Other Operation", instructions: "Other work", repositories: [{ address: addresses[0] }] },
    { gateRepositories: {}, repositories: [{ source: addresses[0], repository: addresses[0] }] });
  assert.ok(unrelated.ok && unrelated.value && "operationId" in unrelated.value);
  const otherDirector = record.operation(unrelated.value.operationId)!.directorId;
  const status = kernel.status();
  const events = record.events();
  const pending = kernel.pendingEffects();
  for (const [commits, reason] of [[[first], "commit-required"], [[first, first], "commit-mismatch"],
    [[first, second, second], "commit-mismatch"]] as const) {
    assert.deepEqual(kernel.acceptGoal({ goalId, commits: [...commits] }), { ok: false, reason });
  }
  assert.deepEqual(kernel.status(), status);
  assert.deepEqual(record.events(), events);
  assert.deepEqual(kernel.pendingEffects(), pending);
  assert.ok(kernel.acceptGoal({ goalId, commits: [second, first] }).ok);
  assert.equal(record.operation(operationId)!.state, "accepted");
  assert.ok(!record.retirement(otherDirector));
  assert.ok(!record.retirement(chief.agentId));
  assert.equal(record.operation(unrelated.value.operationId)!.state, "planning");
  const listed = kernel.listGoals(chief, false, true);
  assert.ok(listed.ok);
  assert.deepEqual(listed.value.operations!.map(operation => operation.id), [unrelated.value.operationId]);
  assert.deepEqual(kernel.acceptGoal({ goalId, commits: [first, second] }), { ok: false, reason: "goal-already-accepted" });
});

test("after failed CI a new repository starts at its own base and joins the fix round", t => {
  const { kernel, operationId, record, pushes, open, poll, addFix, finishFix } = operationDelivery(t);
  for (const { id } of pushes) {
    assert.ok(kernel.pushBranchFinished(id, { status: "pushed" }).ok);
    open(id, true);
  }
  poll(pushes[0].id, "failed");
  const repository = "/new-client";
  const [chief] = record.agentStatuses();
  const add = { version: 1, kind: "add-operation-repository", sequence: 2, operationId, repository: { address: repository } } as const;
  assert.equal(kernel.applyReport(chief, add, { source: repository, repository: "git@github.com:acme/client.git" }).ok, false);
  assert.ok(kernel.applyReport(chief, add, { repository, source: repository }).ok);
  const fetch = kernel.pendingEffects().find(effect => effect.kind === "fetch-checkout" && "addToOperation" in effect)!;
  const base = "6".repeat(40);
  assert.ok(kernel.checkoutFinished(fetch.id, { ...preparedCheckout, repository, gitDir: "/new-client.git", startCommit: base }).ok);
  assert.ok(addFix(repository).ok);
  const commit = "7".repeat(40);
  assert.deepEqual(finishFix(commit).map(gate => gate.commit), [...pushes.map(push => push.commit), commit]);
  assert.deepEqual(kernel.status().operations![0].milestones![0].bases?.at(-1), { repository, base });
});

test("an Operation fix pauses CI and pushes only its verified revision to the same pull request", t => {
  const { kernel, director, operationId, record, pushes, open, poll, goal, readyCalls, addFix, finishFix } = operationDelivery(t, { limit: 3 });
  for (const { id } of pushes) {
    assert.ok(kernel.pushBranchFinished(id, { status: "pushed" }).ok);
    open(id, true);
  }
  const [first, second] = pushes;
  poll(first.id, "failed");
  const stale = record.pendingEffects().find(effect => effect.kind === "read-ci" && effect.id === second.id);
  assert.ok(stale?.kind === "read-ci");
  assert.ok(addFix().ok);
  assert.equal(record.operation(operationId)!.state, "verifying");
  assert.ok(!record.pendingEffects().some(effect => effect.kind === "read-ci"));
  assert.ok(kernel.ciReadFinished(second.id, stale.readAt, { commit: second.commit, results: [] }).ok);
  const commit = "5".repeat(40);
  const gates = finishFix(commit);
  assert.deepEqual(gates.map(gate => gate.commit), [commit, second.commit]);
  assert.ok(kernel.commandGateFinished(gates[0].id, commit, { exitCode: 0, tail: "" }).ok);
  assert.ok(!kernel.pendingEffects().some(effect => effect.kind === "push-branch"));
  assert.ok(kernel.commandGateFinished(gates[1].id, second.commit, { exitCode: 1, tail: "Test failed" }).ok);
  assert.ok(!kernel.pendingEffects().some(effect => effect.kind === "push-branch"));
  assert.ok(kernel.applyReport(director, { version: 1, kind: "repeat-failed-gates", sequence: 4, operationId }).ok);
  for (const gate of kernel.pendingEffects().filter(effect => effect.kind === "run-command-gate")) {
    assert.ok(kernel.commandGateFinished(gate.id, gate.commit, { exitCode: 0, tail: "" }).ok);
  }
  const revisions = kernel.pendingEffects().filter(effect => effect.kind === "push-branch");
  assert.deepEqual(revisions.map(push => [push.repository, push.branch, push.lastPushed, push.commit, push.pullRequest]),
    [[first.repository, first.branch, first.commit, commit, first.pullRequest]]);
  const [revision] = revisions;
  assert.ok(kernel.pushBranchFinished(revision.id, { status: "pushed" }).ok);
  const draft = record.pendingEffects().find(effect => effect.kind === "deliver-pull-request" && effect.id === revision.id);
  assert.ok(draft?.kind === "deliver-pull-request");
  assert.equal(draft.recorded, 1);
  assert.ok(kernel.pullRequestFinished(revision.id, { number: 1, nodeId: first.id, url: first.repository + "/pull/1" }).ok);
  assert.ok(kernel.workflowsInspected(revision.id, ["on: push"]).ok);
  const read = record.pendingEffects().find(effect => effect.kind === "read-ci" && effect.id === revision.id);
  assert.ok(read?.kind === "read-ci");
  assert.ok(kernel.ciReadFinished(revision.id, read.readAt, { commit: first.commit,
    results: [{ name: "Tests", status: "passed", url: "https://ci.example/test" }] }).ok);
  poll(second.id, "passed");
  poll(second.id, "passed");
  assert.equal(readyCalls().length, 0);
  poll(revision.id, "passed");
  poll(revision.id, "passed");
  assert.equal(readyCalls().length, 2);
  for (const call of readyCalls()) assert.ok(kernel.pullRequestDraftFinished(call.id, false, { draft: false }).ok);
  assert.equal(goal().state, "ready");
  const goalId = goal().id;
  assert.deepEqual(kernel.acceptGoal({ goalId, commits: [first.commit, second.commit] }), { ok: false, reason: "commit-mismatch" });
  assert.equal(goal().state, "ready");
  assert.ok(kernel.acceptGoal({ goalId, commits: [commit, second.commit] }).ok);
});

test("a pull request closed before its verified revision can be replaced without blocking the new draft", t => {
  const { kernel, director, operationId, record, pushes, open, poll, addFix, finishFix, nextSequence } = operationDelivery(t);
  for (const { id } of pushes) {
    assert.ok(kernel.pushBranchFinished(id, { status: "pushed" }).ok);
    open(id, true);
  }
  const [first] = pushes;
  poll(first.id, "failed");
  assert.ok(addFix().ok);
  for (const gate of finishFix("5".repeat(40))) {
    assert.ok(kernel.commandGateFinished(gate.id, gate.commit, { exitCode: 0, tail: "" }).ok);
  }
  const revision = kernel.pendingEffects().find(effect => effect.kind === "push-branch")!;
  assert.ok(kernel.pushBranchFinished(revision.id, { status: "pushed" }).ok);
  assert.ok(kernel.pullRequestFinished(revision.id, { error: "Pull request was closed", closed: true }).ok);
  const retry = { version: 1, kind: "deliver-again", sequence: nextSequence + 1, operationId, repository: first.repository,
    branch: "fix/replacement" } satisfies JournalReport;
  assert.ok(kernel.applyReport(director, retry, { branches: [{ repository: retry.repository, branch: retry.branch, status: "available" }] }).ok);
  const replacement = kernel.pendingEffects().find(effect => effect.kind === "push-branch")!;
  assert.equal(replacement.commit, revision.commit);
  assert.ok(kernel.pushBranchFinished(replacement.id, { status: "pushed" }).ok);
  open(replacement.id, false, 2);
  assert.ok(!record.pendingEffects().some(effect => effect.kind === "deliver-pull-request" && effect.id === revision.id));
});

test("adding a final fix before CI fails also stops at the Limit", t => {
  const { kernel, addFix, pushes, open } = operationDelivery(t, { limit: 1 });
  for (const { id } of pushes) {
    assert.ok(kernel.pushBranchFinished(id, { status: "pushed" }).ok);
    open(id, true);
  }
  assert.ok(addFix().ok);
  assert.ok(kernel.dispatchPlanTasks().ok);
  const final = kernel.status().operations![0].milestones![0];
  assert.equal(final.reviewCycleStop?.cause, "open-tasks");
  assert.equal(final.round?.number, 1);
  assert.equal(kernel.status().tasks.find(task => task.planTask?.key === "repair")?.state, "pending");
});

test("failed CI at the review-cycle Limit holds fix Tasks until the user raises it", t => {
  const { kernel, operationId, record, pushes, open, poll, goal, addFix, finishFix } = operationDelivery(t, { initialFailure: true });
  for (const { id } of pushes) {
    assert.ok(kernel.pushBranchFinished(id, { status: "pushed" }).ok);
    open(id, true);
  }
  const final = () => kernel.status().operations!.find(operation => operation.id === operationId)!.milestones![0];
  const commits = pushes.map(push => push.commit);
  poll(pushes[0].id, "failed");
  assert.equal(final().round?.number, 2);
  assert.deepEqual(final().reviewCycleStop, { cause: "failed-ci", limit: 2, commits });
  assert.ok(addFix().ok);
  assert.ok(kernel.dispatchPlanTasks().ok);
  assert.equal(kernel.status().tasks.find(task => task.planTask?.key === "repair")?.state, "pending");
  assert.equal(final().round?.number, 2);
  assert.ok(kernel.raiseLimit({ goalId: goal().id, cycles: 3, commits }).ok);
  assert.equal(final().reviewCycleStop, undefined);
  assert.equal(finishFix("5".repeat(40)).length, 2);
  assert.equal(final().round?.number, 3);
  assert.ok(!record.pendingEffects().some(effect => effect.kind === "push-branch"));
});

test("rerun and user waiver target one delivered repository without another round at the Limit", t => {
  const { kernel, director, operationId, record, pushes, open, poll, goal, readyCalls, nextSequence } = operationDelivery(t, { limit: 1 });
  const [first, second] = pushes;
  for (const { id } of pushes) {
    assert.ok(kernel.pushBranchFinished(id, { status: "pushed" }).ok);
    open(id, true);
    poll(id, "failed", { id: 12, attempt: 1 });
  }
  const chief = record.agentStatuses().find(agent => agent.roleKind === "chief")!;
  const other = kernel.applyReport(chief, { version: 1, kind: "start-operation", sequence: 2, definition: "review",
    title: "Other work", instructions: "Prepare a Plan", repositories: [{ address: first.repository }] },
    { repositories: [{ source: first.repository, repository: first.repository }], gateRepositories: {} });
  assert.ok(other.ok && other.value && "operationId" in other.value);
  const otherDirector = record.agent(record.operation(other.value.operationId)!.directorId)!;
  const rerun = { version: 1, kind: "rerun-operation-ci", sequence: nextSequence, operationId, repository: first.repository } as const;
  for (const caller of [chief, otherDirector]) assert.deepEqual(kernel.applyReport(caller, rerun), { ok: false, reason: "invalid-message" });
  assert.ok(kernel.applyReport(director, rerun).ok);
  assert.ok(kernel.applyReport(director, rerun).ok);
  const requests = record.pendingEffects().filter(effect => effect.kind === "rerun-failed-ci");
  assert.deepEqual(requests.map(request => [request.id, request.repository]), [[first.id, first.repository]]);
  assert.ok(kernel.ciRerunFinished(first.id, requests[0].rerunId, [{ started: true }]).ok);
  const sibling = kernel.status().operations![0].repositories[1].pullRequest;
  assert.ok(sibling?.state === "draft" && sibling.forgeGate === "failed");
  assert.equal(readyCalls().length, 0);
  assert.ok(kernel.waiveForgeGate({ goalId: goal().id, commit: second.commit }).ok);
  poll(first.id, "passed", { id: 12, attempt: 2 });
  poll(first.id, "passed", { id: 12, attempt: 2 });
  assert.equal(readyCalls().length, 2);
  for (const call of readyCalls()) assert.ok(kernel.pullRequestDraftFinished(call.id, false, { draft: false }).ok);
  assert.equal(goal().state, "ready");
  const final = kernel.status().operations![0].milestones![0];
  assert.equal(final.round?.number, 1);
  assert.equal(final.reviewCycleStop, undefined);
});

for (const grant of [undefined, false, true]) test(`a Director's forge Gate waiver uses the Operation's original grant (${grant})`, t => {
  const { kernel, director, operationId, record, settings, pushes, open, poll, goal, readyCalls, nextSequence } =
    operationDelivery(t, { limit: 1, allowForgeGateWaiver: grant });
  const [first, second] = pushes;
  for (const { id } of pushes) {
    assert.ok(kernel.pushBranchFinished(id, { status: "pushed" }).ok);
    open(id, true);
  }
  const reason = "Known flaky infrastructure check";
  const waiver = { version: 1, sequence: nextSequence, kind: "waive-operation-forge-gate", operationId, commit: first.commit, reason } as const;
  if (grant) assert.deepEqual(kernel.applyReport(director, waiver), { ok: false, reason: "forge-gate-waiting" });
  poll(first.id, "failed");
  if (!grant) {
    const reconfigured = createKernel(record, { ...settings, operationDefinitions: settings.operationDefinitions.map(definition =>
      ({ ...definition, allowForgeGateWaiver: true })) });
    const before = reconfigured.status();
    const effects = reconfigured.pendingEffects();
    assert.deepEqual(reconfigured.applyReport(director, waiver), { ok: false, reason: "forge-gate-waiver-not-granted" });
    assert.deepEqual(reconfigured.status(), before);
    assert.deepEqual(reconfigured.pendingEffects(), effects);
    return;
  }

  const chief = record.agentStatuses().find(agent => agent.roleKind === "chief")!;
  const specialist = record.agentStatuses().find(agent => agent.roleKind === "specialist")!;
  const other = kernel.applyReport(chief, { version: 1, kind: "start-operation", sequence: 2, definition: "review",
    title: "Other work", instructions: "Prepare a Plan", repositories: [{ address: first.repository }] },
    { repositories: [{ source: first.repository, repository: first.repository }], gateRepositories: {} });
  assert.ok(other.ok && other.value && "operationId" in other.value);
  const otherDirector = record.agent(record.operation(other.value.operationId)!.directorId)!;
  const before = kernel.status();
  const effects = kernel.pendingEffects();
  for (const caller of [chief, specialist, otherDirector]) assert.equal(kernel.applyReport(caller, waiver).ok, false);
  for (const entry of [{ ...waiver, reason: " \t" }, { ...waiver, commit: "f".repeat(40) }, { ...waiver, gate: "Tests" },
    { ...waiver, gate: "Review" }, { ...waiver, cycles: 3 }]) assert.equal(kernel.applyReport(director, entry).ok, false);
  assert.deepEqual(kernel.status(), before);
  assert.deepEqual(kernel.pendingEffects(), effects);

  assert.ok(kernel.applyReport(director, waiver).ok);
  assert.ok(kernel.applyReport(director, waiver).ok);
  assert.equal(readyCalls().length, 0);
  const pr = kernel.status().operations![0].repositories[0].pullRequest;
  assert.ok(pr && "forgeGateWaiver" in pr);
  assert.deepEqual(pr.forgeGateWaiver, { commit: first.commit, author: "director", directorId: director.agentId, reason, at: 42 });
  assert.deepEqual(kernel.applyReport(director, { ...waiver, sequence: nextSequence + 1 }),
    { ok: false, reason: "forge-gate-already-waived" });
  poll(second.id, "passed");
  poll(second.id, "passed");
  assert.equal(readyCalls().length, 2);
  for (const call of readyCalls()) assert.ok(kernel.pullRequestDraftFinished(call.id, false, { draft: false }).ok);
  assert.equal(goal().state, "ready");
  assert.equal(kernel.status().operations![0].milestones![0].round?.number, 1);
  const notice = kernel.pendingEffects().find(effect => effect.kind === "send-message" && effect.agentId === chief.agentId &&
    effect.message.kind === "operation-notice" && effect.message.text.startsWith("Goal ready."));
  assert.ok(notice?.kind === "send-message" && "text" in notice.message);
  for (const detail of [director.agentId, reason, new Date(42).toISOString(), first.commit]) assert.ok(notice.message.text.includes(detail));
});

for (const newRepository of [false, true]) test(`CI repair ${newRepository ? "asks only for a newly changed repository's delivery details" : "without a commit restores the original forge Gates"}`, t => {
  const { kernel, director, operationId, record, pushes, open, poll, addFix, finishFix, addresses, deliveries, nextSequence } =
    operationDelivery(t, { changeBoth: !newRepository });
  for (const { id } of pushes) {
    assert.ok(kernel.pushBranchFinished(id, { status: "pushed" }).ok);
    open(id, true);
  }
  poll(pushes[0].id, "failed");
  assert.ok(addFix(addresses[1]).ok);
  const commit = "5".repeat(40);
  for (const gate of finishFix(newRepository ? commit : undefined)) {
    assert.ok(kernel.commandGateFinished(gate.id, gate.commit, { exitCode: 0, tail: "" }).ok);
  }
  assert.ok(!record.pendingEffects().some(effect => effect.kind === "push-branch"));
  const original = kernel.status().operations![0].repositories[0].pullRequest;
  assert.ok(original?.state === "draft" && original.forgeGate === "failed");
  if (!newRepository) {
    assert.ok(record.pendingEffects().some(effect => effect.kind === "read-ci" && effect.id === pushes[1].id));
    return;
  }
  const notice = record.pendingEffects().findLast(effect => effect.kind === "send-message" && effect.message.kind === "operation-notice" &&
    effect.message.text.includes("Repositories needing delivery details"));
  assert.ok(notice?.kind === "send-message" && notice.agentId === director.agentId && notice.message.kind === "operation-notice" &&
    notice.message.text.includes(JSON.stringify([addresses[1]])));
  const entry = { ...deliveries[0], repository: addresses[1] };
  const report = { version: 1, kind: "report-operation-outcome", sequence: nextSequence + 1, operationId, planVersion: 2,
    summary: "Add the integration fix", deliveries: [entry] } satisfies JournalReport;
  assert.deepEqual(kernel.operationBranches(director, report), [{ repository: entry.repository, branch: entry.branch }]);
  assert.ok(kernel.applyReport(director, report, { branches: [{ repository: entry.repository, branch: entry.branch, status: "available" }] }).ok);
  assert.deepEqual(record.pendingEffects().filter(effect => effect.kind === "push-branch").map(push => [push.repository, push.commit, push.lastPushed]),
    [[addresses[1], commit, null]]);
  assert.ok(record.pendingEffects().some(effect => effect.kind === "read-ci" && effect.id === pushes[0].id));
});

test("a waiting pass can regress; a late run gets a fresh limit and a waived Gate stays waived", t => {
  const { kernel, record, clock, pushes, open, poll, readyCalls } = operationDelivery(t);
  for (const { id } of pushes) {
    assert.ok(kernel.pushBranchFinished(id, { status: "pushed" }).ok);
    open(id, true);
  }
  const [first, second] = pushes;
  poll(first.id, "passed");
  poll(first.id, "passed");
  assert.equal(readyCalls().length, 0);
  clock.advance(3 * 60 * 60 * 1000);
  poll(first.id, "pending");
  assert.equal(kernel.status().operations![0].repositories[0].pullRequest?.state, "draft");
  poll(first.id, "failed");
  const logs = kernel.pendingEffects().find(effect => effect.kind === "fetch-forge-logs")!;
  assert.equal(logs.reason, "ci-failed");
  assert.ok(kernel.forgeLogsFetched(logs.id, {}).ok);
  assert.ok(kernel.pendingEffects().some(effect => effect.kind === "send-message" &&
    effect.message.kind === "operation-notice" && effect.message.text.includes("Forge Gate failed")));
  const goalId = kernel.status().operations![0].goalId;
  assert.ok(kernel.waiveForgeGate({ goalId, commit: first.commit }).ok);
  assert.equal(readyCalls().length, 0);
  assert.ok(!record.pendingEffects().some(effect => effect.kind === "read-ci" && effect.id === first.id));
  poll(second.id, "passed");
  poll(second.id, "passed");
  assert.equal(readyCalls().length, 2);
});

for (const stopped of [true, false]) for (const replace of [false, true]) {
  test(`${stopped ? "stopped push" : "closed pull request"} resumes on ${replace ? "a new branch" : "the same branch"}`, t => {
    const { kernel, director, operationId, record, pushes, open, goal, readyCalls } = operationDelivery(t);
    const [first, second] = pushes;
    const chief = record.agentStatuses().find(agent => agent.roleKind === "chief")!;
    const retry = { version: 1, kind: "deliver-again", operationId, sequence: 3, repository: first.repository,
      ...(replace && { branch: "fix/another" }) } satisfies JournalReport;
    assert.equal(kernel.applyReport(director, retry).ok, false);
    assert.ok(kernel.pushBranchFinished(second.id, { status: "pushed" }).ok);
    open(second.id);
    const check = () => record.pendingEffects().find(effect => effect.kind === "read-pull-request" && effect.id === first.id);
    if (stopped) {
      for (let i = 0; i < 2; i++) assert.ok(kernel.pushBranchFinished(first.id, { status: "remote-branch-changed" }).ok);
    } else {
      assert.ok(kernel.pushBranchFinished(first.id, { status: "pushed" }).ok);
      open(first.id);
      const closed = { error: "Pull request was closed", closed: true } as const;
      assert.ok(kernel.pullRequestDraftFinished(first.id, false, closed).ok);
      const read = check();
      assert.ok(read && read.kind === "read-pull-request");
      assert.ok(kernel.pullRequestChecked(first.id, read.readAt, closed).ok);
    }
    const notices = kernel.pendingEffects().flatMap(effect => effect.kind === "send-message" && effect.message.kind === "operation-notice" &&
      effect.message.text.includes(stopped ? "Push stopped" : "was closed") ? [effect.agentId] : []);
    assert.deepEqual(notices.sort(), [director.agentId, chief.agentId].sort());
    assert.equal(kernel.applyReport(chief, retry).ok, false);
    assert.equal(goal().state, "open");
    if (replace || stopped) {
      const branches = kernel.operationBranches(director, retry);
      assert.deepEqual(branches, replace ? [{ repository: first.repository, branch: retry.branch }] : []);
      if (replace) {
        assert.equal(kernel.applyReport(director, retry, { branches: [{ ...branches[0], status: "branch-in-use" }] }).ok, false);
        assert.equal(kernel.applyReport(director, { ...retry, branch: "bad..name" }).ok, false);
      }
      assert.ok(kernel.applyReport(director, retry, { branches: branches.map(target => ({ ...target, status: "available" })) }).ok);
      assert.ok(kernel.applyReport(director, retry).ok);
      const retries = record.pendingEffects().filter(effect => effect.kind === "push-branch");
      assert.equal(retries.length, 1);
      const [next] = retries;
      assert.equal(next.commit, first.commit);
      assert.equal(next.lastPushed, null);
      assert.equal(next.branch, retry.branch ?? first.branch);
      assert.equal(check(), undefined);
      assert.ok(!readyCalls().some(call => call.id === first.id));
      assert.ok(kernel.pushBranchFinished(next.id, { status: "pushed" }).ok);
      open(next.id, false, 2);
    } else {
      assert.equal(kernel.applyReport(director, retry).ok, false);
      const read = check();
      assert.ok(read && read.kind === "read-pull-request");
      assert.ok(kernel.pullRequestChecked(first.id, read.readAt, { open: true }).ok);
    }
    for (const call of readyCalls()) assert.ok(kernel.pullRequestDraftFinished(call.id, false, { draft: false }).ok);
    assert.equal(goal().state, "ready");
  });
}

test("an accepted Plan dispatches one dependency-ready Task in Plan order and stops for a blocker", t => {
  const { kernel, tasks, notices } = acceptedPlan(t, [{ milestone: "First", tasks: [planTask("dependent", ["base"]),
    planTask("base"), planTask("independent")] }, { tasks: [planTask("later")] }]);
  assert.ok(kernel.dispatchPlanTasks().ok);
  assert.ok(kernel.dispatchPlanTasks().ok);
  const [dependent, base, independent, later] = tasks();
  assert.deepEqual([dependent.state, base.state, independent.state, later.state], ["pending", "assigned", "pending", "pending"]);
  assert.ok(kernel.reportOutcome({ agentId: base.agentId!, launchNumber: 1 }, { attemptId: base.attemptId!, result: "blocked", summary: "Need input" }).ok);
  assert.ok(kernel.dispatchPlanTasks().ok);
  assert.deepEqual(tasks().map(task => task.attemptId), [null, base.attemptId, null, null]);
  assert.equal(kernel.pendingEffects().some(effect => effect.kind === "move-workspace"), false);
  assert.deepEqual(notices(), ['Plan Task "base": Attempt reported blocked: Need input']);
});

test("an amendment atomically cancels a Task, updates its dependent, and replays once", t => {
  const { kernel, record, operationId, directorId, tasks } = acceptedPlan(t, [
    { milestone: "First", tasks: [planTask("first")] }, { tasks: [planTask("second", ["first"])] },
  ]);
  const director = { agentId: directorId, launchNumber: 1 };
  const amendment = { version: 1, kind: "amend-plan", sequence: 2, operationId, planVersion: 1,
    changes: [{ kind: "cancel-task", key: "first" }] } as const;
  const original = record.latestPlan(operationId);
  const snapshot = () => ({ status: kernel.status(), events: record.events(), effects: kernel.pendingEffects() });
  const before = snapshot();
  const invalid = kernel.applyReport(director, { ...amendment, changes: [...amendment.changes] });
  assert.ok(!invalid.ok);
  assert.match(invalid.detail ?? "", /second.*cancelled dependency/);
  assert.deepEqual(snapshot(), before);
  assert.deepEqual(record.latestPlan(operationId), original);
  const fixed = { ...amendment, changes: [...amendment.changes, { kind: "update-task" as const, key: "second", dependencies: [] }] };
  assert.ok(kernel.applyReport(director, fixed).ok);
  assert.ok(kernel.applyReport(director, fixed).ok);
  assert.equal(record.latestPlan(operationId)?.version, 2);
  assert.equal(record.events().filter(event => event.kind === "plan-amended").length, 1);
  assert.deepEqual(record.planVersion(operationId, 1), original);
  assert.equal(record.latestPlan(operationId)?.plan.segments[0].tasks[0].cancelled, true);
  assert.equal(tasks()[0].state, "cancelled");
  assert.ok(kernel.dispatchPlanTasks().ok);
  assert.equal(tasks()[1].state, "assigned");
  assert.equal(record.transaction(tx => ({ ok: true, milestone: tx.currentMilestone(operationId)?.position })).milestone, 2);
});

test("amendments add and reorder Tasks and segments but cannot edit done or running Tasks", t => {
  const { kernel, operationId, directorId, tasks } = acceptedPlan(t, [
    { milestone: "First", tasks: [planTask("first")] }, { tasks: [planTask("second"), planTask("third")] },
  ]);
  const amend = (changes: Extract<JournalReport, { kind: "amend-plan" }>["changes"], planVersion = 1) =>
    kernel.applyReport({ agentId: directorId, launchNumber: 1 }, { version: 1, kind: "amend-plan", sequence: 2, operationId, planVersion, changes });
  assert.ok(kernel.dispatchPlanTasks().ok);
  const [first] = tasks();
  const { identity } = startAssignedAgent(kernel, first.agentId!);
  assert.equal(amend([{ kind: "cancel-task", key: "first" }]).ok, false);
  assert.ok(kernel.reportOutcome(identity, { attemptId: first.attemptId!, result: "done", summary: "Done" }).ok);
  assert.equal(amend([{ kind: "add-task", task: planTask("past"), at: { segment: 1 } }]).ok, false);
  assert.equal(amend([{ kind: "update-task", key: "first", instructions: "Again" }]).ok, false);
  const changes = [
    { kind: "add-segment", milestone: "Follow-up" },
    { kind: "update-task", key: "second", at: { segment: 3 } },
    { kind: "add-task", task: planTask("added", [], "/source"), at: { segment: 2, position: 1 } },
    { kind: "update-task", key: "added", role: "planner", repository: "/another", instructions: "Review the other repository" },
    { kind: "update-task", key: "third", dependencies: ["added"] },
  ] satisfies Extract<JournalReport, { kind: "amend-plan" }>["changes"];
  assert.deepEqual(amend(changes, 2), { ok: false, reason: "plan-version-mismatch" });
  assert.equal(amend([...changes, { kind: "update-task", key: "added", dependencies: ["third"] }]).ok, false);
  assert.equal(tasks().length, 3);
  assert.ok(amend(changes).ok);
  assert.ok(kernel.dispatchPlanTasks().ok);
  const [, second, third, added] = tasks();
  assert.equal(second.planTask!.milestone, 3);
  assert.equal(third.state, "pending");
  assert.equal(added.state, "assigned");
  assert.equal(added.role, "planner");
  assert.equal(added.planTask!.repository, "/another");
  assert.deepEqual(kernel.status().operations![0].milestones?.map(({ name }) => name), ["First", "Final", "Follow-up"]);
});

test("a segment with only a cancelled Task still reaches its Gate", t => {
  const { kernel, operationId, directorId, tasks, notices } = acceptedPlan(t, [
    { milestone: "First", tasks: [planTask("unused")] }, { tasks: [planTask("later")] },
  ], [{ kind: "command", name: "Tests", command: "true" }]);
  assert.ok(kernel.applyReport({ agentId: directorId, launchNumber: 1 }, { version: 1, kind: "amend-plan", sequence: 2,
    operationId, planVersion: 1, changes: [{ kind: "cancel-task", key: "unused" }] }).ok);
  assert.ok(kernel.dispatchPlanTasks().ok);
  assert.ok(kernel.dispatchPlanTasks().ok);
  assert.deepEqual(tasks().map(task => task.state), ["cancelled", "pending"]);
  assert.deepEqual(notices(), ['Milestone "First": all Tasks done or cancelled; waiting for Gates.']);
});

for (const repository of ["/source", "/another"]) test(`a fix in ${repository} invalidates Gate passes and waivers`, t => {
  const { kernel, record, operationId, directorId, tasks } = acceptedPlan(t, [
    { milestone: "First", tasks: [planTask("unused")] }, { tasks: [planTask("later")] },
  ], [{ kind: "command", name: "Tests", command: "true" }, { kind: "command", name: "Lint", command: "true", repository: "/another" }]);
  assert.ok(kernel.applyReport({ agentId: directorId, launchNumber: 1 }, { version: 1, kind: "amend-plan", sequence: 2,
    operationId, planVersion: 1, changes: [{ kind: "cancel-task", key: "unused" }] }).ok);
  assert.ok(kernel.dispatchPlanTasks().ok);
  assert.equal(kernel.status().operations![0].state, "verifying");
  const runs = kernel.pendingEffects().filter(effect => effect.kind === "run-command-gate");
  assert.deepEqual(runs.map(run => run.repository), ["/source", "/another", "/another"]);
  const [first, second, lint] = runs;
  assert.ok(kernel.commandGateFinished(lint.id, lint.commit, { exitCode: 0, tail: "" }).ok);
  assert.equal(kernel.commandGateFinished(first.id, second.commit, { exitCode: 0, tail: "" }).ok, false);
  assert.ok(kernel.commandGateFinished(second.id, second.commit, { exitCode: 1, tail: "a failed test" }).ok);
  const failures = () => kernel.pendingEffects().filter(effect => effect.kind === "send-message" && effect.agentId === directorId &&
    effect.message.kind === "operation-notice" && effect.message.text.startsWith("Command Gate verification failed"));
  assert.deepEqual(failures(), []);
  assert.ok(kernel.dispatchPlanTasks().ok);
  assert.equal(tasks()[1].state, "pending");
  assert.ok(kernel.commandGateFinished(first.id, first.commit, { exitCode: 0, tail: "" }).ok);
  assert.ok(kernel.commandGateFinished(first.id, first.commit, { exitCode: 0, tail: "" }).ok);
  const [notice, ...duplicates] = failures();
  assert.deepEqual(duplicates, []);
  assert.ok(notice?.kind === "send-message");
  assert.equal(notice.attachments?.[1].text, "a failed test");
  assert.ok(kernel.dispatchPlanTasks().ok);
  assert.equal(tasks()[1].state, "pending");
  const operation = () => kernel.status().operations![0];
  const status = () => operation().milestones![0];
  assert.equal(status().round?.state, "failed");
  const bases = status().bases;
  assert.ok(kernel.applyReport({ agentId: directorId, launchNumber: 1 }, { version: 1, kind: "amend-plan", sequence: 3,
    operationId, planVersion: 2, changes: [{ kind: "add-task", task: planTask("fix", [], repository), at: { segment: 1 } }] }).ok);
  assert.ok(kernel.waiveMilestoneGate({ goalId: operation().goalId, gate: "Tests", commits: [first.commit, second.commit] }).ok);
  assert.equal(status().state, "reached");
  assert.ok(kernel.dispatchPlanTasks().ok);
  const fix = tasks()[2];
  const { identity } = startAssignedAgent(kernel, fix.agentId!);
  const commit = "3".repeat(40);
  assert.ok(kernel.reportOutcome(identity, { attemptId: fix.attemptId!, result: "done", summary: "Fixed", commit }).ok);
  assert.ok(kernel.copyCommitFinished(kernel.pendingEffects().find(effect => effect.kind === "copy-commit")!.id, acceptedCopy).ok);
  assert.ok(kernel.dispatchPlanTasks().ok);
  assert.equal(tasks()[1].state, "pending");
  const newRuns = kernel.pendingEffects().filter(effect => effect.kind === "run-command-gate");
  assert.deepEqual(newRuns.map(run => [run.round, run.gate, run.repository, run.commit]), runs.map(run =>
    [2, run.gate, run.repository, run.repository === repository ? commit : run.commit]));
  assert.equal(status().round?.waivers, undefined);
  for (const run of newRuns) assert.ok(kernel.commandGateFinished(run.id, run.commit, { exitCode: 0, tail: "" }).ok);
  assert.equal(status().state, "passed");
  assert.deepEqual(status().bases, bases);
  assert.deepEqual(record.transaction(tx => ({ ok: true, runs: tx.gateRuns(operationId, 1, 1) })).runs.map(run => run.evidence?.result),
    [{ exitCode: 0, tail: "" }, { exitCode: 1, tail: "a failed test" }, { exitCode: 0, tail: "" }]);
});

for (const fails of [false, true]) test(`repository addition during the final round: ${fails ? "failed checkout" : "expanded coverage"}`, t => {
  const repository = "https://github.com/example/client";
  const { kernel, operationId, record, directorId, tasks } = acceptedPlan(t, [{ tasks: [planTask("first")] }],
    [{ kind: "command", name: "Tests", command: "true" }, { kind: "command", name: "Client", command: "true", repository }]);
  const director = record.agent(directorId)!;
  const [chief] = record.agentStatuses();
  assert.ok(kernel.applyReport(director, { version: 1, kind: "amend-plan", sequence: 2, operationId, planVersion: 1,
    changes: [{ kind: "cancel-task", key: "first" }] }).ok);
  assert.ok(kernel.dispatchPlanTasks().ok);
  const runs = () => kernel.pendingEffects().filter(effect => effect.kind === "run-command-gate");
  const add = { version: 1, kind: "add-operation-repository", sequence: 2, operationId, repository: { address: repository, keepLocal: true } } as const;
  assert.ok(kernel.applyReport(chief, add, { source: repository, repository }).ok);
  const fetch = kernel.pendingEffects().find(effect => effect.kind === "fetch-checkout")!;
  const amend = () => kernel.applyReport(director, { version: 1, kind: "amend-plan", sequence: 3, operationId, planVersion: 2,
    changes: [{ kind: "add-task", task: planTask("client", [], repository), at: { segment: 1 } }] });
  assert.equal(amend().ok, false);
  assert.equal(runs().length, 2);
  for (const run of runs()) assert.ok(kernel.commandGateFinished(run.id, run.commit, { exitCode: 0, tail: "" }).ok);
  assert.ok(kernel.dispatchPlanTasks().ok);
  const status = () => kernel.status().operations![0];
  assert.equal(status().state, "verifying");
  assert.equal(status().milestones![0].round?.heads.length, 2);
  const base = "4".repeat(40);
  assert.ok(kernel.checkoutFinished(fetch.id, fails ? { error: "repository-unavailable" } :
    { ...preparedCheckout, repository, gitDir: "/client.git", startCommit: base }).ok);
  const recipients = kernel.pendingEffects().flatMap(effect => effect.kind === "send-message" &&
    effect.message.kind === "operation-notice" && effect.message.text.includes(repository) ? [effect.agentId] : []);
  if (fails) {
    assert.deepEqual(recipients, [chief.agentId, directorId]);
    assert.ok(kernel.dispatchPlanTasks().ok);
    assert.equal(status().state, "delivering");
    assert.equal(status().repositories.length, 2);
    return;
  }
  assert.deepEqual(recipients, [directorId]);
  assert.equal(status().repositories[2].deliveryKind, "local");
  assert.deepEqual(status().milestones![0].bases?.at(-1), { repository, base });
  assert.deepEqual(status().nonApplicableGates, []);
  assert.ok(amend().ok);
  assert.ok(kernel.dispatchPlanTasks().ok);
  const task = tasks()[1];
  assert.equal(record.agent(task.agentId!)!.spec.workspaces?.length, 3);
  const { identity } = startAssignedAgent(kernel, task.agentId!);
  assert.ok(kernel.reportOutcome(identity, { attemptId: task.attemptId!, result: "done", summary: "Checked" }).ok);
  assert.ok(kernel.dispatchPlanTasks().ok);
  assert.deepEqual(runs().map(run => run.repository), ["/source", "/another", repository, repository]);
  assert.ok(runs().every(run => run.round === 2));
});

test("a fix added during a passing round is verified before the next segment", t => {
  const { kernel, operationId, directorId, tasks } = acceptedPlan(t, [
    { milestone: "First", tasks: [planTask("first")] }, { tasks: [planTask("later")] },
  ], [{ kind: "command", name: "Tests", command: "true", repository: "/source" }]);
  const director = { agentId: directorId, launchNumber: 1 };
  const amend = (sequence: number, planVersion: number, changes: Extract<JournalReport, { kind: "amend-plan" }>["changes"]) =>
    kernel.applyReport(director, { version: 1, kind: "amend-plan", sequence, operationId, planVersion, changes });
  assert.ok(amend(2, 1, [{ kind: "cancel-task", key: "first" }]).ok);
  assert.ok(kernel.dispatchPlanTasks().ok);
  const run = kernel.pendingEffects().find(effect => effect.kind === "run-command-gate")!;
  assert.ok(amend(3, 2, [{ kind: "add-task", task: planTask("fix", [], "/source"), at: { segment: 1 } }]).ok);
  assert.ok(kernel.dispatchPlanTasks().ok);
  assert.deepEqual(tasks().map(task => task.state), ["cancelled", "pending", "pending"]);
  assert.ok(kernel.commandGateFinished(run.id, run.commit, { exitCode: 0, tail: "" }).ok);
  assert.ok(kernel.dispatchPlanTasks().ok);
  assert.deepEqual(tasks().map(task => task.state), ["cancelled", "pending", "assigned"]);
  const [operation] = kernel.status().operations!;
  assert.equal(operation.state, "verifying");
  assert.equal(operation.milestones![0].state, "reached");
  assert.equal(operation.milestones![0].round?.state, "passed");
  const fix = tasks()[2];
  const { identity } = startAssignedAgent(kernel, fix.agentId!);
  const commit = "3".repeat(40);
  assert.ok(kernel.reportOutcome(identity, { attemptId: fix.attemptId!, result: "done", summary: "Fixed", commit }).ok);
  const copy = kernel.pendingEffects().find(effect => effect.kind === "copy-commit")!;
  assert.ok(kernel.copyCommitFinished(copy.id, acceptedCopy).ok);
  assert.ok(kernel.dispatchPlanTasks().ok);
  assert.equal(tasks()[1].state, "pending");
  const rerun = kernel.pendingEffects().find(effect => effect.kind === "run-command-gate")!;
  assert.equal(rerun.round, 2);
  assert.equal(rerun.commit, commit);
  assert.ok(kernel.commandGateFinished(rerun.id, commit, { exitCode: 0, tail: "" }).ok);
  const [first, later] = kernel.status().operations![0].milestones!;
  assert.equal(first.state, "passed");
  assert.equal(later.state, "pending");
  assert.deepEqual(first.bases, operation.milestones![0].bases);
});

for (const repeatWithoutFix of [true, false]) test(repeatWithoutFix
  ? "the Director can repeat only failed Gates once the round has ended and no fix is open"
  : "a fix Task without a new commit repeats only failed Gates", t => {
  const { kernel, record, operationId, directorId, tasks } = acceptedPlan(t, [{ tasks: [planTask("unused")] }], [
    { kind: "command", name: "Tests", command: "true" }, { kind: "command", name: "Lint", command: "true" },
    { kind: "command", name: "Style", command: "false" },
  ]);
  const director = { agentId: directorId, launchNumber: 1 };
  const repeat = { version: 1, kind: "repeat-failed-gates", sequence: 2, operationId, note: "Check for a flaky test" } as const;
  assert.equal(kernel.applyReport(director, repeat).ok, false);
  const amend = (sequence: number, planVersion: number, changes: Extract<JournalReport, { kind: "amend-plan" }>["changes"]) =>
    kernel.applyReport(director, { version: 1, kind: "amend-plan", sequence, operationId, planVersion, changes });
  assert.ok(amend(2, 1, [{ kind: "cancel-task", key: "unused" }]).ok);
  assert.ok(kernel.dispatchPlanTasks().ok);
  assert.equal(kernel.applyReport(director, { ...repeat, sequence: 3 }).ok, false);
  const runs = () => kernel.pendingEffects().filter(effect => effect.kind === "run-command-gate");
  for (const run of runs()) assert.ok(kernel.commandGateFinished(run.id, run.commit, {
    exitCode: run.gate === "Style" || (run.gate === "Tests" && run.repository === "/source") ? 1 : 0, tail: "",
  }).ok);
  const [{ goalId, milestones }] = kernel.status().operations!;
  assert.ok(kernel.waiveMilestoneGate({ goalId, gate: "Style", commits: milestones![0].round!.heads.map(head => head.commit) }).ok);
  assert.ok(amend(3, 2, [{ kind: "add-task", task: planTask("fix"), at: { segment: 1 } }]).ok);
  assert.equal(tasks()[1].state, "pending");
  assert.equal(kernel.applyReport(director, { ...repeat, sequence: 4 }).ok, false);
  if (repeatWithoutFix) {
    assert.ok(amend(4, 3, [{ kind: "cancel-task", key: "fix" }]).ok);
    assert.ok(kernel.dispatchPlanTasks().ok);
    assert.deepEqual(runs(), []);
    assert.ok(kernel.applyReport(director, { ...repeat, sequence: 5 }).ok);
    assert.ok(kernel.applyReport(director, { ...repeat, sequence: 5 }).ok);
    assert.equal(record.transaction(tx => ({ ok: true, round: tx.latestGateRound(operationId, 1) })).round?.directorNote, repeat.note);
  } else {
    assert.ok(kernel.dispatchPlanTasks().ok);
    const fix = tasks()[1];
    const { identity } = startAssignedAgent(kernel, fix.agentId!);
    assert.ok(kernel.reportOutcome(identity, { attemptId: fix.attemptId!, result: "done", summary: "Checked for a flaky test" }).ok);
    assert.ok(kernel.dispatchPlanTasks().ok);
  }
  assert.deepEqual(runs().map(run => [run.round, run.gate, run.repository]), [[2, "Tests", "/source"], [2, "Tests", "/another"]]);
  for (const run of runs()) assert.ok(kernel.commandGateFinished(run.id, run.commit, { exitCode: 0, tail: "" }).ok);
  const [operation] = kernel.status().operations!;
  assert.equal(operation.state, "delivering");
  assert.equal(operation.milestones![0].round?.number, 2);
  assert.deepEqual(operation.milestones![0].round?.carriedPasses, ["Lint"]);
  assert.deepEqual(operation.milestones![0].round?.waivers?.map(waiver => waiver.gate), ["Style"]);
  assert.equal(kernel.applyReport(director, { ...repeat, sequence: 6 }).ok, false);
});

for (const lastRoundPasses of [false, true]) test(lastRoundPasses
  ? "the last passing round stops for an open fix Task"
  : "the second failed round stops until the user raises the Limit", t => {
  const { kernel, record, settings, operationId, directorId, tasks } = acceptedPlan(t, [
    { milestone: "First", tasks: [planTask("first")] }, { tasks: [planTask("later")] },
  ], [{ kind: "command", name: "Tests", command: "true", repository: "/source" }]);
  const director = { agentId: directorId, launchNumber: 1 };
  const amend = (sequence: number, planVersion: number, changes: Extract<JournalReport, { kind: "amend-plan" }>["changes"]) =>
    kernel.applyReport(director, { version: 1, kind: "amend-plan", sequence, operationId, planVersion, changes });
  const repeat = (sequence: number) => kernel.applyReport(director, { version: 1, kind: "repeat-failed-gates", sequence, operationId });
  const finish = (number: number, exitCode: number) => {
    const run = kernel.pendingEffects().find(effect => effect.kind === "run-command-gate")!;
    assert.equal(run.round, number);
    assert.ok(kernel.commandGateFinished(run.id, run.commit, { exitCode, tail: "" }).ok);
  };
  const operation = () => kernel.status().operations![0];
  const first = () => operation().milestones![0];
  const fix = { kind: "add-task", task: planTask("fix"), at: { segment: 1 } } as const;
  assert.ok(amend(2, 1, [{ kind: "cancel-task", key: "first" }]).ok);
  assert.ok(kernel.dispatchPlanTasks().ok);
  finish(1, 1);
  assert.ok(repeat(3).ok);
  if (lastRoundPasses) assert.ok(amend(4, 2, [fix]).ok);
  finish(2, lastRoundPasses ? 0 : 1);
  assert.equal(first().round?.number, 2);
  assert.equal(first().reviewCycleStop?.cause, lastRoundPasses ? "open-tasks" : "failed-round");
  const chiefId = kernel.status().agents.find(agent => agent.roleKind === "chief")!.agentId;
  assert.deepEqual(kernel.pendingEffects().flatMap(effect => effect.kind === "send-message" && effect.message.kind === "operation-notice" &&
    effect.message.text.includes("review-cycle Limit") ? [effect.agentId] : []).sort(), [chiefId, directorId].sort());
  if (!lastRoundPasses) {
    assert.equal(repeat(4).ok, false);
    assert.ok(amend(4, 2, [fix]).ok);
  }
  assert.ok(amend(5, 3, [{ kind: "cancel-task", key: "fix" },
    { ...fix, task: planTask("fix-a") }, { ...fix, task: planTask("fix-b", ["fix-a"]) }]).ok);
  assert.ok(kernel.dispatchPlanTasks().ok);
  assert.deepEqual(tasks().map(task => task.state), ["cancelled", "pending", "cancelled", "pending", "pending"]);
  assert.equal(first().round?.number, 2);
  assert.equal(operation().milestones![1].round, undefined);
  const commits = first().round!.heads.map(head => head.commit).reverse();
  const raise = { goalId: operation().goalId, cycles: 3, commits };
  const restarted = createKernel(record, settings);
  passStartupProbe(restarted);
  for (const [input, reason] of [[{ ...raise, commits: commits.slice(1) }, "commit-required"],
    [{ ...raise, commits: [commits[0], commits[0]] }, "commit-mismatch"],
    [{ ...raise, cycles: 1 }, "limit-not-increased"], [{ ...raise, cycles: 2 }, "limit-not-increased"]] as const) {
    assert.deepEqual(restarted.raiseLimit(input), { ok: false, reason });
  }
  assert.equal(first().reviewCycleStop?.limit, 2);
  assert.ok(restarted.raiseLimit(raise).ok);
  assert.deepEqual(restarted.raiseLimit(raise), { ok: false, reason: "milestone-not-stopped" });
  assert.ok(restarted.dispatchPlanTasks().ok);
  const assigned = tasks().find(task => task.planTask!.key === "fix-a")!;
  assert.equal(assigned.state, "assigned");
  assert.equal(tasks()[1].state, "pending");
  assert.ok(restarted.pendingEffects().some(effect => effect.kind === "send-message" && effect.agentId === directorId &&
    effect.message.kind === "operation-notice" && effect.message.text.includes("raised the review-cycle Limit from 2 to 3")));
  assert.ok(amend(6, 4, [{ kind: "cancel-task", key: "fix-b" }]).ok);
  const { identity } = startAssignedAgent(restarted, assigned.agentId!);
  assert.ok(restarted.reportOutcome(identity, { attemptId: assigned.attemptId!, result: "done", summary: "Checked" }).ok);
  assert.ok(restarted.dispatchPlanTasks().ok);
  assert.equal(first().round?.number, 3);
  if (!lastRoundPasses) finish(3, 0);
  assert.equal(first().state, "passed");
  assert.equal(operation().milestones![1].round, undefined);
  assert.ok(amend(7, 5, [{ kind: "cancel-task", key: "later" }]).ok);
  assert.ok(restarted.dispatchPlanTasks().ok);
  assert.equal(operation().milestones![1].round?.number, 1);
});

for (const withVerdict of [true, false]) test(`two waivers pass a stopped Milestone (${withVerdict ? "rejected verdict" : "missing verdict"})`, t => {
  const { kernel, record, operationId, directorId, tasks } = acceptedPlan(t, [
    { milestone: "First", tasks: [planTask("first")] }, { tasks: [planTask("later")] },
  ], [{ kind: "command", name: "Tests", command: "false" }, { kind: "command", name: "Lint", command: "true" },
    { kind: "verdict", name: "Review", role: "engineer", instructions: "Review" }], undefined, undefined, undefined, 1);
  const director = { agentId: directorId, launchNumber: 1 };
  assert.ok(kernel.applyReport(director, { version: 1, kind: "amend-plan", sequence: 2, operationId, planVersion: 1,
    changes: [{ kind: "cancel-task", key: "first" }] }).ok);
  assert.ok(kernel.dispatchPlanTasks().ok);
  const operation = () => kernel.status().operations![0];
  const milestone = () => operation().milestones![0];
  const commits = milestone().round!.heads.map(head => head.commit).reverse();
  const input = { goalId: operation().goalId, gate: "Tests", commits };
  const snapshot = () => ({ status: kernel.status(), events: record.events(), effects: kernel.pendingEffects() });
  const rejects = (reason: string, command: typeof input = input) => {
    const before = snapshot();
    assert.deepEqual(kernel.waiveMilestoneGate(command), { ok: false, reason });
    assert.deepEqual(snapshot(), before);
  };
  rejects("gate-round-running");
  for (const run of kernel.pendingEffects().filter(effect => effect.kind === "run-command-gate")) {
    assert.ok(kernel.commandGateFinished(run.id, run.commit, { exitCode: run.gate === "Tests" && run.repository === "/source" ? 1 : 0, tail: "" }).ok);
  }
  const review = kernel.status().tasks.find(task => task.role === "engineer" && task.state === "assigned")!;
  const { identity } = startAssignedAgent(kernel, review.agentId!);
  if (withVerdict) {
    assert.ok(kernel.applyReport(identity, { version: 1, kind: "report-verdict", sequence: 1, attemptId: review.attemptId!,
      decision: "reject", findings: "Needs a fix" }).ok);
  } else {
    assert.ok(kernel.reportOutcome(identity, { attemptId: review.attemptId!, result: "blocked", summary: "Could not review" }).ok);
  }
  assert.equal(milestone().reviewCycleStop?.cause, "failed-round");
  rejects("commit-required", { ...input, commits: commits.slice(1) });
  rejects("commit-mismatch", { ...input, commits: [commits[0], commits[0]] });
  rejects("unknown-gate", { ...input, gate: "Unknown" });
  rejects("gate-not-failed", { ...input, gate: "Lint" });
  assert.ok(kernel.waiveMilestoneGate(input).ok);
  rejects("gate-already-waived");
  assert.equal(milestone().state, "reached");
  assert.deepEqual(milestone().round?.waivers?.map(({ gate, author }) => ({ gate, author })), [{ gate: "Tests", author: "user" }]);
  assert.ok(kernel.dispatchPlanTasks().ok);
  assert.equal(tasks()[1].state, "pending");
  if (!withVerdict) {
    assert.ok(kernel.applyReport(director, { version: 1, kind: "amend-plan", sequence: 3, operationId, planVersion: 2,
      changes: [{ kind: "add-task", task: planTask("fix"), at: { segment: 1 } }] }).ok);
  }
  assert.ok(kernel.waiveMilestoneGate({ ...input, gate: "Review" }).ok);
  if (!withVerdict) {
    assert.equal(milestone().state, "reached");
    assert.equal(milestone().reviewCycleStop?.cause, "open-tasks");
    assert.ok(kernel.dispatchPlanTasks().ok);
    assert.equal(tasks()[2].state, "pending");
    assert.ok(kernel.applyReport(director, { version: 1, kind: "amend-plan", sequence: 4, operationId, planVersion: 3,
      changes: [{ kind: "cancel-task", key: "fix" }] }).ok);
    assert.ok(kernel.dispatchPlanTasks().ok);
  }
  assert.equal(milestone().state, "passed");
  assert.equal(milestone().reviewCycleStop, undefined);
  assert.ok(kernel.pendingEffects().some(effect => effect.kind === "send-message" && effect.agentId === directorId &&
    effect.message.kind === "operation-notice" && effect.message.text.includes("Milestone") && effect.message.text.includes("passed")));
  assert.ok(kernel.dispatchPlanTasks().ok);
  assert.equal(tasks()[1].state, "ready");
});

test("a command pass cannot satisfy a verdict Gate", t => {
  const { kernel, operationId, directorId } = acceptedPlan(t, [{ tasks: [planTask("first")] }], [
    { kind: "command", name: "Tests", command: "true", repository: "/source" },
    { kind: "verdict", name: "Review", role: "engineer", instructions: "Review the changes" },
  ]);
  assert.ok(kernel.applyReport({ agentId: directorId, launchNumber: 1 }, { version: 1, kind: "amend-plan", sequence: 2,
    operationId, planVersion: 1, changes: [{ kind: "cancel-task", key: "first" }] }).ok);
  assert.ok(kernel.dispatchPlanTasks().ok);
  const run = kernel.pendingEffects().find(effect => effect.kind === "run-command-gate")!;
  const [outside, review] = kernel.status().tasks.filter(task => task.role === "engineer");
  assert.equal(outside.state, "cancelled");
  assert.equal(review?.state, "assigned");
  assert.ok(kernel.commandGateFinished(run.id, run.commit, { exitCode: 0, tail: "" }).ok);
  const [operation] = kernel.status().operations!;
  assert.equal(operation.state, "verifying");
  assert.deepEqual(operation.milestones![0].round?.waitingForVerdicts, ["Review"]);
  const { identity } = startAssignedAgent(kernel, review.agentId!);
  const attemptId = review.attemptId!;
  const report = { version: 1, kind: "report-verdict", sequence: 1, attemptId, decision: "accept", findings: "Both repositories look good" } as const;
  assert.equal(kernel.reportOutcome(identity, { attemptId, result: "done", summary: "Reviewed" }).ok, false);
  const withCommit = { ...report, commit: "3".repeat(40) };
  assert.equal(kernel.applyReport(identity, withCommit).ok, false);
  assert.equal(kernel.applyReport({ agentId: directorId, launchNumber: 1 }, report).ok, false);
  for (const change of [{ kind: "cancel-task" }, { kind: "update-task", role: "planner", instructions: "Skip review" }] as const) {
    assert.equal(kernel.applyReport({ agentId: directorId, launchNumber: 1 }, { version: 1, kind: "amend-plan", sequence: 3,
      operationId, planVersion: 2, changes: [{ ...change, key: review.id }] }).ok, false);
  }
  assert.ok(kernel.applyReport(identity, report).ok);
  assert.ok(kernel.applyReport(identity, report).ok);
  assert.equal(kernel.status().operations![0].milestones![0].round?.state, "passed");
});

function startAssignedAgent(kernel: ReturnType<typeof createKernel>, agentId: string, launchNumber = 1) {
  const identity = { agentId, launchNumber };
  for (const effect of kernel.pendingEffects()) {
    if (effect.kind === "create-workspace" && effect.agentId === agentId) {
      assert.ok(kernel.workspaceCreated(effect.id, { path: effect.path, gitDir: effect.gitDir, branch: effect.branch }).ok);
    }
  }
  const token = kernel.pendingEffects().find(effect => effect.kind === "model-token" && effect.targets.some(target => target.agentId === agentId))!;
  assert.ok(kernel.modelTokenFinished(token.id, { expires: 600_000 }).ok);
  const pending = kernel.pendingEffects();
  const block = pending.find(effect => effect.kind === "create-block" && effect.agentId === agentId)!;
  assert.ok(kernel.blockCreated(block.id, `block-${launchNumber}`).ok);
  assert.ok(kernel.hello(identity).ok);
  const message = pending.find(effect => effect.kind === "send-message" && effect.agentId === agentId && effect.message.kind === "task-message")!;
  assert.ok(kernel.messageSent(identity, message.id).ok);
  assert.ok(kernel.acknowledgeMessage(identity, message.id).ok);
  return { identity, messageId: message.id };
}

test("a queued verdict gets all Workspaces but examines only the round's original heads", t => {
  const { kernel, operationId, record, directorId } = acceptedPlan(t, [{ tasks: [planTask("unused")] }],
    ["Review", "QA"].map(name => ({ kind: "verdict", name, role: "engineer", instructions: "Inspect the changes" })));
  assert.ok(kernel.applyReport(record.agent(directorId)!, { version: 1, kind: "amend-plan", sequence: 2,
    operationId, planVersion: 1, changes: [{ kind: "cancel-task", key: "unused" }] }).ok);
  assert.ok(kernel.dispatchPlanTasks().ok);
  const round = () => kernel.status().operations![0].milestones![0].round!;
  const [first, second] = round().verdicts!;
  const original = record.attempt(record.task(first.taskId)!.attemptId!)!;
  const { identity } = startAssignedAgent(kernel, original.agentId);
  const repository = "/extra";
  assert.ok(kernel.applyReport(record.agentStatuses()[0], { version: 1, kind: "add-operation-repository", sequence: 2,
    operationId, repository: { address: repository } }, { repository, source: repository }).ok);
  const fetch = kernel.pendingEffects().find(effect => effect.kind === "fetch-checkout")!;
  assert.ok(kernel.checkoutFinished(fetch.id, { ...preparedCheckout, repository, gitDir: "/extra.git" }).ok);
  assert.equal(record.agent(original.agentId)!.spec.workspaces?.length, 2);
  assert.ok(kernel.applyReport(identity, { version: 1, kind: "report-verdict", sequence: 1,
    attemptId: original.id, decision: "accept", findings: "Reviewed" }).ok);
  assert.ok(kernel.dispatchPlanTasks().ok);
  const queued = record.task(second.taskId)!;
  assert.equal(round().heads.length, 2);
  assert.ok(!queued.instructions.includes(repository));
  assert.equal(record.agent(record.attempt(queued.attemptId!)!.agentId)!.spec.workspaces?.length, 3);
});

test("a verdict Task gets complete maximum-size Gate instructions and Goal request", t => {
  const instructions = "x".repeat(64 * 1024);
  const request = "q".repeat(maxFrameBytes / 2 - 2);
  const { kernel, operationId, directorId } = acceptedPlan(t, [{ tasks: [planTask("unused")] }],
    [{ kind: "verdict", name: "QA", role: "engineer", instructions }], undefined, undefined, request);
  assert.ok(kernel.applyReport({ agentId: directorId, launchNumber: 1 }, { version: 1, kind: "amend-plan", sequence: 2,
    operationId, planVersion: 1, changes: [{ kind: "cancel-task", key: "unused" }] }).ok);
  assert.ok(kernel.dispatchPlanTasks().ok);
  const { verdicts } = kernel.status().operations![0].milestones![0].round!;
  const delivery = kernel.pendingEffects().find(effect => effect.kind === "send-message" && effect.message.kind === "task-message" &&
    effect.message.taskId === verdicts![0].taskId);
  assert.ok(delivery?.kind === "send-message" && delivery.message.kind === "task-message");
  assert.ok(Buffer.byteLength(encode(delivery.message)) - 1 <= maxFrameBytes);
  assert.ok(delivery.attachment && delivery.message.instructions.includes(delivery.attachment.name));
  assert.ok(delivery.attachment.text.includes(`Gate instructions:\n${instructions}\n\n`));
  assert.ok(delivery.attachment.text.includes(`\n${request}\n\n`));
  assert.ok(delivery.attachment.text.includes(`"/source": ${preparedCheckout.startCommit}..${preparedCheckout.startCommit}`));
  assert.ok(delivery.attachment.text.includes(`"/another": ${"2".repeat(40)}..${"2".repeat(40)}`));
});

for (const recover of ["repeat", "fix"] as const) test(`a blocked QA Gate records its exact heads and recovers through a ${recover}`, t => {
  const { kernel, record, operationId, directorId, tasks } = acceptedPlan(t, [{ tasks: [planTask("unused")] }], [
    { kind: "verdict", name: "QA", role: "engineer", instructions: "Test the changes" },
    { kind: "command", name: "Tests", command: "true", repository: "/source" },
    ...(recover === "repeat" ? [{ kind: "verdict" as const, name: "Review", role: "planner", instructions: "Review both ranges" }] : []),
  ]);
  const director = { agentId: directorId, launchNumber: 1 };
  const round = () => kernel.status().operations![0].milestones![0].round!;
  const qa = () => kernel.status().tasks.find(task => task.id === round().verdicts![0].taskId)!;
  const dispatch = () => assert.ok(kernel.dispatchPlanTasks().ok);
  const passCommand = () => {
    const run = kernel.pendingEffects().find(effect => effect.kind === "run-command-gate")!;
    assert.ok(kernel.commandGateFinished(run.id, run.commit, { exitCode: 0, tail: "" }).ok);
  };
  assert.ok(kernel.applyReport(director, { version: 1, kind: "amend-plan", sequence: 2, operationId, planVersion: 1,
    changes: [{ kind: "cancel-task", key: "unused" }] }).ok);
  dispatch();
  const { identity, messageId } = startAssignedAgent(kernel, qa().agentId!);
  const request = { version: 1, kind: "repeat-failed-gates", sequence: 3, operationId, note: "Check with the local test runner" } as const;
  const initialAttempt = qa().attemptId!;
  assert.ok(kernel.reportOutcome(identity, { attemptId: initialAttempt, result: "blocked", summary: "Runner unavailable" }).ok);
  assert.equal(qa().state, "failed");
  assert.equal(round().state, "running");
  assert.equal(kernel.applyReport(director, request).ok, false);
  passCommand();
  if (recover === "repeat") {
    assert.equal(round().state, "running");
    const review = kernel.status().tasks.find(task => task.id === round().verdicts![1].taskId)!;
    assert.equal(review.state, "assigned");
    const reviewer = startAssignedAgent(kernel, review.agentId!).identity;
    assert.ok(kernel.applyReport(reviewer, { version: 1, kind: "report-verdict", sequence: 1, attemptId: review.attemptId!,
      decision: "accept", findings: "Both ranges look good" }).ok);
  }
  assert.equal(round().state, "failed");
  const heads = round().heads;
  assert.deepEqual(heads, [{ repository: "/source", commit: preparedCheckout.startCommit }, { repository: "/another", commit: "2".repeat(40) }]);
  const report = kernel.pendingEffects().find(effect => effect.kind === "send-message" && effect.agentId === directorId &&
    effect.message.kind === "operation-notice" && effect.message.text.startsWith("Gate verification failed"));
  assert.ok(report?.kind === "send-message");
  assert.match(report.attachments![0].text, /Verdict Gate "QA": failed\nBlocked: Runner unavailable/);
  if (recover === "repeat") assert.match(report.attachments![0].text, /Verdict Gate "Review": accept\nBoth ranges look good/);
  assert.ok(kernel.applyReport(identity, { version: 1, kind: "agent-settled", sequence: 1, ...identity, lastMessageId: messageId, error: false }).ok);
  assert.ok(kernel.requestIdleStops().ok);
  assert.ok(kernel.stopBlockClosed(identity).ok);
  assert.ok(kernel.stopDisconnected(identity).ok);
  if (recover === "repeat") {
    assert.ok(kernel.applyReport(director, request).ok);
  } else {
    assert.ok(kernel.applyReport(director, { version: 1, kind: "amend-plan", sequence: 3, operationId, planVersion: 2,
      changes: [{ kind: "add-task", task: planTask("fix", [], "/another"), at: { segment: 1 } }] }).ok);
  }
  dispatch();
  const moves = kernel.pendingEffects().filter(effect => effect.kind === "move-workspace");
  assert.deepEqual(moves.map(({ agentId, repository, commit }) => ({ agentId, repository, commit })),
    heads.map(head => ({ agentId: identity.agentId, ...head })));
  for (const move of moves) assert.ok(kernel.workspaceMoved(move.id, { moved: true }).ok);
  dispatch();
  if (recover === "repeat") {
    assert.equal(qa().agentId, identity.agentId);
    assert.deepEqual(round().carriedPasses, ["Tests", "Review"]);
    assert.deepEqual(round().verdicts?.map(({ gate }) => gate), ["QA"]);
    const brief = kernel.pendingEffects().find(effect => effect.kind === "send-message" && effect.message.kind === "task-message" &&
      effect.message.attemptId === qa().attemptId);
    assert.ok(brief?.kind === "send-message" && brief.message.kind === "task-message");
    assert.match(brief.message.instructions, /Director's note:\nCheck with the local test runner/);
  } else {
    const fix = tasks().find(task => task.planTask!.key === "fix")!;
    assert.equal(fix.agentId, identity.agentId);
    const resumed = startAssignedAgent(kernel, fix.agentId!, 2).identity;
    assert.equal(kernel.applyReport(resumed, { version: 1, kind: "report-verdict", sequence: 2, attemptId: fix.attemptId!,
      decision: "accept", findings: "Wrong Task" }).ok, false);
    const commit = "3".repeat(40);
    assert.ok(kernel.reportOutcome(resumed, { attemptId: fix.attemptId!, result: "done", summary: "Restored runner", commit }).ok);
    const copy = kernel.pendingEffects().find(effect => effect.kind === "copy-commit")!;
    assert.ok(kernel.copyCommitFinished(copy.id, acceptedCopy).ok);
    dispatch();
    assert.notEqual(qa().agentId, identity.agentId);
    const workspaces = kernel.pendingEffects().filter(effect => effect.kind === "create-workspace").filter(effect => effect.agentId === qa().agentId);
    assert.deepEqual(workspaces.map(workspace => ({ repository: workspace.repository, commit: workspace.commit })),
      [heads[0], { repository: "/another", commit }]);
    passCommand();
  }
  const reviewer = record.agent(qa().agentId!)!;
  assert.ok(kernel.applyReport(reviewer, { version: 1, kind: "report-verdict", sequence: 2, attemptId: qa().attemptId!,
    decision: "accept", findings: "QA ran successfully on both repositories" }).ok);
  assert.notEqual(qa().attemptId, initialAttempt);
  assert.equal(round().number, 2);
  assert.equal(round().state, "passed");
  assert.deepEqual(record.transaction(tx => ({ ok: true, verdicts: tx.verdictTasks(operationId, 1, 1) })).verdicts[0].evidence?.result,
    { reason: "Blocked: Runner unavailable" });
});

for (const restart of [false, true]) test(`a verdict attempt interrupted by ${restart ? "restart" : "settling without reporting"} fails its Gate`, t => {
  const { kernel, directorId, operationId } = acceptedPlan(t, [{ tasks: [planTask("unused")] }],
    [{ kind: "verdict", name: "QA", role: "engineer", instructions: "Test the changes" }]);
  assert.ok(kernel.applyReport({ agentId: directorId, launchNumber: 1 }, { version: 1, kind: "amend-plan", sequence: 2,
    operationId, planVersion: 1, changes: [{ kind: "cancel-task", key: "unused" }] }).ok);
  assert.ok(kernel.dispatchPlanTasks().ok);
  const round = () => kernel.status().operations![0].milestones![0].round!;
  const qa = kernel.status().tasks.find(task => task.id === round().verdicts![0].taskId)!;
  const { identity, messageId } = startAssignedAgent(kernel, qa.agentId!);
  if (restart) assert.ok(kernel.recoverAgents().ok);
  else assert.ok(kernel.applyReport(identity, { version: 1, kind: "agent-settled", sequence: 1, ...identity, lastMessageId: messageId, error: false }).ok);
  assert.equal(round().state, "failed");
  assert.equal(round().verdicts![0].result, "failed");
  assert.equal(kernel.status().tasks.find(task => task.id === qa.id)?.failureReason, restart ? "kernel-restart" : "stopped-without-report");
});

for (const refused of [false, true]) test(`Plan dispatch ${refused ? "keeps a refused Workspace and launches another Agent" : "reuses a stopped Agent only after all Workspaces move"}`, t => {
  const { kernel, record, tasks, notices } = acceptedPlan(t, [{ milestone: "First", tasks: [planTask("first", [], "/source")] },
    { tasks: [planTask("second", ["first"], "/another")] }]);
  assert.ok(kernel.dispatchPlanTasks().ok);
  const [first, second] = tasks();
  assert.equal(first.state, "assigned");
  assert.equal(second.state, "pending");
  const { identity, messageId } = startAssignedAgent(kernel, first.agentId!);
  const spec = record.agent(identity.agentId)!.spec;
  assert.ok(kernel.reportOutcome(identity, { attemptId: first.attemptId!, result: "done", summary: "Done" }).ok);
  assert.ok(kernel.dispatchPlanTasks().ok);
  assert.equal(tasks()[1].attemptId, null);
  assert.equal(kernel.pendingEffects().some(effect => effect.kind === "move-workspace"), false);
  assert.ok(kernel.applyReport(identity, { version: 1, kind: "agent-settled", sequence: 1, ...identity, lastMessageId: messageId, error: false }).ok);
  assert.ok(kernel.requestIdleStops().ok);
  assert.ok(kernel.stopBlockClosed(identity).ok);
  assert.ok(kernel.dispatchPlanTasks().ok);
  assert.equal(kernel.pendingEffects().some(effect => effect.kind === "move-workspace"), false);
  assert.ok(kernel.stopDisconnected(identity).ok);
  assert.ok(kernel.dispatchPlanTasks().ok);
  assert.ok(kernel.dispatchPlanTasks().ok);
  const moves = kernel.pendingEffects().filter(effect => effect.kind === "move-workspace");
  assert.deepEqual(moves.map(({ repository, agentId, commit }) => [repository, agentId, commit]), [
    ["/source", identity.agentId, preparedCheckout.startCommit], ["/another", identity.agentId, "2".repeat(40)],
  ]);
  const result = refused ? { moved: false as const, changes: ["?? untracked.txt"] } : { moved: true as const };
  assert.ok(kernel.workspaceMoved(moves[0].id, result).ok);
  assert.ok(kernel.workspaceMoved(moves[0].id, result).ok);
  assert.ok(kernel.dispatchPlanTasks().ok);
  assert.equal(tasks()[1].attemptId, null);
  assert.ok(kernel.workspaceMoved(moves[1].id, { moved: true }).ok);
  assert.ok(kernel.dispatchPlanTasks().ok);
  const next = tasks()[1];
  assert.equal(next.state, "assigned");
  assert.equal(next.agentId === identity.agentId, !refused);
  const nextAgent = record.agent(next.agentId!)!;
  assert.equal(nextAgent.launchNumber, refused ? 1 : 2);
  assert.equal(nextAgent.spec.sessionId === spec.sessionId, !refused);
  const delivery = kernel.pendingEffects().find(effect => effect.kind === "send-message" && effect.agentId === next.agentId);
  assert.ok(delivery?.kind === "send-message" && delivery.message.kind === "task-message");
  assert.match(delivery.message.instructions, /Repository this Task changes: "\/another"/);
  assert.equal(delivery.message.workspace, `/workspaces/another/${next.agentId}`);
  assert.deepEqual(kernel.status().keptWorkspaces, refused ? [{ agentId: identity.agentId, path: moves[0].path, branch: moves[0].branch,
    changes: ["?? untracked.txt"] }] : []);
  assert.deepEqual(notices(), ['Milestone "First": all Tasks done; passed.']);
});

test("an amendment supersedes preparation for a Task without losing an unfinished Workspace move", t => {
  const { kernel, operationId, directorId, tasks } = acceptedPlan(t, [{ tasks: [planTask("first"), planTask("next"), planTask("other")] }]);
  assert.ok(kernel.dispatchPlanTasks().ok);
  const [first] = tasks();
  const { identity, messageId } = startAssignedAgent(kernel, first.agentId!);
  assert.ok(kernel.reportOutcome(identity, { attemptId: first.attemptId!, result: "done", summary: "Done" }).ok);
  assert.ok(kernel.applyReport(identity, { version: 1, kind: "agent-settled", sequence: 1, ...identity, lastMessageId: messageId, error: false }).ok);
  assert.ok(kernel.requestIdleStops().ok);
  assert.ok(kernel.stopBlockClosed(identity).ok);
  assert.ok(kernel.stopDisconnected(identity).ok);
  assert.ok(kernel.dispatchPlanTasks().ok);
  const moves = kernel.pendingEffects().filter(effect => effect.kind === "move-workspace");
  assert.equal(moves.length, 2);
  assert.equal(moves[0].taskId, tasks()[1].id);
  assert.ok(kernel.applyReport({ agentId: directorId, launchNumber: 1 }, { version: 1, kind: "amend-plan", sequence: 2,
    operationId, planVersion: 1, changes: [{ kind: "cancel-task", key: "next" }] }).ok);
  for (const move of moves) {
    assert.ok(kernel.dispatchPlanTasks().ok);
    assert.equal(tasks()[2].attemptId, null);
    assert.ok(kernel.workspaceMoved(move.id, { moved: true }).ok);
  }
  assert.ok(kernel.dispatchPlanTasks().ok);
  const replacement = kernel.pendingEffects().filter(effect => effect.kind === "move-workspace");
  assert.equal(replacement.length, 2);
  for (const move of replacement) {
    assert.equal(move.taskId, tasks()[2].id);
    assert.ok(kernel.workspaceMoved(move.id, { moved: true }).ok);
  }
  assert.ok(kernel.dispatchPlanTasks().ok);
  assert.deepEqual(tasks().map(task => task.state), ["done", "cancelled", "assigned"]);
  assert.equal(tasks()[2].agentId, identity.agentId);
});

for (const runError of [false, true]) test(`an amended Task uses a different Agent after ${runError ? "a run error" : "a Role change"}`, t => {
  const { kernel, record, operationId, directorId, tasks } = acceptedPlan(t, [{ tasks: [planTask("work")] }]);
  assert.ok(kernel.dispatchPlanTasks().ok);
  const [first] = tasks();
  const { identity, messageId } = startAssignedAgent(kernel, first.agentId!);
  if (!runError) assert.ok(kernel.reportOutcome(identity, { attemptId: first.attemptId!, result: "failed", summary: "Failed" }).ok);
  assert.ok(kernel.applyReport(identity, { version: 1, kind: "agent-settled", sequence: 1, ...identity, lastMessageId: messageId, error: runError }).ok);
  assert.ok(kernel.requestIdleStops().ok);
  assert.ok(kernel.stopBlockClosed(identity).ok);
  assert.ok(kernel.stopDisconnected(identity).ok);
  assert.ok(kernel.applyReport({ agentId: directorId, launchNumber: 1 }, { version: 1, kind: "amend-plan", sequence: 2,
    operationId, planVersion: 1, changes: [{ kind: "update-task", key: "work", role: runError ? "engineer" : "planner" }] }).ok);
  assert.ok(kernel.dispatchPlanTasks().ok);
  const [retry] = tasks();
  assert.equal(retry.state, "assigned");
  assert.notEqual(retry.agentId, first.agentId);
  assert.notEqual(retry.attemptId, first.attemptId);
  assert.equal(record.agent(retry.agentId!)?.role, runError ? "engineer" : "planner");
  assert.equal(record.attempt(first.attemptId!)?.outcome, "failed");
});

test("a recorded copy resumes once, advances only its repository, and releases the next segment", async t => {
  const root = mkdtempSync(testRootPrefix());
  let closeOriginal: (() => void) | undefined;
  t.after(() => { closeOriginal?.(); rmSync(root, { recursive: true }); });
  const path = join(root, "record.sqlite");
  const { source: repository, author: source, first: startCommit, push } = await bareRepository(root);
  const newCommit = await push("Update library");
  const gitDir = join(root, "checkout.git"), kernelDir = join(root, "kernel.git");
  const fetched = await git.fetchCheckout({ source, repository, gitDir });
  assert.ok(!("error" in fetched));
  const { kernel, record, settings, tasks, directorId } = acceptedPlan({ after: close => { closeOriginal = close; } },
    [{ milestone: "First", tasks: [planTask("first", [], "/source")] }, { tasks: [planTask("second", ["first"], "/another")] }], [], path,
    { gitDir, startCommit });
  assert.ok(kernel.dispatchPlanTasks().ok);
  const [first, second] = tasks();
  const { identity } = startAssignedAgent(kernel, first.agentId!);
  assert.ok(kernel.reportOutcome(identity, { attemptId: first.attemptId!, result: "done", summary: "Done", commit: newCommit }).ok);
  const [effect] = kernel.pendingEffects().filter(effect => effect.kind === "copy-commit");
  assert.equal(effect.repository, "/source");
  assert.equal(effect.base, startCommit);
  assert.ok(kernel.dispatchPlanTasks().ok);
  assert.equal(record.task(second.id)?.state, "pending");
  // Stop after Git has copied the commit, before the kernel records acceptance.
  const copied = await git.copyCommit({ ...effect, kernelDir });
  assert.equal(copied.status, "accepted");
  closeOriginal!();
  closeOriginal = undefined;
  const reopened = openRecord(path);
  try {
    const resumed = createKernel(reopened, settings);
    passStartupProbe(resumed);
    assert.deepEqual(resumed.pendingEffects().find(pending => pending.id === effect.id), effect);
    const replayed = await git.copyCommit({ ...effect, kernelDir });
    assert.deepEqual(replayed, copied);
    for (let i = 0; i < 2; i++) assert.ok(resumed.copyCommitFinished(effect.id, replayed).ok);
    const [library, consumer] = resumed.status().tasks.filter(task => task.planTask);
    assert.deepEqual([library.state, library.resultCommit, consumer.resultCommit], ["done", newCommit, "2".repeat(40)]);
    assert.equal(reopened.events().filter(event => event.kind === "outcome-accepted" && event.taskId === first.id).length, 1);
    const notices = resumed.pendingEffects().filter(pending => pending.kind === "send-message" && pending.agentId === directorId && pending.message.kind === "notice");
    assert.equal(notices.length, 1);
    // The second Task may become ready but cannot take the Agent until it stops.
    assert.ok(resumed.dispatchPlanTasks().ok);
    assert.equal(reopened.task(second.id)?.state, "ready");
    assert.equal(reopened.task(second.id)?.attemptId, null);
  } finally { reopened.close(); }
});

test("a rejected Plan commit holds independent work and the same Agent can amend it", t => {
  const { kernel, record, operationId, directorId, tasks, notices } = acceptedPlan(t, [{ tasks: [planTask("first", [], "/source"), planTask("independent")] }]);
  assert.ok(kernel.dispatchPlanTasks().ok);
  const [first] = tasks();
  const { identity, messageId } = startAssignedAgent(kernel, first.agentId!);
  const conversation = record.agent(identity.agentId)!.spec.sessionId;
  assert.ok(kernel.reportOutcome(identity, { attemptId: first.attemptId!, result: "done", summary: "Done", commit: "3".repeat(40) }).ok);
  const [effect] = kernel.pendingEffects().filter(effect => effect.kind === "copy-commit");
  assert.ok(kernel.copyCommitFinished(effect.id, { status: "accepted", commits: [
    { author: gitIdentity, committer: gitIdentity, message: `Update library (${operationId})` },
  ] }).ok);
  assert.ok(kernel.dispatchPlanTasks().ok);
  const [rejected, independent] = tasks();
  assert.equal(rejected.outcome, "invalid-commit-message");
  assert.equal(rejected.resultCommit, preparedCheckout.startCommit);
  assert.equal(independent.state, "pending");
  assert.deepEqual(notices(), [`Plan Task "first": Commit ${effect.commit} rejected: invalid-commit-message.`]);
  const changes = [{ kind: "update-task" as const, key: "first", instructions: "Remove the internal reference from the commit message" }];
  assert.ok(kernel.applyReport({ agentId: directorId, launchNumber: 1 }, { version: 1, kind: "amend-plan", sequence: 2,
    operationId, planVersion: 1, changes }).ok);
  assert.ok(kernel.dispatchPlanTasks().ok);
  assert.equal(tasks()[1].attemptId, null);
  assert.equal(record.agent(identity.agentId)?.launchNumber, 1);
  assert.ok(kernel.applyReport(identity, { version: 1, kind: "agent-settled", sequence: 1, ...identity, lastMessageId: messageId, error: false }).ok);
  assert.ok(kernel.requestIdleStops().ok);
  assert.ok(kernel.stopBlockClosed(identity).ok);
  assert.ok(kernel.stopDisconnected(identity).ok);
  assert.ok(kernel.dispatchPlanTasks().ok);
  const [retry, waiting] = tasks();
  assert.equal(waiting.state, "pending");
  assert.equal(retry.agentId, identity.agentId);
  assert.notEqual(retry.attemptId, first.attemptId);
  assert.equal(record.agent(retry.agentId!)?.spec.sessionId, conversation);
  assert.ok(!kernel.pendingEffects().some(effect => effect.kind === "move-workspace" ||
    (effect.kind === "create-workspace" && effect.agentId === retry.agentId)));
  const revised = startAssignedAgent(kernel, retry.agentId!, 2);
  const commit = "4".repeat(40);
  assert.ok(kernel.reportOutcome(revised.identity, { attemptId: retry.attemptId!, result: "done", summary: "Done", commit }).ok);
  const [copy] = kernel.pendingEffects().filter(effect => effect.kind === "copy-commit");
  assert.equal(copy.base, effect.base);
  assert.ok(kernel.copyCommitFinished(copy.id, acceptedCopy).ok);
  assert.equal(tasks()[0].resultCommit, commit);
  assert.equal(tasks()[0].state, "done");
});

test("Plan Tasks cannot report a commit without a repository and later segments wait for Gates", t => {
  const { kernel, tasks, notices } = acceptedPlan(t, [{ milestone: "First", tasks: [planTask("work")] }, { tasks: [planTask("later")] }],
    [{ kind: "command", name: "Tests", command: "true" }]);
  assert.ok(kernel.dispatchPlanTasks().ok);
  const [first] = tasks();
  const { identity } = startAssignedAgent(kernel, first.agentId!);
  const outcome = { attemptId: first.attemptId!, result: "done" as const, summary: "Done" };
  assert.equal(kernel.reportOutcome(identity, { ...outcome, commit: "3".repeat(40) }).ok, false);
  assert.ok(kernel.reportOutcome(identity, outcome).ok);
  assert.ok(kernel.dispatchPlanTasks().ok);
  assert.equal(tasks()[1].state, "pending");
  assert.deepEqual(notices(), ['Milestone "First": all Tasks done; waiting for Gates.']);
});

test("Chief replays a Goal after relaunch with the original IDs and no second creation",  t => {
  const { kernel, roles, record } = setup(t, [...launchIds, "task-1", "probe-2", "effect-2"]);
  roles.set("lead", { kind: "chief", env: {} });
  assert.ok(kernel.ensureChief([]).ok);
  const chief = record.agent("agent-1")!;
  assert.ok(kernel.modelTokenFinished("effect-1", { expires: 600_000 }).ok);
  assert.ok(kernel.blockCreated("effect-1", "old").ok);
  assert.ok(kernel.hello(chief).ok);
  const command = { version: 1, kind: "create-goal", sequence: 1, ...plan } as const;
  const created = { ok: true, value: { goalId: "goal-1", taskId: "task-1" } };
  assert.deepEqual(kernel.applyReport(chief, command), created);
  passStartupProbe(kernel);
  assert.ok(kernel.ensureChief([]).ok);
  const relaunched = record.agent(chief.agentId)!;
  assert.equal(relaunched.launchNumber, 2);
  assert.deepEqual(kernel.applyReport(relaunched, command), created);
  assert.equal(kernel.applyReport(relaunched, { ...command, title: "Different" }).ok, false);
  assert.equal(kernel.status().goals.length, 1);
});

test("Chief and Specialists cannot exchange commands; refused Goals leave no trace", t => {
  const { kernel, roles, record } = setup(t, [...launchIds, "agent-2", "b11a1b37-7cea-4f4a-9a05-de7df8010303", "effect-2"]);
  roles.set("lead", { kind: "chief", env: {} });
  assert.ok(kernel.ensureChief([]).ok);
  assert.ok(kernel.launch({ role: "engineer" }).ok);
  const chief = record.agent("agent-1")!;
  const specialist = record.agent("agent-2")!;
  const before = record.events();
  const command = { version: 1, kind: "create-goal", sequence: 1, ...plan } as const;
  assert.equal(kernel.applyReport(specialist, command).ok, false);
  assert.equal(kernel.listGoals(specialist).ok, false);
  assert.equal(kernel.applyReport(chief, { version: 1, kind: "report-outcome", sequence: 1,
    attemptId: "attempt", result: "done", summary: "Done" }).ok, false);
  for (const invalid of [{ role: "lead" }, { role: "unknown" }, { title: "Fix Teg" }, { instructions: "\\".repeat(9000) },
    { repository: { address: "../relative", branch: "fix/file" } }, { repository: { address: "/checkout", branch: "teg/change" } }]) {
    assert.equal(kernel.applyReport(chief, { ...command, ...invalid }, { source: "/checkout", repository: "/origin" }).ok, false);
  }
  assert.deepEqual(record.events(), before);
  assert.deepEqual(kernel.status().goals, []);
  assert.deepEqual(kernel.status().tasks, []);
});

test("Chief reads Specialist Roles and complete Goal/Task pairs within one frame", t => {
  const { kernel, roles, record } = setup(t, [...launchIds, "task-1", "task-2"]);
  roles.set("lead", { kind: "chief", env: {} });
  assert.ok(kernel.ensureChief([]).ok);
  assert.ok(kernel.createGoal(plan).ok);
  assert.ok(kernel.createGoal({ ...plan, title: "ż".repeat(8100) }).ok);
  const reply = kernel.listGoals(record.agent("agent-1")!);
  assert.ok(reply.ok);
  assert.deepEqual(reply.value.roles, ["engineer"]);
  assert.equal(reply.value.truncated, true);
  assert.deepEqual(reply.value.goals, [{ ...kernel.status().goals[0], task: kernel.status().tasks[0], summary: null }]);
  assert.ok(Buffer.byteLength(JSON.stringify(reply.value)) <= 16384);
});

test("Chief starts one Operation and gets the same unmatched Gate names on replay", t => {
  const { record, roles, options } = setup(t, [...chiefIds, "goal-1", "operation-1", ...launchIds,
    "message-1", "fetch-1", "fetch-2"], false);
  roles.set("lead", { kind: "chief", env: {} });
  roles.set("director", { kind: "director", env: {} });
  const definition = { name: "build", director: "director", planner: "engineer", staffing: { engineer: 1 }, reviewCycleLimit: 2,
    gates: [{ kind: "command" as const, name: "applies", command: "true", repository: "https://github.com/acme/one" },
      { kind: "command" as const, name: "elsewhere", command: "true", repository: "https://github.com/acme/three" }] };
  const kernel = createKernel(record, { ...options, operationDefinitions: [definition] });
  passStartupProbe(kernel);
  assert.ok(kernel.ensureChief([]).ok);
  const chief = { agentId: "chief", launchNumber: 1 };
  const request = { version: 1 as const, kind: "start-operation" as const, sequence: 1, definition: "build", title: "Improve two libraries",
    instructions: "Prepare the work", repositories: [{ address: "/checkout/one" }, { address: "https://github.com/acme/two" }] };
  const identified = { repositories: [{ source: "/checkout/one", repository: "git@github.com:acme/one.git" },
    { source: request.repositories[1].address, repository: request.repositories[1].address }], gateRepositories: {} };
  const result = kernel.applyReport(chief, request, identified);
  assert.deepEqual(result, { ok: true, value: { goalId: "goal-1", operationId: "operation-1", nonApplicableGates: ["elsewhere"] } });
  assert.deepEqual(kernel.applyReport(chief, request), result);
  const [operation] = kernel.status().operations!;
  assert.equal(operation.state, "planning");
  assert.deepEqual(operation.nonApplicableGates, ["elsewhere"]);
  assert.equal(operation.directorId, "agent-1");
  assert.equal(kernel.status().operations!.length, 1);
  assert.equal(record.agent("agent-1")?.spec.workspace, undefined);
  const restarted = createKernel(record, { ...options, operationDefinitions: [{ ...definition, gates: [], reviewCycleLimit: 9 }] });
  assert.deepEqual(restarted.applyReport(chief, request), result);
  assert.equal(record.operation("operation-1")?.definition.reviewCycleLimit, 2);
});

test("invalid Operation starts are atomic and only the Operation's Director can escalate", t => {
  const { record, roles, options } = setup(t, [], false);
  roles.set("lead", { kind: "chief", env: {} });
  roles.set("director", { kind: "director", env: {} });
  const definition = { name: "build", director: "director", planner: "engineer", staffing: { engineer: 1 }, reviewCycleLimit: 2, gates: [] };
  const kernel = createKernel(record, { ...options, newId: randomUUID, operationDefinitions: [definition] });
  passStartupProbe(kernel);
  assert.ok(kernel.ensureChief([]).ok);
  const chief = record.agentStatuses()[0];
  const snapshots = () => ({ status: kernel.status(), events: record.events(), effects: kernel.pendingEffects() });
  const before = snapshots();
  const local = { address: "/checkout/one" };
  const https = { address: "https://github.com/acme/one" };
  const ssh = { address: "ssh://git@GitHub.com/acme/one.git" };
  const request = { version: 1 as const, kind: "start-operation" as const, sequence: 1, definition: "build",
    title: "Improve a library", instructions: "Prepare the work", repositories: [local] };
  for (const patch of [{ definition: "missing" }, { title: "Publish Teg" }, { instructions: "x".repeat(8192) },
    { repositories: [] }, ...[[local, https], [local, ssh], [https, ssh]].map(repositories => ({ repositories }))]) {
    const invalid = { ...request, ...patch };
    const repositories = invalid.repositories.map(({ address }) => ({ source: address,
      repository: address === local.address ? "git@github.com:acme/one.git" : address }));
    assert.equal(kernel.applyReport(chief, invalid, { repositories, gateRepositories: {} }).ok, false);
    assert.deepEqual(snapshots(), before);
  }
  const started = kernel.applyReport(chief, request, { repositories: [{ source: local.address, repository: local.address }], gateRepositories: {} });
  assert.ok(started.ok && started.value && "operationId" in started.value);
  const { operationId } = started.value;
  const director = record.agent(record.operation(operationId)!.directorId)!;
  const otherDirector = kernel.launch({ role: "director" });
  const specialist = kernel.launch({ role: "engineer" });
  assert.ok(otherDirector.ok && specialist.ok);
  const escalation = { version: 1 as const, kind: "escalate-operation" as const, sequence: 2, operationId, text: "Choose a target" };
  for (const wrong of [chief, otherDirector.value, specialist.value]) {
    assert.equal(kernel.applyReport(wrong, escalation).ok, false);
  }
  assert.equal(kernel.applyReport(director, { ...escalation, operationId: "unknown" }).ok, false);
  assert.ok(kernel.applyReport(director, escalation).ok);
  assert.ok(kernel.applyReport(director, escalation).ok);
  const notices = kernel.pendingEffects().flatMap(effect => effect.kind === "send-message" && effect.agentId === chief.agentId &&
    effect.message.kind === "operation-notice" ? [effect.message] : []);
  assert.deepEqual(notices.map(({ operationId, text }) => ({ operationId, text })), [{ operationId, text: escalation.text }]);

  const instruction = { version: 1 as const, kind: "send-operation-instruction" as const, sequence: 2, operationId, text: "Use the first target" };
  for (const wrong of [director, otherDirector.value, specialist.value]) assert.equal(kernel.applyReport(wrong, instruction).ok, false);
  assert.equal(kernel.applyReport(chief, { ...instruction, operationId: "unknown" }).ok, false);
  assert.equal(kernel.applyReport(chief, { ...instruction, text: "x".repeat(16384) }).ok, false);
  assert.ok(kernel.applyReport(chief, instruction).ok);
  assert.ok(kernel.applyReport(chief, instruction).ok);
  const replies = kernel.pendingEffects().flatMap(effect => effect.kind === "send-message" && effect.agentId === director.agentId &&
    effect.message.kind === "operation-notice" ? [effect.message] : []);
  assert.deepEqual(replies.map(({ operationId, text }) => ({ operationId, text })), [{ operationId, text: instruction.text }]);
  record.transaction(tx => { tx.readyGoal(started.value!.goalId); return { ok: true }; });
  assert.equal(kernel.applyReport(chief, { ...instruction, sequence: 3 }).ok, false);
  record.transaction(tx => { tx.acceptGoal(started.value!.goalId); return { ok: true }; });
  assert.equal(kernel.applyReport(chief, { ...instruction, sequence: 3 }).ok, false);
});

for (const outcome of ["blocked", "failed", "checkout-failed", "multiple-repositories", "large-staffing", "submitted", "replacement"] as const) {
  test(`Operation planning: ${outcome}`, t => {
    const multiple = outcome === "multiple-repositories" || outcome === "submitted";
    const { record, roles, options } = setup(t, [], false);
    roles.set("lead", { kind: "chief", env: {} });
    roles.set("director", { kind: "director", env: {} });
    const staffing = { engineer: 1, ...(outcome === "large-staffing" && Object.fromEntries(
      Array.from({ length: 1000 }, (_, i) => [`reviewer-for-area-${i}`, 1]))) };
    for (const role of Object.keys(staffing)) roles.set(role, { kind: "specialist", env: {} });
    const definition = { name: "review", director: "director", planner: "engineer", staffing, reviewCycleLimit: 2, gates: [] };
    const kernel = createKernel(record, { ...options, newId: randomUUID, operationDefinitions: [definition],
      workspaceDirectory: (repo, agentId) => `/workspaces${repo}/${agentId}` });
    passStartupProbe(kernel);
    assert.ok(kernel.ensureChief([]).ok);
    const [chief] = record.agentStatuses();
    const instructions = "Review the checkout and prepare a Plan";
    const repositories = [{ address: "/source" }, ...(multiple ? [{ address: "/another" }] : [])];
    const started = kernel.applyReport(chief, { version: 1, kind: "start-operation", sequence: 1, definition: definition.name,
      title: "Improve source", instructions, repositories }, { gateRepositories: {},
      repositories: repositories.map(({ address }) => ({ source: address, repository: address })) });
    assert.ok(started.ok && started.value && "operationId" in started.value);
    const { operationId } = started.value;
    assert.deepEqual(kernel.status().tasks, []);
    for (const effect of kernel.pendingEffects()) {
      if (effect.kind !== "fetch-checkout") continue;
      assert.ok("workRepositoryId" in effect);
      const repository = record.workRepositoryById(effect.workRepositoryId)!.source;
      const result = outcome === "checkout-failed" ? { error: "repository-unavailable" as const }
        : repository === "/another" ? { ...preparedCheckout, repository, gitDir: "/checkouts/another.git", startCommit: "2".repeat(40) }
        : { ...preparedCheckout, repository };
      assert.ok(kernel.checkoutFinished(effect.id, result).ok);
      assert.ok(kernel.checkoutFinished(effect.id, result).ok);
      if (multiple && repository === "/source") {
        assert.ok(kernel.preparePlanningTasks().ok);
        assert.deepEqual(kernel.status().tasks, []);
      }
    }
    assert.ok(kernel.preparePlanningTasks().ok);
    assert.ok(kernel.preparePlanningTasks().ok);
    if (outcome === "checkout-failed") {
      assert.deepEqual(kernel.status().tasks, []);
      return;
    }
    const [task] = kernel.status().tasks;
    assert.equal(kernel.status().tasks.length, 1);
    assert.equal(task.operationId, operationId);
    assert.equal(task.role, definition.planner);
    if (!multiple) assert.equal(task.startCommit, preparedCheckout.startCommit);
    const otherGoal = kernel.createGoal({ title: "Review notes", instructions: "Read the notes", role: definition.planner });
    assert.ok(otherGoal.ok);
    const outside = kernel.dispatch(otherGoal.value.taskId, []);
    assert.ok(outside.ok);
    const otherAgent = { agentId: outside.value.agentId, launchNumber: 1 };
    const outsideToken = kernel.pendingEffects().find(effect => effect.kind === "model-token" &&
      effect.targets.some(target => target.agentId === otherAgent.agentId))!;
    assert.ok(kernel.modelTokenFinished(outsideToken.id, { expires: 600_000 }).ok);
    assert.ok(kernel.hello(otherAgent).ok);
    if (outcome === "submitted") {
      assert.deepEqual(kernel.applyReport(otherAgent, { version: 1, kind: "submit-plan", sequence: 1, attemptId: outside.value.id,
        segments: [{ tasks: [{ key: "notes", role: "engineer", instructions: "Read the notes", dependencies: [] }] }] }),
      { ok: false, reason: "not-current-attempt" });
    }
    assert.ok(kernel.reportOutcome(otherAgent, { attemptId: outside.value.id, result: "done", summary: "Reviewed" }).ok);
    assert.equal(record.agent(otherAgent.agentId)?.state, "idle");
    const beforeOutcome = new Set(kernel.pendingEffects().map(effect => effect.id));
    const assigned = kernel.dispatch(task.id, [otherAgent.agentId]);
    assert.ok(assigned.ok);
    const { id: attemptId, agentId } = assigned.value;
    assert.notEqual(agentId, otherAgent.agentId);
    const effects = kernel.pendingEffects();
    const workspace = effects.find(effect => effect.kind === "create-workspace" && effect.agentId === agentId);
    assert.ok(workspace?.kind === "create-workspace");
    assert.equal(workspace.branch, `teg/${operationId}/${agentId}`);
    assert.equal(workspace.commit, preparedCheckout.startCommit);
    if (multiple) {
      const second = effects.find(effect => effect.kind === "create-workspace" && effect.repository === "/another");
      assert.ok(second?.kind === "create-workspace");
      assert.equal(second.commit, "2".repeat(40));
      const blocks = () => record.agentBlocks(agentId);
      const finish = (effect: typeof workspace) => kernel.workspaceCreated(effect.id, {
        path: effect.path, gitDir: effect.gitDir, branch: effect.branch,
      });
      assert.ok(finish(workspace).ok);
      assert.deepEqual(blocks(), []);
      assert.ok(finish(second).ok);
      assert.ok(finish(second).ok);
      assert.equal(blocks().length, 1);
    }
    const delivered = effects.find(effect => effect.kind === "send-message" && effect.agentId === agentId);
    assert.ok(delivered?.kind === "send-message" && delivered.message.kind === "task-message");
    const brief = outcome === "large-staffing" ? delivered.attachment?.text : delivered.message.instructions;
    if (outcome === "large-staffing") {
      assert.ok(delivered.attachment);
      assert.ok(delivered.message.instructions.includes(delivered.attachment.name));
      assert.ok(Buffer.byteLength(encode(delivered.message)) <= maxFrameBytes + 1);
    }
    assert.ok(brief);
    assert.ok(brief.includes(instructions));
    assert.ok(brief.includes(JSON.stringify(staffing)));
    if (multiple) {
      assert.match(brief, /AGENTS\.md/);
      for (const { address } of repositories) assert.ok(brief.includes(`"${address}": "/workspaces${address}/${agentId}"`));
    }
    assert.match(brief, /uncommitted or untracked/);
    const planner = { agentId, launchNumber: 1 };
    if (outcome === "replacement") {
      assert.ok(kernel.workspaceCreated(workspace.id, { path: workspace.path, gitDir: workspace.gitDir, branch: workspace.branch }).ok);
      const token = kernel.pendingEffects().find(effect => effect.kind === "model-token" && effect.targets.some(target => target.agentId === agentId))!;
      assert.ok(kernel.modelTokenFinished(token.id, { expires: 600_000 }).ok);
      assert.ok(kernel.blockCreated(record.agentBlocks(agentId)[0].id, "planner-block").ok);
      assert.ok(kernel.hello(planner).ok);
      assert.ok(kernel.messageSent(planner, delivered.id).ok);
      assert.ok(kernel.acknowledgeMessage(planner, delivered.id).ok);
      const segments = [{ tasks: [{ key: "library", role: "engineer", instructions: "Update library", dependencies: [], repository: "/source" }] }];
      assert.ok(kernel.applyReport(planner, { version: 1, kind: "submit-plan", sequence: 1, attemptId, segments }).ok);
      const operation = record.operation(operationId)!;
      const repository = "/new-repository";
      const add = { version: 1, kind: "add-operation-repository", sequence: 2, operationId, repository: { address: repository } } as const;
      const identified = { source: repository, repository };
      assert.equal(kernel.applyReport(planner, add, identified).ok, false);
      assert.equal(kernel.applyReport(record.agent(operation.directorId)!, add, identified).ok, false);
      assert.ok(kernel.applyReport(chief, add, identified).ok);
      assert.ok(kernel.applyReport(chief, add).ok);
      assert.equal(kernel.applyReport(chief, { ...add, sequence: 3 }, identified).ok, false);
      const pending = kernel.pendingEffects().filter(effect => effect.kind === "fetch-checkout");
      assert.equal(pending.length, 1);
      assert.ok(kernel.checkoutFinished(pending[0].id, { ...preparedCheckout, repository, gitDir: "/checkouts/new.git" }).ok);
      assert.ok(kernel.applyReport(chief, add).ok);
      assert.equal(kernel.applyReport(chief, { ...add, sequence: 3 }, identified).ok, false);
      const director = record.agent(operation.directorId)!;
      const returned = { version: 1, kind: "return-plan", sequence: 1, operationId, planVersion: 1, instructions: "Include the new repository" } as const;
      assert.ok(kernel.applyReport(director, returned).ok);
      assert.equal(kernel.dispatch(task.id, [agentId]).ok, false);
      assert.ok(kernel.applyReport(planner, { version: 1, kind: "agent-settled", sequence: 2, ...planner,
        lastMessageId: delivered.id, error: false }).ok);
      assert.ok(kernel.requestIdleStops().ok);
      assert.ok(kernel.stopBlockClosed(planner).ok);
      assert.ok(kernel.stopDisconnected(planner).ok);
      const revised = kernel.dispatch(task.id, []);
      assert.ok(revised.ok);
      assert.notEqual(revised.value.agentId, agentId);
      assert.equal(revised.value.taskId, task.id);
      assert.deepEqual(record.agent(revised.value.agentId)?.spec.workspaces?.map(({ repository }) => repository), ["/source", "/new-repository"]);
      assert.equal(record.attempt(attemptId)?.outcome, "done");
      const brief = kernel.pendingEffects().find(effect => effect.kind === "send-message" && effect.agentId === revised.value.agentId);
      assert.ok(brief?.kind === "send-message" && brief.attachment && brief.message.kind === "task-message");
      assert.match(brief.attachment.text, /Director's instructions:\nInclude the new repository/);
      assert.match(brief.attachment.text, /Plan version 1/);
      assert.match(brief.attachment.text, /"key": "library"/);
      const version1 = record.latestPlan(operationId);
      assert.ok(kernel.applyReport(director, returned).ok); // Replay cannot reopen the new attempt.
      assert.equal(kernel.applyReport(director, { version: 1, kind: "accept-plan", sequence: 2, operationId, planVersion: 1 }).ok, false);
      assert.equal(record.task(task.id)?.attemptId, revised.value.id);
      assert.deepEqual(record.latestPlan(operationId), version1);
      return;
    }
    if (outcome === "submitted") {
      const first = { key: "library", role: "engineer", repository: "/source", instructions: "Update library", dependencies: [] };
      const second = { key: "consumer", role: "engineer", repository: "/another", instructions: "Update consumer", dependencies: ["library"] };
      const submission = { version: 1 as const, kind: "submit-plan" as const, sequence: 1, attemptId, segments: [
        { milestone: "Library", tasks: [first] }, { tasks: [second] },
      ] };
      const directorId = record.operation(operationId)!.directorId;
      assert.equal(kernel.applyReport(otherAgent, submission).ok, false);
      assert.equal(kernel.applyReport(record.agent(directorId)!, submission).ok, false);
      assert.deepEqual(kernel.applyReport(planner, { version: 1, kind: "report-outcome", sequence: 1, attemptId,
        result: "done", summary: "Planned" }), { ok: false, reason: "use-submit-plan" });
      const attemptBefore = record.attempt(attemptId);
      const eventsBefore = record.events();
      const effectsBefore = kernel.pendingEffects();
      for (const [segments, detail] of [
        [[], /no segments/],
        [[{ tasks: [] }], /^Segment 1 has no Tasks/],
        [[{ milestone: "Empty", tasks: [] }, submission.segments[1]], /^Segment 1 \("Empty"\) has no Tasks/],
        [[{ tasks: [first] }, submission.segments[1]], /^Segment 1 needs a Milestone name/],
        [[{ tasks: [{ ...first, role: "constructor" }] }], /^Task "library": Role/],
        [[{ tasks: [{ ...first, repository: "/elsewhere" }] }], /^Task "library": repository/],
        [[{ tasks: [{ ...first, dependencies: ["consumer"] }, second] }], /^Task "library": dependency cycle/],
        [[{ tasks: [{ ...first, dependencies: ["unknown"] }] }], /^Task "library": unknown dependency/],
        [[{ tasks: [first, first] }], /^Task "library": duplicate key/],
        [[{ milestone: "Library", tasks: [{ ...first, dependencies: ["consumer"] }] }, submission.segments[1]], /^Task "library": dependency is in a later segment/],
        [[{ tasks: [{ ...first, instructions: "\\".repeat(maxFrameBytes / 2) }] }], /^Task "library": instructions are too large/],
      ] satisfies [Extract<JournalReport, { kind: "submit-plan" }>["segments"], RegExp][]) {
        const rejected = kernel.applyReport(planner, { ...submission, segments });
        assert.ok(!rejected.ok && rejected.reason === "invalid-plan" && rejected.detail);
        assert.match(rejected.detail, detail);
        assert.deepEqual(record.attempt(attemptId), attemptBefore);
        assert.equal(record.task(task.id)?.state, "assigned");
        assert.equal(record.latestPlan(operationId), undefined);
        assert.deepEqual(record.events(), eventsBefore);
        assert.deepEqual(kernel.pendingEffects(), effectsBefore);
      }
      assert.ok(kernel.applyReport(planner, submission).ok);
      const restarted = createKernel(record, options);
      assert.ok(restarted.applyReport(planner, submission).ok);
      assert.equal(restarted.applyReport(planner, { ...submission, sequence: 2 }).ok, false);
      const normalized = { segments: [submission.segments[0], { milestone: "Final", tasks: [second] }] };
      assert.deepEqual(record.latestPlan(operationId), { version: 1, attemptId, plan: normalized });
      assert.equal(record.attempt(attemptId)?.outcome, "done");
      assert.equal(record.task(task.id)?.state, "done");
      assert.equal(record.operation(operationId)?.state, "planning");
      assert.equal(kernel.status().tasks.length, 2); // Only the planning Task and the unrelated Task already exist.
      const notices = restarted.pendingEffects().filter(effect => effect.kind === "send-message" &&
        effect.agentId === directorId && !beforeOutcome.has(effect.id));
      assert.equal(notices.length, 1);
      const [notice] = notices;
      assert.ok(notice.kind === "send-message" && notice.message.kind === "operation-notice" && notice.attachment);
      assert.match(notice.message.text, /Plan version 1/);
      assert.equal(notice.message.file, notice.attachment.name);
      assert.deepEqual(JSON.parse(notice.attachment.text), normalized);

      const director = record.agent(directorId)!;
      const acceptance = { version: 1 as const, kind: "accept-plan" as const, sequence: 1, operationId, planVersion: 1 };
      const before = kernel.status();
      assert.equal(kernel.applyReport(planner, acceptance).ok, false);
      assert.equal(kernel.applyReport(director, { ...acceptance, planVersion: 2 }).ok, false);
      assert.deepEqual(kernel.status(), before);
      assert.ok(kernel.applyReport(director, acceptance).ok);
      const accepted = kernel.status();
      assert.equal(accepted.operations![0].state, "running");
      assert.equal(accepted.operations![0].planVersion, 1);
      assert.deepEqual(accepted.operations![0].milestones, [{ position: 1, name: "Library", state: "pending" }, { position: 2, name: "Final", state: "pending" }]);
      const acceptedTasks = accepted.tasks.filter(task => task.planTask);
      assert.deepEqual(acceptedTasks.map(({ planTask, role, state }) => ({ ...planTask, role, state })), [
        { key: "library", milestone: 1, repository: "/source", role: "engineer", state: "pending" },
        { key: "consumer", milestone: 2, repository: "/another", role: "engineer", state: "pending" },
      ]);
      assert.deepEqual(record.task(acceptedTasks[1].id)?.planTask?.dependencies, ["library"]);
      assert.deepEqual(record.readyTasks(), []);
      assert.equal(kernel.dispatch(acceptedTasks[0].id, []).ok, false);
      const listed = kernel.listGoals(chief, false, true);
      assert.ok(listed.ok);
      assert.deepEqual(listed.value.operations![0].taskCounts, { pending: 2, ready: 0, assigned: 0, done: 0, failed: 0 });
      const acceptedEvents = record.events();
      assert.ok(restarted.applyReport(director, acceptance).ok);
      assert.equal(kernel.applyReport(director, { ...acceptance, sequence: 2 }).ok, false);
      assert.equal(kernel.applyReport(director, { ...acceptance, kind: "return-plan", sequence: 2, instructions: "Revise it" }).ok, false);
      assert.deepEqual(kernel.status(), accepted);
      assert.deepEqual(record.events(), acceptedEvents);
      return;
    }
    const summary = "Need clarification about the proposed scope";
    const report = { version: 1, kind: "report-outcome", sequence: 1, attemptId, summary } as const;
    assert.equal(kernel.applyReport(planner, { ...report, result: "done" }).ok, false);
    const result = outcome === "failed" ? "failed" : "blocked";
    assert.ok(kernel.applyReport(planner, { ...report, result }).ok);
    assert.ok(kernel.applyReport(planner, { ...report, result }).ok);
    assert.equal(kernel.applyReport(chief, { version: 1, kind: "send-back-task", sequence: 2, taskId: task.id, instructions }).ok, false);
    const notices = kernel.pendingEffects().flatMap(effect => effect.kind === "send-message" && !beforeOutcome.has(effect.id) &&
      effect.agentId !== agentId ? [{ agentId: effect.agentId, message: effect.message }] : []);
    assert.equal(notices.length, 1);
    assert.equal(notices[0].agentId, kernel.status().operations![0].directorId);
    const notice = notices[0].message;
    assert.ok(notice.kind === "notice");
    assert.equal(notice.taskId, task.id);
    assert.equal(notice.text, `Attempt reported ${result}: ${summary}`);
    if (outcome === "blocked" || outcome === "failed") {
      assert.ok(kernel.workspaceCreated(workspace.id, { path: workspace.path, gitDir: workspace.gitDir, branch: workspace.branch }).ok);
      const token = kernel.pendingEffects().find(effect => effect.kind === "model-token" && effect.targets.some(target => target.agentId === agentId))!;
      assert.ok(kernel.modelTokenFinished(token.id, { expires: 600_000 }).ok);
      assert.ok(kernel.hello(planner).ok);
      const director = record.agent(notices[0].agentId!)!;
      assert.ok(kernel.applyReport(director, { version: 1, kind: "return-plan", sequence: 1, operationId, instructions: "Try again" }).ok);
      const retried = kernel.dispatch(task.id, [agentId]);
      assert.ok(retried.ok);
      assert.equal(retried.value.agentId, agentId);
      assert.notEqual(retried.value.id, attemptId);
    }
  });
}

test("Chief gets complete Operation definitions and a truncation flag when the next one will not fit", t => {
  const { record, roles, options } = setup(t, launchIds, false);
  roles.set("lead", { kind: "chief", env: {} });
  roles.set("director", { kind: "director", env: {} });
  const definition = { name: "test change", director: "director", planner: "engineer", staffing: { engineer: 1 },
    reviewCycleLimit: 1, gates: [
      { kind: "command", name: "test", command: "npm test", repository: "/checkout" },
      { kind: "command", name: "lint", command: "npm run lint" },
    ] } as const;
  const kernel = createKernel(record, { ...options, operationDefinitions: [
    { ...definition, gates: [...definition.gates] },
    { ...definition, name: "too large", gates: [{ ...definition.gates[0], command: "é".repeat(maxFrameBytes / 2) }] },
  ] });
  passStartupProbe(kernel);
  assert.ok(kernel.ensureChief([]).ok);
  const reply = kernel.listGoals(record.agent("agent-1")!, true);
  assert.ok(reply.ok);
  assert.deepEqual(reply.value.operationDefinitions, [definition]);
  assert.deepEqual(reply.value.roles, ["engineer"]);
  assert.equal(reply.value.truncated, true);
  assert.ok(Buffer.byteLength(JSON.stringify(reply.value)) <= maxFrameBytes);
});

test("startup keeps a connected Chief and replaces only a disconnected launch", t => {
  const { kernel, roles, record } = setup(t, [...launchIds, "probe-2", "probe-3", "effect-2"]);
  roles.set("lead", { kind: "chief", env: {} });
  assert.ok(kernel.ensureChief([]).ok);
  const chief = record.agent("agent-1")!;
  assert.equal(chief.roleKind, "chief");
  assert.equal(chief.spec.workspace, undefined);
  assert.deepEqual(chief.spec.confinement.writable, [chief.spec.agentDir]);
  assert.equal(chief.spec.confinement.localSockets, false);
  assert.ok(kernel.modelTokenFinished("effect-1", { expires: 600_000 }).ok);
  assert.ok(kernel.blockCreated("effect-1", "old").ok);
  assert.deepEqual(kernel.hello(chief), { ok: true, value: "chief" });
  assert.equal(kernel.launch({ role: "lead" }).ok, false);
  passStartupProbe(kernel);
  assert.ok(kernel.ensureChief([chief.agentId]).ok);
  assert.deepEqual(record.pendingEffects(), []);
  assert.deepEqual(record.agent(chief.agentId), { ...chief, modelExpires: 600_000, state: "idle", blockId: "old" });
  passStartupProbe(kernel);
  assert.ok(kernel.ensureChief([]).ok);
  assert.equal(kernel.status().agents.length, 1);
  assert.equal(record.agent(chief.agentId)?.launchNumber, 2);
  assert.deepEqual(record.agent(chief.agentId)?.spec, chief.spec);
  assert.ok(kernel.ensureChief([]).ok); // Replay the outstanding intent, not a third launch.
  assert.ok(kernel.modelTokenFinished("effect-2", { expires: 600_000 }).ok);
  assert.deepEqual(kernel.prepareAuthenticatedBlock("effect-2"), { ok: true, value: { visible: true, replaceBlockId: "old" } });
});

test("a failed startup probe is recorded and prevents a launch", t => {
  const { kernel, record } = setup(t, undefined, false);
  assert.deepEqual(kernel.launch({ role: "engineer" }), { ok: false, reason: "sandbox-probe-failed" });
  const intent = kernel.requestSandboxProbe();
  assert.ok(intent.ok);
  assert.deepEqual(kernel.launch({ role: "engineer" }), { ok: false, reason: "sandbox-probe-failed" });
  const result = { runtimeVersion: "0.0.84", failures: ["write user Checkout"] };
  assert.ok(kernel.sandboxProbeFinished(intent.value, result).ok);
  assert.deepEqual(record.sandboxProbe()?.result, result);
  assert.deepEqual(kernel.launch({ role: "engineer" }), { ok: false, reason: "sandbox-probe-failed" });
  assert.deepEqual(kernel.ensureChief([]), { ok: false, reason: "sandbox-probe-failed" });
  assert.deepEqual(record.pendingEffects(), []);
  assert.equal(record.agent("agent-1"), undefined);
});

test("status reads Tasks, Agents and the latest startup probe without changing the Record", t => {
  const { kernel, record } = setup(t, [...launchIds, "task-1", "probe-2"]);
  assert.ok(kernel.launch({ role: "engineer" }).ok);
  assert.ok(kernel.createGoal({ title: "Prepare a plan", role: "engineer", instructions: "Prepare a plan" }).ok);
  const probe = kernel.requestSandboxProbe();
  const result = { runtimeVersion: "0.0.84", failures: ["user socket"] };
  assert.ok(kernel.sandboxProbeFinished(probe.value, result).ok);
  const events = record.events();
  const effects = record.pendingEffects();
  assert.deepEqual(kernel.status(), {
    goals: [{ id: "goal-1", taskId: "task-1", title: "Prepare a plan", state: "open", resultCommit: null, delivery: null }],
    tasks: [{ id: "task-1", state: "ready", role: "engineer", agentId: null, attemptId: null,
      baseBranch: null, startCommit: null, resultCommit: null, reportedResult: null, outcome: null }],
    agents: [{ agentId: "agent-1", roleKind: "specialist", state: "starting", launchNumber: 1 }],
    keptWorkspaces: [], probe: result,
  });
  assert.deepEqual(record.events(), events);
  assert.deepEqual(record.pendingEffects(), effects);
});

test("renewal backoff doubles to five minutes, survives restart, and resets after success", t => {
  const root = mkdtempSync(testRootPrefix());
  const path = join(root, "record.sqlite");
  let record = openRecord(path);
  t.after(() => { record.close(); rmSync(root, { recursive: true, force: true }); });
  const clock = fakeClock();
  let nextId = 0;
  const ids = ["probe-1", "agent-1", conversation, "launch-token"];
  const options: KernelOptions = {
    roles: new Map([["engineer", { env: {} }]]), clock, newId: () => ids.shift() ?? String(++nextId),
    agentDirectory: () => "/agents/agent-1", workspaceDirectory: () => "/workspaces/agent-1",
    home: "/home/user", agentsDirectory: "/agents",
  };
  let kernel = createKernel(record, options);
  passStartupProbe(kernel);
  const launch = kernel.launch({ role: "engineer" });
  assert.ok(launch.ok);
  assert.ok(kernel.modelTokenFinished("launch-token", { expires: 600_000 }).ok);
  clock.advance(240_000);
  const renew = () => {
    assert.ok(kernel.renewModelTokens([launch.value.agentId]).ok);
    return record.pendingEffects().find(effect => effect.kind === "model-token" && effect.blockEffectId === null);
  };
  const error = "login unavailable";
  let effect = renew();
  assert.ok(effect);
  for (const interval of [5_000, 10_000, 20_000, 40_000, 80_000, 160_000, 300_000, 300_000]) {
    assert.ok(kernel.modelTokenFinished(effect.id, { error }).ok);
    if (interval === 20_000) {
      record.close();
      record = openRecord(path);
      kernel = createKernel(record, options);
    }
    clock.advance(interval - 1);
    const events = record.events();
    assert.equal(renew(), undefined);
    assert.deepEqual(record.events(), events);
    clock.advance(1);
    effect = renew();
    assert.ok(effect);
  }
  assert.ok(kernel.modelTokenFinished(effect.id, { expires: clock.now() + 600_000 }).ok);
  clock.advance(240_000);
  effect = renew();
  assert.ok(effect);
  assert.ok(kernel.modelTokenFinished(effect.id, { error }).ok);
  clock.advance(4_999);
  assert.equal(renew(), undefined);
  clock.advance(1);
  assert.ok(renew());
});

for (const recovering of [false, true]) {
  test(`a launch failure settles the Task and records its cause once ${recovering ? "on recovery" : "on completion"}`, t => {
    const { kernel, record, roles } = setup(t, ["task-1", ...launchIds, "attempt-1", "message-1", "notice-1"]);
    roles.set("lead", { kind: "chief", env: {} });
    assert.ok(kernel.createGoal({ title: "Prepare a plan", role: "engineer", instructions: "Prepare a plan" }).ok);
    assert.ok(kernel.dispatch("task-1", []).ok);
    const failure = { error: "login unavailable" };
    if (recovering) {
      // Reproduce a Record written before launch failures settled their Tasks.
      record.transaction(tx => {
        const effect = tx.modelTokenEffect("effect-1")!;
        tx.finishModelToken(effect, failure);
        tx.appendEvent({ kind: "model-token-failed", modelEffectId: effect.id, ...failure, at: 41 });
        return { ok: true };
      });
      assert.equal(record.task("task-1")?.state, "assigned");
      assert.ok(kernel.recoverFailedLaunches().ok);
    } else {
      assert.ok(kernel.modelTokenFinished("effect-1", failure).ok);
    }
    assert.equal(record.task("task-1")?.state, "failed");
    assert.equal(record.attempt("attempt-1")?.outcome, "failed");
    assert.equal(record.message("message-1")?.cancelledAt, 42);
    assert.equal(record.message("message-1")?.acknowledgedAt, null);
    const pending = record.pendingEffects();
    assert.deepEqual(pending, [{ kind: "send-message", id: "notice-1", agentId: null,
      message: { version: 1, kind: "notice", id: "notice-1", goalId: "goal-1", taskId: "task-1",
        text: "Task launch failed: model-login-failed." } }]);
    const events = record.events();
    assert.equal(events.filter(event => event.kind === "model-token-failed").length, 1);
    assert.deepEqual(events.filter(event => event.kind === "task-launch-failed"), [{
      kind: "task-launch-failed", taskId: "task-1", agentId: "agent-1", error: "model-login-failed", at: 42,
    }]);
    assert.deepEqual(kernel.status().agents, [{
      agentId: "agent-1", roleKind: "specialist", launchNumber: 1, state: "stopped", launchError: "model-login-failed",
    }]);
    assert.ok(kernel.modelTokenFinished("effect-1", failure).ok);
    assert.ok(kernel.recoverFailedLaunches().ok);
    assert.deepEqual(record.events(), events);
    assert.deepEqual(record.pendingEffects(), pending);
  });
}

const commit = "1".repeat(40);
const start = { source: "/source", repository: "/source", branch: "fix/change", startCommit: commit };
const goalInput = { role: "engineer", title: "Make a change", instructions: "Make a change", repository: start };
const plan = { role: "engineer", title: "Make a plan", instructions: "Make a plan" };
const gitIdentity = { name: "Fixture Author", email: "author@example.invalid" };
const preparedCheckout = { repository: "/source", gitDir: "/checkouts/source.git", baseBranch: "main", startCommit: commit, identity: gitIdentity };
const acceptableCommit = { author: gitIdentity, committer: gitIdentity, message: "Improve integration strategy\n" };
const acceptedCopy = { status: "accepted", commits: [acceptableCommit] } as const;
const commitInstructions = "Your commits are intended for publication. Do not mention Teg or any Goal, Task, attempt, or Agent ID in commit messages.";

for (const [repository, expected, keepLocal, mirrorGitHub] of [
  ["https://GitHub.com/owner/project.git", "github"],
  ["git@forge.example:owner/project.git", "github"],
  ["ssh://git@forge.example:2222/owner/project.git", "github"],
  ["https://github.com.evil.example/owner/project.git", "local"],
  ["git@mirror.example:owner/project.git", "local"],
  ["/checkouts/github.com/project.git", "local"],
  ["https://github.com/owner/project.git", "local", true],
  ["https://github.com/owner/project.git", "local", false, true],
] as const) test(`delivery for ${repository} is ${expected}${keepLocal ? " by request" : mirrorGitHub ? " as a mirror" : ""}`, t => {
  const { kernel, record, roles } = setup(t, [...chiefIds, "task-1", "fetch-1", "agent-1", conversation,
    "workspace-1", "attempt-1", "message-1", "copy-1", "notice-1", "delivery-1"], true, [
    { host: "forge.example", kind: "github" }, { host: "mirror.example", kind: "github", mirrorOnly: true },
    ...(mirrorGitHub ? [{ host: "github.com", mirrorOnly: true } as const] : []),
  ]);
  roles.set("lead", { kind: "chief", env: {} });
  assert.ok(kernel.ensureChief([]).ok);
  const chief = { agentId: "chief", launchNumber: 1 };
  const created = kernel.applyReport(chief, { version: 1, kind: "create-goal", sequence: 1, ...plan,
    repository: { address: "/checkout", branch: start.branch, ...(keepLocal && { keepLocal }) } }, { source: "/checkout", repository });
  assert.ok(created.ok);
  assert.equal(record.workRepository("task-1")?.deliveryKind, expected);
  assert.ok(kernel.checkoutFinished("fetch-1", { ...preparedCheckout, repository }).ok);
  assert.ok(kernel.dispatch("task-1", []).ok);
  const accepted = "2".repeat(40);
  assert.ok(kernel.reportOutcome({ agentId: "agent-1", launchNumber: 1 },
    { attemptId: "attempt-1", result: "done", summary: "Changed it", commit: accepted }).ok);
  assert.ok(kernel.copyCommitFinished("copy-1", acceptedCopy).ok);
  const delivery = record.pendingEffects().find(effect => effect.id === "delivery-1");
  if (expected === "local") {
    assert.equal(delivery?.kind, "deliver-branch");
  } else {
    assert.equal(delivery?.kind, "push-branch");
    assert.equal(delivery.commit, accepted);
    assert.equal(delivery.lastPushed, null);
    assert.ok(kernel.pushBranchFinished(delivery.id, { status: "pushed" }).ok);
    assert.equal(kernel.status().goals[0].state, "open");
    assert.equal(kernel.status().tasks[0].push?.state, "pushed");
  }
});

async function deliverDraft(t: Parameters<typeof setup>[0], first: string, commit: string, path?: string) {
  const clock = fakeClock(42);
  const { kernel, record, roles, options } = setup(t, [...chiefIds, "task-1", "fetch-1", "agent-1", conversation,
    "workspace-1", "attempt-1", "message-1", "copy-1", "notice-1", "delivery-1", "notice-2", "failure-notice",
    "rerun-1", "rerun-2", "rerun-failure", "revision-message", "revision-copy", "revision-notice", "revision-delivery", "revision-ready", "spare-1", "spare-2", "spare-3", "spare-4"],
    true, undefined, clock, path);
  roles.set("lead", { kind: "chief", env: {} });
  assert.ok(kernel.ensureChief([]).ok);
  const repository = "https://github.com/owner/project.git";
  assert.ok(kernel.createGoal({ ...goalInput, repository: { ...start, repository, startCommit: first } }).ok);
  assert.ok(kernel.checkoutFinished("fetch-1", { ...preparedCheckout, repository, startCommit: first }).ok);
  assert.ok(kernel.dispatch("task-1", []).ok);
  assert.ok(kernel.reportOutcome({ agentId: "agent-1", launchNumber: 1 },
    { attemptId: "attempt-1", result: "done", summary: "Added automation", commit }).ok);
  assert.ok(kernel.copyCommitFinished("copy-1", acceptedCopy).ok);
  assert.ok(kernel.pushBranchFinished("delivery-1", { status: "pushed" }).ok);
  const fake = fakeForge();
  const delivery = kernel.pendingEffects().find(effect => effect.kind === "deliver-pull-request")!;
  const pr = await fake.forge.openDraft(delivery);
  assert.ok(!("error" in pr));
  const { number, nodeId, url } = pr;
  assert.ok(kernel.pullRequestFinished(delivery.id, { number, nodeId, url }).ok);
  return { kernel, record, clock, repository, ...fake, pr, options };
}

for (const [name, file, contents, hasCI] of [
  ["push string", "ci.yml", "on: push", true],
  ["pull request list", "ci.yaml", "on: [pull_request]", true],
  ["filtered pull request target map", "ci.yml", "on:\n  pull_request_target:\n    branches: [release]\n    paths: ['src/**']", true],
  ["unparsable workflow", "ci.yml", "on: [", true],
  ["manual-only workflow", "ci.yml", "on: workflow_dispatch", false],
  ["nested workflow", "sub/ci.yml", "on: push", false],
  ["non-YAML file", "ci.json", "{\"on\":\"push\"}", false],
] as const) test(`the delivered commit's forge Gate: ${name}`, async t => {
  const root = mkdtempSync(testRootPrefix());
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { source: kernelDir, author, first } = await bareRepository(root);
  const workflow = join(author, ".github/workflows", file);
  mkdirSync(dirname(workflow), { recursive: true });
  writeFileSync(workflow, contents);
  fixtureGit(author, "add", ".github");
  fixtureGit(author, "commit", "-m", "Add automation");
  const commit = fixtureGit(author, "rev-parse", "HEAD");
  fixtureGit(author, "push", kernelDir, "HEAD:refs/heads/delivered"); // The kernel repository's HEAD is still `first`.

  const { kernel, forge, pr } = await deliverDraft(t, first, commit);
  const { url } = pr;
  const inspection = kernel.pendingEffects().find(effect => effect.kind === "inspect-workflows")!;
  assert.equal(inspection.commit, commit);
  assert.ok(kernel.workflowsInspected(inspection.id, await git.readWorkflows({ ...inspection, kernelDir })).ok);
  const mutation = kernel.pendingEffects().find(effect => effect.kind === "set-pull-request-draft");
  if (hasCI) {
    assert.equal(mutation, undefined);
    assert.deepEqual(kernel.status().tasks[0].pullRequest, { state: "draft", url, forgeGate: "waiting" });
    assert.equal(kernel.status().goals[0].state, "open");
  } else {
    assert.equal(mutation?.draft, false);
    assert.ok(kernel.pullRequestDraftFinished(mutation.id, mutation.draft, await forge.setDraft(mutation)).ok);
    assert.equal(pr.draft, false);
    assert.deepEqual(kernel.status().tasks[0].pullRequest, { state: "ready", url });
    assert.equal(kernel.status().goals[0].state, "ready");
    const notice = kernel.pendingEffects().find(effect => effect.kind === "send-message" && effect.id === "notice-2");
    assert.ok(notice?.kind === "send-message" && notice.message.kind === "notice");
    assert.equal(notice.message.text, `Goal ready; pull request ${url}.`);
  }
});

const passedCheck = { name: "Tests", url: "https://example.test/tests", status: "passed" } as const;
const laterCheck = { name: "Lint", url: "https://example.test/lint", status: "passed" } as const;
const failingCheck = { name: "Build", url: "https://example.test/build", status: "failed" } as const;
const pendingCheck = { ...passedCheck, status: "pending" } as const;

async function startForgeReads(t: Parameters<typeof setup>[0], path?: string, inspected = true) {
  const delivered = "2".repeat(40);
  const { kernel, record, clock, repository, forge, pr, options, reruns, setCI } = await deliverDraft(t, commit, delivered, path);
  clock.advance(15_000); // The limits start at draft delivery, not workflow inspection or the first read.
  const inspection = kernel.pendingEffects().find(effect => effect.kind === "inspect-workflows")!;
  if (inspected) assert.ok(kernel.workflowsInspected(inspection.id, ["on: push"]).ok);
  const poll = () => kernel.pendingEffects().find(effect => effect.kind === "read-ci");
  return { kernel, record, clock, forge, pr, options, reruns, poll, async read(results: readonly CIResult[], returnedCommit = delivered) {
    setCI(repository, returnedCommit, results);
    const effect = poll();
    assert.ok(effect);
    assert.equal(effect.commit, delivered);
    const reply = await forge.readCI({ repository: effect.repository, commit: returnedCommit });
    assert.ok(kernel.ciReadFinished(effect.id, effect.readAt, reply).ok);
    return kernel.status().tasks[0].pullRequest;
  } };
}

test("a newly appearing CI result delays readiness until the result set is stable", async t => {
  const { kernel, clock, forge, pr, poll, read } = await startForgeReads(t);
  const pending = { state: "draft", url: pr.url, forgeGate: "pending" };
  assert.deepEqual(await read([passedCheck]), pending);
  clock.advance(29_999);
  assert.equal(poll(), undefined);
  clock.advance(1);
  assert.deepEqual(await read([passedCheck, laterCheck]), pending);
  clock.advance(30_000);
  assert.deepEqual(await read([laterCheck, passedCheck]), { ...pending, forgeGate: "passed" });
  const beforeWaive = { status: kernel.status(), effects: kernel.pendingEffects() };
  assert.deepEqual(kernel.waiveForgeGate({ goalId: "goal-1", commit: "2".repeat(40) }), { ok: false, reason: "forge-gate-passed" });
  assert.deepEqual({ status: kernel.status(), effects: kernel.pendingEffects() }, beforeWaive);
  const ready = kernel.pendingEffects().find(effect => effect.kind === "set-pull-request-draft")!;
  assert.equal(ready.draft, false);
  assert.ok(kernel.pullRequestDraftFinished(ready.id, ready.draft, await forge.setDraft(ready)).ok);
  assert.equal(kernel.status().goals[0].state, "ready");
  clock.advance(30_000);
  assert.equal(poll(), undefined);
});

const readError = { error: "GitHub API call failed" };

for (const later of ["passing", "missing"] as const) test(`CI read errors past the first-result limit leave the Gate waiting; ${later} results then decide it`, async t => {
  const root = mkdtempSync(testRootPrefix());
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "record.sqlite");
  const { kernel, clock, pr, poll, read } = await startForgeReads(t, path);
  const waiting = { state: "draft", url: pr.url, forgeGate: "waiting" };
  const fail = () => {
    const effect = poll()!;
    assert.ok(kernel.ciReadFinished(effect.id, effect.readAt, readError).ok);
    assert.deepEqual(kernel.status().tasks[0].pullRequest, { ...waiting, forgeGateError: readError.error });
  };
  fail();
  clock.advance(29_999);
  assert.equal(poll(), undefined);
  clock.advance(1);
  fail();
  clock.advance(600_000);
  fail();
  const reopened = openRecord(path);
  try { assert.deepEqual(reopened.pullRequestStatus("task-1"), { ...waiting, forgeGateError: readError.error }); }
  finally { reopened.close(); }
  clock.advance(30_000);
  if (later === "missing") {
    assert.deepEqual(await read([]), { ...waiting, forgeGate: "failed", forgeGateFailure: { reason: "first-result-timeout", results: [] } });
    return;
  }
  assert.deepEqual(await read([passedCheck]), { ...waiting, forgeGate: "pending" });
  clock.advance(30_000);
  assert.deepEqual(await read([passedCheck]), { ...waiting, forgeGate: "passed" });
});

test("a CI read error between two matching reads neither counts as one nor discards the first", async t => {
  const { kernel, clock, pr, poll, read } = await startForgeReads(t);
  const pending = { state: "draft", url: pr.url, forgeGate: "pending" };
  assert.deepEqual(await read([passedCheck]), pending);
  clock.advance(30_000);
  const effect = poll()!;
  assert.ok(kernel.ciReadFinished(effect.id, effect.readAt, readError).ok);
  assert.deepEqual(kernel.status().tasks[0].pullRequest, { ...pending, forgeGateError: readError.error });
  clock.advance(30_000);
  assert.deepEqual(await read([passedCheck]), { ...pending, forgeGate: "passed" });
});

test("a CI read error at the completion limit fails the Gate only after a successful read", async t => {
  const { kernel, clock, pr, poll, read } = await startForgeReads(t);
  const pending = { state: "draft", url: pr.url, forgeGate: "pending" };
  await read([pendingCheck]);
  clock.advance(7_185_000);
  const effect = poll()!;
  assert.ok(kernel.ciReadFinished(effect.id, effect.readAt, readError).ok);
  assert.deepEqual(kernel.status().tasks[0].pullRequest, { ...pending, forgeGateError: readError.error });
  clock.advance(30_000);
  assert.deepEqual(await read([pendingCheck]), { ...pending, forgeGate: "failed",
    forgeGateFailure: { reason: "completion-timeout", results: [] } });
});

test("sending a Task back drops the error of a CI read that is no longer retried", async t => {
  const { kernel, pr, poll } = await startForgeReads(t);
  const effect = poll()!;
  assert.ok(kernel.ciReadFinished(effect.id, effect.readAt, readError).ok);
  assert.ok(kernel.applyReport(chiefLaunch, { version: 1, kind: "send-back-task", sequence: 1, taskId: "task-1", instructions: "Revise it" }).ok);
  assert.deepEqual(kernel.status().tasks[0].pullRequest, { state: "draft", url: pr.url });
});

test("only a failed forge Gate at the current delivered commit can be waived once", async t => {
  const { kernel, record, clock, forge, pr, read } = await startForgeReads(t);
  const input = { goalId: "goal-1", commit: "2".repeat(40) };
  const rejectsUnchanged = (reason: string, command = input) => {
    const snapshot = () => ({ status: kernel.status(), events: record.events(), effects: kernel.pendingEffects() });
    const before = snapshot();
    assert.deepEqual(kernel.waiveForgeGate(command), { ok: false, reason });
    assert.deepEqual(snapshot(), before);
  };
  rejectsUnchanged("unknown-goal", { ...input, goalId: "absent" });
  rejectsUnchanged("forge-gate-waiting");
  await read([pendingCheck]);
  rejectsUnchanged("forge-gate-pending");
  clock.advance(30_000);
  await read([failingCheck]);
  rejectsUnchanged("commit-mismatch", { ...input, commit });
  assert.ok(kernel.waiveForgeGate(input).ok);
  rejectsUnchanged("forge-gate-already-waived");
  const waiver = { commit: input.commit, author: "user", at: clock.now() };
  assert.deepEqual(kernel.status().tasks[0].pullRequest, { state: "draft", url: pr.url, forgeGate: "waived", forgeGateWaiver: waiver });
  assert.equal(kernel.status().goals[0].state, "open");
  const mutations = kernel.pendingEffects().filter(effect => effect.kind === "set-pull-request-draft");
  assert.equal(mutations.length, 1);
  const [effect] = mutations;
  assert.equal(effect.draft, false);
  assert.ok(kernel.pullRequestDraftFinished(effect.id, false, await forge.setDraft(effect)).ok);
  assert.equal(kernel.status().goals[0].state, "ready");
  assert.equal(pr.draft, false);
  rejectsUnchanged("forge-gate-already-waived");
  const notices = kernel.pendingEffects().flatMap(effect => effect.kind === "send-message" && effect.agentId === "chief" &&
    effect.message.kind === "notice" && effect.message.text.startsWith("Goal ready;") ? [effect.message.text] : []);
  assert.deepEqual(notices, [`Goal ready; pull request ${pr.url}.`]);
  assert.equal(record.events().filter(event => event.kind === "forge-gate-waived").length, 1);
});

test("Chief reads the forge Gate and the pull request's link and state", async t => {
  const { kernel, clock, forge, pr, read } = await startForgeReads(t);
  const { url } = pr;
  const listed = () => {
    const reply = kernel.listGoals(chiefLaunch);
    assert.ok(reply.ok);
    const { push, pullRequest } = reply.value.goals[0].task;
    assert.deepEqual(push, { state: "pushed", branch: start.branch, commit: "2".repeat(40) });
    return pullRequest;
  };
  assert.deepEqual(listed(), { state: "draft", url, forgeGate: "waiting" });
  // The reply leaves out the failing results, whose number has no limit.
  await read(Array.from({ length: 200 }, (_, i) => ({ ...failingCheck, name: `${failingCheck.name} ${i} ${"x".repeat(100)}` })));
  assert.deepEqual(listed(), { state: "draft", url, forgeGate: "failed" });
  assert.ok(kernel.waiveForgeGate({ goalId: "goal-1", commit: "2".repeat(40) }).ok);
  const effect = kernel.pendingEffects().find(effect => effect.kind === "set-pull-request-draft")!;
  assert.ok(kernel.pullRequestDraftFinished(effect.id, false, { error: "GitHub API call failed" }).ok);
  assert.deepEqual(listed(), { state: "retrying", url, forgeGate: "waived" });
  clock.advance(30_000);
  assert.ok(kernel.pullRequestDraftFinished(effect.id, false, await forge.setDraft(effect)).ok);
  assert.deepEqual(listed(), { state: "ready", url, forgeGate: "waived" });
});

test("the reply with 20 GitHub Goals fits one frame or is marked as truncated", async t => {
  const { kernel, record, options } = await startForgeReads(t);
  options.newId = randomUUID;
  const repository = "https://github.com/owner/project.git";
  for (let i = 2; i <= 20; i++) {
    const created = kernel.createGoal({ ...goalInput, title: `Change ${i}`, repository: { ...start, repository, branch: `fix/change-${i}` } });
    assert.ok(created.ok);
    const { taskId } = created.value;
    const work = record.workRepository(taskId)!;
    const effect = (kind: string) => kernel.pendingEffects().find(effect => effect.kind === kind &&
      ("workRepositoryId" in effect ? effect.workRepositoryId === work.id : "taskId" in effect && effect.taskId === taskId))!;
    assert.ok(kernel.checkoutFinished(effect("fetch-checkout").id, { ...preparedCheckout, repository }).ok);
    const attempt = kernel.dispatch(taskId, []);
    assert.ok(attempt.ok);
    assert.ok(kernel.reportOutcome({ agentId: attempt.value.agentId, launchNumber: 1 },
      { attemptId: attempt.value.id, result: "done", summary: "Changed it", commit: "3".repeat(40) }).ok);
    assert.ok(kernel.copyCommitFinished(effect("copy-commit").id, acceptedCopy).ok);
    assert.ok(kernel.pushBranchFinished(effect("push-branch").id, { status: "pushed" }).ok);
    assert.ok(kernel.pullRequestFinished(effect("deliver-pull-request").id,
      { number: i, nodeId: `PR_${i}`, url: `https://github.com/owner/project/pull/${i}` }).ok);
  }
  const reply = kernel.listGoals(chiefLaunch);
  assert.ok(reply.ok);
  assert.ok(Buffer.byteLength(encode(reply.value)) - 1 <= maxFrameBytes);
  assert.equal(reply.value.truncated, reply.value.goals.length < 20);
  assert.ok(reply.value.goals.length >= 10);
  assert.ok(reply.value.goals.every(({ task }) => task.push && task.pullRequest?.url));
});

test("a GitHub Goal's title and branch cannot hold an ID that Teg issued", async t => {
  const { kernel, record, options, repository } = await deliverDraft(t, commit, "2".repeat(40));
  options.newId = randomUUID;
  const snapshot = () => ({ status: kernel.status(), events: record.events(), effects: record.pendingEffects() });
  const before = snapshot();
  const create = (title: string, branch: string, keepLocal = false) =>
    kernel.createGoal({ ...goalInput, title, repository: { ...start, repository, branch, keepLocal } });
  for (const id of ["goal-1", "task-1", "attempt-1", "agent-1", "chief"]) for (const text of [id, id.toUpperCase()]) {
    assert.deepEqual(create(`Follow up ${text}`, "fix/other"), { ok: false, reason: "invalid-title" });
    assert.deepEqual(create("Follow up", `fix/${text}-again`), { ok: false, reason: "invalid-branch" });
  }
  assert.deepEqual(snapshot(), before);
  assert.ok(create("Follow up", "fix/task-1-again", true).ok);
});

const rerunCommand = { version: 1, kind: "rerun-failed-ci", sequence: 1, taskId: "task-1" } as const;
const failingRun = { ...failingCheck, run: { id: 101, attempt: 2 } };
const chiefLaunch = { agentId: "chief", launchNumber: 1 };

test("a revised pull request needs a new Gate and only its current commit can be accepted", async t => {
  const { kernel, clock, forge, pr, read } = await startForgeReads(t);
  const taskId = "task-1";
  const goalId = "goal-1";
  const original = "2".repeat(40);
  const revised = "3".repeat(40);
  const specialist = { agentId: "agent-1", launchNumber: 1 };
  await read([failingCheck]);
  const logs = kernel.pendingEffects().find(effect => effect.kind === "fetch-forge-logs")!;
  assert.ok(kernel.forgeLogsFetched(logs.id, {}).ok);
  assert.ok(kernel.waiveForgeGate({ goalId, commit: original }).ok);
  const ready = kernel.pendingEffects().find(effect => effect.kind === "set-pull-request-draft")!;
  assert.ok(kernel.pullRequestDraftFinished(ready.id, false, await forge.setDraft(ready)).ok);

  const workspace = kernel.pendingEffects().find(effect => effect.kind === "create-workspace")!;
  assert.ok(kernel.workspaceCreated(workspace.id, workspace).ok);
  const model = kernel.pendingEffects().find(effect => effect.kind === "model-token" && effect.targets.some(target => target.agentId === specialist.agentId))!;
  assert.ok(kernel.modelTokenFinished(model.id, { expires: clock.now() + 600_000 }).ok);
  assert.ok(kernel.hello(specialist).ok);
  assert.ok(kernel.applyReport(chiefLaunch, { version: 1, kind: "send-back-task", sequence: 1, taskId, instructions: "Revise it." }).ok);
  assert.deepEqual(kernel.waiveForgeGate({ goalId, commit: original }), { ok: false, reason: "commit-mismatch" });
  const dispatch = kernel.dispatch(taskId, [specialist.agentId]);
  assert.ok(dispatch.ok);
  assert.ok(kernel.reportOutcome(specialist, { attemptId: dispatch.value.id, result: "done", summary: "Revised", commit: revised }).ok);
  const copy = kernel.pendingEffects().find(effect => effect.kind === "copy-commit")!;
  assert.ok(kernel.copyCommitFinished(copy.id, acceptedCopy).ok);
  const draft = kernel.pendingEffects().find(effect => effect.kind === "set-pull-request-draft")!;
  assert.ok(draft.draft);
  assert.ok(kernel.pullRequestDraftFinished(draft.id, true, await forge.setDraft(draft)).ok);
  const push = kernel.pendingEffects().find(effect => effect.kind === "push-branch")!;
  assert.equal(push.commit, revised);
  assert.ok(kernel.pushBranchFinished(push.id, { status: "pushed" }).ok);
  const delivery = kernel.pendingEffects().find(effect => effect.kind === "deliver-pull-request")!;
  assert.ok(kernel.pullRequestFinished(delivery.id, { number: pr.number, nodeId: pr.nodeId, url: pr.url }).ok);
  assert.ok(kernel.workflowsInspected(delivery.id, ["on: push"]).ok);
  assert.deepEqual(kernel.waiveForgeGate({ goalId, commit: original }), { ok: false, reason: "commit-mismatch" });
  assert.deepEqual(kernel.waiveForgeGate({ goalId, commit: revised }), { ok: false, reason: "forge-gate-waiting" });
  assert.deepEqual(kernel.status().tasks[0].pullRequest, { state: "draft", url: pr.url, forgeGate: "waiting" });
  assert.equal(kernel.status().goals[0].state, "open");
  for (let i = 0; i < 2; i++) {
    clock.advance(30_000);
    const poll = kernel.pendingEffects().find(effect => effect.kind === "read-ci")!;
    assert.ok(kernel.ciReadFinished(poll.id, poll.readAt, { commit: revised, results: [passedCheck] }).ok);
  }
  const markReady = kernel.pendingEffects().find(effect => effect.kind === "set-pull-request-draft")!;
  assert.ok(kernel.pullRequestDraftFinished(markReady.id, false, await forge.setDraft(markReady)).ok);
  assert.deepEqual(kernel.acceptGoal({ goalId }), { ok: false, reason: "commit-required" });
  assert.deepEqual(kernel.acceptGoal({ goalId, commit }), { ok: false, reason: "commit-mismatch" });
  assert.deepEqual(kernel.acceptGoal({ goalId, commit: original }), { ok: false, reason: "commit-mismatch" });
  assert.ok(kernel.acceptGoal({ goalId, commit: revised }).ok);
});

test("a waiver supersedes a requested rerun even if its result arrives later", async t => {
  const { kernel, read } = await startForgeReads(t);
  await read([failingRun]);
  assert.ok(kernel.applyReport(chiefLaunch, rerunCommand).ok);
  const rerun = kernel.pendingEffects().find(effect => effect.kind === "rerun-failed-ci")!;
  assert.ok(kernel.waiveForgeGate({ goalId: "goal-1", commit: "2".repeat(40) }).ok);
  assert.ok(kernel.ciRerunFinished(rerun.id, rerun.rerunId, [{ started: true }]).ok);
  assert.ok(!kernel.pendingEffects().some(effect => effect.kind === "rerun-failed-ci" || effect.kind === "read-ci"));
  assert.ok(kernel.pendingEffects().some(effect => effect.kind === "set-pull-request-draft" && !effect.draft));
});

for (const outcome of ["passed", "timed out"] as const) test(`a forge Gate rerun ${outcome} on new results only`, async t => {
  const { kernel, clock, forge, pr, poll, read, reruns } = await startForgeReads(t);
  const anotherRun = { ...failingRun, name: "Deploy", url: "https://example.test/deploy", run: { id: 102, attempt: 1 } };
  await read([failingRun, anotherRun]);
  clock.advance(7_200_000); // A rerun gets its own full completion limit.
  assert.equal(kernel.applyReport({ agentId: "agent-1", launchNumber: 1 }, rerunCommand).ok, false);
  assert.ok(kernel.applyReport(chiefLaunch, rerunCommand).ok);
  assert.ok(kernel.applyReport(chiefLaunch, rerunCommand).ok);
  const effects = kernel.pendingEffects().filter(effect => effect.kind === "rerun-failed-ci");
  assert.equal(effects.length, 1);
  const effect = effects[0];
  const results = await Promise.all(effect.runs.map(run => forge.rerunFailedJobs({ ...effect, run })));
  assert.deepEqual(reruns.map(({ run }) => run), [failingRun.run, anotherRun.run]);
  assert.ok(kernel.ciRerunFinished(effect.id, effect.rerunId, results).ok);
  const pending = { state: "draft", url: pr.url, forgeGate: "pending", forgeRerun: { state: "started", at: clock.now() } };
  assert.deepEqual(kernel.status().tasks[0].pullRequest, pending);
  assert.deepEqual(await read([failingRun, passedCheck]), pending); // The listing can still return old attempts.
  assert.equal(poll(), undefined);
  if (outcome === "passed") {
    const passed = [failingRun, anotherRun].map(result => ({ ...result, status: "passed" as const,
      run: { ...result.run, attempt: result.run.attempt + 1 } }));
    clock.advance(30_000);
    assert.deepEqual(await read(passed.slice(0, 1)), pending); // One rerun is still missing.
    clock.advance(30_000);
    assert.deepEqual(await read(passed), pending);
    clock.advance(30_000);
    assert.deepEqual(await read(passed), { ...pending, forgeGate: "passed" });
    assert.ok(kernel.pendingEffects().some(effect => effect.kind === "set-pull-request-draft" && !effect.draft));
    assert.equal(kernel.applyReport(chiefLaunch, { ...rerunCommand, sequence: 2 }).ok, false);
  } else {
    clock.advance(7_199_999);
    assert.deepEqual(await read([]), pending);
    clock.advance(1);
    assert.deepEqual(await read([]), { ...pending, forgeGate: "failed",
      forgeGateFailure: { reason: "completion-timeout", results: [] } });
  }
  assert.equal(poll(), undefined);
  assert.ok(!kernel.pendingEffects().some(effect => effect.kind === "rerun-failed-ci"));
});

test("a second rerun still waits for the missing result of the first rerun", async t => {
  const { kernel, clock, forge, read } = await startForgeReads(t);
  const anotherRun = { ...failingRun, name: "Deploy", url: "https://example.test/deploy", run: { id: 102, attempt: 1 } };
  const rerun = async (sequence: number) => {
    assert.ok(kernel.applyReport(chiefLaunch, { ...rerunCommand, sequence }).ok);
    const effect = kernel.pendingEffects().find(effect => effect.kind === "rerun-failed-ci")!;
    const replies = await Promise.all(effect.runs.map(run => forge.rerunFailedJobs({ ...effect, run })));
    assert.ok(kernel.ciRerunFinished(effect.id, effect.rerunId, replies).ok);
  };
  await read([failingRun, anotherRun]);
  await rerun(1);
  clock.advance(7_200_000);
  await read([{ ...failingRun, run: { id: 101, attempt: 3 } }]);
  await rerun(2);
  const passed = { ...failingRun, status: "passed" as const, run: { id: 101, attempt: 4 } };
  await read([passed]);
  clock.advance(30_000);
  assert.equal((await read([passed]))?.state, "draft");
  assert.ok(!kernel.pendingEffects().some(effect => effect.kind === "set-pull-request-draft"));
});

test("replaying a CI rerun effect after restart adopts an attempt already running again", async t => {
  const root = mkdtempSync(testRootPrefix());
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "record.sqlite");
  let close: () => void = () => {};
  t.after(() => close());
  const { kernel, forge, options, read, reruns } = await startForgeReads({ after(fn) { close = fn; } }, path);
  await read([failingRun]);
  assert.ok(kernel.applyReport(chiefLaunch, rerunCommand).ok);
  const effect = kernel.pendingEffects().find(effect => effect.kind === "rerun-failed-ci")!;
  const run = effect.runs[0];
  assert.deepEqual(await forge.rerunFailedJobs({ ...effect, run }), { started: true });
  close(); // GitHub accepted the rerun before the kernel recorded the result.
  const record = openRecord(path);
  close = () => record.close();
  const restarted = createKernel(record, options);
  assert.ok(restarted.applyReport(chiefLaunch, rerunCommand).ok);
  assert.deepEqual(restarted.pendingEffects().filter(effect => effect.kind === "rerun-failed-ci"), [effect]);
  const reply = await forge.rerunFailedJobs({ ...effect, run });
  assert.equal(reruns.length, 1);
  assert.ok(restarted.ciRerunFinished(effect.id, effect.rerunId, [reply]).ok);
  assert.ok(restarted.pendingEffects().some(effect => effect.kind === "read-ci"));
});

test("a refused rerun leaves the Gate failed; sending the Task back cancels a queued retry", async t => {
  const { kernel, read, poll } = await startForgeReads(t);
  const failed = await read([failingRun]);
  assert.ok(kernel.applyReport(chiefLaunch, rerunCommand).ok);
  const first = kernel.pendingEffects().find(effect => effect.kind === "rerun-failed-ci")!;
  assert.ok(kernel.ciRerunFinished(first.id, first.rerunId, [{ error: "Run in progress" }]).ok);
  assert.deepEqual(kernel.status().tasks[0].pullRequest, { ...failed, forgeRerun: { state: "refused", error: "Run 101: Run in progress" } });
  assert.equal(poll(), undefined);
  assert.ok(kernel.applyReport(chiefLaunch, { ...rerunCommand, sequence: 2 }).ok);
  const second = kernel.pendingEffects().find(effect => effect.kind === "rerun-failed-ci")!;
  assert.notEqual(second.rerunId, first.rerunId);
  assert.ok(kernel.applyReport(chiefLaunch, { version: 1, kind: "send-back-task", sequence: 3,
    taskId: "task-1", instructions: "Fix the build." }).ok);
  assert.ok(kernel.ciRerunFinished(second.id, second.rerunId, [{ started: true }]).ok);
  assert.ok(!kernel.pendingEffects().some(effect => effect.kind === "rerun-failed-ci"));
  assert.deepEqual(kernel.applyReport(chiefLaunch, { ...rerunCommand, sequence: 4 }), { ok: false, reason: "ci-not-rerunnable" });
  assert.equal(poll(), undefined);
});

test("a failed forge Gate queues one notice after the pending log fetch survives a restart", async t => {
  const root = mkdtempSync(testRootPrefix());
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "record.sqlite");
  let close: () => void = () => {};
  t.after(() => close());
  const delivered = "2".repeat(40);
  const { kernel, options, pr } = await deliverDraft({ after(fn) { close = fn; } }, commit, delivered, path);
  const inspection = kernel.pendingEffects().find(effect => effect.kind === "inspect-workflows")!;
  assert.ok(kernel.workflowsInspected(inspection.id, ["on: push"]).ok);
  const poll = kernel.pendingEffects().find(effect => effect.kind === "read-ci")!;
  const result = { commit: delivered, results: [{ ...failingCheck, conclusion: "timed_out", failingJobs: [{ id: 8, name: "unit" }] }] };
  assert.ok(kernel.ciReadFinished(poll.id, poll.readAt, result).ok);
  assert.ok(kernel.ciReadFinished(poll.id, poll.readAt, result).ok);
  const fetches = kernel.pendingEffects().filter(effect => effect.kind === "fetch-forge-logs");
  assert.equal(fetches.length, 1);
  assert.deepEqual(fetches[0].jobIds, [8]);
  assert.equal(kernel.pendingEffects().filter(effect => effect.kind === "send-message" && effect.message.kind === "notice").length, 1);
  close();
  const restartedRecord = openRecord(path);
  close = () => restartedRecord.close();
  const restarted = createKernel(restartedRecord, options);
  assert.deepEqual(restarted.pendingEffects().filter(effect => effect.kind === "fetch-forge-logs"), fetches);
  assert.ok(restarted.forgeLogsFetched(fetches[0].id, { 8: "tail\n" }).ok);
  assert.ok(restarted.forgeLogsFetched(fetches[0].id, { 8: null }).ok);
  const notices = restarted.pendingEffects().filter(effect => effect.kind === "send-message" && effect.message.kind === "notice");
  assert.equal(notices.length, 2);
  const notice = notices[1];
  assert.ok(notice.kind === "send-message" && notice.message.kind === "notice");
  assert.ok(notice.message.text.includes(pr.url));
  assert.match(notice.message.text, /Build \[timed_out\]/);
  assert.ok(!notice.message.text.includes("log unavailable"));
  const chief = restarted.status().agents.find(agent => agent.roleKind === "chief")!;
  assert.ok(restarted.messageSent(chief, notice.id).ok);
  assert.ok(restarted.acknowledgeMessage(chief, notice.id).ok);
  close();
  const finalRecord = openRecord(path);
  close = () => finalRecord.close();
  const final = createKernel(finalRecord, options);
  assert.ok(final.ciReadFinished(poll.id, poll.readAt, result).ok);
  assert.ok(final.forgeLogsFetched(fetches[0].id, { 8: "tail\n" }).ok);
  assert.ok(!final.pendingEffects().some(effect => effect.kind === "fetch-forge-logs" || effect.id === notice.id));
  assert.equal(finalRecord.events().filter(event => event.kind === "message-sent" && event.messageId === notice.id).length, 1);
});

for (const reason of ["ci-failed", "first-result-timeout", "completion-timeout"] as const) {
  test(`the forge Gate stops reading on ${reason}`, async t => {
    const { kernel, clock, pr, poll, read } = await startForgeReads(t);
    if (reason === "first-result-timeout") {
      // Even if an adapter supplies results for another commit, they do not count.
      assert.deepEqual(await read([passedCheck], commit), { state: "draft", url: pr.url, forgeGate: "waiting" });
      clock.advance(584_999);
      assert.deepEqual(await read([]), { state: "draft", url: pr.url, forgeGate: "waiting" });
      clock.advance(1);
    } else {
      assert.deepEqual(await read([failingCheck, pendingCheck]), { state: "draft", url: pr.url, forgeGate: "pending" });
      clock.advance(reason === "completion-timeout" ? 7_185_000 : 30_000);
    }
    const failed = reason === "first-result-timeout" ? [] : [failingCheck];
    const results = reason === "completion-timeout" ? [...failed, pendingCheck] :
      reason === "ci-failed" ? [...failed, { ...passedCheck, run: { id: 101, attempt: 1 } }] : failed;
    assert.deepEqual(await read(results), {
      state: "draft", url: pr.url, forgeGate: "failed",
      forgeGateFailure: { reason, results: failed.map(({ name, url }) => ({ name, url })) },
    });
    assert.equal(kernel.status().goals[0].state, "open");
    assert.ok(pr.draft);
    clock.advance(30_000);
    assert.equal(poll(), undefined);
    assert.ok(!kernel.pendingEffects().some(effect => effect.kind === "set-pull-request-draft"));
    assert.equal(kernel.applyReport(chiefLaunch, rerunCommand).ok, false);
    assert.ok(!kernel.pendingEffects().some(effect => effect.kind === "rerun-failed-ci"));
    const logs = kernel.pendingEffects().find(effect => effect.kind === "fetch-forge-logs")!;
    assert.ok(kernel.forgeLogsFetched(logs.id, {}).ok);
    const notice = kernel.pendingEffects().find(effect => effect.id === "failure-notice");
    assert.ok(notice?.kind === "send-message" && notice.message.kind === "notice");
    if (reason === "first-result-timeout") assert.match(notice.message.text, /first-result limit \(600000 ms\)/);
    else if (reason === "completion-timeout") assert.match(notice.message.text, /completion limit \(7200000 ms\)/);
    else assert.match(notice.message.text, /Forge Gate failed/);
  });
}

for (const summary of ["Notes about tEg", "Goal: goal-1", "Task: task-1", "Attempt: attempt-1", "Agent: agent-1"]) {
  for (const local of [false, true]) test(`done report with ${summary} is ${local ? "accepted locally" : "rejected for GitHub"}`, t => {
    const { kernel, record } = setup(t, ["task-1", "fetch-1", "agent-1", conversation, "workspace-1", "attempt-1", "message-1", "copy-1"]);
    const repository = local ? start.repository : "https://github.com/owner/project.git";
    assert.ok(kernel.createGoal({ ...goalInput, repository: { ...start, repository } }).ok);
    assert.ok(kernel.checkoutFinished("fetch-1", { ...preparedCheckout, repository }).ok);
    assert.ok(kernel.dispatch("task-1", []).ok);
    const specialist = { agentId: "agent-1", launchNumber: 1 };
    const report = { version: 1, kind: "report-outcome", sequence: 1, attemptId: "attempt-1", result: "done",
      summary, commit: "2".repeat(40) } as const;
    const result = kernel.applyReport(specialist, report);
    if (local) assert.ok(result.ok);
    else {
      assert.deepEqual(result, { ok: false, reason: "pull-request-summary-mentions-teg-or-id" });
      assert.equal(record.attempt("attempt-1")?.reported, null);
      assert.ok(!kernel.pendingEffects().some(effect => effect.kind === "copy-commit"));
      assert.ok(kernel.applyReport(specialist, { ...report, summary: "Improve integration strategy" }).ok);
    }
  });
}

for (const [metadata, reason] of [
  [{ ...acceptableCommit, author: { ...gitIdentity, name: "Someone else" } }, "invalid-commit-identity"],
  [{ ...acceptableCommit, committer: { ...gitIdentity, email: "different@example.invalid" } }, "invalid-commit-identity"],
  ...["Notes about tEg", "Goal: goal-1", "Task: task-1", "Attempt: attempt-1", "Agent: agent-1"].map(
    message => [{ ...acceptableCommit, message }, "invalid-commit-message"] as const),
] as const) test(`commit acceptance rejects ${metadata.message === acceptableCommit.message ? JSON.stringify(metadata) : metadata.message}`, t => {
  const { kernel, record } = setup(t, ["task-1", "fetch-1", "agent-1", conversation, "workspace-1", "attempt-1", "message-1", "copy-1"]);
  assert.ok(kernel.createGoal(goalInput).ok);
  assert.ok(kernel.checkoutFinished("fetch-1", preparedCheckout).ok);
  assert.ok(kernel.dispatch("task-1", []).ok);
  assert.ok(kernel.reportOutcome({ agentId: "agent-1", launchNumber: 1 },
    { attemptId: "attempt-1", result: "done", summary: "Changed it", commit: "2".repeat(40) }).ok);
  const before = record.task("task-1");
  const result = { status: "accepted", commits: [metadata, acceptableCommit] } as const;
  assert.ok(kernel.copyCommitFinished("copy-1", result).ok);
  assert.ok(kernel.copyCommitFinished("copy-1", result).ok);
  assert.equal(record.attempt("attempt-1")?.outcome, reason);
  assert.deepEqual(record.task("task-1"), before);
  assert.equal(kernel.status().goals[0].state, "open");
  assert.ok(!record.pendingEffects().some(effect => effect.kind === "deliver-branch"));
});

test("restart fails a Chief-managed attempt once and cancels its unacknowledged assignment", t => {
  const { kernel, record, roles } = setup(t, [...chiefIds, "task-1", ...launchIds, "attempt-1", "message-1", "notice-1",
    "effect-2", "attempt-2", "message-2"]);
  roles.set("lead", { kind: "chief", env: {} });
  assert.ok(kernel.ensureChief([]).ok);
  assert.ok(kernel.createGoal(plan).ok);
  assert.ok(kernel.dispatch("task-1", []).ok);
  assert.ok(kernel.modelTokenFinished("effect-1", { expires: 600_000 }).ok);
  assert.ok(kernel.blockCreated("effect-1", "block-1").ok);
  const identity = { agentId: "agent-1", launchNumber: 1 };
  assert.ok(kernel.hello(identity).ok);
  assert.ok(kernel.recoverAgents().ok);
  assert.ok(kernel.recoverAgents().ok);
  assert.equal(record.attempt("attempt-1")?.failureReason, "kernel-restart");
  assert.equal(record.task("task-1")?.state, "failed");
  assert.deepEqual(kernel.pendingEffects().filter(effect => effect.kind === "send-message").map(effect => effect.agentId), ["chief"]);
  assert.ok(kernel.stopBlockClosed(identity).ok);
  assert.ok(kernel.recoverAgents().ok);
  assert.ok(kernel.stopDisconnected(identity).ok);
  assert.ok(kernel.resumeWaitingAgents([]).ok);
  assert.equal(record.agent(identity.agentId)?.state, "stopped");
  assert.ok(kernel.applyReport(chiefLaunch, { version: 1, kind: "send-back-task", sequence: 1,
    taskId: "task-1", instructions: "Finish the draft" }).ok);
  const retry = kernel.dispatch("task-1", []);
  assert.ok(retry.ok);
  assert.equal(retry.value.agentId, identity.agentId);
  assert.equal(record.agent(identity.agentId)?.launchNumber, 2);
});

test("a settled attempt without an outcome fails only after its Task message and refuses a late outcome", t => {
  const { kernel, record, roles } = setup(t, [...chiefIds, "task-1", ...launchIds, "attempt-1", "message-1", "notice-1"]);
  roles.set("lead", { kind: "chief", env: {} });
  assert.ok(kernel.ensureChief([]).ok);
  assert.ok(kernel.createGoal(plan).ok);
  assert.ok(kernel.dispatch("task-1", []).ok);
  assert.ok(kernel.modelTokenFinished("effect-1", { expires: 600_000 }).ok);
  assert.ok(kernel.blockCreated("effect-1", "block-1").ok);
  const identity = { agentId: "agent-1", launchNumber: 1 };
  assert.ok(kernel.hello(identity).ok);
  const settle = (sequence: number, lastMessageId: string | null) => kernel.applyReport(identity,
    { ...identity, version: 1, kind: "agent-settled", sequence, lastMessageId, error: false });
  record.transaction(tx => {
    tx.requestMessage(identity.agentId, { version: 1, kind: "notice", id: "earlier-notice", goalId: "goal-1", taskId: "task-1", text: "Earlier work" });
    return { ok: true };
  });
  assert.ok(kernel.messageSent(identity, "earlier-notice").ok);
  assert.ok(kernel.acknowledgeMessage(identity, "earlier-notice").ok);
  assert.ok(settle(1, "earlier-notice").ok);
  assert.equal(record.attempt("attempt-1")?.outcome, null);
  assert.ok(kernel.messageSent(identity, "message-1").ok);
  assert.ok(settle(2, "earlier-notice").ok);
  assert.equal(record.attempt("attempt-1")?.outcome, null);
  assert.ok(kernel.acknowledgeMessage(identity, "message-1").ok);
  assert.ok(settle(3, "message-1").ok);
  assert.ok(settle(3, "message-1").ok);
  assert.equal(record.attempt("attempt-1")?.outcome, "failed");
  assert.equal(record.attempt("attempt-1")?.reported, null);
  assert.equal(kernel.status().tasks[0].state, "failed");
  assert.equal(kernel.status().tasks[0].failureReason, "stopped-without-report");
  const notices = kernel.pendingEffects().filter(effect => effect.kind === "send-message" && effect.agentId === "chief");
  assert.equal(notices.length, 1);
  const [notice] = notices;
  assert.ok(notice.kind === "send-message" && notice.message.kind === "notice");
  assert.match(notice.message.text, /Agent stopped without reporting/);
  const late = { attemptId: "attempt-1", result: "done", summary: "Too late" } as const;
  assert.equal(kernel.applyReport(identity, { ...late, version: 1, kind: "report-outcome", sequence: 4 }).ok, false);
  assert.equal(record.attempt("attempt-1")?.reported, null);
  assert.equal(record.events().filter(event => event.kind === "attempt-failed").length, 1);
  assert.ok(kernel.pendingEffects().some(effect => effect.kind === "stop-agent" && effect.agentId === identity.agentId));
});

test("a Specialist waits for its commit and latest answer before stopping and resumes a queued notice", t => {
  const { kernel, record } = setup(t, ["task-1", "fetch-1", "agent-1", conversation, "workspace-1", "attempt-1",
    "message-1", "effect-1", "copy-1", "delivery-1", "effect-2"]);
  assert.ok(kernel.createGoal(goalInput).ok);
  assert.ok(kernel.checkoutFinished("fetch-1", preparedCheckout).ok);
  assert.ok(kernel.dispatch("task-1", []).ok);
  assert.ok(kernel.workspaceCreated("workspace-1", { path: "/workspaces/agent-1", branch: "teg/task-1/agent-1",
    gitDir: preparedCheckout.gitDir }).ok);
  assert.ok(kernel.modelTokenFinished("effect-1", { expires: 600_000 }).ok);
  assert.ok(kernel.blockCreated("effect-1", "block-1").ok);
  const identity = { agentId: "agent-1", launchNumber: 1 };
  assert.ok(kernel.hello(identity).ok);
  const deliver = (id: string, launch = identity) => {
    assert.ok(kernel.messageSent(launch, id).ok);
    assert.ok(kernel.acknowledgeMessage(launch, id).ok);
  };
  const notice = (id: string) => record.transaction(tx => {
    tx.requestMessage(identity.agentId, { version: 1, kind: "notice", id, goalId: "goal-1", taskId: "task-1", text: "Follow up" });
    return { ok: true };
  });
  const settle = (sequence: number, lastMessageId: string) => kernel.applyReport(identity,
    { ...identity, version: 1, kind: "agent-settled", sequence, lastMessageId, error: false });
  const stop = () => {
    assert.ok(kernel.requestIdleStops().ok);
    return kernel.pendingEffects().find(effect => effect.kind === "stop-agent");
  };
  deliver("message-1");
  assert.ok(kernel.applyReport(identity, { version: 1, kind: "report-outcome", sequence: 1,
    attemptId: "attempt-1", result: "done", summary: "Changed it", commit: "2".repeat(40) }).ok);
  assert.ok(settle(2, "message-1").ok);
  assert.equal(stop(), undefined);
  assert.equal(record.attempt("attempt-1")?.outcome, null);
  notice("notice-1");
  deliver("notice-1");
  assert.ok(kernel.copyCommitFinished("copy-1", acceptedCopy).ok);
  assert.equal(record.attempt("attempt-1")?.outcome, "done");
  assert.ok(settle(3, "message-1").ok); // An in-flight report from before the notice cannot stop this launch.
  assert.equal(stop(), undefined);
  assert.ok(settle(4, "notice-1").ok);
  assert.equal(stop()?.blockClosed, 0);
  assert.ok(kernel.stopBlockClosed(identity).ok);
  assert.equal(stop()?.blockClosed, 1);
  assert.notEqual(record.agent(identity.agentId)?.state, "stopped");
  assert.equal(kernel.launch({ agentId: identity.agentId }).ok, false);
  notice("notice-2");
  assert.ok(kernel.resumeWaitingAgents([identity.agentId]).ok);
  assert.equal(record.agent(identity.agentId)?.launchNumber, 1);
  assert.ok(kernel.stopDisconnected(identity).ok);
  assert.equal(record.agent(identity.agentId)?.state, "stopped");
  assert.equal(record.agent(identity.agentId)?.blockId, null);
  assert.ok(kernel.resumeWaitingAgents([]).ok);
  assert.ok(kernel.resumeWaitingAgents([]).ok);
  const resumed = { ...identity, launchNumber: 2 };
  assert.ok(kernel.modelTokenFinished("effect-2", { expires: 600_000 }).ok);
  assert.ok(kernel.blockCreated("effect-2", "block-2").ok);
  assert.ok(kernel.hello(resumed).ok);
  const deliveries = () => kernel.pendingEffects().filter(effect => effect.kind === "send-message").map(effect => effect.id);
  assert.deepEqual(deliveries(), ["notice-2"]);
  deliver("notice-2", resumed);
  assert.deepEqual(deliveries(), []);
  assert.ok(kernel.applyReport(resumed, { ...identity, version: 1, kind: "agent-settled", sequence: 5,
    lastMessageId: "notice-2", error: false }).ok);
  assert.equal(stop(), undefined);
});

for (const scenario of ["local delivered", "local pending", "forge retrying", "forge stopped"] as const) test(`Chief sends repository work back with ${scenario} delivery`, t => {
  const forge = scenario.startsWith("forge");
  const repository = forge ? "https://github.com/owner/project.git" : start.repository;
  const { kernel, record, roles } = setup(t, ["task-1", "fetch-1", "agent-1", conversation, "workspace-1",
    "attempt-1", "message-1", "effect-1", "copy-1", "delivery-1", ...chiefIds,
    "other", "c11a1b37-7cea-4f4a-9a05-de7df8010303", "other-launch", "attempt-2", "message-2", "copy-2", "notice-2",
    "delivery-2", "notice-3"]);
  assert.ok(kernel.createGoal({ ...goalInput, repository: { ...start, repository } }).ok);
  assert.ok(kernel.checkoutFinished("fetch-1", { ...preparedCheckout, repository }).ok);
  assert.ok(kernel.dispatch("task-1", []).ok);
  const specialist = { agentId: "agent-1", launchNumber: 1 };
  const workspace = { path: "/workspaces/agent-1", branch: "teg/task-1/agent-1", gitDir: preparedCheckout.gitDir };
  assert.ok(kernel.workspaceCreated("workspace-1", workspace).ok);
  assert.ok(kernel.modelTokenFinished("effect-1", { expires: 600_000 }).ok);
  assert.ok(kernel.hello(specialist).ok);
  const first = "2".repeat(40);
  assert.ok(kernel.reportOutcome(specialist, { attemptId: "attempt-1", result: "done", summary: "First change", commit: first }).ok);
  assert.ok(kernel.copyCommitFinished("copy-1", acceptedCopy).ok);
  const delivery = { branch: start.branch, gitDir: workspace.gitDir, commit: first };
  if (scenario === "local delivered") assert.ok(kernel.branchDelivered("delivery-1", delivery).ok);
  if (forge) {
    assert.ok(kernel.pushBranchFinished("delivery-1", { status: "push-failed" }).ok);
    assert.ok(!kernel.pendingEffects().some(effect => effect.kind === "push-branch"));
  }
  assert.equal(kernel.status().goals[0].state, scenario === "local delivered" ? "ready" : "open");

  roles.set("lead", { kind: "chief", env: {} });
  assert.ok(kernel.ensureChief([]).ok);
  const chief = { agentId: "chief", launchNumber: 1 };
  assert.ok(kernel.launch({ role: "engineer" }).ok);
  assert.ok(kernel.modelTokenFinished("other-launch", { expires: 600_000 }).ok);
  assert.ok(kernel.hello({ agentId: "other", launchNumber: 1 }).ok);
  const command = { version: 1, kind: "send-back-task", sequence: 1, taskId: "task-1", instructions: "Add the second change" } as const;
  assert.deepEqual(kernel.applyReport(chief, command), { ok: true, value: undefined });
  assert.equal(kernel.status().goals[0].state, "open");
  assert.equal(kernel.status().goals[0].delivery, null);
  const waiting = record.pendingEffects();
  assert.equal(kernel.dispatch("task-1", ["other"]).ok, false);
  assert.deepEqual(record.readyTasks(), ["task-1"]);
  assert.deepEqual(record.pendingEffects(), waiting);
  assert.deepEqual(kernel.dispatch("task-1", ["other", specialist.agentId]),
    { ok: true, value: { id: "attempt-2", taskId: "task-1", agentId: specialist.agentId } });
  assert.deepEqual(record.message("message-2")?.message, { version: 1, kind: "task-message", id: "message-2",
    taskId: "task-1", attemptId: "attempt-2", workspace: workspace.path, instructions: `${command.instructions}\n\n${commitInstructions}` });
  assert.equal(record.attempt("attempt-1")?.outcome, "done");

  if (!forge) assert.ok(kernel.branchDelivered("delivery-1", delivery).ok);
  assert.equal(kernel.status().goals[0].state, "open");
  const second = "3".repeat(40);
  assert.ok(kernel.reportOutcome(specialist, { attemptId: "attempt-2", result: "done", summary: "Second change", commit: second }).ok);
  const copy = record.pendingEffects().find(effect => effect.kind === "copy-commit");
  assert.equal(copy?.base, first);
  assert.ok(kernel.copyCommitFinished("copy-2", acceptedCopy).ok);
  assert.equal(kernel.status().goals[0].state, "open");
  if (!forge) {
    assert.ok(kernel.branchDelivered("delivery-2", { ...delivery, commit: second }).ok);
    assert.equal(kernel.status().goals[0].state, "ready");
  } else {
    assert.equal(kernel.status().tasks[0].push?.state, "retrying");
    const notices = () => record.pendingEffects().filter(effect => effect.kind === "send-message" && effect.agentId === chief.agentId);
    const before = notices();
    const status = scenario === "forge stopped" ? "remote-branch-changed" : "pushed";
    assert.equal(kernel.pushBranchFinished("delivery-2", { status: "pushed" }).ok, false);
    assert.ok(kernel.pushBranchFinished("delivery-1", { status }).ok);
    assert.ok(kernel.pushBranchFinished("delivery-1", { status }).ok);
    const next = kernel.pendingEffects().find(effect => effect.kind === "push-branch");
    if (status === "pushed") {
      assert.deepEqual(next && { id: next.id, commit: next.commit, lastPushed: next.lastPushed },
        { id: "delivery-2", commit: second, lastPushed: first });
      assert.ok(kernel.pushBranchFinished("delivery-2", { status }).ok);
      const pendingDrafts = () => kernel.pendingEffects().filter(effect => effect.kind === "deliver-pull-request");
      assert.deepEqual(pendingDrafts().map(({ commit, body }) => ({ commit, body })), [{ commit: first, body: "First change" }]);
      const pr = { number: 1, nodeId: "PR_1", url: "https://github.com/owner/project/pull/1" };
      assert.equal(kernel.pullRequestFinished("delivery-2", pr).ok, false);
      assert.ok(kernel.pullRequestFinished("delivery-1", pr).ok);
      assert.ok(kernel.workflowsInspected("delivery-1", []).ok);
      assert.ok(!kernel.pendingEffects().some(effect => effect.kind === "set-pull-request-draft"));
      assert.deepEqual(pendingDrafts().map(({ commit, body }) => ({ commit, body })), [{ commit: second, body: "Second change" }]);
    } else {
      assert.equal(next, undefined);
      assert.equal(kernel.status().tasks[0].push?.state, "stopped");
      const listed = kernel.listGoals(chief);
      assert.ok(listed.ok);
      assert.equal(listed.value.goals[0].task.push?.state, "stopped");
    }
    assert.deepEqual(notices(), before);
    assert.equal(kernel.status().goals[0].state, "open");
  }
  assert.equal(kernel.status().goals[0].resultCommit, second);
  const events = record.events();
  assert.deepEqual(kernel.applyReport(chief, command), { ok: true, value: undefined });
  assert.deepEqual(record.events(), events);
});

for (const repeated of [false, true]) {
  const how = repeated ? "the current commit" : "no commit";
  const delivered = "2".repeat(40);

  // Sends the delivered Task back. The returned function ends the new attempt without a new commit.
  async function sendBack({ kernel, clock }: Awaited<ReturnType<typeof startForgeReads>>) {
    const specialist = { agentId: "agent-1", launchNumber: 1 };
    const logs = kernel.pendingEffects().find(effect => effect.kind === "fetch-forge-logs");
    if (logs) assert.ok(kernel.forgeLogsFetched(logs.id, {}).ok);
    const workspace = kernel.pendingEffects().find(effect => effect.kind === "create-workspace")!;
    assert.ok(kernel.workspaceCreated(workspace.id, workspace).ok);
    const model = kernel.pendingEffects().find(effect => effect.kind === "model-token" && effect.targets.some(target => target.agentId === "agent-1"))!;
    assert.ok(kernel.modelTokenFinished(model.id, { expires: clock.now() + 600_000_000 }).ok);
    assert.ok(kernel.hello(specialist).ok);
    assert.ok(kernel.applyReport(chiefLaunch, { version: 1, kind: "send-back-task", sequence: 10, taskId: "task-1", instructions: "Check it" }).ok);
    const dispatched = kernel.dispatch("task-1", [specialist.agentId]);
    assert.ok(dispatched.ok);
    assert.equal(kernel.status().goals[0].state, "open");
    return () => {
      assert.ok(kernel.reportOutcome(specialist, { attemptId: dispatched.value.id, result: "done", summary: "No change needed",
        ...(repeated && { commit: delivered }) }).ok);
      const copy = kernel.pendingEffects().find(effect => effect.kind === "copy-commit");
      assert.equal(copy !== undefined, repeated);
      if (copy) assert.ok(kernel.copyCommitFinished(copy.id, { status: "accepted", commits: [] }).ok);
      assert.ok(!kernel.pendingEffects().some(effect => effect.kind === "push-branch" || effect.kind === "deliver-pull-request"));
      assert.equal(kernel.status().goals[0].resultCommit, delivered);
    };
  }
  async function markReady({ kernel, forge }: Awaited<ReturnType<typeof startForgeReads>>) {
    const ready = kernel.pendingEffects().find(effect => effect.kind === "set-pull-request-draft")!;
    assert.equal(ready.draft, false);
    assert.ok(kernel.pullRequestDraftFinished(ready.id, false, await forge.setDraft(ready)).ok);
  }
  function acceptsOnlyDelivered({ kernel }: Awaited<ReturnType<typeof startForgeReads>>) {
    assert.equal(kernel.status().goals[0].state, "ready");
    assert.deepEqual(kernel.acceptGoal({ goalId: "goal-1" }), { ok: false, reason: "commit-required" });
    assert.deepEqual(kernel.acceptGoal({ goalId: "goal-1", commit }), { ok: false, reason: "commit-mismatch" });
    assert.ok(kernel.acceptGoal({ goalId: "goal-1", commit: delivered }).ok);
  }

  for (const gate of ["passed", "waived"] as const) for (const markedReady of ["before", "during", "after"] as const) {
    test(`a ${gate} pull request marked ready ${markedReady} a send-back with ${how} makes the Goal ready`, async t => {
      const flow = await startForgeReads(t);
      const { kernel, clock, read } = flow;
      if (gate === "waived") {
        await read([failingCheck]);
        assert.ok(kernel.waiveForgeGate({ goalId: "goal-1", commit: delivered }).ok);
      } else {
        await read([passedCheck]);
        clock.advance(30_000);
        await read([passedCheck]);
      }
      if (markedReady === "before") await markReady(flow);
      const finish = await sendBack(flow);
      if (markedReady === "during") await markReady(flow);
      finish();
      if (markedReady === "after") {
        assert.equal(kernel.status().goals[0].state, "open");
        await markReady(flow);
      }
      const pullRequest = kernel.status().tasks[0].pullRequest;
      assert.ok(pullRequest?.state === "ready" && pullRequest.forgeGate === gate);
      acceptsOnlyDelivered(flow);
    });
  }

  for (const recovery of ["rerun", "waiver"] as const) test(`a failed Gate survives a send-back with ${how} and clears by ${recovery}`, async t => {
    const flow = await startForgeReads(t);
    const { kernel, clock, forge, read, poll } = flow;
    const failed = await read([failingRun]);
    // An unfinished rerun is cancelled by the send-back; the failure is not.
    assert.ok(kernel.applyReport(chiefLaunch, rerunCommand).ok);
    (await sendBack(flow))();
    assert.equal(poll(), undefined);
    assert.deepEqual(kernel.status().tasks[0].pullRequest, failed);
    assert.equal(kernel.status().goals[0].state, "open");
    if (recovery === "waiver") assert.ok(kernel.waiveForgeGate({ goalId: "goal-1", commit: delivered }).ok);
    else {
      assert.ok(kernel.applyReport(chiefLaunch, { ...rerunCommand, sequence: 11 }).ok);
      const rerun = kernel.pendingEffects().find(effect => effect.kind === "rerun-failed-ci")!;
      const replies = await Promise.all(rerun.runs.map(run => forge.rerunFailedJobs({ ...rerun, run })));
      assert.ok(kernel.ciRerunFinished(rerun.id, rerun.rerunId, replies).ok);
      const passed = { ...failingRun, status: "passed" as const, run: { id: 101, attempt: 3 } };
      await read([passed]);
      clock.advance(30_000);
      await read([passed]);
    }
    await markReady(flow);
    acceptsOnlyDelivered(flow);
  });

  for (const state of ["waiting", "pending"] as const) test(`a ${state} Gate is read again with new limits after a send-back with ${how}`, async t => {
    const flow = await startForgeReads(t);
    const { kernel, clock, read, poll } = flow;
    const limit = state === "waiting" ? 600_000 : 7_200_000;
    const results = state === "waiting" ? [] : [pendingCheck];
    const before = await read(results);
    const finish = await sendBack(flow);
    clock.advance(limit * 2);
    assert.equal(poll(), undefined);
    assert.deepEqual(kernel.status().tasks[0].pullRequest, { state: "draft", url: flow.pr.url });
    finish();
    assert.deepEqual(kernel.status().tasks[0].pullRequest, before);
    clock.advance(limit - 1);
    assert.deepEqual(await read(results), before);
    clock.advance(1);
    assert.deepEqual(await read(results), { state: "draft", url: flow.pr.url, forgeGate: "failed",
      forgeGateFailure: { reason: state === "waiting" ? "first-result-timeout" : "completion-timeout", results: [] } });
  });

  test(`a Gate waiting for a rerun still ignores the replaced failure after a send-back with ${how}`, async t => {
    const flow = await startForgeReads(t);
    const { kernel, clock, forge, read } = flow;
    await read([failingRun]);
    assert.ok(kernel.applyReport(chiefLaunch, rerunCommand).ok);
    const rerun = kernel.pendingEffects().find(effect => effect.kind === "rerun-failed-ci")!;
    const replies = await Promise.all(rerun.runs.map(run => forge.rerunFailedJobs({ ...rerun, run })));
    assert.ok(kernel.ciRerunFinished(rerun.id, rerun.rerunId, replies).ok);
    (await sendBack(flow))();
    assert.deepEqual(await read([failingRun]), { state: "draft", url: flow.pr.url, forgeGate: "pending" });
    const passed = { ...failingRun, status: "passed" as const, run: { id: 101, attempt: 3 } };
    for (let i = 0; i < 2; i++) {
      clock.advance(30_000);
      await read([passed]);
    }
    await markReady(flow);
    acceptsOnlyDelivered(flow);
  });

  test(`workflows inspected during a send-back with ${how} are inspected again after it`, async t => {
    const flow = await startForgeReads(t, undefined, false);
    const { kernel } = flow;
    const inspection = () => kernel.pendingEffects().find(effect => effect.kind === "inspect-workflows");
    const finish = await sendBack(flow);
    assert.ok(kernel.workflowsInspected(inspection()!.id, []).ok);
    assert.equal(inspection(), undefined);
    finish();
    assert.ok(kernel.workflowsInspected(inspection()!.id, []).ok);
    await markReady(flow);
    acceptsOnlyDelivered(flow);
  });
}

for (const gate of ["failed", "failed again", "rerun", "passed after a rerun", "waived before its logs arrived"] as const) {
  const standing = gate.startsWith("failed");
  test(`a Task sent back while its Gate is ${gate} gets ${standing ? "the" : "no"} failure evidence`, async t => {
    const { kernel, clock, forge, read } = await startForgeReads(t);
    const specialist = { agentId: "agent-1", launchNumber: 1 };
    const workspace = kernel.pendingEffects().find(effect => effect.kind === "create-workspace")!;
    assert.ok(kernel.workspaceCreated(workspace.id, workspace).ok);
    const model = kernel.pendingEffects().find(effect => effect.kind === "model-token" &&
      effect.targets.some(target => target.agentId === specialist.agentId))!;
    assert.ok(kernel.modelTokenFinished(model.id, { expires: clock.now() + 600_000 }).ok);
    assert.ok(kernel.hello(specialist).ok);
    let sequence = 0;
    const sendBack = () => {
      assert.ok(kernel.applyReport(chiefLaunch, { version: 1, kind: "send-back-task", sequence: ++sequence, taskId: "task-1", instructions: "Revise it." }).ok);
      const attempt = kernel.dispatch("task-1", [specialist.agentId]);
      assert.ok(attempt.ok);
      const message = kernel.pendingEffects().flatMap(effect => effect.kind === "send-message" &&
        effect.message.kind === "task-message" && effect.message.attemptId === attempt.value.id ? [effect.message] : [])[0];
      return { attemptId: attempt.value.id, instructions: message.instructions };
    };

    await read([failingRun]);
    if (gate.startsWith("waived")) assert.ok(kernel.waiveForgeGate({ goalId: "goal-1", commit: "2".repeat(40) }).ok);
    else {
      const logs = kernel.pendingEffects().find(effect => effect.kind === "fetch-forge-logs")!;
      assert.ok(kernel.forgeLogsFetched(logs.id, {}).ok);
    }
    if (gate.includes("rerun")) {
      assert.ok(kernel.applyReport(chiefLaunch, { ...rerunCommand, sequence: ++sequence }).ok);
      const rerun = kernel.pendingEffects().find(effect => effect.kind === "rerun-failed-ci")!;
      const replies = await Promise.all(rerun.runs.map(run => forge.rerunFailedJobs({ ...rerun, run })));
      assert.ok(kernel.ciRerunFinished(rerun.id, rerun.rerunId, replies).ok);
    }
    if (gate.startsWith("passed")) for (let i = 0; i < 2; i++) {
      clock.advance(30_000);
      await read([{ ...failingRun, status: "passed", run: { id: 101, attempt: 3 } }]);
    }
    if (gate === "failed again") {
      // An attempt without a commit leaves the failure standing at the delivered commit.
      const { attemptId } = sendBack();
      assert.ok(kernel.reportOutcome(specialist, { attemptId, result: "blocked", summary: "Which API?" }).ok);
    }
    const { instructions } = sendBack();
    assert.equal(instructions.includes("Forge Gate failed"), standing);
    assert.equal(instructions.includes(failingRun.url), standing);
  });
}

test("rejected send-backs leave the Record unchanged", t => {
  const { kernel, record, roles } = setup(t, [...chiefIds, "task-1", ...launchIds, "attempt-1", "message-1",
    "notice-1", "notice-2", "task-2", "other", "c11a1b37-7cea-4f4a-9a05-de7df8010303",
    "other-launch", "attempt-2", "message-2", "notice-3"]);
  roles.set("lead", { kind: "chief", env: {} });
  assert.ok(kernel.ensureChief([]).ok);
  const chief = { agentId: "chief", launchNumber: 1 };
  const specialist = { agentId: "agent-1", launchNumber: 1 };
  assert.ok(kernel.createGoal(plan).ok);
  const command = { version: 1 as const, kind: "send-back-task" as const, sequence: 1, taskId: "task-1", instructions: "Revise it" };
  const snapshot = () => ({ status: kernel.status(), events: record.events(), effects: record.pendingEffects(),
    task: record.task("task-1"), stoppedTask: record.task("task-2") });
  const rejectsUnchanged = (identity = chief, input = command) => {
    const before = snapshot();
    assert.equal(kernel.applyReport(identity, input).ok, false);
    assert.deepEqual(snapshot(), before);
  };
  rejectsUnchanged(); // No attempt.
  assert.ok(kernel.dispatch("task-1", []).ok);
  rejectsUnchanged(); // Running attempt.
  assert.ok(kernel.reportOutcome(specialist, { attemptId: "attempt-1", result: "done", summary: "Planned" }).ok);
  rejectsUnchanged(specialist);
  rejectsUnchanged(chief, { ...command, instructions: "\\".repeat(9000) });
  assert.ok(kernel.acceptGoal({ goalId: "goal-1" }).ok);
  rejectsUnchanged();
  assert.ok(kernel.createGoal(plan).ok);
  assert.ok(kernel.dispatch("task-2", []).ok);
  assert.ok(kernel.modelTokenFinished("other-launch", { error: "login unavailable" }).ok);
  assert.equal(record.agent("other")?.state, "stopped");
  rejectsUnchanged(chief, { ...command, taskId: "task-2" });
});

for (const outcome of ["failed", "blocked", "missing-commit", "not-descendant"] as const) {
  test(`Chief sends back a Task after ${outcome}`, t => {
    const rejectsCommit = outcome === "missing-commit" || outcome === "not-descendant";
    const { kernel, record, roles } = setup(t, ["task-1", ...(rejectsCommit ? ["fetch-1"] : []), "agent-1", conversation,
      rejectsCommit ? "workspace-1" : "effect-1", "attempt-1", "message-1", ...(rejectsCommit ? ["copy-1"] : []), ...chiefIds,
      "other", "c11a1b37-7cea-4f4a-9a05-de7df8010303", "other-launch"]);
    assert.ok(kernel.createGoal(rejectsCommit ? goalInput : plan).ok);
    if (rejectsCommit) assert.ok(kernel.checkoutFinished("fetch-1", preparedCheckout).ok);
    assert.ok(kernel.dispatch("task-1", []).ok);
    const specialist = { agentId: "agent-1", launchNumber: 1 };
    if (!rejectsCommit) {
      assert.ok(kernel.reportOutcome(specialist, { attemptId: "attempt-1", result: outcome, summary: "Need changes" }).ok);
    } else {
      assert.ok(kernel.reportOutcome(specialist, { attemptId: "attempt-1", result: "done", summary: "Changed it", commit: "2".repeat(40) }).ok);
      assert.ok(kernel.copyCommitFinished("copy-1", { status: outcome }).ok);
    }
    roles.set("lead", { kind: "chief", env: {} });
    assert.ok(kernel.ensureChief([]).ok);
    const chief = record.agent("chief")!;
    assert.ok(kernel.applyReport(chief, { version: 1, kind: "send-back-task", sequence: 1,
      taskId: "task-1", instructions: "Try again" }).ok);
    assert.ok(record.readyTasks().includes("task-1"));
    assert.equal(record.attempt("attempt-1")?.outcome, outcome);
    if (!rejectsCommit) {
      assert.ok(kernel.launch({ role: "engineer" }).ok);
      assert.ok(kernel.modelTokenFinished("other-launch", { expires: 600_000 }).ok);
      assert.ok(kernel.hello({ agentId: "other", launchNumber: 1 }).ok);
      assert.equal(kernel.dispatch("task-1", ["other"]).ok, false);
      assert.equal(record.task("task-1")?.attemptId, "attempt-1");
    }
  });
}

test("checkout failure requests one Chief notice even before Chief is launched", t => {
  const { kernel, record, roles } = setup(t, ["task-1", "fetch-1", "notice-1", ...launchIds]);
  roles.set("lead", { kind: "chief", env: {} });
  assert.ok(kernel.createGoal(goalInput).ok);
  const result = { error: "missing-start-commit" } as const;
  assert.ok(kernel.checkoutFinished("fetch-1", result).ok);
  const [send] = record.pendingEffects();
  assert.deepEqual(send, { kind: "send-message", id: "notice-1", agentId: null,
    message: { version: 1, kind: "notice", id: "notice-1", goalId: "goal-1", taskId: "task-1",
      text: "Task failed before starting: missing-start-commit." } });
  assert.ok(kernel.checkoutFinished("fetch-1", result).ok);
  assert.deepEqual(record.pendingEffects(), [send]);
  assert.ok(kernel.ensureChief([]).ok);
  const chief = { agentId: "agent-1", launchNumber: 1 };
  const addressed = [{ ...send, agentId: chief.agentId }];
  const deliveries = () => record.pendingEffects().filter(effect => effect.kind === "send-message");
  assert.deepEqual(deliveries(), addressed);
  assert.ok(kernel.modelTokenFinished("effect-1", { expires: 600_000 }).ok);
  assert.ok(kernel.hello(chief).ok);
  assert.ok(kernel.messageSent(chief, "notice-1").ok);
  assert.deepEqual(deliveries(), []);
  assert.ok(kernel.hello(chief).ok);
  assert.deepEqual(deliveries(), addressed);
  assert.ok(kernel.acknowledgeMessage(chief, "notice-1").ok);
  assert.ok(kernel.acknowledgeMessage(chief, "notice-1").ok);
  assert.ok(kernel.hello(chief).ok);
  assert.deepEqual(deliveries(), []);
  assert.equal(record.events().filter(event => event.kind === "message-acknowledged").length, 1);
});

test("checkout completion records the resolved start and base once before dispatch", t => {
  const { kernel, record } = setup(t, ["task-1", "fetch-1"]);
  assert.ok(kernel.createGoal({ ...goalInput, repository: { ...start, startCommit: undefined } }).ok);
  assert.equal(record.workRepository("task-1")?.startCommit, null);
  assert.equal(kernel.dispatch("task-1", []).ok, false);

  const result = { ...preparedCheckout, baseBranch: "stable/release" };
  assert.ok(kernel.checkoutFinished("fetch-1", result).ok);
  const status = kernel.status().tasks[0];
  assert.equal(status.state, "ready");
  assert.equal(status.baseBranch, "stable/release");
  assert.equal(status.startCommit, commit);
  assert.equal(status.resultCommit, commit);
  const events = record.events();
  assert.ok(kernel.checkoutFinished("fetch-1", result).ok);
  assert.equal(kernel.checkoutFinished("fetch-1", { ...result, baseBranch: "main" }).ok, false);
  assert.deepEqual(record.events(), events);
});

const chiefIds = ["chief", "b11a1b37-7cea-4f4a-9a05-de7df8010303", "chief-launch"];

for (const result of ["failed", "blocked", "done"] as const) {
  test(`Chief gets notices for a ${result} report exactly once on journal replay`, t => {
    const { kernel, record, roles } = setup(t, [...chiefIds, "task-1", ...launchIds,
      "attempt-1", "message-1", "notice-1", "notice-2"]);
    roles.set("lead", { kind: "chief", env: {} });
    assert.ok(kernel.ensureChief([]).ok);
    assert.ok(kernel.createGoal(plan).ok);
    assert.ok(kernel.dispatch("task-1", []).ok);
    const report = { version: 1, kind: "report-outcome", sequence: 1, attemptId: "attempt-1",
      result, summary: "Summary from the Specialist" } as const;
    const agent = { agentId: "agent-1", launchNumber: 1 };
    assert.ok(kernel.applyReport(agent, report).ok);
    const pending = record.pendingEffects();
    const notices = pending.flatMap(effect => effect.kind === "send-message" && effect.agentId === "chief" ? [effect.message] : []);
    assert.deepEqual(notices, [
      { version: 1, kind: "notice", id: "notice-1", goalId: "goal-1", taskId: "task-1",
        text: result === "done" ? "Attempt reported done." : `Attempt reported ${result}: ${report.summary}` },
      ...(result === "done" ? [{ version: 1, kind: "notice", id: "notice-2", goalId: "goal-1", taskId: "task-1",
        text: "Goal ready; no branch delivered. See the Task report." }] : []),
    ]);
    assert.ok(kernel.applyReport(agent, report).ok);
    assert.deepEqual(record.pendingEffects(), pending);
  });
}

for (const status of ["accepted", "not-descendant", "missing-commit"] as const) {
  test(`Chief hears about a reported commit and its ${status === "accepted" ? "branch delivery" : status} result once`, t => {
    const { kernel, record, roles } = setup(t, [...chiefIds, "task-1", "fetch-1", "agent-1", conversation,
      "workspace-1", "attempt-1", "message-1", "copy-1", "notice-1", ...(status === "accepted" ? ["delivery-1"] : []), "notice-2"]);
    roles.set("lead", { kind: "chief", env: {} });
    assert.ok(kernel.ensureChief([]).ok);
    assert.ok(kernel.createGoal(goalInput).ok);
    // Checkout paths can exceed the notice budget and require JSON escaping.
    const gitDir = status === "accepted" ? "/checkouts/" + ("\u0001".repeat(200) + "/").repeat(15) + "source.git"
      : preparedCheckout.gitDir;
    assert.ok(kernel.checkoutFinished("fetch-1", { ...preparedCheckout, gitDir }).ok);
    assert.ok(kernel.dispatch("task-1", []).ok);
    const proposed = "2".repeat(40);
    const agent = { agentId: "agent-1", launchNumber: 1 };
    const report = { attemptId: "attempt-1", result: "done", summary: "Done", commit: proposed } as const;
    const notices = () => record.pendingEffects().flatMap(effect => {
      if (effect.kind !== "send-message" || effect.agentId !== "chief" || effect.message.kind !== "notice") return [];
      assert.ok(Buffer.byteLength(encode(effect.message)) - 1 <= maxFrameBytes);
      return [effect.message.text];
    });
    assert.ok(kernel.reportOutcome(agent, report).ok);
    assert.ok(kernel.reportOutcome(agent, report).ok);
    const reported = `Attempt reported done with commit ${proposed}.`;
    assert.deepEqual(notices(), [reported]);
    const copied = status === "accepted" ? acceptedCopy : { status };
    assert.ok(kernel.copyCommitFinished("copy-1", copied).ok);
    assert.ok(kernel.copyCommitFinished("copy-1", copied).ok);
    if (status === "accepted") {
      assert.deepEqual(notices(), [reported]);
      const delivery = { branch: start.branch, gitDir, commit: proposed };
      assert.ok(kernel.branchDelivered("delivery-1", delivery).ok);
      assert.ok(kernel.branchDelivered("delivery-1", delivery).ok);
      const [done, ready, ...extra] = notices();
      assert.deepEqual(extra, []);
      assert.equal(done, reported);
      assert.ok(ready.startsWith(`Goal ready; branch ${start.branch} in /checkouts/`));
      assert.ok(ready.endsWith("… (see Goal details)"));
    } else {
      assert.deepEqual(notices(), [reported, `Commit ${proposed} rejected: ${status}.`]);
    }
  });
}

test("a repository Goal becomes ready only when its accepted branch delivery is recorded", t => {
  const { kernel, record, roles } = setup(t, ["task-1", "fetch-1", "agent-1", conversation,
    "workspace-1", "attempt-1", "message-1", "copy-1", "delivery-1",
    "chief", "b11a1b37-7cea-4f4a-9a05-de7df8010303", "chief-launch", "task-2", "fetch-2"]);
  const branch = "fix/integration-tests";
  const repository = "/source";
  const gitDir = "/checkouts/source.git";
  const title = "Fix integration tests";
  assert.deepEqual(kernel.createGoal({ title, role: "engineer", instructions: title,
    repository: { repository, source: repository, branch, startCommit: commit } }),
  { ok: true, value: { goalId: "goal-1", taskId: "task-1" } });
  const goal = { id: "goal-1", title, taskId: "task-1", state: "open", resultCommit: null, delivery: null };
  assert.deepEqual(kernel.status().goals, [goal]);
  assert.equal(kernel.checkoutFinished("fetch-1", { ...preparedCheckout, startCommit: "2".repeat(40) }).ok, false);
  assert.ok(kernel.checkoutFinished("fetch-1", preparedCheckout).ok);
  assert.ok(kernel.dispatch("task-1", []).ok);
  const accepted = "3".repeat(40);
  assert.ok(kernel.reportOutcome({ agentId: "agent-1", launchNumber: 1 }, {
    attemptId: "attempt-1", result: "done", summary: "Fixed", commit: accepted,
  }).ok);
  assert.ok(kernel.copyCommitFinished("copy-1", acceptedCopy).ok);
  assert.deepEqual(kernel.status().goals, [{ ...goal, resultCommit: accepted }]);
  const delivery = { branch, gitDir, commit: accepted };
  assert.ok(record.pendingEffects().some(effect => effect.kind === "deliver-branch" && effect.id === "delivery-1"));
  const beforeDelivery = record.events();
  const pendingDelivery = record.pendingEffects();
  assert.deepEqual(kernel.acceptGoal({ goalId: goal.id, commit: accepted }), { ok: false, reason: "goal-not-ready" });
  assert.deepEqual(record.events(), beforeDelivery);
  assert.deepEqual(record.pendingEffects(), pendingDelivery);
  assert.equal(kernel.branchDelivered("delivery-1", { ...delivery, commit }).ok, false);
  assert.deepEqual(kernel.status().goals, [{ ...goal, resultCommit: accepted }]);
  assert.ok(kernel.branchDelivered("delivery-1", delivery).ok);
  assert.deepEqual(kernel.status().goals, [{ ...goal, state: "ready", resultCommit: accepted, delivery: { branch, checkout: gitDir },
    acceptCommits: [accepted] }]);
  assert.deepEqual(kernel.createGoal({ ...goalInput, repository: { ...start, branch } }), { ok: false, reason: "branch-in-use" });
  roles.set("lead", { kind: "chief", env: {} });
  assert.ok(kernel.ensureChief([]).ok);
  const chief = record.agent("chief")!;
  const events = record.events();
  assert.ok(kernel.branchDelivered("delivery-1", delivery).ok);
  const ready = kernel.status();
  const listed = kernel.listGoals(chief);
  assert.ok(listed.ok);
  const { acceptCommits: _, ...readyGoal } = ready.goals[0];
  assert.deepEqual(listed.value.goals, [{ ...readyGoal, task: ready.tasks[0], summary: "Fixed" }]);
  const pending = record.pendingEffects();
  assert.deepEqual(kernel.acceptGoal({ goalId: goal.id, commit }), { ok: false, reason: "commit-mismatch" });
  assert.deepEqual(kernel.acceptGoal({ goalId: goal.id }), { ok: false, reason: "commit-required" });
  assert.deepEqual(kernel.status(), ready);
  assert.deepEqual(record.events(), events);
  assert.deepEqual(record.pendingEffects(), pending);
  assert.ok(kernel.acceptGoal({ goalId: goal.id, commit: accepted }).ok);
  assert.deepEqual(kernel.status().goals, [{ ...readyGoal, state: "accepted" }]);
  const afterAcceptance = kernel.listGoals(chief);
  assert.ok(afterAcceptance.ok);
  assert.deepEqual(afterAcceptance.value.goals, []);
  assert.ok(kernel.createGoal({ ...goalInput, repository: { ...start, branch } }).ok);
});

test("a refused branch delivery is shown and retried until a newer commit replaces it", t => {
  const clock = fakeClock(42);
  const { kernel, record, roles } = setup(t, ["task-1", "fetch-1", "agent-1", conversation, "workspace-1", "attempt-1", "message-1",
    "effect-1", "copy-1", "delivery-1", ...chiefIds, "attempt-2", "message-2", "copy-2", "notice-1", "delivery-2", "notice-2"], true, undefined, clock);
  assert.ok(kernel.createGoal(goalInput).ok);
  assert.ok(kernel.checkoutFinished("fetch-1", preparedCheckout).ok);
  assert.ok(kernel.dispatch("task-1", []).ok);
  const specialist = { agentId: "agent-1", launchNumber: 1 };
  assert.ok(kernel.workspaceCreated("workspace-1",
    { path: "/workspaces/agent-1", branch: "teg/task-1/agent-1", gitDir: preparedCheckout.gitDir }).ok);
  assert.ok(kernel.modelTokenFinished("effect-1", { expires: 600_000 }).ok);
  assert.ok(kernel.hello(specialist).ok);
  const first = "2".repeat(40);
  assert.ok(kernel.reportOutcome(specialist, { attemptId: "attempt-1", result: "done", summary: "Changed it", commit: first }).ok);
  assert.ok(kernel.copyCommitFinished("copy-1", acceptedCopy).ok);
  const deliveries = () => kernel.pendingEffects().filter(effect => effect.kind === "deliver-branch").map(({ id }) => id);
  assert.deepEqual(deliveries(), ["delivery-1"]);

  assert.ok(kernel.branchDelivered("delivery-1", { error: "cannot lock ref" }).ok);
  assert.deepEqual(kernel.status().goals, [{ id: "goal-1", taskId: "task-1", title: goalInput.title, state: "open",
    resultCommit: first, delivery: null, deliveryError: "cannot lock ref" }]);
  assert.deepEqual(record.events().at(-1), { kind: "branch-delivery-failed", taskId: "task-1", error: "cannot lock ref", at: 42 });
  clock.advance(29_999);
  assert.deepEqual(deliveries(), []);
  clock.advance(1);
  assert.deepEqual(deliveries(), ["delivery-1"]);
  assert.ok(kernel.branchDelivered("delivery-1", { error: "still locked" }).ok);
  assert.equal(kernel.status().goals[0].deliveryError, "still locked");

  roles.set("lead", { kind: "chief", env: {} });
  assert.ok(kernel.ensureChief([]).ok);
  assert.ok(kernel.applyReport({ agentId: "chief", launchNumber: 1 },
    { version: 1, kind: "send-back-task", sequence: 1, taskId: "task-1", instructions: "Revise it" }).ok);
  assert.ok(kernel.dispatch("task-1", ["agent-1"]).ok);
  const second = "3".repeat(40);
  assert.ok(kernel.reportOutcome(specialist, { attemptId: "attempt-2", result: "done", summary: "Revised it", commit: second }).ok);
  assert.ok(kernel.copyCommitFinished("copy-2", acceptedCopy).ok);
  clock.advance(30_000);
  assert.deepEqual(deliveries(), ["delivery-2"]);
  assert.equal(kernel.status().goals[0].deliveryError, undefined);
  assert.ok(kernel.branchDelivered("delivery-2", { error: "cannot lock ref" }).ok);
  assert.ok(kernel.branchDelivered("delivery-2", { branch: start.branch, gitDir: preparedCheckout.gitDir, commit: second }).ok);
  assert.deepEqual(kernel.status().goals[0], { id: "goal-1", taskId: "task-1", title: goalInput.title, state: "ready",
    resultCommit: second, delivery: { branch: start.branch, checkout: preparedCheckout.gitDir }, acceptCommits: [second] });
  clock.advance(30_000);
  assert.deepEqual(deliveries(), []);
});

for (const repeated of [false, true]) for (const scenario of ["local delivered", "push retrying", "push stopped"] as const) {
  test(`${scenario} delivery is kept after a send-back that reports ${repeated ? "its commit" : "no commit"}`, t => {
    const clock = fakeClock(42);
    const local = scenario === "local delivered";
    const repository = local ? start.repository : "https://github.com/owner/project.git";
    const { kernel, roles } = setup(t, ["task-1", "fetch-1", "agent-1", conversation, "workspace-1", "attempt-1", "message-1",
      "effect-1", "copy-1", "delivery-1", ...chiefIds, "attempt-2", "message-2", ...(repeated ? ["copy-2"] : []), "notice-1", "notice-2"],
    true, undefined, clock);
    const delivered = "2".repeat(40);
    assert.ok(kernel.createGoal({ ...goalInput, repository: { ...start, repository } }).ok);
    assert.ok(kernel.checkoutFinished("fetch-1", { ...preparedCheckout, repository }).ok);
    assert.ok(kernel.dispatch("task-1", []).ok);
    const specialist = { agentId: "agent-1", launchNumber: 1 };
    assert.ok(kernel.workspaceCreated("workspace-1",
      { path: "/workspaces/agent-1", branch: "teg/task-1/agent-1", gitDir: preparedCheckout.gitDir }).ok);
    assert.ok(kernel.modelTokenFinished("effect-1", { expires: 600_000 }).ok);
    assert.ok(kernel.hello(specialist).ok);
    assert.ok(kernel.reportOutcome(specialist, { attemptId: "attempt-1", result: "done", summary: "Changed it", commit: delivered }).ok);
    assert.ok(kernel.copyCommitFinished("copy-1", acceptedCopy).ok);
    if (local) assert.ok(kernel.branchDelivered("delivery-1", { branch: start.branch, gitDir: preparedCheckout.gitDir, commit: delivered }).ok);
    else assert.ok(kernel.pushBranchFinished("delivery-1", { status: scenario === "push stopped" ? "remote-branch-changed" : "push-failed" }).ok);
    const before = kernel.status();
    roles.set("lead", { kind: "chief", env: {} });
    assert.ok(kernel.ensureChief([]).ok);
    assert.ok(kernel.applyReport(chiefLaunch, { version: 1, kind: "send-back-task", sequence: 1, taskId: "task-1", instructions: "Check it" }).ok);
    assert.ok(kernel.dispatch("task-1", ["agent-1"]).ok);
    assert.ok(kernel.reportOutcome(specialist, { attemptId: "attempt-2", result: "done", summary: "No change needed",
      ...(repeated && { commit: delivered }) }).ok);
    if (repeated) assert.ok(kernel.copyCommitFinished("copy-2", { status: "accepted", commits: [] }).ok);
    assert.deepEqual(kernel.status().goals, before.goals);
    assert.deepEqual(kernel.status().tasks[0].push, before.tasks[0].push);
    clock.advance(30_000);
    const deliveries = kernel.pendingEffects().filter(effect => effect.kind === "deliver-branch" || effect.kind === "push-branch");
    assert.deepEqual(deliveries.map(({ id }) => id), scenario === "push retrying" ? ["delivery-1"] : []);
    if (local) {
      assert.deepEqual(kernel.acceptGoal({ goalId: "goal-1" }), { ok: false, reason: "commit-required" });
      assert.deepEqual(kernel.acceptGoal({ goalId: "goal-1", commit }), { ok: false, reason: "commit-mismatch" });
      assert.ok(kernel.acceptGoal({ goalId: "goal-1", commit: delivered }).ok);
    } else {
      assert.deepEqual(kernel.acceptGoal({ goalId: "goal-1", commit: delivered }), { ok: false, reason: "goal-not-ready" });
      if (scenario === "push retrying") {
        assert.ok(kernel.pushBranchFinished("delivery-1", { status: "pushed" }).ok);
        const draft = kernel.pendingEffects().find(effect => effect.kind === "deliver-pull-request")!;
        assert.equal(draft.body, "Changed it");
        assert.ok(kernel.pullRequestFinished(draft.id, { number: 1, nodeId: "PR_1", url: "https://github.com/owner/project/pull/1" }).ok);
        assert.ok(kernel.workflowsInspected(draft.id, []).ok);
        assert.ok(kernel.pullRequestDraftFinished(draft.id, false, { draft: false }).ok);
        assert.equal(kernel.status().goals[0].state, "ready");
      }
    }
  });
}

for (const repeated of [false, true]) test(`a pending local delivery finishes after a send-back that reports ${repeated ? "its commit" : "no commit"}`, t => {
  const clock = fakeClock(42);
  const { kernel, roles } = setup(t, ["task-1", "fetch-1", "agent-1", conversation, "workspace-1", "attempt-1", "message-1",
    "effect-1", "copy-1", "delivery-1", ...chiefIds, "attempt-2", "message-2", ...(repeated ? ["copy-2"] : []), "notice-1", "notice-2"],
  true, undefined, clock);
  const delivered = "2".repeat(40);
  assert.ok(kernel.createGoal(goalInput).ok);
  assert.ok(kernel.checkoutFinished("fetch-1", preparedCheckout).ok);
  assert.ok(kernel.dispatch("task-1", []).ok);
  const specialist = { agentId: "agent-1", launchNumber: 1 };
  assert.ok(kernel.workspaceCreated("workspace-1",
    { path: "/workspaces/agent-1", branch: "teg/task-1/agent-1", gitDir: preparedCheckout.gitDir }).ok);
  assert.ok(kernel.modelTokenFinished("effect-1", { expires: 600_000 }).ok);
  assert.ok(kernel.hello(specialist).ok);
  assert.ok(kernel.reportOutcome(specialist, { attemptId: "attempt-1", result: "done", summary: "Changed it", commit: delivered }).ok);
  assert.ok(kernel.copyCommitFinished("copy-1", acceptedCopy).ok);
  assert.ok(kernel.branchDelivered("delivery-1", { error: "cannot lock ref" }).ok);
  roles.set("lead", { kind: "chief", env: {} });
  assert.ok(kernel.ensureChief([]).ok);
  assert.ok(kernel.applyReport({ agentId: "chief", launchNumber: 1 },
    { version: 1, kind: "send-back-task", sequence: 1, taskId: "task-1", instructions: "Check it" }).ok);
  assert.ok(kernel.dispatch("task-1", ["agent-1"]).ok);
  assert.ok(kernel.reportOutcome(specialist, { attemptId: "attempt-2", result: "done", summary: "No change needed",
    ...(repeated && { commit: delivered }) }).ok);
  if (repeated) assert.ok(kernel.copyCommitFinished("copy-2", { status: "accepted", commits: [] }).ok);
  assert.deepEqual(kernel.status().goals[0], { id: "goal-1", taskId: "task-1", title: goalInput.title, state: "open",
    resultCommit: delivered, delivery: null, deliveryError: "cannot lock ref" });
  assert.deepEqual(kernel.acceptGoal({ goalId: "goal-1" }), { ok: false, reason: "goal-not-ready" });
  clock.advance(30_000);
  assert.deepEqual(kernel.pendingEffects().filter(effect => effect.kind === "deliver-branch").map(({ id }) => id), ["delivery-1"]);
  assert.ok(kernel.branchDelivered("delivery-1", { branch: start.branch, gitDir: preparedCheckout.gitDir, commit: delivered }).ok);
  assert.equal(kernel.status().goals[0].state, "ready");
  assert.deepEqual(kernel.acceptGoal({ goalId: "goal-1" }), { ok: false, reason: "commit-required" });
  assert.ok(kernel.acceptGoal({ goalId: "goal-1", commit: delivered }).ok);
});

for (const delivered of [true, false]) {
  test(`an accepted Goal ${delivered ? "with" : "without"} a delivered branch ${delivered ? "blocks" : "allows"} branches above and below it`, t => {
    const { kernel, record } = setup(t, ["task-1", "fetch-1", "agent-1", conversation, "workspace-1", "attempt-1", "message-1",
      ...(delivered ? ["copy-1", "delivery-1"] : []), "task-2", "fetch-2", "task-3", "fetch-3", "task-4", "fetch-4"]);
    const create = (branch: string, repository = start.repository) =>
      kernel.createGoal({ ...goalInput, repository: { ...start, repository, branch } });
    assert.ok(create("docs/guide").ok);
    assert.ok(kernel.checkoutFinished("fetch-1", preparedCheckout).ok);
    assert.ok(kernel.dispatch("task-1", []).ok);
    const accepted = delivered ? { commit: "2".repeat(40) } : {};
    assert.ok(kernel.reportOutcome({ agentId: "agent-1", launchNumber: 1 },
      { attemptId: "attempt-1", result: "done", summary: "Changed it", ...accepted }).ok);
    if (delivered) {
      assert.ok(kernel.copyCommitFinished("copy-1", acceptedCopy).ok);
      assert.ok(kernel.branchDelivered("delivery-1", { branch: "docs/guide", gitDir: preparedCheckout.gitDir, commit: "2".repeat(40) }).ok);
    }
    assert.ok(kernel.acceptGoal({ goalId: "goal-1", ...accepted }).ok);
    if (delivered) {
      const before = { status: kernel.status(), events: record.events() };
      for (const branch of ["docs", "docs/guide/typo"]) assert.deepEqual(create(branch), { ok: false, reason: "branch-in-use" });
      assert.deepEqual({ status: kernel.status(), events: record.events() }, before);
      assert.ok(create("docs/guide").ok);
      assert.ok(create("docs/guides").ok);
      assert.ok(create("docs", "/other").ok);
    } else assert.ok(create("docs/guide/typo").ok);
  });
}

test("a Specialist remains available until its other Goal has been accepted", t => {
  const { kernel, record } = setup(t, ["task-1", ...launchIds, "attempt-1", "message-1", "task-2", "attempt-2", "message-2"]);
  assert.ok(kernel.createGoal(plan).ok);
  const first = kernel.dispatch("task-1", []);
  assert.ok(first.ok);
  const identity = { agentId: first.value.agentId, launchNumber: 1 };
  assert.ok(kernel.modelTokenFinished("effect-1", { expires: 600_000 }).ok);
  assert.ok(kernel.blockCreated("effect-1", "block-1").ok);
  assert.ok(kernel.hello(identity).ok);
  assert.ok(kernel.reportOutcome(identity, { attemptId: first.value.id, result: "done", summary: "Planned" }).ok);
  assert.ok(kernel.createGoal({ ...plan, title: "Follow up" }).ok);
  const second = kernel.dispatch("task-2", [identity.agentId]);
  assert.ok(second.ok);
  assert.equal(second.value.agentId, identity.agentId);
  assert.ok(kernel.acceptGoal({ goalId: "goal-1" }).ok);
  assert.ok(!record.pendingEffects().some(effect => effect.kind === "retire-agent"));
  assert.ok(kernel.reportOutcome(identity, { attemptId: second.value.id, result: "done", summary: "Followed up" }).ok);
  assert.ok(kernel.acceptGoal({ goalId: "goal-2" }).ok);
  assert.equal(record.workRepository("task-2"), undefined);
  assert.deepEqual(record.pendingEffects().filter(effect => effect.kind === "retire-agent"), [{ kind: "retire-agent",
    id: identity.agentId, agentId: identity.agentId, goalId: "goal-2", blockClosed: 0, finished: 0 }]);
  assert.equal(kernel.launchSpec(identity).ok, false);
  assert.ok(kernel.agentBlockClosed(identity.agentId).ok);
  assert.ok(kernel.agentDisconnected(identity.agentId).ok);
  assert.equal(kernel.status().agents[0].state, "retired");
  assert.equal(kernel.launch({ agentId: identity.agentId }).ok, false);
});

test("a forge failure records evidence without a Task or attempt", t => {
  const { kernel, record } = setup(t, ["logs-1"]);
  const goalId = "goal-without-task";
  const repository = "https://github.com/owner/project.git";
  const pullRequest = { number: 1, nodeId: "pr-1", url: "https://github.com/owner/project/pull/1" };
  const workRepositoryId = record.transaction(tx => {
    tx.insertGoal({ id: goalId, taskId: null, title: "Update file" });
    tx.insertWorkRepository(null, { goalId, repository, source: repository, branch: "fix/file", startCommit: commit, deliveryKind: "github" });
    const { id } = tx.workRepositoryForGoal(goalId)!;
    tx.requestGit({ kind: "push-branch", id: "push-1", workRepositoryId: id, repository, branch: "fix/file", commit,
      lastPushed: null, after: null });
    tx.finishGit("push-1", { status: "pushed" });
    tx.requestPullRequest({ kind: "deliver-pull-request", id: "push-1", workRepositoryId: id, repository,
      branch: "fix/file", baseBranch: "main", commit, title: "Update file", body: "Updated file" }, 42);
    tx.finishPullRequest("push-1", pullRequest, 42);
    tx.setForgeGate("push-1", { state: "waiting" }, "waiting", 42);
    return { ok: true, id };
  }).id;
  assert.ok(kernel.ciReadFinished("push-1", 42, { commit, results: [{ status: "failed", name: "CI", url: pullRequest.url }] }).ok);
  assert.deepEqual(record.events().at(-1), { kind: "forge-gate-failed", workRepositoryId, at: 42 });
  const pending = kernel.pendingEffects().find(effect => effect.kind === "fetch-forge-logs");
  assert.equal(pending?.workRepositoryId, workRepositoryId);
  assert.ok(kernel.forgeLogsFetched("logs-1", {}).ok);
  assert.deepEqual(record.forgeLogTails("logs-1"), {});
});

test("a recorded retirement can finish for a Goal with no Task or attempt", t => {
  const { kernel, record } = setup(t, launchIds);
  const launch = kernel.launch({ role: "engineer" });
  assert.ok(launch.ok);
  const { agentId } = launch.value;
  const goalId = "goal-without-task";
  assert.ok(record.transaction(tx => {
    tx.insertGoal({ id: goalId, taskId: null, title: "Repository-free work" });
    tx.acceptGoal(goalId);
    tx.requestRetirement(agentId, goalId);
    return { ok: true };
  }).ok);

  assert.ok(kernel.agentBlockClosed(agentId).ok);
  assert.ok(kernel.agentDisconnected(agentId).ok);
  assert.deepEqual(kernel.status().tasks, []);
  assert.equal(kernel.status().agents[0].state, "retired");
  assert.deepEqual(record.events().at(-1), { kind: "agent-retired", goalId, agentId, at: 42 });
  assert.ok(!kernel.pendingEffects().some(effect => effect.kind === "remove-workspace" || effect.kind === "retire-agent"));
});

test("reporting the GitHub start commit produces a result but no delivery to accept", t => {
  const { kernel } = setup(t, ["task-1", "fetch-1", "agent-1", conversation, "workspace-1", "attempt-1", "message-1", "copy-1"]);
  const repository = "https://github.com/owner/project.git";
  assert.ok(kernel.createGoal({ ...goalInput, repository: { ...start, repository } }).ok);
  assert.ok(kernel.checkoutFinished("fetch-1", { ...preparedCheckout, repository }).ok);
  assert.ok(kernel.dispatch("task-1", []).ok);
  assert.ok(kernel.reportOutcome({ agentId: "agent-1", launchNumber: 1 },
    { attemptId: "attempt-1", result: "done", summary: "Already fixed", commit }).ok);
  assert.ok(kernel.copyCommitFinished("copy-1", { status: "accepted", commits: [] }).ok);
  assert.equal(kernel.status().tasks[0].resultCommit, commit);
  assert.deepEqual(kernel.acceptGoal({ goalId: "goal-1", commit }), { ok: false, reason: "unexpected-commit" });
  assert.ok(kernel.acceptGoal({ goalId: "goal-1" }).ok);
});

for (const withRepository of [false, true]) {
  test(`a commitless Task makes its Goal ready without delivery ${withRepository ? "with" : "without"} a repository`, t => {
    const { kernel, record } = setup(t, ["task-1", ...(withRepository ? ["fetch-1"] : []),
      "agent-1", conversation, ...(withRepository ? ["workspace-1"] : ["effect-1"]), "attempt-1", "message-1"]);
    assert.ok(kernel.createGoal(withRepository ? goalInput : plan).ok);
    if (withRepository) assert.ok(kernel.checkoutFinished("fetch-1", preparedCheckout).ok);
    assert.ok(kernel.dispatch("task-1", []).ok);
    const report = { version: 1, kind: "report-outcome", sequence: 1, attemptId: "attempt-1", result: "done", summary: "Reviewed" } as const;
    const identity = { agentId: "agent-1", launchNumber: 1 };
    assert.ok(kernel.applyReport(identity, report).ok);
    assert.equal(kernel.status().tasks[0].state, "done");
    assert.deepEqual(kernel.status().goals, [{ id: "goal-1", taskId: "task-1", title: withRepository ? goalInput.title : plan.title,
      state: "ready", resultCommit: null, delivery: null, acceptCommits: [] }]);
    assert.ok(!record.pendingEffects().some(effect => effect.kind === "copy-commit" || effect.kind === "deliver-branch"));
    const events = record.events();
    assert.ok(kernel.applyReport(identity, report).ok);
    assert.deepEqual(record.events(), events);
    const before = kernel.status();
    const pending = record.pendingEffects();
    assert.deepEqual(kernel.acceptGoal({ goalId: "goal-1", commit }), { ok: false, reason: "unexpected-commit" });
    assert.deepEqual(kernel.status(), before);
    assert.deepEqual(record.events(), events);
    assert.deepEqual(record.pendingEffects(), pending);
    assert.ok(kernel.acceptGoal({ goalId: "goal-1" }).ok);
    assert.equal(kernel.status().goals[0].state, "accepted");
    const acceptedEvents = record.events();
    const acceptedEffects = record.pendingEffects();
    assert.deepEqual(kernel.acceptGoal({ goalId: "goal-1" }), { ok: false, reason: "goal-already-accepted" });
    assert.deepEqual(record.events(), acceptedEvents);
    assert.deepEqual(record.pendingEffects(), acceptedEffects);
  });
}

test("refused Goal titles and branches leave nothing in the Record", t => {
  const { kernel, record } = setup(t, ["task-1", "fetch-1", "task-2", "fetch-2"], false);
  for (const title of ["", "Fix TEG", "Fix (teG)", "Fix teg_config"]) {
    assert.deepEqual(kernel.createGoal({ ...goalInput, title }), { ok: false, reason: "invalid-title" });
  }
  for (const branch of ["", "HEAD", "-x", "/fix", "fix/", "fix//x", "fix..x", ".fix", "fix.lock/x", "fix.",
    "fix with spaces", "fix\n", "a\\b", "fix?", "fix~x", "fix^x", "fix:x", "fix@{x", "fix/*", "fix/x[y]", "fix/TEG", "fix/teg_issue"]) {
    assert.deepEqual(kernel.createGoal({ ...goalInput, repository: { ...start, branch } }), { ok: false, reason: "invalid-branch" }, branch);
  }
  assert.deepEqual(kernel.status().goals, []);
  assert.deepEqual(kernel.status().tasks, []);
  assert.deepEqual(record.events(), []);
  assert.deepEqual(record.pendingEffects(), []);
  assert.ok(kernel.createGoal({ ...goalInput, title: "Improve integration", repository: { ...start, branch: "fix/integration-tests" } }).ok);
  const before = { status: kernel.status(), events: record.events(), effects: record.pendingEffects() };
  for (const branch of ["fix/integration-tests", "fix", "fix/integration-tests/more"]) {
    assert.deepEqual(kernel.createGoal({ ...goalInput, repository: { ...start, branch } }), { ok: false, reason: "branch-in-use" });
  }
  assert.deepEqual({ status: kernel.status(), events: record.events(), effects: record.pendingEffects() }, before);
  assert.ok(kernel.createGoal({ ...goalInput, repository: { ...start, source: "/other", repository: "/other",
    branch: "fix/integration-tests" } }).ok);
});

test("instructions too large for the Task frame do not enter the Record", t => {
  const { kernel, record } = setup(t, undefined, false);
  assert.deepEqual(kernel.createGoal({ ...plan, instructions: "\\".repeat(16_384) }),
    { ok: false, reason: "invalid-message" });
  assert.deepEqual(record.readyTasks(), []);
  assert.deepEqual(record.events(), []);
});

test("launch waits for the recorded Workspace and reuses it for the same Agent and repository", t => {
  const { kernel, record } = setup(t, ["task-1", "fetch-1", "agent-1", conversation, "workspace-1", "effect-1",
    "task-2", "fetch-2"]);
  assert.ok(kernel.createGoal(goalInput).ok);
  assert.deepEqual(record.task("task-1"), { id: "task-1", role: goalInput.role, instructions: goalInput.instructions,
    attemptId: null, state: "pending" });
  const { id, ...work } = record.workRepository("task-1")!;
  assert.ok(id > 0);
  assert.deepEqual(work, { repository: "/source", source: "/source", baseBranch: null, branch: "fix/change",
    state: "pending", startCommit: commit, resultCommit: commit, checkout: null, deliveryKind: "local" });
  assert.deepEqual(record.pendingEffects(), [{ kind: "fetch-checkout", id: "fetch-1", taskId: "task-1", source: "/source", repository: "/source" }]);
  assert.equal(kernel.launch({ taskId: "task-1" }).ok, false);
  const checkout = { ...preparedCheckout, userCheckout: "/source" };
  assert.ok(kernel.checkoutFinished("fetch-1", checkout).ok);

  const launch = kernel.launch({ taskId: "task-1" });
  assert.ok(launch.ok);
  const workspace = { path: "/workspaces/agent-1", gitDir: checkout.gitDir, branch: "teg/task-1/agent-1" };
  assert.deepEqual(record.pendingEffects(), [{ kind: "create-workspace", id: "workspace-1", taskId: "task-1",
    agentId: "agent-1", launchNumber: 1, repository: "/source", commit, ...workspace, identity: gitIdentity }]);
  assert.equal(record.workspace("agent-1", "/source"), undefined);
  assert.equal(kernel.launchSpec(launch.value).ok, false);
  assert.deepEqual(kernel.requestWorkspace("task-1", "agent-1"), { ok: true, value: undefined });
  assert.equal(record.pendingEffects().length, 1);

  assert.equal(kernel.workspaceCreated("workspace-1", { ...workspace, branch: "wrong" }).ok, false);
  assert.equal(record.workspace("agent-1", "/source"), undefined);
  assert.equal(record.pendingEffects()[0]?.kind, "create-workspace");
  assert.ok(kernel.workspaceCreated("workspace-1", workspace).ok);
  assert.ok(kernel.workspaceCreated("workspace-1", workspace).ok);
  assert.deepEqual(record.workspace("agent-1", "/source"), workspace);
  assert.deepEqual(kernel.requestWorkspace("task-1", "agent-1"), { ok: true, value: workspace });
  assert.equal(record.pendingEffects()[0]?.kind, "model-token");
  assert.ok(kernel.modelTokenFinished("effect-1", { expires: 3_600_042 }).ok);
  assert.deepEqual(record.pendingEffects(), [{ kind: "create-block", id: "effect-1", agentId: "agent-1",
    launchNumber: 1, sessionLabel: "teg" }]);
  const spec = kernel.launchSpec(launch.value);
  assert.ok(spec.ok);
  assert.deepEqual(spec.value.workspace, { path: workspace.path, gitDir: workspace.gitDir });
  assert.deepEqual(spec.value.confinement, {
    env: { PATH: "/bin", HOME: "/agents/agent-1", TMPDIR: "/agents/agent-1" },
    hidden: ["/home/user", "/agents"], readOnly: ["/source"],
    writable: ["/agents/agent-1", workspace.path, workspace.gitDir],
    writeProtected: ["/checkouts/source.git/config", "/checkouts/source.git/hooks", "/checkouts/source.git/identities"], localSockets: false,
  });

  assert.ok(kernel.createGoal({ ...goalInput, repository: { ...start, source: "/other-checkout", branch: "fix/other" } }).ok);
  assert.ok(kernel.checkoutFinished("fetch-2", checkout).ok);
  assert.deepEqual(kernel.requestWorkspace("task-2", "agent-1"), { ok: true, value: workspace });
  assert.deepEqual(record.pendingEffects().map(effect => effect.kind), ["create-block"]);
});

test("failure to request a Workspace rolls back the launch and its event", t => {
  const { kernel, record } = setup(t, ["task-1", "duplicate", "agent-1", conversation, "duplicate"]);
  assert.ok(kernel.createGoal(goalInput).ok);
  assert.ok(kernel.checkoutFinished("duplicate", preparedCheckout).ok);
  const events = record.events();
  assert.throws(() => kernel.launch({ taskId: "task-1" }), /UNIQUE constraint failed: git_effects.id/);
  assert.equal(record.agent("agent-1"), undefined);
  assert.deepEqual(record.events(), events);
  assert.deepEqual(record.pendingEffects(), []);
});

test("a Task without a repository requests no Git effects", t => {
  const { kernel, record } = setup(t, ["task-1", ...launchIds]);
  assert.ok(kernel.createGoal(plan).ok);
  assert.deepEqual(record.pendingEffects(), []);
  assert.ok(kernel.launch({ taskId: "task-1" }).ok);
  assert.equal(record.agent("agent-1")?.spec.workspace, undefined);
  assert.equal(record.pendingEffects()[0]?.kind, "model-token");
});

test("dispatch assigns a ready Task to an idle Agent and records its message intent", t => {
  const { kernel, record } = setup(t, [...launchIds, "task-1", "attempt-1", "message-1"]);
  const launch = kernel.launch({ role: "engineer" });
  assert.ok(launch.ok);
  assert.ok(kernel.modelTokenFinished("effect-1", { expires: 3_600_042 }).ok);
  assert.ok(kernel.blockCreated("effect-1", "block:test").ok);
  assert.ok(kernel.hello(launch.value).ok);
  const goal = kernel.createGoal(plan);
  assert.ok(goal.ok);
  const { taskId } = goal.value;
  assert.ok(kernel.dispatch(taskId, [launch.value.agentId]).ok);
  assert.equal(record.task(taskId)?.attemptId, "attempt-1");
  assert.deepEqual(record.attempt("attempt-1"), { id: "attempt-1", taskId, agentId: "agent-1",
    reported: null, outcome: null, failureReason: null });
  assert.equal(record.agent("agent-1")?.state, "working");
  assert.deepEqual(record.pendingEffects(), [{ kind: "send-message", id: "message-1", agentId: "agent-1",
    message: { version: 1, kind: "task-message", id: "message-1", attemptId: "attempt-1", taskId,
      workspace: null, instructions: `Make a plan\n\n${commitInstructions}` } }]);
  assert.equal(kernel.dispatch(taskId, [launch.value.agentId]).ok, false);
});

test("a repository Task becomes pending, ready, assigned and done in order", t => {
  const { kernel, record } = setup(t, ["task-1", "fetch-1", "agent-1", conversation,
    "workspace-1", "attempt-1", "message-1", "copy-1", "delivery-1"]);
  const state = () => kernel.status().tasks[0]?.state;
  assert.ok(kernel.createGoal(goalInput).ok);
  assert.equal(state(), "pending");
  assert.deepEqual(record.readyTasks(), []);
  assert.equal(kernel.dispatch("task-1", []).ok, false);
  assert.ok(kernel.checkoutFinished("fetch-1", preparedCheckout).ok);
  assert.equal(state(), "ready");
  assert.deepEqual(record.readyTasks(), ["task-1"]);
  assert.ok(kernel.dispatch("task-1", []).ok);
  assert.equal(state(), "assigned");
  assert.deepEqual(record.readyTasks(), []);
  const identity = { agentId: "agent-1", launchNumber: 1 };
  const report = { attemptId: "attempt-1", result: "done" as const, commit: "2".repeat(40), summary: "Changed the file" };
  assert.equal(kernel.reportOutcome({ ...identity, launchNumber: 2 }, report).ok, false);
  assert.equal(kernel.reportOutcome(identity, { ...report, attemptId: "unknown" }).ok, false);
  assert.equal(record.attempt(report.attemptId)?.reported, null);
  const entry = { ...report, version: 1, kind: "report-outcome", sequence: 3 } as const;
  const snapshot = () => ({ status: kernel.status(), events: record.events(),
    attempt: record.attempt(report.attemptId), effects: record.pendingEffects() });
  const before = snapshot();
  assert.deepEqual(kernel.applyReport(identity, { ...entry, sequence: 1, attemptId: "unknown" }),
    { ok: false, reason: "not-current-attempt" });
  assert.deepEqual(snapshot(), before);
  assert.ok(kernel.applyReport(identity, entry).ok);
  const applied = snapshot();
  assert.deepEqual(kernel.applyReport(identity, { ...entry, sequence: 4 }),
    { ok: false, reason: "already-reported" });
  assert.deepEqual(snapshot(), applied);
  assert.deepEqual(record.attempt(report.attemptId)?.reported,
    { result: "done", commit: report.commit, summary: report.summary });
  assert.equal(record.attempt(report.attemptId)?.outcome, null);
  assert.equal(state(), "assigned");
  assert.equal(record.workRepository("task-1")?.resultCommit, commit);
  assert.ok(kernel.applyReport(identity, entry).ok);
  assert.equal(kernel.applyReport(identity, { ...entry, commit }).ok, false);
  const copies = record.pendingEffects().filter(effect => effect.kind === "copy-commit");
  assert.equal(copies.length, 1);
  assert.ok(kernel.copyCommitFinished(copies[0].id, acceptedCopy).ok);
  assert.equal(record.attempt(report.attemptId)?.outcome, "done");
  assert.equal(state(), "done");
  assert.equal(record.workRepository("task-1")?.resultCommit, report.commit);
  assert.deepEqual(kernel.status().tasks[0], { id: "task-1", role: "engineer", state: "done",
    agentId: "agent-1", attemptId: "attempt-1", baseBranch: "main", startCommit: commit,
    resultCommit: report.commit, reportedResult: "done", outcome: "done" });
  const events = record.events();
  assert.ok(kernel.applyReport(identity, entry).ok);
  assert.ok(kernel.reportOutcome(identity, report).ok);
  assert.ok(kernel.copyCommitFinished("copy-1", acceptedCopy).ok);
  assert.deepEqual(record.events(), events);
  assert.ok(!record.pendingEffects().some(effect => effect.kind === "copy-commit"));
});

test("only a Specialist may report its own current attempt, and blocked is recorded without a copy", t => {
  const { kernel, record, roles } = setup(t, ["task-1", ...launchIds, "attempt-1", "message-1",
    "agent-2", "a11a1b37-7cea-4f4a-9a05-de7df8010304", "effect-2"]);
  roles.set("director", { kind: "director", env: {} });
  assert.deepEqual(kernel.createGoal({ ...plan, role: "director" }), { ok: false, reason: "invalid-message" });
  assert.ok(kernel.createGoal(plan).ok);
  assert.ok(kernel.dispatch("task-1", []).ok);
  assert.ok(kernel.launch({ role: "director" }).ok);
  const engineer = { agentId: "agent-1", launchNumber: 1 };
  const director = { agentId: "agent-2", launchNumber: 1 };
  const report = { version: 1, kind: "report-outcome", sequence: 1, attemptId: "attempt-2", result: "blocked",
    summary: "Need input" } as const;
  const before = record.events();
  assert.equal(kernel.applyReport(engineer, report).ok, false);
  assert.deepEqual(kernel.applyReport(director, { ...report, attemptId: "attempt-1" }), { ok: false, reason: "invalid-message" });
  assert.equal(record.attempt("attempt-1")?.reported, null);
  assert.deepEqual(record.events(), before);
  assert.ok(kernel.applyReport(engineer, { ...report, attemptId: "attempt-1" }).ok);
  assert.equal(record.attempt("attempt-1")?.outcome, "blocked");
  assert.equal(kernel.status().goals[0].state, "open");
  assert.deepEqual(record.attempt("attempt-1")?.reported, { result: "blocked", summary: "Need input" });
  assert.deepEqual(kernel.status().tasks[0], { id: "task-1", role: "engineer", state: "assigned",
    agentId: "agent-1", attemptId: "attempt-1", baseBranch: null, startCommit: null,
    resultCommit: null, reportedResult: "blocked", outcome: "blocked" });
  assert.ok(!record.pendingEffects().some(effect => effect.kind === "copy-commit"));
});

for (const outcome of ["missing-commit", "not-descendant"] as const) {
  test(`status shows ${outcome} without changing the Task state or result commit`, t => {
    const { kernel } = setup(t, ["task-1", "fetch-1", "agent-1", conversation,
      "workspace-1", "attempt-1", "message-1", "copy-1"]);
    assert.ok(kernel.createGoal(goalInput).ok);
    assert.ok(kernel.checkoutFinished("fetch-1", preparedCheckout).ok);
    assert.ok(kernel.dispatch("task-1", []).ok);
    assert.ok(kernel.reportOutcome({ agentId: "agent-1", launchNumber: 1 }, {
      attemptId: "attempt-1", result: "done", commit: "2".repeat(40), summary: "Changed the file",
    }).ok);
    assert.ok(kernel.copyCommitFinished("copy-1", { status: outcome }).ok);
    assert.deepEqual(kernel.status().tasks[0], { id: "task-1", role: "engineer", state: "assigned",
      agentId: "agent-1", attemptId: "attempt-1", baseBranch: "main", startCommit: commit,
      resultCommit: commit, reportedResult: "done", outcome });
  });
}

test("journal replay across launches confirms without changing the Record", t => {
  const { kernel, record } = setup(t, ["task-1", ...launchIds, "attempt-1", "message-1", "effect-2"]);
  assert.ok(kernel.createGoal(plan).ok);
  assert.ok(kernel.dispatch("task-1", []).ok);
  const identity = { agentId: "agent-1", launchNumber: 1 };
  const report = { version: 1, kind: "report-outcome", sequence: 1, attemptId: "attempt-1",
    result: "failed", summary: "Could not make a plan" } as const;
  assert.equal(kernel.applyReport(identity, { ...report, attemptId: "attempt-2" }).ok, false);
  assert.ok(kernel.applyReport(identity, report).ok);
  assert.equal(record.task("task-1")?.state, "failed");
  assert.equal(kernel.status().goals[0].state, "open");
  assert.equal(record.attempt("attempt-1")?.outcome, "failed");
  assert.ok(kernel.modelTokenFinished("effect-1", { expires: 3_600_042 }).ok);
  const relaunch = kernel.launch({ agentId: identity.agentId });
  assert.ok(relaunch.ok);
  assert.equal(relaunch.value.launchNumber, 2);
  const events = record.events();
  const effects = record.pendingEffects();
  assert.equal(kernel.applyReport(identity, report).ok, false);
  assert.ok(kernel.applyReport(relaunch.value, report).ok);
  assert.equal(kernel.applyReport(relaunch.value, { ...report, attemptId: "attempt-2" }).ok, false);
  assert.equal(kernel.applyReport(relaunch.value, { ...report, sequence: 2, result: "done" }).ok, false);
  assert.deepEqual(record.events(), events);
  assert.deepEqual(record.pendingEffects(), effects);
});

test("hello re-requests only unacknowledged messages and acknowledgements belong to the current launch", t => {
  const { kernel, record } = setup(t, ["task-1", ...launchIds, "attempt-1", "message-1"]);
  assert.ok(kernel.createGoal(plan).ok);
  assert.ok(kernel.dispatch("task-1", []).ok);
  assert.ok(kernel.modelTokenFinished("effect-1", { expires: 3_600_042 }).ok);
  assert.ok(kernel.blockCreated("effect-1", "block:test").ok);
  const identity = { agentId: "agent-1", launchNumber: 1 };
  assert.ok(kernel.hello(identity).ok);
  const [send] = record.pendingEffects();
  assert.equal(send.kind, "send-message");
  assert.equal(kernel.acknowledgeMessage(identity, send.id).ok, false);
  assert.ok(kernel.messageSent(identity, send.id).ok);
  assert.deepEqual(record.pendingEffects(), []);
  assert.ok(kernel.hello(identity).ok);
  assert.deepEqual(record.pendingEffects(), [send]);
  assert.equal(kernel.acknowledgeMessage({ ...identity, launchNumber: 2 }, send.id).ok, false);
  assert.ok(kernel.messageSent(identity, send.id).ok);
  assert.ok(kernel.acknowledgeMessage(identity, send.id).ok);
  assert.ok(kernel.acknowledgeMessage(identity, send.id).ok);
  assert.ok(kernel.hello(identity).ok);
  assert.deepEqual(record.pendingEffects(), []);
  assert.equal(record.events().filter(event => event.kind === "message-acknowledged").length, 1);
});

test("dispatch rolls back the assignment and attempt when it cannot request delivery", t => {
  const { kernel, record } = setup(t, ["task-1", ...launchIds, "attempt-1", "message-1",
    "task-2", "agent-2", "b11a1b37-7cea-4f4a-9a05-de7df8010303", "effect-2", "attempt-2", "message-1"]);
  for (const id of ["task-1", "task-2"]) {
    const created = kernel.createGoal(plan);
    assert.ok(created.ok);
    assert.equal(created.value.taskId, id);
    if (id === "task-1") assert.ok(kernel.dispatch(id, []).ok);
  }
  const pending = record.pendingEffects();
  const events = record.events();
  assert.throws(() => kernel.dispatch("task-2", []), /UNIQUE constraint failed: messages.id/);
  assert.equal(record.task("task-2")?.attemptId, null);
  assert.equal(record.attempt("attempt-2"), undefined);
  assert.equal(record.agent("agent-2"), undefined);
  assert.deepEqual(record.pendingEffects(), pending);
  assert.deepEqual(record.events(), events);
});

test("a provider without supported bearer tokens is refused before launch", t => {
  const { kernel, record, roles } = setup(t);
  roles.set("engineer", { env: { PATH: "/bin" }, provider: "anthropic" });
  assert.deepEqual(kernel.launch({ role: "engineer" }), { ok: false, reason: "invalid-message" });
  assert.equal(record.agent("agent-1"), undefined);
  assert.deepEqual(record.pendingEffects(), []);
});

test("launch records an Agent and its intent before the block exists", t => {
  const { kernel, record } = setup(t);
  assert.deepEqual(kernel.launch({ role: "engineer" }), { ok: true, value: { agentId: "agent-1", launchNumber: 1 } });
  assert.deepEqual(record.agent("agent-1"), {
    agentId: "agent-1", role: "engineer", roleKind: "specialist", state: "starting", launchNumber: 1, blockId: null,
    provider: "openai-codex", modelExpires: null,
    spec: { sessionId: "a11a1b37-7cea-4f4a-9a05-de7df8010303", agentDir: "/agents/agent-1",
      confinement: { env: { PATH: "/bin", HOME: "/agents/agent-1", TMPDIR: "/agents/agent-1" },
        hidden: ["/home/user", "/agents"], readOnly: [], writable: ["/agents/agent-1"],
        writeProtected: [], localSockets: false } },
  });
  assert.deepEqual(record.pendingEffects(), [{ id: "effect-1", kind: "model-token", provider: "openai-codex",
    targets: [{ agentId: "agent-1", launchNumber: 1 }], blockEffectId: "effect-1" }]);
  assert.deepEqual(record.events().at(-2), { kind: "agent-launch", agentId: "agent-1", launchNumber: 1, at: 42 });
  assert.equal(kernel.blockCreated("effect-1", "block:test").ok, false);
  assert.ok(kernel.modelTokenFinished("effect-1", { expires: 3_600_042 }).ok);
  assert.equal(kernel.blockCreated("effect-1", "block:test").ok, true);
  assert.equal(record.agent("agent-1")?.blockId, "block:test");
  assert.deepEqual(record.pendingEffects(), []);
  assert.equal(record.events().at(-1)?.kind, "block-created");
});

test("a later launch keeps the stored spec and accepts only its own hello", t => {
  const { kernel, record, roles } = setup(t);
  const extensions = ["/role/probe.ts"];
  const mcpServers = { probe: { command: "node", args: ["/role/server.ts"] } };
  roles.set("engineer", { env: { PATH: "/bin" }, extensions, mcpServers });
  assert.ok(kernel.launch({ role: "engineer" }).ok);
  assert.ok(kernel.modelTokenFinished("effect-1", { expires: 3_600_042 }).ok);
  const first = record.agent("agent-1")!;
  assert.deepEqual(first.spec.extensions, extensions);
  assert.deepEqual(first.spec.mcpServers, mcpServers);
  roles.set("engineer", { env: { PATH: "/changed" }, provider: "github-copilot" });
  const newest = { agentId: "agent-1", launchNumber: 2 };
  assert.deepEqual(kernel.launch({ agentId: "agent-1" }), { ok: true, value: newest });
  assert.equal(record.agent("agent-1")?.provider, "openai-codex");
  assert.ok(kernel.modelTokenFinished("effect-2", { expires: 3_600_042 }).ok);
  assert.deepEqual(kernel.launchSpec(newest), { ok: true, value: first.spec });
  const events = record.events();
  const pending = record.pendingEffects();
  const stale = { ...newest, launchNumber: 1 };
  assert.deepEqual(kernel.launchSpec(stale), { ok: false, reason: "launch-mismatch" });
  assert.deepEqual(kernel.hello(stale), { ok: false, reason: "launch-mismatch" });
  assert.equal(record.agent("agent-1")?.state, "starting");
  assert.deepEqual(record.events(), events);
  assert.deepEqual(record.pendingEffects(), pending);

  // A result for the earlier launch must not become the current block.
  assert.equal(kernel.blockCreated("effect-1", "block:old").ok, true);
  assert.equal(record.agent("agent-1")?.blockId, null);
  assert.equal(kernel.hello(newest).ok, true);
  assert.equal(record.agent("agent-1")?.state, "idle");
});

test("failure to request a block rolls back the launch number and event", t => {
  const { kernel, record } = setup(t, [...launchIds, "effect-1"]);
  kernel.launch({ role: "engineer" });
  assert.ok(kernel.modelTokenFinished("effect-1", { expires: 3_600_042 }).ok);
  kernel.blockCreated("effect-1", "block:first");
  kernel.hello({ agentId: "agent-1", launchNumber: 1 });
  const agent = record.agent("agent-1");
  const events = record.events();
  assert.throws(() => kernel.launch({ agentId: "agent-1" }), /UNIQUE constraint failed: effects.id/);
  assert.deepEqual(record.agent("agent-1"), agent);
  assert.deepEqual(record.events(), events);
  assert.deepEqual(record.pendingEffects(), []);
});
