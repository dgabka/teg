import { execFile, spawn } from "node:child_process";
import type { StdioOptions } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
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
  const operation = args.find((arg, index) => !arg.startsWith("-") && args[index - 1] !== "-C" && args[index - 1] !== "-c");
  // Git diagnostics can contain the source URL and its credentials.
  return Object.assign(new Error(`Git ${operation} failed (${code})`), { code });
}

function run(args: string[], input?: string, baseEnv = process.env, raw = false) {
  return new Promise<string>((resolve, reject) => {
    const child = execFile("git", [...gitFlags, ...args], { env: gitEnv(baseEnv), encoding: raw ? "latin1" : "utf8" }, (error, stdout) => {
      if (error) reject(gitFailure(args, error.code));
      else resolve(raw ? stdout : stdout.replace(/\n$/, ""));
    });
    child.stdin?.on("error", reject);
    child.stdin?.end(input);
  });
}

// Returns why Git refused. Only for commands inside Teg's own repositories: their diagnostics name no source URL.
function refusal(args: string[]) {
  return new Promise<string | undefined>((resolve, reject) => {
    execFile("git", [...gitFlags, ...args], { env: gitEnv({ ...process.env, LC_ALL: "C", GIT_NO_REPLACE_OBJECTS: "1" }) }, (error, _stdout, stderr) => {
      if (!error) resolve(undefined);
      else if (typeof error.code !== "number") reject(gitFailure(args, error.code));
      else resolve(stderr.trim().slice(0, 1000) || gitFailure(args, error.code).message);
    });
  });
}

function startGit(args: string[], stdio: StdioOptions) {
  const child = spawn("git", [...gitFlags, ...args], { env: gitEnv(), stdio });
  const done = once(child, "close").then(([code, signal]) => {
    if (code !== 0) throw gitFailure(args, code ?? signal);
  }, (error: NodeJS.ErrnoException) => { throw gitFailure(args, error.code); });
  return { child, done };
}

export const remoteLimits = { exchangeMs: 60_000, transferMs: 15 * 60_000 };
type RemoteOptions = typeof remoteLimits & { abort?: AbortSignal };

// Runs a command that contacts a repository's address. Its own session has no terminal for Git, SSH or a credential
// helper to prompt on, and lets the time limit end the command's children with it. An aborted command has no result:
// it rejects with the signal's reason once it has ended.
function remote(args: string[], limitMs: number, abort?: AbortSignal, env: NodeJS.ProcessEnv = {}) {
  return new Promise<{ ok: boolean; stdout: string }>((resolve, reject) => {
    abort?.throwIfAborted();
    const { SSH_ASKPASS: _, ...inherited } = process.env;
    const child = spawn("git", [...gitFlags, "-c", "credential.interactive=false", ...args], {
      // An empty GIT_ASKPASS also overrides core.askPass.
      env: gitEnv({ ...inherited, ...env, GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "", SSH_ASKPASS_REQUIRE: "never" }),
      stdio: ["ignore", "pipe", "ignore"], detached: true,
    });
    const signal = (name: NodeJS.Signals) => {
      // Fails with ESRCH once every process has ended, or on macOS with EPERM while they are being collected.
      try { if (child.pid) process.kill(-child.pid, name); } catch {}
    };
    // The session outlives a kernel that exits.
    const stop = () => signal("SIGTERM");
    process.once("exit", stop);
    let stdout = "";
    child.stdout.setEncoding("utf8").on("data", chunk => { stdout += chunk; });
    let ended = false;
    let kill: NodeJS.Timeout | undefined;
    const end = () => {
      if (ended) return;
      ended = true;
      stop(); // Git removes its lock and temporary files.
      kill = setTimeout(signal, 2000, "SIGKILL");
    };
    const limit = setTimeout(end, limitMs);
    abort?.addEventListener("abort", end);
    const settle = () => {
      clearTimeout(limit);
      clearTimeout(kill);
      abort?.removeEventListener("abort", end);
      process.off("exit", stop);
    };
    child.once("error", (error: NodeJS.ErrnoException) => { settle(); reject(gitFailure(args, error.code)); });
    child.once("exit", () => {
      if (!ended) return;
      signal("SIGKILL");
      child.stdout.destroy();
    });
    child.once("close", code => {
      settle();
      if (abort?.aborted) reject(abort.reason);
      else resolve({ ok: code === 0 && !ended, stdout });
    });
  });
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
    const argv: [string, ...string[]] = ["git", "-C", workspace, "-c", "core.hooksPath=/dev/null", ...args];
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
  const commit = (path: string, message: string) => fixture("-C", path, "commit", "-am", message);
  const configure = (path: string) => writeIdentity(["-C", path, "config", "--local"],
    { name: "Probe User", email: "probe@example.invalid" }, env);
  await fixture("init", "--template=", "--initial-branch=main", checkout);
  await configure(checkout);
  await writeFile(join(checkout, "file.txt"), "base\n");
  await fixture("-C", checkout, "add", "file.txt");
  await commit(checkout, "base");
  const base = await fixture("-C", checkout, "rev-parse", "HEAD");
  await writeFile(join(checkout, "file.txt"), "upstream\n");
  await commit(checkout, "upstream");
  const upstream = await fixture("-C", checkout, "rev-parse", "HEAD");
  await fixture("clone", "--bare", "--no-local", "--template=", "--", checkout, gitDir);
  await configure(gitDir);
  await mkdir(join(gitDir, "hooks"));
  const copied = await git.copyCommit({ id: "probe", gitDir, kernelDir, commit: base, base });
  if (copied.status !== "accepted") throw new Error("Could not seed the probe's kernel repository");
  await fixture(`--git-dir=${gitDir}`, "worktree", "add", "-b", "probe", workspace, base);
  await writeFile(join(workspace, "file.txt"), "divergent\n");
  await commit(workspace, "diverge");
  await writeFile(join(workspace, "untracked"), "stash me\n");
  return disposableWorkspaceProbeCommands(workspace, upstream, checkout);
}

