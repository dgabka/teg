export const reportGoal = `
  ALTER TABLE applied_reports ADD COLUMN goal_id TEXT REFERENCES goals(id);
  PRAGMA user_version = 16;
`;
