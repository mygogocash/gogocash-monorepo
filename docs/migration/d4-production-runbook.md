# D4 production runbook: seeding and stream open

Stage D4 of the [zero-loss plan](./zero-loss-plan.md#7-stage-d4-live-mirror-route-c--5--7-ew-plus-the-raw-zone-compare-and-reverse-mirror)
in production (#3012): enable change-stream images on every collection, take
the seeding archive, load it, open the forward mirror from the archive's first
oplog timestamp, and run it until the §7 exit is met. The founder runs every
step; the agent drafted this runbook.

**Status:** draft. Nothing in this runbook has been executed, on preview or on
production. Its commands and the state of the repository work it names were
checked against main on 2026-10-05.

**Who runs what.** The agent never touches production
([plan §15](./zero-loss-plan.md#15-what-i-will-not-do-without-your-explicit-go)).
Every production action below is a Founder or Gate-2 step, run through
`ops-run` or a console, and each one is ledgered
([plan §2.2](./zero-loss-plan.md#22-migration-ledger)). The agent drafts this
runbook and the exit tracker. It holds no production credential, never reads an
archive or an evidence file, and sees only the tracker's report, which is ids,
counts and verdicts.

**Target ([Amendment A1](./approved-program.md#amendment-a1)).** The system of
record is a PlanetScale Postgres 18 database, `gogocash-prod`, created at G3
with major version 18 selected (create-screen default 18.6) (new PlanetScale databases default
to a later major), as an HA cluster of one primary and two replicas in AWS
Singapore. Neon is only the fallback. Where the reviewed plan names the old
vendor, read it through erratum 10 of the
[plan errata](./zero-loss-plan.md#errata-2026-10-01).

## Vendor behaviour this runbook relies on

Nothing below has been proven in this repository. Each row stays UNVERIFIED
until its spike or gate records a result in
[phase0-evidence.md](./phase0-evidence.md) or the G3 checklist. Where Amendment
A1 cites PlanetScale documentation, the row says so; documentation is not a
measurement.

| Behaviour                                                                                                                     | Where this runbook relies on it                               | Status                                                                                                                      |
| ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Railway to the PlanetScale Singapore primary, round trip p95 ≤ 5 ms                                                           | Bridge apply latency, loader and verify run time              | UNVERIFIED, spike S1                                                                                                        |
| A direct connection on port 5432 for long-running jobs                                                                        | The seeding load and the verify suite (section 6)             | Documented (A1); UNVERIFIED here, spike S1                                                                                  |
| The error window of a primary failover or a resize, and that direct connections are terminated by both                        | The bridge and loader reconnect and resume (sections 6 and 8) | UNVERIFIED, spike S2                                                                                                        |
| PITR granularity, and that every restore point is at least 5 minutes old                                                      | The nightly compare (section 10), a re-seed (section 12)      | UNVERIFIED, spike S4                                                                                                        |
| Time to create a branch, empty or from a backup                                                                               | A re-seed into a new branch (section 12)                      | UNVERIFIED, spike S5                                                                                                        |
| Disk, backup and egress extras, including restored and re-seed branches at their cluster size                                 | G7 headroom (section 2) and the D4 run cost                   | UNVERIFIED, spike S8                                                                                                        |
| A service token limited to the production database (point-in-time branch create and delete, and role creation on that branch) | The compare service (section 10)                              | UNVERIFIED, G3 checklist ([decision 11](./zero-loss-plan.md#decision-11))                                                   |
| `pg_strict` can block UPDATE and DELETE without a WHERE clause, per database or per role                                      | Every clearing step in a load, re-seed or rollback            | Documented (A1); its setting for SQL-created roles is UNVERIFIED, spike S7. Use TRUNCATE or an explicit WHERE either way    |
| A restore resets user-defined role passwords and does not carry extensions                                                    | The compare service and every restored or re-seed branch      | Documented (A1); UNVERIFIED here, spikes S4 and S5. Set the role password and run CREATE EXTENSION on every restored branch |

## Ledger conventions

Every entry follows [the ledger](./ledger/README.md): a file in
`docs/migration/ledger/entries/` copied from
[TEMPLATE.md](./ledger/TEMPLATE.md), checked by
`node scripts/check-migration-ledger.mjs`, with the founder's detached
signature. Entries hold step ids, counts, digests, run ids and evidence keys,
never hostnames, connection strings, document values or document ids.

- `environment` is `production` for every step in sections 2 to 11.
  `d4p-exit` is `preview`. The tracker reads the G1 and G2 entries from the
  environment it checks: `--env preview` needs them as `preview` entries, and
  `--env production` prints them as `info` only.
- Add `applied_at` (the UTC time the step finished, ISO 8601 ending in `Z`) to
  every entry in this runbook. The exit tracker orders the steps by it
  (by `approved_at` only when it is absent). An entry whose time is
  malformed is listed as `no-valid-time` and holds its step NOT_MET
  (`untimed-entry`) until it is corrected, because it could be a later FAIL;
  the archive rule reads `applied_at` for `purge-*` and
  `backfill-*` steps, and section 5 compares the archive's time with it. For
  `images-on`, `d4-seed-archive`, `d4-seed-load` and `d4-stream-open` there is
  no fallback: an entry of these steps without `applied_at` makes the step
  NOT_MET (`no-applied-at`), because `approved_at` comes before the apply.
  The ops-run ledger draft prints no `applied_at` line, so add it when saving
  the draft.
- Each `images-on` entry also carries `database: <name>`, the database that
  `OPS_RUN_MONGO_URI` named for that run (letters, digits, `_` and `-`). The
  tracker requires it (`no-database`) and requires the latest entry of every
  database to be PASS; it counts databases and never prints their names.
- A step that runs more than once on one day (one `images-on` per database)
  keeps its `step_id` and gets a numbered suffix, such as
  `entries/<YYYY-MM-DD>-images-on-2.md`. Keep file names in lowercase kebab
  case, with no run of more than 8 hex digits, so the tracker can print them;
  it describes any other name instead.
- Decision D5 (detached SSH signatures) was waived 2026-10-06 11:38 ICT
  ("skip signature and merge"). An entry counts when the founder merges the
  PR that contains it. That is the approval for every production step here.

## 1. Preconditions, in order

The order follows erratum 1 of the
[plan errata](./zero-loss-plan.md#errata-2026-10-01):
[§7.6](./zero-loss-plan.md#76-d4-p-preview-first-run-before-any-production-collmod-or-oplog-gate-2)
governs, so the preview run comes before any production oplog change or
production collMod.

1. **The D4-P exit** (#3014): 7 consecutive days at 0 unplanned diffs on
   preview, plus coverage, run by the [D4-P run runbook](./d4p-run-runbook.md).
   Ledger `d4p-exit`, environment `preview`. Check it with
   `node scripts/migration/d4-exit-status.mjs --env preview`.
2. **[Decision 9](./zero-loss-plan.md#decision-9)**: the founder approves
   production D4 as a new deliverable, after the D4-P exit. Ledger
   `decision-9-production-d4`. Without it, the program stops at the approved
   P2 dry run.
3. **G7**, spend headroom (section 2). It comes before G5 because G5 runs
   through the production `ops-run` service, and G7 precedes that service.
4. **G5**, the retention horizon (section 3).
5. **The collMod** of every collection (section 4).

These are hard blockers too. #3012's issue body omits them:

| Blocker                                                                                                                                        | Why D4 needs it                                                                                                                                      |
| ---------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| [G1](./zero-loss-plan.md#21-gates) (#3031), the processor and transfer update                                                                  | No production-derived byte is processed before G1 and G2. G1 lists the database vendor (PlanetScale, under A1) and discloses the 72 h windows of G5. |
| [G2](./zero-loss-plan.md#21-gates) (#2785), the credential remediation and branch protection                                                   | No production credential exists before G2. Erratum 8 sets the branch settings G2 checks.                                                             |
| [G3](./zero-loss-plan.md#21-gates) (#3024), `gogocash-prod` created                                                                            | The load target and the `etl_loader`, `verify_ro` and `bridge_rw` roles, per the [G3 checklist](./g3-checklist.md).                                  |
| [G4](./zero-loss-plan.md#21-gates), a scheduled restore-drill PASS no older than 7 days                                                        | `ops-run --apply` refuses without it (exit 4). Preview **K-D5** picks `OPS_RUN_G4_SOURCE=github`. Production still needs the source set.              |
| [G6](./zero-loss-plan.md#21-gates) and `bridge_cdc` (#3015)                                                                                    | The bridge's Mongo identity (section 9). #3015 schedules G6 before the first enforce-mode fence, not before D4.                                      |
| The [§3.1](./zero-loss-plan.md#31-stage-d05-sensitive-field-disposition-gate-1--gate-2-before-full-snapshot-d2-d3-and-d4) archive rule (#3027) | D4 seeds only from an archive strictly newer than the last `purge-*` or `backfill-*` apply (section 5).                                              |
| G0 (#3038 and the G0-b census)                                                                                                                 | If an unnamed writer is found, the G0 action blocks D4.                                                                                              |

The services this runbook drives must be built and deployed first. On main,
`migration-loader` (#3022), `sync-bridge` (#3020) and `ops-run` (#3042) each
have an image that only a founder dispatch of
[`migration-image-publish.yml`](../../.depot/workflows/migration-image-publish.yml)
(#3251) publishes: from a 40-hex main SHA, pushed by digest, scanned with
Trivy, then tagged. Pin each Railway service to the digest the run's step
summary prints, never the tag; preview **K-D7** (3042-F1) records the
registry in `d4p-preview-decisions` as `ghcr.io/mygogocash`.
`compare` (#3017, with [decision 11](./zero-loss-plan.md#decision-11)) has no
image or service yet, and its PlanetScale point-in-time provider is an
interface the CLI refuses (section 10). The §14.2-B suite (#3018) is a
workflow, not a service (section 11). The raw landing zone (#3019,
[decision 10](./zero-loss-plan.md#decision-10)) is not built.

## 2. G7: spend headroom

Record whether Railway's workspace hard limit is set, and its value, and raise
it to at least 2× projected spend, with alerts at 75% and 90%
([plan G7](./zero-loss-plan.md#21-gates), #3035). A hit takes production Mongo
and the API offline. Add the alert on PlanetScale storage, backup and egress
extras that erratum 10 maps G7 to; whether that alert exists is UNVERIFIED.

Ledger `g7-spend-headroom`. The template is
[`templates/g7-spend-headroom.md`](./ledger/templates/g7-spend-headroom.md)
(#3146). No signed entry exists until the founder records the limit and signs
it. G7 comes **before** any production `sync-bridge`,
`compare` or `migration-loader` service is created, and before the production
`ops-run` service.

## 3. G5: the retention horizon

Follow the [G5 runbook](./g5-runbook.md) (#3013), production part, after the
D4-P exit and G7 (section 2):

1. `ops-run oplog-window --environment production` for a baseline.
2. `ops-run oplog-retention --environment production`: dry-run, then the
   founder's apply with `--confirm-plan-digest`. It sets
   `minRetentionHours` 72 and pre-image `expireAfterSeconds` 259200. Ledger
   `oplog-retention`.
3. `ops-run oplog-window --environment production --post-apply`, which must
   PASS (exit 0).
4. The start-command change at a founder-scheduled restart window, then the
   weekly `oplog-window` record ([G5 runbook, section 1](./g5-runbook.md#1-order-of-operations)).

The stream-open window in section 7 is computed from the 259200 s that G5
sets. If G5 ever sets a different value, recompute it.

## 4. The collMod of every collection

Plan §7 prerequisite 2: a Gate-2 `collMod` of every collection
(`changeStreamPreAndPostImages`) through `ops-run`, verified through
`listCollections` options. Run each command inside the `ops-run` service as
one quoted argument, through the image's `ops-run` wrapper, as
[the ops-run README](../../apps/ops-run/README.md#in-the-container) shows.
Never run `node bin/ops-run.ts` in the container: it skips the wrapper's
cleared environment and prints `image_sha: local`, so its digest never
confirms a wrapper run. The service is named `ops-run`; it is created after
G2, G7 and founder approval.

1. **List the databases.**

   ```bash
   railway ssh --environment production --service ops-run -- \
     'ops-run images-coverage --environment production'
   ```

   `images-coverage` is read-only and has no `--apply`. It reads
   `listDatabases`, then the collection options of every database except
   admin, local and config, and names each regular collection without
   `changeStreamPreAndPostImages` enabled as `<db>.<collection>`. `system.*`,
   views and time-series collections are skipped, as `images-on` skips them.
   Exit 0 is PASS and 6 is FAIL ([the check](../../apps/ops-run/README.md#the-images-coverage-check)).

2. **For each non-system database**, with `OPS_RUN_MONGO_URI` naming that
   database (a service variable, never an argument):

   ```bash
   # Dry-run: read the plan and note its plan_digest.
   railway ssh --environment production --service ops-run -- \
     'ops-run images-on --environment production'

   # The founder's apply, with the digest just read.
   railway ssh --environment production --service ops-run -- \
     'ops-run images-on --apply --operator <name> --environment production --confirm-plan-digest <digest>'
   ```

   `images-on` sends one `collMod` per regular collection, skips `system.*`,
   views and time-series, recomputes the plan on apply (a collection created
   after the dry-run gives exit 3 and zero writes), verifies through
   `listCollections` and prints a ledger draft. Ledger `images-on`, one entry
   per database, with its `plan_digest`, its `database` and its `applied_at`
   (ledger conventions).

3. **Prove coverage.** Re-run `images-coverage`. It must PASS (exit 0): the
   target database is listed and no regular collection in any non-system
   database lacks images. Exit 6 means a database or a new collection was
   missed; repeat step 2 for it. Keep the PASS output with the `images-on`
   entries as the evidence that no namespace lacks images. Create
   `sync_barrier` before this check, once, with a privileged user and
   `changeStreamPreAndPostImages` enabled: `ops-run sync-barrier` refuses
   until it exists (`CollectionMissing`), and this check is what proves it
   has images ([ops-run decision 10](../../apps/ops-run/README.md#open-founder-decisions)).

4. **Size the growth.** Pre-images store the whole document before every
   update, so enabling them on every collection raises disk use. Size it from
   the D4-P collMod storage measurement (#3014), and set the G5 disk-headroom
   alert from the [G5 sizing worksheet](./g5-runbook.md#4-disk-headroom-sizing-worksheet)
   (`r_p` grows with every collection that records pre-images) before step 2.

`images-off` is the inverse step. It is for decommission only (section 12).

## 5. The seeding archive and T0

1. **Take a fresh archive.** A full-cluster `mongodump --oplog` from the
   production backup job (`scripts/backup/mongo-r2-backup.sh`), taken
   - after every `images-on` apply: its key stamp is later than the last
     `images-on` entry's `applied_at`, so every event the stream reads has
     images; and
   - strictly after the last `purge-*` or `backfill-*` apply. This is the
     archive rule: `assertArchiveNewerThanLastApply` in
     [`scripts/migration/lib/archive-age.mjs`](../../scripts/migration/lib/archive-age.mjs)
     compares the UTC stamp in the archive key with the latest `applied_at`,
     reading main's ledger, and fails closed.
2. **Read its metadata** next to the archive, never on a laptop:
   `migration-loader archive-meta --archive <archive.gz>` in the loader
   image, or `node packages/data-model/bin/archive-meta.ts <archive.gz>`
   (in a checkout, `npm run archive:meta -w @gogocash/data-model --
   <archive.gz>`). Either prints one `archive-meta/v1` line
   ([`archive-meta.ts`](../../packages/data-model/bin/archive-meta.ts)), which
   section 8 pipes into `init --archive-meta -`. The loader image copies
   `packages/data-model/bin/archive-meta.ts` and the `archive-meta` command
   skips mongod. Two fields set
   the stream:
   - **start** = `oplog.first_ts`, inclusive;
   - **T0** = `oplog.last_ts`
     ([plan §6.1](./zero-loss-plan.md#61-snapshot-point-and-t0)).
3. **Empty oplog.** When both are null (no writes during the dump), start at
   the archive key's time − 10 min. Snapshot rows get `_src_ts` = start, and no
   unique constraint is built and no verify runs until the checkpoint passes
   the dump's end time (§6.1).
4. **Record the server version.** `server_version` from the same output is the
   version §14.2-A and §14.2-B must run on (section 11), and the pre-open
   assertions require 8.0.x (section 7).
5. **Ledger `d4-seed-archive`**, with one extra front-matter field,
   `archive_key`: the archive's final object key,
   `mongo/<label>-<YYYY-MM-DDTHHMMSSZ>.archive.gz`, never a `.incoming/` key,
   the bucket name or a hostname. Its UTC stamp is taken before `mongodump`
   starts, and it is the time the archive rule and the exit tracker compare
   with each `applied_at`. Counts come from the metadata (namespaces,
   documents, oplog entries); no value is copied.

Evidence goes to the private evidence bucket, never to git, a laptop or an
agent ([plan §2.3](./zero-loss-plan.md#23-where-things-run-control-surfaces)).
The metadata file is value-free, but it describes production data shape, so it
stays with the evidence too.

**The clock starts here.** The stream must open within 48 h of `oplog.first_ts`
(section 7). The load and verify of section 6 fit inside that, with margin, or
the archive is wasted. Use the `T_etl + T_verify` measured in the D3
rehearsals.

## 6. The load through migration-loader

The load runs in the private `migration-loader` service (#3022, merged), the
same machinery as the D3 rehearsals
([plan §6](./zero-loss-plan.md#6-stage-d3-full-backfill-rehearsals--2--3-ew-repeatable))
and the same commands as
[rehearsal 3](./d3-runbook.md#rehearsal-3-a-planetscale-branch-amendment-a1):
`migration-loader load` as `etl_loader`, then `migration-loader verify` as
`verify_ro` (flags in [the loader README](../../apps/migration-loader/README.md#commands)).

- **Target.** `gogocash-prod`, as `etl_loader`. The loader creates the
  schemas and tables it plans with the D1 draft emitter and refuses a target
  that already holds one (`target-not-empty`); how that meets the D1 final
  migrations (#3026) is decided there.
  The founder sets the `etl_loader` password through hidden input, stores it
  only as a `migration-loader` service variable, and removes it once the load
  verifies.
- **Connection.** A direct connection on port 5432, which PlanetScale
  recommends for long-running jobs (UNVERIFIED here, spike S1). The loader
  reads the libpq `PG*` environment only and refuses a TCP host without
  `PGSSLMODE=verify-full`. A failover or resize terminates a direct
  connection (spike S2), and a failed load fails the run; rows are never
  skipped.
- **Inputs.** `--target psql`, `--expect-db <db>`, `--archive-key <final
  object key>` (required for psql; the archive rule of section 5 runs on it),
  and the disposition register with its HMAC key file (`--register`,
  `--hmac-key-file`, section 9). The default `--register-status signed`
  refuses any row still `proposed`, and every committed row is `proposed`
  today, so the load waits for the signed register (D0.5).
- **Extensions.** Run CREATE EXTENSION for the schema's extensions first:
  restores and new branches do not carry them. The list is `pg_trgm` today
  (the `involve_shops` text index). The founder, as database owner, creates
  it before the load.
- **Load-window CREATE.** Standing `packages/db/roles/roles.sql` gives
  `etl_loader` only USAGE, so the load would `permission denied` without a
  window. Same gap as preview (shared file). Open also grants USAGE on
  `raw` and `sync` (`CREATE TABLE sync.t` needs USAGE; D1 schemas already
  have it via `domain_usage`). Before load, apply
  `packages/db/roles/etl-load-open.sql` as `postgres` and
  `packages/db/roles/etl-load-defaults.sql` as `postgres`
  (`ALTER DEFAULT PRIVILEGES FOR ROLE etl_loader`; always pass `-d` /
  `PGDATABASE`, because libpq otherwise uses the user name as the
  database). After verify,
  apply `packages/db/roles/etl-load-close.sql` then `roles.sql` again so
  `bridge_rw` grants attach. Privilege model: scoped CREATE for the load
  window, not a dedicated DDL-owner role (D4-P runbook §5).
- **Order.** In `_id` order with COPY. Constraints and unique indexes are built
  after the load.
- **Clearing.** Any step that empties a table uses TRUNCATE or a DELETE with an
  explicit WHERE (`pg_strict`, spike S7).
- **Verify.** `migration-loader verify` with the load's flags plus
  `--load-report <load-report.json>` and a new `--out`: it reads the archive
  again and runs the suite reused at every freeze, I1 counts; I2 relation v1
  over every document; I3 per value and per sum; I6; I7 id sets; orphans and
  the anomaly reconciliation against the census evaluators; frozen counts
  (`--frozen-counts`). Exit 0 means every gating check passed; it writes
  `verify-report.json`. Plan §14's full verify names a script under the
  bridge that was never built; read it as this command, with images proven
  by `images-coverage` (section 4) and the G0 fingerprint diff left to G0
  (#3038). With an empty archive oplog, the verify waits (section 5).
- **Record** `T_etl` and `T_verify`.

Ledger `d4-seed-load`: the Railway deployment id as `run_id`, row and
namespace counts before and after, and the verify result.

## 7. Pre-open assertions

The bridge checks these before it opens a stream, and refuses on any failure.
They are implemented in `apps/sync-bridge/src/capture/preopen.ts` (#3020,
merged in #3176, #3214 and #3258); the codes below are its codes, and `run`
and `clear-halt` print them.

**Server.**

- A replica set.
- Server version 8.0.x, the version the §14.2-A probes covered.
- `changeStreamOptions` is readable (`getClusterParameter`).
- Pre-image expiry is not `off`.

**Window**, from the archive's start
([plan §6.1](./zero-loss-plan.md#61-snapshot-point-and-t0)):

- the live oplog's first entry is ≤ start − 24 h; and
- now − start < `expireAfterSeconds` − 24 h.

With G5's 259200 s, the second rule allows 259200 − 86400 = 172800 s: **the
stream must open within 48 h of the archive's first oplog ts.** A 72 h oplog
window gives the first rule the same bound. Otherwise take a fresh archive.

| Code                         | Means                                                   | Remedy                                                   |
| ---------------------------- | ------------------------------------------------------- | -------------------------------------------------------- |
| `START_BEFORE_OPLOG`         | The start is older than the live oplog's first entry    | Re-seed: a fresh archive (section 5), then sections 6–7  |
| `START_MARGIN_TOO_SMALL`     | The live oplog's first entry is later than start − 24 h | Re-seed: a fresh archive                                 |
| `START_TOO_OLD_FOR_IMAGES`   | now − start ≥ `expireAfterSeconds` − 24 h               | Re-seed: a fresh archive                                 |
| `NOT_A_REPLICA_SET`          | The server is not a replica-set member                  | Fix the server configuration; the archive stays valid    |
| `SERVER_VERSION_UNSUPPORTED` | The server is not 8.0.x                                 | Fix the server configuration                             |
| `PREIMAGE_CONFIG_UNREADABLE` | `changeStreamOptions` cannot be read                    | Fix the configuration: the server or `bridge_cdc`'s role |
| `PREIMAGE_EXPIRY_OFF`        | Pre-images do not expire on their own                   | Fix the configuration: re-run G5 `oplog-retention`       |
| `CONTRACTED_COLLECTION_MISSING` | A contracted, non-`exclude-ephemeral` collection does not exist (the line gives a count only) | Create the collections (`createCollection`, then `ops-run images-on`), then `clear-halt`; the archive stays valid |

**Collections.** Every collection a code contract names for the application
database must exist; the check runs last, once the window passes. Cross-check
the contracted list against the D0 census before production: a collection the
application creates only on first write may not exist yet, and each one halts
the first `run`.

On a restart the window rules apply to the stored resume point instead:
`RESUME_BEFORE_OPLOG` and `RESUME_TOO_OLD_FOR_IMAGES` mark `RESEED_REQUIRED`
(section 12). While `run` applies, its 5-minute source check pages
`margin-low` under the 24 h margin, before either code is reached
([source checks](../../apps/sync-bridge/README.md#source-checks-every-5-minutes)).

A configuration fix, or creating the collections, keeps the archive only while
the 48 h window holds. A
fresh archive before the first flip loads into a new database or branch
([plan §7.3](./zero-loss-plan.md#73-resume-failure-and-re-seed)).

**Images, again.** Re-run `images-coverage` (section 4) just before the open.
A collection created after the `images-on` apply starts without images; if it
FAILs, run `images-on` for that database and take a fresh archive, because the
current one predates that apply.

## 8. Stream open

Per [§6.1](./zero-loss-plan.md#61-snapshot-point-and-t0) and
[§7](./zero-loss-plan.md#7-stage-d4-live-mirror-route-c--5--7-ew-plus-the-raw-zone-compare-and-reverse-mirror):

- `startAtOperationTime` = the archive's first oplog ts (section 5).
- A transaction group is skipped only if its max clusterTime is ≤ T0. Every
  other group is applied in full, including any of its events before T0
  ([§7.1](./zero-loss-plan.md#71-apply-algorithm)).
- Stream options, exactly: `fullDocument: 'whenAvailable'`,
  `fullDocumentBeforeChange: 'off'`, `showExpandedEvents: true`, and
  `$changeStreamSplitLargeEvent` as the last stage.
- **Never at "now".** The bridge refuses to start without a stored resume
  token or an archive-derived start
  ([§7.3](./zero-loss-plan.md#73-resume-failure-and-re-seed),
  [§15](./zero-loss-plan.md#15-what-i-will-not-do-without-your-explicit-go)).

**Initialise, then run** ([sync-bridge usage](../../apps/sync-bridge/README.md#usage)):

1. **Schema.** The schema owner (the D1 final migrator) applies
   `apps/sync-bridge/src/state/sync-schema.sql`, then
   `apps/sync-bridge/src/state/control-schema.sql`, which adds the control
   columns, `writer_epoch` among them, in one transaction, then `bridge_rw`'s
   grants ([least privilege](../../apps/sync-bridge/README.md#least-privilege)).
   As `bridge_rw`, `init` cannot create a missing part (exit 4, SQLSTATE
   42501).
2. **`init`, once per seeding archive.** `init --archive-meta -` reads the
   section 5 `archive-meta/v1` line on stdin (`--archive-meta <path>` reads a
   file), records the start and T0, and prints the line's sha256 for the
   ledger. Add `--archive-key <final object key>` only under the empty-oplog
   fallback. It refuses an initialised store (exit 2). On a store initialised
   before the writer epoch existed, `init` run once as the schema owner adds
   `writer_epoch` and then refuses the store without writing a row; until
   then `run` exits 5.
3. **`run`**, the image's default command, which Railway restarts on failure.
   It takes the writer lock before it reads anything, runs the section 7
   assertions and opens the stream at the archive start, or at the stored
   token after its first commit.

```bash
# In the sync-bridge service, once per seeding archive (section 5):
<archive-meta/v1 line> | node bin/sync-bridge.ts init --archive-meta - [--archive-key <final object key>]
# The service's command:
node bin/sync-bridge.ts run
# Read-only, with the same variables: wait for lag 0 (exit 7 on timeout).
node bin/sync-bridge.ts status --wait-lag-zero --timeout <seconds>
```

How a one-off command reaches the service with its variables is decided with
the deploy steps (#3012). The image's main process is `run`, not an idle
shell as in ops-run, so `railway ssh` into it is UNVERIFIED.

**Single writer** ([single writer](../../apps/sync-bridge/README.md#single-writer),
#3229). `numReplicas: 1` does not stop a Railway deploy from running two
bridge processes at once. A session advisory lock, a writer epoch claimed at
each acquisition and a compare-and-set on the resume token keep all but one
from committing; a second process waits and applies nothing.

- `SYNC_BRIDGE_PG_URL` must be the direct connection on port 5432 with
  `sslmode=verify-full`, never a pooler. Port 6432, a `-pooler` host label and
  a `*.hyperdrive.local` host are refused before anything connects
  (`PG_URL_POOLER`, exit 2); any other pooler fails the lock's confirmation
  on its own session (exit 6, `writer-lock-unconfirmed`).
- A lost lock is not an exit. PlanetScale ends direct connections on every
  failover, resize and upgrade, so `run` waits with backoff, takes the lock
  again in process with a new epoch and reopens the stream at the stored
  token, spending none of Railway's 3 `ON_FAILURE` retries.
- What no wait fixes ends `run`: exit 4 for a lock session refused with
  SQLSTATE class 28, 3D or 42, a server certificate that fails verification,
  or a host that does not resolve on the first take; exit 5 for a store
  without the schema or the `writer_epoch` column; exit 6 for a pooler. The
  retries fail the same way, and the service stays down until the URL, the
  certificate or the schema is fixed.

Ledger `d4-stream-open`: the Railway deployment id as `run_id`, the start and
T0 as timestamps, and the archive-meta sha256 that `init` printed.

Then wait for **lag 0** and run an **exact verify** under relation v1. The
mirror counts as open only after both. The lag-0 tool is `status
--wait-lag-zero` ([status and waits](../../apps/sync-bridge/README.md#status-and-waits)):
read-only, no lock, no page; exit 0 once the lag is 0 s, 7 on timeout, 3 or 4
at once when the store is `RESEED_REQUIRED` or `HALTED`. Under the empty-oplog
fallback, `--wait-past 'Timestamp(<dump end, rounded up>, 0)'` holds every
unique build and verify until the checkpoint passes the dump's end (section
5). The exact verify is the compare's point-in-time check (section 10), whose
PlanetScale provider is not built yet. During catch-up the dead-man stays
silent: the bridge pings only while its high-water clusterTime is within 60 s
of Mongo's operationTime and its batch is at most 60 s old (#3231,
[§7.5](./zero-loss-plan.md#75-alert-routes-and-dead-man)), and `lag-high`
pages every 5 minutes until the catch-up ends. Arm the dead-man's paging once
lag first reaches 0.

## 9. Credentials

Each value is set by the founder through hidden input, as a Railway service
variable of the one service that uses it, and nowhere else: never in chat, an
argument, a ledger entry, a log or a screenshot. Paste from the password
manager into the Railway dashboard's variable editor. A key file is a regular
file of mode 0600 on the one service that reads it, never a value in git, an
image or a variable another service can read.

| Credential | What it is | Status and owner |
| --- | --- | --- |
| `bridge_cdc` (Mongo), in `SYNC_BRIDGE_MONGO_URI` | find and changeStream on the app database, plus `clusterMonitor` (or find on `local.oplog.rs`) for the window metric, under a G6-style user-defined role ([plan §7](./zero-loss-plan.md#7-stage-d4-live-mirror-route-c--5--7-ew-plus-the-raw-zone-compare-and-reverse-mirror)). The URI must name the application database; `admin`, `local`, `config` and a URI with no database are refused. Measured on mongod 8.0.28, the role that `scripts/migration/lib/g6-roles.mjs` generates lacks `getClusterParameter` (the pre-open `changeStreamOptions` read: `PREIMAGE_CONFIG_UNREADABLE`, so the bridge cannot start) and `listCollections` (the 5-minute image check and `export-evidence`) ([bridge_cdc privileges](../../apps/sync-bridge/README.md#bridge_cdc-privileges)). | **Owner unassigned.** It belongs with the #3015 G6 role scripts, but #3015 schedules G6 for the first enforce-mode fence, not D4. A founder decision assigns it, and the G6 owner decides the proposed delta, because `getClusterParameter` is a cluster privilege. |
| `bridge_rw` (PlanetScale), in `SYNC_BRIDGE_PG_URL` | Exists in [`packages/db/roles/roles.sql`](../../packages/db/roles/roles.sql) as `LOGIN NOINHERIT`, with no password. The URL is the direct connection on port 5432 with `sslmode=verify-full` and no pooler (section 8). Its table and column grants (codec columns included) are generated into the manifest from `apps/sync-bridge/test/support/bridge-rw-grants.sql` and the D1 draft schema; they apply when those objects exist. | Created at G3 by the role manifest. The [G3 checklist](./g3-checklist.md) sets no password at G3; the founder sets it (psql's `\password` prompt) when the production `sync-bridge` service exists, and stores it only there. |
| `SYNC_BRIDGE_FLIP_PG_URL` | `bin/flip.ts` only (#3389): the privileged flip/rollback planner Postgres URL, under the same rules as `SYNC_BRIDGE_PG_URL` (direct, `sslmode=verify-full`, no pooler). Never the forward or reverse URL. Neither the URL nor a host is printed. | Founder item 3016-FD-EXEC: where the CLI runs, and this credential. Nothing deploys the CLI until that decision. |
| `SYNC_BRIDGE_DEADMAN_URL` | The bridge's dead-man check, with the same provider as `BACKUP_DEADMAN_URL` and phone escalation ([§7.5](./zero-loss-plan.md#75-alert-routes-and-dead-man)). `https` only; a token can sit in the URL, so it is never logged. Unset, nothing is pinged. | The founder creates the check and sets the variable on the production `sync-bridge` service. |
| `SYNC_BRIDGE_PAGE_URL` | The bridge's paging webhook: one JSON POST per alert, body exactly `{source, kind, code, ns, at}`, never following a redirect. `https` only and never logged. Unset, alerts (`halt`, `reseed-required`, `margin-low`, `images-missing`, `lag-high` and the rest) only reach stderr. | No paging vendor is named; choosing one is a Gate-1 item (founder question 7). The founder sets it on the production `sync-bridge` service. |
| `COMPARE_DEADMAN_URL` | The compare service's own dead-man, pinged only after a recorded COUNTING or FAIL night. | The founder creates the check when the `compare` service exists (#3017). |
| `COMPARE_HMAC_KEY_FILE` (compare), `--hmac-key-file` (loader), and `SYNC_BRIDGE_HMAC_KEY_FILE` (bridge) | The file holding the disposition register's HMAC key for its `hmac` rows: a regular file of mode 0600 with at least 64 hex characters, the same key for the loader, the compare and the bridge. Neither the key nor its path is printed. Required when any register row is `hmac`. | Key custody is founder decision C4. The file lives only on the services that read it, never in git or an image. |
| `SYNC_BRIDGE_REGISTER_FILE` | Optional. Absolute path of the disposition register export. Unset, applyDisposition is not run. There is no default file: the committed register's rows are `proposed`, and `signed` mode would refuse it. Neither the path nor the rows are printed. | The founder sets it on the production `sync-bridge` service when C4 signs the register. The register itself is not a secret. |
| `SYNC_BRIDGE_REGISTER_STATUS` | Optional with a register file; default `signed`. `signed` refuses any `proposed` row. `any` is for synthetic runs. Set without a register file is refused. | Operator choice on the production `sync-bridge` service. Not a secret. |
| `SYNC_BRIDGE_CANARY_PLAN_FILE` | Optional. Absolute path of the `canary plan` JSON (`gogocash-compare-canary-plan/v1`). Unset, every event applies. A relative path is `CANARY_PLAN_FILE_INVALID`. The withheld-event hook exists only for `<database>.sync_canary`. Neither the path nor a canary id is printed. | The founder sets it on the production `sync-bridge` service when 3017-F-canary plants canaries. The plan itself is not a secret. |
| `SYNC_BRIDGE_PREOPEN_MARGIN_SECONDS` | Loopback-only. May be unset or exactly `0`. `0` drops the 24 h pre-open oplog/pre-image margin so a fresh single-member rs0 can open. Any other value is `PREOPEN_MARGIN_INVALID`; `0` on a non-loopback host is `PREOPEN_MARGIN_NOT_LOOPBACK`. The value is never printed. | **Never set on preview or production.** Only `scripts/migration/d4p-dress-rehearsal.mjs` sets `0`, and only against 127.0.0.1 / localhost. |
| `COMPARE_CANARY_SIGNING_KEY_FILE` | The Ed25519 private key that signs the nightly canary manifest (`canary sign`); the night verifies it with the public key in `COMPARE_CANARY_PUBLIC_KEY_FILE` and never reads the private key. | Custody is founder item 3017-F-canary. It never enters the repository or CI. |
| `SYNC_BRIDGE_REVERSE_MONGO_URI` | `reverse-run` and `reverse-clear-halt`: the Mongo connection string of `bridge_reverse`, under the same rules as `SYNC_BRIDGE_MONGO_URI`. | The founder sets it on the reverse service only. It is never logged. |
| `SYNC_BRIDGE_REVERSE_PG_URL` | The reverse commands' Postgres connection string, under the same rules as `SYNC_BRIDGE_PG_URL`, including the pooler refusal. `bridge_reverse` for `reverse-run`; the schema owner for `reverse-init`. | The founder sets it on the reverse service only. It is never logged. |
| `SYNC_BRIDGE_ECHO_KEY_FILE` | `reverse-run` and `reverse-clear-halt`: the absolute path of the echo key file. A regular file of mode 0600, at least 64 hex characters. Neither the key nor the path is printed. | Founder item 3016-FD-KEYS. The file lives only on the reverse service, never in git or an image. |
| `SYNC_BRIDGE_REVERSE_DEADMAN_URL` | Optional, `reverse-run` only: the reverse mirror's own dead-man. It must not equal `SYNC_BRIDGE_DEADMAN_URL`. Pages share `SYNC_BRIDGE_PAGE_URL`. | The founder creates a separate check and sets it on the reverse service. |

`etl_loader` (section 6) and `verify_ro` (section 10) follow the same rule.
None of these credentials exists before G2.

## 10. Running checks and the exit tracker

Once the stream is open ([§7](./zero-loss-plan.md#7-stage-d4-live-mirror-route-c--5--7-ew-plus-the-raw-zone-compare-and-reverse-mirror)):

- **Lag and counts** every 5 minutes; PG-internal checks hourly.
- **The exact nightly compare** (#3017), under the A1 restore-point redesign
  of [§7.4](./zero-loss-plan.md#74-exact-nightly-compare): restore
  `gogocash-prod` to a point after the last applied group at or before the
  night's T0 and before the next group, at least 5 minutes old (spike S4); set
  the `verify_ro` password on the restored branch, because a restore resets
  role passwords; refuse unless the restored `sync.checkpoint_history` has the
  expected highest `seq`; compare 100% under v1; delete the branch the same
  day. It runs in the private `compare` service with a PlanetScale service
  token whose scoping is UNVERIFIED (G3 checklist). The fallback compare's
  production rechecks are themselves a Gate 2. The PlanetScale PITR provider
  (K16) and the compare image / nightly runner are in-repo; founder deploy
  still needs spikes S4 and S5 (harness
  `apps/migration-compare/spike/pitr/spike-pitr.ts`), the G3 checklist and
  decision 11 for a scoped service token.
- **Canaries** daily: synthetic documents in `sync_canary`, listed in a signed
  manifest before the compare. A night with a missed canary does not count.
  `canary plan`, `sign`, `verify` and `revert` are built (#3262);
  `scripts/migration/canary-plant.mjs` plants when `COMPARE_CANARY_MONGO_URI`
  is set (custody is founder item 3017-F-canary).
- **Dead-man**: `SYNC_BRIDGE_DEADMAN_URL`, plus the compare service's own
  `COMPARE_DEADMAN_URL`.
- **Evidence exports**, at least daily and before every tracker run. In the
  bridge's service, `node bin/export-evidence.ts --environment production
  --out <dir>` reads the store read-only and writes
  `bridge-metrics-production.json` and `coverage-stream-production.json`
  ([evidence exports](../../apps/sync-bridge/README.md#evidence-exports)).
  The three metrics criteria need an export at most 24 h old. A
  `RESEED_REQUIRED` store still gets both files, with one dead letter, and
  the export exits 3; a failed export of a store that is not `STREAMING`
  removes the earlier metrics file, so the tracker finds no metrics rather
  than a stale zero. The compare's `--evidence-out` writes one
  `d4-compare-night/v1` file per night; name it
  `compare-night-production-<night>.json`, so a rerun replaces it, because
  two files for one night end the streak (`duplicate-night`).
- **One coverage file per environment and source.** The tracker sums every
  coverage file in `<dir>`, so a second copy counts twice. Keep only the
  newest export under its fixed name (each export replaces the last), never a
  dated or renamed copy beside it, and at most one workload file.

The exit tracker reads ledger entries (through `verifyLedgerTree` in
`scripts/check-migration-ledger.mjs`) and value-free evidence files. It never
connects to anything, and prints criterion ids, statuses, counts, UTC dates,
step ids, plain file names, collection names and fixed rule codes only:

```bash
node scripts/migration/d4-exit-status.mjs --env production --evidence <dir> --coverage-min <N>
```

- `<dir>` holds the evidence files. They stay in the private evidence store
  ([§2.3](./zero-loss-plan.md#23-where-things-run-control-surfaces)), so the
  tracker runs where they are, in a private service or job with read access to
  that store, never on a laptop or with an agent. Where it runs is decided
  with the compare service (#3017).
- `<N>` is the minimum number of observations per (collection-with-writer ×
  operation); the founder sets it from the D4-P coverage data. Without it the
  `coverage` criterion fails closed (`coverage-min-unset`).
- `--json` prints the same report as one JSON object. `--ledger <dir>` reads
  another ledger root; the default is this repository's.
- Exit 0 is MET, 1 is NOT MET, and 2 is a usage error, unreadable input or a
  ledger whose signatures cannot be checked.

On preview, `node scripts/migration/d4-exit-status.mjs --env preview` applies
the D4-P exit (section 1) with the same files.

**Ledger steps** (`STEP_IDS` in the tracker). An entry counts only when the
ledger checker reports no violation for it (so it validates and is signed), its
time is valid, and its `environment` is the profile's (`d4p-exit` is always
read from `preview`). For each step the latest entry by time decides and must
be PASS, so a later `result: FAIL` undoes an earlier PASS. A violation of the
ledger itself, such as the README fingerprint, means no entry counts
(`ledger-not-verified`).

**Re-runs and order.** `d4p-exit`, `decision-9-production-d4`, the G1, G2, G5
and G7 entries and `images-on` may be applied again after a later step without
breaking the order: re-applying `oplog-retention` after an unplanned restart
([G5 runbook, section 1](./g5-runbook.md#1-order-of-operations)) or before the
open (the `PREIMAGE_EXPIRY_OFF` remedy in section 7), and `images-on` for a
collection created while D4 runs
([§7.1](./zero-loss-plan.md#71-apply-algorithm)). A later step needs an
earlier PASS of each of them that was itself in order. The seeding chain is
strict: `d4-seed-load` must come after the latest `d4-seed-archive`, and
`d4-stream-open` after the latest of both, so a newer archive needs a newer
load and a newer open. An `images-on` between the archive and the open still
dates the archive (section 7).

| Step id                        | Recorded by                                                       | Section |
| ------------------------------ | ----------------------------------------------------------------- | ------- |
| `d4p-exit`                     | The founder, at the D4-P exit (environment `preview`)             | 1       |
| `decision-9-production-d4`     | The founder's decision 9                                          | 1       |
| `g1-processor-transfer-update` | The founder, when G1 is published                                 | 1       |
| `g2-branch-protection`         | The founder, when G2's branch settings are in place               | 1       |
| `w-1-synthetic-only-preview-waiver` | The founder, preview only, synthetic data only              | 1       |
| `d4p-preview-decisions`        | The founder, K-D2–K-D9 preview defaults                       | checklist |
| `g7-spend-headroom`            | The founder, from the Railway dashboard                           | 2       |
| `oplog-retention`              | The founder's `ops-run oplog-retention` apply (G5)                | 3       |
| `images-on`                    | The founder's `ops-run images-on` apply, one per database         | 4       |
| `d4-seed-archive`              | The founder, with the archive's `archive_key`                     | 5       |
| `d4-seed-load`                 | The founder, after the `migration-loader` load verifies           | 6       |
| `d4-stream-open`               | The founder, when the bridge opens the stream                     | 8       |
| `d4-conformance-14-2-b`        | The founder, with the green §14.2-B Depot run id                  | 11      |
| `d4-kill-resume`               | The founder, after the production kill-and-resume passes (Gate 2) | 11      |

**Exit criteria** (`CRITERIA`). The tracker reports every criterion, in this
order, as MET or NOT_MET with a reason code. The exit is MET only when every
criterion that gates the environment (`gating` in the report) is MET; the
others are printed as `info`.

| Criterion                   | Met when                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Production    | Preview      |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ------------ |
| `prereq-d4p-exit`           | The latest `d4p-exit` entry with environment `preview` is PASS.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | `gating`      | `info`       |
| `prereq-decision-9`         | The latest `decision-9-production-d4` entry is PASS. The founder decides it after the D4-P exit (section 1); the tracker does not order the two.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | `gating`      | `info`       |
| `prereq-g1`                 | The latest `g1-processor-transfer-update` entry is PASS. On preview, a PASS `w-1-synthetic-only-preview-waiver` (synthetic data only) also meets it (`via w-1-synthetic-only-preview-waiver`). On production it is `info` only; W-1 never meets production G1. Production and any real customer data still require a G1 PASS before they move.                                                                                                                                                                                                                                                                                                                                                                                      | `info`        | `gating`     |
| `prereq-g2`                 | The latest `g2-branch-protection` entry is PASS. On preview, the same PASS `w-1-synthetic-only-preview-waiver` also meets it. On production it is `info` only, as for G1. W-1 never meets production G2.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | `info`        | `gating`     |
| `prereq-g5`                 | The latest `oplog-retention` entry is PASS and timed at or after the `d4p-exit` and decision 9 entries. A later PASS re-apply keeps it MET.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | `gating`      | `info`       |
| `prereq-g7`                 | The latest `g7-spend-headroom` entry is PASS and timed at or after the `d4p-exit` and decision 9 entries. G5 and G7 may come in either order.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | `gating`      | `info`       |
| `prereq-collmod`            | Every `images-on` entry names its `database` (else `no-database`) and has `applied_at` (else `no-applied-at`), the latest entry of every database is PASS (else `latest-not-pass`), and each database's latest entry is timed at or after an in-order PASS of every earlier step (G5 and G7 on production, G1 and G2 or W-1 on preview). An earlier time is `before-previous-step`, and every later prerequisite then waits (`previous-step-not-met`).                                                                                                                                                                                                                                                                                    | `gating`      | `gating`     |
| `prereq-seed-archive`       | The latest `d4-seed-archive` entry is PASS, has `applied_at`, is timed at or after an in-order collMod, and the stamp in its `archive_key` is strictly later than every `images-on` entry up to the stream open that followed this archive, or every `images-on` entry when there is none (else `archive-not-newer-than-collmod`), and than the last `purge-*` or `backfill-*` `applied_at` (else `ARCHIVE_NOT_NEWER_THAN_LAST_APPLY`). A key that is not a final backup key with a real UTC stamp gives the archive rule's code, such as `ARCHIVE_KEY_INVALID`.                                                                                                                                                                   | `gating`      | `gating`     |
| `prereq-seed-load`          | The latest `d4-seed-load` entry is PASS, has `applied_at`, and is timed at or after the latest archive entry.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | `gating`      | `gating`     |
| `prereq-stream-open`        | The latest `d4-stream-open` entry is PASS, has `applied_at`, and is timed at or after the latest load entry.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | `gating`      | `gating`     |
| `nightly-compares`          | Counting back from the newest compare night, the run of consecutive counting nights is at least 14 on production and 7 on preview. The newest night must be yesterday or today (UTC), else `stale`. A night counts when its file says `EXACT` and it is not before the `d4-stream-open` date. A missing night, a `DIFF` or `INCOMPLETE` night, a missed canary or two files for one night ends the run (`streak-short`, detail `streak <k> of <n>`). A `d4-compare-night/v1` file for the environment that the tracker ignores, such as an `EXACT` verdict with a missed canary or an unknown field, is `unreadable-night` until it is fixed or removed, and so is any `.json` evidence file that does not parse or exceeds 1 MiB. | `gating` (14) | `gating` (7) |
| `coverage`                  | Every (collection × `insert`, `update`, `replace`, `delete`) pair is observed at least `<N>` times, for every collection in the committed code contracts (`packages/db/contracts/code`). On production, production `stream` counts are summed with preview `workload` counts, and the report says how many pairs reached `<N>` only through the preview workload; a preview `stream` or production `workload` file does not count there and is listed as ignored (`source-not-counted`). On preview, both preview sources count. A short pair is `pairs-short`, naming at most 20 pairs.                                                                                                                                           | `gating`      | `gating`     |
| `dead-letters`              | The newest bridge metrics export for the environment is at most 24 h old (else `stale-metrics`) and reports 0 dead letters (else `nonzero`). Exports at the same newest time: the worst count decides.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | `gating`      | `info`       |
| `namespaces-without-images` | The same export reports 0 namespaces without images.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | `gating`      | `info`       |
| `unmapped-events`           | The same export reports 0 unresolved unmapped events.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | `gating`      | `info`       |
| `conformance-14-2-b`        | The latest `d4-conformance-14-2-b` entry is PASS (else `no-entry` or `latest-not-pass`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | `gating`      | `info`       |
| `kill-and-resume`           | The latest `d4-kill-resume` entry is PASS (else `no-entry` or `latest-not-pass`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | `gating`      | `info`       |

Without `--evidence`, `nightly-compares` and the three metrics criteria are
NOT_MET with `no-evidence-dir`, and so is `coverage` once `<N>` is set.

**Evidence files** (`EVIDENCE_SCHEMAS`). Each `.json` file in `<dir>` is one
JSON object whose `schema` field names its kind and version. Emitting these is
a contract for the compare service (#3017) and the bridge (#3020): the tracker
reads exactly these fields and ignores the whole file, naming only the file and
a rule code, on an unknown schema, an unknown or missing field, an invalid
value, or a count that is not a non-negative safe integer. Only regular `.json`
files up to 1 MiB are read; name them in lowercase kebab case with no run of
more than 8 hex digits (for example `night-production-<date>.json`) so the
report can print the name. A file holds names, counts, dates and verdicts
only, never a document value or id.

| Schema                 | Written by                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Fields                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `d4-compare-night/v1`  | The nightly compare (#3017), one file per night                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `schema`; `environment` (`production` or `preview`); `night`, the UTC date compared (`YYYY-MM-DD`, not in the future); `run_id`, 1 to 128 of `A-Z a-z 0-9 . _ -`; `documents_compared`; `unplanned_diffs`; `canaries_planted`; `canaries_found`; `canary_manifest_sha256`, 64 lowercase hex; `verdict`, `EXACT`, `DIFF` or `INCOMPLETE`. `EXACT` must agree with the counts (0 unplanned diffs, and `canaries_found` equals `canaries_planted`, which is at least 1), or the file is ignored as `inconsistent-verdict`. |
| `d4-bridge-metrics/v1` | The bridge (#3020), exported at least daily                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `schema`; `environment`; `exported_at`, a strict UTC time ending in `Z` (more than 5 minutes ahead of the tracker's clock is ignored); `dead_letters`; `namespaces_without_images`; `unresolved_unmapped_events`. The newest export decides.                                                                                                                                                                                                                                                                            |
| `d4-coverage/v1`       | The bridge (#3020): `source` `stream` for live traffic, and `workload` for the scripted D4-P workload on preview ([§7.6](./zero-loss-plan.md#76-d4-p-preview-first-run-before-any-production-collmod-or-oplog-gate-2)). Also `scripts/migration/d4p-workload.mjs --evidence-out`: a run on a throwaway loopback replica set, labelled `preview` and `workload`, that counts the script's own change stream, not the bridge. Whether production may count it is an open founder question (#3014); keep it out of a production `--evidence` directory | `schema`; `environment`; `source`, `stream` or `workload`; `collections`, a list with one object per collection: `collection` (a collection name, 1 to 120 of `A-Z a-z 0-9 _ . -`) and its `insert`, `update`, `replace` and `delete` counts. A collection listed twice ignores the file.                                                                                                                                                                                                                               |

## 11. The production kill-and-resume and §14.2-B

**The 1 h kill-and-resume** is part of the §7 exit, and in production it is
an explicit Gate-2 step: the founder stops the production bridge for one hour,
then restarts it, at an announced time with the 72 h clock (section 12) well
clear.

- Before: lag 0, the oplog and pre-image margin above 24 h (section 7), and a
  recent exact compare at 0 unplanned diffs.
- Pass: the bridge resumes from its stored token without `RESEED_REQUIRED`,
  lag returns to 0, and the next exact nightly compare has 0 unplanned diffs.
  The stopped bridge goes silent and the dead-man's provider pages; that is
  expected and shows the alert route works. `lag-high` pages through
  `SYNC_BRIDGE_PAGE_URL` until the backlog drains.
- Ledger `d4-kill-resume`: the Railway deployment ids as `run_id`, with the
  stop and restart times.
- The owner-run 1 h soak on a local replica set (`npm run soak -w
  @gogocash/sync-bridge -- --duration 3600 ...`, #3020) is the repository
  proof that comes first; it is not this step.

**§14.2-B** ([plan §14.2](./zero-loss-plan.md#142-conformance-and-chaos)) is
the full conformance and chaos suite in
`.depot/workflows/sync-bridge-conformance.yml` (#3018), run before D4 and
before every flip on production's mongod version (section 5) and
`postgres:18` with `C.UTF-8`. Under A1 its compute-restart case is a primary
failover mid-group. The workflow is merged and green on rs0 and Postgres 18:
the crash tier with kill -9 at every stage (C2, #3224), the case registry
and raw-BSON fidelity corpus (#3249), the dead-man drill and global halt
(#3256), and the Postgres outage and mongod restart mid-group (#3265). It
runs on pull requests that touch the bridge and on manual dispatch, with no
schedule; whether it becomes a required gate, and when it runs, is a founder
decision (#3018). Its step summary prints the entry's `post_counts` and
result: PASS only when every covered case passed and no case in
`apps/sync-bridge/test/conformance/cases.ts` is pending, so the entry cannot
pass while #3018 still lists a pending case, such as the PgBouncer half of
the failover case, which waits on spike S1. Ledger `d4-conformance-14-2-b`
with the green Depot run id as `run_id`.

## 12. Halt and re-seed

- **Halting is always allowed**
  ([§2.4](./zero-loss-plan.md#24-continuity-one-human)): the agent and
  automation may halt, pause or stop the stream without approval. Only resume,
  flip and a production re-seed need the founder.
- **The 72 h clock.** A halt keeps the resume token valid only while the oplog
  and pre-images still cover it: 72 h of oplog and 259200 s of pre-images
  under G5, paged at a margin below 24 h. Pages go to the founder, and to the
  G8 person once one exists; until G8 there is one human.
- **`RESEED_REQUIRED`** follows [§7.3](./zero-loss-plan.md#73-resume-failure-and-re-seed).
  The bridge persists it, stops applying and pages. Before any flip: a fresh
  archive (section 5), a load into a new database or branch (section 6;
  branch time spike S5, and the restored branch needs its role passwords and
  extensions set again), the stream per §6.1 (sections 7 and 8), lag 0 and an
  exact verify, then the switch of each Hyperdrive config. Keep the old target
  until the new one verifies. After the first flip, re-seed only the
  Mongo-owned groups in place, through staging tables. **Never promote over
  PG-owned tables.**
- **Clearing a halt** after the cause is fixed: `clear-halt --reason <stored
  halt code> --operator <name> --environment production` runs a read-only
  check and a rolled-back probe, prints the plan and its `plan_digest`, and
  stops (exit 2, `confirmation-required`) until the founder approves that
  digest; then rerun it with `--confirm-plan-digest <plan_digest>`. It prints
  a `d4-clear-halt` ledger draft and never clears `RESEED_REQUIRED`
  ([clearing a halt](../../apps/sync-bridge/README.md#clearing-a-halt)).
- **`images-off`** is for decommission only, after the bridge has stopped for
  good. Never use it as a rollback while the stream runs: events without
  post-images force the delta rebuild or a halt.

## Open founder questions

Each has a recommended answer; none blocks this draft.

1. **`bridge_cdc` owner and its two missing privileges.** Which issue creates
   the production `bridge_cdc` user and role, and when? #3015 does not
   schedule G6 before D4, and #3024 creates only Postgres roles. The
   generated role also lacks `getClusterParameter` and `listCollections`
   (section 9). Recommended: #3015 owns the user, and the G6 owner adds the
   proposed delta, since without `getClusterParameter` the bridge cannot
   start.
2. **One database per `images-on` run.** `OPS_RUN_MONGO_URI` names one
   database, and a URI is never an argument. How the production `ops-run`
   service switches database between runs (one variable change per database,
   or one service variable per database) is decided with the service config,
   which ops-run decision 8 leaves open now that the image is built.
3. **The `bridge_rw` password.** The #3012 spec has the founder set it at G3;
   the merged [G3 checklist](./g3-checklist.md) sets no password at G3 and
   defers it to the service that uses it. This runbook follows the checklist
   (section 9). Recommended: confirm the checklist.
4. **`<N>` for coverage**, set from the D4-P coverage data, and whether the
   loopback workload file counts toward production coverage (#3014).
5. **The G4 evidence source.** Until it is decided, every `ops-run --apply`
   exits 4, so no production step in sections 3 and 4 can run.
6. **Where `archive-meta` runs for the seeding archive** (section 5). Built:
   `migration-loader archive-meta --archive` in the loader image, which
   copies `packages/data-model/bin/archive-meta.ts`. Pipe the line into
   `init --archive-meta -` next to the archive, without a laptop.
7. **The paging vendor behind `SYNC_BRIDGE_PAGE_URL`** (section 9), a Gate-1
   item. Recommended: the dead-man provider already used for
   `BACKUP_DEADMAN_URL`, if its webhook accepts the bridge's JSON POST
   (UNVERIFIED), so no new vendor is added.
8. **The §14.2-B schedule and gate** (section 11): whether the conformance
   workflow becomes a required gate before D4 and every flip, and whether it
   runs on a schedule (a Depot budget call).
9. **The register's HMAC key custody** (C4, section 9): where the key file
   lives for the loader, the compare and the bridge.
