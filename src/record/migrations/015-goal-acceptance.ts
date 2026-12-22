export const goalAcceptance = `
  CREATE TABLE goals_with_acceptance (
    id TEXT PRIMARY KEY NOT NULL,
    task_id TEXT NOT NULL UNIQUE REFERENCES tasks(id),
    title TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'ready', 'accepted')),
    repository TEXT,
    branch TEXT,
    delivered_checkout TEXT,
    CHECK (repository IS NULL OR branch IS NOT NULL),
    CHECK (delivered_checkout IS NULL OR (repository IS NOT NULL AND state IN ('ready', 'accepted')))
  ) STRICT;
  INSERT INTO goals_with_acceptance (rowid, id, task_id, title, state, repository, branch, delivered_checkout)
    SELECT rowid, id, task_id, title, state, repository, branch, delivered_checkout FROM goals;
  DROP TABLE goals;
  ALTER TABLE goals_with_acceptance RENAME TO goals;
  CREATE UNIQUE INDEX reserved_goal_branches ON goals (repository, branch) WHERE state <> 'accepted';

  CREATE TABLE retirements (
    agent_id TEXT PRIMARY KEY NOT NULL REFERENCES agents(id),
    task_id TEXT NOT NULL REFERENCES tasks(id),
    block_closed INTEGER NOT NULL DEFAULT 0 CHECK (block_closed IN (0, 1)),
    finished INTEGER NOT NULL DEFAULT 0 CHECK (finished IN (0, 1)),
    CHECK (finished <= block_closed)
  ) STRICT;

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
        OR (kind IN ('task-created', 'goal-created', 'goal-ready', 'goal-accepted', 'checkout-fetched', 'checkout-failed')
          AND task_id IS NOT NULL AND agent_id IS NULL AND launch_number IS NULL)
        OR (kind IN ('workspace-requested', 'workspace-created', 'task-assigned', 'outcome-reported', 'outcome-accepted', 'outcome-rejected',
          'task-launch-failed', 'agent-block-closed', 'agent-retired', 'workspace-kept', 'workspace-removed')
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
    CHECK ((error IS NOT NULL) = (kind IN ('model-token-failed', 'checkout-failed', 'task-launch-failed')))
  ) STRICT;
  INSERT INTO events (sequence, agent_id, task_id, launch_number, kind, at, probe_id, model_effect_id, message_id, error)
    SELECT sequence, agent_id, task_id, launch_number, kind, at, probe_id, model_effect_id, message_id, error FROM previous_events;
  DROP TABLE previous_events;
  PRAGMA user_version = 15;
`;
