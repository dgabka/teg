export const gateRepeats = `
  ALTER TABLE gate_rounds ADD COLUMN done_tasks INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE gate_rounds ADD COLUMN carried_passes TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE gate_rounds ADD COLUMN director_note TEXT;
  UPDATE gate_rounds SET done_tasks = (SELECT COUNT(*) FROM tasks t
    WHERE t.operation_id = gate_rounds.operation_id AND t.milestone_position = gate_rounds.position AND t.state = 'done');
  PRAGMA user_version = 39;
`;
