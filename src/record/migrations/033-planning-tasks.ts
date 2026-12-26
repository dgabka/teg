export const planningTasks = `
  ALTER TABLE agents ADD COLUMN operation_id TEXT REFERENCES operations(id);
  ALTER TABLE tasks ADD COLUMN operation_id TEXT REFERENCES operations(id);
  ALTER TABLE tasks ADD COLUMN work_repository_id INTEGER REFERENCES work_repositories(id);
  ALTER TABLE tasks ADD COLUMN planning INTEGER NOT NULL DEFAULT 0
    CHECK (planning = 0 OR (planning = 1 AND operation_id IS NOT NULL));
  CREATE UNIQUE INDEX operation_planning_task ON tasks(operation_id) WHERE planning = 1;
  PRAGMA user_version = 33;
`;
