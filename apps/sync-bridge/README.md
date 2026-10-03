# sync-bridge

The forward mirror of stage D4 of the Mongo to PlanetScale Postgres migration
(#3020, [zero-loss plan](../../docs/migration/zero-loss-plan.md) §6.1, §7 and
§7.1). It reads one MongoDB change stream and applies it to Postgres 17 through
one ordered applier: each closed group (a transaction, or one batched write) is
folded per document and written, with the resume token and a checkpoint
history row, in one Postgres transaction.

**Status:** not deployed. No Railway service, credential or heartbeat exists,
and none is created by this workspace. Slices S0 to S3 are built here: the
scaffold and config guards, the grouper and split reassembly, the sync schema
and one-transaction applier, and stream open, resume, the T0 rule and the
pre-open checks. Everything from S4 on is out of scope (see the end of this
page).

## Usage

Both connection strings reach the process through its environment: from the
deployment's secret store or service environment, never typed on a command
line. An inline `SYNC_BRIDGE_PG_URL=... node ...` puts the credentials in shell
history and the process list. When running by hand, read each one through a
hidden prompt and export it:

```bash
read -rs SYNC_BRIDGE_MONGO_URI && export SYNC_BRIDGE_MONGO_URI
read -rs SYNC_BRIDGE_PG_URL && export SYNC_BRIDGE_PG_URL

# Once per seeding archive: create the bridge's schema and record the start
# and T0 from the archive's archive-meta/v1 file (packages/data-model
# bin/archive-meta.ts).
node bin/sync-bridge.ts init --archive-meta <path to archive-meta.json>

# Then, and after every restart: resume from the stored token, or start at
# the archive start when no group has been committed yet.
node bin/sync-bridge.ts run

# Afterwards, drop both from the shell.
unset SYNC_BRIDGE_MONGO_URI SYNC_BRIDGE_PG_URL
```

| Command                        | What it does                                                                                                                                                                                                                                                                                 |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `init --archive-meta <path>`   | Reads the file and refuses it before connecting unless it is archive-meta/v1 with non-null `oplog.first_ts` and `oplog.last_ts`, first ≤ last. Then applies the bridge's schema (`CREATE ... IF NOT EXISTS` only), refuses an already-initialised store, and records `first_ts` as the inclusive stream start and `last_ts` as T0. |
| `run`                          | Never runs DDL. Refuses an uninitialised, `RESEED_REQUIRED` or `HALTED` store without opening a stream. Otherwise it runs the pre-open checks, opens the stream at the stored token or the archive start, and applies every closed group in stream order. A transaction group whose max clusterTime is ≤ T0 is skipped whole (§6.1). |

There is no start flag. Any argument beginning with `--start` (for example
`--start now`) is refused with `START_NOW_REFUSED`: the bridge starts only from
its stored resume token or the archive-derived start (plan §7.3).

| Variable                | Meaning                                                                                                                                                                                                                                                       |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SYNC_BRIDGE_MONGO_URI` | The MongoDB connection string, from the environment only. It must name the application database (`/<db>`); `admin`, `local` and `config` are refused, and so is a URI with no database, because the driver's default (`test`) is a real database name on preview. |
| `SYNC_BRIDGE_PG_URL`    | The Postgres connection string, from the environment only: `postgres://` or `postgresql://`, one host, an explicit database, and `sslmode=verify-full` exactly once, written as is. Other query parameters are refused except `sslrootcert`, `sslcert`, `sslkey` and `sslnegotiation`, because node-postgres would let `host`, `port`, `user` or `database` in the query override the URL; each name must be written unencoded and none twice. `sslrootcert`, `sslcert` and `sslkey` must be absolute file paths: `sslrootcert=system` works only with libpq (psql), and without `sslrootcert` the driver uses Node's default trust store. A space, a control character or a malformed percent escape anywhere in the URL is refused, so percent-encode a password that holds one. `NODE_TLS_REJECT_UNAUTHORIZED=0` is refused (`PG_TLS_VERIFY_DISABLED`) because it turns off certificate checks. Any refusal exits 2 before any connection, value not echoed. These are the same rules as `COMPARE_PG_URL` in `apps/migration-compare` (`src/sql/pg-url.ts`), kept as a separate copy in `src/config.ts`. |

A connection string passed as an argument is refused, unechoed. The MongoDB
client connects with appName `sync-bridge`, and the Postgres pool with
`application_name` `sync-bridge` and at most 3 connections.

## Exit codes

| Code | Meaning                                                                                                                                                                                                                 |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | `init` recorded the bounds, or the stream ended (every closed group was applied; a group still open was not committed and replays on the next run).                                                                     |
| 2    | Usage or configuration refusal (the codes below), an unreadable archive-meta file, or `init` on an already-initialised store (`already-initialised`). Nothing was written; most are refused before connecting.         |
| 3    | `RESEED_REQUIRED`: the store already says so, the pre-open check found the start unrecoverable and marked it (no stream was opened), or the stream failed with a server `ChangeStreamHistoryLost`, `InvalidResumeToken` or `ChangeStreamFatalError` and marked it. Re-seed from a fresh archive (plan §7.3). |
| 4    | `HALTED`: the store already says so, a pre-open check failed and marked it, or a thrown error marked it with its code. Also a failed connect, which marks nothing. Fix the cause before clearing the halt.             |
| 5    | `run` before `init`.                                                                                                                                                                                                    |
| 1    | Only from `bin/sync-bridge.ts`, when `main` itself throws: a bug. The error name is printed, nothing else.                                                                                                              |

