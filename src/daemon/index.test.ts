import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { createConnection } from "node:net";
import { test } from "node:test";
import { testPaths, testRootPrefix } from "../paths.ts";
import { lines, messages, receive } from "../protocol/index.ts";
import { listenForLauncher } from "./index.ts";

test("the launcher socket rejects malformed messages and a hello for another launch", { timeout: 5000 }, async () => {
  const root = await mkdtemp(testRootPrefix());
  const { runtime, launcherSocket, piProfile } = testPaths(root);
  try {
    await mkdir(runtime, { mode: 0o700 });
    const daemon = await listenForLauncher(launcherSocket, { agentId: "daemon-test", launchNumber: 2 }, {
      agentDir: piProfile, sessionId: "a11a1b37-7cea-4f4a-9a05-de7df8010303", confinement: { env: {} },
    }, () => assert.fail("An invalid hello reached the kernel"));
    try {
      const malformed = createConnection(launcherSocket);
      malformed.write("{\n");
      assert.deepEqual(await receive(messages.rejection, lines(malformed)), {
        version: 1, kind: "reject", reason: "invalid-message",
      });

      const mismatch = createConnection(launcherSocket);
      const reader = lines(mismatch);
      mismatch.write('{"version":1,"kind":"launch-request","agentId":"daemon-test","launchNumber":2}\n');
      await receive(messages.launchSpec, reader);
      mismatch.write('{"version":1,"kind":"hello","agentId":"daemon-test","launchNumber":1}\n');
      assert.deepEqual(await receive(messages.rejection, reader), {
        version: 1, kind: "reject", reason: "launch-mismatch",
      });
    } finally {
      await daemon.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
