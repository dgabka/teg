export const agentStops = `
  ALTER TABLE agents ADD COLUMN settled_error INTEGER CHECK (settled_error IN (0, 1));
  ALTER TABLE agents ADD COLUMN stop_phase TEXT CHECK (stop_phase IN ('closing', 'disconnecting', 'stopped'));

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
        (kind IN ('agent-launch', 'block-created', 'agent-idle', 'agent-working', 'agent-settled',
          'agent-stop-requested', 'agent-stop-block-closed', 'agent-stopped')
          AND agent_id IS NOT NULL AND launch_number IS NOT NULL AND task_id IS NULL)
        OR (kind IN ('task-created', 'goal-created', 'goal-ready', 'goal-accepted', 'checkout-fetched', 'checkout-failed',
          'branch-pushed', 'branch-push-failed', 'branch-delivery-failed', 'pull-request-delivered', 'pull-request-failed',
          'forge-gate-waiting', 'forge-gate-pending', 'forge-gate-passed', 'forge-gate-failed', 'forge-gate-waived',
          'pull-request-ready', 'pull-request-drafted')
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
      'branch-push-failed', 'branch-delivery-failed', 'pull-request-failed')))
  ) STRICT;
  INSERT INTO events (sequence, agent_id, task_id, launch_number, kind, at, probe_id, model_effect_id, message_id, error)
    SELECT sequence, agent_id, task_id, launch_number, kind, at, probe_id, model_effect_id, message_id, error FROM previous_events;
  DROP TABLE previous_events;
  PRAGMA user_version = 29;
`;
