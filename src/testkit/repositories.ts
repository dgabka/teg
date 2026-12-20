import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

export function fixtureGit(cwd: string, ...args: string[]) {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" } }).trim();
}

export async function bareRepository(root: string) {
  const source = join(root, "source.git");
  const author = join(root, "author");
  fixtureGit(root, "init", "--bare", "--initial-branch=main", source);
  fixtureGit(root, "init", "--initial-branch=main", author);
  fixtureGit(author, "config", "user.name", "Teg fixture");
  fixtureGit(author, "config", "user.email", "teg@example.invalid");
  const push = async (contents: string) => {
    await writeFile(join(author, "file.txt"), contents);
    fixtureGit(author, "add", "file.txt");
    fixtureGit(author, "commit", "-m", contents);
    fixtureGit(author, "push", source, "main");
    return fixtureGit(author, "rev-parse", "HEAD");
  };
  return { source, author, first: await push("first"), push };
}
