export const rexSessionLabel = `
ALTER TABLE effects RENAME COLUMN session_id TO session_label;
UPDATE effects SET session_label = 'teg' WHERE block_id IS NULL;
PRAGMA user_version = 8;
`;
