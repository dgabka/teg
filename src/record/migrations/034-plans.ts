export const plans = `
  CREATE TABLE plans (
    operation_id TEXT NOT NULL REFERENCES operations(id),
    version INTEGER NOT NULL CHECK (version >= 1),
    attempt_id TEXT NOT NULL UNIQUE REFERENCES attempts(id),
    plan TEXT NOT NULL,
    PRIMARY KEY (operation_id, version)
  );
  PRAGMA user_version = 34;
`;
