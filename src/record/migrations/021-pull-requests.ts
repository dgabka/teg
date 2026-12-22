export const pullRequests = `
  CREATE TABLE pull_request_effects (
    id TEXT PRIMARY KEY REFERENCES git_effects(id),
    task_id TEXT NOT NULL REFERENCES tasks(id),
    request TEXT NOT NULL,
    result TEXT,
    retry_at INTEGER,
    error TEXT
  ) STRICT;
  CREATE INDEX task_pull_requests ON pull_request_effects (task_id);

  ALTER TABLE events RENAME TO previous_events;
  CREATE TABLE events (
    sequence INTEGER PRIMARY KEY,
    agent_id TEXT REFERENCES agents(id),
    task_id TEXT REFERENCES tasks(id),
    launch_number INTEGER,
    probe_id TEXT REFERENCES sandbox_probes(id),
    model_effect_id TEXT REFERENCES model_effects(id),
    message_id TEXT REFERENCES messages(id),
    error TEXT,
    kind TEXT NOT NULL,
    at INTEGER NOT NULL,
    CHECK (
      (probe_id IS NULL AND model_effect_id IS NULL AND message_id IS NULL AND (
        (kind IN ('agent-launch', 'block-created', 'agent-idle', 'agent-working')
          AND agent_id IS NOT NULL AND launch_number IS NOT NULL AND task_id IS NULL)
        OR (kind IN ('task-created', 'goal-created', 'goal-ready', 'goal-accepted', 'checkout-fetched', 'checkout-failed',
          'branch-pushed', 'branch-push-failed', 'pull-request-delivered', 'pull-request-failed')
          AND task_id IS NOT NULL AND agent_id IS NULL AND launch_number IS NULL)
        OR (kind IN ('workspace-requested', 'workspace-created', 'task-assigned', 'task-sent-back',
          'outcome-reported', 'outcome-accepted', 'outcome-rejected', 'task-launch-failed',
          'agent-block-closed', 'agent-retired', 'workspace-kept', 'workspace-removed')
          AND task_id IS NOT NULL AND agent_id IS NOT NULL AND launch_number IS NULL)
      )) OR (kind IN ('sandbox-probe-requested', 'sandbox-probe-finished')
        AND probe_id IS NOT NULL AND model_effect_id IS NULL AND message_id IS NULL
        AND agent_id IS NULL AND launch_number IS NULL AND task_id IS NULL)
      OR (kind IN ('model-token-requested', 'model-token-issued', 'model-token-failed')
        AND model_effect_id IS NOT NULL AND probe_id IS NULL AND message_id IS NULL
        AND agent_id IS NULL AND launch_number IS NULL AND task_id IS NULL)
      OR (kind IN ('message-send-requested', 'message-sent', 'message-acknowledged')
        AND message_id IS NOT NULL AND probe_id IS NULL AND model_effect_id IS NULL
        AND agent_id IS NOT NULL AND launch_number IS NOT NULL AND task_id IS NULL)
    ),
    CHECK ((error IS NOT NULL) = (kind IN ('model-token-failed', 'checkout-failed', 'task-launch-failed',
      'branch-push-failed', 'pull-request-failed')))
  ) STRICT;
  INSERT INTO events (sequence, agent_id, task_id, launch_number, kind, at, probe_id, model_effect_id, message_id, error)
    SELECT sequence, agent_id, task_id, launch_number, kind, at, probe_id, model_effect_id, message_id, error FROM previous_events;
  DROP TABLE previous_events;
  PRAGMA user_version = 21;
`;
