import { execFile, spawn } from "node:child_process";
import type { StdioOptions } from "node:child_process";
import { once } from "node:events";
import { lstat, mkdir, mkdtemp, realpath, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Git } from "../../kernel/index.ts";

function gitEnv(baseEnv = process.env) {
  const env = { ...baseEnv, GIT_ALLOW_PROTOCOL: "file:git:http:https:ssh" } as NodeJS.ProcessEnv;
  for (const key of ["GIT_DIR", "GIT_COMMON_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_NAMESPACE",
    "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES"]) delete env[key];
  return env;
}

const gitFlags = ["-c", "core.hooksPath=/dev/null"];
function gitFailure(args: string[], code: unknown) {
  const operation = args[0] === "-C" ? args[2] : args[0].startsWith("--git-dir=") ? args[1] : args[0];
  // Git diagnostics can contain the source URL and its credentials.
  return Object.assign(new Error(`Git ${operation} failed (${code})`), { code });
}

function run(args: string[], input?: string, baseEnv = process.env) {
  return new Promise<string>((resolve, reject) => {
    const child = execFile("git", [...gitFlags, ...args], { env: gitEnv(baseEnv) }, (error, stdout) => {
      if (error) reject(gitFailure(args, error.code));
      else resolve(stdout.replace(/\n$/, ""));
    });
    child.stdin?.on("error", reject);
    child.stdin?.end(input);
  });
}

function startGit(args: string[], stdio: StdioOptions) {
  const child = spawn("git", [...gitFlags, ...args], { env: gitEnv(), stdio });
  const done = once(child, "close").then(([code, signal]) => {
    if (code !== 0) throw gitFailure(args, code ?? signal);
  }, (error: NodeJS.ErrnoException) => { throw gitFailure(args, error.code); });
  return { child, done };
}

async function removeClonedBranches(clone: string) {
  const gitDir = `--git-dir=${clone}`;
  const list = startGit([gitDir, "for-each-ref", "--format=delete %(refname)", "refs/heads"], ["ignore", "pipe", "ignore"]);
  const remove = startGit([gitDir, "update-ref", "--stdin"], ["pipe", "ignore", "ignore"]);
  // Stream the inventory and wait for both processes before the clone can be moved or removed.
  const results = await Promise.allSettled([remove.done, list.done, pipeline(list.child.stdout!, remove.child.stdin!)]);
  for (const result of results) if (result.status === "rejected") throw result.reason;
}

const unavailable = { error: "repository-unavailable" } as const;

