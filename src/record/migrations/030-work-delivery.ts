export const workDelivery = `
  CREATE TABLE next_work_repositories (
    id INTEGER PRIMARY KEY,
    task_id TEXT UNIQUE REFERENCES tasks(id),
    goal_id TEXT REFERENCES goals(id),
    repository TEXT,
    source TEXT NOT NULL,
    checkout TEXT,
    base_branch TEXT,
    start_commit TEXT,
    result_commit TEXT,
    delivery_kind TEXT NOT NULL CHECK (delivery_kind IN ('local', 'github')),
    branch TEXT,
    branch_reserved INTEGER NOT NULL DEFAULT 0 CHECK (branch_reserved IN (0, 1)),
    delivered_checkout TEXT,
    CHECK (checkout IS NULL OR repository IS NOT NULL),
    CHECK ((start_commit IS NULL) = (result_commit IS NULL)),
    CHECK (NOT branch_reserved OR (repository IS NOT NULL AND branch IS NOT NULL)),
    CHECK (delivered_checkout IS NULL OR (repository IS NOT NULL AND branch IS NOT NULL))
  ) STRICT;
  INSERT INTO next_work_repositories (id, task_id, goal_id, repository, source, checkout, base_branch,
    start_commit, result_commit, delivery_kind, branch, branch_reserved, delivered_checkout)
    SELECT w.rowid, w.task_id, g.id, w.repository, w.source, w.checkout, w.base_branch,
      w.start_commit, w.result_commit, w.delivery_kind, g.branch,
      g.repository IS NOT NULL AND g.branch IS NOT NULL AND g.state <> 'accepted', g.delivered_checkout
    FROM work_repositories w LEFT JOIN goals g ON g.task_id = w.task_id;
  DROP TABLE work_repositories;
  ALTER TABLE next_work_repositories RENAME TO work_repositories;
  CREATE UNIQUE INDEX reserved_work_branches ON work_repositories (repository, branch) WHERE branch_reserved = 1;
  CREATE INDEX goal_repositories ON work_repositories (goal_id);

  CREATE TABLE next_retirements (
    agent_id TEXT PRIMARY KEY NOT NULL REFERENCES agents(id),
    goal_id TEXT NOT NULL REFERENCES goals(id),
    block_closed INTEGER NOT NULL DEFAULT 0 CHECK (block_closed IN (0, 1)),
    finished INTEGER NOT NULL DEFAULT 0 CHECK (finished IN (0, 1)),
    CHECK (finished <= block_closed)
  ) STRICT;
  INSERT INTO next_retirements (rowid, agent_id, goal_id, block_closed, finished)
    SELECT r.rowid, r.agent_id, g.id, r.block_closed, r.finished FROM retirements r LEFT JOIN goals g USING (task_id);
  DROP TABLE retirements;
  ALTER TABLE next_retirements RENAME TO retirements;

  -- Keep effect IDs and row order: pushes chain by ID and pull request updates run in recorded order.
  CREATE TABLE next_git_effects (
    id TEXT PRIMARY KEY NOT NULL,
    task_id TEXT REFERENCES tasks(id),
    work_repository_id INTEGER REFERENCES work_repositories(id),
    goal_id TEXT REFERENCES goals(id),
    agent_id TEXT REFERENCES agents(id),
    repository TEXT,
    request TEXT NOT NULL,
    result TEXT,
    retry_at INTEGER,
    error TEXT,
    UNIQUE (agent_id, repository),
    CHECK ((agent_id IS NULL) = (repository IS NULL)),
    CHECK ((task_id IS NOT NULL) + (work_repository_id IS NOT NULL) + (goal_id IS NOT NULL) = 1)
  ) STRICT;
  INSERT INTO next_git_effects (rowid, id, task_id, work_repository_id, goal_id, agent_id, repository, request, result, retry_at, error)
    SELECT e.rowid, e.id,
      CASE WHEN json_extract(e.request, '$.kind') NOT IN ('deliver-branch', 'push-branch', 'remove-workspace') THEN e.task_id END,
      w.id, g.id, e.agent_id, e.repository,
      CASE WHEN w.id IS NOT NULL THEN json_set(json_remove(e.request, '$.taskId'), '$.workRepositoryId', w.id)
           WHEN g.id IS NOT NULL THEN json_set(json_remove(e.request, '$.taskId'), '$.goalId', g.id)
           ELSE e.request END,
      e.result, e.retry_at, e.error
    FROM git_effects e
      LEFT JOIN work_repositories w ON w.task_id = e.task_id AND json_extract(e.request, '$.kind') IN ('deliver-branch', 'push-branch')
      LEFT JOIN goals g ON g.task_id = e.task_id AND json_extract(e.request, '$.kind') = 'remove-workspace';
  DROP TABLE git_effects;
  ALTER TABLE next_git_effects RENAME TO git_effects;
  CREATE INDEX work_git_delivery ON git_effects (work_repository_id) WHERE work_repository_id IS NOT NULL;

  CREATE TABLE next_pull_request_effects (
    id TEXT PRIMARY KEY NOT NULL REFERENCES git_effects(id),
    work_repository_id INTEGER NOT NULL REFERENCES work_repositories(id),
    request TEXT NOT NULL,
    result TEXT,
    retry_at INTEGER,
    error TEXT,
    stage TEXT CHECK (stage IN ('waiting', 'mark-ready', 'ready', 'return-to-draft', 'draft')),
    delivered_at INTEGER,
    ci TEXT,
    rerun TEXT
  ) STRICT;
  INSERT INTO next_pull_request_effects (rowid, id, work_repository_id, request, result, retry_at, error, stage, delivered_at, ci, rerun)
    SELECT pr.rowid, pr.id, w.id, json_set(json_remove(pr.request, '$.taskId'), '$.workRepositoryId', w.id),
      pr.result, pr.retry_at, pr.error, pr.stage, pr.delivered_at, pr.ci, pr.rerun
    FROM pull_request_effects pr LEFT JOIN work_repositories w ON w.task_id = pr.task_id;
  DROP TABLE pull_request_effects;
  ALTER TABLE next_pull_request_effects RENAME TO pull_request_effects;
  CREATE INDEX work_pull_requests ON pull_request_effects (work_repository_id);

  CREATE TABLE next_forge_failures (
    id TEXT PRIMARY KEY NOT NULL,
    work_repository_id INTEGER NOT NULL REFERENCES work_repositories(id),
    request TEXT NOT NULL,
    tails TEXT
  ) STRICT;
  INSERT INTO next_forge_failures (rowid, id, work_repository_id, request, tails)
    SELECT f.rowid, f.id, w.id,
      json_set(json_remove(f.request, '$.taskId', '$.attemptId'), '$.workRepositoryId', w.id), f.tails
    FROM forge_failures f LEFT JOIN attempts a ON a.id = f.attempt_id LEFT JOIN work_repositories w ON w.task_id = a.task_id;
  DROP TABLE forge_failures;
  ALTER TABLE next_forge_failures RENAME TO forge_failures;
  CREATE INDEX work_forge_failures ON forge_failures (work_repository_id);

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
          'outcome-reported', 'outcome-accepted', 'outcome-rejected', 'task-launch-failed')
          AND task_id IS NOT NULL AND agent_id IS NOT NULL AND launch_number IS NULL AND work_repository_id IS NULL AND goal_id IS NULL)
        OR (kind IN ('branch-pushed', 'branch-push-failed', 'branch-delivery-failed', 'pull-request-delivered', 'pull-request-failed',
          'forge-gate-waiting', 'forge-gate-pending', 'forge-gate-passed', 'forge-gate-failed', 'forge-gate-waived',
          'pull-request-ready', 'pull-request-drafted')
          AND work_repository_id IS NOT NULL AND agent_id IS NULL AND launch_number IS NULL AND task_id IS NULL AND goal_id IS NULL)
        OR (kind IN ('goal-ready', 'goal-accepted')
          AND goal_id IS NOT NULL AND agent_id IS NULL AND launch_number IS NULL AND task_id IS NULL AND work_repository_id IS NULL)
        OR (kind IN ('agent-block-closed', 'agent-retired', 'workspace-kept', 'workspace-removed')
          AND goal_id IS NOT NULL AND agent_id IS NOT NULL AND launch_number IS NULL AND task_id IS NULL AND work_repository_id IS NULL)
      )) OR (kind IN ('sandbox-probe-requested', 'sandbox-probe-finished')
        AND probe_id IS NOT NULL AND model_effect_id IS NULL AND message_id IS NULL
        AND agent_id IS NULL AND launch_number IS NULL AND task_id IS NULL AND work_repository_id IS NULL AND goal_id IS NULL)
      OR (kind IN ('model-token-requested', 'model-token-issued', 'model-token-failed')
        AND model_effect_id IS NOT NULL AND probe_id IS NULL AND message_id IS NULL
        AND agent_id IS NULL AND launch_number IS NULL AND task_id IS NULL AND work_repository_id IS NULL AND goal_id IS NULL)
      OR (kind IN ('message-send-requested', 'message-sent', 'message-acknowledged')
        AND message_id IS NOT NULL AND probe_id IS NULL AND model_effect_id IS NULL
        AND agent_id IS NOT NULL AND launch_number IS NOT NULL AND task_id IS NULL AND work_repository_id IS NULL AND goal_id IS NULL)
    ),
    CHECK ((error IS NOT NULL) = (kind IN ('model-token-failed', 'checkout-failed', 'task-launch-failed',
      'branch-push-failed', 'branch-delivery-failed', 'pull-request-failed')))
  ) STRICT;
  INSERT INTO next_events (sequence, agent_id, task_id, work_repository_id, goal_id, launch_number, kind, at,
    probe_id, model_effect_id, message_id, error)
    SELECT e.sequence, e.agent_id, CASE WHEN w.id IS NULL AND g.id IS NULL THEN e.task_id END,
      w.id, g.id, e.launch_number, e.kind, e.at, e.probe_id, e.model_effect_id, e.message_id, e.error
    FROM events e LEFT JOIN work_repositories w ON w.task_id = e.task_id AND e.kind IN (
      'branch-pushed', 'branch-push-failed', 'branch-delivery-failed', 'pull-request-delivered', 'pull-request-failed',
      'forge-gate-waiting', 'forge-gate-pending', 'forge-gate-passed', 'forge-gate-failed', 'forge-gate-waived',
      'pull-request-ready', 'pull-request-drafted')
    LEFT JOIN goals g ON g.task_id = e.task_id AND e.kind IN (
      'goal-ready', 'goal-accepted', 'agent-block-closed', 'agent-retired', 'workspace-kept', 'workspace-removed');
  DROP TABLE events;
  ALTER TABLE next_events RENAME TO events;

  CREATE TABLE next_goals (
    id TEXT PRIMARY KEY NOT NULL,
    task_id TEXT UNIQUE REFERENCES tasks(id),
    title TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'ready', 'accepted'))
  ) STRICT;
  INSERT INTO next_goals (rowid, id, task_id, title, state) SELECT rowid, id, task_id, title, state FROM goals;
  DROP TABLE goals;
  ALTER TABLE next_goals RENAME TO goals;
  PRAGMA user_version = 30;
`;
