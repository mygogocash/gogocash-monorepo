# Postgres library test

Stage 0 of the Neon move (#6341, plan on #2137). The same transaction cases run through three candidate libraries, so call D6 (which library the data-access layer uses) is made on evidence. Results are in [RESULTS.md](RESULTS.md).

This folder is not part of the product. It has its own `package.json` and lockfile, sits outside the root workspaces, and nothing under `apps/` or `packages/` imports it.

## Candidates

`pg` 8.23.1 on its own, Kysely 0.29.9 on `pg`, and Drizzle 0.45.4 on `pg`. Versions are pinned exactly. Prisma is left out: the Plan on #6341 records that on 14 Nov 2026 its latest release on npm was a release candidate (8.0.0-rc.33).

## Run it on a local PostgreSQL 18

```sh
cd spikes/neon-library-test
npm ci --ignore-scripts
npm run test:local
```

`test:local` starts a throwaway PostgreSQL 18 on localhost with TLS and password sign-in, runs the suite, and deletes the server and its folder, also on a failure or a kill. It needs `initdb`, `postgres` and `openssl`. The server runs with `fsync=off`, on localhost only, with no socket file: it is for this test and nothing else. `PG18_BIN` names the folder with the PostgreSQL 18 binaries; the default is Homebrew's `postgresql@18`.

To show that the conflict case depends on the retry: `NEON_LIBRARY_TEST_NO_RETRY=1 npm run test:local`. That case then fails for every library.

## Run it on another server

The suite reads one variable, `NEON_LIBRARY_TEST_URL`, and prints no part of it. Put the connection string there through a secret channel, never on a command line or in a file in this repo, then run `npm test`.

For the Neon project `gogocash` the rules in `knowledge/platform/neon.md` apply: the `preview` branch only, and no connection string before the #3663 reset is posted as done. Run it once on the pooled endpoint and once on the direct endpoint, and add both columns to RESULTS.md.

The suite creates and drops three tables named `spike_pg`, `spike_kysely` and `spike_drizzle`. It writes nothing else.

## Files

- `cases.mjs`: the cases, written once against a small adapter shape.
- `adapters/`: one adapter per library.
- `run.test.mjs`: runs every case on every adapter and prints the result table.
- `local-postgres.mjs`: the throwaway local server.
