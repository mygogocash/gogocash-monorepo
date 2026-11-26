-- Refused: an ACCESS EXCLUSIVE lock taken with no lock_timeout. While it
-- waits behind a long query, every later query on the table queues behind it.
ALTER TABLE members ADD COLUMN nickname text;
