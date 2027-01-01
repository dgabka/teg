import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { agentCommand, decode, decodeAgentCommand, encode, lines, maxFrameBytes, maxLaunchFrameBytes, messages,
  ProtocolError, receive, startOperation, userCommand, validate, version } from "./index.ts";

const fixtures = JSON.parse(readFileSync(new URL("./fixtures/v1.json", import.meta.url), "utf8")) as {
  schema: keyof typeof messages;
  line: string;
  valid: boolean;
}[];

for (const { schema, line, valid } of fixtures) {
  test(`${schema} ${valid ? "accepts" : "rejects"} ${line}`, () => {
    if (valid) assert.deepEqual(decode(messages[schema], line), JSON.parse(line));
    else assert.throws(() => decode(messages[schema], line), ProtocolError);
  });
}

test("a malformed composed Gate identifies the field in the tool error", () => {
  const request = { title: "Review", instructions: "Check", repositories: [{ address: "/source" }],
    composedDefinition: { director: "lead", planner: "engineer", staffing: { engineer: 1 }, reviewCycleLimit: 1,
      gates: [{ kind: "command", name: "test", command: "true", timeoutMs: 0 }] } };
  assert.throws(() => validate(startOperation, request), /composedDefinition\/gates\/0\/timeoutMs/);
});

test("launch specifications distinguish a single Workspace from multiple Workspaces", () => {
  const base = { version, kind: "launch-spec", sessionId: "a11a1b37-7cea-4f4a-9a05-de7df8010303", agentDir: "/agent",
    confinement: { env: {}, hidden: [], readOnly: [], writable: ["/agent"], writeProtected: [], localSockets: false } };
  const workspace = { path: "/work/one", gitDir: "/git/one" };
  const workspaces = [{ repository: "/source/one", ...workspace }, { repository: "/source/two", path: "/work/two", gitDir: "/git/two" }];
  for (const spec of [{ ...base, workspace }, { ...base, workspaces }]) {
    assert.deepEqual(decode(messages.launchSpec, JSON.stringify(spec)), spec);
  }
  for (const fields of [{ workspace, workspaces }, { workspaces: [] }, { workspaces: [workspaces[0], workspace] },
    { workspaces: [workspaces[0], { ...workspaces[1], extra: true }] }]) {
    assert.throws(() => decode(messages.launchSpec, JSON.stringify({ ...base, ...fields })), ProtocolError);
  }
});

for (const command of [
  { version, kind: "accept-goal", goalId: "goal-1", commits: ["1".repeat(40), "2".repeat(40)] },
  { version, kind: "waive-forge-gate", goalId: "goal-1", commit: "1".repeat(40) },
  { version, kind: "waive-milestone-gate", goalId: "goal-1", gate: "Tests", commits: ["1".repeat(40), "2".repeat(40)] },
  { version, kind: "raise-limit", goalId: "goal-1", cycles: 3, commits: ["1".repeat(40)] },
]) test(`${command.kind} is a user command, not an Agent command`, () => {
  assert.deepEqual(decode(userCommand, JSON.stringify(command)), command);
  assert.throws(() => decode(agentCommand, JSON.stringify(command)), ProtocolError);
  assert.throws(() => decode(agentCommand, JSON.stringify({ ...command, sequence: 1 })), ProtocolError);
});

test("Plan review commands distinguish submission versions from failed-attempt retries", () => {
  const base = { version, sequence: 1, operationId: "operation" };
  for (const command of [
    { ...base, kind: "accept-plan", planVersion: 2 },
    { ...base, kind: "return-plan", planVersion: 2, instructions: "Split the first Task" },
    { ...base, kind: "return-plan", instructions: "Try again" },
  ]) {
    assert.deepEqual(decodeAgentCommand(JSON.stringify(command)), command);
    assert.throws(() => decode(userCommand, JSON.stringify(command)), ProtocolError);
  }
  for (const command of [
    { ...base, kind: "accept-plan" },
    { ...base, kind: "return-plan", planVersion: 0, instructions: "Try again" },
    { ...base, kind: "return-plan", planVersion: 2, instructions: " " },
  ]) assert.throws(() => decodeAgentCommand(JSON.stringify(command)), ProtocolError);
});

test("a Plan amendment accepts only typed changes and requires a version", () => {
  const base = { version, sequence: 2, kind: "amend-plan", operationId: "operation", planVersion: 1 };
  const task = { key: "second", role: "engineer", instructions: "Prepare the work", dependencies: ["first"] };
  const changes = [{ kind: "add-segment", milestone: "Finish" }, { kind: "add-task", task, at: { segment: 2 } },
    { kind: "update-task", key: "second", repository: null, at: { segment: 2, position: 1 } }, { kind: "cancel-task", key: "first" }];
  const command = { ...base, changes };
  assert.deepEqual(decodeAgentCommand(JSON.stringify(command)), command);
  for (const invalid of [{ ...command, planVersion: undefined }, { ...base, changes: [] },
    { ...base, changes: [{ ...changes[0], gates: [] }] },
    { ...base, changes: [{ ...changes[1], at: { segment: 0 } }] },
    { ...base, changes: [{ ...changes[2], instructions: "x".repeat(maxFrameBytes) }] },
  ]) assert.throws(() => decodeAgentCommand(JSON.stringify(invalid)), ProtocolError);
});

