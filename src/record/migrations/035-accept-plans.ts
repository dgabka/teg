export const acceptPlans = `
  CREATE TABLE next_operations (
    id TEXT PRIMARY KEY NOT NULL,
    goal_id TEXT NOT NULL UNIQUE REFERENCES goals(id),
    director_id TEXT NOT NULL UNIQUE REFERENCES agents(id),
    state TEXT NOT NULL DEFAULT 'planning' CHECK (state IN ('planning', 'running')),
    definition TEXT NOT NULL,
    instructions TEXT NOT NULL,
    non_applicable_gates TEXT NOT NULL,
    accepted_plan_version INTEGER,
    FOREIGN KEY (id, accepted_plan_version) REFERENCES plans(operation_id, version),
    CHECK ((state = 'running') = (accepted_plan_version IS NOT NULL))
  ) STRICT;
  INSERT INTO next_operations SELECT *, NULL FROM operations;
  DROP TABLE operations;
  ALTER TABLE next_operations RENAME TO operations;

  CREATE TABLE milestones (
    operation_id TEXT NOT NULL REFERENCES operations(id),
    position INTEGER NOT NULL CHECK (position >= 1),
    name TEXT NOT NULL,
    PRIMARY KEY (operation_id, position)
  ) STRICT;
  ALTER TABLE tasks ADD COLUMN milestone_position INTEGER;
  ALTER TABLE tasks ADD COLUMN plan_key TEXT;
  ALTER TABLE tasks ADD COLUMN plan_dependencies TEXT CHECK (
    (plan_key IS NULL AND milestone_position IS NULL AND plan_dependencies IS NULL) OR
    (plan_key IS NOT NULL AND milestone_position IS NOT NULL AND plan_dependencies IS NOT NULL AND operation_id IS NOT NULL AND planning = 0)
  );
  CREATE UNIQUE INDEX operation_plan_task_key ON tasks(operation_id, plan_key) WHERE plan_key IS NOT NULL;
  PRAGMA user_version = 35;
`;
