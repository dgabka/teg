import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { listenForLauncher } from "../../src/daemon/index.ts";
import { programs } from "../../src/paths.ts";
import type { Hello } from "../../src/protocol/index.ts";
import { startPrivateRex } from "../../src/testkit/index.ts";

const identity = { agentId: "integration-agent", launchNumber: 7 };

test("sandboxed Pi exchanges hello while denying host access", {
  timeout: 20_000, skip: process.platform !== "linux" && "Local socket confinement requires Linux",
}, async () => {
  const rex = await startPrivateRex();
  try {
    const { paths } = rex;
    const hellos: Hello[] = [];
    const extension = fileURLToPath(new URL("./agent-sandbox.ts", import.meta.url));
    const daemon = await listenForLauncher(paths.launcherSocket, identity, {
      agentDir: paths.piProfile, sessionId: "a11a1b37-7cea-4f4a-9a05-de7df8010303",
      confinement: { env: {
        PATH: `${paths.piProfile}:${process.env.PATH}`, HOME: paths.piProfile, TERM: "xterm-256color",
        PI_OFFLINE: "1", PI_TELEMETRY: "0", TEG_TEST_EXTENSION: extension,
        TEG_TEST_REX_SOCKET: paths.rexSocket, TEG_TEST_OUTSIDE_DIR: paths.home,
      } },
    }, (hello) => hellos.push(hello));
    try {
      const session = await rex.createSession("teg-test");
      // Add a test extension to real Pi without changing the launcher's production extension list.
      await writeFile(join(paths.piProfile, "pi"), `#!/bin/sh
exec "$(PATH=\${PATH#*:} command -v pi)" "$@" -e "$TEG_TEST_EXTENSION"
`, { mode: 0o700 });
      await rex.createHiddenBlock(session, ["sh", "-c", 'log=$1; shift; export TEG_TEST_UNLISTED=canary; exec "$@" 2>"$log"', "sh",
        paths.agentLog, process.execPath, programs.launcher, paths.launcherSocket,
        identity.agentId, String(identity.launchNumber)]);
      let log = "";
      for (let attempt = 0; attempt < 160; attempt++) {
        log = await readFile(paths.agentLog, "utf8").catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
          return "";
        });
        if (log.includes("Teg: kernel acknowledged integration-agent launch 7") && log.includes("Sandbox check: unlisted environment ")) break;
        await delay(50);
      }
      assert.deepEqual(hellos, [{ version: 1, kind: "hello", ...identity }], log);
      assert.match(log, /^Teg: kernel acknowledged integration-agent launch 7$/m);
      assert.match(log, /^Sandbox check: Rex socket (EPERM|EACCES|EAFNOSUPPORT)$/m);
      assert.match(log, /^Sandbox check: outside write (EROFS|EPERM|EACCES)$/m);
      assert.match(log, /^Sandbox check: unlisted environment absent$/m);
      assert.equal(await readFile(join(paths.piProfile, "canary"), "utf8"), "written by Pi");
    } finally {
      await daemon.close();
    }
  } finally {
    await rex.close();
  }
});
