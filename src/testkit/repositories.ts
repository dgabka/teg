import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const fixtureGitConfig = fileURLToPath(new URL("gitconfig", import.meta.url));

export function fixtureGit(cwd: string, ...args: string[]) {
  const env = { ...process.env };
  // Inherited Git overrides can redirect writes even when -C is set.
  for (const key of Object.keys(env)) {
    if (key.startsWith("GIT_")) delete env[key];
  }
  env.GIT_CONFIG_NOSYSTEM = "1";
  env.GIT_CONFIG_GLOBAL = "/dev/null";
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env }).trim();
}

export async function bareRepository(root: string) {
  const source = join(root, "source.git");
  const author = join(root, "author");
  fixtureGit(root, "init", "--bare", "--initial-branch=main", source);
  fixtureGit(root, "init", "--initial-branch=main", author);
  fixtureGit(author, "config", "user.name", "Fixture Author");
  fixtureGit(author, "config", "user.email", "author@example.invalid");
  const push = async (contents: string) => {
    await writeFile(join(author, "file.txt"), contents);
    fixtureGit(author, "add", "file.txt");
    fixtureGit(author, "commit", "-m", contents);
    fixtureGit(author, "push", source, "main");
    return fixtureGit(author, "rev-parse", "HEAD");
  };
  return { source, author, first: await push("first"), push };
}
