export const planExecution = `
  ALTER TABLE milestones ADD COLUMN state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'reached', 'passed'));
  PRAGMA user_version = 36;
`;
