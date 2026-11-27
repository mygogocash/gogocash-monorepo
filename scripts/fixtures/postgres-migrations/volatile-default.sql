-- Refused: a column added with a volatile default. PostgreSQL computes the
-- default for every existing row, so it rewrites the whole table under an
-- ACCESS EXCLUSIVE lock, which blocks reads and writes until it ends.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
ALTER TABLE members ADD COLUMN invite_token uuid DEFAULT gen_random_uuid();
