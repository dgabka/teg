import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { openRecord } from "../record/index.ts";
import { testRootPrefix } from "../paths.ts";
import { fakeClock, passStartupProbe } from "../testkit/index.ts";
import { createKernel } from "./index.ts";
import type { KernelOptions } from "./index.ts";

function setup(t: TestContext) {
  const root = mkdtempSync(testRootPrefix());
  const path = join(root, "record.sqlite");
  let record = openRecord(path);
  t.after(() => { record.close(); rmSync(root, { recursive: true, force: true }); });
  const clock = fakeClock(42);
  const definition = { name: "review", director: "director", planner: "planner", staffing: { planner: 1, engineer: 1 }, reviewCycleLimit: 2, gates: [] };
  const options: KernelOptions = {
    roles: new Map([["lead", { kind: "chief", env: {} }], ["director", { kind: "director", env: {} }],
      ["planner", { env: {} }], ["engineer", { env: {} }]]),
    clock, newId: randomUUID, home: "/home/user", agentsDirectory: "/agents", operationDefinitions: [definition],
    agentDirectory: id => `/agents/${id}`, workspaceDirectory: (repo, id) => `/workspaces${repo}/${id}`,
  };
  let kernel = createKernel(record, options);
  passStartupProbe(kernel);
  function restart() {
    record.close();
    record = openRecord(path);
    kernel = createKernel(record, options);
    assert.ok(kernel.recoverFailedLaunches().ok);
    passStartupProbe(kernel);
  }
  assert.ok(kernel.ensureChief([]).ok);
  const [chief] = record.agentStatuses();
  const address = "/source";
  const started = kernel.applyReport(chief, { version: 1, kind: "start-operation", sequence: 1, definition: definition.name,
    title: "Improve source", instructions: "Prepare a Plan", repositories: [{ address }] },
    { gateRepositories: {}, repositories: [{ source: address, repository: address }] });
  assert.ok(started.ok && started.value && "operationId" in started.value);
  const { operationId } = started.value;
  const operation = record.operation(operationId)!;
  const director = { agentId: operation.directorId, launchNumber: 1 };
  const login = (agentId: string) => kernel.pendingEffects().find(effect =>
    effect.kind === "model-token" && effect.targets.some(target => target.agentId === agentId));
  const completeLogin = (agentId: string) => {
    const token = login(agentId);
    assert.ok(token);
    assert.ok(kernel.modelTokenFinished(token.id, { expires: clock.now() + 600_000 }).ok);
    assert.ok(kernel.blockCreated(token.id, randomUUID()).ok);
  };
  return { get kernel() { return kernel; }, get record() { return record; }, clock, chief, director, operationId, restart, login, completeLogin };
}

