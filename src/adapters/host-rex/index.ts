import { execFile } from "node:child_process";
import { isAbsolute } from "node:path";
import { promisify } from "node:util";
import type { Host } from "../../kernel/index.ts";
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

export async function listSessions(server: RexServer) {
  return decode(rexResults.sessions, await call(server, "session.list", {})).sessions ?? [];
}

export async function listBlocks(server: RexServer, sessionId: string) {
  return decode(rexResults.blocks, await call(server, "session.list_blocks", { session_id: sessionId })).blocks ?? [];
}

export async function submitPrompt(server: RexServer, sessionId: string, blockId: string, text: string) {
  const target = { session_id: sessionId, block_id: blockId };
  await call(server, "block.event", { ...target, event: { type: "paste", payload: { text } } });
  await call(server, "block.event", { ...target, event: { type: "key", payload: { key: "enter" } } });
}

export function rexHost(server: RexServer, cwd: string): Host {
  return {
    async ensureSession(label) {
      const existing = (await listSessions(server)).filter(session => session.label === label);
      if (existing.length > 1) throw new Error(`Multiple Rex sessions named ${label}`);
      return existing[0]?.session_id ?? await createSession(server, label);
    },
    async closeBlock({ id, sessionLabel, blockId }) {
      const sessions = (await listSessions(server)).filter(session => session.label === sessionLabel);
      if (sessions.length > 1) throw new Error(`Multiple Rex sessions named ${sessionLabel}`);
      if (!sessions.length) return;
      const sessionId = sessions[0].session_id;
      // Creation can have reached Rex without its result reaching the Record.
      const matches = (block: { block_id: string; label: string }) => block.block_id === blockId || block.label === `teg:${id}`;
      for (const block of (await listBlocks(server, sessionId)).filter(matches)) {
        await call(server, "block.close", { session_id: sessionId, block_id: block.block_id });
      }
    },
    async createBlock({ id, sessionId, command, visible, replaceBlockId }) {
      // Rex's idempotency key expires; the label lets a later daemon adopt the block.
      const label = `teg:${id}`;
      const blocks = await listBlocks(server, sessionId);
      if (replaceBlockId && blocks.some(block => block.block_id === replaceBlockId)) {
        await call(server, "block.close", { session_id: sessionId, block_id: replaceBlockId });
      }
      const existing = blocks.filter(block => block.label === label);
      if (existing.length > 1) throw new Error(`Multiple Rex blocks for effect ${id}`);
      if (existing.length === 1) return existing[0].block_id;
      const target = { session_id: sessionId, idempotency_key: label };
      const block = { flavor: "com.superlogical.terminal.shell", label, options: { shell: "none", command, cwd, env: server.env } };
      if (visible) {
        return decode(rexResults.window, await call(server, "session.new_window", { ...target, layout: { block } })).block_ids[0];
      }
      return decode(rexResults.block, await call(server, "session.new_block", { ...target, ...block })).block_id;
    },
  };
}
