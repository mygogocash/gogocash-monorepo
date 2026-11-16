# Postgres tests on the Neon preview branch (#6589)

Read this before you run the Postgres specs of the API against a hosted
server, or when a ticket asks for that run (Part 3 of #6589).

## What this is

The Postgres specs run on a throwaway server on this Mac by default. Set
`POSTGRES_TEST_URL` and they run on the server that string names instead. The
helper is `apps/api/src/test-support/local-postgres.ts`. It never prints
anything about the server: not the host, not the port, not the user, not the
database name. Every error from the server is replaced by a short one that
holds a fixed sentence, the error code and the constraint name.

The specs are:

- `app-chrome.port.contract.postgres.spec.ts` (11 tests)
- `app-chrome.parity.spec.ts` (needs a local real MongoDB as well)
- `app-chrome.recorded.postgres.spec.ts` (needs a local real MongoDB as well)
- `app-chrome.postgres.server-facts.spec.ts` (runs only with the variable set)

All paths are under `apps/api/src/app-chrome/`.

## Who does what

- The founder gives the connection string of the Neon `preview` branch through
  the secret channel, saved as a file outside the repository. Never the
  `production` branch.
- The founder gives two strings: the pooled endpoint and the direct endpoint.
  They are two runs. Keep them in two files.
- An agent runs the specs. The agent reads the string from the file inside the
  one command that needs it. The agent never echoes it, never pastes it into
  chat and never puts it in a file of the repository.

## The command

`SECRET_FILE` is the path of the file that holds the string. The path appears
in the command. The value does not.

Contract spec and server facts, from the repository root:

```sh
POSTGRES_TEST_URL="$(cat "$SECRET_FILE")" npm test -w gogocash-api -- \
  src/app-chrome/app-chrome.port.contract.postgres.spec.ts \
  src/app-chrome/app-chrome.postgres.server-facts.spec.ts
```

Parity and recorded specs, which also start a local MongoDB:

```sh
POSTGRES_TEST_URL="$(cat "$SECRET_FILE")" \
MONGO_TEST_CACHE_DIR="$PWD/.cache/mongodb" \
npm run test:mongo -w gogocash-api -- \
  src/app-chrome/app-chrome.parity.spec.ts \
  src/app-chrome/app-chrome.recorded.postgres.spec.ts
```

Run both commands once with the pooled file and once with the direct file.
Do not turn on shell tracing (`set -x`). Do not run `env` or `printenv`.

## What the run creates and drops

- Each spec file makes schemas with random names and creates its tables only
  inside them. Nothing is created in `public`. No role, no extension and no
  database is created.
- The only statements outside those schemas read server settings, such as
  `SHOW server_version_num` and `pg_database`.
- The helper drops its schemas in `afterAll`, also after a failure, and on
  SIGINT, SIGTERM and SIGHUP.

## What it prints

- Jest prints PASS, FAIL or SKIPPED with counts. A skipped spec prints why.
- The facts spec prints a block that is safe to paste into a pull request:
  major version, encoding, collation or ICU locale, whether the default
  collation is deterministic, the default transaction isolation, whether the
  connection uses TLS, and whether the endpoint looks like a transaction-mode
  pooler. It also states that keys differing only by case, or only by Unicode
  normal form, are distinct under the unique constraint on that server.
- The pooler line is a heuristic. Six clients ask for their backend process
  number. Fewer backends than clients means a pooler. The numbers are not
  printed.
- On a pooled endpoint, the TLS line describes the pooler's connection to the
  database, not yours.

## If a run is interrupted

A killed process cannot drop its schemas. They start with this prefix:

```
app_chrome_test_
```

A name looks like `app_chrome_test_<8 hex characters>_<label>`. A person with
the founder's go runs this to list them:

```sql
SELECT nspname FROM pg_namespace WHERE nspname LIKE 'app\_chrome\_test\_%';
```

and this for each name, one statement at a time:

```sql
DROP SCHEMA IF EXISTS "app_chrome_test_<8 hex characters>_<label>" CASCADE;
```

Drop only names that start with the prefix. Do not touch any other schema.

## Rules

- Only synthetic data. The specs write made-up markets, slots and
  destinations. Never copy real rows into the test database.
- The `preview` branch only.
- If a failure message ever holds a host, a user or a database name, stop,
  do not paste the output anywhere, and tell the founder. Treat the string as
  exposed.
