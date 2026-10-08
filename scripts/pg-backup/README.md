# Postgres backups: pg_dump to R2 (runbook)

**Status: planned. Synthetic only.** Issue
[#3023](https://github.com/mygogocash/gogocash-monorepo/issues/3023), under
[Amendment A1](../../docs/migration/approved-program.md#amendment-a1)
(PlanetScale Postgres 18). Nothing here runs against a real database yet. No
pg-backup service, bucket, token, secret or heartbeat exists. The backup is a
plain, vendor-neutral `pg_dump -Fc`, so it does not depend on PlanetScale.

| Piece                     | File                                                                                  | Runs where                                       |
| ------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------ |
| Producer                  | `pg-r2-backup.sh`                                                                     | Never Depot; Railway cron `railway.json` (draft; no secrets; gated on #2785) |
| Producer image            | `Dockerfile`                                                                          | Built and run only by `pg-backup-roundtrip.yml` in CI; never pushed |
| Producer service (S6b)    | `railway.json`                                                                        | Draft only: `0 18 * * *` UTC, `NEVER` restart. No live Railway service |
| Manifest query            | `manifest.sql`                                                                        | Inside the producer and the verifier             |
| Restore + verify          | `pg-restore-verify.sh`                                                                | `pg-restore-drill.yml` and the round trip        |
| Synthetic round trip      | `synthetic-roundtrip.sh`, `fixtures/synthetic-seed.sql`                               | `pg-backup-roundtrip.yml`, or a laptop with Docker |
| Fake-tool tests           | `pg-r2-backup.test.mjs`, `pg-restore-verify.test.mjs`, `roundtrip-harness.test.mjs`, `producer-image.test.mjs` | `npm run test:pg-backup`, CI delivery, pre-push  |
| Restore drill             | [`.depot/workflows/pg-restore-drill.yml`](../../.depot/workflows/pg-restore-drill.yml) | Depot, manual dispatch from `main` only; no schedule until first PASS |
| Preview restore drill     | [`.depot/workflows/pg-restore-drill-preview.yml`](../../.depot/workflows/pg-restore-drill-preview.yml) | Depot, founder manual dispatch from `main` only; never schedule, push or PR |
| Round-trip workflow       | [`.depot/workflows/pg-backup-roundtrip.yml`](../../.depot/workflows/pg-backup-roundtrip.yml) | Depot, PRs touching `scripts/pg-backup/**` |

## Where things run (zero-loss plan §2.3)

- **The producer never runs on Depot.** Depot never holds a `gogocash-prod`
  credential, and `scripts/ci-workflows.test.mjs` fails if any Depot workflow
  names `PG_BACKUP_DATABASE_URL`, `PG_BACKUP_DATABASE_PASSWORD` or a
  `PG_BACKUP_OFFSITE_R2_*` key. The draft host is a private Railway cron
  (`railway.json`, `0 18 * * *` UTC, after mongo-backup at 17:00). No
  Railway service exists yet; this file is not in the live drift inventory.
- **Depot gets read-only access only.** `pg-restore-drill.yml` receives the four
  read-only `PG_BACKUP_R2_*` values and `PG_RESTORE_DRILL_DEADMAN_URL`. It never
  receives `PG_BACKUP_DATABASE_*` or any `PG_BACKUP_OFFSITE_R2_*` key.
- **Restored data has no network.** The drill restores into a throwaway
  `postgres:18` container started with `--network none`. Nothing is published,
  and the verifier connects over the container's Unix socket.
- **Never on a laptop.** Production-derived data is never restored on a laptop,
  in local Docker or by an agent. Locally, run only the synthetic round trip.

## Producer environment contract

`pg-r2-backup.sh` reads these. Set them by hand on the producer service. Never
put a value in the repository, in a ticket or in chat.

| Variable                                 | Required | Meaning                                                                                                                                                                                                    |
| ---------------------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PG_BACKUP_DATABASE_URL`                 | yes      | `postgres://` URL of the **direct** endpoint (port 5432) for the `backup_ro` role, with `sslmode=verify-full`. Refused if it carries a password, port 6432 (PgBouncer) or a `-pooler` host, or if its query sets `host`, `hostaddr`, `port`, `password` or `service` |
| `PG_BACKUP_DATABASE_PASSWORD`            | yes      | The `backup_ro` password. It reaches libpq only as `PGPASSWORD` in the environment of `psql` and `pg_dump`                                                                                                  |
| `PG_BACKUP_R2_ACCOUNT_ID`                | yes      | Primary bucket: the production Cloudflare account id                                                                                                                                                       |
| `PG_BACKUP_R2_ACCESS_KEY_ID`             | yes      | Primary bucket: the producer token, Object Read & Write on that bucket only                                                                                                                                |
| `PG_BACKUP_R2_SECRET_ACCESS_KEY`         | yes      | Primary bucket: the producer token secret                                                                                                                                                                  |
| `PG_BACKUP_R2_BUCKET`                    | yes      | Primary bucket name                                                                                                                                                                                        |
| `PG_BACKUP_OFFSITE_R2_ACCOUNT_ID`        | yes      | Offsite bucket: a different Cloudflare account. An account id equal to the primary one is refused                                                                                                          |
| `PG_BACKUP_OFFSITE_R2_ACCESS_KEY_ID`     | yes      | Offsite bucket: the narrowest token R2 allows on that bucket (see UNVERIFIED)                                                                                                                              |
| `PG_BACKUP_OFFSITE_R2_SECRET_ACCESS_KEY` | yes      | Offsite bucket: the token secret                                                                                                                                                                           |
| `PG_BACKUP_OFFSITE_R2_BUCKET`            | yes      | Offsite bucket name                                                                                                                                                                                        |
| `PG_BACKUP_DEADMAN_URL`                  | no\*     | BetterStack heartbeat (24 h period, 2 h grace). Pinged once, last, only after both copies verify. \*Optional to the script, required before enablement                                                    |
| `PG_BACKUP_LABEL`                        | no       | Key label, `^[a-z0-9][a-z0-9-]{0,62}$`. Default `gogocash-prod`; the drill's `PG_BACKUP_LABEL` must match                                                                                                 |
| `PG_BACKUP_UPLOAD_ATTEMPTS`              | no       | Attempts per upload step, 1 to 5. Default 3                                                                                                                                                                |
| `PG_BACKUP_RETRY_BASE_SECONDS`           | no       | Backoff unit, 0 to 600. The wait after failed attempt n is base × n² seconds. Default 15                                                                                                                   |
| `PG_BACKUP_EXCLUDE_EXTENSIONS`           | no       | Extension names, comma or space separated; each becomes `pg_dump --exclude-extension=<name>` (see `pg_strict` under UNVERIFIED)                                                                           |
| `PG_BACKUP_MANIFEST_SQL`                 | no       | Manifest query file. Default `manifest.sql` beside the script                                                                                                                                              |
| `PG_BACKUP_DUMP_TIMEOUT_SECONDS`         | no       | Wall-clock bound on `pg_dump`, 60 to 86400. Default 14400 (4 h). On expiry `pg_dump` gets SIGTERM (it cancels its server queries), then SIGKILL 60 s later, and the run fails                                |
| `PG_BACKUP_MANIFEST_TIMEOUT_SECONDS`     | no       | Wall-clock bound on the manifest session, 60 to 86400. Default 7200 (2 h). On expiry `psql` gets SIGINT, so it cancels the query on the server, then SIGKILL 60 s later, and the run fails                  |

Both bounds need `timeout(1)`, which the producer image ([`Dockerfile`](Dockerfile))
has and the round trip checks; without it they are not enforced. The defaults are provisional: no real
database exists yet to measure, so the founder confirms or changes them at
enablement (S7) from the first real run's duration. The two defaults together
(6 h) stay well inside the 24 h dead-man period.

The script keeps these values in its own shell. Each child process gets only
what it needs: libpq gets `PGPASSWORD`, and each `aws` call gets one account's
key pair, so the two accounts never mix. Logs never contain the URL, the
password, a key or a bucket listing. The script never lists or prunes: R2
lifecycle rules own retention. The producer image pins aws-cli 2.22.35, below
2.23, because R2 rejects the CRC checksums that newer clients send by default; every
call also sets `AWS_REQUEST_CHECKSUM_CALCULATION=when_required` and
`AWS_RESPONSE_CHECKSUM_VALIDATION=when_required` in case the pin moves (the
same rationale as [`scripts/backup/Dockerfile`](../backup/Dockerfile)).

## Producer image

[`Dockerfile`](Dockerfile) builds the producer. It is placement-neutral: any
container host that runs a one-shot job with environment variables can run it.
The draft production host is Railway (`railway.json`). Image-by-digest versus
a repository build remains the founder's S6 confirm (see "Open decisions").
The image adds no registry tag or bake target.

- **Base.** `FROM ${PG18_IMAGE}` — `PG18_IMAGE` is an `ARG` whose default is
  the `postgres:18.6` digest that the round trip and the restore drill run.
  The `pg_dump` that writes a backup and the `pg_restore` that proves it share
  one pin.
- **Contents.** `pg_dump` and `psql` 17 from the base, aws-cli 2.22.35, `curl`
  for the dead-man, `timeout(1)` and the Debian CA bundle
  (`/etc/ssl/certs/ca-certificates.crt`). The build fails if any is missing.
- **Script.** `pg-r2-backup.sh` and `manifest.sql`, root-owned and read-only,
  in `/opt/pg-backup/`. The entrypoint is `/opt/pg-backup/pg-r2-backup.sh` with
  no arguments. It replaces the base's `docker-entrypoint.sh`, so no Postgres
  server starts.
- **User.** `pgbackup`, uid 10001 (`USER 10001:10001`): not root and not
  `postgres`.
- **Configuration.** Only the environment at run time (the table above).
  Nothing is baked in. `producer-image.test.mjs` fails if the Dockerfile names
  a `PG_BACKUP_*` variable or declares a credential-like `ARG` or `ENV` name.
- **Inherited metadata.** The postgres:18.6 base declares `VOLUME /var/lib/postgresql`
  and `EXPOSE 5432`, which a child image cannot remove. Nothing listens on the
  port and nothing writes to the volume.
- **Proof.** `pg-backup-roundtrip.yml` builds the image on the runner and runs
  the synthetic round trip with it. Before any database starts, the round trip
  checks the image's USER, entrypoint and command, and runs a networkless smoke
  container as that USER. The smoke reports the aws-cli version, the `pg_dump`
  minor (which must equal `PG_IMAGE`'s), `timeout(1)`, the CA bundle, and the
  hashes of the baked script and `manifest.sql`, which must equal this
  checkout's. The producer then runs through the baked entrypoint. The image is
  never pushed.

Build it locally (synthetic use only):

```sh
docker build --file scripts/pg-backup/Dockerfile --tag pgrt-producer:local .
```

To move the aws-cli pin (keep it below 2.23 until R2 accepts the default
checksums):

1. Download `awscli-exe-linux-x86_64-<version>.zip` and
   `awscli-exe-linux-aarch64-<version>.zip` from `https://awscli.amazonaws.com/`,
   each with its `.sig` file.
2. Verify both signatures against the AWS CLI Team public key in the
   [AWS CLI install guide](https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html),
   fingerprint `FB5D B77F D5C1 18B8 0511 ADA8 A631 0ACC 4672 475C`
   (`gpg --verify <zip>.sig <zip>`).
3. Change the version and both SHA-256 values in the Dockerfile `ARG`s and in
   `producer-image.test.mjs` in one PR.

UNVERIFIED: whether Railway, or another host, runs an image with an inherited
`VOLUME` without attaching storage to it. S6 checks this on the chosen host.
The image's OS packages and the aws-cli bundle are not scanned for CVEs yet,
because no lane publishes the image. That scan belongs to S6, before the image
holds a credential.

## Key layout

Every run writes three objects under one UTC start stamp:

```
pg/<label>-<YYYY-MM-DDTHHMMSSZ>.dump                 pg_dump -Fc archive
pg/<label>-<YYYY-MM-DDTHHMMSSZ>.dump.sha256          64 lowercase hex characters and a newline
pg/<label>-<YYYY-MM-DDTHHMMSSZ>.dump.manifest.json   value-free manifest (below)
```

- **Primary bucket.** All three are staged under `pg/.incoming/` and their
  sizes are checked. They are then promoted with `copy-object`: the two
  sidecars first and the dump last, so a dump is never selectable by the drill
  without its sidecars. The staged copies are then deleted. If a delete fails,
  the offsite copy still runs, but the run fails before the dead-man ping; the
  1-day lifecycle rule below removes any leftover.
- **Offsite bucket.** A bucket lock refuses deletes and overwrites, so nothing
  is staged. The dump, then the `.sha256`, then the `.manifest.json` go straight
  to their final keys; the sidecars written last act as commit markers. A retry
  first checks the object and re-puts it only if it is missing or the wrong
  size. The producer never lists, copies or deletes in this bucket. Never upload
  a test object there: the lock keeps it for up to 30 days.

The drill accepts only keys that match
`^pg/${PG_BACKUP_LABEL}-[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{6}Z\.dump$`.

## Snapshot and locks

One run uses three database sessions:

1. **The exporter.** It zeroes `statement_timeout`,
   `idle_in_transaction_session_timeout` and `transaction_timeout` (as
   `pg_dump` does for its own session, so a role or database default cannot end
   the snapshot), sets `lock_timeout` to 300 s and reads the list of tables
   `manifest.sql` covers. It then opens a `REPEATABLE READ READ ONLY`
   transaction, takes `ACCESS SHARE` locks on every table in that list, and only
   then exports the snapshot. `LOCK TABLE` does not take a snapshot, so the
   locks exist before the snapshot does. They are held until the exporter's
   `COMMIT`, after the manifest.
2. **`pg_dump --snapshot`.** It takes its own `ACCESS SHARE` locks and releases
   them when it exits.
3. **The manifest session.** It imports the same snapshot and runs
   `manifest.sql`.

Why the exporter locks: `TRUNCATE` and table-rewriting `ALTER TABLE` are not
MVCC-safe, and any `ALTER TABLE` changes the row text the manifest hashes.
Without the exporter's locks, such a command that committed after `pg_dump`
exited and before the manifest read the table would give a manifest that
disagrees with a good dump, and the drill would fail it with exit 6.

What this means for operators:

- DDL that needs a lock stronger than `ACCESS SHARE` (`ALTER TABLE`,
  `TRUNCATE`, `VACUUM FULL`, `CLUSTER`, `DROP TABLE`) waits from the start of a
  backup run until its end. Run migrations outside the backup window, and give
  them a `lock_timeout`, because a queued `ACCESS EXCLUSIVE` request also blocks
  every later query on that table.
- If such DDL is already queued when `pg_dump` or the manifest asks for its own
  lock, that lock waits behind the DDL, and the DDL waits for the exporter. The
  deadlock detector cannot see this, because the exporter waits on the client,
  not on a lock. `pg_dump --lock-wait-timeout=300s` and the manifest's
  `lock_timeout` of 300 s end the wait: the run fails closed with no upload and
  no dead-man ping, the DDL then proceeds, and the next night retries.
- A table dropped between the lock list and `LOCK TABLE` fails the run the same
  way.
- The exporter and `pg_dump` each hold one lock per table, so the shared lock
  table needs room for about twice the table count
  (`max_locks_per_transaction` × `max_connections`). Check this at enablement
  if the schema grows to thousands of tables.

## Manifest format

`manifest.sql` runs inside the dump's exported snapshot on the producer, and
again on the restored copy. Every table and sequence line must match exactly;
the meta line is not compared, because the server version may differ. The
output is a JSON array with one object per line and no values from any row.
Both scripts check every line against the same shape allowlist:

```
[
{"kind":"meta","format":"pg-backup-manifest/v1","server_version_num":170011,"encoding":"UTF8","locale_provider":"c","datcollate":"C","datctype":"C","datlocale":null},
{"kind":"table","schema":"spend","table":"orders","rows":1200,"sum":"<numeric>","xor":"<bigint>"},
{"kind":"sequence","schema":"spend","sequence":"orders_id_seq","owned_by_table":"orders","owned_by_column":"id","covers_max":true}
]
```

The example names and numbers are illustrative.

- **meta.** The format version, `server_version_num`, encoding, locale
  provider, collation and ctype.
- **table.** One line per ordinary table, sorted by schema then table with the
  `C` collation. `rows` is the row count. `sum` and `xor` are order-independent
  aggregates of `hashtextextended(row::text, 0)`. Settings that change a value's
  text form (`TimeZone`, `DateStyle`, `IntervalStyle`, `extra_float_digits`,
  `bytea_output`, `lc_monetary`) are pinned first, so both sides hash identical
  text.
- **sequence.** One line per sequence, with its owning column. `covers_max`
  records whether the next value would exceed every value already in that
  column; `last_value` itself is never written, because sequence state is not
  transactional.
- System schemas, temporary relations and extension members are excluded.

## Verify exit codes

`pg-restore-verify.sh` connects through libpq environment variables only
(`PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD`). It prints only table and sequence
names, row counts, exit codes and line counts, never a checksum. `pg_restore`
and `psql` error text can quote row values (a failing constraint prints the
key), so it is counted, not shown, unless `PG_RESTORE_VERIFY_SHOW_ERRORS=1` is
set for a local investigation on synthetic data. `pg-restore-drill.yml` never
sets it. The script never drops a database: an existing target fails at
`CREATE DATABASE`.

| Exit | Meaning                                                                                                                                  |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | PASS: checksum, restore and manifest all match. Prints `PASS tables=N rows=M`                                                            |
| 2    | Usage: a missing or invalid argument, or an input file that is missing or unreadable                                                     |
| 3    | Checksum: the `.sha256` sidecar is not 64 lowercase hex characters, or it differs from the dump. Nothing was restored                    |
| 4    | Manifest input: a producer manifest line fails the shape allowlist, or its encoding or locale cannot be used in `CREATE DATABASE`        |
| 5    | Restore: `CREATE DATABASE` failed (including an existing target), or `pg_restore --exit-on-error --no-owner --no-acl` failed             |
| 6    | Compare: the manifest could not be recomputed on the restored copy, or a table or sequence line differs (the meta line is not compared) |
| 7    | Empty: `--require-rows` was given and the manifest holds no rows                                                                         |

With `--summary <path>`, the script also writes `tables=N`, `rows=M` and
`result=<CODE>` lines. The drill copies only those three fields, and only in
those shapes, into its step summary.

## Run the tests and the round trip

Fake-tool suites (no Docker, no network; part of `npm run test:delivery-scripts`):

```sh
npm run test:pg-backup
```

Synthetic round trip (synthetic data only). It needs a Linux host with a
running Docker daemon and refuses to run on macOS; there, rely on
`pg-backup-roundtrip.yml` or use a Linux VM. Build the producer image from the
same checkout first:

```sh
docker build --file scripts/pg-backup/Dockerfile --tag pgrt-producer:local .
PG_IMAGE='postgres:18.6@sha256:6737476511d43c91c7cee9aa027b5d30458b7ed0f3af663ff8715c14ce4355b6' \
PRODUCER_IMAGE=pgrt-producer:local \
PGRT_RUN_ID="local-$(date -u +%Y%m%d%H%M%S)" \
  bash scripts/pg-backup/synthetic-roundtrip.sh
```

`PGRT_RUN_ID` must match `^[a-z0-9][a-z0-9-]{0,40}$`, and `PRODUCER_IMAGE` must
be a local `pgrt-producer:<tag>` or an image id. The script first checks the
producer image (see "Producer image"). It then seeds a TLS-enabled source with
`fixtures/synthetic-seed.sql`, keeps a writer committing during the dump, runs
the image's baked, unmodified producer as `backup_ro` against a fake R2 for
both accounts, then requires `pg-restore-verify.sh` to PASS into a
target with `--network none`. It also proves three negative cases: a flipped
dump byte exits 3, a tampered manifest row count exits 6, and a missing
extension exits 5. It names every container and network `pgrt-<run id>-*` and
removes them on exit. If a run is interrupted, remove leftovers with:

```sh
docker ps -aq --filter name=^pgrt- | xargs docker rm --force --volumes
docker network ls -q --filter name=^pgrt- | xargs docker network rm
```

In CI the same script runs in `pg-backup-roundtrip.yml` with `PGRT_SUMMARY_FILE`
set to the step summary, after the workflow builds the producer image under a
run-scoped local tag. The image pin is `PG18_IMAGE` in
`scripts/ci-workflows.test.mjs`; both workflows and the producer `Dockerfile`
must use exactly that value. To move it, resolve the new `postgres:18.x` OCI
index digest from the registry and change the constant, both workflows and the
`Dockerfile` `ARG PG18_IMAGE` default in one PR.

## Restore drill

`pg-restore-drill.yml` runs on manual dispatch from `main` only and has **no
schedule** until the first restore-drill PASS is ledgered. After that PASS,
the enabling PR adds `schedule: "0 6 * * 1"` (Monday 06:00 UTC, after
mongo-restore-drill at 05:00) and flips the no-schedule assertion. **Do not
create Depot secrets until
[#2785](https://github.com/mygogocash/gogocash-monorepo/issues/2785) is closed
and keys are rotated.**

`pg-restore-drill-preview.yml` is the preview twin (`PG_BACKUP_LABEL=
gogocash-preview`). It is **dispatch-only forever**: never add `schedule`,
`push` or `pull_request`. The founder dispatches it from `main`; agents never
dispatch. It uses a separate concurrency group and preview-only secrets
(`PG_BACKUP_PREVIEW_R2_*`, `PG_RESTORE_DRILL_PREVIEW_DEADMAN_URL`) so it
cannot read the production dump bucket or cancel a production drill.

- **`archive_key` given** (path `exact`): that dump, at any age. Use this for the
  first proof. The dead-man is not pinged.
- **`archive_key` empty** (path `newest`): the newest final `.dump` by
  `LastModified`, which must be at most `MAX_DUMP_AGE_HOURS` (36) hours old. On
  PASS the production drill pings `PG_RESTORE_DRILL_DEADMAN_URL` and the
  preview drill pings `PG_RESTORE_DRILL_PREVIEW_DEADMAN_URL`; without that
  secret it fails closed.

Every run requires the dump to be at least 1024 bytes, downloads the three
objects under `umask 077`, verifies the sha256 before restoring, restores into
the networkless container, compares manifests with `--require-rows`, writes a
value-free step summary, and finally shreds the dump and removes the container
with its volumes.

## R2 settings (zero-loss plan §11.1)

| Bucket                              | Setting                                                                    |
| ----------------------------------- | -------------------------------------------------------------------------- |
| Primary (production account)        | Lifecycle: delete objects under `pg/` after **30 days**                    |
| Primary (production account)        | Lifecycle: delete objects under `pg/.incoming/` after **1 day**            |
| Offsite (separate account)          | Bucket lock on `pg/`: retention **at most 30 days**                        |
| Offsite (separate account)          | Lifecycle: delete objects under `pg/` after **31 days** (lock + 1 day)     |
| Both                                | Private: no public access, no r2.dev URL, no custom domain                 |

Tokens:

| Token                    | Scope                                                                             |
| ------------------------ | --------------------------------------------------------------------------------- |
| Producer, primary        | Object Read & Write on the primary bucket only                                    |
| Producer, offsite        | The narrowest permission R2 offers on the offsite bucket only (see UNVERIFIED)    |
| Drill (Depot)            | Object Read only on the primary bucket only                                       |

Never reuse the public-media `R2_*` values or the Mongo `MONGO_BACKUP_R2_*`
values.

## Founder steps to enable (S7)

Each step needs the founder. None of them can be done by an agent.

1. **G2** ([#2785](https://github.com/mygogocash/gogocash-monorepo/issues/2785)):
   complete it. No production credential exists before it.
2. **G1** ([#3031](https://github.com/mygogocash/gogocash-monorepo/issues/3031)):
   create the primary bucket in the production Cloudflare account and the
   offsite bucket in a separate account, both empty and private. Record their
   locations. Make sure the privacy notice covers backups and states the §11.1
   windows.
3. **G3** ([#3024](https://github.com/mygogocash/gogocash-monorepo/issues/3024)):
   apply [`packages/db/roles/roles.sql`](../../packages/db/roles/roles.sql),
   which creates `backup_ro`. Grant it read access (see UNVERIFIED) and set its
   password yourself, through the PlanetScale console or `psql`.
4. **G7** ([#3035](https://github.com/mygogocash/gogocash-monorepo/issues/3035)):
   record and raise the Railway service limit before creating a new service.
5. Apply the R2 lifecycle and lock rules above, and create the three tokens.
   Check the `wrangler r2 bucket lifecycle --help` and
   `wrangler r2 bucket lock --help` syntax before use.
6. Create two BetterStack heartbeats, each with a real escalation destination:
   `PG_BACKUP_DEADMAN_URL` (24 h period, 2 h grace) and
   `PG_RESTORE_DRILL_DEADMAN_URL` (7 d period, 2 h grace). Never share one.
7. Decide S6 (see "Open decisions"). On the planned path, create the private
   Railway cron service `pg-backup` (no public domain,
   `restartPolicyType: NEVER`) and set the producer variables above by hand,
   including any change to the two timeout bounds.
8. Create the workflow-scoped Depot secrets for `pg-restore-drill.yml`: the four
   read-only `PG_BACKUP_R2_*` values and `PG_RESTORE_DRILL_DEADMAN_URL`.
9. Run one manual producer execution and require terminal `EXITED`.
10. Dispatch `pg-restore-drill.yml` from `main` with that run's exact
    `archive_key`, and require PASS with a non-empty manifest. A PASS on an
    empty database does not count as I8 evidence.
11. After the first exact-key PASS is ledgered (and #2785 is closed and keys
    are rotated), approve the PR that adds the weekly `schedule:` (`0 6 * * 1`)
    and flips the no-schedule assertion. Ledger the Depot run id and the
    retention settings.

## Open decisions

- **Producer placement (S6).** The producer cannot run on Depot (zero-loss plan
  §2.3). This PR records the recommended Railway cron as `railway.json`
  (`0 18 * * *` UTC). That file is draft and creates no service. The founder
  still confirms image-by-digest versus a repository build, G7, and wiring.
  `docs/migration/approved-program.md` P1 still names a Depot `pg-backup.yml`
  (reviewed text). Read it as this Railway producer plus
  `.depot/workflows/pg-restore-drill.yml`.
- **Time bounds.** `PG_BACKUP_DUMP_TIMEOUT_SECONDS` (default 14400) and
  `PG_BACKUP_MANIFEST_TIMEOUT_SECONDS` (default 7200) are provisional until a
  real run's duration is known (S7).

## UNVERIFIED

These are open. Each must be checked by the founder, or by an S7 run, before
anyone relies on it.

- **Write-only tokens.** As far as known, R2 token permissions are Admin
  Read & Write, Admin Read only, Object Read & Write and Object Read only. There
  is no write-only level, so a leaked offsite token could read dumps. The lock
  protects against deletion, not reading. Client-side encryption is an open
  question.
- **`pg_strict`.** PlanetScale always installs it (A1.3 "Extensions" row).
  Whether a dump that references it restores into vanilla `postgres:18` is not
  known. If it does not, set `PG_BACKUP_EXCLUDE_EXTENSIONS=pg_strict` on the
  producer, which passes `--exclude-extension=pg_strict` to `pg_dump`.
- **PlanetScale certificate verification.** Whether `sslmode=verify-full`
  validates against the producer image's Debian CA bundle (libpq's
  `sslrootcert=system`), or needs a pinned root certificate, is not known.
- **Inherited `VOLUME`.** Whether the chosen host runs the producer image
  without attaching storage to the base image's `VOLUME` (see "Producer
  image").
- **`backup_ro` read access.** The role is `NOINHERIT`. For it to read every
  table it needs `GRANT pg_read_all_data TO backup_ro WITH INHERIT TRUE`, and
  whether the PlanetScale owner role can grant `pg_read_all_data` is not known.
- **Load and egress.** A nightly dump plus the manifest reads every table
  about twice. PlanetScale transfer allowances for that are not known.

## Related

[backups](../../knowledge/platform/backups.md),
[ci-workflows](../../knowledge/delivery/ci-workflows.md),
[zero-loss plan](../../docs/migration/zero-loss-plan.md),
[Mongo backup runbook](../backup/README.md)
