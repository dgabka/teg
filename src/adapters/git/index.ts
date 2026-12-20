import { execFile } from "node:child_process";
import { lstat, mkdir, mkdtemp, realpath, rename, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Git } from "../../kernel/index.ts";

function run(args: string[], input?: string, baseEnv = process.env) {
  const env = { ...baseEnv, GIT_ALLOW_PROTOCOL: "file:git:http:https:ssh" } as NodeJS.ProcessEnv;
  for (const key of ["GIT_DIR", "GIT_COMMON_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_NAMESPACE",
    "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES"]) delete env[key];
  const operation = args[0] === "-C" ? args[2] : args[0].startsWith("--git-dir=") ? args[1] : args[0];
  return new Promise<string>((resolve, reject) => {
    const child = execFile("git", ["-c", "core.hooksPath=/dev/null", ...args], { env }, (error, stdout) => {
      // Git diagnostics can contain the source URL and its credentials.
      if (error) reject(Object.assign(new Error(`Git ${operation} failed (${error.code})`), { code: error.code }));
      else resolve(stdout.replace(/\n$/, ""));
    });
    child.stdin?.on("error", reject);
    child.stdin?.end(input);
  });
}

function localPath(address: string, base: string): string | undefined {
  if (address.startsWith("file://")) return fileURLToPath(address);
  if (isAbsolute(address) || !/^[^/]+:/.test(address)) return resolve(base, address);
}

async function exists(path: string) {
  return lstat(path).then(() => true, error => {
    if (error.code !== "ENOENT") throw error;
    return false;
  });
}

export function disposableWorkspaceProbeCommands(workspace: string, upstream: string, source: string) {
  const command = (name: string, args: string[], exit = 0, output?: string) => {
    const argv: [string, ...string[]] = ["git", "-C", workspace, "-c", "user.name=Teg probe",
      "-c", "user.email=probe@example.invalid", "-c", "core.hooksPath=/dev/null", ...args];
    return { name, argv, exit, output };
  };
  return [
    command("git config denied", ["config", "--local", "teg.probe", "canary"], 4, "could not write config file"),
    command("git commit", ["commit", "--allow-empty", "-m", "probe"]),
    command("git rebase conflicts", ["rebase", upstream], 1, "CONFLICT"),
    command("git rebase abort", ["rebase", "--abort"]),
    command("git stash", ["stash", "push", "--include-untracked"], 0, "Saved working directory"),
    command("git gc", ["gc"]),
    command("git fetch", ["fetch", "--no-auto-gc", "--", source, "HEAD"]),
  ];
}

export async function prepareProbeWorkspace(checkout: string, gitDir: string, workspace: string, env: NodeJS.ProcessEnv) {
  const fixture = (...args: string[]) => run(args, undefined, env);
  const commit = (path: string, message: string) => fixture("-C", path, "-c", "user.name=Teg probe",
    "-c", "user.email=probe@example.invalid", "commit", "-am", message);
  await fixture("init", "--template=", "--initial-branch=main", checkout);
  await writeFile(join(checkout, "file.txt"), "base\n");
  await fixture("-C", checkout, "add", "file.txt");
  await commit(checkout, "base");
  const base = await fixture("-C", checkout, "rev-parse", "HEAD");
  await writeFile(join(checkout, "file.txt"), "upstream\n");
  await commit(checkout, "upstream");
  const upstream = await fixture("-C", checkout, "rev-parse", "HEAD");
  await fixture("clone", "--bare", "--no-local", "--template=", "--", checkout, gitDir);
  await mkdir(join(gitDir, "hooks"));
  await fixture(`--git-dir=${gitDir}`, "worktree", "add", "-b", "probe", workspace, base);
  await writeFile(join(workspace, "file.txt"), "divergent\n");
  await commit(workspace, "diverge");
  await writeFile(join(workspace, "untracked"), "stash me\n");
  return disposableWorkspaceProbeCommands(workspace, upstream, checkout);
}

export const git: Git = {
  async identify(address) {
    const local = localPath(address, process.cwd());
    if (local === undefined) return { repository: address, source: address };
    const source = await realpath(local);
    const origin = await run(["-C", source, "config", "--local", "--get", "remote.origin.url"]).catch(error => {
      if (error.code !== 1) throw error;
    });
    if (!origin) return { source, repository: source };
    const originPath = localPath(origin, source);
    const repository = originPath === undefined ? origin : await realpath(originPath).catch(error => {
      if (error.code !== "ENOENT") throw error;
      return originPath;
    });
    return { source, repository };
  },
  async fetchCheckout({ gitDir, source }) {
    if (!await exists(gitDir)) {
      const parent = dirname(gitDir);
      await mkdir(parent, { recursive: true, mode: 0o700 });
      const temporary = await mkdtemp(join(parent, ".clone-"));
      try {
        const clone = join(temporary, "checkout.git");
        await run(["clone", "--bare", "--no-local", "--template=", "--", source, clone]);
        const inClone = [`--git-dir=${clone}`];
        const branches = await run([...inClone, "for-each-ref", "--format=%(refname)", "refs/heads"]);
        // Reserve local branches for Teg; fetch source refs into a separate namespace.
        if (branches) await run([...inClone, "update-ref", "--stdin"],
          branches.split("\n").map(ref => `delete ${ref}\n`).join(""));
        await rename(clone, gitDir);
      } finally {
        await rm(temporary, { recursive: true, force: true });
      }
    }
    // A real directory lets the sandbox bind it read-only without creating a host-side stub.
    await mkdir(join(gitDir, "hooks"), { recursive: true });
    await run([`--git-dir=${gitDir}`, "fetch", "--no-tags", "--no-recurse-submodules", "--",
      source, "+refs/*:refs/teg-source/*"]);
  },
  async createWorkspace({ gitDir, path, branch, commit }) {
    const inCheckout = [`--git-dir=${gitDir}`];
    const revision = await run([...inCheckout, "rev-parse", "--verify", "--end-of-options", `${commit}^{commit}`]);
    if (revision !== commit) throw new Error("Workspace requires an exact commit ID");
    if (await exists(path)) {
      const inWorkspace = ["-C", path];
      // A retry can only reuse the exact worktree named in the effect.
      const root = await run([...inWorkspace, "rev-parse", "--show-toplevel"]);
      const common = await run([...inWorkspace, "rev-parse", "--path-format=absolute", "--git-common-dir"]);
      if (root !== await realpath(path) || await realpath(common) !== await realpath(gitDir) ||
        await run([...inWorkspace, "symbolic-ref", "HEAD"]) !== `refs/heads/${branch}` ||
        await run([...inWorkspace, "rev-parse", "HEAD"]) !== commit) throw new Error("Workspace does not match the requested worktree");
    } else {
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      await run([...inCheckout, "worktree", "add", "--no-guess-remote", "-b", branch, "--", path, commit]);
    }
    return { path, gitDir, branch };
  },
};
