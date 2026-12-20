import { DatabaseSync } from "node:sqlite";
import type { LaunchIdentity, LaunchSpec } from "../protocol/index.ts";
import { initial } from "./migrations/001-initial.ts";

export type Agent = LaunchIdentity & {
  role: string;
  state: "starting" | "idle";
  spec: LaunchSpec;
  blockId: string | null;
};
export type CreateBlockEffect = LaunchIdentity & { kind: "create-block"; id: string; sessionId: string };
type Effect = CreateBlockEffect & { blockId: string | null };
type Event = LaunchIdentity & { kind: "agent-launch" | "block-created" | "agent-idle"; at: number };

export function openRecord(path: string) {
  const db = new DatabaseSync(path);
  function transaction<T extends { ok: boolean }>(run: (tx: Tx) => T): T {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = run(tx);
      db.exec(result.ok ? "COMMIT" : "ROLLBACK");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  function agent(id: string): Agent | undefined {
    const row = db.prepare(`SELECT id AS agentId, role, state, launch_number AS launchNumber,
      conversation_id, launch_spec, block_id AS blockId FROM agents WHERE id = ?`).get(id) as
      (Omit<Agent, "spec"> & { conversation_id: string; launch_spec: string }) | undefined;
    if (!row) return;
    const { conversation_id, launch_spec, ...agent } = row;
    return { ...agent, spec: { ...JSON.parse(launch_spec) as Omit<LaunchSpec, "sessionId">, sessionId: conversation_id } };
  }
  const effectColumns = "id, kind, agent_id AS agentId, launch_number AS launchNumber, session_id AS sessionId";
  const tx = {
    agent,
    insertAgent(agent: Agent) {
      const { sessionId, ...spec } = agent.spec;
      db.prepare(`INSERT INTO agents (id, role, state, launch_number, conversation_id, launch_spec)
        VALUES (?, ?, ?, ?, ?, ?)`).run(agent.agentId, agent.role, agent.state, agent.launchNumber,
        sessionId, JSON.stringify(spec));
    },
    startLaunch({ agentId, launchNumber }: LaunchIdentity) {
      db.prepare("UPDATE agents SET launch_number = ?, state = 'starting', block_id = NULL WHERE id = ?").run(launchNumber, agentId);
    },
    requestBlock(effect: CreateBlockEffect) {
      db.prepare("INSERT INTO effects (id, kind, agent_id, launch_number, session_id) VALUES (?, ?, ?, ?, ?)")
        .run(effect.id, effect.kind, effect.agentId, effect.launchNumber, effect.sessionId);
    },
    effect(id: string): Effect | undefined {
      return db.prepare(`SELECT ${effectColumns}, block_id AS blockId FROM effects WHERE id = ?`).get(id) as Effect | undefined;
    },
    finishBlock(effect: CreateBlockEffect, blockId: string) {
      db.prepare("UPDATE effects SET block_id = ? WHERE id = ?").run(blockId, effect.id);
      db.prepare("UPDATE agents SET block_id = ? WHERE id = ? AND launch_number = ?")
        .run(blockId, effect.agentId, effect.launchNumber);
    },
    setIdle(agentId: string) {
      db.prepare("UPDATE agents SET state = 'idle' WHERE id = ?").run(agentId);
    },
    appendEvent(event: Event) {
      db.prepare("INSERT INTO events (agent_id, launch_number, kind, at) VALUES (?, ?, ?, ?)")
        .run(event.agentId, event.launchNumber, event.kind, event.at);
    },
  };
  type Tx = typeof tx;
  try {
    transaction(() => {
      const version = db.prepare("PRAGMA user_version").get()?.user_version;
      if (version === 0) db.exec(`${initial}\nPRAGMA user_version = 1;`);
      else if (version !== 1) throw new Error(`Unsupported Record schema: ${version}`);
      return { ok: true };
    });
  } catch (error) {
    db.close();
    throw error;
  }
  return {
    agent, transaction,
    pendingEffects: () => db.prepare(`SELECT ${effectColumns} FROM effects WHERE block_id IS NULL ORDER BY rowid`)
      .all().map(row => ({ ...row }) as CreateBlockEffect),
    events: () => db.prepare("SELECT kind, agent_id AS agentId, launch_number AS launchNumber, at FROM events ORDER BY sequence")
      .all().map(row => ({ ...row }) as Event),
    close: () => db.close(),
  };
}

export type RecordStore = ReturnType<typeof openRecord>;
export type Tx = Parameters<Parameters<RecordStore["transaction"]>[0]>[0];
