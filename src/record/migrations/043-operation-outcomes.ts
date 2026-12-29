export const operationOutcomes = `
  CREATE TABLE operation_outcomes (
    operation_id TEXT PRIMARY KEY NOT NULL REFERENCES operations(id),
    summary TEXT NOT NULL,
    at INTEGER NOT NULL
  ) STRICT;
  PRAGMA user_version = 43;
`;
