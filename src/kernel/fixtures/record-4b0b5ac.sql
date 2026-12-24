-- Record written by the kernel at 4b0b5ac. Restore with foreign keys disabled.
PRAGMA user_version = 27;
BEGIN TRANSACTION;
CREATE TABLE agents (
    id TEXT PRIMARY KEY NOT NULL,
    role TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('starting', 'idle')),
    launch_number INTEGER NOT NULL CHECK (launch_number > 0),
    conversation_id TEXT NOT NULL UNIQUE,
    launch_spec TEXT NOT NULL,
    block_id TEXT
  , provider TEXT NOT NULL DEFAULT 'openai-codex'
    CHECK (provider IN ('openai-codex', 'github-copilot')), model_expires INTEGER, role_kind TEXT NOT NULL DEFAULT 'specialist'
    CHECK (role_kind IN ('chief', 'director', 'specialist'))) STRICT;
INSERT INTO "agents" VALUES('00000000-0000-4000-8000-000000000002','lead','idle',1,'00000000-0000-4000-8000-000000000003','{"agentDir":"/agents/00000000-0000-4000-8000-000000000003","confinement":{"env":{"HOME":"/agents/00000000-0000-4000-8000-000000000003","TMPDIR":"/agents/00000000-0000-4000-8000-000000000003"},"hidden":["/home/fixture","/agents"],"readOnly":[],"writable":["/agents/00000000-0000-4000-8000-000000000003"],"writeProtected":[],"localSockets":false}}','block:00000000-0000-4000-8000-000000000002','openai-codex',3600042,'chief');
INSERT INTO "agents" VALUES('00000000-0000-4000-8000-000000000012','engineer','idle',1,'00000000-0000-4000-8000-000000000013','{"agentDir":"/agents/00000000-0000-4000-8000-000000000013","confinement":{"env":{"HOME":"/agents/00000000-0000-4000-8000-000000000013","TMPDIR":"/agents/00000000-0000-4000-8000-000000000013"},"hidden":["/home/fixture","/agents"],"readOnly":["/source/revision"],"writable":["/agents/00000000-0000-4000-8000-000000000013","/workspaces/origin/revision/00000000-0000-4000-8000-000000000012","/checkouts/revision.git"],"writeProtected":["/checkouts/revision.git/config","/checkouts/revision.git/hooks","/checkouts/revision.git/identities"],"localSockets":false},"workspace":{"path":"/workspaces/origin/revision/00000000-0000-4000-8000-000000000012","gitDir":"/checkouts/revision.git"}}','block:00000000-0000-4000-8000-000000000012','openai-codex',3600042,'specialist');
INSERT INTO "agents" VALUES('00000000-0000-4000-8000-000000000025','engineer','idle',1,'00000000-0000-4000-8000-000000000026','{"agentDir":"/agents/00000000-0000-4000-8000-000000000026","confinement":{"env":{"HOME":"/agents/00000000-0000-4000-8000-000000000026","TMPDIR":"/agents/00000000-0000-4000-8000-000000000026"},"hidden":["/home/fixture","/agents"],"readOnly":["/source/copy"],"writable":["/agents/00000000-0000-4000-8000-000000000026","/workspaces/origin/copy/00000000-0000-4000-8000-000000000025","/checkouts/copy.git"],"writeProtected":["/checkouts/copy.git/config","/checkouts/copy.git/hooks","/checkouts/copy.git/identities"],"localSockets":false},"workspace":{"path":"/workspaces/origin/copy/00000000-0000-4000-8000-000000000025","gitDir":"/checkouts/copy.git"}}','block:00000000-0000-4000-8000-000000000025','openai-codex',3600042,'specialist');
INSERT INTO "agents" VALUES('00000000-0000-4000-8000-000000000036','engineer','starting',1,'00000000-0000-4000-8000-000000000037','{"agentDir":"/agents/00000000-0000-4000-8000-000000000037","confinement":{"env":{"HOME":"/agents/00000000-0000-4000-8000-000000000037","TMPDIR":"/agents/00000000-0000-4000-8000-000000000037"},"hidden":["/home/fixture","/agents"],"readOnly":["/source/workspace"],"writable":["/agents/00000000-0000-4000-8000-000000000037","/workspaces/origin/workspace/00000000-0000-4000-8000-000000000036","/checkouts/workspace.git"],"writeProtected":["/checkouts/workspace.git/config","/checkouts/workspace.git/hooks","/checkouts/workspace.git/identities"],"localSockets":false},"workspace":{"path":"/workspaces/origin/workspace/00000000-0000-4000-8000-000000000036","gitDir":"/checkouts/workspace.git"}}',NULL,'openai-codex',NULL,'specialist');
CREATE TABLE applied_reports (
    agent_id TEXT NOT NULL REFERENCES agents(id),
    sequence INTEGER NOT NULL CHECK (sequence > 0),
    report TEXT NOT NULL, goal_id TEXT REFERENCES goals(id),
    PRIMARY KEY (agent_id, sequence)
  ) STRICT;
