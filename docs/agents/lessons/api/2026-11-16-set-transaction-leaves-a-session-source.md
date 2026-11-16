# SET TRANSACTION leaves a session source; SET LOCAL does not

- Lesson: On PostgreSQL 18, `SET TRANSACTION ISOLATION LEVEL` inside a transaction leaves `pg_settings.transaction_isolation` with source `session` after COMMIT, even though the value is back to read committed. `SET LOCAL TRANSACTION ISOLATION LEVEL` does not. Prisma's `isolationLevel` option sends `SET TRANSACTION`, so a Prisma transaction that must not leave session state sets the level with `SET LOCAL` and does not pass `isolationLevel`.
- Why: The library test on the direct endpoint and on local PostgreSQL failed the session-state case for that reason. The pooled endpoint hid it. The transaction adapter is meant for the pooled endpoint and still has to pass the check on the local server.
- Source: #6408 Part 3a
