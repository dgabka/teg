export const interruptedAttempts = `
  ALTER TABLE attempts RENAME COLUMN failure_reason TO old_reason;
  ALTER TABLE attempts ADD COLUMN failure_reason TEXT CHECK (failure_reason IS NULL OR (
    outcome IS 'failed' AND reported IS NULL AND failure_reason IN ('stopped-without-report', 'run-error', 'context-full', 'kernel-restart')
  ));
  UPDATE attempts SET failure_reason = old_reason WHERE old_reason IS NOT NULL;
  ALTER TABLE attempts DROP COLUMN old_reason;

  PRAGMA user_version = 46;
`;