Configuration refusal codes (exit 2): `MONGO_URI_MISSING`, `MONGO_URI_INVALID`,
`MONGO_URI_NO_DATABASE`, `MONGO_URI_SERVER_DATABASE`, `PG_URL_MISSING`,
`PG_URL_INVALID`, `PG_URL_SSLMODE`, `PG_TLS_VERIFY_DISABLED`, `START_NOW_REFUSED`,
`ARCHIVE_META_INVALID`, `ARCHIVE_OPLOG_EMPTY` and `USAGE`.

The halt code stored by `markHalted` is the error's `code` when it is a
`HaltError` or `CaptureError` with a string code, the server's `codeName` for a
`MongoServerError`, and `unexpected-error` for anything else. A code is stored
and printed only if it matches `[A-Za-z0-9][A-Za-z0-9._-]{0,63}`. The three
plan §7.3 triggers are the exception: a `MongoServerError` whose `codeName` is
`ChangeStreamHistoryLost`, `InvalidResumeToken` or `ChangeStreamFatalError`
means the stored resume point can never resume, so `markReseedRequired`
stores that codeName and the run exits 3 instead of 4.

## Value safety

Logs and errors carry codes, namespaces, counts and archive timestamps only:
never a document value, a document id, a connection string, a host, a user or a
password, and never a driver error message (an E11000 message quotes the
duplicate key). The parsed connection strings are non-enumerable, so
`JSON.stringify` and `util.inspect` of the config never show them. Each target
is identified by a `fingerprint`: 16 hex characters of sha256 over the scheme,
the sorted lower-cased hosts (default port made explicit) and the database. It
is equal for the same target whatever the credentials, options or host order,
and it never contains a host name. The unit tests plant sentinel credentials
and hosts and assert that none reaches an error, the printed config, stdout or
stderr.

## Tests

Three tiers. Only the first runs in `ci.yml` and pre-push.

```bash
# Unit: config guards, exit codes and fakes; the applier on in-process PGlite.
npm run test -w @gogocash/sync-bridge
npm run typecheck -w @gogocash/sync-bridge

# rs0: against a throwaway local mongod 8.0.28 replica set.
SYNC_BRIDGE_TEST_MONGOD=~/Developer/gogocash-worktrees/mongodb/mongodb-macos-aarch64--8.0.28/bin/mongod \
  SYNC_BRIDGE_REQUIRE_MONGO=1 npm run test:rs0 -w @gogocash/sync-bridge
# or against a running replica set (the harness initiates it when asked):
SYNC_BRIDGE_TEST_MONGO_URI='mongodb://127.0.0.1:27017/?replicaSet=rs0&directConnection=true' \
  SYNC_BRIDGE_TEST_MONGO_INITIATE=1 SYNC_BRIDGE_REQUIRE_MONGO=1 npm run test:rs0 -w @gogocash/sync-bridge

# Postgres engine: against a disposable Postgres 17.
SYNC_BRIDGE_TEST_PG_URL='postgres://postgres@127.0.0.1:5432/postgres' \
  SYNC_BRIDGE_REQUIRE_PG=1 npm run test:pg -w @gogocash/sync-bridge
```

`SYNC_BRIDGE_TEST_MONGOD` names the mongod binary. The rs0 harness starts it
with `--replSet rs0 --bind_ip 127.0.0.1`, a temporary `--dbpath` and a random
port, initiates the set through the driver, and kills and removes it
afterwards. Use the 8.0.28 build, the version the capture probes proved
(docs/migration/phase0-evidence.md). Without a URI or binary the rs0 and
Postgres suites skip; with `SYNC_BRIDGE_REQUIRE_MONGO=1` or
`SYNC_BRIDGE_REQUIRE_PG=1` a missing target is a failure, so a run cannot pass
by skipping. The test URLs are for disposable local engines only and never pass
through `SYNC_BRIDGE_PG_URL`.

### Conformance workflow

[`.depot/workflows/sync-bridge-conformance.yml`](../../.depot/workflows/sync-bridge-conformance.yml)
runs the rs0 and Postgres tiers on a PR that touches this workspace, the
workflow, `package-lock.json` (the pg and mongodb driver closures),
`packages/data-model`, `packages/db` or `packages/money` (the D2 transforms,
the D1 DDL and the money codec the applier binds against), and on manual
dispatch; it has no schedule. It starts the
`docker-compose.e2e.yml` mongod pin (`mongo:8.0.28@sha256:5351bff2…`) as `rs0`
and `postgres:17.11@sha256:d74eeac9…` with the C.UTF-8 builtin locale, both on
the runner's loopback, after the hidden-code scan and `npm ci
--ignore-scripts`. It sets both `REQUIRE` variables, has `contents: read` and
no secrets, uploads no artifact, and removes the containers with
`docker rm -f -v` under `if: always()`. `scripts/ci-workflows.test.mjs` pins
all of it, including the exact Postgres image string, so changing the digest
means changing the pin in the same review. The pin cannot prove a digest is
real offline: this one is the `postgres:17` index digest Docker Hub reported
on 2026-10-03.

## Out of scope (S4 and later)

- Halt and `RESEED_REQUIRED` handling beyond marking the store (paging, the
  Route C stale mark and the §7.3 real-server CI drill), the clear-halt
  procedure, and the delta rebuild of a missing post-image.
- The dead-man heartbeat, the image-option and window metrics, and the 1 h
  kill-and-resume soak.
- The Dockerfile, `railway.json`, the drift and lane-check contracts, and any
  Railway service, credential or heartbeat (G2, G7/#3035).
- The `changeStreamPreAndPostImages` collMod (through ops-run, #3042) and any
  real data.
- The empty-oplog fallback start (archive key time minus 10 minutes, plan
  §6.1): `init` refuses such an archive with `ARCHIVE_OPLOG_EMPTY`.
