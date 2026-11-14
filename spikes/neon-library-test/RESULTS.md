# Results

## Local PostgreSQL 18 (14 Nov 2026)

Run with `npm run test:local` on a developer Mac. 24 of 24 pass.

Server: PostgreSQL 18.7 (Homebrew). Node v26.12.0.

| Case | pg 8.23.1 | kysely 0.29.9 | drizzle 0.45.4 |
| --- | --- | --- | --- |
| The isolation level asked for is the level in force | pass | pass | pass |
| A locked row makes a second transaction wait, and it then sees the write | pass | pass | pass |
| Two serializable transactions that conflict: one fails with 40001, and a retry of the whole function succeeds | pass (serialization failures seen: 1) | pass (serialization failures seen: 1) | pass (serialization failures seen: 1) |
| An amount with 6 decimals and 20 digits comes back as the same text, and a sum of 10,000 is exact | pass | pass | pass |
| A timestamp keeps its milliseconds | pass (raw SQL returns: a Date) | pass (raw SQL returns: a Date) | pass (raw SQL returns: text (string)) |
| No statement outside a transaction changes session state | pass | pass | pass |
| Which statement styles work | pass (plain: works; parameterised: works; named prepared: works; SQL-level PREPARE: works) | pass (plain: works; parameterised: works; named prepared: not offered for raw SQL; SQL-level PREPARE: works) | pass (plain: works; parameterised: works; named prepared: not offered for raw SQL; SQL-level PREPARE: refused (08P01)) |
| The connection opens with channel binding | pass (mechanism: SCRAM-SHA-256-PLUS) | pass (mechanism: SCRAM-SHA-256-PLUS) | pass (mechanism: SCRAM-SHA-256-PLUS) |

With `NEON_LIBRARY_TEST_NO_RETRY=1` the conflict case fails for all three with SQLSTATE 40001, and the other 21 pass. So the case does depend on the retry of the whole function.

## What differs between the libraries

Every library passes every case. The differences are in how:

- **Where the SQLSTATE is.** `pg` and Kysely give the driver's error unchanged, with the code on `error.code`. Drizzle wraps it: the code is on `error.cause.code`. A retry helper written for one does not see a 40001 from the other.
- **What a timestamp comes back as with raw SQL.** `pg` and Kysely return a `Date`. Drizzle switches the driver's parsing off for date and time types (`node_modules/drizzle-orm/node-postgres/session.js`) and returns the server's text; its typed columns do the conversion when a schema is declared. The milliseconds are kept either way.
- **Who writes the transaction.** With `pg` alone, each transaction is hand-written: take a client, `BEGIN` at the level, `COMMIT`, `ROLLBACK` on any failure, release. Kysely and Drizzle take the isolation level as an argument and do the rest.
- **Named prepared statements.** `pg` has them for raw SQL. Kysely and Drizzle do not offer one for raw SQL; this suite did not test Drizzle's prepared queries, which need a declared schema.
- **Channel binding.** `pg` has no "require" setting. With `enableChannelBinding: true` it uses SCRAM-SHA-256-PLUS when the server offers it, and falls back without an error when it does not. The suite reads the mechanism that was used and fails if it is not the PLUS one. Neon's `channel_binding=require` in the connection string is not read by `pg`. Kysely and Drizzle sit on the same `pg` pool, so this is the same for all three.

## Neon `preview`, pooled and direct endpoints

Not run yet. It waits for the #3663 reset; see README.md. The pooled endpoint is PgBouncer in transaction mode, so the rows to watch are "Which statement styles work" (named and SQL-level prepared statements) and "No statement outside a transaction changes session state".

## D6, for the #6306 list once the Neon columns are in

**D6: which library does the data-access layer use? Recommended: Kysely on `pg`.** Reply "D6: Kysely", "D6: pg" or "D6: Drizzle".

| Option | What it costs | Decided by |
| --- | --- | --- |
| Kysely on `pg` (recommended) | One more dependency, at a 0.x version. | It passes every case, gives the driver's error unchanged (40001 on `error.code`, as the retry rule expects), returns a `Date` for a timestamp, and takes the isolation level as an argument, so no transaction is hand-written. |
| `pg` alone | No extra dependency. Every transaction site writes its own `BEGIN`, `COMMIT`, `ROLLBACK` and release, about 58 opening sites today (#6347). | It passes every case; the cost is the hand-written transactions. |
| Drizzle on `pg` | One more dependency, at a 0.x version. The retry helper must read `error.cause.code`, and raw SQL returns timestamps as text. | It passes every case; the two differences above are what count against it. |

The recommendation rests on the local run only. If the Neon run shows a difference between the libraries, this line changes before it goes on the list.
