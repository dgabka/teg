export const commitPolicy = `
  ALTER TABLE attempts RENAME COLUMN outcome TO previous_outcome;
  ALTER TABLE attempts ADD COLUMN outcome TEXT CHECK (outcome IN ('done', 'failed', 'blocked', 'missing-commit', 'not-descendant',
    'invalid-commit-metadata', 'invalid-commit-identity', 'invalid-commit-message'));
  UPDATE attempts SET outcome = previous_outcome;
  ALTER TABLE attempts DROP COLUMN previous_outcome;
  PRAGMA user_version = 19;
`;
