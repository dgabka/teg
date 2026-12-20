export const modelTokens = `
  ALTER TABLE agents ADD COLUMN provider TEXT NOT NULL DEFAULT 'openai-codex'
    CHECK (provider IN ('openai-codex', 'github-copilot'));
  ALTER TABLE agents ADD COLUMN model_expires INTEGER;

  CREATE TABLE model_effects (
    id TEXT PRIMARY KEY NOT NULL,
    provider TEXT NOT NULL CHECK (provider IN ('openai-codex', 'github-copilot')),
    targets TEXT NOT NULL,
    block_effect_id TEXT UNIQUE REFERENCES effects(id),
    result TEXT
  ) STRICT;
  INSERT INTO model_effects (id, provider, targets, block_effect_id)
    SELECT id, 'openai-codex', json_array(json_object('agentId', agent_id, 'launchNumber', launch_number)), id
    FROM effects WHERE block_id IS NULL;

  ALTER TABLE events RENAME TO previous_events;
  CREATE TABLE events (
    sequence INTEGER PRIMARY KEY,
    agent_id TEXT REFERENCES agents(id),
    task_id TEXT REFERENCES tasks(id),
    launch_number INTEGER,
    probe_id TEXT REFERENCES sandbox_probes(id),
    model_effect_id TEXT REFERENCES model_effects(id),
    error TEXT,
    kind TEXT NOT NULL,
    at INTEGER NOT NULL,
    CHECK (
      (probe_id IS NULL AND model_effect_id IS NULL AND (
        (kind IN ('agent-launch', 'block-created', 'agent-idle')
          AND agent_id IS NOT NULL AND launch_number IS NOT NULL AND task_id IS NULL)
        OR (kind IN ('task-created', 'checkout-fetched')
          AND task_id IS NOT NULL AND agent_id IS NULL AND launch_number IS NULL)
        OR (kind IN ('workspace-requested', 'workspace-created')
          AND task_id IS NOT NULL AND agent_id IS NOT NULL AND launch_number IS NULL)
      )) OR (kind IN ('sandbox-probe-requested', 'sandbox-probe-finished')
        AND probe_id IS NOT NULL AND agent_id IS NULL AND task_id IS NULL AND launch_number IS NULL AND model_effect_id IS NULL)
      OR (kind IN ('model-token-requested', 'model-token-issued', 'model-token-failed')
        AND model_effect_id IS NOT NULL AND agent_id IS NULL AND task_id IS NULL AND launch_number IS NULL AND probe_id IS NULL)
    ),
    CHECK ((error IS NOT NULL) = (kind = 'model-token-failed'))
  ) STRICT;
  INSERT INTO events (sequence, agent_id, task_id, launch_number, kind, at, probe_id)
    SELECT sequence, agent_id, task_id, launch_number, kind, at, probe_id FROM previous_events;
  DROP TABLE previous_events;
`;
