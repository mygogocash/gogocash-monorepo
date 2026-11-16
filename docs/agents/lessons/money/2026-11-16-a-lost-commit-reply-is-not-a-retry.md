# A lost COMMIT reply is not a retry

- Lesson: A test that kills the PostgreSQL backend before COMMIT proves a known failure: nothing was committed. The money case is a COMMIT that already left the client. Pause the socket, send COMMIT, destroy the socket, and assert that `run` rejects, `fn` ran once, and the row exists once. Run that assertion on a plain `pg.Pool`. A ledger insert with no unique key is the case that shows a second run.
- Why: On #6621 a mutant that retried a connection error with no SQLSTATE passed every existing test. On a plain pool that error is `Connection terminated unexpectedly`, and the mutant wrote one ledger amount ten times. The helper's redacted error can hide that message.
- Source: #6621 review round 1 (`apps/api/src/data-access/postgres/transaction.postgres.adapter.ts`)
