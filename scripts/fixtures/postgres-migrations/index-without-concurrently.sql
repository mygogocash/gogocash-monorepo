-- Refused: an index built on a table that already exists, without
-- CONCURRENTLY. CREATE INDEX holds a SHARE lock on the table until the build
-- ends, so every insert, update and delete on it waits.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
CREATE INDEX members_email_idx ON members (email);
