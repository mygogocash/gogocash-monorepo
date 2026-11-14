# Results

## Local PostgreSQL 18 (14 Nov 2026)

Run with `npm run test:local` on a developer Mac. 24 of 24 pass. The API's image runs Node 26.5.1 (`apps/api/Dockerfile:9`); this run used Node 26.12.0.

Server: PostgreSQL 18.7 (Homebrew). Node v26.12.0.

| Case | pg 8.23.1 | kysely 0.29.9 | drizzle 0.45.4 |
| --- | --- | --- | --- |
| The isolation level asked for is the level in force | pass | pass | pass |
| A locked row makes a second transaction wait, and it then sees the write | pass | pass | pass |
| Two serializable transactions that conflict: one fails with 40001, and a retry of the whole function succeeds | pass (serialization failures seen: 1; SQLSTATE found on: error.code) | pass (serialization failures seen: 1; SQLSTATE found on: error.code) | pass (serialization failures seen: 1; SQLSTATE found on: error.cause.code) |
| An amount with 6 decimals and 20 digits comes back as the same text, and a sum of 10,000 is exact | pass | pass | pass |
| A timestamp keeps its milliseconds | pass (raw SQL returns: a Date) | pass (raw SQL returns: a Date) | pass (raw SQL returns: text (string)) |
| No statement outside a transaction changes session state | pass | pass | pass |
| Which statement styles work | pass (plain: works; parameterised: works; named prepared: works; SQL-level PREPARE: works) | pass (plain: works; parameterised: works; named prepared: not used by this adapter; SQL-level PREPARE: works) | pass (plain: works; parameterised: works; named prepared: not used by this adapter; SQL-level PREPARE: works) |
| The connection opens with channel binding | pass (mechanism: SCRAM-SHA-256-PLUS) | pass (mechanism: SCRAM-SHA-256-PLUS) | pass (mechanism: SCRAM-SHA-256-PLUS) |

With `NEON_LIBRARY_TEST_NO_RETRY=1` the conflict case fails for all three with SQLSTATE 40001, and the other 21 pass. So the case does depend on the retry of the whole function.

## What differs between the libraries

Every library passes every case, so no case decides between them by passing or failing. The differences are in the notes the cases record, and in the adapters:

- **Where the SQLSTATE is** (the note on the conflict case). `pg` and Kysely give the driver's error unchanged, with the code on `error.code`. Drizzle wraps it: the code is on `error.cause.code`. A retry helper written for one does not see a 40001 from the other.
- **What a timestamp comes back as with raw SQL** (the note on the timestamp case). `pg` and Kysely return a `Date`. Drizzle switches the driver's parsing off for date and time types (`node_modules/drizzle-orm/node-postgres/session.js`, lines 24 to 54) and returns the server's text; its typed columns do the conversion when a schema is declared. The milliseconds are kept either way.
- **Who writes the transaction** (the adapters). With `pg` alone the transaction is hand-written: `adapters/pg.mjs` needs about 20 lines for one client, `BEGIN` at the level, `COMMIT`, `ROLLBACK`, and a release that destroys a client whose rollback failed. That helper is written once and shared, so the cost is one helper to get right and to keep right, not one per site. Kysely and Drizzle take the isolation level as an argument.
- **Named prepared statements.** The `pg` adapter uses one. The Kysely and Drizzle adapters do not: this suite sends raw SQL, and it did not look for a named-statement API for raw SQL in either, nor test Drizzle's prepared queries, which need a declared schema.
- **Channel binding** (the same for all three, because they share one `pg` pool). `pg` has no "require" setting. With `enableChannelBinding: true` it uses SCRAM-SHA-256-PLUS when the server offers it, and falls back without an error when it does not (`node_modules/pg/lib/crypto/sasl.js`, lines 36 to 40). The suite reads the mechanism a fresh connection used and fails if it is not the PLUS one. `pg` and `pg-connection-string` do not read a `channel_binding` parameter.

An earlier run of this suite showed Drizzle refusing SQL-level `PREPARE`. That was a fault in this suite's Drizzle adapter (it bound a value to a statement that takes none), not a limit of Drizzle. It is fixed, and all three now pass that style.

## What this suite does not weigh

- Both Kysely and Drizzle are 0.x versions, where a minor release may break an API. Their release pace and maintenance were not checked.
- The suite sends raw SQL through every library. It does not exercise Kysely's query builder or Drizzle's schema and typed columns, which are most of what each one offers.
- Speed (#6340).

## Neon `preview`, pooled and direct endpoints

Not run yet. It waits for the #3663 reset; see README.md. Neon documents its pooled endpoint as PgBouncer in transaction mode (the Plan on #6341), so the rows to watch are "Which statement styles work" and "No statement outside a transaction changes session state".

## D6, for the #6306 list once the Neon columns are in

**D6: which library does the data-access layer use? Recommended: Kysely on `pg`.** Reply "D6: Kysely", "D6: pg" or "D6: Drizzle".

| Option | What it costs | What the evidence says |
| --- | --- | --- |
| Kysely on `pg` (recommended) | One more dependency, at a 0.x version. | Passes every case. The driver's error arrives unchanged (40001 on `error.code`), a timestamp is a `Date`, and the isolation level is an argument. |
| `pg` alone | No extra dependency. One shared transaction helper that we own, and every query written as SQL text. | Passes every case. Nothing in this suite counts against it except the helper we would maintain. |
| Drizzle on `pg` | One more dependency, at a 0.x version. The retry helper must read `error.cause.code`; raw SQL returns timestamps as text. | Passes every case. Those two differences are what count against it for a layer that is mostly hand-written SQL. |

How firm this is: the suite shows all three are safe for transactions, and it gives two concrete reasons against Drizzle. Between Kysely and `pg` alone it gives only a small reason (no hand-kept transaction helper), so that choice is mostly a judgement about a typed query builder against one fewer dependency. The recommendation follows the Plan's default (D6 on #2137). It rests on the local run only; if the Neon run shows a difference, this line changes before it goes on the list.