const copyGit = (args: string[], input?: string, raw?: boolean) =>
  run(args, input, { ...process.env, GIT_NO_REPLACE_OBJECTS: "1" }, raw);

async function describeCopy(destination: string, base: string, commit: string): ReturnType<Git["copyCommit"]> {
  if (base === commit) return { status: "accepted", commits: [] };
  try {
    const revisions = await copyGit([destination, "rev-list", `${base}..${commit}`]);
    const commits = [];
    for (const oid of revisions.split("\n")) {
      // Read the object itself so Git's pretty printer cannot truncate the message at a NUL.
      const raw = await copyGit([destination, "cat-file", "commit", oid], undefined, true);
      const end = raw.indexOf("\n\n");
      if (end < 0 || raw.includes("\0")) return { status: "invalid-commit-metadata" };
      const encoding = raw.slice(0, end).match(/^encoding (.+)$/m)?.[1] ?? "utf-8";
      let decoder: TextDecoder;
      try { decoder = new TextDecoder(encoding, { fatal: true }); }
      catch { return { status: "invalid-commit-metadata" }; }
      const headers = decoder.decode(Buffer.from(raw.slice(0, end), "latin1")).split("\n");
      const identity = (kind: string) => {
        const lines = headers.filter(line => line.startsWith(`${kind} `));
        const match = lines.length === 1 && lines[0].slice(kind.length + 1).match(/^([^<>]+) <([^<>]+)> \d+ [+-]\d{4}$/);
        if (match) return { name: match[1], email: match[2] };
      };
      const author = identity("author");
      const committer = identity("committer");
      if (!author || !committer) return { status: "invalid-commit-metadata" };
      commits.push({ author, committer, message: decoder.decode(Buffer.from(raw.slice(end + 2), "latin1")) });
    }
    return { status: "accepted", commits };
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ERR_ENCODING_INVALID_ENCODED_DATA" || code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
      return { status: "invalid-commit-metadata" };
    }
    throw error;
  }
}

async function hasCommit(inRepository: string, commit: string) {
  return await copyGit([inRepository, "cat-file", "--batch-check=%(objectname) %(objecttype)"], `${commit}\n`) === `${commit} commit`;
}

