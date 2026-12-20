export const taskStates = `
  ALTER TABLE tasks RENAME COLUMN state TO previous_state;
  ALTER TABLE tasks ADD COLUMN state TEXT NOT NULL DEFAULT 'pending'
    CHECK (state IN ('pending', 'ready', 'assigned', 'done', 'failed'));
  UPDATE tasks SET state = CASE
    WHEN previous_state <> 'open' THEN previous_state
    WHEN attempt_id IS NOT NULL THEN 'assigned'
    WHEN source IS NULL OR checkout IS NOT NULL THEN 'ready'
    ELSE 'pending'
  END;
  ALTER TABLE tasks DROP COLUMN previous_state;
  PRAGMA user_version = 11;
`;