INSERT INTO "applied_reports" VALUES('00000000-0000-4000-8000-000000000002',1,'{"version":1,"kind":"send-back-task","sequence":1,"taskId":"00000000-0000-4000-8000-000000000010","instructions":"Revise the file"}',NULL);
CREATE TABLE attempts (
    id TEXT PRIMARY KEY NOT NULL,
    task_id TEXT NOT NULL REFERENCES tasks(id),
    agent_id TEXT NOT NULL REFERENCES agents(id)
  , reported TEXT, outcome TEXT CHECK (outcome IN ('done', 'failed', 'blocked', 'missing-commit', 'not-descendant',
    'invalid-commit-metadata', 'invalid-commit-identity', 'invalid-commit-message'))) STRICT;
INSERT INTO "attempts" VALUES('00000000-0000-4000-8000-000000000015','00000000-0000-4000-8000-000000000010','00000000-0000-4000-8000-000000000012','{"result":"done","commit":"2222222222222222222222222222222222222222","summary":"Updated file"}','done');
INSERT INTO "attempts" VALUES('00000000-0000-4000-8000-000000000028','00000000-0000-4000-8000-000000000023','00000000-0000-4000-8000-000000000025','{"result":"done","commit":"2222222222222222222222222222222222222222","summary":"Updated file"}',NULL);
INSERT INTO "attempts" VALUES('00000000-0000-4000-8000-000000000039','00000000-0000-4000-8000-000000000034','00000000-0000-4000-8000-000000000036',NULL,NULL);
CREATE TABLE effects (
    id TEXT PRIMARY KEY NOT NULL,
    kind TEXT NOT NULL CHECK (kind = 'create-block'),
    agent_id TEXT NOT NULL REFERENCES agents(id),
    launch_number INTEGER NOT NULL,
    session_label TEXT NOT NULL,
    block_id TEXT,
    UNIQUE (agent_id, launch_number)
  ) STRICT;
