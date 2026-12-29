export const verdictGates = `
  CREATE TABLE verdict_tasks (
    task_id TEXT PRIMARY KEY NOT NULL REFERENCES tasks(id),
    operation_id TEXT NOT NULL,
    position INTEGER NOT NULL,
    round INTEGER NOT NULL,
    gate TEXT NOT NULL,
    evidence TEXT,
    UNIQUE (operation_id, position, round, gate),
    FOREIGN KEY (operation_id, position, round) REFERENCES gate_rounds(operation_id, position, number)
  ) STRICT;
  PRAGMA user_version = 40;
`;
