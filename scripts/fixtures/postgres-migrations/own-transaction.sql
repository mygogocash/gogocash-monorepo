-- Refused: the runner already runs each file in one transaction, so a file
-- must not open or end one of its own.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
BEGIN;
CREATE TABLE member_notes (id bigint PRIMARY KEY, body text NOT NULL);
COMMIT;
