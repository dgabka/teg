export const initial = `
  CREATE TABLE agents (
    id TEXT PRIMARY KEY NOT NULL,
    role TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('starting', 'idle')),
    launch_number INTEGER NOT NULL CHECK (launch_number > 0),
    conversation_id TEXT NOT NULL UNIQUE,
    launch_spec TEXT NOT NULL,
    block_id TEXT
  ) STRICT;
  CREATE TABLE effects (
    id TEXT PRIMARY KEY NOT NULL,
    kind TEXT NOT NULL CHECK (kind = 'create-block'),
    agent_id TEXT NOT NULL REFERENCES agents(id),
    launch_number INTEGER NOT NULL,
    session_id TEXT NOT NULL,
    block_id TEXT,
    UNIQUE (agent_id, launch_number)
  ) STRICT;
  CREATE TABLE events (
    sequence INTEGER PRIMARY KEY,
    agent_id TEXT NOT NULL REFERENCES agents(id),
    launch_number INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('agent-launch', 'block-created', 'agent-idle')),
    at INTEGER NOT NULL
  ) STRICT;
`;
