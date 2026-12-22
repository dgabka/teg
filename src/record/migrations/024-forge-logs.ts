export const forgeLogs = `
  CREATE TABLE forge_failures (
    id TEXT PRIMARY KEY,
    attempt_id TEXT NOT NULL REFERENCES attempts(id),
    request TEXT NOT NULL,
    tails TEXT
  ) STRICT;
  CREATE INDEX forge_failures_attempt ON forge_failures(attempt_id);
  ALTER TABLE messages ADD COLUMN forge_files TEXT;
  PRAGMA user_version = 24;
`;
