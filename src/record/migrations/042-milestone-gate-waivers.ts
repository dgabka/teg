export const milestoneGateWaivers = `
  CREATE TABLE milestone_gate_waivers (
    operation_id TEXT NOT NULL,
    position INTEGER NOT NULL,
    heads TEXT NOT NULL,
    gate TEXT NOT NULL,
    author TEXT NOT NULL CHECK (author = 'user'),
    at INTEGER NOT NULL,
    PRIMARY KEY (operation_id, position, heads, gate),
    FOREIGN KEY (operation_id, position) REFERENCES milestones(operation_id, position)
  ) STRICT;
  PRAGMA user_version = 42;
`;
