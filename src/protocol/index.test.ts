import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { agentCommand, decode, encode, lines, maxFrameBytes, messages, ProtocolError, receive, userCommand, version } from "./index.ts";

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

for (const command of [
  { version, kind: "accept-goal", goalId: "goal-1" },
  { version, kind: "waive-forge-gate", goalId: "goal-1", commit: "1".repeat(40) },
]) test(`${command.kind} is a user command, not an Agent command`, () => {
  assert.deepEqual(decode(userCommand, JSON.stringify(command)), command);
  assert.throws(() => decode(agentCommand, JSON.stringify(command)), ProtocolError);
  assert.throws(() => decode(agentCommand, JSON.stringify({ ...command, sequence: 1 })), ProtocolError);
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

test("an incomplete final frame is rejected", async () => {
  async function* chunks() { yield Buffer.from("{}"); }
  await assert.rejects(lines(chunks()).next(), ProtocolError);
});