INSERT INTO "effects" VALUES('00000000-0000-4000-8000-000000000004','create-block','00000000-0000-4000-8000-000000000002',1,'teg','block:00000000-0000-4000-8000-000000000002');
INSERT INTO "effects" VALUES('00000000-0000-4000-8000-000000000017','create-block','00000000-0000-4000-8000-000000000012',1,'teg','block:00000000-0000-4000-8000-000000000012');
INSERT INTO "effects" VALUES('00000000-0000-4000-8000-000000000030','create-block','00000000-0000-4000-8000-000000000025',1,'teg','block:00000000-0000-4000-8000-000000000025');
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
INSERT INTO "events" VALUES(1,NULL,NULL,NULL,'00000000-0000-4000-8000-000000000001',NULL,NULL,NULL,'sandbox-probe-requested',42);
INSERT INTO "events" VALUES(2,NULL,NULL,NULL,'00000000-0000-4000-8000-000000000001',NULL,NULL,NULL,'sandbox-probe-finished',42);
INSERT INTO "events" VALUES(3,'00000000-0000-4000-8000-000000000002',NULL,1,NULL,NULL,NULL,NULL,'agent-launch',42);
INSERT INTO "events" VALUES(4,NULL,NULL,NULL,NULL,'00000000-0000-4000-8000-000000000004',NULL,NULL,'model-token-requested',42);
INSERT INTO "events" VALUES(5,NULL,NULL,NULL,NULL,'00000000-0000-4000-8000-000000000004',NULL,NULL,'model-token-issued',42);
INSERT INTO "events" VALUES(6,'00000000-0000-4000-8000-000000000002',NULL,1,NULL,NULL,NULL,NULL,'block-created',42);
INSERT INTO "events" VALUES(7,'00000000-0000-4000-8000-000000000002',NULL,1,NULL,NULL,NULL,NULL,'agent-idle',42);
INSERT INTO "events" VALUES(8,NULL,'00000000-0000-4000-8000-000000000006',NULL,NULL,NULL,NULL,NULL,'goal-created',42);
INSERT INTO "events" VALUES(9,NULL,'00000000-0000-4000-8000-000000000006',NULL,NULL,NULL,NULL,NULL,'task-created',42);
INSERT INTO "events" VALUES(10,NULL,'00000000-0000-4000-8000-000000000006',NULL,NULL,NULL,NULL,'missing-start-commit','checkout-failed',42);
INSERT INTO "events" VALUES(11,NULL,'00000000-0000-4000-8000-000000000010',NULL,NULL,NULL,NULL,NULL,'goal-created',42);
INSERT INTO "events" VALUES(12,NULL,'00000000-0000-4000-8000-000000000010',NULL,NULL,NULL,NULL,NULL,'task-created',42);
INSERT INTO "events" VALUES(13,NULL,'00000000-0000-4000-8000-000000000010',NULL,NULL,NULL,NULL,NULL,'checkout-fetched',42);
INSERT INTO "events" VALUES(14,'00000000-0000-4000-8000-000000000012',NULL,1,NULL,NULL,NULL,NULL,'agent-launch',42);
INSERT INTO "events" VALUES(15,'00000000-0000-4000-8000-000000000012','00000000-0000-4000-8000-000000000010',NULL,NULL,NULL,NULL,NULL,'workspace-requested',42);
INSERT INTO "events" VALUES(16,'00000000-0000-4000-8000-000000000012','00000000-0000-4000-8000-000000000010',NULL,NULL,NULL,NULL,NULL,'task-assigned',42);
INSERT INTO "events" VALUES(17,'00000000-0000-4000-8000-000000000012','00000000-0000-4000-8000-000000000010',NULL,NULL,NULL,NULL,NULL,'workspace-created',42);
INSERT INTO "events" VALUES(18,NULL,NULL,NULL,NULL,'00000000-0000-4000-8000-000000000017',NULL,NULL,'model-token-requested',42);
INSERT INTO "events" VALUES(19,NULL,NULL,NULL,NULL,'00000000-0000-4000-8000-000000000017',NULL,NULL,'model-token-issued',42);
INSERT INTO "events" VALUES(20,'00000000-0000-4000-8000-000000000012',NULL,1,NULL,NULL,NULL,NULL,'block-created',42);
INSERT INTO "events" VALUES(21,'00000000-0000-4000-8000-000000000012',NULL,1,NULL,NULL,NULL,NULL,'agent-working',42);
INSERT INTO "events" VALUES(22,'00000000-0000-4000-8000-000000000012',NULL,1,NULL,NULL,'00000000-0000-4000-8000-000000000016',NULL,'message-sent',42);
INSERT INTO "events" VALUES(23,'00000000-0000-4000-8000-000000000012',NULL,1,NULL,NULL,'00000000-0000-4000-8000-000000000016',NULL,'message-acknowledged',42);
INSERT INTO "events" VALUES(24,'00000000-0000-4000-8000-000000000012','00000000-0000-4000-8000-000000000010',NULL,NULL,NULL,NULL,NULL,'outcome-reported',42);
INSERT INTO "events" VALUES(25,'00000000-0000-4000-8000-000000000012','00000000-0000-4000-8000-000000000010',NULL,NULL,NULL,NULL,NULL,'outcome-accepted',42);
INSERT INTO "events" VALUES(26,NULL,'00000000-0000-4000-8000-000000000010',NULL,NULL,NULL,NULL,NULL,'goal-ready',42);
INSERT INTO "events" VALUES(27,'00000000-0000-4000-8000-000000000012','00000000-0000-4000-8000-000000000010',NULL,NULL,NULL,NULL,NULL,'task-sent-back',42);
INSERT INTO "events" VALUES(28,NULL,'00000000-0000-4000-8000-000000000023',NULL,NULL,NULL,NULL,NULL,'goal-created',42);
INSERT INTO "events" VALUES(29,NULL,'00000000-0000-4000-8000-000000000023',NULL,NULL,NULL,NULL,NULL,'task-created',42);
INSERT INTO "events" VALUES(30,NULL,'00000000-0000-4000-8000-000000000023',NULL,NULL,NULL,NULL,NULL,'checkout-fetched',42);
INSERT INTO "events" VALUES(31,'00000000-0000-4000-8000-000000000025',NULL,1,NULL,NULL,NULL,NULL,'agent-launch',42);
INSERT INTO "events" VALUES(32,'00000000-0000-4000-8000-000000000025','00000000-0000-4000-8000-000000000023',NULL,NULL,NULL,NULL,NULL,'workspace-requested',42);
INSERT INTO "events" VALUES(33,'00000000-0000-4000-8000-000000000025','00000000-0000-4000-8000-000000000023',NULL,NULL,NULL,NULL,NULL,'task-assigned',42);
INSERT INTO "events" VALUES(34,'00000000-0000-4000-8000-000000000025','00000000-0000-4000-8000-000000000023',NULL,NULL,NULL,NULL,NULL,'workspace-created',42);
INSERT INTO "events" VALUES(35,NULL,NULL,NULL,NULL,'00000000-0000-4000-8000-000000000030',NULL,NULL,'model-token-requested',42);
INSERT INTO "events" VALUES(36,NULL,NULL,NULL,NULL,'00000000-0000-4000-8000-000000000030',NULL,NULL,'model-token-issued',42);
INSERT INTO "events" VALUES(37,'00000000-0000-4000-8000-000000000025',NULL,1,NULL,NULL,NULL,NULL,'block-created',42);
INSERT INTO "events" VALUES(38,'00000000-0000-4000-8000-000000000025',NULL,1,NULL,NULL,NULL,NULL,'agent-working',42);
INSERT INTO "events" VALUES(39,'00000000-0000-4000-8000-000000000025',NULL,1,NULL,NULL,'00000000-0000-4000-8000-000000000029',NULL,'message-sent',42);
INSERT INTO "events" VALUES(40,'00000000-0000-4000-8000-000000000025',NULL,1,NULL,NULL,'00000000-0000-4000-8000-000000000029',NULL,'message-acknowledged',42);
INSERT INTO "events" VALUES(41,'00000000-0000-4000-8000-000000000025','00000000-0000-4000-8000-000000000023',NULL,NULL,NULL,NULL,NULL,'outcome-reported',42);
INSERT INTO "events" VALUES(42,NULL,'00000000-0000-4000-8000-000000000034',NULL,NULL,NULL,NULL,NULL,'goal-created',42);
INSERT INTO "events" VALUES(43,NULL,'00000000-0000-4000-8000-000000000034',NULL,NULL,NULL,NULL,NULL,'task-created',42);
INSERT INTO "events" VALUES(44,NULL,'00000000-0000-4000-8000-000000000034',NULL,NULL,NULL,NULL,NULL,'checkout-fetched',42);
INSERT INTO "events" VALUES(45,'00000000-0000-4000-8000-000000000036',NULL,1,NULL,NULL,NULL,NULL,'agent-launch',42);
INSERT INTO "events" VALUES(46,'00000000-0000-4000-8000-000000000036','00000000-0000-4000-8000-000000000034',NULL,NULL,NULL,NULL,NULL,'workspace-requested',42);
INSERT INTO "events" VALUES(47,'00000000-0000-4000-8000-000000000036','00000000-0000-4000-8000-000000000034',NULL,NULL,NULL,NULL,NULL,'task-assigned',42);
INSERT INTO "events" VALUES(48,NULL,'00000000-0000-4000-8000-000000000042',NULL,NULL,NULL,NULL,NULL,'goal-created',42);
INSERT INTO "events" VALUES(49,NULL,'00000000-0000-4000-8000-000000000042',NULL,NULL,NULL,NULL,NULL,'task-created',42);
INSERT INTO "events" VALUES(50,NULL,'00000000-0000-4000-8000-000000000045',NULL,NULL,NULL,NULL,NULL,'goal-created',42);
INSERT INTO "events" VALUES(51,NULL,'00000000-0000-4000-8000-000000000045',NULL,NULL,NULL,NULL,NULL,'task-created',42);
CREATE TABLE forge_failures (
    id TEXT PRIMARY KEY,
    attempt_id TEXT NOT NULL REFERENCES attempts(id),
    request TEXT NOT NULL,
    tails TEXT
  ) STRICT;
