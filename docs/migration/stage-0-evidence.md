# Neon move, Stage 0 evidence

## S0.2a Network round trip from the API to Neon (#6339)

Not run yet. This section is filled by a second PR after the production run (p50, p95 and maximum per host and per container, the date, the region from S0.1 and the verdict).

## S0.6 The Postgres library test (#6341)

Run on 14 Nov 2026 against a throwaway local PostgreSQL 18.7 (`spikes/neon-library-test`, `npm run test:local`). The Neon run on the `preview` pooled and direct endpoints is not done: it waits for the #3663 reset.

Candidates, pinned exactly: `pg` 8.23.1 alone, Kysely 0.29.9 on `pg`, Drizzle 0.45.4 on `pg`. All three pass all eight cases (24 of 24): the isolation level in force, a row lock that makes a second transaction wait, a serializable conflict that fails with 40001 and succeeds on a retry of the whole function, a 20-digit amount with 6 decimals returned as the same text and summed exactly over 10,000 rows, a timestamp with its milliseconds, no session state changed outside a transaction, the statement styles, and channel binding. With the retry switched off the conflict case fails for all three.

What differs, in full in [RESULTS.md](../../spikes/neon-library-test/RESULTS.md):

- Drizzle wraps the driver's error, so the SQLSTATE is on `error.cause.code`; `pg` and Kysely leave it on `error.code`.
- With raw SQL, Drizzle returns a timestamp as text; `pg` and Kysely return a `Date`.
- `pg` alone needs a transaction helper that we write and keep (about 20 lines in the spike).
- `pg` cannot require channel binding. It uses it when the server offers it; the suite checks the mechanism that was used. This is the same for all three, because the other two sit on the `pg` pool.

All three pass, so no case decides D6 by failing. The suite gives two concrete reasons against Drizzle and only a small one between Kysely and `pg` alone. D6 (which library): the recommendation on the local run is Kysely on `pg`, the Plan's default. The line goes on the #6306 list when the Neon columns are in, and changes first if that run shows a difference.

Not verified:

- Anything on Neon: the pooled endpoint (PgBouncer in transaction mode), the direct endpoint, and whether Neon offers the channel binding mechanism to `pg`.
- Speed. That is #6340.
- Drizzle's typed columns and prepared queries. The suite uses raw SQL through every library, so it compares the transaction and error behaviour, not the query builders.
