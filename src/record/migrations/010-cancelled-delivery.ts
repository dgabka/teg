export const cancelledDelivery = `
  ALTER TABLE messages ADD COLUMN cancelled_at INTEGER;
  PRAGMA user_version = 10;
`;