CREATE TABLE git_effects (
    id TEXT PRIMARY KEY NOT NULL,
    task_id TEXT NOT NULL REFERENCES tasks(id),
    agent_id TEXT REFERENCES agents(id),
    repository TEXT,
    request TEXT NOT NULL,
    result TEXT, retry_at INTEGER, error TEXT,
    UNIQUE (agent_id, repository),
    CHECK ((agent_id IS NULL) = (repository IS NULL))
  ) STRICT;
INSERT INTO "git_effects" VALUES('00000000-0000-4000-8000-000000000007','00000000-0000-4000-8000-000000000006',NULL,NULL,'{"kind":"fetch-checkout","id":"00000000-0000-4000-8000-000000000007","taskId":"00000000-0000-4000-8000-000000000006","source":"/source/failed","repository":"/origin/failed"}','{"error":"missing-start-commit"}',NULL,NULL);
INSERT INTO "git_effects" VALUES('00000000-0000-4000-8000-000000000011','00000000-0000-4000-8000-000000000010',NULL,NULL,'{"kind":"fetch-checkout","id":"00000000-0000-4000-8000-000000000011","taskId":"00000000-0000-4000-8000-000000000010","source":"/source/revision","repository":"/origin/revision"}','{"repository":"/origin/revision","gitDir":"/checkouts/revision.git","userCheckout":"/source/revision","baseBranch":"main","startCommit":"1111111111111111111111111111111111111111","identity":{"name":"Fixture User","email":"fixture@example.invalid"}}',NULL,NULL);
INSERT INTO "git_effects" VALUES('00000000-0000-4000-8000-000000000014','00000000-0000-4000-8000-000000000010','00000000-0000-4000-8000-000000000012','/origin/revision','{"kind":"create-workspace","id":"00000000-0000-4000-8000-000000000014","taskId":"00000000-0000-4000-8000-000000000010","agentId":"00000000-0000-4000-8000-000000000012","repository":"/origin/revision","commit":"1111111111111111111111111111111111111111","path":"/workspaces/origin/revision/00000000-0000-4000-8000-000000000012","gitDir":"/checkouts/revision.git","branch":"teg/00000000-0000-4000-8000-000000000010/00000000-0000-4000-8000-000000000012","launchNumber":1,"identity":{"name":"Fixture User","email":"fixture@example.invalid"}}','{"path":"/workspaces/origin/revision/00000000-0000-4000-8000-000000000012","branch":"teg/00000000-0000-4000-8000-000000000010/00000000-0000-4000-8000-000000000012","gitDir":"/checkouts/revision.git"}',NULL,NULL);
INSERT INTO "git_effects" VALUES('00000000-0000-4000-8000-000000000018','00000000-0000-4000-8000-000000000010',NULL,NULL,'{"kind":"copy-commit","id":"00000000-0000-4000-8000-000000000018","taskId":"00000000-0000-4000-8000-000000000010","attemptId":"00000000-0000-4000-8000-000000000015","repository":"/origin/revision","gitDir":"/checkouts/revision.git","commit":"2222222222222222222222222222222222222222","base":"1111111111111111111111111111111111111111"}','{"status":"accepted"}',NULL,NULL);
INSERT INTO "git_effects" VALUES('00000000-0000-4000-8000-000000000020','00000000-0000-4000-8000-000000000010',NULL,NULL,'{"kind":"deliver-branch","id":"00000000-0000-4000-8000-000000000020","taskId":"00000000-0000-4000-8000-000000000010","repository":"/origin/revision","gitDir":"/checkouts/revision.git","branch":"revision","commit":"2222222222222222222222222222222222222222"}','{"branch":"revision","gitDir":"/checkouts/revision.git","commit":"2222222222222222222222222222222222222222"}',NULL,NULL);
INSERT INTO "git_effects" VALUES('00000000-0000-4000-8000-000000000024','00000000-0000-4000-8000-000000000023',NULL,NULL,'{"kind":"fetch-checkout","id":"00000000-0000-4000-8000-000000000024","taskId":"00000000-0000-4000-8000-000000000023","source":"/source/copy","repository":"/origin/copy"}','{"repository":"/origin/copy","gitDir":"/checkouts/copy.git","userCheckout":"/source/copy","baseBranch":"main","startCommit":"1111111111111111111111111111111111111111","identity":{"name":"Fixture User","email":"fixture@example.invalid"}}',NULL,NULL);
INSERT INTO "git_effects" VALUES('00000000-0000-4000-8000-000000000027','00000000-0000-4000-8000-000000000023','00000000-0000-4000-8000-000000000025','/origin/copy','{"kind":"create-workspace","id":"00000000-0000-4000-8000-000000000027","taskId":"00000000-0000-4000-8000-000000000023","agentId":"00000000-0000-4000-8000-000000000025","repository":"/origin/copy","commit":"1111111111111111111111111111111111111111","path":"/workspaces/origin/copy/00000000-0000-4000-8000-000000000025","gitDir":"/checkouts/copy.git","branch":"teg/00000000-0000-4000-8000-000000000023/00000000-0000-4000-8000-000000000025","launchNumber":1,"identity":{"name":"Fixture User","email":"fixture@example.invalid"}}','{"path":"/workspaces/origin/copy/00000000-0000-4000-8000-000000000025","branch":"teg/00000000-0000-4000-8000-000000000023/00000000-0000-4000-8000-000000000025","gitDir":"/checkouts/copy.git"}',NULL,NULL);
INSERT INTO "git_effects" VALUES('00000000-0000-4000-8000-000000000031','00000000-0000-4000-8000-000000000023',NULL,NULL,'{"kind":"copy-commit","id":"00000000-0000-4000-8000-000000000031","taskId":"00000000-0000-4000-8000-000000000023","attemptId":"00000000-0000-4000-8000-000000000028","repository":"/origin/copy","gitDir":"/checkouts/copy.git","commit":"2222222222222222222222222222222222222222","base":"1111111111111111111111111111111111111111"}',NULL,NULL,NULL);
INSERT INTO "git_effects" VALUES('00000000-0000-4000-8000-000000000035','00000000-0000-4000-8000-000000000034',NULL,NULL,'{"kind":"fetch-checkout","id":"00000000-0000-4000-8000-000000000035","taskId":"00000000-0000-4000-8000-000000000034","source":"/source/workspace","repository":"/origin/workspace"}','{"repository":"/origin/workspace","gitDir":"/checkouts/workspace.git","userCheckout":"/source/workspace","baseBranch":"main","startCommit":"1111111111111111111111111111111111111111","identity":{"name":"Fixture User","email":"fixture@example.invalid"}}',NULL,NULL);
INSERT INTO "git_effects" VALUES('00000000-0000-4000-8000-000000000038','00000000-0000-4000-8000-000000000034','00000000-0000-4000-8000-000000000036','/origin/workspace','{"kind":"create-workspace","id":"00000000-0000-4000-8000-000000000038","taskId":"00000000-0000-4000-8000-000000000034","agentId":"00000000-0000-4000-8000-000000000036","repository":"/origin/workspace","commit":"1111111111111111111111111111111111111111","path":"/workspaces/origin/workspace/00000000-0000-4000-8000-000000000036","gitDir":"/checkouts/workspace.git","branch":"teg/00000000-0000-4000-8000-000000000034/00000000-0000-4000-8000-000000000036","launchNumber":1,"identity":{"name":"Fixture User","email":"fixture@example.invalid"}}',NULL,NULL,NULL);
INSERT INTO "git_effects" VALUES('00000000-0000-4000-8000-000000000043','00000000-0000-4000-8000-000000000042',NULL,NULL,'{"kind":"fetch-checkout","id":"00000000-0000-4000-8000-000000000043","taskId":"00000000-0000-4000-8000-000000000042","source":"/source/fetch","repository":"/origin/fetch"}',NULL,NULL,NULL);
CREATE TABLE "goals" (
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
INSERT INTO "goals" VALUES('00000000-0000-4000-8000-000000000005','00000000-0000-4000-8000-000000000006','Checkout failed','open','/origin/failed','failed',NULL);
INSERT INTO "goals" VALUES('00000000-0000-4000-8000-000000000009','00000000-0000-4000-8000-000000000010','Task sent back','open','/origin/revision','revision',NULL);
INSERT INTO "goals" VALUES('00000000-0000-4000-8000-000000000022','00000000-0000-4000-8000-000000000023','Commit to copy','open','/origin/copy','copy',NULL);
INSERT INTO "goals" VALUES('00000000-0000-4000-8000-000000000033','00000000-0000-4000-8000-000000000034','Workspace to create','open','/origin/workspace','workspace',NULL);
INSERT INTO "goals" VALUES('00000000-0000-4000-8000-000000000041','00000000-0000-4000-8000-000000000042','Checkout to fetch','open','/origin/fetch','fetch',NULL);
INSERT INTO "goals" VALUES('00000000-0000-4000-8000-000000000044','00000000-0000-4000-8000-000000000045','Task without a repository','open',NULL,NULL,NULL);
CREATE TABLE "messages" (
    id TEXT PRIMARY KEY NOT NULL,
    agent_id TEXT REFERENCES agents(id),
    message TEXT NOT NULL,
    requested INTEGER NOT NULL DEFAULT 1 CHECK (requested IN (0, 1)),
    sent_at INTEGER,
    acknowledged_at INTEGER,
    cancelled_at INTEGER, forge_files TEXT,
    CHECK (agent_id IS NOT NULL OR json_extract(message, '$.kind') IS 'notice')
  ) STRICT;
INSERT INTO "messages" VALUES('00000000-0000-4000-8000-000000000008','00000000-0000-4000-8000-000000000002','{"version":1,"kind":"notice","id":"00000000-0000-4000-8000-000000000008","goalId":"00000000-0000-4000-8000-000000000005","taskId":"00000000-0000-4000-8000-000000000006","text":"Task failed before starting: missing-start-commit."}',1,NULL,NULL,NULL,NULL);
INSERT INTO "messages" VALUES('00000000-0000-4000-8000-000000000016','00000000-0000-4000-8000-000000000012','{"version":1,"kind":"task-message","id":"00000000-0000-4000-8000-000000000016","taskId":"00000000-0000-4000-8000-000000000010","attemptId":"00000000-0000-4000-8000-000000000015","workspace":"/workspaces/origin/revision/00000000-0000-4000-8000-000000000012","instructions":"Task sent back\n\nYour commits are intended for publication. Do not mention Teg or any Goal, Task, attempt, or Agent ID in commit messages."}',0,42,42,NULL,NULL);
INSERT INTO "messages" VALUES('00000000-0000-4000-8000-000000000019','00000000-0000-4000-8000-000000000002','{"version":1,"kind":"notice","id":"00000000-0000-4000-8000-000000000019","goalId":"00000000-0000-4000-8000-000000000009","taskId":"00000000-0000-4000-8000-000000000010","text":"Attempt reported done with commit 2222222222222222222222222222222222222222."}',1,NULL,NULL,NULL,NULL);
INSERT INTO "messages" VALUES('00000000-0000-4000-8000-000000000021','00000000-0000-4000-8000-000000000002','{"version":1,"kind":"notice","id":"00000000-0000-4000-8000-000000000021","goalId":"00000000-0000-4000-8000-000000000009","taskId":"00000000-0000-4000-8000-000000000010","text":"Goal ready; branch revision in /checkouts/revision.git."}',1,NULL,NULL,NULL,NULL);
INSERT INTO "messages" VALUES('00000000-0000-4000-8000-000000000029','00000000-0000-4000-8000-000000000025','{"version":1,"kind":"task-message","id":"00000000-0000-4000-8000-000000000029","taskId":"00000000-0000-4000-8000-000000000023","attemptId":"00000000-0000-4000-8000-000000000028","workspace":"/workspaces/origin/copy/00000000-0000-4000-8000-000000000025","instructions":"Commit to copy\n\nYour commits are intended for publication. Do not mention Teg or any Goal, Task, attempt, or Agent ID in commit messages."}',0,42,42,NULL,NULL);
INSERT INTO "messages" VALUES('00000000-0000-4000-8000-000000000032','00000000-0000-4000-8000-000000000002','{"version":1,"kind":"notice","id":"00000000-0000-4000-8000-000000000032","goalId":"00000000-0000-4000-8000-000000000022","taskId":"00000000-0000-4000-8000-000000000023","text":"Attempt reported done with commit 2222222222222222222222222222222222222222."}',1,NULL,NULL,NULL,NULL);
INSERT INTO "messages" VALUES('00000000-0000-4000-8000-000000000040','00000000-0000-4000-8000-000000000036','{"version":1,"kind":"task-message","id":"00000000-0000-4000-8000-000000000040","taskId":"00000000-0000-4000-8000-000000000034","attemptId":"00000000-0000-4000-8000-000000000039","workspace":"/workspaces/origin/workspace/00000000-0000-4000-8000-000000000036","instructions":"Workspace to create\n\nYour commits are intended for publication. Do not mention Teg or any Goal, Task, attempt, or Agent ID in commit messages."}',1,NULL,NULL,NULL,NULL);
CREATE TABLE model_effects (
    id TEXT PRIMARY KEY NOT NULL,
    provider TEXT NOT NULL CHECK (provider IN ('openai-codex', 'github-copilot')),
    targets TEXT NOT NULL,
    block_effect_id TEXT UNIQUE REFERENCES effects(id),
    result TEXT
  ) STRICT;
INSERT INTO "model_effects" VALUES('00000000-0000-4000-8000-000000000004','openai-codex','[{"agentId":"00000000-0000-4000-8000-000000000002","launchNumber":1}]','00000000-0000-4000-8000-000000000004','{"expires":3600042}');
INSERT INTO "model_effects" VALUES('00000000-0000-4000-8000-000000000017','openai-codex','[{"agentId":"00000000-0000-4000-8000-000000000012","launchNumber":1}]','00000000-0000-4000-8000-000000000017','{"expires":3600042}');
INSERT INTO "model_effects" VALUES('00000000-0000-4000-8000-000000000030','openai-codex','[{"agentId":"00000000-0000-4000-8000-000000000025","launchNumber":1}]','00000000-0000-4000-8000-000000000030','{"expires":3600042}');
CREATE TABLE pull_request_effects (
    id TEXT PRIMARY KEY REFERENCES git_effects(id),
    task_id TEXT NOT NULL REFERENCES tasks(id),
    request TEXT NOT NULL,
    result TEXT,
    retry_at INTEGER,
    error TEXT
  , stage TEXT CHECK (stage IN (
    'waiting', 'mark-ready', 'ready', 'return-to-draft', 'draft')), delivered_at INTEGER, ci TEXT, rerun TEXT) STRICT;
CREATE TABLE retirements (
    agent_id TEXT PRIMARY KEY NOT NULL REFERENCES agents(id),
    task_id TEXT NOT NULL REFERENCES tasks(id),
    block_closed INTEGER NOT NULL DEFAULT 0 CHECK (block_closed IN (0, 1)),
    finished INTEGER NOT NULL DEFAULT 0 CHECK (finished IN (0, 1)),
    CHECK (finished <= block_closed)
  ) STRICT;
CREATE TABLE sandbox_probes (
    id TEXT PRIMARY KEY NOT NULL,
    result TEXT
  ) STRICT;
INSERT INTO "sandbox_probes" VALUES('00000000-0000-4000-8000-000000000001','{"runtimeVersion":"0.0.84","failures":[]}');
CREATE TABLE "tasks" (
    id TEXT PRIMARY KEY NOT NULL,
    role TEXT NOT NULL,
    source TEXT,
    instructions TEXT NOT NULL,
    start_commit TEXT,
    result_commit TEXT,
    checkout TEXT,
    attempt_id TEXT REFERENCES attempts(id),
    state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'ready', 'assigned', 'done', 'failed')),
    base_branch TEXT, delivery_kind TEXT CHECK (delivery_kind IN ('local', 'github')),
    CHECK ((start_commit IS NULL) = (result_commit IS NULL)),
    CHECK (source IS NOT NULL OR start_commit IS NULL),
    CHECK (state IN ('pending', 'failed') OR source IS NULL OR start_commit IS NOT NULL)
  ) STRICT;
