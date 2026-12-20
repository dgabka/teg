import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { appendFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Duplex } from "node:stream";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { channelEnv, encode, launchEnv, lines, messages, receive } from "../protocol/index.ts";

const extension = new URL("./index.ts", import.meta.url).href;
const identity = { agentId: "bun-agent", launchNumber: 3 };

test("the extension acknowledges persisted IDs and does not inject resends on Bun", { timeout: 5000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "teg-extension-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const conversation = join(root, "conversation.jsonl");
  const entry = (id: string) => encode({ type: "custom_message", customType: "teg-task", details: { id } });
  await writeFile(conversation, entry("already-on-disk"));
  const child = spawn("bun", ["--eval", `
    import teg from ${JSON.stringify(extension)};
    const handlers = {};
    await teg({ on: (event, handler) => { handlers[event] = handler; },
      sendMessage: (message, options) => console.log(JSON.stringify({ message, options })) });
    handlers.session_start({}, { sessionManager: { getSessionFile: () => ${JSON.stringify(conversation)} } });
  `], {
    env: { ...process.env, [channelEnv]: "3", [launchEnv]: JSON.stringify(identity) },
    stdio: ["ignore", "pipe", "pipe", "pipe"], signal: t.signal,
  });
  const closed = once(child, "close");
  const channel = child.stdio[3];
  let stderr = "";
  let injected = "";
  child.stderr?.on("data", chunk => { stderr += chunk; });
  child.stdout?.on("data", chunk => { injected += chunk; });
  const task = (id: string) => encode({ version: 1, kind: "task-message", id, taskId: "task-1", attemptId: "attempt-1",
    workspace: null, instructions: "Make a plan" });
  const ack = (id: string) => ({ version: 1, kind: "message-ack", id });
  try {
    assert(channel instanceof Duplex);
    const reader = lines(channel);
    assert.deepEqual(await receive(messages.hello, reader), { version: 1, kind: "hello", ...identity });
    channel.write(encode({ version: 1, kind: "hello-reply", ...identity }) + task("already-on-disk"));
    assert.deepEqual(await receive(messages.messageAck, reader), ack("already-on-disk"));
    channel.write(task("new") + task("new"));
    const next = receive(messages.messageAck, reader);
    for (let tries = 0; !injected.includes("\n") && tries < 100; tries++) await delay(10);
    assert.deepEqual(injected.trim().split("\n").map(line => JSON.parse(line)), [{
      message: { customType: "teg-task", display: true, details: { id: "new" },
        content: "Task: task-1\nAttempt: attempt-1\nWorkspace: none\n\nMake a plan" },
      options: { deliverAs: "followUp", triggerTurn: true },
    }]);
    assert.equal(await Promise.race([next.then(() => "ack"), delay(100, "pending")]), "pending");
    await appendFile(conversation, entry("new"));
    assert.deepEqual(await next, ack("new"));
    assert.deepEqual(await receive(messages.messageAck, reader), ack("new"));
    channel.end();
    assert.deepEqual(await closed, [0, null], stderr);
    assert.equal(injected.trim().split("\n").length, 1);
    assert.match(stderr, /kernel acknowledged bun-agent launch 3/);
  } finally {
    channel?.destroy();
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await closed.catch(() => {});
  }
});
