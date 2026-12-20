import { read, write } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import {
  channelEnv, channelFd, decode, encode, helloResponse, identitySchema,
  launchEnv, lines, receive, sameLaunch, version,
} from "../protocol/index.ts";

async function retryNonblocking<T>(operation: () => Promise<T>): Promise<T> {
  for (;;) {
    try { return await operation(); }
    catch (error) {
      if (!(error instanceof Error && "code" in error && (error.code === "EAGAIN" || error.code === "EWOULDBLOCK"))) throw error;
      await delay(10);
    }
  }
}

async function* readDescriptor(fd: number): AsyncGenerator<Buffer> {
  const readFd = promisify(read);
  const buffer = Buffer.alloc(4096);
  for (;;) {
    const { bytesRead } = await retryNonblocking(() => readFd(fd, buffer, 0, buffer.length, null));
    if (!bytesRead) return;
    yield buffer.subarray(0, bytesRead);
  }
}

export default async function teg() {
  try {
    if (process.env[channelEnv] !== String(channelFd)) throw new Error("Missing inherited Teg descriptor");
    const identity = decode(identitySchema, process.env[launchEnv] ?? "");
    // Bun does not send on this inherited descriptor when wrapped in net.Socket.
    const writeFd = promisify(write);
    const hello = Buffer.from(encode({ ...identity, kind: "hello", version }));
    for (let offset = 0; offset < hello.length;) {
      const { bytesWritten } = await retryNonblocking(() => writeFd(channelFd, hello, offset, hello.length - offset, null));
      if (!bytesWritten) throw new Error("Teg descriptor did not accept the hello");
      offset += bytesWritten;
    }
    const reply = await receive(helloResponse, lines(readDescriptor(channelFd)));
    if (reply.kind === "reject") throw new Error(`Hello rejected: ${reply.reason}`);
    if (!sameLaunch(identity, reply)) throw new Error("Wrong launch in hello reply");
    console.error(`Teg: kernel acknowledged ${reply.agentId} launch ${reply.launchNumber}`);
  } catch (error) {
    console.error("Teg extension:", error);
    process.exit(1);
  }
}