async function readIdentity(source: string) {
  const local = isAbsolute(source) && await run(["-C", source, "rev-parse", "--is-inside-work-tree"]).catch(error => {
    if (typeof error.code !== "number") throw error;
  }) === "true";
  const scope = local ? ["-C", source, "config"] : ["--git-dir=/dev/null", "config", "--global"];
  const get = (key: string) => run([...scope, "--includes", "--null", "--get", key]).then(value => value.slice(0, -1), error => {
    if (error.code !== 1) throw error;
  });
  const [name, email] = await Promise.all([get("user.name"), get("user.email")]);
  if (!name?.trim() || !email?.trim()) return;
  // Use Git's spelling of the identity, not the unnormalized config values.
  const canonical = await run(["--git-dir=/dev/null", "var", "GIT_AUTHOR_IDENT"], undefined,
    { ...process.env, GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_AUTHOR_DATE: "@0 +0000" }).catch(error => {
    if (typeof error.code !== "number") throw error;
  });
  const match = canonical?.match(/^(.+) <([^<>]+)> \d+ [+-]\d{4}$/);
  if (match) return { name: match[1], email: match[2] };
}

async function writeIdentity(config: string[], { name, email }: { name: string; email: string }, env?: NodeJS.ProcessEnv) {
  await run([...config, "--replace-all", "--", "user.name", name], undefined, env);
  await run([...config, "--replace-all", "--", "user.email", email], undefined, env);
}

function savedWorkspaceRefs(branch: string) {
  return `refs/teg/workspace-saved/${createHash("sha256").update(branch).digest("hex")}`;
}

async function regularText(path: string) {
  if ((await lstat(path)).isFile()) return (await readFile(path, "utf8")).replace(/\r?\n$/, "");
}

const workspaceMismatch = "Workspace does not match the recorded worktree";

async function workspaceAdmin(location: string, common: string) {
  // Check both directions without using the Workspace's Git discovery or config.
  if (!(await lstat(location)).isDirectory()) return;
  const dotGit = join(location, ".git");
  const pointer = await regularText(dotGit);
  if (!pointer?.startsWith("gitdir: ")) return;
  const target = pointer.slice(8);
  const admin = resolve(location, target);
  if (!target || dirname(admin) !== join(common, "worktrees") ||
    await realpath(isAbsolute(target) ? target : `${location}/${target}`) !== admin || !(await lstat(admin)).isDirectory()) return;
  const commonPointer = await regularText(join(admin, "commondir"));
  const backlink = await regularText(join(admin, "gitdir"));
  if ((commonPointer !== "../.." && commonPointer !== common) || !backlink || resolve(admin, backlink) !== dotGit ||
    await exists(join(admin, "config.worktree"))) return;
  return admin;
}

async function moveCleanWorkspace({ gitDir, path, branch, kernelDir, commit }: Parameters<Git["moveWorkspace"]>[0]):
  ReturnType<Git["moveWorkspace"]> {
  const refuse = (...changes: string[]) => ({ moved: false as const, changes });
  const common = await realpath(gitDir);
  const location = join(await realpath(dirname(path)), basename(path));
  const admin = await workspaceAdmin(location, common).catch(error => {
    if (!["ENOENT", "ENOTDIR", "ELOOP", "ERR_INVALID_ARG_VALUE"].includes(error.code)) throw error;
  });
  if (!admin) return refuse(workspaceMismatch);

  const checkout = `--git-dir=${common}`;
  const ref = `refs/heads/${branch}`;
  const listed = (await run([checkout, "worktree", "list", "--porcelain", "-z"])).split("\0\0");
  const holders = listed.map(entry => entry.split("\0")).filter(entry => entry.includes(`branch ${ref}`));
  if (holders.length !== 1 || holders[0][0] !== `worktree ${location}`) return refuse(workspaceMismatch);
  const workspace = [`--git-dir=${admin}`, `--work-tree=${location}`, "--no-optional-locks", "-c", "core.fsmonitor=false",
    "-c", "core.untrackedCache=false", "-c", "core.ignoreStat=false", "-c", "core.sparseCheckout=false"];
  const head = await copyGit([...workspace, "symbolic-ref", "--quiet", "HEAD"]).catch(error => {
    if (error.code !== 1) throw error;
  });
  if (head !== ref) return refuse(workspaceMismatch);

  const hidden: string[] = [];
  const index = (await copyGit([...workspace, "ls-files", "-v", "--stage", "-z"], undefined, true)).split("\0").filter(Boolean);
  for (const entry of index) {
    const name = Buffer.from(entry.slice(entry.indexOf("\t") + 1), "latin1");
    if (/^[a-zS] /.test(entry)) hidden.push(`Index hides changes: ${name}`);
    if (entry.slice(2, 8) === "160000") {
      // Do not inspect a nested repository's status outside the sandbox.
      const module = Buffer.concat([Buffer.from(`${location}/`), name]);
      const info = await lstat(module).catch(error => {
        if (error.code !== "ENOENT") throw error;
      });
      if (info && (!info.isDirectory() || (await readdir(module)).length)) {
        return refuse(`Workspace contains a populated submodule: ${name}`);
      }
    }
  }
  const status = await copyGit([...workspace, "status", "--porcelain=v1", "-z", "--untracked-files=all",
    "--ignore-submodules=dirty", "--no-renames"]);
  const changes = status.split("\0").filter(Boolean).concat(hidden);
  if (changes.length) return { moved: false, changes };

  const old = await copyGit([...workspace, "rev-parse", "--verify", "HEAD"]);
  if (old === commit) return { moved: true };
  if (!await hasCommit(checkout, commit)) {
    if (!await exists(kernelDir) || !await hasCommit(`--git-dir=${kernelDir}`, commit)) return refuse("Target commit is unavailable");
    const failed = await refusal([checkout, "fetch", "--no-tags", "--no-prune", "--no-recurse-submodules", "--no-auto-maintenance",
      "--no-write-fetch-head", "--", pathToFileURL(kernelDir).href, commit]);
    if (failed) return refuse(failed);
  }
  const ancestor = await copyGit([checkout, "merge-base", "--is-ancestor", old, commit]).then(() => true, error => {
    if (error.code === 1) return false;
    throw error;
  });
  if (!ancestor) await copyGit([checkout, "update-ref", "--no-deref", `${savedWorkspaceRefs(branch)}/${old}`, old]);
  // Materialize the target before advancing the branch, and never force over ignored files.
  // An interruption before reattaching leaves a dirty or detached Workspace that a retry refuses.
  const failed = await refusal([...workspace, "checkout", "--detach", "--no-overwrite-ignore", "--no-recurse-submodules", commit]) ??
    await refusal([checkout, "update-ref", "--no-deref", ref, commit, old]) ??
    await refusal([...workspace, "symbolic-ref", "HEAD", ref]);
  return failed ? refuse(failed) : { moved: true };
}

