import { execFile } from "node:child_process";
import { isAbsolute } from "node:path";
import { promisify } from "node:util";
import { decode, rexResults } from "../../protocol/index.ts";

export type RexServer = { socket: string; env: NodeJS.ProcessEnv };

async function call(server: RexServer, method: string, args: object): Promise<string> {
  if (!isAbsolute(server.socket)) throw new Error("An explicit Rex socket path is required");
  const { stdout } = await promisify(execFile)("rex", ["--server", server.socket, "--autostart=false",
    "api", "call", method, JSON.stringify(args)], { env: server.env, timeout: 5000 });
  return stdout;
}

export async function createSession(server: RexServer, label: string): Promise<string> {
  return decode(rexResults.session, await call(server, "session.create", { label })).session_id;
}

export async function createHiddenBlock(server: RexServer, sessionId: string, command: string[], cwd: string): Promise<string> {
  return decode(rexResults.block, await call(server, "session.new_block", {
    session_id: sessionId, flavor: "com.superlogical.terminal.shell",
    options: { shell: "none", command, cwd, env: server.env },
  })).block_id;
}
