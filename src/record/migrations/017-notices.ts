export const notices = `
  CREATE TABLE next_messages (
    id TEXT PRIMARY KEY NOT NULL,
    agent_id TEXT REFERENCES agents(id),
    message TEXT NOT NULL,
    requested INTEGER NOT NULL DEFAULT 1 CHECK (requested IN (0, 1)),
    sent_at INTEGER,
    acknowledged_at INTEGER,
    cancelled_at INTEGER,
    CHECK (agent_id IS NOT NULL OR json_extract(message, '$.kind') IS 'notice')
  ) STRICT;
  INSERT INTO next_messages (id, agent_id, message, requested, sent_at, acknowledged_at, cancelled_at)
    SELECT id, agent_id, message, requested, sent_at, acknowledged_at, cancelled_at FROM messages ORDER BY rowid;
  DROP TABLE messages;
  ALTER TABLE next_messages RENAME TO messages;
  PRAGMA user_version = 17;
`;
