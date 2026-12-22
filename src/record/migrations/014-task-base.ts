export const taskBase = `
  CREATE TABLE tasks_with_base (
    id TEXT PRIMARY KEY NOT NULL,
    role TEXT NOT NULL,
    source TEXT,
    instructions TEXT NOT NULL,
    start_commit TEXT,
    result_commit TEXT,
    checkout TEXT,
    attempt_id TEXT REFERENCES attempts(id),
    state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'ready', 'assigned', 'done', 'failed')),
    base_branch TEXT,
    CHECK ((start_commit IS NULL) = (result_commit IS NULL)),
    CHECK (source IS NOT NULL OR start_commit IS NULL),
    CHECK (state IN ('pending', 'failed') OR source IS NULL OR start_commit IS NOT NULL)
  ) STRICT;
  INSERT INTO tasks_with_base (rowid, id, role, source, instructions, start_commit, result_commit, checkout, attempt_id, state)
    SELECT rowid, id, role, source, instructions, start_commit, result_commit, checkout, attempt_id, state FROM tasks;
  DROP TABLE tasks;
  ALTER TABLE tasks_with_base RENAME TO tasks;
  PRAGMA user_version = 14;
`;
