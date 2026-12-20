import { read, write } from "node:fs";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import {
  agentDelivery, channelEnv, channelFd, decode, encode, helloResponse, identitySchema,
  launchEnv, lines, receive, sameLaunch, version,
} from "../protocol/index.ts";

const customType = "teg-task";

type Pi = {
  on(event: "session_start", handler: (event: unknown, ctx: { sessionManager: { getSessionFile(): string | undefined } }) => void): void;
  on(event: "session_shutdown", handler: () => void): void;
  on(event: "session_before_compact", handler: () => { cancel: true }): void;
  sendMessage(message: { customType: string; content: string; display: boolean; details: { id: string } },
    options: { deliverAs: "followUp"; triggerTurn: true }): void;
};

async function retryNonblocking<T>(operation: () => Promise<T>, signal: AbortSignal): Promise<T> {
  for (;;) {
    signal.throwIfAborted();
    try { return await operation(); }
    catch (error) {
      if (!(error instanceof Error && "code" in error && (error.code === "EAGAIN" || error.code === "EWOULDBLOCK"))) throw error;
      await delay(10, undefined, { signal });
    }
  }
}

async function* readDescriptor(fd: number, signal: AbortSignal): AsyncGenerator<Buffer> {
  const readFd = promisify(read);
  const buffer = Buffer.alloc(4096);
  for (;;) {
    const { bytesRead } = await retryNonblocking(() => readFd(fd, buffer, 0, buffer.length, null), signal);
    if (!bytesRead) return;
    yield buffer.subarray(0, bytesRead);
  }
}

async function onDisk(file: string | undefined, id: string) {
  if (!file) return false;
  const contents = await readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return "";
  });
  // The final line may still be in the middle of an append.
  return contents.split("\n").slice(0, -1).some(line => {
    if (!line.includes(customType)) return false;
    const entry = JSON.parse(line);
    return entry.type === "custom_message" && entry.customType === customType && entry.details?.id === id;
  });
}

function fail(error: unknown): never {
  console.error("Teg extension:", error);
  process.exit(1);
}

export default async function teg(pi: Pi) {
  const stop = new AbortController();
  const { signal } = stop;
  try {
    if (process.env[channelEnv] !== String(channelFd)) throw new Error("Missing inherited Teg descriptor");
    const identity = decode(identitySchema, process.env[launchEnv] ?? "");
    // Bun does not send on this inherited descriptor when wrapped in net.Socket.
    const writeFd = promisify(write);
    async function send(frame: object) {
      const data = Buffer.from(encode(frame));
      for (let offset = 0; offset < data.length;) {
        const { bytesWritten } = await retryNonblocking(() => writeFd(channelFd, data, offset, data.length - offset, null), signal);
        if (!bytesWritten) throw new Error("Teg descriptor did not accept a message");
        offset += bytesWritten;
      }
    }
    await send({ ...identity, kind: "hello", version });
    const reader = lines(readDescriptor(channelFd, signal));
    const reply = await receive(helloResponse, reader);
    if (reply.kind === "reject") throw new Error(`Hello rejected: ${reply.reason}`);
    if (!sameLaunch(identity, reply)) throw new Error("Wrong launch in hello reply");
    console.error(`Teg: kernel acknowledged ${reply.agentId} launch ${reply.launchNumber}`);
    pi.on("session_before_compact", () => ({ cancel: true }));
    pi.on("session_shutdown", () => stop.abort());
    pi.on("session_start", (_event, { sessionManager }) => {
      async function deliver() {
        const persisted = new Set<string>();
        for await (const line of reader) {
          const message = decode(agentDelivery, line);
          if (message.kind === "reject") throw new Error(`Message rejected: ${message.reason}`);
          const { id, taskId, attemptId, workspace, instructions } = message;
          if (!persisted.has(id)) {
            if (!await onDisk(sessionManager.getSessionFile(), id)) {
              pi.sendMessage({ customType, display: true, details: { id },
                content: `Task: ${taskId}\nAttempt: ${attemptId}\nWorkspace: ${workspace ?? "none"}\n\n${instructions}`,
              }, { deliverAs: "followUp", triggerTurn: true });
              // Pi signals message_end before appending, and defers the first Conversation write.
              while (!await onDisk(sessionManager.getSessionFile(), id)) await delay(50, undefined, { signal });
            }
            persisted.add(id);
          }
          await send({ kind: "message-ack", version, id });
        }
      }
      void deliver().catch(error => { if (!signal.aborted) fail(error); });
    });
  } catch (error) {
    fail(error);
  }
}
