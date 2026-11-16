# Postgres library test

Stage 0 of the Neon move (#6341, plan on #2137). The same transaction cases run through four candidate libraries, so call D6 (which library the data-access layer uses) is made on evidence. Results are in [RESULTS.md](RESULTS.md).

This folder is not part of the product. It has its own `package.json` and lockfile, sits outside the root workspaces, and nothing under `apps/` or `packages/` imports it.

## Candidates

`pg` 8.23.1 on its own, Kysely 0.29.9 on `pg`, and Drizzle 0.45.4 on `pg`. Versions are pinned exactly. Prisma was left out at first (the Plan on #6341 records that on 14 Nov 2026 its latest release on npm was a release candidate, 8.0.0-rc.33). It was added on 16 Nov 2026 as a fourth candidate, Prisma 7.10.1 on `@prisma/adapter-pg`, in two variants (raw SQL and the model client); see the last section of RESULTS.md.

## Run it on a local PostgreSQL 18

```sh
cd spikes/neon-library-test
npm ci --ignore-scripts
npm run test:local   # runs `prisma generate` first
```

`test:local` starts a throwaway PostgreSQL 18 on localhost with TLS and password sign-in, runs the suite, and deletes the server and its folder, also on a failure or a kill. It needs `initdb`, `postgres` and `openssl`. The server runs with `fsync=off`, on localhost only, with no socket file: it is for this test and nothing else. `PG18_BIN` names the folder with the PostgreSQL 18 binaries; the default is Homebrew's `postgresql@18`.

To show that the conflict case depends on the retry: `NEON_LIBRARY_TEST_NO_RETRY=1 npm run test:local`. That case then fails for every library.

## Run it on another server

The suite reads two variables:

- `NEON_LIBRARY_TEST_URL`: the connection string.
- `NEON_LIBRARY_TEST_CONFIRM_HOST`: the host name in that string, typed again. The suite refuses to start when the two do not match, so a string pasted by mistake (another project, another endpoint) is stopped before any statement runs.

Put the connection string in the variable through a secret channel, never on a command line, in the shell history or in a file in this repo. In a shell, read it without an echo and export it: `read -rs NEON_LIBRARY_TEST_URL && export NEON_LIBRARY_TEST_URL`, then set the host the same way or by typing it, then run `npm test`. The string must not carry a `host` or `hostaddr` parameter: the suite refuses it, because the driver would connect to that host instead of the one compared.

The role in the connection string needs the CREATE privilege on the database. Without it the suite stops before any case with `could not create the schema (42501)`, and every cell of the table reads "not run".

What the suite prints: never the user or the password. A failure is reported as the error's class, its SQLSTATE and its message, with the host, the user and the password of the connection string replaced by `[redacted]`, so a driver error that names the host does not reach the output. The host check compares the host and does not print it.

What the suite writes: one schema of its own, named `neon_library_test_` plus twelve random characters, with one table per library inside it. It drops that schema at the end. It never drops or changes anything it did not create. If a run is killed, the schema is left behind: look for schemas whose name starts with `neon_library_test_` and drop them.

For the Neon project `gogocash` the rules in `knowledge/platform/neon.md` apply: the `preview` branch only, never `production`, synthetic data only, and the connection string comes from Fronk through the secret channel. The suite cannot tell which branch an endpoint belongs to: the host check is what stands between a wrong string and a write, so type the `preview` endpoint's host from the Neon console, not from the string you were given. Run it once on the pooled endpoint and once on the direct endpoint. This was done on 15 Nov 2026 and is recorded in RESULTS.md. Note that run's limit: the host check was filled from the string, not typed by a person.

## Files

- `cases.mjs`: the cases, written once against a small adapter shape.
- `adapters/`: one adapter per library.
- `prisma/schema.prisma`: the model behind the Prisma model variant. `prisma-native.test.mjs` runs the cases that have a model form.
- `run.test.mjs`: runs every case on every adapter and prints the result table.
- `local-postgres.mjs`: the throwaway local server.
