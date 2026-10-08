# ops-run

The digest-gated runner for Gate-2 MongoDB steps of the Mongo to PlanetScale
Postgres migration (#3042, [zero-loss plan](../../docs/migration/zero-loss-plan.md)
gates G4, G5 and G6, stage D0.5). It touches MongoDB only.

A run is a dry-run unless you ask for more. A dry-run reads live state, prints
the plan and a 16-hex `plan_digest`, and sends read commands only. Apply
recomputes the plan from live state immediately before writing, and refuses
unless the digest you confirm matches it and a scheduled restore-drill PASS no
older than 7 days exists (G4). After a verified apply it prints a draft
[ledger](../../docs/migration/ledger/README.md) entry for the founder to fill
and sign.

**Status:** not deployed. No Railway service exists yet. The image, its bake
target and its proof workflow (S9) are built but never published (see
[The image](#the-image)); the auth-enabled role steps (S6, with G6) wait on
founder decision 3. Publishing the image and creating the private service
wait on G2 (#2785), G7 (#3035) and founder approval. Until the founder
sets `OPS_RUN_G4_SOURCE` (see [How the gates work](#how-the-gates-work)), every `--apply`
exits 4. An irreversible step's `--apply` exits 2 before that, until a
[pre-apply dump](#pre-apply-dumps) location is configured.

## Steps

| Step                       | What apply does                                                                                                                                                       | Irreversible                     |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| `images-on`                | One `collMod` per regular collection to set `changeStreamPreAndPostImages.enabled: true`; skips `system.*`, views and time-series, and halts on any other type.       | No (`images-off`)                |
| `images-off`               | The same with `enabled: false`, for decommission.                                                                                                                     | No (`images-on`)                 |
| `oplog-retention`          | G5: `replSetResizeOplog {minRetentionHours: 72}`, then `setClusterParameter {changeStreamOptions: {preAndPostImages: {expireAfterSeconds: 259200}}}`. Sets exactly 72 h and 259200 s, lowering a higher value. **Single-member replica sets only**: it refuses a set with more than one member, because `replSetResizeOplog` changes only the member it runs on. | No, but see the restart note     |
| `purge-identity-documents` | D0.5: one `update` with `multi: true` that unsets `id_card` and `passport`, from the declarative manifest in `manifests/`, which is pinned to the reviewed API script. Needs MongoDB 7.0 or later (`$toHashedIndexKey`). | **Yes**: needs `--pre-apply-dump` and a [dump location](#pre-apply-dumps) |
| `backfill-gototrack-detection-retention` | D0.5, on `gogosense_detection_events`: two `update`s with `multi: true`, the redaction (unset `package_name`, `url` and `notification_text` on unmatched rows), then the stamp (set the 90-day `expires_at` on rows that lack it), from the manifest in `manifests/`, which is pinned to `apps/api/scripts/backfill-gototrack-detection-retention.ts`. The TTL index deletes every stamped row already past its 90 days within about a minute, and ops-run waits for those deletions before it takes `applied_at`. The plan has no total and counts those rows against the start of the UTC day; see below. Needs MongoDB 7.0 or later. | **Yes**: needs `--pre-apply-dump` and a [dump location](#pre-apply-dumps) |
| `oplog-window`             | **A read-only check, with no apply** (#3013). It reports the G5 retention horizon as two verdicts, `config` and `window`, and PASS or FAIL; see below. `--apply` exits 2 before connecting. | Nothing to undo: it never writes |
| `images-coverage`          | **A read-only check, with no apply** (#3012). It proves `changeStreamPreAndPostImages.enabled: true` on every regular collection in every non-system database, the plan §7 exit's zero namespaces without images; see below. `--apply` exits 2 before connecting. | Nothing to undo: it never writes |
| `preimage-storage`         | **A read-only check, with no apply** (#3014). It records D4-P's collMod storage impact: pre-image totals, oplog size and maximum, filesystem headroom and each regular collection's sizes and `avgObjSize`, once before `images-on` and once with `--post-apply` after it; see below. `--apply` exits 2 before connecting. | Nothing to undo: it never writes |
| `sync-barrier`             | One `insert` of a `{_id, at}` barrier document into `sync_barrier`, as the insert-only `ops_barrier` role, with `w: "majority"`; then it prints the `_id` and the insert's `operationTime` for the bridge's lag-0 wait (#3016, plan §8 step 2, §8.1 flip step 1, §9.4 T+15); see below. | No, but nothing removes a barrier: `ops_barrier` cannot |
| `g6-roles-create`          | Create or update the `g6-roles/v1` plan roles in admin from this image's plan lock (`createRole` / `updateRole`, digest-gated; #3042, #3015). Roles that already match are skipped. Needs `createRole` and `updateRole` on admin (break-glass today). | No (`g6-roles-revoke`) |
| `g6-roles-revoke`          | `dropRole` for each plan role that still exists in admin (digest-gated; #3042, #3015). Unplanned custom roles are never touched. Needs `dropRole` on admin (break-glass today). | No (`g6-roles-create`) |
| `g6-roles-drift`           | **A read-only check, with no apply** (#3015, G6 step 5). One `rolesInfo` on admin compares the live custom roles with the `g6-roles/v1` plan this image generates for the target database, and reports missing and extra privileges as counts; see below. Needs `viewRole` on admin. `--apply` exits 2 before connecting. | Nothing to undo: it never writes |

`oplog-retention` reads the minimum retention in effect from
`serverStatus().oplogTruncation.oplogMinRetentionHours`, and the startup flag
from `getCmdLineOpts().parsed.storage.oplogMinRetentionHours`. The step's
header in `src/steps/oplog-retention.ts` records both as verified against a
throwaway mongod 8.0.28 replica set. `replSetResizeOplog` does not survive a
restart, so making 72 hours permanent (the startup flag) stays a founder step
(plan G5).

### The GoGoTrack retention backfill

`backfill-gototrack-detection-retention` runs the two writes of
`apps/api/scripts/backfill-gototrack-detection-retention.ts` from
`manifests/backfill-gototrack-detection-retention.json`. A parity spec in the
API workspace (`apps/api/src/migration/ops-run-retention-manifest.parity.spec.ts`)
pins the manifest's filters, the unset field list, the stamp pipeline, the
90-day retention and the collection name to the script and the schema.

- **Redaction first.** One update unsets the three observation fields on every
  `matched: false` row that still carries one. Matched rows are activation
  evidence and keep them.
- **Then the stamp.** One pipeline update sets
  `expires_at = (observed_at, else createdAt) + 90 days` on every row that
  lacks `expires_at`. The `{expires_at: 1}` TTL index (`expireAfterSeconds: 0`)
  then deletes every stamped row already past its 90 days; the TTL monitor
  runs about once a minute. That deletion is the intended outcome, and it is
  the irreversible part: the redaction can be restored from the pre-apply dump,
  the deleted rows cannot (see [Pre-apply dumps](#pre-apply-dumps)).
- **Order and failure.** The stamp is sent only after the redaction succeeds;
  an update with a write error, a write-concern error or no usable `n` halts
  the step with codes only, so a failed redaction sends no stamp. An empty
  part sends no update.
- **`applied_at` waits for the deletions.** The apply has finished only once
  the TTL monitor has deleted the rows the stamp expired: an archive taken
  before then still holds those rows, including the observation fields of
  matched rows, which the redaction leaves. So after verify passes, ops-run
  polls the step's `pendingDeletions` until it reads zero, then takes
  `applied_at`. The step reads the server clock once (`hello.localTime`) and
  counts rows whose `expires_at` is a date before it, with majority read
  concern, so zero means the deletions are majority-committed; rows that
  reach their deadline later are ordinary expiry and are not counted.
  ops-run prints `pending deletions: N documents are past their deadline;
  waiting up to 900 s ...` and then `pending deletions: none left after S s.`,
  and `post_counts` gains `documents_awaiting_deletion: 0`. It reads every
  5 s for up to 15 minutes. If rows remain at the bound (the TTL index is
  missing, the monitor is off or the backlog is too large), the run exits 5,
  prints no PASS draft and withholds `applied_at`: leave it out of the FAIL
  entry, so the archive rule refuses every archive
  (`LEDGER_APPLY_TIME_MISSING`), until a later run of this step prints one
  (with nothing left to write it sends no update, and it waits the same way),
  then record that time in the FAIL entry too.

The plan only counts: `count` commands, plus one aggregate of `$match` and
`$count` for the expired rows, because the `count` command has no `$$NOW` on
MongoDB 8.0. It reports the rows to redact, the rows to stamp,
`stamp_expired_by_day_start` (rows to stamp whose 90 days ended before the
start of the current UTC day, by the server's clock) and
`stamp_without_observation_time` (rows to stamp with neither `observed_at` nor
`createdAt`: the stamp writes `null` for them, so TTL never deletes them).
There is deliberately **no total**: the collection gains a row on every app
switch, so a total would make every digest stale before it could be confirmed.
The expired count is truncated to the UTC day for the same reason, so a
dry-run and an apply on the same UTC day agree. It is a lower bound: rows that
cross the 90-day line later that day are stamped and deleted too. Rows written
before the #973 fix (committed on 2026-07-28; its deploy date is not in the
repository) keep crossing that line until about 2026-10-26, so until then a
dry-run and an apply on different UTC days exit 3.

Verify needs both remaining counts at zero. The lowest-`_id` row each update
matched is checked by `$type` only: the redacted one must carry no
observation field, and the stamped one must carry `expires_at`. Either one
being gone passes, because TTL deleting a stamped row past its 90 days is the
intended outcome. Untouched controls work as in the identity purge.

### The `oplog-window` check

`oplog-window` is a check, not a step: its module exports `kind: "check"` with
`plan`, `evaluate` and `counts`, and no `apply` or `verify`. A check runs the
same path as a dry-run (allowlisted reads, the printed report and its
`plan_digest`), then prints `check: PASS` or `check: FAIL`, any
`check: note:` lines that qualify the verdict, and one reason per missed
target. It exits 0 on PASS and 6 on FAIL. The guard never leaves the read
phase for a check, and the registry refuses a check that defines `apply`,
`verify`, `appliedCounts` or `requiresPreApplyDump`. A separate check
subcommand was not added: it would duplicate the target parsing, appName,
guard and digest wiring that a registered step already gets.

`--post-apply` is accepted only by a check that declares
`acceptsPostApply: true` (today, `oplog-window` and `preimage-storage`); on any other step or check it
exits 2 before connecting. The check records the mode in its report, so the
mode is printed and bound into the `plan_digest`.

It sends seven reads and nothing else: `replSetGetStatus`, `serverStatus`,
`getCmdLineOpts` and `getClusterParameter changeStreamOptions` on admin
(parsed by the same functions `oplog-retention` uses), then the first and last
`local.oplog.rs` entry and the oldest `config.system.preimages` entry, each a
fixed timestamp-only `find`. It judges two verdicts on every run:

- `config`: the minimum retention in effect is at least 72 h, and pre-image
  `expireAfterSeconds` is exactly 259200, the value `oplog-retention` sets.
- `window`: the observed oplog window is at least 72 h, plan G5's
  `timeDiffHours >= 72`.

By default the run is the weekly G5 record, and exit 0 needs both verdicts.
With `--post-apply`, for the run straight after `oplog-retention`, exit 0
needs `config` alone, and the output says so in a `check: note:` line. The
configuration does not stand in for the window: a minimum retention stops
truncation from the moment it takes effect, but entries an oplog capped by
size had already truncated are gone, so the window can stay short for up to
72 h after the apply, and the check cannot tell a young oplog from a truncated
one.

Its report holds durations and counts only:

| Field                                          | Meaning                                                                                                  |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `replica_set_members`                          | The oplog figures are those of the member the driver reads (the primary); each member has its own oplog. |
| `mode`, `requires`                             | `weekly` (the default) needs `config` and `window`; `post-apply` needs `config`.                         |
| `oplog.window_seconds`, `oplog.window_hours`   | Newest minus oldest oplog entry. The hours round down to 0.01 h, so they never round up to 72.           |
| `oplog.min_retention_hours`                    | The minimum in effect (`serverStatus`).                                                                  |
| `oplog.startup_min_retention_hours`            | The startup flag (`getCmdLineOpts`), which a restart reverts to.                                         |
| `oplog.reverts_on_restart`                     | The minimum in effect is above the startup flag, so a restart lowers it.                                 |
| `pre_images.expire_after_seconds`              | `expireAfterSeconds`, or `off`.                                                                          |
| `pre_images.oldest_age_seconds`                | Age of the oldest pre-image against the server clock; `null` when there are none or the read timed out. Reported, not judged. |
| `pre_images.oldest_age_timed_out`              | The oldest pre-image read ran past its `maxTimeMS`; the verdicts are unaffected.                         |
| `verdicts.config`, `verdicts.window`           | Each verdict, PASS or FAIL, whatever the mode.                                                           |
| `result`                                       | PASS when every verdict in `requires` passes.                                                            |

The check runs at the weekly peak, as plan G5 requires. The oldest pre-image
is found with one collection scan and a top-1 sort, because the collection is
clustered by collection UUID first; every local and config read is bounded by
`maxTimeMS` 60000. When the server stops the pre-image read at that bound
(code 50), the age is `null`, `oldest_age_timed_out` is true, a
`check: note:` line says so, and both verdicts stand; any other error halts
the check with exit 1. The founder procedure is
[docs/migration/g5-runbook.md](../../docs/migration/g5-runbook.md).

### The `images-coverage` check

`images-on` turns pre- and post-images on only in the database
`OPS_RUN_MONGO_URI` names. Plan I1 counts every non-system database, and the
plan §7 exit needs zero namespaces without images, so `images-coverage` reads
them all. It is a check like `oplog-window`: same output, exit 0 on PASS and 6
on FAIL, no `--apply` (exit 2 before connecting) and no `--post-apply`.

It sends only reads:

1. `listDatabases {nameOnly: true, authorizedDatabases: false}` on admin, so a
   user who may not list every database gets an error, not a shorter list.
2. For each database it returns except admin, local and config, one
   `listCollections {nameOnly: false, authorizedCollections: false}`, sent on
   the guard's `listed:<name>` handle. The guard allows that exact command on a
   listed database and nothing else, in any phase, and refuses a name that is
   empty, over 63 bytes, contains `/ \ . " $`, a space or NUL, or is a server
   database.

Each listing applies the images steps' rules: `system.*`, views and
time-series collections are skipped (the server refuses the option on them),
an unknown collection type halts the check, and so does a second cursor batch.
The report is `{target, target_listed, databases: [{name, eligible, enabled,
without_images}]}`, with names in code-unit order, and the counts are
`databases_checked`, `collections_eligible` and `collections_without_images`.

It PASSes when the target database is among the listed databases and no listed
database has a regular collection without images. Each miss is one reason,
`<db>.<collection> does not have changeStreamPreAndPostImages enabled.`, and a
target that `listDatabases` does not return is a reason of its own. When more
than one database is listed, a `check: note:` line says that `images-on`
changes only the database in `OPS_RUN_MONGO_URI`.

So the §7 collMod is one `images-on` run per database: for each database the
check names, a dry-run and a digest-confirmed apply with `OPS_RUN_MONGO_URI`
naming that database, each ledgered as its own `images-on` entry. Then run
`images-coverage` until it PASSes; its digest and PASS are the evidence that
no namespace lacks images. Run it again before the stream opens, because a
collection created after the apply starts without images.

### The `preimage-storage` check

D4-P's scope (plan §7.6) lists the collMod storage impact: what turning change
stream pre- and post-images on costs in storage. `preimage-storage` records it,
read-only, from the sources of the
[g5-runbook](../../docs/migration/g5-runbook.md) §4 worksheet. It is a check
like `oplog-window`: same output, exit 0 on PASS and 6 on FAIL, no `--apply`
(exit 2 before connecting), and it accepts `--post-apply`. Run it twice on
preview, with `OPS_RUN_MONGO_URI` naming the database `images-on` changes:

1. Before `images-on`, without flags: the baseline (`mode: baseline`).
2. After `images-on` and a sample of updates, replaces or deletes, with
   `--post-apply` (`mode: post-apply`).

The difference between the two records is the impact. ops-run keeps no state
between runs, so the two printed records, each with its own `plan_digest`, are
the evidence; the check does not subtract them. It sends only reads:

- `replSetGetStatus` on admin, for the member count. Every figure is the
  connected member's (the primary); each member has its own oplog.
- `serverStatus` on admin: `changeStreamPreImages.numDocs`, `totalBytes` (the
  worksheet's `P_now`) and `storageSize`, the server's own totals for
  `config.system.preimages`, so no pre-image is ever read.
- `dbStats` on the target: `fsTotalSize` (`V`), `fsUsedSize` (`U`) and
  `dataSize` (two readings give `G`).
- One fixed aggregate on local, matched byte for byte by the guard: `$collStats`
  of `local.oplog.rs` projected to `size` (`O_now`), `maxSize` (`O_max`) and
  `storageSize`, so neither the host name nor any WiredTiger statistic is read.
- `listCollections` on the target, with the images steps' skips (`system.*`,
  views and time-series; an unknown type or a second batch halts), then one
  `$collStats` aggregate per regular collection, projected to `count`, `size`,
  `avgObjSize` (the worksheet's `s`) and `storageSize`.

Every local and target aggregate is bounded by `maxTimeMS` 60000. `$collStats`
reads the storage engine's statistics, not documents. The report holds names,
sizes in bytes and counts only:

| Field                                                                     | Meaning                                                                                                                     |
| ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `replica_set_members`                                                     | The oplog and filesystem figures are the connected member's.                                                                |
| `mode`                                                                    | `baseline` (the default) or `post-apply`.                                                                                   |
| `filesystem.total_bytes`, `used_bytes`, `headroom_bytes`                  | `V`, `U` and the headroom `H = V - U`.                                                                                      |
| `oplog.size_bytes`, `max_size_bytes`, `storage_bytes`                     | `O_now`, `O_max` and the oplog's bytes on disk.                                                                             |
| `oplog.below_max`                                                         | The oplog is below `O_max`, so its size change between two runs is the bytes written (how the worksheet measures `e`).      |
| `pre_images.documents`, `total_bytes`, `storage_bytes`                    | The server's pre-image totals across every database; `total_bytes` is `P_now`.                                              |
| `database.name`, `data_bytes`, `eligible`, `with_images`                  | The target, its `dataSize`, its regular collections and how many have images.                                               |
| `collections[]`                                                           | Per regular collection, in code-unit order: `name`, `images_enabled`, `documents`, `data_bytes`, `avg_obj_bytes` (`s`, 0 for an empty collection) and `storage_bytes`. |

The verdict says whether a run is the record it claims to be, never whether
the impact is acceptable: an alert threshold needs the largest bulk script's
dry run and a founder margin (the worksheet's `N`, `e` and `M`), which no read
supplies. A baseline PASSes when no regular collection in the target has
images yet; a `--post-apply` run PASSes when every one has them. Each miss is
one reason naming `<db>.<collection>`. Two `check: note:` lines qualify a
verdict without changing it: an oplog at or above `O_max`, whose size change is
then not the bytes written, and a `--post-apply` run with no pre-image stored
yet. A reply the check cannot read halts it with exit 1, including a `dbStats`
`fsTotalSize` of 0, which the server returns for a database with no storage
yet.

The pre-image totals cover every database on the server, so writes to another
database between the two runs are in the delta too; take both runs while only
the D4-P sample writes. The counts (`fs_*_bytes`, `oplog_*`,
`pre_images_*`, `database_data_bytes`, `collections_eligible`,
`collections_with_images`, `post_apply_mode`, `replica_set_members`) fit a
ledger entry's `pre_counts` (the baseline) and `post_counts` (the
`--post-apply` run); a unit test renders both through `validateEntry`. Whether
the record is a signed entry of its own, and its `step_id` and `run_id`, is
the founder decision the g5-runbook already records for the weekly
`oplog-window` record. The credential needs the `dbStats` action on the
target and `collStats` on its collections and on `local.oplog.rs`, as well as
the admin reads; the smallest built-in role is UNVERIFIED, as for
`oplog-window`. The proposed `gogocash_ops_ddl` role (#3015) holds neither
action yet ([g6-identities.md](../../docs/migration/g6-identities.md)), so as
a user holding only that role the check halts with exit 1 and writes nothing.

### The sync barrier

Lag 0 in the plan (§8 step 2, §8.1 flip step 1, §9.4 T+15) means a
`sync_barrier` document written by `ops_barrier` has been applied by the
forward bridge: every write committed before it is then in Postgres.
`sync-barrier` writes that document, and
[`apps/sync-bridge/src/flip/barrier.ts`](../sync-bridge/src/flip/barrier.ts)
waits for it.

- **Where.** `<db>.sync_barrier`, where `<db>` is the database
  `OPS_RUN_MONGO_URI` names. Which database holds `sync_barrier` is a founder
  fact (decision 10 below), so it is that configuration, not a step input.
- **As whom.** The step is built to run as a user holding only the generated
  `ops_barrier` role (`insert` on `sync_barrier`, nothing else, not even
  `find`). Its plan sends `hello`, which needs no privilege, and
  `listCollections {filter: {name: "sync_barrier"}, nameOnly: true,
  authorizedCollections: true}`, which lists the collections the user holds a
  privilege on. The guard allows `insert` into `sync_barrier` and nowhere
  else, one `{_id, at}` document per command, with an `_id` of the shape
  below; any other insert is refused before it is sent. The rs0 suite runs the
  step as that role on an auth-enabled mongod (`G6_MONGOD_BIN`): no code 13
  for the step, code 13 for every other write and for a read of
  `sync_barrier`. That case runs locally only: no CI workflow sets
  `G6_MONGOD_BIN`, so CI skips it.
- **The plan** is `{ns, collection_exists, replica_set, barrier_insert}` and
  has no counts: every apply writes a new barrier, so the digest binds the
  state (the namespace, whether `sync_barrier` is a regular collection, and
  whether `hello` names a replica set), never the barrier itself.
- **Apply refuses before the insert**, exit 1, with
  `SyncBarrierRefusal (CollectionMissing)` when `sync_barrier` is not a
  regular collection, and `SyncBarrierRefusal (NotReplicaSet)` when the
  target is not a replica set member. The insert would otherwise create the
  collection itself (measured on 8.0.28: `insert` on the collection is
  enough), without pre- and post-images, so `images-coverage` would fail on
  it and its `create` event would reach the bridge as an unmapped event.
  Create it once, with a privileged user and
  `changeStreamPreAndPostImages: {enabled: true}`, before the §7 coverage
  check (decision 10).
- **The barrier.** `{_id: "barrier-<YYYYMMDDTHHMMSSZ>-<8 hex>", at: <date>}`:
  the UTC second of the write and 32 random bits. The `_id` is a string, so
  the bridge keys its `raw.docs` row by the exact BSON of `{_id: <id>}`, and
  never a 24-hex id the ledger checker refuses.
- **Verify** reads the insert's own reply: one document inserted and an
  `operationTime`. It cannot read the collection back as `ops_barrier`. A
  write error or a write concern error halts apply after the write, exit 1,
  by code only (`SyncBarrierWriteError (Code11000)`,
  `SyncBarrierWriteConcernError (WriteConcernFailed)`), with the `applied_at`
  the FAIL entry needs.
- **Output.** Once verify passes, ops-run prints the two facts the wait
  needs, then the ledger draft (`post_counts:
  {"barrier_documents_inserted":1}`):

  ```text
  applied: barrier_id barrier-20261004T101500Z-3f9a0c12
  applied: operation_time Timestamp(1791108901, 7)
  ```

  `operation_time` is the insert's `operationTime`: the ts of its oplog
  entry, which is the `clusterTime` of the change event the bridge mirrors
  (the rs0 suite checks the two are equal). A step prints such lines through
  `Step.appliedFacts`; main() prints them only after verify passes, and
  refuses (exit 1, `AppliedFactsError`) a key that is not lower snake case or
  a value with an `@`, a `/`, a quote or anything the ledger checker's value
  rules reject.

### The `g6-roles-create` and `g6-roles-revoke` steps

G6 founder steps 2 and 7 (#3015) used to mean generating a mongosh script and
running it by hand. `g6-roles-create` and `g6-roles-revoke` are the
digest-gated ops-run path for the same locked plan (#3042):

- **Same plan as the drift check.** Both steps call `planFromLock` on the
  image's plan lock and ops-run manifests for the target database, so the
  `plan_digest` they print is the digest `g6-roles-drift` checks.
- **Dry-run by default.** One `rolesInfoRead` (and, for create, one
  `listDatabases`); no write. Apply recomputes the plan and refuses unless
  `--confirm-plan-digest` matches.
- **Create.** `createRole` for a plan role admin lacks, `updateRole` (which
  replaces the privileges) for one that drifts; roles that already match are
  skipped, so a second apply's plan is empty. Refuses when the target
  database is absent from `listDatabases` and there is work to do.
- **Revoke.** One `dropRole` per plan role that is present. Unplanned custom
  roles (`gogocash_ops_ddl`, a viewRole operator role) are never named or
  dropped. Dropping a role that users still hold removes their privileges
  from it; end those sessions too.
- **Value-free.** The plan names plan role names and counts only — never
  privilege documents, credentials or connection strings. The command guard
  allows `createRole` / `updateRole` / `dropRole` on admin only for a name in
  `G6_PLAN_ROLE_NAMES`.
- **Credential.** Needs a principal that can create, update and drop roles on
  admin. Today that is the break-glass administrator (open decision 3).

### The `g6-roles-drift` check

G6 step 5 (#3015) says to regenerate and re-apply the roles whenever a deploy
adds a collection. The committed plan lock (`docs/migration/g6-plan.lock.json`)
turns a new collection into a failing test in the PR that adds it;
`g6-roles-drift` checks that the server caught up. It compares the custom
roles defined in admin with the `g6-roles/v1` plan of the commit the image was
built from, for the database `OPS_RUN_MONGO_URI` names.

- **Where the plan comes from.** The image ships the lock (the interim map's
  collection names, the ops-run grants and the plan digest),
  `scripts/migration/lib/g6-roles.mjs` and
  `scripts/migration/lib/g6-ops-grants.mjs`, and no code contracts. The check
  calls the generator's `planFromLock` with the lock and the ops-run manifests
  in `manifests/`. That first rebuilds the lock from those manifests and the
  generator's rules and requires it to equal the shipped lock, and refuses
  (`G6_LOCK_STALE`, exit 1, nothing read) when it does not. The lock test in
  `npm run test:migration-scripts` proves the lock equals the code contracts
  at every commit, so the plan is the one
  `node scripts/migration/g6-roles.mjs --database <target>` prints at the
  image's commit, and the report's `plan_digest` is that plan's digest.
- **What it sends.** Exactly one command, `{rolesInfo: 1, showPrivileges: true}`
  on admin (`rolesInfoRead()`), which the guard matches byte for byte. Any
  other `rolesInfo` form, on admin or anywhere else, is refused before it
  reaches the driver. The reply holds role names, resources and actions, never
  a user or a credential.
- **How it compares.** Per plan role and per resource and action: a privilege
  the plan holds and the live role lacks is missing, one the live role holds
  beyond the plan (another action, another collection, another database, the
  cluster or `anyResource`) is extra, and an inherited role is drift, because
  the plan's roles inherit none. PASS needs every plan role defined in admin
  with no missing or extra privilege and no inherited role. A custom role the
  plan does not define (`gogocash_ops_ddl`, the operator's own role) is
  counted in `unplanned_roles` and a note, never named and never judged.
- **What it prints.** Plan role names, plan collection names (committed code)
  and counts: per role `present`, `missing_privileges`, `extra_privileges`,
  `missing_collections` and `inherited_roles`. A live-only role or collection
  is counted, never named. A FAIL adds a note to run `g6-roles-create` for the
  target at the image's commit as the break-glass administrator
  ([g6-identities.md](../../docs/migration/g6-identities.md), founder steps 2
  and 7).
- **The credential needs `viewRole` on admin.** No G6 role holds it:
  `gogocash_ops_rw` is refused with code 13 (the auth rs0 test proves it), and
  the proposed `gogocash_ops_ddl` does not list it. Granting it to the
  operator who runs this check is a G6 plan change for the founder; see open
  decision 11.

## Usage

```bash
# Dry-run (the default). Prints the plan, the G4 state and plan_digest.
OPS_RUN_MONGO_URI=... node bin/ops-run.ts images-on --environment preview

# Apply the plan you just read, with the same --environment.
OPS_RUN_MONGO_URI=... node bin/ops-run.ts images-on --apply \
  --operator <name> --environment preview --confirm-plan-digest <plan_digest>

# An irreversible step also binds the evidence key ops-run writes its
# pre-apply dump under, and needs a dump location to apply (see below).
OPS_RUN_MONGO_URI=... OPS_RUN_PRE_APPLY_DUMP_PREFIX=<absolute dir> OPS_RUN_PRE_APPLY_DUMP_RETENTION_DAYS=<1-60> \
  node bin/ops-run.ts purge-identity-documents --environment preview --pre-apply-dump <evidence key>
OPS_RUN_MONGO_URI=... OPS_RUN_PRE_APPLY_DUMP_PREFIX=<absolute dir> OPS_RUN_PRE_APPLY_DUMP_RETENTION_DAYS=<1-60> \
  node bin/ops-run.ts backfill-gototrack-detection-retention --environment preview --pre-apply-dump <evidence key>

# The read-only G5 check. Exit 0 is PASS, 6 is FAIL; it has no --apply.
# The default run is the weekly record and needs the config and window verdicts.
OPS_RUN_MONGO_URI=... node bin/ops-run.ts oplog-window --environment preview
# Straight after oplog-retention: the config verdict alone.
OPS_RUN_MONGO_URI=... node bin/ops-run.ts oplog-window --environment preview --post-apply

# The read-only §7 check across every non-system database. Exit 0 is PASS, 6 is FAIL.
OPS_RUN_MONGO_URI=... node bin/ops-run.ts images-coverage --environment preview

# The read-only D4-P storage-impact record: before images-on, then after it
# and a sample of writes. Exit 0 is PASS, 6 is FAIL; it has no --apply.
OPS_RUN_MONGO_URI=... node bin/ops-run.ts preimage-storage --environment preview
OPS_RUN_MONGO_URI=... node bin/ops-run.ts preimage-storage --environment preview --post-apply
# The read-only G6 step 5 check: the custom roles in admin against this image's
# plan for the target. Exit 0 is PASS, 6 is FAIL; it has no --apply. Needs viewRole on admin.
OPS_RUN_MONGO_URI=... node bin/ops-run.ts g6-roles-drift --environment preview

# Apply (or revoke) the locked G6 roles as the break-glass administrator.
OPS_RUN_MONGO_URI=... node bin/ops-run.ts g6-roles-create --environment preview
OPS_RUN_MONGO_URI=... node bin/ops-run.ts g6-roles-create --apply \
  --operator <name> --environment preview --confirm-plan-digest <plan_digest>
OPS_RUN_MONGO_URI=... node bin/ops-run.ts g6-roles-revoke --environment preview
OPS_RUN_MONGO_URI=... node bin/ops-run.ts g6-roles-revoke --apply \
  --operator <name> --environment preview --confirm-plan-digest <plan_digest>

# The sync barrier, as an ops_barrier user: dry-run, then apply the digest it printed.
OPS_RUN_MONGO_URI=... node bin/ops-run.ts sync-barrier --environment preview
OPS_RUN_MONGO_URI=... node bin/ops-run.ts sync-barrier --apply \
  --operator <name> --environment preview --confirm-plan-digest <plan_digest>
```

The digest binds `--environment`, `--pre-apply-dump` and, for an irreversible
step, the dump retention, so a dry-run without a value apply needs prints the
plan and its digest but no apply command: it says which flags or variables to
re-run it with to get the digest to confirm.

| Flag or variable                  | Meaning                                                                                                                                              |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OPS_RUN_MONGO_URI`               | The connection string, from the environment only. It must name a database (`/<db>`); `admin`, `local` and `config` are refused. Never pass it as an argument: ops-run refuses any argument that looks like one. |
| `OPS_RUN_IMAGE_SHA`               | The image build, bound into the digest: `local` (default), a 40-hex commit or `sha256:<64 hex>`.                                                     |
| `--apply`                         | Apply instead of dry-run. `--dry-run` beats it in either order.                                                                                      |
| `--confirm-plan-digest <digest>`  | Required for apply. Trimmed and lower-cased, then it must equal the digest recomputed from live state.                                               |
| `--operator <name>`               | Required for apply; `[a-z0-9._-]{1,64}`, and refused if the ledger checker would reject it (a 24-hex id, an internal hostname). It goes into the appName and the ledger draft. |
| `--environment <preview\|production>` | Required for apply; bound into the digest (a preview digest never confirms a production apply) and written to the ledger draft. Pass it on the dry-run too. |
| `--pre-apply-dump <evidence key>` | Required to apply an irreversible step; an evidence key, bound into the digest, and refused before connecting if the ledger checker would reject it. ops-run writes the dump to `<prefix>/<evidence key>/`. Pass it on the dry-run too, or the digests will differ. |
| `OPS_RUN_PRE_APPLY_DUMP_PREFIX`   | Where ops-run writes [pre-apply dumps](#pre-apply-dumps): an absolute path to an existing directory, not a symlink, owned by the ops-run user, with no group or other permission bits. Set it together with the retention, or neither. |
| `OPS_RUN_PRE_APPLY_DUMP_RETENTION_DAYS` | Days a dump may exist, counting the dump's UTC date as the first: its `delete_by` date is that date plus this number minus one. An integer from 1 to 60 (plan §11.1). Bound into the digest of an irreversible step, so pass the same value on the dry-run. |
| `OPS_RUN_G4_SOURCE`               | G4 evidence source: `depot`, `github` or `bucket`. Unset, empty or `unconfigured` fails closed (`G4_EVIDENCE_SOURCE_NOT_CONFIGURED`, exit 4). No CLI flag selects a source. Leftover tokens without this selector do not enable G4. |
| `OPS_RUN_G4_DEPOT_TOKEN`          | Depot CI read token. Required when `OPS_RUN_G4_SOURCE=depot`. |
| `OPS_RUN_G4_GITHUB_TOKEN`         | GitHub token that can GET the pinned check-run. Required when `OPS_RUN_G4_SOURCE=github`. |
| `OPS_RUN_G4_GITHUB_RUN_ID`        | Decimal GitHub check-run id of the scheduled restore-drill PASS. Required when `OPS_RUN_G4_SOURCE=github`. Depot reports as check-runs, not Actions runs. |
| `OPS_RUN_G4_BUCKET_ACCOUNT`       | Cloudflare account id, 32 hex. Required when `OPS_RUN_G4_SOURCE=bucket`. |
| `OPS_RUN_G4_BUCKET_NAME`          | Private evidence bucket name. Required when `OPS_RUN_G4_SOURCE=bucket`. |
| `OPS_RUN_G4_BUCKET_OBJECT`        | Object key of the drill record. Optional; default `g4/mongo-restore-drill.json`. |
| `OPS_RUN_G4_BUCKET_ACCESS_ID`     | R2 access key id. Required when `OPS_RUN_G4_SOURCE=bucket`. |
| `OPS_RUN_G4_BUCKET_ACCESS_KEY`    | R2 secret access key. Required when `OPS_RUN_G4_SOURCE=bucket`. |

The target is printed and digested as `<sorted hosts>/<db>` only, never with
credentials, query options or the scheme. Every connection carries the appName
`ops-run/<step>/<operator>` (`dry-run` in the operator slot when none is
given), so the server log and the G0-b census can attribute it.

### In the container

`OPS_RUN_MONGO_URI` will resolve only on Railway's private network, so ops-run
runs inside its service, named `ops-run`. `railway ssh` re-parses its
arguments, so pass the whole in-container command as **one quoted argument**,
exactly as `apps/api/scripts/purge-identity-document-fields.ts` explains. In
the container, run the `ops-run` wrapper, never `node bin/ops-run.ts`:

```bash
railway ssh --environment preview --service ops-run -- \
  'ops-run images-on --environment preview'

railway ssh --environment preview --service ops-run -- \
  'ops-run images-on --apply --operator <name> --environment preview --confirm-plan-digest <plan_digest>'
```

Running node directly would skip the cleared environment below and print
`image_sha: local`, so its digest never confirms a wrapper run, nor the
reverse.

### The image

`apps/ops-run/Dockerfile` builds from the monorepo root on the
`node:26.5.1-slim` digest that `apps/admin/Dockerfile` pins. It ships only
what ops-run runs: the non-dev closure of `@gogocash/ops-run` (the mongodb
7.5.0 driver, proved exact by `scripts/migration/install-closure.mjs`), and
`package.json`, `bin/`, `src/` and `manifests/` at `/app/apps/ops-run` (the
WORKDIR), with `scripts/check-migration-ledger.mjs` at `/app/scripts`, where
`src/ledger-rules.ts` imports it, and the G6 role generator, ops grants
(`/app/scripts/migration/lib/g6-roles.mjs`, `g6-ops-grants.mjs`) and plan
lock (`/app/docs/migration/g6-plan.lock.json`), where
`src/steps/g6-roles-drift.ts` imports them. No `test/`, compiler, lockfile or
code contracts. Every
file it ships passed `scripts/check-hidden-code.mjs` in the build stage
first.

- **The main process does nothing.** It is an idle shell that exits 0 on
  SIGTERM, so starting or restarting the service never runs a step, and
  `railway ssh` never goes through ENTRYPOINT or CMD. The container runs as
  the `opsrun` user, uid 10001, and exposes no port.
- **`/usr/local/bin/ops-run`** ([docker/ops-run](docker/ops-run)) starts node
  with `env -i` and no node flags. Node's environment holds only `PATH` and
  `HOME` (fixed values), `OPS_RUN_IMAGE_SHA`, and `OPS_RUN_MONGO_URI`,
  `OPS_RUN_PRE_APPLY_DUMP_PREFIX`, `OPS_RUN_PRE_APPLY_DUMP_RETENTION_DAYS`
  and the `OPS_RUN_G4_*` selector variables, each copied only when set. The
  copied values reach node through a pipe, never a command line, and a value
  containing a newline is refused (exit 2). `NODE_OPTIONS`, `NODE_PATH` and
  every other variable are dropped; the `NODE_OPTIONS` refusal in
  `bin/ops-run.ts` stays as the tripwire behind it. Stdin and the exit code
  pass through unchanged. Names that look like secrets (`TOKEN`, `KEY`) are
  never Dockerfile `ARG`/`ENV`; they exist only as forwarded service
  variables.
- **`OPS_RUN_IMAGE_SHA`** is the 40-hex commit the image was built from. The
  build refuses any other value and writes it to `/etc/ops-run/image-sha`
  (root-owned, mode 0444), which only the wrapper reads. A service variable
  named `OPS_RUN_IMAGE_SHA` is ignored, so it cannot change the build id
  bound into a digest.
- **No dump location is baked in** (decision 4). The service must set both
  dump variables and mount a volume at the prefix, owned by uid 10001 with
  mode 0700, or every irreversible step refuses to apply (exit 2).
- **Build and publish.** The `docker-bake.hcl` target `ops-run` is in no group
  and has no GHCR tag: only an explicit
  `COMMIT_SHA=<40-hex commit> depot bake ops-run` builds it, into the Depot
  Registry. A bare `depot bake ops-run` fails, because the default
  `COMMIT_SHA` is not 40 hex. Publishing a digest-pinned image built from a
  provenance-checked `main` commit, and pointing the private Railway service
  at that digest (so no repository auto-deploy applies), are the founder's
  deploy step. There is no `railway.json` yet.
- **Proof.** `test/image.test.ts` pins the Dockerfile and runs the wrapper
  with a stand-in node, in the `ops-run` job of `ci.yml`.
  `.depot/workflows/ops-run-rs0.yml` runs the rs0 suites against the pinned
  mongod 8.0.28 replica set, then builds the image (never pushed) and
  smoke-tests it through the wrapper: a dry-run exits 0 with the baked
  `image_sha`, `NODE_OPTIONS` and a spoofed `OPS_RUN_IMAGE_SHA` change
  nothing, `--apply` with the confirmed digest exits 4 and writes nothing,
  the user is uid 10001, and the idle process exits 0 on SIGTERM.

## Exit codes

| Code | Meaning                                                                                                             |
| ---- | ------------------------------------------------------------------------------------------------------------------- |
| 0    | Dry-run printed, or apply verified and the ledger draft printed.                                                    |
| 1    | Unexpected error: a step threw, a command was refused by the allowlist, or the connection failed. Names only. Also `sync-barrier`'s refusals before the insert (`SyncBarrierRefusal (CollectionMissing)` or `(NotReplicaSet)`, zero writes) and a rejected barrier insert. A failure with zero writes (`apply failed after 0 write commands`) says `Nothing was written, so the target is unchanged.` with no `applied_at` and no FAIL-entry advice, because it changed nothing. Also the pre-apply dump failed (`pre-apply dump failed before any write`), for example on a part whose `_id`s have more than one BSON type (`ID_TYPES`): zero writes, and the partial key directory is removed. After a write (`apply failed after N write commands`, or the same for `verify`, `re-plan` or `pending deletions`), ops-run also prints the `applied_at` the FAIL entry needs, or why it is withheld. |
| 2    | Usage or target error: unknown step or flag, a missing apply flag, a URI without a database, a value the ledger checker would reject, `NODE_OPTIONS`/node flags set, a malformed pre-apply dump configuration, or an irreversible step's `--apply` with no dump location configured. Zero writes; most are refused before connecting. |
| 3    | Plan digest mismatch: one digest input differs from the dry-run you confirmed (step version, target, live state, image, step inputs including the dump parts and retention days, G4 run, environment or pre-apply dump key). Zero writes and no dump; the fresh digest is printed. |
| 4    | G4 refused: no scheduled drill PASS no older than 7 days, or the evidence could not be read. Zero writes.           |
| 5    | Verify failed after apply, the dump does not hold every document the apply changed, or deletions the apply armed were still pending at the bound. The target was changed; record the run in the ledger as FAIL with the printed `applied_at` (`ops-run: applied_at: <time> (record it in this run's FAIL ledger entry ...)`), or follow the `applied_at withheld` line. |
| 6    | Check FAIL: a read-only check (`oplog-window`, `images-coverage`, `preimage-storage` or `g6-roles-drift`) ran and a verdict or target it requires is not met. Zero writes; the reasons are printed. |

For `purge-identity-documents`, exit 5 has distinct reasons:

- `documents still carry id_card or passport`: the update missed documents.
  Re-run the dry-run to see how many remain.
- `the update purged N documents but the approved plan matched M`: documents
  gained a field between the plan and the update and were purged too. The
  purge itself is complete; the extra documents are covered only if the
  pre-apply dump was taken after they were written.
- `the purged control document is missing` or `still carries`: the lowest-_id
  purged document was deleted during the run, or kept its fields.
- `control mismatch: all N untouched control documents changed or
  disappeared`: verify compares up to three documents the filter does not
  match, whole, and passes when any one is identical. The remaining false-FAIL
  mode is an app write to every one of them during the update. The controls
  are the three lowest-`_id` users carrying neither field; if their
  `updatedAt` falls inside the run window, the mismatch may be the app.

For `backfill-gototrack-detection-retention`, exit 5 has these reasons:

- `N unmatched documents still carry package_name, url or notification_text`
  or `N documents still lack expires_at`: an update missed documents, or a
  writer (for example an app build from before #973) added more after it.
  Re-run the dry-run to see how many remain.
- `the redaction updated N documents but the approved plan matched M`, or the
  same for `the stamp`: rows reached the filter between the plan and the
  update and were written too. The pre-apply dump covers only the rows that
  matched when it was taken.
- `the redaction control document still carries ...` or `the stamp control
  document still lacks expires_at`: the lowest-`_id` row an update matched was
  not changed. A control that is missing is not a failure: TTL deleting a
  stamped row is the intended outcome.
- `control mismatch`: as for the identity purge. The untouched controls are
  the lowest-`_id` rows that neither update matches and whose `expires_at` is
  more than an hour away, so TTL cannot delete one during the run. They are
  fingerprinted with the observation fields removed on the server, so no
  value is read.
- `pre-apply dump part redaction: the apply changed N documents but the dump
  holds M`, or the same for `stamp` (either step, for each of its parts):
  documents reached the filter after the dump and were changed too, so the
  dump is not a complete rollback for them.
- `pending deletions FAILED after apply: N documents past their deadline
  still await deletion after S s`: verify passed, but the TTL monitor had not
  deleted the rows the stamp expired by the 15-minute bound, so `applied_at`
  is withheld (see "The GoGoTrack retention backfill").

## How the gates work

**Plan digest** (`src/digest.ts`). sha256 over canonical JSON (keys sorted at
every depth) of `{ step, step_version, target, image_sha, inputs_sha256,
g4_run_id, environment, plan }`, sliced to 16 hex, following the PostHog
control plane (`packages/analytics-schema/posthog/plan.ts`). `inputs_sha256`
covers the step's declarative inputs (its manifest) and the pre-apply dump
key, and for a step that takes a dump also its dump parts and the configured
retention days. `environment` is `--environment`, or null on a dry-run without
it, so only a dry-run that names the apply's environment yields a digest that
can confirm it. A plan that is not plain JSON is refused rather than hashed
lossily. Sixteen hex characters prove you read the plan; the threat is a typo
or a stale terminal, not an adversary.

**Command allowlist** (`src/commands.ts`). Steps never hold a client: every
command goes through one guarded `command(database, doc)`. The guard encodes
the command to BSON, decodes it again, classifies the decoded copy and sends
that copy, so a `Map` stage or a `toBSON()` that encodes as `$merge`, `$out`
or a write is classified as what the server receives.

- Reads, allowed in every phase: `listCollections`, `listDatabases`, `count`,
  `aggregate` (refused if any `$out` or `$merge` stage appears), `find` (only
  with a non-empty projection), `usersInfo`, `getClusterParameter`,
  `getParameter`, `serverStatus`, `replSetGetStatus`, `hello`, `ping`,
  `getCmdLineOpts`, `dbStats` on the target only, and `rolesInfo` on `admin`
  only as `{rolesInfo: 1, showPrivileges: true}` (`rolesInfoRead()`, the
  `g6-roles-drift` read), matched byte for byte.
- Writes, allowed only after the digest and G4 checks pass and only until
  `apply` returns (never in `plan` or `verify`): `collMod` and `update` on the
  target database (never on `system.*`), `insert` on the target into
  `sync_barrier` only, as one `{_id: <barrier id>, at: <date>}` document
  ([the sync barrier](#the-sync-barrier)), and `replSetResizeOplog` and
  `setClusterParameter` on `admin`.
- On the server's own `local` and `config` databases, four fixed reads and
  nothing else, matched byte for byte against the wire copy: the first and
  last `local.oplog.rs` entry and the oldest `config.system.preimages` entry,
  each a `find` with an empty filter, a timestamp-only projection, one sort,
  `limit: 1`, `singleBatch: true` and `maxTimeMS: 60000`; and, for
  `preimage-storage`, one `aggregate` of `local.oplog.rs` with `$collStats`
  `storageStats` projected to `size`, `maxSize` and `storageSize`, an empty
  `cursor` and `maxTimeMS: 60000`. A wider projection, another sort, another
  stage, a filter or any other command there is refused in every phase.
- On a listed database (`listed:<name>`, any other non-system database, used
  only by `images-coverage`), exactly `listCollections {nameOnly: false,
  authorizedCollections: false}`, matched byte for byte. Any other command
  there, a `collMod` in the apply phase included, is refused.
- Anything else is refused in every phase, before it reaches the driver.

**G4** (`src/g4.ts`, selector `src/g4-source.ts`). Apply needs
`newestScheduledPass()` to return a run no older than 7 days. A missing,
stale, malformed, future-dated or unreadable answer refuses with exit 4, and
only an error code is printed, never the error's message. Adapters return the
newest scheduled PASS they can read; `evaluateG4` applies the ≤7-day
freshness rule (exactly 7 days is a PASS; one millisecond more is STALE).

The binary selects an adapter from `OPS_RUN_G4_SOURCE`. No CLI flag selects a
source. Unset, empty or `unconfigured` wires `unconfiguredDrillEvidenceSource`,
which always throws `G4_EVIDENCE_SOURCE_NOT_CONFIGURED`: apply fails closed.
Leftover tokens without the selector do not enable G4. An unknown selector
fails closed as `G4_EVIDENCE_SOURCE_UNKNOWN`. A selected source missing its
credentials fails closed at G4 read (exit 4), not at process start. The
founder chooses with one line on the ops-run service:

```bash
OPS_RUN_G4_SOURCE=depot
OPS_RUN_G4_SOURCE=github
OPS_RUN_G4_SOURCE=bucket
```

| `OPS_RUN_G4_SOURCE` | Adapter | Companion variables |
| --- | --- | --- |
| `depot` | Depot CI `ListWorkflows` + `GetWorkflow`. `depot ci status` reports `finished` for both pass and fail; this adapter does not — `finished` is success. Client-side it still keeps only `schedule` + `.depot/workflows/mongo-restore-drill.yml`. | `OPS_RUN_G4_DEPOT_TOKEN` |
| `github` | GET the founder-supplied GitHub check-run. Depot reports the drill as a check-run, not an Actions run, so the Actions runs API cannot list it. The check must be a completed success of `Restore Railway backup into throwaway Mongo` (or a name that includes `Mongo Restore Drill`). | `OPS_RUN_G4_GITHUB_TOKEN`, `OPS_RUN_G4_GITHUB_RUN_ID` |
| `bucket` | SigV4 GET of a value-free JSON record in the private evidence bucket (default object `g4/mongo-restore-drill.json`). 404 is MISSING. The drill does not yet write this object; choosing bucket still needs that enablement. | `OPS_RUN_G4_BUCKET_ACCOUNT` (32 hex), `OPS_RUN_G4_BUCKET_NAME`, `OPS_RUN_G4_BUCKET_ACCESS_ID`, `OPS_RUN_G4_BUCKET_ACCESS_KEY`, optional `OPS_RUN_G4_BUCKET_OBJECT` |
| unset / `unconfigured` | Fail closed | none |

Node can still preload code before ops-run runs (`NODE_OPTIONS=--import ...`
or a node flag), so `bin/ops-run.ts` refuses to start, exit 2 with a fixed
message, when `NODE_OPTIONS` is non-empty or node was given any flag. A
preload hook runs first and could hide itself, so that is a tripwire: in the
image, the `ops-run` wrapper also starts node with a cleared environment and
no flags (see [The image](#the-image)). A run id the ledger checker would
reject (a 24-hex id, an internal hostname) is UNREADABLE evidence. A dry-run
reports the G4 state and does not require it.

**Ledger draft** (`src/ledger-draft.ts`). Front matter in the
`docs/migration/ledger/TEMPLATE.md` shape, accepted by `validateEntry` in
`scripts/check-migration-ledger.mjs`. ops-run fills `step_id`, `environment`,
`plan_digest`, `operator`, `pre_counts`, `post_counts` (from a fresh plan after
apply, plus what the apply reported, such as the purge's `documents_purged`;
for a step that takes a dump, `pre_apply_dump_documents_<part>` for each part;
for a step that arms deletions, `documents_awaiting_deletion`), `run_id` (the
G4 drill run), `applied_at` (taken after verify passes and, for a step that
arms deletions, after they are done; rounded up to the whole second in UTC,
right after `run_id`) and `result`. For a step that takes a dump, the body
names the evidence key and its `delete_by` date. A run that changed the
target and then failed (exit 5, or exit 1 after a write) prints no draft, but
prints the `applied_at` its FAIL entry needs on stderr, or why it is withheld.
`approver`, `approval_quote` and `approved_at` are placeholders for the
founder. The target is left out on purpose: its hostnames are what the
ledger's value rules keep out. The draft is rendered through `validateEntry`
itself (imported from the checker), and apply is refused up front, exit 2 with
zero writes, if a draft built from the planned values would be rejected,
because finding out after an irreversible apply is too late.

## Pre-apply dumps

An irreversible step declares the fields it removes as dump parts, and ops-run
itself takes a **field-only** dump of them before the step's first write
(`src/pre-apply-dump.ts`). On `--apply` the dump runs after the plan digest is
confirmed, G4 passes and the ledger draft pre-check passes, and before the
guard enters the apply phase, in a phase named `pre-apply dump`. A dry-run, a
stale digest (exit 3), a G4 refusal (exit 4) or any other refusal takes no
dump.

| Step                                     | Part              | Collection                   | What each dumped document holds                     | Which documents                         |
| ---------------------------------------- | ----------------- | ---------------------------- | --------------------------------------------------- | --------------------------------------- |
| `purge-identity-documents`               | `identity-fields` | `users`                      | `_id`, plus `id_card` and `passport` where present   | The purge filter                        |
| `backfill-gototrack-detection-retention` | `redaction`       | `gogosense_detection_events` | `_id`, plus each observation field the row carries  | The redaction filter (unmatched rows)   |
| `backfill-gototrack-detection-retention` | `stamp`           | `gogosense_detection_events` | `_id` only                                          | The stamp filter (rows without `expires_at`) |

The GoGoTrack `stamp` part records only which rows the stamp touched. The stamp
writes no value worth restoring, but it arms TTL deletion of whole rows, and a
field-only dump cannot bring those back: a row TTL deletes is recoverable only
from the nightly archive, within that archive's own window. Dumping whole rows
would keep the very data the backfill exists to delete.

**Reads.** Each part first runs one aggregate that groups the part's
documents by the BSON type of their `_id` and returns the type names only.
More than one type halts the dump (`ID_TYPES`) before any page is read and
before any write: `$gt` compares values of one type only, so paging by `_id`
would skip every document of another type, and the apply would then destroy
values the dump does not hold. Then the part is read in pages: a `find` with
the projection `{_id: 1, <fields>: 1}`, `sort: {_id: 1}`, `limit: 1000`,
`batchSize: 1000` and `singleBatch: true`, then the part's filter `$and`
`{_id: {$gt: <last _id>}}` for the next page. `batchSize` is needed because
without it the server returns at most 101 documents in a first batch
(measured on 8.0.28). Paging stops only on an empty page, because a batch can
come back short at 16 MB. A returned key outside `_id` and the part's fields
halts the dump. The guard stays in the read phase throughout, so the dump
cannot write; a unit test pins that a write attempted during the dump is
refused.

**Coverage.** After apply, each part's dumped count is checked against what
the step reports it changed for that part (`preApplyDumpCoverage` maps each
part to an `appliedCounts` key: `documents_purged`, `documents_redacted`,
`documents_stamped`). More changed than dumped fails verify, exit 5, naming
the part and both counts, so no PASS draft is printed for an apply the dump
cannot roll back.

**Layout and modes.**

```text
<OPS_RUN_PRE_APPLY_DUMP_PREFIX>/
  <evidence key>/            0700, created exclusively
    <part>.bson.gz           0600: concatenated BSON documents, gzipped
    metadata.json            0600, written last
```

The prefix must be an absolute path to an existing directory that is not a
symlink, owned by the user ops-run runs as, with no group or other permission
bits; it is checked when the dump is taken, not at startup. Directories
ops-run creates under it are 0700, an existing directory between the prefix
and the key must pass the same check as the prefix, and every file is created
0600 with `wx` (never over an existing file). An existing key directory is
refused and left untouched, and a key with a `.` or `..` segment is refused.
If the dump fails, ops-run removes the partial key directory. A part file
gunzips to the plain `.bson` stream that `mongorestore` reads.

`metadata.json` holds names, counts, dates and digests only:

| Field             | Meaning                                                                                       |
| ----------------- | --------------------------------------------------------------------------------------------- |
| `format`          | `ops-run-pre-apply-dump/v1`                                                                   |
| `step_id`, `step_version` | The step that took the dump.                                                          |
| `environment`, `plan_digest`, `evidence_key` | The run, as in its ledger draft.                                   |
| `created_at`      | `YYYY-MM-DDTHH:MM:SSZ`.                                                                       |
| `delete_by`       | `YYYY-MM-DD`: the last UTC day the dump may exist, the dump's UTC date plus `retention_days` minus one. Delete it by the end of that day. |
| `retention_days`  | `OPS_RUN_PRE_APPLY_DUMP_RETENTION_DAYS`, 1 to 60.                                             |
| `parts[]`         | Per part: `name`, `ns` (`<db>.<collection>`), `fields`, `documents`, `file`, and the `sha256` and `bytes` of the `.gz` file. |

**Configuration.** `OPS_RUN_PRE_APPLY_DUMP_PREFIX` and
`OPS_RUN_PRE_APPLY_DUMP_RETENTION_DAYS` are set together or not at all. The
retention is capped at 60 days because plan §11.1 needs every copy gone within
60 days of the purge: the end of the `delete_by` day is at most `retention_days`
days after the dump, which precedes the purge. A dry-run names the parts
(`pre_apply_dump_parts: <part> <db>.<collection> [<fields>]`, or `[_id only]`)
and the retention (`pre_apply_dump_retention_days: <N>`, or
`(not configured)`).

**Refusal and failure.**

- Exit 2, before connecting: only one of the two variables is set, the prefix
  is relative, or the retention is not an integer from 1 to 60 (a fixed
  message that never echoes the value); or `--apply` on a step that takes a
  dump while neither variable is set (`Refusing to apply: <step> takes a
  field-only pre-apply dump and no dump location is configured`). Apply fails
  closed, as it does for G4.
- Exit 1, before any write: the dump itself failed, for example the prefix
  fails its checks, the key directory exists, a part's `_id`s have more than
  one BSON type, a read fails or a document carries an unexpected key
  (`pre-apply dump failed before any write: <error label>`). Nothing was
  written, and the partial key directory is removed.
- Exit 5, after the write: the apply changed more documents of a part than
  the dump holds (see Coverage).

On success ops-run prints `pre_apply_dump: wrote <key> (documents: <part> <N>,
...; delete by the end of YYYY-MM-DD UTC)`, `post_counts` gains
`pre_apply_dump_documents_<part>` for each part (the part name in snake case,
never a sum, so each part can be matched against its applied count), and the
ledger draft body names the key and its `delete_by` date.

**Bound into the digest.** The parts (names, collections, filters and fields)
and the retention days are part of `inputs_sha256`, with the evidence key. A
digest confirmed for one dump layout or one deletion window cannot apply under
another: changing either is exit 3.

**Value-free output.** Everything ops-run prints, every error message and
`metadata.json` carry names, counts, dates and digests only. The part files
are the exception by design: they hold the values the step removes, national
ID numbers included. The location must be restricted to the founder, and no
agent may read it.

**Deletion.** `delete_by` is metadata. Nothing deletes a dump by that date
yet; where dumps live and who deletes them is decision 4 below.

**Restore sketch.** A restore is a founder operation outside ops-run (its
guard refuses `$merge`), under Gate 2, ledgered like any other write:

1. Check the part file's `sha256` against `metadata.json`, then gunzip it into
   a restricted scratch path.
2. `mongorestore` the `.bson` file into a new scratch collection on the same
   database. Never restore over the live collection, and never with `--drop`:
   the part holds only some fields of each document.
3. Merge the fields back with one aggregation on the scratch collection:
   `{$merge: {into: "<live collection>", on: "_id", whenMatched: "merge",
   whenNotMatched: "discard"}}`. Only the dumped fields are set, and a row
   deleted since the dump stays deleted.
4. Drop the scratch collection and delete the plain `.bson` file.

The `stamp` part has nothing to merge: rows TTL deleted come back only from the
nightly archive taken before the apply, restricted to the `_id`s the part
lists.

**Type caveat.** ops-run reads the dump through the MongoDB driver's default
value promotion, so a 64-bit integer that fits in a JavaScript number, or a
whole-number double, comes back as a number and is written to the dump as a
32-bit integer or a double. A non-string BSON value can therefore change type
between the collection and the dump, including inside an embedded document
or array; strings, null, dates and ObjectIds round-trip unchanged. All five
dumped fields are string properties in the API schemas, but the types of
legacy stored values are **UNVERIFIED**; check a part's types before relying
on a byte-exact restore.

## Tests

```bash
npm run test -w @gogocash/ops-run       # unit tests, in-process with a recording fake database
npm run typecheck -w @gogocash/ops-run
OPS_RUN_TEST_MONGO_URI='mongodb://127.0.0.1:<port>/?replicaSet=rs0' OPS_RUN_REQUIRE_MONGO=1 \
  npm run test:rs0 -w @gogocash/ops-run  # against a disposable local replica set
```

Start the throwaway `mongod` with `--setParameter enableTestCommands=1`: the
`oplog-window` timeout test uses a `failCommand` fail point, and it skips
itself (it does not fail) on a server without test commands.

One `sync-barrier` test needs authorization, which the tier's mongod does not
enforce, so it starts its own auth-enabled mongod through the G6 harness
(`scripts/migration/test/rs0/g6-auth-harness.mjs`) and is gated like the G6
suite: add `G6_MONGOD_BIN=<path to mongod 8.0.28>` to run it (with
`G6_REQUIRE_MONGO=1`, a missing binary fails it); without the binary it skips,
as it does in CI. One `g6-roles-drift` test is gated the same way: it runs the
check as an operator holding only `viewRole` on admin, and proves a user
without it is refused the read with code 13.

`test:rs0` runs its files one at a time (`--test-concurrency=1`): the
`oplog-retention` and `oplog-window` suites both change server-wide retention
settings, so in parallel they would race. The GoGoTrack suites also turn the
server's TTL monitor off for most tests and restore it afterwards, so the rows
the stamp expires are still there to compare; those tests then delete the
expired rows themselves, as the monitor would, so the wait for pending
deletions ends. One test turns the monitor on and sets `ttlMonitorSleepSecs`
to 1 for its run; start the `mongod` with `--setParameter ttlMonitorSleepSecs=1`
too, or that test may wait up to 60 s for the monitor's first pass.

Each rs0 run configures pre-apply dumps to its own temporary directory
(`mkdtemp`, mode 0700, 30 retention days) and removes it on close, so the
suites read back what ops-run wrote and leave nothing behind. The unit tests
use their own temporary directories the same way.

The unit tests prove the refusal paths with a fake that records every command:
no flags is a dry-run with zero writes, `--apply` without a digest exits 2, a
stale digest exits 3 with zero writes and prints the fresh digest, a fresh
digest without a G4 PASS exits 4 with zero writes, `--apply --dry-run` is a
dry-run, an unknown step or a URI without a database exits 2, an aggregate
with `$out` or `$merge` never reaches the database (including one hidden in a
`Map` or a `toBSON()`), a preview digest never confirms a production apply, a
value the ledger checker would reject is refused before any write, an
irreversible step's apply without a dump location exits 2 and a failed dump
exits 1, both with zero writes, every dump read comes before the first write,
a write attempted during the dump is refused, `_id`s of two BSON types halt
the dump before any write, an apply that changes more than the dump holds
exits 5, `applied_at` waits for pending deletions and is withheld at the
bound, a run that fails after a write prints the `applied_at` its FAIL entry
needs, and the binary refuses to start under `NODE_OPTIONS` or node flags. CI runs
them in the `ops-run` job of `.depot/workflows/ci.yml`, and
`.githooks/pre-push` runs them when `apps/ops-run/` changes, including
`test/image.test.ts`, the image contract. The rs0 suites need a replica set,
so they stay out of `ci.yml`: `.depot/workflows/ops-run-rs0.yml` runs them on
a PR that touches this workspace, against the pinned mongod 8.0.28 as replica
set `rs0` with `OPS_RUN_REQUIRE_MONGO=1`, then builds and smoke-tests the
image.

## Open founder decisions

1. **G4 evidence source and credential.** All three adapters are built; the
   default stays unconfigured and fails closed (exit 4). Preview **K-D5**
   (`d4p-preview-decisions`) picks `OPS_RUN_G4_SOURCE=github` (companions
   in the usage table). Production still chooses with one line:
   `depot`, `github` or `bucket`. The drill still does not write the bucket
   record, and `depot ci status` still reports `finished` for both pass and
   fail (the Depot adapter uses ListWorkflows / GetWorkflow, which can tell
   them apart). Any new production credential waits for G2. Preview-only
   credentials for synthetic data may proceed under a PASS W-1.
2. **Replay protection.** Binding `g4_run_id` makes a digest stale once a newer
   scheduled PASS exists; that is this PR's only replay bound. A pure state
   digest repeats when state returns to an earlier shape (images on, off, on),
   so a nonce, a consumed-digest record or a stage-charter binding is needed if
   an approval must not be replayable within one drill week.
3. **Credential model.** Preview **K-D6** (`d4p-preview-decisions`) uses a
   dedicated preview-only Mongo user for `OPS_RUN_MONGO_URI`, least
   privilege per the g6-identities plan. Production still chooses which
   MongoDB user ops-run connects as before and after G6 (`gogocash_ops_rw`,
   a per-person user, or a time-boxed break-glass role), and how
   `OPS_RUN_MONGO_URI` is provisioned to the service.
4. **Where pre-apply dumps live and when they are deleted.** ops-run now takes
   a field-only dump itself, before the first write of every irreversible step
   (see [Pre-apply dumps](#pre-apply-dumps)), and apply fails closed until a
   location is configured. Still open, as decision 4 in #3036: the location
   (only a restricted local directory or mounted volume is supported; an R2
   sink is not built, and would need a new runtime dependency and a G2
   credential) and the deletion date (`delete_by` is recorded, at most
   60 days after the dump, but nothing deletes by it yet). Confirm too that the GoGoTrack
   `stamp` part should hold `_id` only, given that rows TTL deletes are then
   recoverable only from the nightly archive.
5. **Oplog retention: exactly 72 h or at least 72 h.** `oplog-retention` sets
   exactly `minRetentionHours: 72` and `expireAfterSeconds: 259200`, so a
   server already above either is lowered to it. Decide whether G5 means
   exactly or at least 72 h. `oplog-window` judges the minimum retention and
   the observed window as at least 72 h (its `window` verdict is plan G5's
   `timeDiffHours >= 72`), and pre-image expiry as exactly 259200 s inside its
   `config` verdict (the plan discloses 72 h for pre-images); the decision may
   change the last.
6. **Production topology.** `oplog-retention` refuses a replica set with more
   than one member, because `replSetResizeOplog` changes only the member it
   runs on. The production topology is unconfirmed; a multi-member set needs
   a per-member procedure first.
7. **MongoDB version.** The untouched controls of both D0.5 steps use
   `$toHashedIndexKey`, which needs MongoDB 7.0 or later, and the GoGoTrack
   plan uses `$dateTrunc` (5.0 or later). Confirm the preview and production
   server versions before either runs.
8. **The S9 image: built (#3042 S9); the service config is still open.**
   The image copies `apps/ops-run/manifests/` (both D0.5 manifests) and
   `scripts/check-migration-ledger.mjs` (imported for the ledger draft check)
   beside the workspace, and its `ops-run` wrapper starts node with a cleared
   environment and no node flags that still passes
   `OPS_RUN_PRE_APPLY_DUMP_PREFIX`, `OPS_RUN_PRE_APPLY_DUMP_RETENTION_DAYS`
   and the `OPS_RUN_G4_*` selector variables
   (see [The image](#the-image)). Still open, with the deploy: the service
   must mount a restricted volume at the prefix (owned by uid 10001, the
   `opsrun` user, mode 0700), or every irreversible apply exits 2; and the
   image is published from a provenance-checked `main` commit and pinned on
   the service by digest.
9. **`applied_at` on apply entries (blocks the first purge).** The census
   archive rule (#3027) reads an apply's time from the entry's `applied_at`
   field and refuses every archive while a `purge-` or `backfill-` entry
   lacks it. ops-run now prints `applied_at` for every apply: in the PASS
   draft, and on stderr for a run that changed the target and failed, except
   when deletions the apply armed were still pending at the bound, when it is
   withheld (see "Ledger draft" above). That was the first of three steps in
   "Open decisions" in
   [docs/migration/census.md](../../docs/migration/census.md). The other two
   remain founder ledger PRs, in this order: `docs/migration/ledger/TEMPLATE.md`
   gains the field, then `scripts/check-migration-ledger.mjs` requires it on
   `purge-` and `backfill-` entries. Until then, keep the draft's `applied_at`
   in the entry when it is signed.
10. **The sync barrier's database, collection and credential.** Which
    database holds `sync_barrier` (#3177 question 4; the plan assumes the
    application database), who creates it with pre- and post-images and when
    (recommended: the founder, as part of the G6 role setup, before the §7
    `images-coverage` run), and how an `ops_barrier` user's
    `OPS_RUN_MONGO_URI` reaches the service (with decision 3). `sync-barrier`
    refuses until the collection exists.
11. **`viewRole` for the `g6-roles-drift` operator (a G6 plan change).** The
    check's one read needs `viewRole` on admin, which no role in the
    `g6-roles/v1` plan and not the proposed `gogocash_ops_ddl` holds. The G6
    grants census counts `viewRole` on a whole database as a write
    (`privilege:db-wide-write`), so a standing grant fails founder step 5 of
    [g6-identities.md](../../docs/migration/g6-identities.md). Recommended:
    add `viewRole` on admin to the proposed, time-boxed `gogocash_ops_ddl`,
    which is granted for a change window and revoked before the census.
    Alternatives: a one-action custom role under the same time-box, or the
    break-glass administrator. Until it is decided, only the break-glass
    administrator can run the check.
