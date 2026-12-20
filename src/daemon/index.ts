import { once } from "node:events";
import { createServer } from "node:net";
import type { Socket } from "node:net";
import {
  encode, lines, messages, ProtocolError, receive, sameLaunch, validate, version,
} from "../protocol/index.ts";
import type { Hello, LaunchIdentity, LaunchSpec, RejectionReason } from "../protocol/index.ts";

async function handle(socket: Socket, identity: LaunchIdentity, spec: LaunchSpec, onHello: (hello: Hello) => void) {
  const reader = lines(socket.iterator({ destroyOnReturn: false }));
  const reject = (reason: RejectionReason) => {
    if (socket.writable) socket.end(encode({ version, kind: "reject", reason }));
  };
  let request: LaunchIdentity;
  let hello: Hello;
  try {
    request = await receive(messages.launchRequest, reader);
    if (!sameLaunch(identity, request)) { reject("launch-mismatch"); return; }
    socket.write(encode({ version, kind: "launch-spec", ...spec }));
    hello = await receive(messages.hello, reader);
    if (!sameLaunch(request, hello)) { reject("launch-mismatch"); return; }
  } catch (error) {
    if (!(error instanceof ProtocolError)) throw error;
    reject("invalid-message");
    return;
  }
  onHello(hello);
  socket.setTimeout(0);
  socket.write(encode({ ...hello, kind: "hello-reply" }));
  if (!(await reader.next()).done) reject("invalid-message");
}

export async function listenForLauncher(
  path: string, identity: LaunchIdentity, spec: LaunchSpec, onHello: (hello: Hello) => void,
) {
  validate(messages.launchSpec, { version, kind: "launch-spec", ...spec });
  const sockets = new Set<Socket>();
  const crash = (error: unknown) => {
    console.error("Teg daemon:", error);
    process.exit(1);
  };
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
    void handle(socket, identity, spec, onHello).catch(error => {
      if (error instanceof ProtocolError) socket.destroy();
      else connectionError(error);
    });
  });
  server.listen(path);
  await once(server, "listening");
  server.on("error", crash);
  return {
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    },
  };
}
