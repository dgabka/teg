import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { lstat, mkdir, unlink } from "node:fs/promises";
import { createConnection, createServer } from "node:net";
import type { Socket } from "node:net";
import { dirname } from "node:path";
import { createKernel } from "../kernel/index.ts";
import type { Host, Kernel, KernelOptions, Launch } from "../kernel/index.ts";
import { agentDirectory, programs } from "../paths.ts";
import { openRecord } from "../record/index.ts";
import {
  encode, lines, messages, ProtocolError, receive, sameLaunch, version,
} from "../protocol/index.ts";
import type { Hello, LaunchIdentity, RejectionReason } from "../protocol/index.ts";

function crash(error: unknown): never {
  console.error("Teg daemon:", error);
  process.exit(1);
}

async function handle(socket: Socket, kernel: Kernel, connected: Set<string>) {
  const reader = lines(socket.iterator({ destroyOnReturn: false }));
  const reject = (reason: RejectionReason) => {
    if (socket.writable) socket.end(encode({ version, kind: "reject", reason }));
  };
  let request: LaunchIdentity;
  let hello: Hello;
  try {
    request = await receive(messages.launchRequest, reader);
    const launch = kernel.launchSpec(request);
    if (!launch.ok) { reject(launch.reason); return; }
    if (connected.has(request.agentId)) { reject("launch-mismatch"); return; }
    connected.add(request.agentId);
    socket.once("close", () => connected.delete(request.agentId));
    socket.write(encode({ version, kind: "launch-spec", ...launch.value }));
    hello = await receive(messages.hello, reader);
    if (!sameLaunch(request, hello)) { reject("launch-mismatch"); return; }
  } catch (error) {
    if (!(error instanceof ProtocolError)) throw error;
    reject("invalid-message");
    return;
  }
  const result = kernel.hello(hello);
  if (!result.ok) { reject(result.reason); return; }
  socket.setTimeout(0);
  socket.write(encode({ ...hello, kind: "hello-reply" }));
  if (!(await reader.next()).done) reject("invalid-message");
}

async function staleSocket(path: string): Promise<boolean> {
  const before = await lstat(path);
  if (!before.isSocket()) return false;
  const probe = createConnection(path);
  probe.setTimeout(1000, () => probe.destroy(new Error("Launcher socket probe timed out")));
  try {
    await once(probe, "connect");
    return false;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ECONNREFUSED") return false;
  } finally {
    probe.destroy();
  }
  const after = await lstat(path);
  return after.dev === before.dev && after.ino === before.ino;
}

async function listenForLauncher(path: string, kernel: Kernel) {
  const sockets = new Set<Socket>();
  const connected = new Set<string>();
  const server = createServer(socket => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    // Stream iteration reports peer disconnects; later writes can still emit an error.
    const connectionError = (error: unknown) => {
      if (error instanceof Error && "code" in error &&
        (error.code === "ECONNRESET" || error.code === "EPIPE" || error.code === "ERR_STREAM_PREMATURE_CLOSE")) {
        socket.destroy();
      } else {
        crash(error);
      }
    };
    socket.on("error", connectionError);
    socket.setTimeout(10_000, () => socket.destroy());
    void handle(socket, kernel, connected).catch(error => {
      if (error instanceof ProtocolError) socket.destroy();
      else connectionError(error);
    });
  });
  async function bind() {
    server.listen(path);
    await once(server, "listening");
  }
  try {
    await bind();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE" || !await staleSocket(path)) throw error;
    await unlink(path);
    await bind();
  }
  server.on("error", crash);
  return {
    hasLauncher: (agentId: string) => connected.has(agentId),
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    },
  };
}

type DaemonOptions = Pick<KernelOptions, "roles" | "rexSession"> & Partial<Pick<KernelOptions, "clock" | "newId">> & {
  state: string;
  recordPath: string;
  launcherSocket: string;
  host: Host;
};

export async function startDaemon(options: DaemonOptions) {
  await mkdir(dirname(options.recordPath), { recursive: true, mode: 0o700 });
  const record = openRecord(options.recordPath);
  const kernel = createKernel(record, {
    ...options, clock: options.clock ?? { now: Date.now }, newId: options.newId ?? randomUUID,
    agentDirectory: id => agentDirectory(options.state, id),
  });
  let effects = Promise.resolve();
  function runEffects() {
    effects = effects.then(async () => {
      for (const effect of record.pendingEffects()) {
        const blockId = await options.host.createBlock({
          id: effect.id, sessionId: effect.sessionId,
          command: [process.execPath, programs.launcher, options.launcherSocket, effect.agentId, String(effect.launchNumber)],
        });
        const result = kernel.blockCreated(effect.id, blockId);
        if (!result.ok) throw new Error(`Block result rejected: ${result.reason}`);
      }
    });
    return effects;
  }
  try {
    const listener = await listenForLauncher(options.launcherSocket, kernel);
    try { await runEffects(); } catch (error) {
      await listener.close();
      throw error;
    }
    let closing = false;
    return {
      agent: record.agent,
      async launch(input: Launch) {
        if (closing) throw new Error("Daemon is closing");
        try {
          const result = kernel.launch(input, "agentId" in input && listener.hasLauncher(input.agentId));
          if (result.ok) await runEffects();
          return result;
        } catch (error) { crash(error); }
      },
      async close() {
        closing = true;
        try {
          await effects;
        } finally {
          try { await listener.close(); } finally { record.close(); }
        }
      },
    };
  } catch (error) {
    record.close();
    throw error;
  }
}
