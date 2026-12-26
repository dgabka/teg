import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { lstat, mkdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { createConnection } from "node:net";
import type { Socket } from "node:net";
import { delimiter, isAbsolute, join } from "node:path";
import { Duplex } from "node:stream";
import { buildSandbox } from "../adapters/sandbox/index.ts";
import { extensionRuntimePaths, programs } from "../paths.ts";
import {
  agentDelivery, channelEnv, channelFd, decode, decodeAgentCommand, encode, helloResponse, identitySchema, launchEnv, launchResponse,
  lines, maxFrameBytes, maxLaunchFrameBytes, messages, receive, sameLaunch, validate, version,
} from "../protocol/index.ts";
import type { LaunchIdentity, LaunchSpec } from "../protocol/index.ts";

async function writeLaunchFile(directory: string, name: string, contents: string) {
  const path = join(directory, name);
  const temp = join(directory, `.launch-${randomUUID()}.tmp`);
  // Replace rather than follow a file left by an earlier launch.
  await writeFile(temp, contents, { flag: "wx", mode: 0o600 });
  try { await rename(temp, path); }
  finally { await rm(temp, { force: true }); }
  return path;
}

async function runPi(socket: Socket, kernel: AsyncGenerator<string>, identity: LaunchIdentity, spec: LaunchSpec) {
  await mkdir(spec.agentDir, { recursive: true, mode: 0o700 });
  // Use the host PATH only to locate Pi, not as the Agent's PATH.
  const search = [spec.confinement.env.PATH, process.env.PATH].filter(Boolean).join(delimiter);
  const executable = await realpath(execFileSync("sh", ["-c", 'PATH=$1 command -v pi', "sh", search], { encoding: "utf8" }).trimEnd());
  const argv = [executable, "--agent-dir", spec.agentDir, "--session-id", spec.sessionId, "-ne", "-e", programs.extension];
  if (spec.model) argv.push("--provider", spec.model.provider, "--model", spec.model.id, "--thinking", spec.model.thinking);
  if (spec.instructions !== undefined) {
    argv.push("--append-system-prompt", await writeLaunchFile(spec.agentDir, "role-instructions.md", spec.instructions));
  }
  const extensions = spec.extensions ?? [];
  for (const extension of extensions) {
    if (await realpath(extension) !== extension || !(await lstat(extension)).isFile()) {
      throw new Error(`Role extension is no longer a regular file at its configured path: ${extension}`);
    }
    argv.push("-e", extension);
  }
  const servers = Object.entries(spec.mcpServers ?? {});
  if (servers.length) {
    const mcpServers = Object.fromEntries(servers.map(([name, config]) => [name, { ...config, type: "stdio", exposure: "direct" }]));
    await writeLaunchFile(spec.agentDir, "mcp.json", JSON.stringify({ mcpServers }));
    argv.push("-e", "builtin:mcp");
  }
  // Load Teg's built-in extension without restoring the rest of the Checkout under HOME.
  const confinement = { ...spec.confinement, readOnly: [...spec.confinement.readOnly, ...extensionRuntimePaths] };
  // Pi can continue after an inaccessible extension, so check the sandbox's view before starting it.
  const command = extensions.length ? ["/bin/sh", "-c", `
    while [ "$1" != -- ]; do
      if [ ! -f "$1" ] || [ ! -r "$1" ]; then
        printf 'Teg launcher: Role extension is not readable in the sandbox: %s\\n' "$1" >&2
        exit 1
      fi
      shift
    done
    shift
    exec "$@"
  `, "sh", ...extensions, "--", ...argv] : argv;
  const sandbox = await buildSandbox({ ...spec, confinement }, command,
    { [channelEnv]: String(channelFd), [launchEnv]: JSON.stringify(identity) });
  if (socket.destroyed) {
    sandbox.cleanup();
    throw new Error("Kernel channel closed before Pi started");
  }
  // Node's extra stdio pipe is a full-duplex socket pair on Unix.
  const pi = spawn("sh", ["-c", `exec ${sandbox.command}`], {
    stdio: ["inherit", "inherit", "inherit", "pipe"], env: sandbox.env,
    // Pi auto-loads a repository's AGENTS.md only for a single Workspace.
    cwd: spec.workspace?.path ?? spec.agentDir,
  });
  const exit = once(pi, "exit");
  const channel = pi.stdio[channelFd];
  let acknowledged = false;
  try {
    if (!(channel instanceof Duplex)) throw new Error("Missing duplex Pi descriptor");
    const toPi = (message: object) =>
      new Promise<void>((resolve, reject) => channel.write(encode(message), error => error ? reject(error) : resolve()));
    const relay = async () => {
      const extension = lines(channel, maxLaunchFrameBytes, maxFrameBytes);
      const hello = await receive(messages.hello, extension);
      socket.write(encode(hello));
      const reply = await receive(helloResponse, kernel);
      if (reply.kind === "hello-reply" && !sameLaunch(identity, reply)) throw new Error("Wrong launch in hello reply");
      await toPi(reply);
      if (reply.kind === "reject") throw new Error(`Hello rejected: ${reply.reason}`);
      acknowledged = true;
      socket.setTimeout(0);
      async function fromKernel() {
        for await (const line of kernel) {
          const message = decode(agentDelivery, line);
          await toPi(message);
          if (message.kind === "reject") throw new Error(`Kernel rejected a message: ${message.reason}`);
        }
        throw new Error("Kernel channel closed");
      }
      async function fromPi() {
        for await (const line of extension) {
          decodeAgentCommand(line);
          await new Promise<void>((resolve, reject) => socket.write(`${line}\n`, error => error ? reject(error) : resolve()));
        }
      }
      await Promise.all([fromKernel(), fromPi()]);
    };
    await Promise.race([
      relay(),
      once(socket, "close").then(() => { throw new Error("Kernel channel closed"); }),
      exit.then(([code, signal]) => {
        if (code !== 0 || !acknowledged) throw new Error(`Pi exited${acknowledged ? "" : " before hello"}: ${signal ?? code}`);
      }),
    ]);
  } finally {
    channel?.destroy();
    if (pi.exitCode === null && pi.signalCode === null) pi.kill();
    await exit.catch(() => {});
    sandbox.cleanup();
  }
}

export async function launch(path: string, identity: LaunchIdentity) {
  if (!isAbsolute(path)) throw new Error("An absolute launcher socket path is required");
  validate(identitySchema, identity);
  const socket = createConnection(path);
  socket.setTimeout(10_000, () => socket.destroy(new Error("Kernel handshake timed out")));
  try {
    await once(socket, "connect");
    const kernel = lines(socket, maxFrameBytes, maxLaunchFrameBytes);
    socket.write(encode({ ...identity, kind: "launch-request", version }));
    const response = await receive(launchResponse, kernel);
    if (response.kind === "reject") throw new Error(`Launch rejected: ${response.reason}`);
    await runPi(socket, kernel, identity, response);
  } finally {
    socket.destroy();
  }
}

if (import.meta.main) {
  const [path = "", agentId = "", launchNumber] = process.argv.slice(2);
  try { await launch(path, { agentId, launchNumber: Number(launchNumber) }); }
  catch (error) {
    console.error("Teg launcher:", error);
    process.exitCode = 1;
  }
}
