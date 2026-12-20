export const reportJournal = `
  ALTER TABLE agents ADD COLUMN role_kind TEXT NOT NULL DEFAULT 'specialist'
    CHECK (role_kind IN ('chief', 'director', 'specialist'));

  ALTER TABLE tasks RENAME COLUMN state TO previous_state;
  ALTER TABLE tasks ADD COLUMN state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'done', 'failed'));
  UPDATE tasks SET state = previous_state;
  ALTER TABLE tasks DROP COLUMN previous_state;

  ALTER TABLE attempts RENAME COLUMN outcome TO previous_outcome;
  ALTER TABLE attempts ADD COLUMN outcome TEXT CHECK (outcome IN ('done', 'failed', 'blocked', 'missing-commit', 'not-descendant'));
  UPDATE attempts SET outcome = previous_outcome;
  ALTER TABLE attempts DROP COLUMN previous_outcome;

  CREATE TABLE applied_reports (
    agent_id TEXT NOT NULL REFERENCES agents(id),
    sequence INTEGER NOT NULL CHECK (sequence > 0),
    report TEXT NOT NULL,
    PRIMARY KEY (agent_id, sequence)
  ) STRICT;
`;
