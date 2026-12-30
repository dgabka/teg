export const closedPullRequests = `
  ALTER TABLE pull_request_effects ADD COLUMN closed INTEGER NOT NULL DEFAULT 0 CHECK (closed IN (0, 1));
  PRAGMA user_version = 44;
`;
