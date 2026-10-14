# sync-bridge

The forward mirror of stage D4 of the Mongo to PlanetScale Postgres migration
(#3020, [zero-loss plan](../../docs/migration/zero-loss-plan.md) §6.1, §7 and
§7.1). It reads one MongoDB change stream and applies it to Postgres 18 through
one ordered applier: each closed group (a transaction, or one batched write) is
folded per document and written, with the resume token and a checkpoint
history row, in one Postgres transaction.

**Status:** not deployed. No Railway service, credential, paging route or
dead-man check exists, and none is created by this workspace. Slices S0 to S3
built the scaffold and config guards, the grouper and split reassembly, the
sync schema and one-transaction applier, and stream open, resume, the T0 rule
and the pre-open checks. S4 adds the empty-oplog fallback start, halt kinds,
`clear-halt` with its rolled-back probe, the Route C stale mark, the paging and
dead-man hooks, the delta rebuild of a missing post-image, and the evidence
exports for the D4 exit tracker. The writer lock, the writer epoch and the
checkpoint fence keep two overlapping bridge processes from both writing the
store, and a lock connection ended by a failover is taken again in process
([Single writer](#single-writer)). The read-only `status` command reports the
state and the lag and holds the runbook's lag-0 and empty-oplog waits, and
`init --archive-meta -` takes the archive-meta line on stdin
([Status and waits](#status-and-waits)). `wait-barrier` waits until ops-run's
sync-barrier is applied ([The lag-0 barrier wait](#the-lag-0-barrier-wait)).
The reverse mirror (#3016) runs as a
service of its own from the same image, `reverse-init` and `reverse-run`, with
its own credentials and dead-man ([Reverse mirror service](#reverse-mirror-service)).
What is still out of scope is listed at the end of this page.

## Usage

Both connection strings reach the process through its environment: from the
deployment's secret store or service environment, never typed on a command
line. An inline `SYNC_BRIDGE_PG_URL=... node ...` puts the credentials in shell
history and the process list. When running by hand, read each one through a
hidden prompt and export it:

```bash
read -rs SYNC_BRIDGE_MONGO_URI && export SYNC_BRIDGE_MONGO_URI
read -rs SYNC_BRIDGE_PG_URL && export SYNC_BRIDGE_PG_URL
# Optional, and credentials too (see the variables below):
read -rs SYNC_BRIDGE_PAGE_URL && export SYNC_BRIDGE_PAGE_URL
read -rs SYNC_BRIDGE_DEADMAN_URL && export SYNC_BRIDGE_DEADMAN_URL

# Once per seeding archive: record the start and T0 from the archive's
# archive-meta/v1 file (packages/data-model bin/archive-meta.ts), creating the
# bridge's schema only if part of it is missing. As bridge_rw, the schema
# owner applies the schema first (see Least privilege below). Add
# --archive-key only when the archive's oplog is empty (the fallback below).
node bin/sync-bridge.ts init --archive-meta <path to archive-meta.json> [--archive-key <final object key>]
# Or pipe the archive-meta/v1 line in, without writing a file in the
# container; init prints the line's sha256 for the ledger once it recorded the
# bounds.
<archive-meta/v1 line> | node bin/sync-bridge.ts init --archive-meta - [--archive-key <final object key>]

# Then, and after every restart: resume from the stored token, or start at
# the archive start when no group has been committed yet.
node bin/sync-bridge.ts run

# After a halt, once the cause is fixed: the first run checks, probes and
# prints the plan and its plan_digest. On production it stops there (exit 2)
# until the founder approves that plan_digest (runbook section 12); then rerun
# with the approved digest. Preview clears on the first run.
node bin/sync-bridge.ts clear-halt --reason <stored halt code> --operator <name> --environment <preview|production>
node bin/sync-bridge.ts clear-halt --reason <stored halt code> --operator <name> --environment production --confirm-plan-digest <plan_digest>

# The D4 exit tracker's evidence, at least daily (read-only):
node bin/export-evidence.ts --environment <preview|production> --out <dir>

# Where the bridge stands (read-only), and the runbook's waits: lag 0
# (section 8), and past the dump's end time under the empty-oplog fallback
# (section 5 step 3). Each wait needs --timeout and exits 7 when it runs out.
node bin/sync-bridge.ts status [--json]
node bin/sync-bridge.ts status --wait-lag-zero --timeout <seconds>
node bin/sync-bridge.ts status --wait-past 'Timestamp(<t>, <i>)' --timeout <seconds>

# After ops-run sync-barrier --apply: wait until that barrier is applied
# (plan §8 step 2, T-60 / T+15). Reads SYNC_BRIDGE_PG_URL only. The id is
# never printed.
node bin/sync-bridge.ts wait-barrier --id <barrier_id> --operation-time 'Timestamp(<t>, <i>)' --timeout <seconds> --database <name>
node bin/sync-bridge.ts wait-barrier --id <barrier_id> --operation-time 'Timestamp(<t>, <i>)' --timeout <seconds> --database <name> --json

# Afterwards, drop all of them from the shell.
unset SYNC_BRIDGE_MONGO_URI SYNC_BRIDGE_PG_URL SYNC_BRIDGE_PAGE_URL SYNC_BRIDGE_DEADMAN_URL
```

The reverse mirror (#3016) is a separate service with its own variables; the
forward ones are never read for it ([Reverse mirror service](#reverse-mirror-service)):

```bash
read -rs SYNC_BRIDGE_REVERSE_PG_URL && export SYNC_BRIDGE_REVERSE_PG_URL
# Once, as the schema owner (the owner's URL in SYNC_BRIDGE_REVERSE_PG_URL for
# this one command): the reverse schema, the write ledger and the stray table.
node bin/sync-bridge.ts reverse-init

# Then the service, as bridge_reverse on both sides.
read -rs SYNC_BRIDGE_REVERSE_MONGO_URI && export SYNC_BRIDGE_REVERSE_MONGO_URI
export SYNC_BRIDGE_ECHO_KEY_FILE=<absolute path of the echo key file, mode 0600>
read -rs SYNC_BRIDGE_REVERSE_DEADMAN_URL && export SYNC_BRIDGE_REVERSE_DEADMAN_URL
node bin/sync-bridge.ts reverse-run

# After a reverse halt, once the cause is fixed (same variables): the first
# run re-plans, checks and prints the plan and its plan_digest. On production
# it stops there (exit 2) until the founder approves that plan_digest; then
# rerun with it. Preview clears on the first run.
node bin/sync-bridge.ts reverse-clear-halt --reason <code>[.<detail>] --operator <name> --environment <preview|production>
node bin/sync-bridge.ts reverse-clear-halt --reason <code>[.<detail>] --operator <name> --environment production --confirm-plan-digest <plan_digest>

unset SYNC_BRIDGE_REVERSE_MONGO_URI SYNC_BRIDGE_REVERSE_PG_URL SYNC_BRIDGE_ECHO_KEY_FILE SYNC_BRIDGE_REVERSE_DEADMAN_URL
```

| Command | What it does |
| ------- | ------------ |
| `init --archive-meta <path\|-> [--archive-key <key>]` | Reads the file, or stdin for `-` (a terminal on stdin is refused, `StdinIsATerminal`), and refuses it before connecting unless it is archive-meta/v1 with either both `oplog.first_ts` and `oplog.last_ts` (first ≤ last) or both null. With bounds, `first_ts` is the inclusive stream start and `last_ts` is T0, and a key is refused (`ARCHIVE_KEY_UNEXPECTED`). With both null, the key is required (see [the empty-oplog fallback](#the-empty-oplog-fallback)). Then applies the bridge's schema (`CREATE ... IF NOT EXISTS`, then the `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` control columns) only if one of its schemas, tables or columns is missing, and otherwise runs no DDL, so `bridge_rw` can init on the schema the owner created ([Least privilege](#least-privilege)). Then it refuses an already-initialised store, records the bounds and the start mode, and prints the mode, the start and T0, then the sha256 of the exact bytes it read (as `sha256sum` prints for a saved copy) for the ledger. The key and the file's content are never printed. |
| `run` | Never runs DDL. Takes the writer lock before it reads anything, waiting while another process holds it or its connection fails, and takes it again in process after losing it ([Single writer](#single-writer)). Refuses an uninitialised, `RESEED_REQUIRED` or `HALTED` store without opening a stream or paging. Otherwise it runs the pre-open checks, opens the stream at the stored token or the archive start, and applies every closed group in stream order. A transaction group whose max clusterTime is ≤ T0 is skipped whole (§6.1). |
| `clear-halt --reason <code> --operator <name> --environment <env> [--confirm-plan-digest <digest>]` | Returns a `HALTED` store to `STREAMING` once a read-only check and a rolled-back probe show the cause is gone, then prints a ledger draft. On production it clears only with the plan digest the founder approved. Never runs DDL, and never clears `RESEED_REQUIRED`. See [Clearing a halt](#clearing-a-halt). |
| `bin/export-evidence.ts --environment <env> --out <dir>` | A separate, read-only command: writes the two evidence files of [Evidence exports](#evidence-exports). |
| `bin/flip.ts flip\|rollback --environment <env> --operator <name> --input <path> [--apply --confirm-plan-digest <digest>]` | A separate command (#3389): dry-run by default; `--apply` needs a plan digest. Reads `SYNC_BRIDGE_FLIP_PG_URL` only. Prints the plan, digest, refusal codes and ledger draft. See [reverse-flip-runbook.md](../../docs/migration/reverse-flip-runbook.md). |
| `bin/erasure-replay.ts --environment <env> --operator <name> (--restore-point\|--t-rb <ISO8601>) [--apply --confirm-plan-digest <digest>]` | I9 erasure-ledger replay (#3390): dry-run by default; prints plan, digest and dual-store scan; exit non-zero unless the scan is clean. `--apply` needs a plan digest. Reads `SYNC_BRIDGE_FLIP_PG_URL`; optional `SYNC_BRIDGE_MONGO_URI` for dual-store. See [reseed-runbook.md](../../docs/migration/reseed-runbook.md#i9-erasure-replay-drill-preview-restore). |
| `bin/reseed.ts --environment <env> --operator <name> --archive-key <key> --old-target-fingerprint <16hex> [--apply --confirm-plan-digest <digest>]` | Pre-flip re-seed plan (#3390 ops entry for `runReseedRunbook`): dry-run by default; `--apply` needs a plan digest. Reads `SYNC_BRIDGE_FLIP_PG_URL` (new target). Hyperdrive stays PENDING. See [reseed-runbook.md](../../docs/migration/reseed-runbook.md). |
| `status [--json] [--wait-lag-zero] [--wait-past <clusterTime>] [--timeout <seconds>]` | Read-only: prints the state, the halt code and kind, the writer epoch, the checkpoint's clusterTime and its age, the lag against Mongo's operationTime, the Route C stale mark, the last history seq and the stream-count totals, and waits for lag 0 or for a clusterTime to be passed. Never writes, takes the writer lock, pages or pings the dead-man. See [Status and waits](#status-and-waits). |
| `wait-barrier --id <barrier_id> --operation-time <clusterTime> --timeout <seconds> --database <name> [--json]` | Read-only: waits until ops-run's `sync_barrier` document is applied (lag 0). Reads `SYNC_BRIDGE_PG_URL` only. Never writes, takes the writer lock, pages or pings the dead-man. The id is never printed. See [The lag-0 barrier wait](#the-lag-0-barrier-wait). |
| `reverse-init` | The reverse mirror's schema, run once by the schema owner: `sync.ownership`, `sync.mirror_outbox`, the TRUNCATE guard, `sync.mirror_consumer` with its state columns and row, `sync.mirror_writes` and `sync.stray_writes`, every statement idempotent. Installs no capture trigger, and never connects to Mongo. See [Reverse mirror service](#reverse-mirror-service). |
| `reverse-run` | The reverse mirror: copies the PG-owned field groups the outbox names back to Mongo as `bridge_reverse`, until a halt or SIGTERM. Refuses a `HALTED` reverse mirror at start without a page. See [Reverse mirror service](#reverse-mirror-service). |
| `reverse-clear-halt --reason <code>[.<detail>] --operator <name> --environment <env> [--confirm-plan-digest <digest>]` | Returns a `HALTED` reverse mirror to `RUNNING` once a rolled-back re-plan of the kept batch and read-only Mongo checks show the cause is gone, then prints a ledger draft. On production it clears only with the plan digest the founder approved. Skips and deletes no outbox row. See [Clearing a reverse halt](#clearing-a-reverse-halt). |

There is no start flag. Any argument beginning with `--start` (for example
`--start now`) is refused with `START_NOW_REFUSED`: the bridge starts only from
its stored resume token or the archive-derived start (plan §7.3).

| Variable                | Meaning                                                                                                                                                                                                                                                       |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SYNC_BRIDGE_MONGO_URI` | The MongoDB connection string, from the environment only. It must name the application database (`/<db>`); `admin`, `local` and `config` are refused, and so is a URI with no database, because the driver's default (`test`) is a real database name on preview. |
| `SYNC_BRIDGE_FLIP_PG_URL` | `bin/flip.ts`, `bin/erasure-replay.ts` and `bin/reseed.ts` (#3389 / #3390): the privileged flip/rollback / erasure-replay / reseed planner Postgres URL, under the same rules as `SYNC_BRIDGE_PG_URL`. Never the forward or reverse URL. Where the CLI runs, and this credential, is founder item 3016-FD-EXEC. |
| `SYNC_BRIDGE_PG_URL`    | The Postgres connection string, from the environment only: `postgres://` or `postgresql://`, one host, an explicit database, and `sslmode=verify-full` exactly once, written as is. Other query parameters are refused except `sslrootcert`, `sslcert`, `sslkey` and `sslnegotiation`, because node-postgres would let `host`, `port`, `user` or `database` in the query override the URL; each name must be written unencoded and none twice. `sslrootcert`, `sslcert` and `sslkey` must be absolute file paths: `sslrootcert=system` works only with libpq (psql), and without `sslrootcert` the driver uses Node's default trust store. A space, a control character or a malformed percent escape anywhere in the URL is refused, so percent-encode a password that holds one. `NODE_TLS_REJECT_UNAUTHORIZED=0` is refused (`PG_TLS_VERIFY_DISABLED`) because it turns off certificate checks. A known connection pooler is refused (`PG_URL_POOLER`): port 6432 (PgBouncer, PlanetScale's local and dedicated bouncers), a host label ending in `-pooler` or equal to `pooler`, or a `*.hyperdrive.local` host, because the writer lock needs one server session; use the direct endpoint (port 5432 on PlanetScale). Any refusal exits 2 before any connection, value not echoed. These are the same rules as `COMPARE_PG_URL` in `apps/migration-compare` (`src/sql/pg-url.ts`), kept as a separate copy in `src/config.ts`. |
| `SYNC_BRIDGE_PAGE_URL`  | Optional. The paging webhook: one JSON POST per alert, body exactly `{source, kind, code, ns, at}`. No paging vendor is named; choosing one is a Gate-1 item. Unset or blank, alerts are only printed to stderr. |
| `SYNC_BRIDGE_DEADMAN_URL` | Optional. The dead-man check, the same provider as `BACKUP_DEADMAN_URL` and `OPS_HEARTBEAT_PING_URL` (plan §7.5). Unset or blank, nothing is pinged. The reverse commands never read it. |
| `SYNC_BRIDGE_REGISTER_FILE` | Optional, forward commands. The absolute path of the disposition register export. Unset, `applyDisposition` is not run and post-images go to `raw.docs` as captured. A relative path is `REGISTER_FILE_INVALID`, exit 2 before anything connects. There is no default file: the committed register's rows are `proposed`, and `signed` mode would refuse it. Neither the path nor the rows are printed. |
| `SYNC_BRIDGE_REGISTER_STATUS` | Optional with a register file; default `signed`. `signed` refuses any `proposed` row (`register-not-signed`). `any` is for synthetic runs. Set without a register file is `REGISTER_FILE_MISSING`. A value other than `signed` or `any` is `REGISTER_STATUS_INVALID`. |
| `SYNC_BRIDGE_HMAC_KEY_FILE` | Optional with a register file. The absolute path of the HMAC key file for the register's `hmac` rows: a regular file of mode 0600, opened without following a link, holding at least 64 hex characters (surrounding whitespace ignored), the same rules as `COMPARE_HMAC_KEY_FILE`. Required when any row is `hmac` (`hmac-key-required`) before anything connects. Set without a register file is `REGISTER_FILE_MISSING`. A relative path is `HMAC_KEY_FILE_INVALID`. Neither the key nor its path is printed. Custody is founder decision C4. |
| `SYNC_BRIDGE_CANARY_PLAN_FILE` | Optional, forward commands. The absolute path of the `canary plan` JSON (`gogocash-compare-canary-plan/v1`). Unset, every event applies. A relative path is `CANARY_PLAN_FILE_INVALID`, exit 2 before anything connects. connect.ts loads it before any client exists. The hook exists only for `<database>.sync_canary`; a plan for any other ns is refused (`canary-plan-ns`). Neither the path nor a canary id is printed. |
| `SYNC_BRIDGE_PREOPEN_MARGIN_SECONDS` | Loopback-only. Unset (the default 24 h pre-open margin) or exactly `0`. `0` is refused unless every Mongo and Postgres host is `127.0.0.1`, `localhost` or `::1` (`PREOPEN_MARGIN_NOT_LOOPBACK`). Any other value is `PREOPEN_MARGIN_INVALID`. Never set on preview or production. The local dress rehearsal (`scripts/migration/d4p-dress-rehearsal.mjs`) is the only caller. The value is never printed. |
| `SYNC_BRIDGE_REVERSE_MONGO_URI` | `reverse-run` and `reverse-clear-halt`: the Mongo connection string of `bridge_reverse`, under the same rules as `SYNC_BRIDGE_MONGO_URI` (an application database, the one every mirrored namespace is in). |
| `SYNC_BRIDGE_REVERSE_PG_URL` | The reverse commands' Postgres connection string, under the same rules as `SYNC_BRIDGE_PG_URL`, a pooler included (`PG_URL_POOLER`): the reverse mirror reads its state and the outbox age outside its batches, which a pooler may serve from another backend or a cache. `bridge_reverse` for `reverse-run`; the schema owner for `reverse-init`. |
| `SYNC_BRIDGE_ECHO_KEY_FILE` | `reverse-run` and `reverse-clear-halt` (whose re-plan hashes as the consumer does): the absolute path of the echo key file, the key of the keyed paths hash every write intent records (`src/reverse/echo/paths-hash.ts`). A regular file of mode 0600, opened without following a link, holding at least 64 hex characters (surrounding whitespace ignored). Unset is `ECHO_KEY_FILE_MISSING`, a relative path `ECHO_KEY_FILE_INVALID`, and a file that breaks a rule `echo-key-unreadable`, `echo-key-mode` or `echo-key-invalid`, each exit 2 before anything connects. Neither the key nor its path is ever printed. Where the file lives is founder item 3016-FD-KEYS. |
| `SYNC_BRIDGE_REVERSE_DEADMAN_URL` | Optional, `reverse-run` only: the reverse mirror's own dead-man check. It must not be the forward check (`DEADMAN_URL_INVALID` when it equals `SYNC_BRIDGE_DEADMAN_URL` in the same environment): one check pinged by both services stays green on the forward pings while the reverse mirror stalls. Pages share `SYNC_BRIDGE_PAGE_URL`. |

Both ops URLs are credentials: a token can sit in the userinfo, path or query.
Each must be `https` (`PAGE_URL_NOT_HTTPS`, `DEADMAN_URL_NOT_HTTPS`) and a URL
(`PAGE_URL_INVALID`, `DEADMAN_URL_INVALID`); a refusal exits 2 before anything
connects. A URL is never logged, printed, put in an error or a report, and a
request never follows a redirect, so a 3xx is a failed delivery and the
credential is never replayed to another host. A username and password in the
URL are sent as Basic authorization. A failed page or ping is reported as one
value-free line and never stops the bridge.

A connection string passed as an argument is refused, unechoed. The MongoDB
client connects with appName `sync-bridge`, and the Postgres pool with
`application_name` `sync-bridge` and at most 3 connections. `run` opens one
more Postgres connection of its own, `application_name` `sync-bridge-lock`,
for the writer lock (a new one each time it takes the lock again). `status`
uses `sync-bridge-status` (one pooled connection). `wait-barrier` uses
`sync-bridge-wait-barrier` (one pooled connection, Postgres only).

## Exit codes

| Code | Meaning |
| ---- | ------- |
| 0    | `init` recorded the bounds; the stream ended (every closed group was applied; a group still open was not committed and replays on the next run); `clear-halt` cleared the halt; or `wait-barrier` reached lag 0. |
| 2    | Usage or configuration refusal (the codes below), an unreadable archive-meta file, `init` on an already-initialised store (`already-initialised`), or a `clear-halt` refusal: `not-halted` (the store is `STREAMING`), `reason-mismatch` (the stored code is not `--reason`), `halt-changed` (the store left `HALTED` with that code during the check), `ledger-draft` (the planned draft would be rejected), `confirmation-required` (a production clear without `--confirm-plan-digest`; the plan and its digest were printed) or `plan-digest-mismatch` (the confirmed digest is not the live plan's). Nothing was written; most are refused before connecting. For `wait-barrier`, also a malformed `--id`, `--operation-time`, `--timeout` or `--database`, or `barrier-invalid`. |
| 3    | `RESEED_REQUIRED`: the store already says so, the pre-open check found the start or resume point unrecoverable and marked it (no stream was opened), the stream or the `clear-halt` probe failed with a server `ChangeStreamHistoryLost`, `InvalidResumeToken` or `ChangeStreamFatalError` and marked it. Each mark also sets the Route C stale mark. Re-seed from a fresh archive (plan §7.3). `wait-barrier` also exits 3 when the store is `RESEED_REQUIRED` (`barrier-reseed-required`). |
| 4    | `HALTED`: the store already says so, a pre-open check failed and marked it, or a thrown error marked it with its code. Also a failed connect (for `init` as `bridge_rw`, also a part of the bridge's schema it may not create: SQLSTATE 42501, [Least privilege](#least-privilege)), or a writer lock session refused for a reason no wait fixes (SQLSTATE class 28 or 3D, or 42 other than the two exit 5 cases: a wrong password or role, no such database, no privilege; a server certificate that fails verification under `sslmode=verify-full`; a host name that does not resolve, `ENOTFOUND`, before the first take), which mark nothing. For `clear-halt`: the cause persists (`cause-persists (<code>)` from the pre-open check or the probe, or `probe-no-group`), and the store stays `HALTED` with nothing written. `wait-barrier` also exits 4 when the store is `HALTED` (`barrier-halted`) or the checkpoint cannot be read. |
| 5    | `run` or `clear-halt` before `init`. For `run`, also a store with no `sync.checkpoint` (42P01) or no `writer_epoch` column (42703): `init` as the schema owner adds the column to an initialised store and then refuses it without writing a row (as `bridge_rw` it exits 4: the owner applies the column, [Least privilege](#least-privilege)). `wait-barrier` also exits 5 when there is no checkpoint row, or no `sync.checkpoint` table or a column `init` adds. |
| 6    | `run` cannot be the single writer and no wait fixes it ([Single writer](#single-writer)): the granted lock, or the session's owner marker, does not show on the bridge's own session (`writer-lock-unconfirmed`, a connection pooler), or a `HALTED` or `RESEED_REQUIRED` mark was refused by the writer epoch (`writer-epoch-fenced`) after the dead-man had already been stopped for it. It marked and paged nothing. A lost lock (`writer-lock-lost`) and a group refused by a fence (`writer-epoch-fenced`, `checkpoint-fenced`) are not exits: `run` takes the lock again in process. |
| 7    | `status` or `wait-barrier`: a wait whose condition did not hold before `--timeout` ([Status and waits](#status-and-waits); [The lag-0 barrier wait](#the-lag-0-barrier-wait)). |
| 1    | Only from `bin/sync-bridge.ts`, when `main` itself throws: a bug. The error name is printed, nothing else. |

Configuration refusal codes (exit 2): `MONGO_URI_MISSING`, `MONGO_URI_INVALID`,
`MONGO_URI_NO_DATABASE`, `MONGO_URI_SERVER_DATABASE`, `PG_URL_MISSING`,
`PG_URL_INVALID`, `PG_URL_SSLMODE`, `PG_URL_POOLER`, `PG_TLS_VERIFY_DISABLED`, `START_NOW_REFUSED`,
`ARCHIVE_META_INVALID` (also half-null bounds, or null bounds with a non-zero
entry count), `ARCHIVE_OPLOG_EMPTY` (null bounds without `--archive-key`; the
message names the flag), `ARCHIVE_KEY_UNEXPECTED` (a key for an archive with
oplog bounds), `ARCHIVE_KEY_INVALID` (not an exact final backup key with a real
UTC time), `USAGE` (also a `--confirm-plan-digest` that is not 16 lowercase hex
characters), `REGISTER_FILE_MISSING`, `REGISTER_FILE_INVALID`,
`REGISTER_STATUS_INVALID`, `HMAC_KEY_FILE_INVALID`, the register-file codes
`register-unreadable`, `register-invalid`, `register-not-signed`,
`hmac-key-required`, `hmac-key-unreadable`, `hmac-key-mode` and
`hmac-key-invalid`, and the four ops URL codes above. No refusal echoes the
value it refused.

### Halt codes and halt kinds

The halt code stored by `markHalted` is the error's `code` when it is a
`HaltError` or `CaptureError` with a string code, the server's `codeName` for a
`MongoServerError`, `network-error` for the driver's transient failures
(`MongoNetworkError`, `MongoNetworkTimeoutError` and
`MongoServerSelectionError`: the server was unreachable or did not answer),
and `unexpected-error` for anything else. A code is stored
and printed only if it matches `[A-Za-z0-9][A-Za-z0-9._-]{0,63}`. The three
plan §7.3 triggers are the exception: a `MongoServerError` whose `codeName` is
`ChangeStreamHistoryLost`, `InvalidResumeToken` or `ChangeStreamFatalError`
means the stored resume point can never resume, so `markReseedRequired`
stores that codeName and the run exits 3 instead of 4.

Every halt also records its kind in `sync.checkpoint.halt_kind`, which
`clear-halt` reads to decide what the probe must show:

| Kind         | Source                                                                      | The probe must                    |
| ------------ | --------------------------------------------------------------------------- | --------------------------------- |
| `pre-open`   | A pre-open verdict that is not a re-seed (for example `PREIMAGE_EXPIRY_OFF`) | not run; the check alone decides  |
| `server`     | A `MongoServerError`, or a transient driver failure (`network-error`)       | open the stream; a group is optional |
| `capture`    | A `CaptureError` (malformed event, split, grouping)                         | apply a group                     |
| `apply`      | A `HaltError` from the applier                                              | apply a group                     |
| `unexpected` | Anything else                                                               | apply a group                     |

A halt marked before these columns existed has no kind and is treated like
`server`.

Pre-open codes. Re-seed verdicts (exit 3): `START_BEFORE_OPLOG`,
`START_MARGIN_TOO_SMALL`, `START_TOO_OLD_FOR_IMAGES`, and, for the check of
the stored resume point (the last committed group's clusterTime) that `run`
makes before it resumes from a stored token and `clear-halt` makes before it
clears, `RESUME_BEFORE_OPLOG` (the resume point is before the live oplog's
first entry) and `RESUME_TOO_OLD_FOR_IMAGES` (now minus the resume point
reaches `expireAfterSeconds`: runbook section 12's 72 h clock). Halt verdicts
(exit 4): `NOT_A_REPLICA_SET`, `SERVER_VERSION_UNSUPPORTED`,
`PREIMAGE_CONFIG_UNREADABLE` and `PREIMAGE_EXPIRY_OFF`, fixed by server
configuration, and `CONTRACTED_COLLECTION_MISSING`, fixed by creating the
collections. A resume point inside both windows but under the 24 h margin on
either passes: `clear-halt` pages `margin-low` at once, and `run` leaves the
page to its first 5-minute window check.

`run` refuses a restart past the 72 h clock even when the stream could still
resume: on a source idle for longer than `expireAfterSeconds` nothing is lost
(no event needs an image), but the stored resume point is as old as the last
write, so the restart is a re-seed. The 5-minute window check pages this
before it happens.

`CONTRACTED_COLLECTION_MISSING` is the plan §7 startup assertion: every
contracted collection exists. Before any stream opens, `run` (and
`clear-halt`'s check) lists the application database's collections and
requires every collection a code contract in `packages/db/contracts/code`
names for that database, except `exclude-ephemeral` ones (none today, so all
of them). It runs last, once the windows pass, so a lost archive start or a
lost stored resume point is a re-seed verdict at once, never hidden behind
this halt. A resume start whose store has no history row yet has no resume
point to check, so only the stream itself can show its token is gone. The line
gives the count only, for example `pre-open check failed
(CONTRACTED_COLLECTION_MISSING): 2 contracted collections are missing`, never
a name; compare the database's `listCollections` with the contracts to find
them. A view or a time series of a contracted name does not count. Creating
the collections (through the application, or `createCollection` and then
`ops-run images-on` so they get images) fixes it, and `clear-halt` then
clears the `pre-open` halt without a probe. Before production, check this
against the D0 census: production may hold contracted collections that were
never created (a model whose collection the application creates only on
first write), and each one would halt the first `run`.

Ordering halt codes. Each group's transaction first reads the checkpoint row
(under its lock) and the last `checkpoint_history` row (#3018):

- a group whose resume token is the stored checkpoint token, or the last
  history row's token, committed already (a retry after a COMMIT whose
  outcome was unknown, or a stream that delivered it again). It is a no-op:
  no row, `raw.docs`, `stream_counts`, `unmapped_events` or history row is
  written a second time, and the apply reports the committed `seq`;
- `group-regressed`: the group's clusterTime is below the last committed
  group's, so the stream is behind the checkpoint (a rewound or replaced
  token). It halts instead of replaying, even when the group touches no
  document a newer group touched;
- an equal clusterTime with another token is a new group and applies: the
  grouper closes distinct groups at one clusterTime (an expanded event is a
  group of its own);
- `src-ts-regressed`: a document's `raw.docs` row is newer than the group,
  which only a row written outside the stream can be once the group passed
  the check above.

`writer-epoch-fenced` is checked first, before the no-op, and
`checkpoint-fenced` between the no-op and `group-regressed`. Neither is a halt
code: neither is ever stored, and `run` takes the writer lock again (see
[Single writer](#single-writer)).

Delta-rebuild halt codes (see [Missing post-images](#missing-post-images)):
`image-missing` (no update description to rebuild from),
`image-rebuild-base-missing`, `image-rebuild-disposed`,
`image-rebuild-malformed`, `image-rebuild-path-missing`,
`image-rebuild-path-conflict`, `image-rebuild-array-gap`,
`image-rebuild-truncate` and `image-rebuild-duplicate-field` (the description
or base cannot be replayed), `image-rebuild-mismatch` (the replay differs from
the source's document at the group's clusterTime) and
`image-rebuild-unverified` (that document could not be read: the read failed,
found nothing, or the snapshot is older than the server keeps). Each means the
image cannot be proven exact, so the group halts instead of writing it.

Ownership halt codes (see [Field-group ownership](#field-group-ownership)):
`ownership-unconfigured` (a withheld group on a namespace without a split
spec), `ownership-group-unknown` (a withheld group its spec does not define),
`ownership-column-unowned` (a cell in no group of the spec),
`ownership-since-token-missed` (a group later than a flip back's `T_rb`
while `T_rb` is uncommitted), `owned-group-delete` (a delete of a split
document whose row Postgres still holds), `owned-group-insert` (a new split
document whose withheld group has a `<f>_state` column),
`owned-field-in-extras` (a withheld field's Mongo value in the owned
extras) and `field-in-withheld-extras` (an owned field's value in the
withheld extras). `ownership-spec-*` codes refuse a split spec when the
applier is built.

## Single writer

`numReplicas: 1` does not prevent two bridge processes from running at once:
a Railway deploy can start the new deployment while the old one is still
running, and the old one ignores SIGTERM until it is SIGKILLed. Three
mechanisms keep all but one of them from writing the store, and a fourth keeps
a failover from costing a restart (#3020, #3012).

**1. The writer lock.** Before it reads the checkpoint, `run` takes a
session-level advisory lock, `pg_try_advisory_lock(8320803159676183655)`, on a
connection of its own (`src/state/writer-lock.ts`). The key is the bigint
whose eight bytes are the ASCII of `syncbrdg`; `pg_locks` shows it as locktype
`advisory`, classid 1937337955, objid 1651663975, objsubid 1, on the session
whose `application_name` is `sync-bridge-lock`. Advisory locks belong to one
database, so the key guards the one `sync.checkpoint` row of the database the
bridge writes. Nothing else in the repository takes an advisory lock.

- **A second process waits.** While another session holds the lock, `run`
  reads and applies nothing. It retries with backoff (250 ms, doubling to
  15 s) and never gives up, printing `waiting for the writer lock (attempt n)`
  with the reason on the first attempt, on every change of reason and every
  20th, then `took the writer lock after n attempts (writer epoch e)`. In a
  deploy overlap the new deployment waits until the old process is gone: its
  connection closes, the server ends its session, and the lock goes with it.
  A waiting process never pings the dead-man, so a bridge that cannot get the
  lock goes silent and the dead-man pages.
- **Its own session, with an owner marker.** The lock is never taken on a
  pool connection: the node-postgres pool discards the connection of a failed
  statement, and every session-level lock goes with it. The lock session runs
  only the lock's statements. At open it sets a random owner marker
  (`set_config('sync_bridge.lock_owner', <uuid>, false)`), and every
  confirmation reads `pg_locks` for its own backend and that marker in one
  statement. It sets server-side TCP keepalives (`tcp_keepalives_idle` 30,
  `tcp_keepalives_interval` 10, `tcp_keepalives_count` 3), so a holder that
  vanished without closing its connection, for example behind a network
  partition, is noticed in about a minute instead of the operating system's
  default (two hours on Linux); behind a provider's proxy they cover the
  proxy's hop only (UNVERIFIED on PlanetScale). It turns `idle_session_timeout`
  off and sets `lock_timeout` to 5 s for the epoch claim below.
- **A direct connection.** `SYNC_BRIDGE_PG_URL` must be a direct connection
  (port 5432 on PlanetScale). Known poolers are refused before anything
  connects (`PG_URL_POOLER`, exit 2). Any other pooler is caught by the claim:
  if the granted lock or the owner marker does not show on the session that
  claims, `run` refuses with exit 6 (`writer-lock-unconfirmed`) before it
  reads anything. A pooler is a configuration error, so this is an exit, not a
  wait.

**2. The writer epoch.** Each acquisition claims an epoch: in one statement
on the lock session, it confirms the lock and the owner marker and, only then,
increments `sync.checkpoint.writer_epoch` (an additive control column,
`ALTER TABLE ... ADD COLUMN IF NOT EXISTS writer_epoch bigint NOT NULL
DEFAULT 0`). `run` reads the checkpoint after the claim and arms the applier
with both the token it read and the epoch it claimed. Every group's
transaction then commits only while the stored epoch is the one this process
claimed: checked under the checkpoint row's lock before any write, first of
all checks, and again in the checkpoint `UPDATE`
(`AND writer_epoch = $epoch`). Otherwise the group fails with
`writer-epoch-fenced` and its transaction rolls back. A `run` mark (`HALTED`,
`RESEED_REQUIRED`) carries the epoch too and is refused for a superseded one.
`run` never runs DDL: on a store initialised before this column, the schema
owner applies `src/state/control-schema.sql`, or runs `init` once as the owner
(it adds the column, then refuses the initialised store without writing a
row); until then `run` exits 5.

**3. The checkpoint fence.** A group also commits only on top of the
checkpoint this process last saw: the one it resumed from, then the one its
last group left (that group's token, or, for a group that was already applied,
the stored token as it read it, which after a rewound checkpoint is not the
group's own). The checkpoint `UPDATE` is a compare-and-set on that token
(`resume_token IS NOT DISTINCT FROM` the token this process last saw); a
mismatch fails with `checkpoint-fenced`. The re-delivered last group stays a
no-op (see [Ordering halt codes](#halt-codes-and-halt-kinds)), and the fences
are checked before `group-regressed`, so a process that is not the writer
never reports a regression, which would mark the holder's store `HALTED`.

**4. Losing the lock is not an exit.** PlanetScale ends direct connections on
every failover, resize and upgrade (docs/migration/approved-program.md), so
the lock session will be dropped in normal operation.

- A lock session that cannot be opened, or that fails while waiting or
  claiming, is waited out like a held lock: it is closed, and a new one is
  opened after the same backoff (`waiting for the writer lock (attempt n):
  its session could not be opened or was lost`). When the driver gave the
  failure a transport code, the line names it (`(attempt n, cause
  ECONNREFUSED)`, also `ECONNRESET` and the operating system's `ETIMEDOUT`),
  never the host or the message: a refused, timed-out or reset connection is
  what a failover looks like, and also what a wrong port looks like, so an
  operator who sees the same code on every 20th attempt should check
  `SYNC_BRIDGE_PG_URL`. A black-holed host or a wrong IP usually hits the
  driver's own 10 s connect timeout first, which has no code, so its line
  names no cause. Only
  what no wait fixes ends `run`: a pooler (exit 6), a store without the
  schema (exit 5), a session refused with SQLSTATE class 28, 3D or 42
  (exit 4), a server certificate that fails verification under
  `sslmode=verify-full` (exit 4, `could not take the writer lock (SqlError
  DEPTH_ZERO_SELF_SIGNED_CERT)` or another certificate code such as
  `SELF_SIGNED_CERT_IN_CHAIN`, `UNABLE_TO_VERIFY_LEAF_SIGNATURE`,
  `CERT_HAS_EXPIRED` or `ERR_TLS_CERT_ALTNAME_INVALID`), or a host name that
  does not resolve on the first take (exit 4, `ENOTFOUND`; a resolver that
  could not answer, `EAI_AGAIN`, is waited out, and so is `ENOTFOUND` on an
  in-process re-take, since the name has resolved for this process before and
  a resolver outage should not use up a restart). Railway restarts on these
  exits up to its 3 `ON_FAILURE` retries, each failing the same way, and the
  service then stays down until the URL or the certificate is fixed. A failure that carries no
  code is still waited out: node-postgres reports a server that refuses TLS
  (`The server does not support SSL connections`) without one, and the
  bridge never reads a driver message.
- The lock is confirmed on its session every 5 s. A session that ends, or a
  confirmation that fails, takes longer than 10 s or no longer sees the owner
  marker, marks the lock lost. `run` checks it on every batch (an idle stream
  still yields one per getMore, about every second), before every apply and
  after it. A lost lock, or a group refused by either fence, stops applying
  at once: the stream is closed, an open group is dropped, nothing is marked
  or paged, and the dead-man is not pinged, nor stopped. `run` then prints
  `stopped applying (<code>)`, takes the lock again in the same process
  (claiming a new epoch), reads the checkpoint, runs the pre-open check,
  re-arms both fences and reopens the stream at the stored token:
  `took the writer lock again (writer epoch e)`.
- Before marking `HALTED` or `RESEED_REQUIRED` for any other failure, `run`
  confirms the lock on its session. A process that lost it marks nothing and
  takes the lock again; a real failure recurs under the new term and is
  marked then. A mark the epoch refuses after that confirmation (the lock was
  lost in that one round trip) exits 6 without a page, because the dead-man
  was already stopped for the halt; a restart gets a new one.

**What this guarantees, exactly.** Given that only `run` processes of this
code write the checkpoint row's token and epoch:

- No group commits unless, under the checkpoint row's lock, the stored epoch
  is the one its process claimed and the stored token is the one it last saw.
- A claim updates the same row, so it waits for an apply transaction that
  already holds the row's lock. Once a claim has committed, no transaction of
  an earlier epoch commits a group, even if that process never notices its
  lock is gone and even while the new holder has committed nothing; commits
  of two epochs never interleave; and the new holder, which reads the
  checkpoint after its claim, resumes after the last group the old holder
  committed.
- A `run` process starts applying only while it believes it holds the lock,
  and stops within one batch (or one in-flight group) of noticing the loss.

What it does not guarantee:

- That a commit happened while its process still held the advisory lock. A
  group whose transaction locked the checkpoint row before the server ended
  the lock session can commit after that, until the next claim, which waits
  for it. The epoch, not the lock, is what orders the two writers.
- How fast a loss is noticed: at once when the session's end reaches the
  process, otherwise at the next confirmation (5 s) or its timeout (10 s),
  then at the next batch.
- Anything about writes outside `run`. `init` only creates the row, and
  `clear-halt` clears by its own compare-and-set from `HALTED` with its reason,
  without the epoch; manual SQL on `sync.checkpoint` is not fenced.
- That a failover never halts. A store read or an apply transaction on the
  pool that fails with a connection error is still a halt (`sql-error`,
  `unexpected-error`), marked after the lock is confirmed. During a failover
  the lock session is usually ended at the same moment, so the confirmation
  fails and `run` takes the lock again instead; that is likely, not
  guaranteed.

`init` and `clear-halt` take no lock. They are one-off commands run by the
founder: `init` refuses an initialised store, `clear-halt` clears only by a
compare-and-set from `HALTED` with its reason, and its probe always rolls
back. A `run` started while the store is `HALTED` takes the lock, finds
`HALTED` and exits 4.

## The empty-oplog fallback

An archive taken while nothing was written has an empty oplog: archive-meta
reports `oplog.first_ts` and `oplog.last_ts` as null. Plan §6.1 and runbook
section 5 step 3 then start at the archive key's time minus 10 minutes:

- `init --archive-meta <path> --archive-key <key>` takes the key's UTC stamp
  (`archiveStampFromKey` in `scripts/migration/lib/archive-age.mjs`, the same
  parser the archive rule uses) and sets the start and T0 to
  `Timestamp(stamp_seconds - 600, 0)`. The key must be the exact final object
  key, `mongo/<label>-<YYYY-MM-DDTHHMMSSZ>.archive.gz`, never a `.incoming/`
  key.
- T0 equal to the start skips nothing the stream can deliver: every real oplog
  entry has an increment of at least 1. The 10 minutes cover the gap between
  the backup host's clock and the cluster time.
- The store records `start_mode = 'empty-oplog-fallback'`, and `init` prints
  the mode and the start.
- The loader (#3022) gives every snapshot row `_src_ts` = the start, and the
  raw.docs row the same `cluster_time`; `snapshotSrcTs` in
  `src/state/store.ts` is that value. The first streamed group, at a
  clusterTime after the start, applies over them without `src-ts-regressed`.
- No unique constraint is built and no verify runs until the checkpoint passes
  the dump's end time. That gate belongs to the loader and the verify; they
  hold it with `status --wait-past` ([Status and waits](#status-and-waits)).

## Status and waits

`status` (`src/status/`) answers two questions the runbook asks and no other
command does: is the mirror at **lag 0** (section 8: wait for lag 0, then the
exact verify), and has the checkpoint **passed the dump's end time** (section
5 step 3 and plan §6.1: under the empty-oplog fallback no unique constraint
is built and no verify runs until then). `bin/sync-bridge.ts` dispatches it
before `main()` and builds no paging or dead-man hooks for it; `main()`
itself refuses `status` as a usage error. It reads the same two variables,
under the same rules, as the other commands, and opens one Postgres
connection (`application_name` `sync-bridge-status`) and one MongoDB client
(appName `sync-bridge-status`).

**What it reads.** One `SELECT` over `sync.checkpoint`, its last
`sync.checkpoint_history` row and `sync.stream_counts`, all of which
`bridge_rw` may read ([Least privilege](#least-privilege)), and the bridge's
own change stream on the application database, which `bridge_cdc` may open.
No DDL, no write, no writer lock.

**The lag.** The checkpoint alone cannot say whether the bridge is caught up:
on an idle source it stays at the last group while operationTime moves on
with the server's periodic no-op writes. So `status` opens the change stream
the way `run` would resume it (after the stored token, or just after T0
before the first group, because a group at or before T0 is never applied)
and reads one event per batch:

- an event is the first change event after the checkpoint, not yet
  committed. The lag is operationTime minus its clusterTime, in whole
  seconds, as the run loop's lag line counts it;
- an empty batch whose postBatchResumeToken has reached the operationTime of
  the stream's first reply means every change event up to that token is
  committed: the lag is 0 s;
- neither within 10 batches (about 10 s on an idle stream), or a failure, is
  an unknown lag with a value-free code (`source-scan-incomplete`,
  `operation-time-unknown`, `network-error`, a server codeName such as
  `ChangeStreamHistoryLost`). A plain `status` still prints the rest and
  exits 0; a wait goes on reading.

**The waits.** `--wait-lag-zero` returns once the lag is 0 s.
`--wait-past <clusterTime>` returns once every change event at or before
that clusterTime is committed and the stream has reached it: the first
uncommitted event is after it, or nothing is uncommitted and the
postBatchResumeToken is at or after it. The clusterTime is written
`Timestamp(<t>, <i>)`, as the bridge prints it, or `<t>:<i>`; for the
empty-oplog rule pass the dump's end time rounded up to the next whole
second as `Timestamp(<epoch seconds>, 0)`. Both may be given; then both must
hold. Each needs `--timeout <seconds>` (1 to 604800), reads again every 5 s,
prints a progress line on stderr at its first read and then at most once a
minute, and prints the report once it ends. A read of the checkpoint that
fails after the first one (a failover) is reported and retried. The timeout
is checked between reads, so a wait can end up to one read late: about 30 s
at most, because each driver gives up connecting after 10 s and the source
probe reads for about 10 s at most.

| Exit | `status` |
| ---- | -------- |
| 0    | The report was printed (whatever the state), or the wait's condition holds. |
| 2    | A usage or configuration refusal: a wait without `--timeout`, `--timeout` without a wait, a malformed clusterTime or timeout, or an environment refusal. Nothing was read. |
| 3    | A wait found the store `RESEED_REQUIRED`: only a re-seed recovers, so the wait stops at once. |
| 4    | The checkpoint could not be read (the first read of a wait included; `could not read the checkpoint (SqlError <SQLSTATE or transport code>)`), or a wait found the store `HALTED`: the bridge applies nothing until `clear-halt`, so the wait stops at once. |
| 5    | Not initialised: no checkpoint row, or no `sync.checkpoint` table or a column `init` adds (42P01, 42703). |
| 7    | The wait's condition did not hold before `--timeout`. The last report is printed. |

**Output.** Text lines on stdout, or with `--json` one object
(`"schema": "sync-bridge-status/v1"`) on stdout and every other line on
stderr: `state`, `reason`, `halt_kind`, `writer_epoch`, `start_mode`,
`start_at`, `t0`, `checkpoint` (`cluster_time`, `age_seconds`, `committed_at`,
`history_seq`), `source` (`operation_time`, `lag_seconds`, `first_pending`,
`scanned_to`, `code`), `route_c_stale_since`, `stream_counts` (`events`,
`namespaces` and per operation), and for a wait `wait` (`lag_zero`, `past`,
`past_reached`, `timeout_seconds`, `outcome`: `met`, `timed-out`, `halted` or
`reseed-required`). States, codes, kinds, counts, clusterTimes, UTC times and
the writer epoch only: never a connection string, a host, the resume token
(it embeds document ids) or a document value. A stored reason or a source
code that is not code-shaped is printed as `(reason not printable)` or
`unexpected-error`.

**`init --archive-meta -`.** The founder can pipe the line
`npm run archive:meta` printed into `init` inside the service container
(runbook section 5 step 2), so no metadata file is written there. `init`
reads stdin to its end (at most 16 MiB), refuses a terminal on stdin
(`cannot read the archive-meta file (StdinIsATerminal)`), and, once it has
recorded the bounds, prints `archive-meta sha256 <hex> (<n> bytes from
stdin; record it in the ledger)`: the sha256 of the exact bytes read, which
equals `sha256sum` of a saved copy of the same line. A file path prints the
same line. Neither prints the content.

## Clearing a halt

`clear-halt` follows plan §7 errors (resume only after a fix and inside the
retention margin, otherwise `RESEED_REQUIRED`) and runbook section 12
(resuming needs the founder). In order:

1. **Ledger draft check.** The draft it would print is built from the planned
   values and checked against `validateEntry` from
   `scripts/check-migration-ledger.mjs` before anything connects; a draft the
   ledger would reject exits 2.
2. **State.** Exit 5 before `init`; exit 3 on `RESEED_REQUIRED`, which this
   command never clears; exit 2 on `STREAMING` (`not-halted`) or when the
   stored code is not `--reason` (`reason-mismatch`).
3. **Read-only check.** The pre-open check of the stored start, with the
   resume point (the `group_max_cluster_time` of the last
   `sync.checkpoint_history` row). A re-seed verdict marks `RESEED_REQUIRED`
   (with the Route C stale mark and both pages) and exits 3; any other failure
   exits 4 and writes nothing. Under the 24 h margin it pages `margin-low` and
   goes on.
4. **The probe**, unless the halt kind is `pre-open`. It opens the stream at
   the stored start, reads batches into a new grouper with the stored T0, and
   applies the first closed group with the bridge's own applier (source check
   of a rebuilt post-image included), inside a transaction that first sets
   the row back to `STREAMING` and is always rolled back. It gives up after
   30 batches only while no group is open; a group the grouper still holds is
   read to its end (or to the grouper's own size limits), as the run loop
   would. Rows, raw.docs, the token, the history row and
   the state are left exactly as they were; the stream is always aborted.
   Success is judged by a flag set once the applier's work has finished, never
   by the error the rollback raises. An `apply`, `capture` or `unexpected`
   halt needs a group to apply (`probe-no-group` otherwise, exit 4); a
   `server` halt, or one with no kind, only needs the stream to open. A probe
   that fails with one of the three §7.3 server codes marks `RESEED_REQUIRED`
   and exits 3; any other failure exits 4 with `cause-persists (<code>)` and
   writes nothing.
5. **The plan and its digest.** One stdout line names the environment, the
   code, the halt kind, the resume point, the probe outcome and the margin,
   and the next prints `plan_digest`: 16 hex of sha256 over those values, both
   targets' fingerprints, the start and T0 (as `apps/ops-run` digests its
   plans). Runbook section 12 says resuming production needs the founder, so
   on `--environment production` a run without `--confirm-plan-digest` stops
   here with exit 2 (`confirmation-required`), having written nothing: the
   founder approves that `plan_digest`, and the operator reruns with
   `--confirm-plan-digest <plan_digest>`. A confirmed digest that is not the
   live plan's (the resume point moved, the probe or margin changed, another
   environment or target) exits 2 (`plan-digest-mismatch`). Preview clears
   without one and checks it when given.
6. **The clear.** A compare-and-set from `HALTED` with exactly `--reason` to
   `STREAMING`, which nulls the reason and the halt kind and records
   `cleared_at`, `cleared_reason` and `cleared_by` (the operator). If the row
   changed in the meantime it exits 2 (`halt-changed`). It pages
   `halt-cleared`.
7. **The ledger draft.** Printed to stdout: step `d4-clear-halt`, the
   front matter of `docs/migration/ledger/TEMPLATE.md` in order plus
   `applied_at` and the confirmed `plan_digest` (`none` without one), the
   approval fields and the run id left as founder placeholders, and a body
   with the cleared code, the halt kind and the probe outcome only. The founder fills it, saves it under
   `docs/migration/ledger/entries/` and signs it. The next `run` resumes from
   the stored token.

`clear-halt` never marks `HALTED` itself: the store already is, and a new code
would make the operator's `--reason` stale.

## Route C stale mark

Every `RESEED_REQUIRED` mark sets, in the same `UPDATE`,
`sync.checkpoint.route_c_stale_since = COALESCE(route_c_stale_since, now())`
and `route_c_stale_reason` (the first code), so the time and cause of the
first loss are kept (plan §7.3: mark Route C readers stale). A halt never sets
them, and `clear-halt` never touches them. Only a re-seed clears them, because
a re-seed builds a new target with a new checkpoint.

## Alerts and the dead-man

Alerts are value-free: a kind, a code and a namespace or null. Each is always
printed to stderr and, when `SYNC_BRIDGE_PAGE_URL` is set, also posted there.

| Kind              | When                                                                                     |
| ----------------- | ---------------------------------------------------------------------------------------- |
| `halt`            | This run marked `HALTED` (with the code and, when known, the namespace).                 |
| `reseed-required` | This run, or `clear-halt`, marked `RESEED_REQUIRED`.                                     |
| `route-c-stale`   | Sent with every `reseed-required`: Route C readers are stale.                            |
| `image-rebuilt`   | A committed group rebuilt a post-image in a namespace: at most once per namespace per hour, the stderr line counting the groups since the last page. Sent without waiting, so paging never adds to apply lag. |
| `halt-cleared`    | `clear-halt` cleared the halt (with the cleared code), or `reverse-clear-halt` a reverse halt (`reverse.<reason>`, with its namespace). |
| `margin-low`      | `clear-halt`'s check, or `run`'s 5-minute window check, found the resume point under the 24 h margin (`RESUME_MARGIN_LOW`); from the 5-minute check also a resume point already outside a window (`RESUME_BEFORE_OPLOG`, `RESUME_TOO_OLD_FOR_IMAGES`), or, before the first commit, the archive start's own refusal (`START_BEFORE_OPLOG`, `START_MARGIN_TOO_SMALL`, `START_TOO_OLD_FOR_IMAGES`, `PREIMAGE_EXPIRY_OFF`). [Source checks](#source-checks-every-5-minutes). |
| `images-missing`  | `run`'s 5-minute check found regular collections without `changeStreamPreAndPostImages` (`images-missing`, with the namespace when it is the only one). [Source checks](#source-checks-every-5-minutes). |
| `lag-high`        | The apply-lag p99 over the last 5 minutes is above 15 s (`apply-lag-p99-high`): at most once per 5 minutes, the stderr line giving the p99's bucket and how many groups took longer. Sent without waiting, like `image-rebuilt`. Expect it every 5 minutes for the whole initial catch-up, and after a restart or redeploy that leaves a backlog over 15 s. It stops within about 5 minutes of the catch-up ending (the `lag:` line shows the stream 0 s behind), once the slow groups have left the window. From `reverse-run`: the oldest outbox row is 5 minutes old or more (`reverse-lag-high`, plan §7.5), or 1 hour or more (`reverse-outbox-age-high` instead, §11.2), each at most once per 5 minutes ([Reverse mirror service](#reverse-mirror-service)). |

A run that refuses an already `HALTED` or `RESEED_REQUIRED` store at start
sends nothing: the run that marked it already paged.

The dead-man (`SYNC_BRIDGE_DEADMAN_URL`) is pinged only when the bridge is
healthy and caught up (plan §7.5, runbook section 8; `src/ops/lag.ts`):

- **When.** After a committed group, or after a batch that closed no group
  while nothing is pending (idle).
- **Caught up.** Only while the high-water clusterTime is within 60 s of
  Mongo's operationTime, and the batch the check runs in arrived at most
  60 s ago, so no closed group has waited longer than that to commit.
  operationTime is the newest one the stream's aggregate and getMore replies
  reported; once no reply has carried one for more than 60 s, it counts as
  unknown. The high-water clusterTime is the last committed group's
  maxClusterTime or, on an idle batch, the clusterTime its
  postBatchResumeToken encodes. Either one unknown is not caught up.
- **Catch-up.** During a catch-up, or on a source that reports neither
  value, the dead-man stays silent and its provider pages; arm that paging
  once lag first reaches 0 (runbook section 8). `lag-high` is not held back
  meanwhile: with `SYNC_BRIDGE_PAGE_URL` set it pages every 5 minutes until
  the catch-up is over (see its row). Keep the URL set anyway, because
  `halt` and `reseed-required` page through it too.
- **Rate.** Pings are limited to one per 60 s.
- **Stop.** The heartbeat is stopped before any mark, when the stream ends,
  and on every exit, and it never pings after a halt, so a halted, stalled,
  killed or lagging bridge goes silent and the provider pages.

The other two plan §7.5 conditions are left to the services that measure
them: the outbox lag (the oldest `mirror_outbox` row under 60 s) to the
reverse mirror, whose `reverse-run` pings its own check only under it
([Reverse mirror service](#reverse-mirror-service)), and the derive lag to
#3019.

**Lag metrics.** Each committed group adds its apply lag (commit time minus
its maxClusterTime) to a rolling 5-minute histogram of fixed buckets, kept in
10 s slots. A clusterTime counts whole seconds, so a sample can read up to
1 s high, and a bridge clock ahead of Mongo's adds its skew. One bucket
bound is exactly 15 s, so whether the p99 (nearest rank) exceeds it is
exact. Every 5 minutes `run` prints one stdout line with the groups
committed in the window, the p50 and p99 buckets and how many seconds the
stream is behind operationTime, for example `lag: 412 groups committed in
the last 5 min, apply lag p50 at most 250 ms and p99 at most 2 s; the stream
is 0 s behind operationTime`. The histogram and the last page outlive a
re-taken lock; the stream position does not. Durations and counts only.

## The caught-up heartbeat

The admin API Worker answers a staff request from the Postgres mirror only
while the mirror demonstrably follows Mongo (W1 S4a; `apps/admin-api`
README, gaps 1 and 10). Its evidence is the caught-up heartbeat: two
columns on the bridge's own state row, `sync.checkpoint.caught_up_at`
(`timestamptz`) and `sync.checkpoint.caught_up_through` (`bigint`, a
cluster time as `(t << 32) | i`), added by `src/state/control-schema.sql`.
The admin session snapshot (`packages/db/src/ddl/admin-session.ts`) ages
`caught_up_at` on the database clock alone, and the Worker refuses the
request once that age passes 5 s. The bridge never reads either column.

- **What it attests.** "This writer was caught up with Mongo through
  `caught_up_through`, as of `caught_up_at`." It is not a liveness ping: a
  bridge that is alive but behind writes none, and the gate closes, as it
  did on S2's lag.
- **When.** In `run`, at the end of every batch: once its closed groups have
  committed and, on an idle batch, once its postBatchResumeToken has moved
  the high-water mark (`src/main.ts`, `attestCaughtUp`). Only while
  `src/ops/lag.ts` allows it (`CAUGHT_UP_LIMITS`, constants, not
  configuration): the high-water mark (the last committed group's
  maxClusterTime, or an idle batch's postBatchResumeToken clusterTime) is
  within 1 cluster second of operationTime, and both the batch and the last
  reply that carried an operationTime arrived at most 1 s ago on the bridge
  clock. A group the grouper still holds open is after the high-water mark,
  so it is not attested. One that stays open longer than 1 s of bridge
  clock stops the heartbeat until it commits: `run` records when it first
  saw the group open (a batch that closed any group closed the one held
  before it) and attests nothing past that. On an idle primary the last
  write's group stays open until a later oplog entry passes it, while
  operationTime stalls at that write, so the lag alone would look caught up
  (W1 S4a security review M1). A group held open therefore closes the admin
  gate until it commits; that fails closed. These limits are far tighter than
  the dead-man's 60 s; the two signals are independent, and the dead-man
  keeps its own rules.
- **Rate.** At most one try per second of bridge clock. A try the store
  refuses, or one that fails, waits its second like any other, so neither
  the database nor stderr hears more than one a second. The pace survives a
  re-taken lock.
- **The write** (`src/state/store.ts`, `markCaughtUp`). One `UPDATE` on its
  own, outside any group's transaction, that sets `caught_up_at =
  statement_timestamp()` and `caught_up_through` only where the row is
  `STREAMING`, the writer epoch is this process's, and the stored mark is
  not newer, so it never moves back. Only the mark and the epoch are sent,
  never a time: the gate compares the database clock with itself, and
  neither Mongo's nor the bridge's clock reaches it. It leaves `updated_at`
  alone. Before it, `run` checks that it still holds the writer lock, as
  before an apply. The database stamps the statement when it arrives, after
  any wait for a pool connection, so after the write returns `run` applies
  the evidence rule again on its own clock. If the evidence went stale
  meanwhile, `clearCaughtUp` sets `caught_up_at` back to NULL for exactly
  this mark and epoch, and one value-free line says so (W1 S4a security
  review L1). A stamp therefore never rests on evidence older than 1 s.
- **Refused and failed.** A refusal (not `STREAMING`, another epoch, an
  older mark) is silent. A failure prints one value-free line, `the
  caught-up heartbeat failed (<ErrorName>)`, and the run goes on: without a
  heartbeat the gate closes, so a failure can only close it, never open it.
  Nothing is paged; a lasting failure shows as 503s from the admin API and
  as this line once a second.
- **Cleared on every change of state.** `markHalted`, `markReseedRequired`,
  `clearHalt` and `completeReseed` set both columns to NULL in the same
  `UPDATE` that changes the state, so a halted or re-seeding bridge attests
  nothing, and a cleared halt or a finished re-seed must be caught up again
  before the gate opens. A mark that the writer epoch refuses changes
  nothing, the holder's heartbeat included. `init`, `clear-halt` and its
  probe never write it.
- **A stopped bridge closes the gate.** A halt clears the heartbeat; an
  ended stream, a lost lock, a crash or a kill (state still `STREAMING`)
  stops renewing it, and the gate closes 5 s after the last one. It cannot
  reopen: the age only grows, and the Worker also refuses a database clock
  that is more than 2 s from its own.
- **The revocation bound.** A heartbeat stamped at database time H attests
  that every Mongo write committed before about H - 3 s is applied: under 2 s
  for comparing whole cluster seconds, under 1 s of evidence age, and the
  write's latency. With the gate's 5 s age, a revoked admin is refused
  within about 8 s, on any database load and even when the revocation is
  the last write (its group held open stops the heartbeat within 1 s).
- **Deploy order.** The schema owner applies `control-schema.sql` (it adds
  both columns) before this version runs, as for every control column
  ([Least privilege](#least-privilege)). On a store without them, every
  heartbeat fails with SQLSTATE 42703 and so does every state change, which
  now names them: a halt is still paged, but cannot be marked.
- **Value-free.** No token, no cluster time and no stamp is printed; the only
  line is the failure's error name.

`test/caught-up.test.ts` pins the store's side on PGlite (the stamp is the
statement's own database time, every refusal, every clearing, the age as the
snapshot computes it, and `run` through `main()` with the real store and
writer lock), `test/ops-lag.test.ts` the limits, and `test/main.test.ts` the
cadence, the evidence rules, refusals and failures, halts, `init`,
`clear-halt` and a re-taken lock.

## Reverse mirror service

The reverse mirror (#3016, plan §8.1, ADR-0002) copies the field groups
Postgres owns back to Mongo, so a rollback stays lossless. Its parts are in
`src/reverse/`; `src/reverse/service.ts` runs them as two commands of the
same image, which `bin/sync-bridge.ts` dispatches before `main()`.

- **A service of its own.** `reverse-run` runs beside the forward `run`, never
  inside it: its own credentials (`bridge_reverse` on Mongo, the
  `SYNC_BRIDGE_REVERSE_*` variables; the forward variables are never read for
  it and vice versa), its own dead-man (`SYNC_BRIDGE_REVERSE_DEADMAN_URL`) and
  its own halt (`sync.mirror_consumer`), so a reverse halt never stops the
  forward bridge, nor a forward halt the reverse mirror. Its clients are named
  `sync-bridge-reverse` (appName and `application_name`), with a pool of 3, so
  a write intent always finds a connection beside the batch's.
- **`reverse-init`** applies, in order and each idempotent, the reverse
  schema (`applyReverseSchema`), the write ledger (`applyMirrorWritesSchema`)
  and the stray-write table (`applyStrayWritesSchema`), then prints the state
  row. Run it as the schema owner: `CREATE ... IF NOT EXISTS` fails with
  42501 for a role without CREATE on `sync` even when the object exists. It
  installs no capture trigger (`installEnqueueTriggers` is a Gate 2 step of
  the flip) and never reads `SYNC_BRIDGE_REVERSE_MONGO_URI`.
- **Start-up.** Before connecting, `reverse-run` reads the echo key file and
  refuses a configured namespace outside the database
  `SYNC_BRIDGE_REVERSE_MONGO_URI` names (`ns-outside-database`). It then
  connects Mongo (a target that cannot be reached is a failed start, exit 4,
  rather than a client the driver has closed, whose every write would fail
  with `MongoTopologyClosedError` and halt as a rejection) and reads the state
  row: `HALTED` stops it with exit 4, nothing mirrored and nothing paged (the
  run that marked it paged); a missing reverse schema exits 5.
- **The loop.** The consumer (`src/reverse/consumer.ts`) with the write
  intents keyed by the echo key, and the runner (`src/reverse/runner.ts`)
  with the pager and the dead-man: one REPEATABLE READ batch at a time,
  transient failures retried for up to 60 s and then halted, rejections and
  refusals halted at once, each halt marked and paged exactly once (`halt`,
  `reverse.<code>[.<detail>]`; ADR-0002 "Rejections and the HALTED state").
  Each write waits at most 30 s (`timeoutMS`), under the batch's 60 s idle
  timeout. The mirrored namespaces come with the contracted reverse specs
  (#3016 W3a); until then none is configured, and a queued outbox row halts as
  `ns-unconfigured` rather than being skipped.
- **The outbox checks.** After a successful batch, at most every 10 s, one
  read-only statement reads the state row, the outbox's size and its oldest
  row's age on Postgres's clock. The dead-man is pinged (at most once a
  minute) only while the state is `RUNNING` and the outbox is empty or its
  oldest row is under 60 s old (plan §7.5). An oldest row of 5 minutes or
  more pages `lag-high` with `reverse-lag-high`, and of 1 hour or more with
  `reverse-outbox-age-high` instead (§11.2), each at most once per 5 minutes
  and without waiting for the page. Every 5 minutes stdout carries one line,
  for example `reverse outbox: 0 outbox rows, the oldest none`. A failing or
  waiting batch (another consumer holds the lock) checks and pings nothing, so
  a stalled, halted or killed consumer goes silent and the dead-man pages.
- **SIGTERM** (a Railway stop or redeploy) or SIGINT aborts the run between
  batches: a batch in flight finishes or fails as usual, a sleep ends at once,
  and the run exits 0. A kill mid-batch loses nothing: the batch rolls back
  and its rows are mirrored again (at least once, every write idempotent).

### Clearing a reverse halt

`reverse-clear-halt` carries out the founder decision of 2026-10-04 (a
production reverse clear needs the founder's plan digest and a ledger draft)
and mirrors [Clearing a halt](#clearing-a-halt). In order:

1. **Ledger draft check.** The draft it would print, from the planned values,
   is checked against `validateEntry` (`scripts/check-migration-ledger.mjs`)
   before anything connects, then the echo key file is read; a refusal exits
   2.
2. **State.** Exit 5 without the reverse schema. The row must be `HALTED`
   with exactly `--reason`: the halt's code, or its code, a dot and its detail
   (`mongo-write-failed.11000`), as `sync.mirror_consumer` stores it. A
   `RUNNING` row or another reason is `halt-changed` (exit 2), the code V3's
   compare-and-set uses for both.
3. **The rolled-back re-plan.** In one REPEATABLE READ transaction that is
   always rolled back, the row is set back to `RUNNING` (a compare-and-set on
   the whole halt, its kind and time included: a halt that changed is
   `halt-changed`) and the consumer itself plans the kept batch as the next
   batch would: the ownership in that snapshot, each codec read, each
   projection and each write's paths hash. The writes are only recorded and
   the intents go nowhere, so the row, the outbox, `sync.mirror_writes` and
   Mongo are left as they were. A planning refusal that is still there exits 4
   with `cause-persists (reverse.<code>[.<detail>])`. An empty outbox is
   `probe-no-rows` (exit 4) for a rejection or refusal halt, whose batch kept
   its rows (an empty outbox means they were removed outside the bridge,
   which plan §15 allows only with a ledger entry); a transient or unexpected
   halt can come from an empty outbox and goes on (`no-rows`).
4. **Read-only Mongo checks**, never a write (Mongo has no dry-run write):
   - always `connectionStatus` with its privileges: Mongo that cannot be
     reached exits 4 `cause-persists (<error class>)`, and a namespace the
     planned writes need `insert`, `update` or `remove` on and the
     authenticated user lacks exits 4 `cause-persists (write-privileges-missing)`
     (with no authenticated user it says so and goes on);
   - for a rejection, its own rule: 11000 looks for another document holding
     the value a unique index needs for each planned image (the image read
     from Mongo with the update applied; each index's own collation;
     `_id` not counted), and exits 4 `cause-persists (unique-value-held)` when
     one is outside the first `maxBatchSize` kept rows; 10334 and 17420 exit 4
     `cause-persists (image-too-large)` for an image over 16 MiB; 13 is the
     privilege check above (unchecked with no authenticated user). What reads cannot decide is printed as
     `<check> unchecked` and makes the re-plan `planned-unchecked`: a partial
     or non-ascending index, a null, an array or a partly absent compound key,
     a holder that is itself a kept row (the batch may move it first),
     `listIndexes` refused (`bridge_reverse` holds only `find`, `insert`,
     `update` and `remove` in the G6 plan), a 121 (no read evaluates a
     validator) and any other code.
5. **The plan and its digest.** One stdout line names the environment, the
   reason, the namespace, the halt kind and time, the re-plan's outcome (with
   the kept rows and documents it planned, which are not in the digest, so
   rows enqueued meanwhile do not change it) and the checks; the next prints
   `plan_digest`: 16 hex of sha256 over those values (counts aside) and both
   targets' fingerprints, as `clear-halt` digests its plan. On production a
   run without `--confirm-plan-digest` stops here with exit 2
   (`confirmation-required`); a confirmed digest that is not the live plan's
   exits 2 (`plan-digest-mismatch`). Preview clears without one and checks it
   when given.
6. **The clear.** The draft with the row's values is checked again; then, in
   one transaction, the row is locked, its kind and time compared with the
   plan, and V3's `clearReverseHalt` compare-and-set runs on the code, the
   detail and the namespace, recording `cleared_*` and the operator. Any
   change is `halt-changed` (exit 2). It pages `halt-cleared`
   (`reverse.<reason>`) and prints the ledger draft: step `reverse-clear-halt`,
   the front matter of `docs/migration/ledger/TEMPLATE.md` plus `applied_at`
   and the confirmed `plan_digest` (`none` without one), the founder's fields
   as placeholders, and a body with the reason, namespace, kind and re-plan
   outcome only. The next `reverse-run` mirrors the kept rows in order.

Every halt kind takes this path. A lighter one for a `transient` halt, which
ADR-0002 (Limits V3) leaves to the founder, is not built.

### Reverse exit codes

| Code | Meaning |
| ---- | ------- |
| 0    | `reverse-init` applied the schema; `reverse-run` stopped on SIGTERM or SIGINT; `reverse-clear-halt` cleared the halt. |
| 2    | A configuration refusal (the codes above, among them `ECHO_KEY_FILE_MISSING`, `ECHO_KEY_FILE_INVALID` and the ops URL codes), a refused echo key file (`echo-key-unreadable`, `echo-key-mode`, `echo-key-invalid`), a namespace outside the URI's database (`ns-outside-database`) or a namespace spec the consumer refuses (its `ReverseSpecError` code). For `reverse-clear-halt` also `ledger-draft`, `halt-changed` (a `RUNNING` row, another reason, or a halt that changed during the check), `confirmation-required` and `plan-digest-mismatch`. Nothing was written; most are refused before connecting. |
| 4    | A failed connect; a failed `reverse-init` statement (its SQLSTATE: 42501 for a role that is not the schema owner); a state row that cannot be read; or a `HALTED` reverse mirror: marked by this run (and paged once), found at start (no page), or marked by another consumer during the run (no page). For `reverse-clear-halt`, the cause persists (`cause-persists (...)` from the re-plan or a Mongo check, or `probe-no-rows`) and the mirror stays `HALTED` with nothing written. |
| 5    | The reverse schema is not installed (no `sync.mirror_consumer`, 42P01; no state column, 42703; or no state row): run `reverse-init`. |
| 1    | Only from `bin/sync-bridge.ts`, when the service itself throws: a bug. |

## Source checks every 5 minutes

While `run` applies, it checks the source every 5 minutes (plan §7, future
collections, and the §6.1 windows; `src/ops/checks.ts`, with the reads in
`src/capture/preopen.ts`). The first check comes 5 minutes after `run`
starts; the interval and the last pages outlive a re-taken lock.

- **Images.** One `listCollections` of the application database: every
  regular collection must have `changeStreamPreAndPostImages` enabled (views,
  time series and `system.*` cannot hold it, as `ops-run images-on` skips
  them). A gap pages `images-missing`; the stderr line counts the namespaces
  and names up to 10. Updates in such a namespace still apply, by rebuilding
  each post-image from a delta (`image-rebuilt`, [Missing
  post-images](#missing-post-images)), but the D4 exit needs 0 namespaces
  without images: run `ops-run images-on`. A collMod that turns images off,
  or a new collection created without them, pages within one interval.
- **Window.** The resume rules of `run`'s and `clear-halt`'s checks, at the
  stored resume point (the last committed group's clusterTime, read from the
  store): the live oplog's first entry (`local.oplog.rs`) and
  `expireAfterSeconds` of the pre/post-images (`getClusterParameter`). Under
  the 24 h margin on either pages `margin-low` (`RESUME_MARGIN_LOW`), the
  stderr line giving the hours of oplog before the resume point and until its
  images expire. A resume point already outside a window pages `margin-low`
  with `RESUME_BEFORE_OPLOG` or `RESUME_TOO_OLD_FOR_IMAGES`: the open stream
  keeps applying, but a restart or a `clear-halt` now needs a re-seed. On an
  idle source the stored resume point stays put while the oplog moves on, so
  a long quiet spell pages this too. Before the first commit the check
  applies the archive start's own rules instead, the ones a restart re-runs:
  they refuse at the margin, so their code pages `margin-low` at once
  (`START_BEFORE_OPLOG`, `START_MARGIN_TOO_SMALL` or
  `START_TOO_OLD_FOR_IMAGES`: any restart now re-seeds; `PREIMAGE_EXPIRY_OFF`:
  any restart now halts). A resume start with no history row has nothing to
  check.
- **Rate.** A gap or a low margin that persists pages again at most once an
  hour; a new namespace without images, or another window code, pages at
  once. A cleared condition pages nothing, and the next one pages at once.
- **Off the apply path.** A due check starts after a batch and is never
  waited for; at most one runs at a time, and each read times out after
  30 s. Each read also sends that limit as `maxTimeMS`, so the server ends a
  read the check gave up on instead of holding its connection. A read that
  fails or times out prints one line, for example `the image-option check
  failed (MongoServerError Unauthorized); nothing was paged and the stream
  keeps applying`, and never pages, marks or halts; the next check tries
  again. Nothing is retried in between. A check still in flight when the run
  halts, marks `RESEED_REQUIRED` or ends reports nothing: no check page
  follows a halt page.
- **Privileges.** The commands in [bridge_cdc privileges](#bridge_cdc-privileges),
  whose test runs these reads as `bridge_cdc`: `listCollections` on the
  application database, `getClusterParameter`, and find on `local.oplog.rs`;
  plus the store's own control read as `bridge_rw`. The first two need that
  section's proposed delta: the role as generated holds neither.

## Missing post-images

With `fullDocument: 'whenAvailable'`, an update on a collection without
`changeStreamPreAndPostImages` carries no post-image. The applier rebuilds it
from a base (the group's own earlier post-image, else the raw.docs row) and
each update description, in stream order (plan §7.1). A description the
replay cannot apply halts with one of the delta-rebuild codes above.

A replay can still be wrong in a way no description shows. On mongod 8.0.28 a
pipeline update that moves a field to the end of its document (for example
`[{$unset: "a"}, {$set: {a: 5}}]`) is logged as an insert, which appends the
field, but the change stream reports it in `updatedFields` exactly as an
in-place `$set`, so the replay keeps the field where it was. So every rebuilt
image is checked before it is written (plan §7.1, re-verify): a read-only
`find` by the documentKey on the source, with readConcern `snapshot` at the
group's commit clusterTime (`src/capture/image-read.ts`), must return the same
bytes. A difference halts with `image-rebuild-mismatch`; a read that fails or
finds nothing halts with `image-rebuild-unverified`. Only a proven row is
written, with `_image_source = 'delta'`, recorded in `sync.image_rebuilds`
(namespace, id and clusterTime only) and paged as `image-rebuilt`.

The snapshot exists only inside the server's `minSnapshotHistoryWindowInSeconds`
(300 s by default). A rebuild applied later than that, for example after a
restart with a backlog, cannot be proven and halts with
`image-rebuild-unverified`, and `clear-halt` cannot clear it, because the
probe meets the same group. Both halts mean the namespace needs images:
enable `changeStreamPreAndPostImages` for it (through ops-run, #3042) and
re-seed. A namespace without images is already a D4 exit blocker.

## Field-group ownership

After a flip, Postgres owns some field groups and the reverse mirror copies
them back to Mongo (#3016, ADR-0002); forward apply then writes only the
groups Mongo owns (plan §7.1 and §8.1, `src/apply/ownership.ts`). The applier
takes an `ownership` option: one V1 split spec per namespace (the
`MirrorSpec` of `src/reverse/enqueue-trigger.ts`), checked against the
contract's model when the applier is built (each field in one group, and
every field `_null_present` records named in its own group's
`presenceNames`), and an optional owned-event sink. The D2 codec columns go
with what they carry: `<c>_neg_zero` and `<c>__subtype` with the group of
column `<c>`, and `_extra_bson` with `_extra_ejson` and `_extra`. A spec
that lists one in another group is refused (`ownership-spec-field-split`,
`ownership-spec-extras`), and one it does not list belongs to that group, so
no codec column is unowned or written from the side that does not own its
value. Without the option
nothing below runs. With it and no ownership or pause rows, every group
writes exactly what it wrote before.

Each group's transaction reads `sync.ownership` and `sync.forward_pause` for
its namespaces once, after the checkpoint row lock. A group is withheld when:

- its owner is `pg`;
- it is paused (`pauseForward`, plan §8.1 flip step 3, before the trigger and
  outbox check and the flip). The pause takes the checkpoint row lock first,
  so it waits for the group transaction in flight, and every later group
  reads it. A pause lifted without a flip leaves what it withheld unapplied:
  that needs the per-group re-seed (§7.3);
- its owner is `mongo` with a `since_token` (a flip back at `T_rb`) that the
  bridge has not yet committed as a group's resume token. The group at
  `T_rb` and every one before it stay withheld; each later one applies,
  whatever the restart point. The rollback must set `since_token` to a token
  the bridge commits, its checkpoint once the last mirror write is applied.
  A `T_rb` that is no group's token (an event's token inside a group, say)
  would withhold the group for good, so a group whose clusterTime is later
  than the one `T_rb` carries halts with `ownership-since-token-missed`
  while `T_rb` is uncommitted. A token without a readable clusterTime (not
  a server token) cannot be placed and stays withheld.

A split document is written in its owned groups only: a withheld group's
columns and child tables are left as stored, and so is its fields'
`_null_present` membership, so the capture triggers see no change and
enqueue nothing. A split namespace's `raw.docs` stays forward-written.
Three writes halt rather than leave the row undecodable or wrong:

- a new document (no stored row) while a withheld group has a `<f>_state`
  column, which would stay NULL, and NULL is no D1 state
  (`owned-group-insert`). A new document whose withheld groups are scalars
  only is written with those fields absent. Who creates documents in a
  split namespace is still a founder question;
- a withheld field whose Mongo value D1 keeps in the extras (a type its slot
  cannot take, or a repeated name), in `_extra_ejson` or in the envelope
  `_extra_bson`, while the extras are Mongo-owned: the row would hold the
  name typed and in the extras (`owned-field-in-extras`);
- a Mongo-owned field whose value D1 keeps in the extras while the extras
  are Postgres-owned: the write would leave it out with them, and Postgres
  would stop matching Mongo for a field Mongo owns
  (`field-in-withheld-extras`).

When every group is withheld, no typed row is written and `raw.docs` is left
as it was (§7.2 freezes it when the last group flips); the outcome counts
such documents as `frozen`. A delete is the exception: it still deletes the
document's `raw.docs` row and logs it in `sync.delete_log` (§11.2 gives
`raw.docs` "Delete events + scan" as its erasure path); the typed row stays
Postgres's. A delete of a split document whose row Postgres still holds
halts with `owned-group-delete`, because applying it would delete the
PG-owned groups and skipping it would keep the Mongo-owned ones. The echo of
a Postgres delete (the row already gone) applies to `raw.docs` as before and
deletes the Mongo-owned groups' child rows, which D1 has no foreign keys to
take.

The sink hears every event on a namespace with a withheld group, inside the
group's transaction and in stream order: the namespace, the raw documentKey
(for an HMAC), the operation, the group's resume token and clusterTime, the
withheld top-level fields it changed with their groups, and the raw
post-image (null for a delete). An update's fields come from its
`updateDescription`, an insert's or replace's from comparing its rows with
the stored row (column text under the column's own type, `_null_present`
membership and child rows), a delete's are every withheld field. The grouper
attaches each group's per-event `changes` to `TxnGroup`, which the applier
already reads, so a group from the run loop is one event per change. A group
built without `changes` still hears one event per folded document. A sink
throw halts the group. The echo matcher (V4) and the stray-write detector
(V5) consume it. When ownership is configured, that sink is the stray-write
detector: a stray is inserted in `sync.stray_writes` in the same transaction.

Grants (#3015): the bridge role needs SELECT on `sync.ownership` and
`sync.forward_pause` (both are revoked from PUBLIC). A role that pauses
needs USAGE on schema `sync`, SELECT, INSERT and DELETE on
`sync.forward_pause`, and only `GRANT SELECT (id), UPDATE (updated_at) ON
sync.checkpoint` for the row lock: a table-level UPDATE would let it
rewrite `resume_token`, `state` and `writer_epoch`, the bridge's fences.

The flip and rollback planners (V6) must:

- take the checkpoint row lock (or pause first) before any ownership write;
- delete the group's `sync.forward_pause` rows in the transaction that
  writes its ownership row (the flip, or the flip back at the latest),
  under the checkpoint row lock. A pause row left from flip step 3 keeps
  the group withheld after a flip back to `mongo`, silently: no halt. The
  sink, when ownership is configured, records the withheld events while the
  pause holds; deleting a pause row left behind is still the planner's job;
- set a flip back's `since_token` from `sync.checkpoint.resume_token` once
  the last mirror write is applied;
- refuse a flip while no sink is wired: with none, events on withheld
  groups are skipped without a report. The run wires a sink when ownership
  is configured; the planner itself is not this slice.

The wiring (V5b) is in `connect.ts` when `ConnectParts.ownership` is set
(the same mirror specs, each group's paths, and an injected HMAC key of at
least 32 bytes). The `sync-bridge` binary does not set it, so a run with no
ownership option matches one from before this slice. When it is set:

- `connectPorts` passes those specs and the stray sink to the run loop's
  applier, and `probeHalt`'s `ProbeParts.ownership` passes them to the
  probe's applier. The probe's transaction rolls back, and the sink writes
  only through `tx`, so a probe leaves no stray row;
- `init` creates `sync.ownership` (`applyReverseSchema`), `sync.forward_pause`
  (`applyForwardPauseSchema`), the ledger and stray tables the sink's
  statements need (`applyMirrorWritesSchema`, `applyStrayWritesSchema`), and
  installs V1's capture triggers (`installEnqueueTriggers`) from the same
  specs. `run` and `clear-halt` run no DDL. If any of those four tables is
  missing they refuse, value-free, as not initialised, before the first
  group: without `sync.ownership` or `sync.forward_pause` every group would
  halt. `init` on a store that already has a checkpoint still applies this
  DDL, as it applies a missing control column, and then refuses a second
  checkpoint row;
- a missing or short HMAC key refuses with USAGE before any client connects.
  The key is injected by the caller and never logged;
- the grouper attaches per-event `changes` to `TxnGroup`;
- after each committed group the run calls `sendPages`, so a stray pages
  once as `reverse.stray-write` (a lost row, if one is already stored, as
  `reverse.lost-write`). A failure is a value-free line and the next group
  still applies.

`recordLost`, `purge` and the lost-write recheck against Mongo are not on
the run loop: the 5-minute tick is the source-check clock, not a stray
scheduler. The consumer start (W1) and the flip and rollback planners (V6)
are not this slice. A real echo race on rs0 still needs the consumer.

## Evidence exports

The applier adds each group's CRUD events per (namespace, operation) to
`sync.stream_counts` in the group's own transaction. `node
bin/export-evidence.ts --environment <preview|production> --out <dir>` reads
the store (and `listCollections` on the source) read-only and writes two files
in exactly the schemas `scripts/migration/d4-exit-status.mjs` accepts
(runbook section 10):

- `bridge-metrics-<environment>.json`, `d4-bridge-metrics/v1`: dead letters,
  namespaces without images and unresolved unmapped events;
- `coverage-stream-<environment>.json`, `d4-coverage/v1` with source `stream`:
  the cumulative counts per collection and operation.

The names are fixed, so each export replaces the last: the tracker sums every
coverage file it reads, and a stale copy beside a new one would count twice.
A `RESEED_REQUIRED` store still gets both files, with one dead letter, and the
export exits 3, so an earlier export from before the resume point was lost
never stays the newest. If an export of a store that is not `STREAMING` fails
(exit 4), it removes the earlier `bridge-metrics-<environment>.json` instead,
so the tracker finds no metrics rather than a stale zero.
Files are written in full to a temporary name and renamed into place, with
mode 600. They hold names and counts only.

## Least privilege

The bridge's Postgres role, `bridge_rw` (`packages/db/roles/roles.sql`), owns
nothing and needs only the grants in
[`test/support/bridge-rw-grants.sql`](test/support/bridge-rw-grants.sql)
(#3020). That file is the privilege-shape reference for the grants
`packages/db/src/roles/bridge-rw-grants.ts` embeds in `roles.sql` (#3026),
including codec columns. Table GRANTs are existence-guarded, so an empty
database still applies; `init` still needs the schema owner to create the
objects first (runbook section 9).

- **The schema owner applies the DDL.** `src/state/sync-schema.sql` and then
  `src/state/control-schema.sql` create the `sync` and `raw` schemas, the
  bridge's tables and its control columns. Postgres checks the CREATE
  privilege on the database or schema, or the table's ownership, before it
  looks at `IF NOT EXISTS`, so every one of those statements fails for
  `bridge_rw` with SQLSTATE 42501 even when its object exists (the suite below
  shows it statement by statement). The owner (the D1 final migrator) applies
  both files, in one transaction, with the D1 DDL, and then the grants.
- **`init` only records the bounds.** It reads `pg_catalog`, which PUBLIC may
  read, for every schema, table and column the two files create. When all
  exist it runs no DDL and only inserts the checkpoint row. When one is
  missing it runs the whole DDL in one transaction: as the owner that creates
  what is missing, as before; as `bridge_rw` it fails with 42501, rolls back,
  writes nothing and exits 4 (`could not connect or prepare the targets
  (SqlError)`), and the owner applies the files first. So a new control
  column reaches a live store through the owner before the next deploy.
  When ownership is configured, that same `init` also applies the stray
  sink's tables and V1's capture triggers (the wiring section above). `run`
  and `clear-halt` still emit no DDL; they refuse if those tables are missing.
- **What the grants are.** USAGE on `sync` and `raw` (the manifest grants
  those two to `bridge_rw` only), and on the domain schemas, which in
  production come through `domain_usage`. On the bridge's tables, only what
  its statements need: `sync.checkpoint` SELECT, INSERT and UPDATE (never
  DELETE); `sync.checkpoint_history` SELECT and INSERT (append-only);
  `raw.docs` SELECT, INSERT, UPDATE and DELETE; `sync.delete_log` and
  `sync.image_rebuilds` INSERT only; `sync.unmapped_events` SELECT and
  INSERT; `sync.stream_counts` and `sync.money_conversion_anomalies` SELECT,
  INSERT and UPDATE; USAGE on the two serial sequences; EXECUTE on
  `pg_current_wal_insert_lsn()`. On each Mongo-owned typed table,
  column-level SELECT, INSERT and UPDATE on every column except
  `_migrated_at` and `_row_hash` (the loader's and the compare's), and
  DELETE; a child table, which is replaced and never upserted, gets no
  UPDATE. No TRUNCATE, REFERENCES, TRIGGER, grant option or ownership. The
  file's header lists what the role relies on through PUBLIC (CONNECT, the
  other built-in functions, catalog reads) and what it does not cover (the
  reverse mirror's tables, #3016). Its typed tables are fixture examples:
  #3026 generates the column lists from the D1 draft CREATE TABLE statements.
- **The proof.** `test/support/least-privilege-suite.ts` has the owner create
  the schema, the D1 money register and two contracted tables, grants a role
  exactly the fixture, and runs as that role, through `main()` and the real
  `connectPorts` composition: `init`, `run` (typed upserts and child rows, a
  money anomaly, a rebuilt post-image, an unmapped event, deletes, a
  duplicate group and a halt), `clear-halt` with its rolled-back probe, `run`
  again and `export-evidence`. A grant the run needs and the fixture lacks
  fails it with 42501; one case removes a grant to show that, and others show
  the role refused DDL, history rewrites and columns outside its grants.
  `test/least-privilege.test.ts` runs the suite on PGlite and checks the
  fixture itself: plain GRANTs to `bridge_rw` only, every table and sequence
  `sync-schema.sql` creates, and each typed table column by column as the D1
  emitter writes it. `test/pg/least-privilege.pg.test.ts` runs the suite on
  Postgres 18 with the bridge connecting as the role itself.
- **The writer lock runs as the role on both tiers.** The lock's
  confirmation reads `pg_database`, which every PostgreSQL 18 server lets
  PUBLIC read. PGlite 0.5.8 (PostgreSQL 18.3) does too; PGlite 0.3.16 did
  not, and its harness ran the lock's statements as the superuser.
- **UNVERIFIED on PlanetScale:** whether its default role may grant EXECUTE
  on a `pg_catalog` function. The suite revokes `pg_current_wal_insert_lsn()`
  from PUBLIC first, so the fixture's grant is what lets the applier read the
  WAL position.

## The lag-0 barrier wait

Lag 0 in the plan (§8 step 2, §8.1 flip step 1, §9.4 T+15) means a
`sync_barrier` document written by `ops_barrier` has been applied: every write
committed before it is then in Postgres. ops-run's `sync-barrier` step
([apps/ops-run/README.md](../ops-run/README.md#the-sync-barrier)) inserts one
`{_id, at}` document and prints `applied: barrier_id <id>` and
`applied: operation_time Timestamp(<t>, <i>)`.
`waitForBarrier(sql, {database, id, clusterTime}, {timeoutMs})` in
`src/flip/barrier.ts` waits for it; `parseOperationTime` reads the printed
time.

- **Applied** means, in one `SELECT` (one snapshot): the barrier's `raw.docs`
  row, keyed by the BSON of `{_id: <id>}`, at or past the barrier's
  clusterTime, and the last `sync.checkpoint_history` row at or past it too.
  `sync_barrier` has no code contract (`packages/db/contracts/code`), so the
  applier writes it to `raw.docs` only, in the group's own transaction. A row
  written outside the stream, with the checkpoint behind it, is not lag 0.
- **The database is a parameter**: which database holds `sync_barrier` is a
  founder fact (#3177 question 4), named by the caller as ops-run names it in
  `OPS_RUN_MONGO_URI`.
- **Bounded.** It reads every `intervalMs` (500 ms by default) until
  `timeoutMs`, at most an hour, and each read must answer within what is left
  of `timeoutMs`, so a read that hangs (a partition, a lock queued behind
  DDL) ends the wait at the bound too; that read is not cancelled, and its
  late answer is dropped. It resolves to `{lag: 0, appliedAt,
  checkpointAt, waitedMs, polls}`, or rejects with a `BarrierError` whose
  message is its code: `barrier-timeout` at the bound (a stopped or lagging
  bridge), `barrier-halted` or `barrier-reseed-required` at once, even when the
  barrier was applied before the halt, because the flip must not go on over a
  halted bridge, `barrier-not-initialised` without a checkpoint row, and
  `barrier-invalid`, before any read, for a database, id, clusterTime or bound
  outside its shape. A failed read rejects with its `SqlError` (a SQLSTATE
  only). The id is never printed.

`test/barrier.test.ts` covers each outcome on PGlite with the real applier.
`test/rs0/barrier.rs0.test.ts` runs the bridge through `main()` on the real
ports, holds the barrier's group before it is applied, and shows the wait
polling without lag 0 until that group commits; then, with the bridge stopped,
a new barrier times out with `barrier-timeout`.

**The command.** `sync-bridge wait-barrier` (`src/flip/wait-command.ts`) runs
that wait as a one-off. `bin/sync-bridge.ts` dispatches it before `main()` and
builds no paging or dead-man hooks for it; `main()` itself refuses
`wait-barrier` as a usage error. It reads `SYNC_BRIDGE_PG_URL` only, under the
same rules as the other commands, and opens one Postgres connection
(`application_name` `sync-bridge-wait-barrier`). The barrier id, the printed
`operation_time`, the bound and the application database come from argv: `--id`
(ops-run's `barrier_id`, never printed), `--operation-time` (`Timestamp(<t>,
<i>)` or `<t>:<i>`), `--timeout` (1 to 3600 seconds) and `--database` (the
Mongo database that holds `sync_barrier`; `admin`, `local` and `config` are
refused). `--json` prints `{lag: 0, applied_at, checkpoint_at, waited_ms,
polls}` on stdout; otherwise five value-free lines. The flip planner
(`src/flip/flip.ts`) still calls `waitForBarrier` as its first step.

| Exit | `wait-barrier` |
| ---- | -------------- |
| 0    | The barrier is applied: lag 0. |
| 2    | A usage or configuration refusal, or `barrier-invalid` (a database, id, clusterTime or bound outside its shape). Nothing was read, or the wait refused the input before polling. |
| 3    | The store is `RESEED_REQUIRED` (`barrier-reseed-required`). |
| 4    | The checkpoint could not be read, the target could not be prepared, or the store is `HALTED` (`barrier-halted`). |
| 5    | Not initialised: no checkpoint row, or no `sync.checkpoint` table or a column `init` adds (42P01, 42703). |
| 7    | The barrier was not applied before `--timeout` (`barrier-timeout`). |

## Value safety

Logs and errors carry codes, namespaces, counts, operator names and archive
timestamps only: never a document value, a document id, a connection string, a
host, a user or a password, an archive key, a paging or dead-man URL, and never
a driver error message (an E11000 message quotes the
duplicate key). The parsed connection strings are non-enumerable, so
`JSON.stringify` and `util.inspect` of the config never show them. Each target
is identified by a `fingerprint`: 16 hex characters of sha256 over the scheme,
the sorted lower-cased hosts (default port made explicit) and the database. It
is equal for the same target whatever the credentials, options or host order,
and it never contains a host name. The unit tests plant sentinel credentials
and hosts and assert that none reaches an error, the printed config, stdout or
stderr.

## Tests

Four tiers, plus the §14.2-B case registry check. Only the first tier runs
in `ci.yml` and pre-push.

```bash
# Unit: config guards, exit codes and fakes; the applier on in-process PGlite;
# the single-writer suite through main() on PGlite with an in-memory lock table;
# the least-privilege suite as a role holding only the grants fixture; the
# reverse service on PGlite with the Mongo double, a real SIGTERM included;
# the caught-up heartbeat's store and run on PGlite (test/caught-up.test.ts).
npm run test -w @gogocash/sync-bridge
npm run typecheck -w @gogocash/sync-bridge

# rs0: against a throwaway local mongod 8.0.28 replica set, including the
# empty-oplog fallback, a real clear-halt probe, the §7.3 Timestamp(1,1)
# drill, the dead-man's lag gate on a backlog over 60 s old (it waits
# about a minute on the server's clock), the lag-0 barrier wait and the
# source checks (the contracted-collection assertion, and the 5-minute image
# and window checks on a clock that moves a minute per batch) through main()
# with the real ports and PGlite, status on a backlog (its lag, a timed-out
# wait, and --wait-lag-zero and --wait-past returning only after the bridge
# committed it), the raw-BSON fidelity corpus (below), and reverse-run with
# the production composition (a drain, an E11000 halt, a HALTED start, the
# outbox-age gate and an unreachable mongod), and reverse-clear-halt's
# read-only checks (a holder, a swap, an oversize image, collation, sparse
# and partial indexes) through to a production clear and the drain.
SYNC_BRIDGE_TEST_MONGOD=~/Developer/gogocash-worktrees/mongodb/mongodb-macos-aarch64--8.0.28/bin/mongod \
  SYNC_BRIDGE_REQUIRE_MONGO=1 npm run test:rs0 -w @gogocash/sync-bridge
# or against a running replica set (the harness initiates it when asked), plus
# a fresh auth-enabled one for the bridge_cdc privilege test (below):
SYNC_BRIDGE_TEST_MONGO_URI='mongodb://127.0.0.1:27017/?replicaSet=rs0&directConnection=true' \
  SYNC_BRIDGE_TEST_AUTH_MONGO_URI='mongodb://127.0.0.1:27018/?directConnection=true' \
  SYNC_BRIDGE_TEST_MONGO_INITIATE=1 SYNC_BRIDGE_REQUIRE_MONGO=1 npm run test:rs0 -w @gogocash/sync-bridge

# Postgres engine: against a disposable Postgres 18, including the
# single-writer suite with the bridge's own lock session and two real sessions,
# and the least-privilege suite as a LOGIN role holding only the grants fixture
# (the URL's user must be able to create databases and roles).
SYNC_BRIDGE_TEST_PG_URL='postgres://postgres@127.0.0.1:5432/postgres' \
  SYNC_BRIDGE_REQUIRE_PG=1 npm run test:pg -w @gogocash/sync-bridge

# e2e crash tier (#3018): kill -9 at every stage on rs0 and a file-backed
# PGlite, or on Postgres 18 when SYNC_BRIDGE_TEST_PG_URL is set (the
# terminate cases need it and are skipped on PGlite). A few minutes.
SYNC_BRIDGE_TEST_MONGOD=~/Developer/gogocash-worktrees/mongodb/mongodb-macos-aarch64--8.0.28/bin/mongod \
  SYNC_BRIDGE_REQUIRE_MONGO=1 npm run test:e2e -w @gogocash/sync-bridge

# §14.2-B case registry (#3018): every plan case has an entry, and every test
# an entry names is still defined in the three tiers above. No engine.
npm run test:conformance -w @gogocash/sync-bridge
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

### e2e crash tier

`test/e2e/` runs the bridge as separate processes
(`test/support/stage-child.ts`: `main()` with the real `connectPorts`
composition, and a 0 s pre-open margin because a test replica set holds no
24 h of oplog), kills them with SIGKILL and restarts them on the same
targets. No fault-injection path ships in `src/`: the cut points come from
the seams `main()` already has (`test/support/stages.ts`).

| Stage                | Where the process dies                                                   |
| -------------------- | ------------------------------------------------------------------------ |
| `after-preopen`      | the pre-open check passed; no stream is open                             |
| `after-batch`        | a batch arrived; the grouper has not seen it                             |
| `after-group-closed` | a group closed; it is not applied                                        |
| `tx-stmt-<k>`        | after statement k of a group's transaction (every k of every group)      |
| `before-commit`      | after the transaction's last statement, before COMMIT                    |
| `commit-ack-lost`    | after COMMIT returned, before the applier sees it                        |
| `after-apply`        | after apply() returned, before the dead-man beat                         |
| `after-beat`         | after the beat                                                           |
| `after-halt-mark`    | after the store was marked HALTED, before the page                       |
| `after-probe`        | `clear-halt`: after the rolled-back probe, before the clear              |
| `after-clear`        | `clear-halt`: after the clear landed, before the page and ledger draft   |

The in-transaction stages are numbered by statement, so a statement the
applier adds later is killed after too. The walk test kills after every
statement of every group, one group at a time, learning each transaction's
length by reaching past it (the child exits 13 before COMMIT when the
statement it should die after never comes). Its completeness check is a
traced dry run on a second store over the same database: the walk must match
the dry run's statements group for group, and the dry run (with one halt and
one `clear-halt`) must reach every port stage, each of which has its own kill
test.

The workload is synthetic and covers 3 updates in one transaction, insert
then update, insert then delete, an unordered `insertMany` batch,
`updateMany`, replace, delete, `createIndexes`, a collection created inside a
transaction, the siwenonces contract (typed rows), an exclude-ephemeral
collection and a collection without images (every update rebuilt from its
delta). After every restart the oracle compares the backend with the source
as of the last committed group: `raw.docs` bytes equal a raw snapshot `find`
at that clusterTime, typed rows match `raw.docs`, every delete is in
`delete_log`, `stream_counts` equal the per-(ns, op) counts of an
independent change-stream read, `unmapped_events` hold each expanded event
once, `checkpoint_history` never goes back or repeats a token, and the
checkpoint is at the last history row's token. The same file covers an
ambiguous COMMIT that landed (`ack-lost`), one that never landed and a
backend lost mid-group (Postgres only: `pg_terminate_backend` of the bridge's
own session, the direct-connection half of a primary failover), every group
delivered twice, and a checkpoint rewound to an older history row.
`checkpoint_history.seq` may have gaps after a kill: `nextval` is not
rolled back and crash recovery skips cached values, so the oracle checks
order and tokens, not contiguous numbers.

### Soak

The kill-and-resume soak (#3020 S5, done-when "a 1 h kill-and-resume is
proven on rs0") reuses the e2e stage child and oracle
(`test/soak/soak.ts`). A seeded synthetic workload writes continuously
(`test/soak/workload.ts`: inserts, unordered batches, `$set`, `$unset`,
`$inc` and `$push` updates, replaces, deletes, small `updateMany` bursts and
2-5-op transactions, on a collection with images, one without, the
siwenonces contract and an excluded collection), while one bridge process is
SIGKILLed from outside at seeded random times and restarted at once. At the
end the writes stop, an end marker is written, the bridge is killed a last
time, and a fresh one must catch up to the marker and exit 0. The verdict
(`test/soak/plan.ts`) is PASS only with 0 diffs (byte for byte, and under
`equivalentV1`), nothing missing or extra, matching typed rows, the oracle's
history and count checks, at least one delta rebuild, the store `STREAMING`,
no halt or re-seed exit, a restart after every kill, at least the planned
minimum of kills (`floor(duration / kill-max)`), and no failed write. The
report is value-free (an allowlist of keys; codes, counts and namespace
names only) and is written with mode `0600`.

A 40 s soak and a tampered-row negative run in the rs0 tier
(`test/rs0/soak.rs0.test.ts`). The command is short by default and is never
part of pre-push, `ci.yml` or the conformance workflow:

```bash
# A few minutes (defaults: --duration 180 --kill-min-s 10 --kill-max-s 40 --rate 20).
SYNC_BRIDGE_TEST_MONGOD=~/Developer/gogocash-worktrees/mongodb/mongodb-macos-aarch64--8.0.28/bin/mongod \
  npm run soak -w @gogocash/sync-bridge -- --seed 1

# The 1 h done-when run: a kill every 1 to 12 minutes (at least 5).
SYNC_BRIDGE_TEST_MONGOD=~/Developer/gogocash-worktrees/mongodb/mongodb-macos-aarch64--8.0.28/bin/mongod \
  npm run soak -w @gogocash/sync-bridge -- --duration 3600 --seed <n> \
  --kill-min-s 60 --kill-max-s 720 --out "$TMPDIR/soak-3020.json"
```

The store is a file-backed PGlite under the temp directory, or a fresh
database on `SYNC_BRIDGE_TEST_PG_URL` (a loopback Postgres, never argv) for
the real-engine variant. The rs0-tier soak picks its store the same way, and
the [conformance workflow](#conformance-workflow) gives it the URL, so there
it runs on postgres:18. Exit 0 is PASS, 1 FAIL, 2 a bad invocation. The 1 h
result (verdict, kills, diffs) is recorded on #3020.

### bridge_cdc privileges

[`test/rs0/bridge-cdc-privileges.rs0.test.ts`](test/rs0/bridge-cdc-privileges.rs0.test.ts)
(#3020, #3015) checks the G6 `bridge_cdc` role that
`scripts/migration/lib/g6-roles.mjs` generates against everything the bridge
reads, on a replica set with access control on. It applies the whole role
plan with the generator's own commands, creates a user holding `bridge_cdc`,
and runs the bridge's read paths as that user: the pre-open check with the
contracted-collection assertion, the change stream with the §7 options and
`$changeStreamSplitLargeEvent` (an update with a post-image, one without, an
expanded `create` event and an event split over 16 MiB), the snapshot read
that proves a rebuilt post-image, the 5-minute checks' window and
image-option reads (with `maxTimeMS`), and the `listCollections` scan of
`export-evidence`. The driver's command monitor
records every command those paths send, and the test prints a value-free
table of them: step, command, database class, and `PASS` or the server's
code. It also checks that the role still cannot write, run
`setClusterParameter` or read another database.

On mongod 8.0.28 the role as generated lacks two of the privileges:

| Step              | Command                                                | Privilege it needs                           | In the G6 plan | As generated                                                                             |
| ----------------- | ------------------------------------------------------ | -------------------------------------------- | -------------- | ---------------------------------------------------------------------------------------- |
| `pre-open`        | `hello`, `buildInfo`                                   | none                                         | n/a            | PASS                                                                                     |
| `pre-open`        | `getClusterParameter` (`changeStreamOptions`)          | `getClusterParameter` on `{ cluster: true }` | no             | FAIL 13: the check refuses with `PREIMAGE_CONFIG_UNREADABLE`, so the bridge cannot start |
| `pre-open`        | `find` on `local.oplog.rs`                             | `find` on `local.oplog.rs`                   | yes            | not reached (PASS with the delta)                                                        |
| `pre-open`        | `listCollections` (`nameOnly: true`): the assertion    | `listCollections` on the database            | no             | not reached (PASS with the delta)                                                        |
| `stream`          | `aggregate`, `getMore`, `killCursors`                  | `changeStream` and `find` on the database    | yes            | PASS                                                                                     |
| `image-read`      | `find` with readConcern `snapshot` and `atClusterTime` | `find` on the database                       | yes            | PASS                                                                                     |
| `checks`          | `getClusterParameter` (`changeStreamOptions`)          | `getClusterParameter` on `{ cluster: true }` | no             | FAIL 13: the window check prints a failure line (`PREIMAGE_CONFIG_UNREADABLE`)           |
| `checks`          | `find` on `local.oplog.rs`                             | `find` on `local.oplog.rs`                   | yes            | not reached (PASS with the delta)                                                        |
| `checks`          | `listCollections` (`nameOnly: false`)                  | `listCollections` on the database            | no             | FAIL 13: the image-option check prints a failure line                                    |
| `export-evidence` | `listCollections` (`nameOnly: false`)                  | `listCollections` on the database            | no             | FAIL 13: the export exits 4 (`scan-failed`) and writes nothing                           |

This settles two reads left UNVERIFIED elsewhere: the `changeStreamOptions`
read of the production runbook's credentials table (section 9) and the
`listCollections` of #3214's open question 3. The generated role grants
neither. No bridge code path sends `serverStatus` or `replSetGetStatus`. The
oplog window metric, for which the plan names `clusterMonitor` or `find` on
`local.oplog.rs`, is [out of scope](#out-of-scope).

The proposed delta for #3015 follows. It is not applied to `g6-roles.mjs`,
whose rule is that no role reaches the cluster, so adding the cluster
privilege is the G6 owner's decision:

```json
{
  "role": "bridge_cdc",
  "add": [
    { "resource": { "cluster": true }, "actions": ["getClusterParameter"] },
    { "resource": { "db": "<app database>", "collection": "" }, "actions": ["listCollections"] }
  ]
}
```

The test reads this block. The plan alone must fail exactly the commands the
added actions name, with code 13, and the plan plus this delta must pass
every command. So a grant added to `g6-roles.mjs`, or a new bridge command
the role lacks, fails the test until this block matches. `getClusterParameter`
reads only; it does not include `setClusterParameter`, which the test checks
stays refused. `listCollections` with `authorizedCollections` would need no
grant only with `nameOnly: true`, which leaves out the `options` the scan
reads. The startup assertion's `nameOnly` read does not send it either: the
image-option check and the export need the grant anyway, and without it the
assertion's refused read halts `run` at start (`Unauthorized`, kind
`server`), so a missing grant shows before the first 5-minute check.

With `SYNC_BRIDGE_TEST_MONGOD` the test starts its own mongod with `--auth` and
a random keyFile. Otherwise `SYNC_BRIDGE_TEST_AUTH_MONGO_URI` names a loopback
mongod started with `--replSet rs0 --auth --keyFile` that holds no user yet:
over the localhost exception the harness initiates rs0 and creates a
break-glass root user whose random password stays in the test process, so
each run needs a fresh server. Without either it skips, and with
`SYNC_BRIDGE_REQUIRE_MONGO=1` it fails.

### Raw-BSON fidelity corpus

[`test/rs0/fidelity.rs0.test.ts`](test/rs0/fidelity.rs0.test.ts) (#3018,
plan §14.2-B "raw-BSON fixtures") streams a curated corpus
([`test/support/fidelity-corpus.ts`](test/support/fidelity-corpus.ts)) through
the bridge: every BSON type including the deprecated ones (DBPointer, Symbol,
Undefined, code with scope, MinKey, MaxKey), binary subtypes 0 to 8 and 0x80,
Decimal128 edges and non-canonical encodings, `-0.0`, NaN payloads, the
number 1 as int32, int64, double and Decimal128 side by side, stored field
order, integer-like, empty, dotted and `$` names, 100 levels of nesting,
`_id`s of nine types besides strings, invalid UTF-8 and a document 4 KiB
under 16 MiB. The documents are
built byte by byte with packages/data-model's raw-bson-writer and sent to
mongod as OP_MSG sequences over the loopback socket, so the driver never
re-serializes them; each has its `_id` first, as mongod stores it.

- **Raw path:** on a collection with no contract, `raw.docs` holds the bytes
  written, and those are the bytes mongod stores.
- **Typed path:** each entry's values ride as extra fields of a `siwenonces`
  document. The entry names the outcome: `exact`, where `_extra_ejson` holds
  the text toPg writes and it decodes back to the source elements, or the
  halt `column-not-in-ddl`, where the values need `_extra_bson`, which has no
  column until #3026 (NUL or invalid UTF-8 strings, Undefined, DBPointer,
  dates outside the JS range, non-canonical Decimal128, NaN payloads,
  integer-like, dotted and `$` names). A different outcome fails the test.
- **Delta rebuild:** on a collection without images, a `$set` on every
  document arrives without a post-image, is rebuilt from the `raw.docs` base,
  verified against the source and stored as the source's bytes.

mongod 8.0.28 refuses a subtype-7 binary that is not a valid BSON column
(code 378), so the corpus holds a one-value column.

### §14.2-B case registry

[`test/conformance/cases.ts`](test/conformance/cases.ts) (#3018) maps every
case of the plan's
[§14.2-B suite](../../docs/migration/zero-loss-plan.md#142-conformance-and-chaos)
(capture and apply, reverse mirror, fidelity, ops, model test) to the tests
that prove it, or marks it `pending` or `n/a` with a reason. A test is named
by the (file, name) pair `node:test` reports for it, and only tests of the
conformance workflow's tiers (rs0, Postgres and e2e) count. In that workflow
an rs0 test proves the Mongo side on mongod 8.0.28, and its Postgres side
runs on PGlite unless the test takes `SYNC_BRIDGE_TEST_PG_URL`: the soak
does, so the model case runs on postgres:18, while the fidelity corpus's
`raw.docs` and typed checks run on PGlite. Postgres-tier tests run on
postgres:18 and e2e tests on both. A unit-tier test proves the logic, so it
is named in a pending reason, never as coverage.
When only part of a case is proven, the case has several entries, each
saying which part: the A1 primary failover's direct-connection half is
covered, and its PgBouncer half is pending spike S1. The PG-native µs /
newObjectId reverse through `toMongoCodec` is covered
(`fidelity.pg-native-timestamps-objectids`); exact compare = 0 stays
pending as `fidelity.pg-native-compare` (#3017).

`test/conformance/registry.test.ts` fails when a plan case has no entry, when
an entry answers no plan case (the plan was reworded), or when a test an entry
names is no longer defined (renamed, removed, or moved out of the tiers'
files). It lists the tests without running them
(`test/conformance/list-tests.ts`): a child process imports every file of
`test:rs0`, `test:pg` and `test:e2e`, read from `package.json`, with
`node:test` replaced by a recorder, and with a placeholder loopback Postgres
URL so the Postgres suites register; nothing connects to it.

The conformance workflow turns a run into evidence. Each tier runs with
[`test/conformance/case-reporter.ts`](test/conformance/case-reporter.ts) next
to `spec`, which writes one JSON line per top-level test: the test file that
ran it, its name and `pass`, `fail`, `skip` or `todo`, never an error, skip
reason or output. [`test/conformance/summary.ts`](test/conformance/summary.ts)
reads the three files against the registry and writes the step summary: the
commit tested, the PR head, the run id, the mongod and Postgres image pins as
the containers report them, a row per tier and per case, the pending and
`n/a` reasons, and for the `d4-conformance-14-2-b` ledger entry (production
runbook section 11) a `post_counts` line and the entry's result: PASS only
when the verdict is PASS and no case is pending, since a run with pending
cases is not the whole suite. Test names stay out, and a run
field that is not a commit sha, a digest-pinned image or a run id prints as
`unrecognized`. A covered case is `PASS` only when every test it names ran
and passed. It is `FAIL` when one failed, `NOT RUN` when one has no result,
and `SKIPPED` when one skipped or is todo. The summary exits 1, failing the
job, unless every tier wrote a well-formed file and every covered case is
`PASS`, so a run cannot pass with a registered test failed, missing or
skipped.

### Conformance workflow

[`.depot/workflows/sync-bridge-conformance.yml`](../../.depot/workflows/sync-bridge-conformance.yml)
runs the rs0 and Postgres tiers on a PR that touches this workspace, the
workflow, `package-lock.json` (the pg and mongodb driver closures),
`packages/data-model`, `packages/db` or `packages/money` (the D2 transforms,
the D1 DDL and the money codec the applier binds against),
`scripts/migration/lib` or `scripts/check-migration-ledger.mjs` (the
archive-age helper and the ledger checker the bridge imports) or
`docs/migration/zero-loss-plan.md` (the §14.2-B list the case registry
reads), and on manual dispatch; it has no schedule. It starts the
`docker-compose.e2e.yml` mongod pin (`mongo:8.0.28@sha256:5351bff2…`) as `rs0`
and `postgres:18.6@sha256:d74eeac9…` with the C.UTF-8 builtin locale, both on
the runner's loopback, after the hidden-code scan and `npm ci
--ignore-scripts`, and the [case registry](#142-b-case-registry) check before
any container starts. Every mongod runs with
`GLIBC_TUNABLES=glibc.pthread.rseq=1`, the SERVER-121912 workaround the
Railway mongod and `capture-probes.yml` use
([railway-mongo-replica-set.md](../../docs/railway-mongo-replica-set.md)). It sets both `REQUIRE` variables, has `contents: read` and
no secrets, uploads no artifact, and removes the containers with
`docker rm -f -v` under `if: always()`. For the
[bridge_cdc privilege test](#bridge_cdc-privileges) it also starts the same
image with `--auth` and a keyFile made inside the container, on the host
network bound to `127.0.0.1:27018`, because a published port does not reach
the localhost exception; the rs0 tier names it in
`SYNC_BRIDGE_TEST_AUTH_MONGO_URI`. The rs0 tier also gets
`SYNC_BRIDGE_TEST_PG_URL`, so its [soak](#soak) stores into the Postgres
container; the other rs0 tests keep their Postgres side on PGlite. After the
Postgres tier it runs the
e2e crash tier against both engines with both `REQUIRE` variables (job
timeout 30 minutes). Each tier writes its results file, and a last step under
`if: always()`, before the cleanup, writes the §14.2-B step summary.
`scripts/ci-workflows.test.mjs` pins all of it, including the exact Postgres image string, so changing the digest
means changing the pin in the same review. The pin cannot prove a digest is
real offline: this one is the `postgres:18` index digest Docker Hub reported
on 2026-10-03.

## Image and Railway config

[`Dockerfile`](Dockerfile) builds the bridge image from the monorepo root;
nothing deploys it. `docker-bake.hcl` has a `sync-bridge` target in no group
with no GHCR tag, so only an explicit `depot bake sync-bridge` builds it, into
the Depot Registry, and only a founder dispatch of
[`migration-image-publish.yml`](../../.depot/workflows/migration-image-publish.yml)
publishes it (see the deploy steps below).

- **Base and install.** Both stages are the `node:26.5.1-slim` digest
  `apps/admin/Dockerfile` pins. The build stage scans every copied file with
  `scripts/check-hidden-code.mjs` before npm runs, then runs `npm ci
  --ignore-scripts --omit=dev` for `@gogocash/sync-bridge`,
  `@gogocash/data-model` and `@gogocash/db` (the mongodb, pg, bson and ajv
  closures) and proves the installed tree exact with
  `scripts/migration/install-closure.mjs`: no compiler, test runner, PGlite or
  install script. The build stage copies the `package.json` of every
  workspace, not only these: `npm ci` reads the whole lockfile, and with the
  other workspace folders missing npm 12.0.1 left out 20 of the 51 packages
  the lockfile selects on linux-x64-glibc (the ones only other workspaces
  keep out of dev), so the closure check failed the build. The installed set
  therefore holds packages the bridge never imports (type packages,
  `lightningcss`, `postcss`); `test/image.test.ts` fails when a workspace in
  the lockfile has no `COPY` line, and proves the bridge imports only
  `mongodb`, `pg`, `bson` and `ajv`.
- **Layout.** The runtime copies, root-owned and from the scanned build stage
  only, `node_modules`, this workspace's `package.json`, `bin` and `src`, the
  `package.json` and `src` of `packages/data-model`, `packages/db` and
  `packages/money`, `packages/db/contracts/contract.schema.json`,
  `packages/db/contracts/code`, `packages/db/ddl/domains.json`,
  `scripts/check-migration-ledger.mjs` and
  `scripts/migration/lib/archive-age.mjs`, each at its repository path under
  `/app`, because the sources import and read each other by relative path
  (the transform registry finds the contracts four levels above
  `src/apply`). No `test/`, tsconfig, `.npmrc` or lockfile.
  [`test/image.test.ts`](test/image.test.ts) walks the imports and file reads
  of both entries and fails when a reached file is not copied.
- **User and command.** uid and gid 10001 (`syncbridge`, a system account with
  no home and no login shell), workdir `/app/apps/sync-bridge`,
  `ENTRYPOINT ["node", "/app/apps/sync-bridge/bin/sync-bridge.ts"]` and
  `CMD ["run"]`, both exec form. No `EXPOSE`, `HEALTHCHECK` or `VOLUME`: the
  bridge listens on nothing, the dead-man ping is its liveness signal and all
  state is in Postgres. `init`, `clear-halt`, `status`, `wait-barrier` and `export-evidence`
  are one-off commands with the same image and variables, run by the founder
  at deploy time (#3012).
- **Stopping.** Railway sends SIGTERM to node as PID 1, which sets no
  listener, so the signal has no effect and Railway SIGKILLs the process after
  its stop timeout. That is safe: each group commits in one transaction with
  its resume token, so a kill loses at most an uncommitted group, which
  replays on the next start (`test/applier-kill.test.ts`).

[`railway.json`](railway.json) sets only `deploy`: one replica, no sleep, and
restart `ON_FAILURE` with at most 3 retries. One replica, because the bridge
is written as one ordered applier; but `numReplicas: 1` does not prevent two
bridge processes from running at once (see [Single writer](#single-writer)).
No sleep, because a sleeping bridge stops streaming while the
oplog window keeps moving. Restarting on failure cannot get past the halt
latch: a `HALTED` or `RESEED_REQUIRED` store refuses on restart without paging
(exit 4 or 3), while a failed connect (exit 4, nothing marked) or an
out-of-memory kill recovers on restart, resuming after the last committed
group. There is
no `build` block, watch path or start command, because the service's source
is the image by digest; no domain, TCP proxy or health check either.

**Single writer.** `numReplicas: 1` bounds the steady state only; it does not
prevent deploy overlap. A Railway deploy can run the new deployment while the
old one is still up, and the old process ignores SIGTERM until Railway
SIGKILLs it (see Stopping). The bridge handles that overlap itself
([Single writer](#single-writer)): the new process waits for the
`pg_try_advisory_lock` writer lock, and once it has claimed the next writer
epoch the old process can no longer commit. A lock connection that a
PlanetScale failover, resize or upgrade ends is taken again in process, so it
spends none of the 3 `ON_FAILURE` retries; exit 6 is left for a connection
pooler.

[`.depot/workflows/sync-bridge-image.yml`](../../.depot/workflows/sync-bridge-image.yml)
builds the image on a PR that touches this workspace, a file the image copies
or runs (every workspace's `package.json` included), the lockfile or
`.npmrc`, never pushes it, and smoke-tests it with
`--network none` and synthetic values only: the image config (user, no
exposed port, entry and command), uid 10001, exit 2 for no environment,
`--start now` and a connection string as an argument, exit 4 with no value
echoed for well-formed targets on closed loopback ports, the transform
registry loading every contract, `export-evidence` usage, the operator
commands (`status` without `--timeout` exits 2, `status` against the closed
targets exits 4 with nothing echoed, `wait-barrier` without the required
flags exits 2, `wait-barrier` against a closed Postgres target exits 4 with
nothing echoed, `init --archive-meta -` reads stdin), no
test files, lockfile or compiler in the image, and nothing under `/app`
writable by the bridge user. It then scans the local image with Trivy for
HIGH/CRITICAL findings and writes them to the step summary. That scan is
report-only until the founder decides whether findings block PRs; the publish
scan below blocks.

Deploy steps under #3012, none done here: publishing a digest-pinned image,
creating the Railway service from that digest, setting its variables, and
registering it in `scripts/railway-config-drift.mjs` and
`scripts/railway-lane-check.mjs`. The single-writer guarantee they used to
wait for is in place ([Single writer](#single-writer)).

Publishing is a founder dispatch of
[`migration-image-publish.yml`](../../.depot/workflows/migration-image-publish.yml)
from main with target `sync-bridge` and a 40-hex main SHA. It proves the SHA
is on main's first-parent chain and GitHub-verified, runs the hidden-code
scan and the lane provenance audit, then runs `COMMIT_SHA=<sha> depot bake sync-bridge` pushed
to `ghcr.io/mygogocash/gogocash-sync-bridge` by digest only, with an SBOM and
provenance attached. Trivy HIGH/CRITICAL runs on that exact digest, with
main's `.trivyignore.yaml`, before the `gogocash-sync-bridge:<sha>` tag
exists, and the step summary prints
`ghcr.io/mygogocash/gogocash-sync-bridge@sha256:<digest>`: pin the service to
that, never the tag. The workflow never touches Railway, and the registry is
pending founder decision 3042-F1.

## Out of scope

- The recorded 1 h kill-and-resume soak PASS: the harness and the command
  are under [Soak](#soak); the run itself is a main-thread step for #3020.
- The oplog window metric: the 5-minute window check pages `margin-low` but
  exports no figure.
- A procedure that resolves unmapped events: every row of
  `sync.unmapped_events` counts as unresolved.
- Applying `bridge_rw`'s generated grants on a live PlanetScale database:
  G3, from `packages/db/roles/roles.sql` (existence-guarded; codec columns
  included). The privilege shape stays
  [`test/support/bridge-rw-grants.sql`](test/support/bridge-rw-grants.sql).
- Wiring field-group ownership into `connect.ts` (the applier and the
  clear-halt probe), the schema and trigger set-up and the grouper, and the
  flip and rollback planners that write ownership rows (#3016 V5b, V6; see
  [Field-group ownership](#field-group-ownership)).
- Every Railway or real-database step: the service, its credentials, the
  paging route and dead-man check, the `changeStreamPreAndPostImages` collMod
  (through ops-run, #3042) and any real data.