async function removeCleanWorkspace({ gitDir, path, branch }: Parameters<Git["removeWorkspace"]>[0]): ReturnType<Git["removeWorkspace"]> {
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
  if (registered) {
    const refused = await refusal([checkout, "worktree", "remove", "--", location]);
    if (refused) return { removed: false, changes: [refused] };
  }
  // The worktree may already be gone while its branch still awaits removal.
  const branchExists = await run([checkout, "show-ref", "--verify", "--quiet", `refs/heads/${branch}`]).then(() => true, error => {
    if (error.code === 1) return false;
    throw error;
  });
  if (branchExists) {
    const refused = await refusal([checkout, "branch", "-D", "--", branch]);
    if (refused) return { removed: false, changes: [`Workspace removed, but its branch remains: ${refused}`] };
  }
  const saved = (await run([checkout, "for-each-ref", "--format=delete %(refname)", `${savedWorkspaceRefs(branch)}/`])).split("\n").filter(Boolean);
  if (saved.length) await run([checkout, "update-ref", "--stdin", "--no-deref"], `${saved.join("\n")}\n`);
  return { removed: true };
}

async function advertisedRefs(repository: string, branch: string | undefined, exchangeMs: number, abort?: AbortSignal) {
  const goalRef = branch === undefined ? undefined : `refs/heads/${branch}`;
  // Git cannot store both a branch and a directory of branches under that name.
  const conflicts = (name: string) => goalRef !== undefined &&
    (name === goalRef || name.startsWith(`${goalRef}/`) || goalRef.startsWith(`${name}/`));
  const parents = branch?.split("/").slice(0, -1).map((_, index, parts) => `refs/heads/${parts.slice(0, index + 1).join("/")}`) ?? [];
  const refs = await remote(["ls-remote", "--symref", "--", repository, "HEAD",
    ...(goalRef ? [goalRef, `${goalRef}/*`, ...parents] : [])], exchangeMs, abort);
  if (!refs.ok) return unavailable;
  const advertised = refs.stdout.split("\n").map(line => line.split("\t"));
  if (advertised.some(([value, name]) => name && conflicts(name) && !value.startsWith("ref: "))) {
    return { error: "remote-branch-in-use" as const };
  }
  return { advertised };
}

type Limited<Method extends (request: never) => unknown> =
  (request: Parameters<Method>[0], options?: RemoteOptions) => ReturnType<Method>;

