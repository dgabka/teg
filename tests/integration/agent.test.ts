import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { listenForLauncher } from "../../src/daemon/index.ts";
import { programs } from "../../src/paths.ts";
import type { Hello } from "../../src/protocol/index.ts";
import { startPrivateRex } from "../../src/testkit/index.ts";

const identity = { agentId: "integration-agent", launchNumber: 7 };

test("an Agent in a hidden Rex block exchanges hello with the kernel", { timeout: 20_000 }, async () => {
  const rex = await startPrivateRex();
  try {
    const { paths } = rex;
    const hellos: Hello[] = [];
    const daemon = await listenForLauncher(paths.launcherSocket, identity, {
      agentDir: paths.piProfile, sessionId: "a11a1b37-7cea-4f4a-9a05-de7df8010303",
    }, (hello) => hellos.push(hello));
    try {
      const session = await rex.createSession("teg-test");
      await rex.createHiddenBlock(session, ["sh", "-c", 'log=$1; shift; exec "$@" 2>"$log"', "sh",
        paths.agentLog, process.execPath, programs.launcher, paths.launcherSocket,
        identity.agentId, String(identity.launchNumber)]);
      let log = "";
      for (let attempt = 0; attempt < 160; attempt++) {
        log = await readFile(paths.agentLog, "utf8").catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
          return "";
        });
        if (log.includes("Teg: kernel acknowledged integration-agent launch 7")) break;
        await delay(50);
      }
      assert.deepEqual(hellos, [{ version: 1, kind: "hello", ...identity }], log);
      assert.match(log, /^Teg: kernel acknowledged integration-agent launch 7$/m);
    } finally {
      await daemon.close();
    }
  } finally {
    await rex.close();
  }
});
