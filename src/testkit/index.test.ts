import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { test } from "node:test";
import { testRootPrefix } from "../paths.ts";
import { startPrivateRex } from "./index.ts";

test("the private Rex harness refuses a temporary root in the user's home", async () => {
  const home = await mkdtemp(testRootPrefix());
  const { HOME, TMPDIR } = process.env;
  try {
    process.env.HOME = home;
    process.env.TMPDIR = home;
    await assert.rejects(startPrivateRex(), /outside the user's home/);
    assert.deepEqual(await readdir(home), []);
  } finally {
    if (HOME === undefined) delete process.env.HOME;
    else process.env.HOME = HOME;
    if (TMPDIR === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = TMPDIR;
    await rm(home, { recursive: true, force: true });
  }
});