export const git: Omit<Git, "fetchCheckout" | "pushBranch"> &
  { fetchCheckout: Limited<Git["fetchCheckout"]>; pushBranch: Limited<Git["pushBranch"]> } = {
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
  async checkBranch({ repository, branch }) {
    const refs = await advertisedRefs(repository, branch, remoteLimits.exchangeMs);
    return refs.error === "remote-branch-in-use" ? "branch-in-use" : refs.error ?? "available";
  },
  async fetchCheckout({ gitDir, source, repository, branch, fetchFromAddress }, { exchangeMs, transferMs, abort }: RemoteOptions = remoteLimits) {
    const refs = await advertisedRefs(repository, branch, exchangeMs, abort);
    if (refs.error) return refs;
    const { advertised } = refs;
    const baseBranch = advertised.find(([value, name]) => name === "HEAD" && value.startsWith("ref: refs/heads/"))
      ?.[0].slice("ref: refs/heads/".length);
    const head = advertised.find(([value, name]) => name === "HEAD" && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value))?.[0];
    if (!baseBranch || !head) return { error: "no-default-branch" };
    const identity = await readIdentity(source);
    if (!identity) return { error: "missing-git-identity" };
    const fetchSource = fetchFromAddress ? repository : source;

    if (!await exists(gitDir)) {
      const parent = dirname(gitDir);
      await mkdir(parent, { recursive: true, mode: 0o700 });
      const temporary = await mkdtemp(join(parent, ".clone-"));
      try {
        const clone = join(temporary, "checkout.git");
        const cloned = await remote(["clone", "--bare", "--no-local", "--template=", "--", fetchSource, clone], transferMs, abort);
        if (!cloned.ok) return unavailable;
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
    const fetch = async (from: string, refspec: string, ...flags: string[]) =>
      (await remote([inCheckout, "fetch", ...flags, "--no-tags", "--no-recurse-submodules", "--", from, refspec], transferMs, abort)).ok;
    // Pruning drops refs the source no longer has: a stale "feature" would keep Git from storing "feature/a".
    if (!await fetch(fetchSource, "+refs/*:refs/teg-source/*", "--prune")) return unavailable;
    // The user's Checkout may be behind the address, or the branch may have moved since ls-remote.
    if (!await hasCommit(inCheckout, head) && !await fetch(repository, `+${head}:refs/teg-address/HEAD`)) return unavailable;
    await writeIdentity([inCheckout, "config", "--local"], identity);
    return { baseBranch, head, identity };
  },
  async createWorkspace({ gitDir, path, branch, commit, identity }) {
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
    if (identity) {
      // Checkouts sharing an address can have different identities. Pin this Task's identity
      // to the worktree's admin directory, including while HEAD is detached (e.g. rebase).
      const admin = basename(await run(["-C", path, "rev-parse", "--absolute-git-dir"]));
      const include = `identities/${admin}`;
      await mkdir(join(gitDir, "identities"), { recursive: true });
      await writeIdentity(["config", "--file", join(gitDir, include)], identity);
      const pattern = admin.replace(/[\\*?[]/g, "\\$&");
      await run([...inCheckout, "config", "--local", "--replace-all", `includeIf.gitdir:./worktrees/${pattern}.path`, include]);
    }
    return { path, gitDir, branch };
  },
  async moveWorkspace(request) {
    if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(request.commit)) throw new Error("Workspace requires an exact commit ID");
    try {
      return await moveCleanWorkspace(request);
    } catch (error) {
      const { code, message } = error as NodeJS.ErrnoException;
      if (typeof code === "number" || code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") return { moved: false, changes: [message] };
      if (["ENOENT", "ENOTDIR", "EACCES", "EPERM", "ELOOP"].includes(code ?? "")) return { moved: false, changes: [workspaceMismatch] };
      throw error;
    }
  },
  async removeWorkspace(workspace) {
    try {
      return await removeCleanWorkspace(workspace);
    } catch (error) {
      const { code, message } = error as NodeJS.ErrnoException;
      // Agents can write the worktree's files, so a failed inspection is no reason to stop the kernel.
      if (typeof code !== "number" && code !== "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") throw error;
      return { removed: false, changes: [message] };
    }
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
      if (copied === commit) return describeCopy(destination, base, commit);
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
    const result = await describeCopy(destination, base, commit);
    if (result.status === "accepted") await copyGit([destination, "update-ref", ref, commit]);
    return result;
  },
  async exportCommit({ kernelDir, commit, path }) {
    const source = `--git-dir=${kernelDir}`;
    if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit) || !await hasCommit(source, commit)) {
      throw new Error("Export requires an exact commit from the kernel repository");
    }
    if (!(await lstat(path)).isDirectory() || (await readdir(path)).length) throw new Error("Export requires an empty directory");
    const metadata = await mkdtemp(join(dirname(resolve(path)), ".export-"));
    const env = { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
      GIT_ATTR_NOSYSTEM: "1", GIT_NO_REPLACE_OBJECTS: "1" };
    const exportGit = (...args: string[]) => run(args, undefined, env);
    try {
      // Borrow objects without touching the kernel repository or putting Git metadata in the copy.
      await exportGit("clone", "--bare", "--shared", "--template=", "--", resolve(kernelDir), metadata);
      // Materialize blob contents without checkout conversions, even if the commit declares them.
      await mkdir(join(metadata, "info"), { recursive: true });
      await writeFile(join(metadata, "info", "attributes"), "* -text -crlf -filter -ident -working-tree-encoding\n");
      const repo = [`--git-dir=${metadata}`, `--work-tree=${resolve(path)}`];
      await exportGit(...repo, "read-tree", commit);
      await exportGit(...repo, "checkout-index", "--all");
    } finally { await rm(metadata, { recursive: true, force: true }); }
  },
  async readWorkflows({ kernelDir, commit }) {
    const destination = `--git-dir=${kernelDir}`;
    if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit) || !await hasCommit(destination, commit)) {
      throw new Error("Workflow inspection requires an exact commit from the kernel repository");
    }
    const entries = await copyGit([destination, "ls-tree", "-z", "--full-tree", commit, "--", ".github/workflows/"], undefined, true);
    const files = [];
    for (const entry of entries.split("\0")) {
      if (!entry.endsWith(".yml") && !entry.endsWith(".yaml")) continue;
      const match = /^100(?:644|755) blob ([a-f0-9]+)\t\.github\/workflows\/[^/]+$/.exec(entry);
      if (!match) continue;
      try {
        const raw = await copyGit([destination, "cat-file", "blob", match[1]], undefined, true);
        files.push(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(raw, "latin1")));
      } catch (error) {
        const { code } = error as NodeJS.ErrnoException;
        if (code !== "ERR_ENCODING_INVALID_ENCODED_DATA" && code !== "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") throw error;
        files.push(null);
      }
    }
    return files;
  },
  async pushBranch({ kernelDir, repository, branch, commit, lastPushed }, { exchangeMs, abort }: RemoteOptions = remoteLimits) {
    const destination = `--git-dir=${kernelDir}`;
    if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit) || !await hasCommit(destination, commit)) {
      throw new Error("Push requires an exact commit from the kernel repository");
    }
    const ref = `refs/heads/${branch}`;
    const args = [destination, "push", "--porcelain", "--no-follow-tags", "--recurse-submodules=no",
      `--force-with-lease=${ref}:${lastPushed ?? ""}`, "--", repository, `${commit}:${ref}`];
    const { ok, stdout } = await remote(args, exchangeMs, abort, { LC_ALL: "C", GIT_NO_REPLACE_OBJECTS: "1" });
    // Git reports an already-current ref as up to date, even with an older lease.
    const stale = stdout.split("\n").some(line => {
      const [flag, refs, summary] = line.split("\t");
      return flag === "!" && refs?.endsWith(`:${ref}`) && summary === "[rejected] (stale info)";
    });
    return { status: ok ? "pushed" : stale ? "remote-branch-changed" : "push-failed" };
  },
  async deliverBranch({ kernelDir, gitDir, branch, commit }) {
    if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit) || !await hasCommit(`--git-dir=${kernelDir}`, commit)) {
      throw new Error("Branch delivery requires an exact commit from the kernel repository");
    }
    const checkout = `--git-dir=${gitDir}`;
    const refused = await refusal([checkout, "fetch", "--no-tags", "--no-prune", "--no-recurse-submodules", "--no-auto-maintenance",
      "--no-write-fetch-head", "--", pathToFileURL(kernelDir).href, commit]) ??
      await refusal([checkout, "update-ref", "--no-deref", `refs/heads/${branch}`, commit]);
    return refused ? { error: refused } : { branch, gitDir, commit };
  },
};
