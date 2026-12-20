export const sandboxProbes = `
  CREATE TABLE sandbox_probes (
    id TEXT PRIMARY KEY NOT NULL,
    result TEXT
  ) STRICT;

  ALTER TABLE events RENAME TO previous_events;
  CREATE TABLE events (
    sequence INTEGER PRIMARY KEY,
    agent_id TEXT REFERENCES agents(id),
    task_id TEXT REFERENCES tasks(id),
    launch_number INTEGER,
    probe_id TEXT REFERENCES sandbox_probes(id),
    kind TEXT NOT NULL,
    at INTEGER NOT NULL,
    CHECK (
      (probe_id IS NULL AND (
        (kind IN ('agent-launch', 'block-created', 'agent-idle')
          AND agent_id IS NOT NULL AND launch_number IS NOT NULL AND task_id IS NULL)
        OR (kind IN ('task-created', 'checkout-fetched')
          AND task_id IS NOT NULL AND agent_id IS NULL AND launch_number IS NULL)
        OR (kind IN ('workspace-requested', 'workspace-created')
          AND task_id IS NOT NULL AND agent_id IS NOT NULL AND launch_number IS NULL)
      )) OR (kind IN ('sandbox-probe-requested', 'sandbox-probe-finished')
        AND probe_id IS NOT NULL AND agent_id IS NULL AND task_id IS NULL AND launch_number IS NULL)
    )
  ) STRICT;
  INSERT INTO events (sequence, agent_id, task_id, launch_number, kind, at)
    SELECT sequence, agent_id, task_id, launch_number, kind, at FROM previous_events;
  DROP TABLE previous_events;
`;
