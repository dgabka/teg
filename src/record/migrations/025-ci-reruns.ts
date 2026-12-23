export const ciReruns = `
  ALTER TABLE pull_request_effects ADD COLUMN rerun TEXT;
  PRAGMA user_version = 25;
`;
