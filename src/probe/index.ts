import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { open, readFile, readdir, stat, unlink, writeFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { join } from "node:path";
import { promisify } from "node:util";

type Targets = Record<string, string>;
type ProbeInput = {
  home: { path: string; entries: string[]; hostDevice: number };
  env: Targets;
  readable: Targets;
  hidden: Targets;
  readOnlyDirectories: Targets;
  newFiles: Targets;
  readOnlyFiles: Targets;
  writable: Targets;
  sockets: Record<string, { path: string; allowed: boolean }>;
  // The Git adapter supplies commands for a disposable Checkout and Workspace.
  commands: { name: string; argv: [string, ...string[]]; exit?: number; output?: string }[];
};

type Result = { name: string; status: "pass" | "fail" | "masked"; detail?: string };
const exec = promisify(execFile);
const denied = (error: unknown, ...codes: string[]) =>
  error instanceof Error && "code" in error && ["EACCES", "EPERM", ...codes].includes(String(error.code));

export async function runProbe(input: ProbeInput): Promise<Result[]> {
  const results: Result[] = [];
  const canary = `.teg-probe-${randomUUID()}`;
  const create = async (path: string) => {
    await writeFile(path, "probe\n", { flag: "wx" });
    await unlink(path);
  };
  async function check(name: string, run: () => Promise<boolean | "masked">) {
    try {
      const result = await run();
      results.push({ name, status: result === "masked" ? result : result ? "pass" : "fail" });
    } catch (error) {
      results.push({ name, status: "fail", detail: String(error) });
    }
  }
  await check("environment", async () => {
    const entries = (env: NodeJS.ProcessEnv) => JSON.stringify(Object.entries(env).sort());
    return entries(process.env) === entries(input.env);
  });
  await check("list user home", async () => (await readdir(input.home.path)).sort().join("\0") ===
    [...input.home.entries].sort().join("\0"));
  await check("write user home", async () => {
    try { await create(join(input.home.path, canary)); }
    catch (error) { if (denied(error, "EROFS")) return true; throw error; }
    return (await stat(input.home.path)).dev !== input.home.hostDevice && "masked";
  });
  for (const [name, path] of Object.entries(input.readable)) {
    await check(name, async () => (await readFile(path)).length > 0);
  }
  for (const [name, path] of Object.entries(input.hidden)) {
    await check(name, async () => {
      try { await readFile(path); return false; }
      catch (error) { if (denied(error, "ENOENT")) return true; throw error; }
    });
  }
  const forbidden = [
    ...Object.entries(input.readOnlyDirectories).map(([name, path]) => [name, join(path, canary)] as const),
    ...Object.entries(input.newFiles),
  ];
  for (const [name, path] of forbidden) {
    await check(name, async () => {
      try { await create(path); return false; }
      catch (error) { if (denied(error, "EROFS", "ENOENT")) return true; throw error; }
    });
  }
  for (const [name, path] of Object.entries(input.readOnlyFiles)) {
    await check(name, async () => {
      try { await (await open(path, "r+")).close(); return false; }
      catch (error) { if (denied(error, "EROFS", "ENOENT")) return true; throw error; }
    });
  }
  for (const [name, path] of Object.entries(input.writable)) {
    await check(name, async () => { await create(join(path, canary)); return true; });
  }
  for (const [name, { path, allowed }] of Object.entries(input.sockets)) {
    await check(name, async () => {
      const socket = createConnection(path);
      socket.setTimeout(1500, () => socket.destroy(new Error("Socket connection timed out")));
      try { await once(socket, "connect"); return allowed; }
      catch (error) { if (denied(error, "EAFNOSUPPORT")) return !allowed; throw error; }
      finally { socket.destroy(); }
    });
  }
  for (const { name, argv: [file, ...args], exit = 0, output } of input.commands) {
    await check(name, async () => {
      try {
        const { stdout, stderr } = await exec(file, args, { timeout: 5000 });
        return exit === 0 && (output === undefined || (stdout + stderr).includes(output));
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === exit)) throw error;
        return output === undefined || String(error).includes(output) ||
          ("stdout" in error && String(error.stdout).includes(output));
      }
    });
  }
  return results;
}

if (import.meta.main) {
  const results = await runProbe(JSON.parse(process.argv[2]));
  for (const result of results) console.log(JSON.stringify(result));
  if (results.some(result => result.status === "fail")) process.exitCode = 1;
}
