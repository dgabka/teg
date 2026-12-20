import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { Duplex } from "node:stream";
import { test } from "node:test";
import { channelEnv, launchEnv, lines, messages, receive } from "../protocol/index.ts";

const extension = new URL("./index.ts", import.meta.url).href;
const identity = { agentId: "bun-agent", launchNumber: 3 };

test("the extension exchanges a hello over one inherited descriptor on Bun", { timeout: 5000 }, async t => {
  const child = spawn("bun", ["--eval", `import teg from ${JSON.stringify(extension)}; await teg()`], {
    env: { ...process.env, [channelEnv]: "3", [launchEnv]: JSON.stringify(identity) },
    stdio: ["ignore", "ignore", "pipe", "pipe"], signal: t.signal,
  });
  const closed = once(child, "close");
  const channel = child.stdio[3];
  let stderr = "";
  child.stderr?.on("data", chunk => { stderr += chunk; });
  try {
    assert(channel instanceof Duplex);
    const hello = await Promise.race([
      receive(messages.hello, lines(channel)),
      closed.then(() => { throw new Error(stderr || "Bun exited without a hello"); }),
    ]);
    assert.deepEqual(hello, { version: 1, kind: "hello", ...identity });
    channel.write('{"version":1,"kind":"hello-reply","agentId":"bun-agent","launchNumber":3}\n');
    assert.deepEqual(await closed, [0, null], stderr);
    assert.match(stderr, /kernel acknowledged bun-agent launch 3/);
  } finally {
    channel?.destroy();
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await closed.catch(() => {});
  }
});
