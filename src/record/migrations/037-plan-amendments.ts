export const planAmendments = `
  CREATE TABLE next_plans (
    operation_id TEXT NOT NULL REFERENCES operations(id),
    version INTEGER NOT NULL CHECK (version >= 1),
    attempt_id TEXT UNIQUE REFERENCES attempts(id),
    plan TEXT NOT NULL,
    PRIMARY KEY (operation_id, version)
  );
  INSERT INTO next_plans SELECT * FROM plans;
  DROP TABLE plans;
  ALTER TABLE next_plans RENAME TO plans;

  CREATE TABLE next_tasks (
    id TEXT PRIMARY KEY NOT NULL,
    role TEXT NOT NULL,
    instructions TEXT NOT NULL,
    attempt_id TEXT REFERENCES attempts(id),
    state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'ready', 'assigned', 'done', 'failed', 'cancelled')),
    operation_id TEXT REFERENCES operations(id),
    work_repository_id INTEGER REFERENCES work_repositories(id),
    planning INTEGER NOT NULL DEFAULT 0 CHECK (planning = 0 OR (planning = 1 AND operation_id IS NOT NULL)),
    milestone_position INTEGER,
    plan_key TEXT,
    plan_dependencies TEXT CHECK (
      (plan_key IS NULL AND milestone_position IS NULL AND plan_dependencies IS NULL) OR
      (plan_key IS NOT NULL AND milestone_position IS NOT NULL AND plan_dependencies IS NOT NULL AND operation_id IS NOT NULL AND planning = 0)
    ),
    CHECK (state <> 'cancelled' OR plan_key IS NOT NULL)
  ) STRICT;
  INSERT INTO next_tasks (rowid, id, role, instructions, attempt_id, state, operation_id, work_repository_id, planning,
    milestone_position, plan_key, plan_dependencies) SELECT rowid, * FROM tasks;
  DROP TABLE tasks;
  ALTER TABLE next_tasks RENAME TO tasks;
  CREATE UNIQUE INDEX operation_planning_task ON tasks(operation_id) WHERE planning = 1;
  CREATE UNIQUE INDEX operation_plan_task_key ON tasks(operation_id, plan_key) WHERE plan_key IS NOT NULL;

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
        OR (kind IN ('goal-ready', 'goal-accepted', 'operation-started')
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
  PRAGMA user_version = 37;
`;
