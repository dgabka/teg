export const reviewCycleLimits = `
  ALTER TABLE milestones ADD COLUMN review_cycle_stop TEXT CHECK (review_cycle_stop IN ('failed-round', 'open-tasks'));
  CREATE TABLE review_cycle_raises (
    operation_id TEXT NOT NULL,
    position INTEGER NOT NULL,
    previous_limit INTEGER NOT NULL,
    new_limit INTEGER NOT NULL CHECK (new_limit > previous_limit),
    author TEXT NOT NULL CHECK (author = 'user'),
    at INTEGER NOT NULL,
    commits TEXT NOT NULL,
    PRIMARY KEY (operation_id, new_limit),
    FOREIGN KEY (operation_id, position) REFERENCES milestones(operation_id, position)
  ) STRICT;
  PRAGMA user_version = 41;
`;
