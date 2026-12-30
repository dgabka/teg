export const ciReviewCycleStops = `
  ALTER TABLE milestones RENAME COLUMN review_cycle_stop TO previous_stop;
  ALTER TABLE milestones ADD COLUMN review_cycle_stop TEXT CHECK (review_cycle_stop IN ('failed-round', 'open-tasks', 'failed-ci'));
  UPDATE milestones SET review_cycle_stop = previous_stop WHERE previous_stop IS NOT NULL;
  ALTER TABLE milestones DROP COLUMN previous_stop;
  PRAGMA user_version = 45;
`;