async function sourcePath(address: string, base: string, allowMissing = false) {
  let local: string | undefined;
  try {
    if (address.startsWith("file://")) local = fileURLToPath(address);
    else if (isAbsolute(address) || !/^[^/]+:/.test(address)) local = resolve(base, address);
    if (local !== undefined) return await realpath(local);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOENT" && allowMissing) return local;
    if (error instanceof URIError || ["ENOENT", "ENOTDIR", "EACCES", "EPERM", "ELOOP", "ENAMETOOLONG", "ERR_INVALID_URL",
      "ERR_INVALID_FILE_URL_PATH", "ERR_INVALID_FILE_URL_HOST", "ERR_INVALID_ARG_VALUE"].includes(code ?? "")) return unavailable;
    throw error;
  }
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

export async function prepareProbeWorkspace(checkout: string, gitDir: string, kernelDir: string, workspace: string,
  env: NodeJS.ProcessEnv) {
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
  const copied = await git.copyCommit({ id: "probe", gitDir, kernelDir, commit: base, base });
  if (copied.status !== "accepted") throw new Error("Could not seed the probe's kernel repository");
  await fixture(`--git-dir=${gitDir}`, "worktree", "add", "-b", "probe", workspace, base);
  await writeFile(join(workspace, "file.txt"), "divergent\n");
  await commit(workspace, "diverge");
  await writeFile(join(workspace, "untracked"), "stash me\n");
  return disposableWorkspaceProbeCommands(workspace, upstream, checkout);
}

const copyGit = (args: string[], input?: string) => run(args, input, { ...process.env, GIT_NO_REPLACE_OBJECTS: "1" });

async function hasCommit(inRepository: string, commit: string) {
  return await copyGit([inRepository, "cat-file", "--batch-check=%(objectname) %(objecttype)"], `${commit}\n`) === `${commit} commit`;
}

async function sourceCommand(args: string[]) {
  // Fetch can emit one diagnostic per ref; the caller only needs its exit status.
  return startGit(args, "ignore").done.catch(error => {
    if (typeof error.code === "number") return unavailable;
    throw error;
  });
}

export const git: Git = {
  async identify(address) {
    const source = await sourcePath(address, process.cwd());
    if (source === undefined) return { repository: address, source: address };
    if (typeof source !== "string") return source;
    const origin = await run(["-C", source, "config", "--local", "--get", "remote.origin.url"]).catch(error => {
      if (error.code === 1) return "";
      if (typeof error.code === "number") return unavailable;
      throw error;
    });
    if (typeof origin !== "string") return origin;
    if (!origin) return { source, repository: source };
    const originPath = await sourcePath(origin, source, true);
    if (typeof originPath === "object") return originPath;
    return { source, repository: originPath ?? origin };
  },
  async fetchCheckout({ gitDir, source, repository, branch }) {
    const goalRef = branch === undefined ? undefined : `refs/heads/${branch}`;
    const refs = await run(["ls-remote", "--symref", "--", repository, "HEAD", ...(goalRef ? [goalRef] : [])]).catch(error => {
      if (typeof error.code === "number") return unavailable;
      throw error;
    });
    if (typeof refs !== "string") return refs;
    const advertised = refs.split("\n").map(line => line.split("\t"));
    if (goalRef && advertised.some(([value, name]) => name === goalRef && !value.startsWith("ref: "))) {
      return { error: "remote-branch-in-use" };
    }
    const baseBranch = advertised.find(([value, name]) => name === "HEAD" && value.startsWith("ref: refs/heads/"))
      ?.[0].slice("ref: refs/heads/".length);
    const head = advertised.find(([value, name]) => name === "HEAD" && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value))?.[0];
    if (!baseBranch || !head) return { error: "no-default-branch" };

    if (!await exists(gitDir)) {
      const parent = dirname(gitDir);
      await mkdir(parent, { recursive: true, mode: 0o700 });
      const temporary = await mkdtemp(join(parent, ".clone-"));
      try {
        const clone = join(temporary, "checkout.git");
        const cloned = await sourceCommand(["clone", "--bare", "--no-local", "--template=", "--", source, clone]);
        if (cloned === unavailable) return unavailable;
        // Reserve local branches for Teg; fetch source refs into a separate namespace.
        await removeClonedBranches(clone);
        await rename(clone, gitDir);
      } finally {
        await rm(temporary, { recursive: true, force: true });
      }
    }
    // A real directory lets the sandbox bind it read-only without creating a host-side stub.
    await mkdir(join(gitDir, "hooks"), { recursive: true });
    const inCheckout = `--git-dir=${gitDir}`;
    const fetch = [inCheckout, "fetch", "--no-tags", "--no-recurse-submodules", "--"];
    if (await sourceCommand([...fetch, source, "+refs/*:refs/teg-source/*"])) return unavailable;
    // The user's Checkout may be behind the address, or the branch may have moved since ls-remote.
    if (!await hasCommit(inCheckout, head) && await sourceCommand([...fetch, repository, `+${head}:refs/teg-address/HEAD`])) {
      return unavailable;
    }
    return { baseBranch, head };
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
  async removeWorkspace({ gitDir, path, branch }) {
    const checkout = `--git-dir=${gitDir}`;
    const parent = await realpath(dirname(path)).catch(error => {
      if (error.code !== "ENOENT") throw error;
      return dirname(path);
    });
    const location = join(parent, basename(path));
    const listed = (await run([checkout, "worktree", "list", "--porcelain", "-z"])).split("\0");
    const registered = listed.includes(`worktree ${location}`);
    if (await exists(location)) {
      const workspace = ["-C", location];
      if (!registered || !(await lstat(location)).isDirectory() ||
        await run([...workspace, "rev-parse", "--show-toplevel"]) !== location ||
        await realpath(await run([...workspace, "rev-parse", "--path-format=absolute", "--git-common-dir"])) !== await realpath(gitDir)) {
        return { removed: false, changes: ["Workspace does not match the recorded worktree"] };
      }
      const changes = (await run([...workspace, "status", "--porcelain=v1", "-z", "--untracked-files=all",
        "--ignore-submodules=none", "--no-renames"])).split("\0").filter(Boolean);
      // Git status and unforced removal can both skip these index entries.
      const unchecked = (await run([...workspace, "ls-files", "-v", "-z"])).split("\0").filter(entry => /^[a-zS] /.test(entry));
      changes.push(...unchecked.map(entry => `Index hides changes: ${entry.slice(2)}`));
      if (changes.length) return { removed: false, changes };
    }
    if (registered) await run([checkout, "worktree", "remove", "--", location]);
    // The worktree may already be gone while its branch still awaits removal.
    const branchExists = await run([checkout, "show-ref", "--verify", "--quiet", `refs/heads/${branch}`]).then(() => true, error => {
      if (error.code === 1) return false;
      throw error;
    });
    if (branchExists) {
      await run([checkout, "branch", "-D", "--", branch]);
    }
    return { removed: true };
  },
  async copyCommit({ gitDir, kernelDir, id, commit, base }) {
    if (![commit, base].every(oid => /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(oid))) {
      throw new Error("Copy requires exact commit IDs");
    }
    const checkout = `--git-dir=${gitDir}`;
    const destination = `--git-dir=${kernelDir}`;
    const ref = `refs/teg/copies/${Buffer.from(id).toString("hex")}`;
    if (await exists(kernelDir)) {
      const copied = await copyGit([destination, "rev-parse", "--verify", "--quiet", ref]).catch(error => {
        if (error.code !== 1) throw error;
      });
      // A completed copy survives checkout damage or garbage collection before the Record catches up.
      if (copied === commit) return { status: "accepted" };
      if (copied !== undefined) throw new Error("Copy ref does not match the requested commit");
    }
    if (!await hasCommit(checkout, commit)) return { status: "missing-commit" };
    if (!await exists(kernelDir)) {
      const temporary = await mkdtemp(join(dirname(kernelDir), ".kernel-"));
      try {
        const format = await copyGit([checkout, "rev-parse", "--show-object-format"]);
        await copyGit(["init", "--bare", "--template=", `--object-format=${format}`, temporary]);
        await rename(temporary, kernelDir);
      } finally { await rm(temporary, { recursive: true, force: true }); }
    }
    const allow = "uploadpack.allowAnySHA1InWant";
    const configured = await copyGit([checkout, "config", "--local", "--bool", "--get", allow]).catch(error => {
      if (error.code !== 1) throw error;
    });
    if (configured !== "true") await copyGit([checkout, "config", "--local", allow, "true"]);
    try {
      await copyGit([destination, "fetch", "--no-tags", "--no-recurse-submodules", "--no-auto-maintenance",
        "--no-write-fetch-head", "--", pathToFileURL(gitDir).href, commit]);
    } catch (error) {
      if (!await hasCommit(checkout, commit)) return { status: "missing-commit" };
      throw error;
    }
    if (!await hasCommit(destination, base)) return { status: "not-descendant" };
    const descends = await copyGit([destination, "merge-base", "--is-ancestor", base, commit]).then(() => true, error => {
      if (error.code === 1) return false;
      throw error;
    });
    if (!descends) return { status: "not-descendant" };
    await copyGit([destination, "update-ref", ref, commit]);
    return { status: "accepted" };
  },
  async deliverBranch({ kernelDir, gitDir, branch, commit }) {
    if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit) || !await hasCommit(`--git-dir=${kernelDir}`, commit)) {
      throw new Error("Branch delivery requires an exact commit from the kernel repository");
    }
    const checkout = `--git-dir=${gitDir}`;
    await copyGit([checkout, "fetch", "--no-tags", "--no-prune", "--no-recurse-submodules", "--no-auto-maintenance",
      "--no-write-fetch-head", "--", pathToFileURL(kernelDir).href, commit]);
    await copyGit([checkout, "update-ref", "--no-deref", `refs/heads/${branch}`, commit]);
    return { branch, gitDir, commit };
  },
};
