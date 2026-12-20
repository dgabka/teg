import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { testRootPrefix } from "../paths.ts";
import { bareRepository, fixtureGit, startPrivateRex } from "./index.ts";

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

for (const [key, path] of [["GIT_DIR", ".git"], ["GIT_INDEX_FILE", ".git/index"]]) {
  test(`fixture Git leaves an unrelated repository unchanged under ${key}`, async t => {
    const root = await mkdtemp(testRootPrefix());
    t.after(() => rm(root, { recursive: true, force: true }));
    const unrelatedRoot = join(root, "unrelated");
    await mkdir(unrelatedRoot);
    const { author: unrelated } = await bareRepository(unrelatedRoot);
    const { author: fixture } = await bareRepository(root);
    const snapshot = async () => ({
      file: await readFile(join(unrelated, "file.txt")),
      config: await readFile(join(unrelated, ".git", "config")),
      refs: fixtureGit(unrelated, "show-ref", "--head"),
      index: await readFile(join(unrelated, ".git", "index")),
    });
    const before = await snapshot();
    await writeFile(join(fixture, "file.txt"), "fixture change\n");

    const previous = process.env[key];
    try {
      process.env[key] = join(unrelated, path);
      fixtureGit(fixture, "config", "--local", "teg.fixture", "isolated");
      fixtureGit(fixture, "add", "file.txt");
      fixtureGit(fixture, "commit", "-m", "fixture change");
    } finally {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    }

    assert.deepEqual(await snapshot(), before);
    assert.equal(fixtureGit(fixture, "config", "--local", "teg.fixture"), "isolated");
    assert.equal(fixtureGit(fixture, "show", "HEAD:file.txt"), "fixture change");
  });
}
