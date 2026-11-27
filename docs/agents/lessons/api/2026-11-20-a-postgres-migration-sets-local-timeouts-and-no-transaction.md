# A Postgres migration sets its timeouts with SET LOCAL and opens no transaction

- Lesson: Start each file in `apps/api/src/data-access/postgres/migrations` with `SET LOCAL lock_timeout = '...';` and `SET LOCAL statement_timeout = '...';`, write no `BEGIN` or `COMMIT`, and treat an index on a table that already exists as blocked until the runner has a mode without a transaction: it needs `CONCURRENTLY`, which cannot run in the one transaction the runner wraps each file in.
- Why: `npm run lint:postgres-migrations` refuses a lock taken with no timeouts and a file that opens its own transaction. `SET LOCAL` ends with the runner's transaction, while a plain `SET` would stay on the connection, and Squawk does not count `set_config(..., true)`. Squawk also passes a `CONCURRENTLY` file of one statement (it assumes such a file runs alone), which the runner would then fail to apply.
- Source: #6408 (Part 4)
