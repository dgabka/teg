export const workspaces = `
  CREATE TABLE tasks (
    id TEXT PRIMARY KEY NOT NULL,
    role TEXT NOT NULL,
    source TEXT,
    instructions TEXT NOT NULL,
    start_commit TEXT,
    result_commit TEXT,
    checkout TEXT,
    CHECK ((source IS NULL) = (start_commit IS NULL)),
    CHECK ((source IS NULL) = (result_commit IS NULL))
  ) STRICT;
  CREATE TABLE git_effects (
    id TEXT PRIMARY KEY NOT NULL,
    task_id TEXT NOT NULL REFERENCES tasks(id),
    agent_id TEXT REFERENCES agents(id),
    repository TEXT,
    request TEXT NOT NULL,
    result TEXT,
    UNIQUE (agent_id, repository),
    CHECK ((agent_id IS NULL) = (repository IS NULL))
  ) STRICT;

  ALTER TABLE events RENAME TO launch_events;
  CREATE TABLE events (
    sequence INTEGER PRIMARY KEY,
    agent_id TEXT REFERENCES agents(id),
    task_id TEXT REFERENCES tasks(id),
    launch_number INTEGER,
    kind TEXT NOT NULL,
    at INTEGER NOT NULL,
    CHECK (
      (kind IN ('agent-launch', 'block-created', 'agent-idle')
        AND agent_id IS NOT NULL AND launch_number IS NOT NULL AND task_id IS NULL)
      OR (kind IN ('task-created', 'checkout-fetched')
        AND task_id IS NOT NULL AND agent_id IS NULL AND launch_number IS NULL)
      OR (kind IN ('workspace-requested', 'workspace-created')
        AND task_id IS NOT NULL AND agent_id IS NOT NULL AND launch_number IS NULL)
    )
  ) STRICT;
  INSERT INTO events (sequence, agent_id, launch_number, kind, at)
    SELECT sequence, agent_id, launch_number, kind, at FROM launch_events;
  DROP TABLE launch_events;
`;