test("a Director reports exactly the publication fields, never a commit or a delivery mode", () => {
  const delivery = { repository: "/source", branch: "fix/file", title: "Fix file", description: "Repair the file" };
  const report = { version, sequence: 2, kind: "report-operation-outcome", operationId: "operation", planVersion: 1, summary: "Done" };
  for (const deliveries of [[], [delivery]]) {
    const line = JSON.stringify({ ...report, deliveries });
    assert.deepEqual(decodeAgentCommand(line), { ...report, deliveries });
    assert.throws(() => decode(userCommand, line), ProtocolError);
  }
  for (const fields of [{ branch: undefined }, { description: "" }, { commit: "a".repeat(40) }, { keepLocal: true }]) {
    assert.throws(() => decodeAgentCommand(JSON.stringify({ ...report, deliveries: [{ ...delivery, ...fields }] })), ProtocolError);
  }
});

test("a Director can request delivery again but cannot supply a commit or lease", () => {
  const request = { version, sequence: 3, kind: "deliver-again", operationId: "operation", repository: "/source" };
  for (const command of [request, { ...request, branch: "fix/new" }]) {
    assert.deepEqual(decodeAgentCommand(JSON.stringify(command)), command);
    assert.throws(() => decode(userCommand, JSON.stringify(command)), ProtocolError);
  }
  for (const fields of [{ branch: " " }, { repository: undefined }, { commit: "a".repeat(40) }, { lastPushed: null }]) {
    assert.throws(() => decodeAgentCommand(JSON.stringify({ ...request, ...fields })), ProtocolError);
  }
});

test("a Director's CI rerun journals one repository and is not a user command", () => {
  const request = { version, sequence: 3, kind: "rerun-operation-ci", operationId: "operation", repository: "/source" };
  assert.deepEqual(decodeAgentCommand(JSON.stringify(request)), request);
  assert.throws(() => decode(userCommand, JSON.stringify(request)), ProtocolError);
  for (const fields of [{ repository: undefined }, { taskId: "task-1" }, { runId: 7 }, { commit: "a".repeat(40) }]) {
    assert.throws(() => decodeAgentCommand(JSON.stringify({ ...request, ...fields })), ProtocolError);
  }
});

test("a Gate repeat is journaled with an optional Director note", () => {
  const command = { version, sequence: 2, kind: "repeat-failed-gates", operationId: "operation" };
  for (const fields of [{}, { note: "Check for a flaky test" }]) {
    const line = JSON.stringify({ ...command, ...fields });
    assert.deepEqual(decodeAgentCommand(line), { ...command, ...fields });
    assert.throws(() => decode(userCommand, line), ProtocolError);
  }
  for (const fields of [{ note: " " }, { sequence: undefined }, { operationId: undefined }, { gates: ["Tests"] }]) {
    assert.throws(() => decodeAgentCommand(JSON.stringify({ ...command, ...fields })), ProtocolError);
  }
});

test("frames survive split UTF-8 and multiple messages in a reused buffer", async () => {
  const data = Buffer.from('{"agentId":"ż"}\n{}\n');
  const buffer = Buffer.alloc(data.indexOf(0xc5) + 1);
  async function* chunks() {
    for (let offset = 0; offset < data.length; offset += buffer.length) {
      const length = data.copy(buffer, 0, offset, offset + buffer.length);
      yield buffer.subarray(0, length);
    }
  }
  const received = [];
  for await (const line of lines(chunks())) received.push(line);
  assert.deepEqual(received, ['{"agentId":"ż"}', "{}"]);
});

test("large frames need an explicit limit override", async () => {
  const data = "x".repeat(maxFrameBytes + 1);
  async function* chunks() {
    yield Buffer.from(data.slice(0, maxFrameBytes));
    yield Buffer.from("x\n");
  }
  await assert.rejects(lines(chunks()).next(), /Message too large/);
  assert.equal((await lines(chunks(), Infinity).next()).value, data);
});

test("a notice can fill a frame but cannot exceed the byte limit", async () => {
  const notice = { version, kind: "notice", id: "notice-1", goalId: "goal-1", taskId: "task-1", text: "" };
  notice.text = "x".repeat(maxFrameBytes - (Buffer.byteLength(encode(notice)) - 1));
  async function* chunks(extra = "") { yield Buffer.from(encode({ ...notice, text: notice.text + extra })); }
  assert.deepEqual(await receive(messages.notice, lines(chunks())), notice);
  await assert.rejects(receive(messages.notice, lines(chunks("x"))), /Message too large/);
});

test("a larger launch frame does not raise the limit for following messages", async () => {
  const data = "x".repeat(maxFrameBytes + 1);
  async function* chunks() { yield Buffer.from(`${data}\n${data}\n`); }
  const reader = lines(chunks(), maxFrameBytes, maxFrameBytes + 1);
  assert.equal((await reader.next()).value, data);
  await assert.rejects(reader.next(), /Message too large/);
});

test("only a Plan can exceed the old Agent command limit", () => {
  const plan = { version, kind: "submit-plan", sequence: 1, attemptId: "attempt", segments: [{ tasks: [
    { key: "task", role: "reviewer", dependencies: [], instructions: "ü".repeat(maxFrameBytes / 2) },
  ] }] };
  const line = JSON.stringify(plan);
  assert.ok(Buffer.byteLength(line) > maxFrameBytes);
  assert.deepEqual(decodeAgentCommand(line), plan);
  assert.throws(() => decodeAgentCommand(line.padEnd(maxLaunchFrameBytes + 1)), /Message too large/);
  const command = JSON.stringify({ version, kind: "escalate-operation", sequence: 1, operationId: "op", text: "Escalation" });
  assert.equal(decodeAgentCommand(command.padEnd(maxFrameBytes)).kind, "escalate-operation");
  assert.throws(() => decodeAgentCommand(command.padEnd(maxFrameBytes + 1)), /Message too large/);
});

test("an incomplete final frame is rejected", async () => {
  async function* chunks() { yield Buffer.from("{}"); }
  await assert.rejects(lines(chunks()).next(), ProtocolError);
});
