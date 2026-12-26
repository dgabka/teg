export const commandGates = `
  ALTER TABLE operations ADD COLUMN gate_repositories TEXT NOT NULL DEFAULT '{}';
  ALTER TABLE milestones ADD COLUMN bases TEXT;
  CREATE TABLE gate_rounds (
    operation_id TEXT NOT NULL,
    position INTEGER NOT NULL,
    number INTEGER NOT NULL CHECK (number >= 1),
    heads TEXT NOT NULL,
    waiting_for_verdicts TEXT NOT NULL,
    unresolved_repositories TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'running' CHECK (state IN ('running', 'passed', 'failed')),
    PRIMARY KEY (operation_id, position, number),
    FOREIGN KEY (operation_id, position) REFERENCES milestones(operation_id, position)
  ) STRICT;
  CREATE TABLE command_gate_effects (
    id TEXT PRIMARY KEY NOT NULL,
    operation_id TEXT NOT NULL,
    position INTEGER NOT NULL,
    round INTEGER NOT NULL,
    request TEXT NOT NULL,
    evidence TEXT,
    FOREIGN KEY (operation_id, position, round) REFERENCES gate_rounds(operation_id, position, number)
  ) STRICT;
  CREATE INDEX command_gate_round ON command_gate_effects(operation_id, position, round);
  CREATE TABLE next_events (
    sequence INTEGER PRIMARY KEY,
    agent_id TEXT REFERENCES agents(id),
    task_id TEXT REFERENCES tasks(id),
    work_repository_id INTEGER REFERENCES work_repositories(id),
    goal_id TEXT REFERENCES goals(id),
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
          AND agent_id IS NOT NULL AND launch_number IS NOT NULL AND task_id IS NULL AND work_repository_id IS NULL AND goal_id IS NULL)
        OR (kind IN ('task-created', 'goal-created', 'checkout-fetched', 'checkout-failed')
          AND task_id IS NOT NULL AND agent_id IS NULL AND launch_number IS NULL AND work_repository_id IS NULL AND goal_id IS NULL)
        OR (kind IN ('workspace-requested', 'workspace-created', 'task-assigned', 'task-sent-back',
          'outcome-reported', 'outcome-accepted', 'outcome-rejected', 'task-launch-failed', 'attempt-failed')
          AND task_id IS NOT NULL AND agent_id IS NOT NULL AND launch_number IS NULL AND work_repository_id IS NULL AND goal_id IS NULL)
        OR (kind IN ('branch-pushed', 'branch-push-failed', 'branch-delivery-failed', 'pull-request-delivered', 'pull-request-failed',
          'forge-gate-waiting', 'forge-gate-pending', 'forge-gate-passed', 'forge-gate-failed', 'forge-gate-waived',
          'pull-request-ready', 'pull-request-drafted', 'checkout-fetched', 'checkout-failed')
          AND work_repository_id IS NOT NULL AND agent_id IS NULL AND launch_number IS NULL AND task_id IS NULL AND goal_id IS NULL)
        OR (kind IN ('goal-ready', 'goal-accepted', 'operation-started', 'gate-round-started', 'command-gate-finished', 'gate-round-finished')
          AND goal_id IS NOT NULL AND agent_id IS NULL AND launch_number IS NULL AND task_id IS NULL AND work_repository_id IS NULL)
        OR (kind IN ('agent-block-closed', 'agent-retired', 'workspace-kept', 'workspace-removed', 'operation-escalated', 'plan-amended')
          AND goal_id IS NOT NULL AND agent_id IS NOT NULL AND launch_number IS NULL AND task_id IS NULL AND work_repository_id IS NULL)
      )) OR (kind IN ('sandbox-probe-requested', 'sandbox-probe-finished')
        AND probe_id IS NOT NULL AND model_effect_id IS NULL AND message_id IS NULL
        AND agent_id IS NULL AND launch_number IS NULL AND task_id IS NULL AND work_repository_id IS NULL AND goal_id IS NULL)
      OR (kind IN ('model-token-requested', 'model-token-issued', 'model-token-failed')
        AND model_effect_id IS NOT NULL AND probe_id IS NULL AND message_id IS NULL
        AND agent_id IS NULL AND launch_number IS NULL AND task_id IS NULL AND work_repository_id IS NULL AND goal_id IS NULL)
      OR (kind IN ('message-send-requested', 'message-sent', 'message-acknowledged')
        AND message_id IS NOT NULL AND probe_id IS NULL AND model_effect_id IS NULL
        AND agent_id IS NOT NULL AND launch_number IS NOT NULL AND task_id IS NULL AND goal_id IS NULL AND work_repository_id IS NULL)
    ),
    CHECK ((error IS NOT NULL) = (kind IN ('model-token-failed', 'checkout-failed', 'task-launch-failed', 'attempt-failed',
      'branch-push-failed', 'branch-delivery-failed', 'pull-request-failed')))
  ) STRICT;
  INSERT INTO next_events SELECT * FROM events;
  DROP TABLE events;
  ALTER TABLE next_events RENAME TO events;
  PRAGMA user_version = 38;
`;
