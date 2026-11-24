# Postgres tests on the Neon preview branch (#6589)

Read this before you run the Postgres specs of the API against a hosted
server, or when a ticket asks for that run (Part 3 of #6589).

## What this is

The Postgres specs run on a throwaway PostgreSQL 19 on this Mac when
`POSTGRES_TEST_BIN` names its binaries (`npm run test:pg` sets it; without it
they skip). Set `POSTGRES_TEST_URL` and they run on the server that string
names instead. The helper is
`apps/api/src/test-support/local-postgres.ts`. It never prints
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
  the secret channel. Never the `production` branch.
- The founder gives two strings: the pooled endpoint and the direct endpoint.
  They are two runs. Keep them in two files.
- The founder (or the secret channel on the founder's behalf) creates each file
  outside the repository, with mode 600 (`chmod 600 "$SECRET_FILE"`), and
  checks the mode with `ls -l` before the run. A file that others can read is
  not used.
- An agent runs the specs. The agent reads the string from the file inside the
  one command that needs it. The agent never echoes it, never pastes it into
  chat and never puts it in a file of the repository.
- The person who created the files deletes them when the last run is done
  (`rm "$SECRET_FILE"`). The agent does not keep a copy.

## The connection string and TLS

The string must carry `sslmode=verify-full`. The helper refuses to run unless
`sslmode` is `require`, `verify-ca` or `verify-full`, and it refuses for no
`sslmode`, for `disable`, `allow`, `prefer` and `no-verify`. The reason: a
string without TLS would send the password in clear text. The helper never
prints the string, so the failure message names the rule only.

The string must not carry `uselibpqcompat` in any form. With that switch the
driver reads `sslmode=require` as "encrypt, but do not check the certificate".
The helper refuses a string that has it.

The string must name the host, the user, the password and the database itself. The driver
fills a missing one from `PGHOST`, `PGUSER`, `PGPASSWORD` or a `~/.pgpass`
file, which could point the run at another server. The helper refuses an
incomplete string. Run the command with those variables cleared as well:
put `env -u PGHOST -u PGPORT -u PGUSER -u PGPASSWORD -u PGDATABASE -u PGOPTIONS -u PGSSLMODE -u PGSSLNEGOTIATION -u PGAPPNAME -u PGCLIENT_ENCODING -u PGREPLICATION -u PGBINARY -u NODE_PG_FORCE_NATIVE -u NODE_TLS_REJECT_UNAUTHORIZED`
in front of it.

The helper also refuses to run against a named server while `PGOPTIONS`,
`PGREPLICATION`, `PGBINARY`, `PGCLIENT_ENCODING` or `PGSSLNEGOTIATION` is set
and not empty. The message names the variable, never its value; unset it. The
`env -u` command above clears them.

`NODE_TLS_REJECT_UNAUTHORIZED=0` turns off the certificate check for every TLS
connection Node makes, whatever `sslmode` says. The helper refuses to run
against a named server while it is set.

`pg` 8.23.1 (with `pg-connection-string` 2.14.1) treats `require` and
`verify-ca` like `verify-full`: it checks the server certificate and the host
name. It prints a one-time security warning for `require` and `verify-ca`. That
warning is fixed text and holds no part of the string. `verify-full` prints no
warning, so use it. The server's certificate must be signed by an authority
that Node already trusts. The helper does not take a CA file from the string.

The query of the string may carry only `sslmode` and `channel_binding`. The
helper refuses anything else, such as `options`, `statement_timeout`, `host`,
`ssl`, `sslrootcert` or `application_name`, and the message names the rule, not
the key. The reason: Node and the driver read a connection string in slightly
different ways, so an extra key could change where the run connects or whether
it uses TLS. `channel_binding=require` is allowed because Neon's own strings
carry it. The driver ignores it, and the helper turns channel binding on by
itself. The string must not hold a space or a bad percent escape either. The
helper also checks the string with the driver's own parser, and it connects
with the parsed host, port, user, password and database and with TLS forced on,
so nothing in the string can switch the certificate check off.

A string that is empty, is not a `postgres://` or `postgresql://` URL, or has
no TLS `sslmode` fails every Postgres spec at once. It does not fall back to
the throwaway server.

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

The variable is set for that one command only. The Jest workers inherit it, and
so does the child process of the MongoDB runner (`npm run test:mongo`). It does
not outlive the command. Never `export` it, and never put it in a shell
profile.

To see the SERVER FACTS block, run the facts spec with `--reporters=default
--silent=false` as well. Without them this repository's Jest run printed only
the totals when checked, and the block did not show.

A run whose output has no SERVER FACTS block did not reach the hosted server
and must not be reported as a pass. A skipped spec is not a pass either. An
empty variable makes the run fail, with the message `POSTGRES_TEST_URL is set
but empty`: check that the file exists and is not empty.

## What the run creates and drops

- Each spec file makes schemas with random names and creates its tables only
  inside them. Nothing is created in `public`. No role, no extension and no
  database is created.
- The statements outside those schemas read server settings, such as
  `SHOW server_version_num` and `pg_database`. Besides those, `CREATE SCHEMA`
  and `DROP SCHEMA ... CASCADE` run, only on the names of this run.
- The helper drops its schemas in `afterAll`, also after a failure, and on
  SIGINT, SIGTERM and SIGHUP.
- The clean-up stops waiting after about 20 seconds. If a lock holds a
  `DROP SCHEMA`, the helper closes its connections and fails with `clean-up did
not finish; see the runbook`. The message lists the schema names that may be
  left. They are random and hold nothing about the server. Drop them as shown
  below.

## What it prints

- Jest prints PASS, FAIL or SKIPPED with counts. A skipped spec prints why.
- The facts spec prints a block that is safe to paste into a pull request:
  major version, encoding, collation or ICU locale, whether the default
  collation is deterministic, the default transaction isolation, a fixed line saying what TLS the
  helper enforces from this machine, and whether the endpoint looks like a
  transaction-mode pooler. It also states that keys differing only by case, or only by Unicode
  normal form, are distinct under the unique constraint on that server.
- The pooler line is a heuristic. Six clients ask for their backend process
  number. Fewer backends than clients means a pooler. The numbers are not
  printed.
- The TLS line is fixed text, not a reading from the server: "TLS from this
  machine: required and certificate-checked by the test helper (the helper
  refuses any other connection)". The server's own view of a session
  (`pg_stat_ssl`) is not asked, because behind a managed provider's proxy it
  describes the proxy's link to the database, not yours.

## If the run says the server is too far away

The contract spec's time-limit test fails with `the server is too far away to
test the limit`, followed by the round trip allowance and the bound in
milliseconds. It means the round trips between this machine and the server take
so long that the allowance would let a limit three times too large pass, so the
test cannot tell a correct limit from a wrong one.

- Run the spec again from a machine nearer the server's region.
- Or do not treat the time-limit test as evidence of the limit in this run.
  Report it as not proven from here, with the other results as they are.
- Never raise the cap (`TOO_LARGE_FACTOR` in
  `apps/api/src/app-chrome/app-chrome.port.contract.ts`) or the allowance to
  make it pass. That removes the only thing the test checks.

## If a run is interrupted

A killed process cannot drop its schemas. They start with this prefix:

```
app_chrome_test_
```

A name looks like `app_chrome_test_<8 hex characters>_<label>`, where the label
is lowercase letters and digits. A person with the founder's go runs this to
list them:

```sql
SELECT nspname FROM pg_namespace
WHERE nspname ~ '^app_chrome_test_[0-9a-f]{8}_[a-z0-9]+$';
```

and this for each name, one statement at a time:

```sql
DROP SCHEMA IF EXISTS "app_chrome_test_<8 hex characters>_<label>" CASCADE;
```

Drop only names that the listing returned. Do not touch any other schema.

After every run, also after a clean one, run the listing again. It must return
zero rows. If it returns rows, drop them as above and run the listing once
more.

## Rules

- Only synthetic data. The specs write made-up markets, slots and
  destinations. Never copy real rows into the test database.
- The `preview` branch only.
- If a failure message ever holds a host, a user or a database name, stop,
  do not paste the output anywhere, and tell the founder. Treat the string as
  exposed.
