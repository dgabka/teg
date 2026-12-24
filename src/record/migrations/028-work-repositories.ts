export const workRepositories = `
  -- Chief's Task is the work itself for now, with at most one repository.
  CREATE TABLE work_repositories (
    task_id TEXT PRIMARY KEY NOT NULL REFERENCES tasks(id),
    repository TEXT,
    source TEXT NOT NULL,
    checkout TEXT,
    base_branch TEXT,
    start_commit TEXT,
    result_commit TEXT,
    delivery_kind TEXT NOT NULL CHECK (delivery_kind IN ('local', 'github')),
    CHECK (checkout IS NULL OR repository IS NOT NULL),
    CHECK ((start_commit IS NULL) = (result_commit IS NULL))
  ) STRICT;
  INSERT INTO work_repositories (task_id, repository, source, checkout, base_branch, start_commit, result_commit, delivery_kind)
    SELECT t.id, COALESCE(json_extract(t.checkout, '$.repository'), g.repository), t.source,
      json_remove(t.checkout, '$.repository'), t.base_branch, t.start_commit, t.result_commit, t.delivery_kind
    FROM tasks t LEFT JOIN goals g ON g.task_id = t.id WHERE t.source IS NOT NULL;

  CREATE TABLE tasks_without_repository (
    id TEXT PRIMARY KEY NOT NULL,
    role TEXT NOT NULL,
    instructions TEXT NOT NULL,
    attempt_id TEXT REFERENCES attempts(id),
    state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'ready', 'assigned', 'done', 'failed'))
  ) STRICT;
  INSERT INTO tasks_without_repository (rowid, id, role, instructions, attempt_id, state)
    SELECT rowid, id, role, instructions, attempt_id, state FROM tasks;
  DROP TABLE tasks;
  ALTER TABLE tasks_without_repository RENAME TO tasks;
  PRAGMA user_version = 28;
`;