INSERT INTO "tasks" VALUES('00000000-0000-4000-8000-000000000006','engineer','/source/failed','Checkout failed','1111111111111111111111111111111111111111','1111111111111111111111111111111111111111',NULL,NULL,'failed',NULL,'local');
INSERT INTO "tasks" VALUES('00000000-0000-4000-8000-000000000010','engineer','/source/revision','Revise the file','1111111111111111111111111111111111111111','2222222222222222222222222222222222222222','{"repository":"/origin/revision","gitDir":"/checkouts/revision.git","userCheckout":"/source/revision","identity":{"name":"Fixture User","email":"fixture@example.invalid"}}','00000000-0000-4000-8000-000000000015','ready','main','local');
INSERT INTO "tasks" VALUES('00000000-0000-4000-8000-000000000023','engineer','/source/copy','Commit to copy','1111111111111111111111111111111111111111','1111111111111111111111111111111111111111','{"repository":"/origin/copy","gitDir":"/checkouts/copy.git","userCheckout":"/source/copy","identity":{"name":"Fixture User","email":"fixture@example.invalid"}}','00000000-0000-4000-8000-000000000028','assigned','main','local');
INSERT INTO "tasks" VALUES('00000000-0000-4000-8000-000000000034','engineer','/source/workspace','Workspace to create','1111111111111111111111111111111111111111','1111111111111111111111111111111111111111','{"repository":"/origin/workspace","gitDir":"/checkouts/workspace.git","userCheckout":"/source/workspace","identity":{"name":"Fixture User","email":"fixture@example.invalid"}}','00000000-0000-4000-8000-000000000039','assigned','main','local');
INSERT INTO "tasks" VALUES('00000000-0000-4000-8000-000000000042','engineer','/source/fetch','Checkout to fetch',NULL,NULL,NULL,NULL,'pending',NULL,'local');
INSERT INTO "tasks" VALUES('00000000-0000-4000-8000-000000000045','engineer',NULL,'Task without a repository',NULL,NULL,NULL,NULL,'ready',NULL,NULL);
CREATE UNIQUE INDEX reserved_goal_branches ON goals (repository, branch) WHERE state <> 'accepted';
CREATE INDEX task_pushes ON git_effects (task_id) WHERE json_extract(request, '$.kind') = 'push-branch';
CREATE INDEX task_pull_requests ON pull_request_effects (task_id);
CREATE INDEX forge_failures_attempt ON forge_failures(attempt_id);
COMMIT;