test("Operation launch retries preserve waiting notices and attempts, with one Chief notice per series", t => {
  const world = setup(t);
  const { chief, director, clock, login, completeLogin } = world;
  const chiefNotices = () => world.kernel.pendingEffects().filter(effect => effect.kind === "send-message" &&
    effect.agentId === chief.agentId && effect.message.kind === "operation-notice");
  for (const delay of [5_000, 10_000, 20_000, 40_000, 80_000, 160_000, 300_000, 300_000, 300_000, 300_000]) {
    const token = login(director.agentId);
    assert.ok(token);
    assert.ok(world.kernel.modelTokenFinished(token.id, { error: "login unavailable" }).ok);
    if (delay === 20_000) world.restart();
    assert.deepEqual(world.kernel.status().agents.find(agent => agent.agentId === director.agentId)?.launchRetry,
      { error: "login unavailable", nextAt: clock.now() + delay });
    assert.equal(chiefNotices().length, 1);
    clock.advance(delay - 1);
    assert.ok(world.kernel.resumeWaitingAgents([]).ok);
    assert.equal(login(director.agentId), undefined);
    clock.advance(1);
    assert.ok(world.kernel.resumeWaitingAgents([]).ok);
  }
  completeLogin(director.agentId);
  assert.equal(world.kernel.status().agents.find(agent => agent.agentId === director.agentId)?.launchRetry, undefined);
  assert.ok(world.kernel.hello(director).ok);
  const delivery = world.kernel.pendingEffects().find(effect => effect.kind === "send-message" && effect.agentId === director.agentId);
  assert.ok(delivery && delivery.kind === "send-message" && delivery.message.kind === "operation-message");
  assert.ok(world.kernel.messageSent(director, delivery.id).ok);
  assert.ok(world.kernel.acknowledgeMessage(director, delivery.id).ok);
  assert.ok(world.kernel.hello(director).ok);
  assert.equal(world.kernel.pendingEffects().some(effect => effect.id === delivery.id), false);

  const { kernel, record, operationId } = world;
  assert.ok(kernel.applyReport(director, { version: 1, kind: "agent-settled", sequence: 1, ...director,
    lastMessageId: delivery.id, error: false }).ok);
  assert.ok(kernel.requestIdleStops().ok);
  assert.ok(kernel.stopBlockClosed(director).ok);
  assert.ok(kernel.stopDisconnected(director).ok);
  assert.ok(kernel.resumeWaitingAgents([]).ok);
  assert.equal(login(director.agentId), undefined);

  const checkout = kernel.pendingEffects().find(effect => effect.kind === "fetch-checkout");
  assert.ok(checkout);
  assert.ok(kernel.checkoutFinished(checkout.id, { repository: "/source", gitDir: "/checkouts/source.git",
    startCommit: "1".repeat(40), baseBranch: "main", identity: { name: "Fixture Author", email: "author@example.invalid" } }).ok);
  assert.ok(kernel.preparePlanningTasks().ok);
  const planner = kernel.dispatch(record.readyTasks()[0], []);
  assert.ok(planner.ok);
  function failAssignment(agentId: string, taskId: string, attemptId: string) {
    const workspace = kernel.pendingEffects().find(effect => effect.kind === "create-workspace" && effect.agentId === agentId);
    if (workspace?.kind === "create-workspace") assert.ok(kernel.workspaceCreated(workspace.id, workspace).ok);
    const token = login(agentId);
    assert.ok(token);
    assert.ok(kernel.modelTokenFinished(token.id, { error: "login unavailable" }).ok);
    assert.equal(record.task(taskId)?.attemptId, attemptId);
    assert.equal(record.task(taskId)?.state, "assigned");
    assert.equal(record.attempt(attemptId)?.outcome, null);
  }
  failAssignment(planner.value.agentId, planner.value.taskId, planner.value.id);
  assert.ok(kernel.resumeWaitingAgents([]).ok);
  const secondLaunch = { ...director, launchNumber: 2 };
  const token = login(director.agentId);
  assert.ok(token);
  assert.ok(kernel.modelTokenFinished(token.id, { error: "login unavailable again" }).ok);
  assert.equal(chiefNotices().filter(effect => effect.kind === "send-message" && effect.message.kind === "operation-notice" && /for director:/.test(effect.message.text)).length, 2);
  const notice = kernel.pendingEffects().find(effect => effect.kind === "send-message" && effect.agentId === director.agentId);
  assert.ok(notice && notice.kind === "send-message" && notice.message.kind === "notice");
  clock.advance(5_000);
  assert.ok(kernel.resumeWaitingAgents([]).ok);
  completeLogin(director.agentId);
  completeLogin(planner.value.agentId);
  assert.ok(kernel.hello(secondLaunch).ok);
  assert.ok(kernel.messageSent(secondLaunch, notice.id).ok);
  assert.ok(kernel.acknowledgeMessage(secondLaunch, notice.id).ok);
  assert.ok(kernel.hello(secondLaunch).ok);
  assert.equal(kernel.pendingEffects().some(effect => effect.id === notice.id), false);

  const plannerIdentity = { agentId: planner.value.agentId, launchNumber: 1 };
  assert.ok(kernel.applyReport(plannerIdentity, { version: 1, kind: "submit-plan", sequence: 1, attemptId: planner.value.id,
    segments: [{ tasks: [{ key: "edit", role: "engineer", repository: "/source", instructions: "Edit file", dependencies: [] }] }] }).ok);
  assert.ok(kernel.applyReport(secondLaunch, { version: 1, kind: "accept-plan", sequence: 2, operationId, planVersion: 1 }).ok);
  assert.ok(kernel.dispatchPlanTasks().ok);
  const task = kernel.status().tasks.find(candidate => candidate.planTask?.key === "edit");
  assert.ok(task?.agentId && task.attemptId);
  failAssignment(task.agentId, task.id, task.attemptId);
  clock.advance(5_000);
  assert.ok(kernel.resumeWaitingAgents([]).ok);
  completeLogin(task.agentId);
  assert.ok(kernel.hello({ agentId: task.agentId, launchNumber: 1 }).ok);
  assert.equal(record.task(task.id)?.attemptId, task.attemptId);
});
