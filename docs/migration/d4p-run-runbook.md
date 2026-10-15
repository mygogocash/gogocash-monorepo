# D4-P run runbook: the preview collMod through the 7-day exit

Stage D4-P ([zero-loss plan §7.6](./zero-loss-plan.md#76-d4-p-preview-first-run-before-any-production-collmod-or-oplog-gate-2))
runs the whole live mirror on preview before any production collMod or
production oplog Gate 2. The [D4-P checklist](./d4p-preview-checklist.md)
covers P1 to P3 of #3014: creating `gogocash-preview` on PlanetScale Postgres
18 ([Amendment A1](./approved-program.md#amendment-a1)), the preview service
plan and the preview-data provenance decision. This runbook covers P4 to P6:
the preview collMod and its storage impact, the seeding archive, the load,
the bridge's init and run, lag 0, the daily evidence, the 1 h kill-and-resume,
a PlanetScale failover rehearsal while the bridge runs, the freeze, flip and
rollback drill, §14.2-B, and the 7-day exit with its `d4p-exit` ledger entry.
The [production runbook](./d4-production-runbook.md) starts after that exit
and [decision 9](./zero-loss-plan.md#decision-9).

**Status:** draft. Nothing here has been run. Its commands and the state of
the repository work it names were checked against main on 2026-10-07.

**Who runs what.** The founder runs every step. The agent drafted this
runbook, never connects to mongo-preview, `gogocash-preview` or any preview
service, and holds no preview credential; under
[decision 2](./zero-loss-plan.md#decision-2) and erratum 10, an agent tool
reaches preview only through a PlanetScale MCP limited to the preview
database, or not at all. A step marked **Gate 2** needs the founder's explicit
go for that step: every write to mongo-preview, every apply, deploy and
credential, the failover and every drill step. Every step is ledgered with
`environment: preview` (see [Ledger steps](#ledger-steps)).

## 0. What exists on main and what is pending

A command counts as built only when it is in this repository. Every other
step names the slice that lands it, or says UNVERIFIED. Each row stays open
until its slice merges or its spike or rehearsal records a result.

| Piece | Where this runbook uses it | Status |
| --- | --- | --- |
| `ops-run` steps `oplog-window`, `oplog-retention`, `preimage-storage`, `images-on`, `images-coverage`, `sync-barrier`, `g6-roles-create`, `g6-roles-revoke`, `g6-roles-drift` | Sections 2, 3 and 10 | Built (#3042, #3246, #3247, #3261). G4 adapters are built behind `OPS_RUN_G4_SOURCE`; unset stays `G4_EVIDENCE_SOURCE_NOT_CONFIGURED` and every `--apply` exits 4 ([§1.5](#15-the-g4-evidence-source-selector), [ops-run decision 1](../../apps/ops-run/README.md#open-founder-decisions)) |
| `sync-bridge` `init --archive-meta -`, `run`, `status --wait-lag-zero` and `--wait-past`, `clear-halt`, `bin/export-evidence.ts` | Sections 6 to 9 | Built (#3176, #3214, #3229, #3231, #3253) |
| `migration-loader load` and `verify` | Section 5 | Built (#3205 and later) |
| The images of `sync-bridge`, `ops-run` and `migration-loader` | Section 1 | Built; only a founder dispatch of [`migration-image-publish.yml`](../../.depot/workflows/migration-image-publish.yml) publishes one (#3251, Gate 2) |
| Where `archive-meta` runs | Section 4 | Built: `migration-loader archive-meta --archive` in the loader image (copies `packages/data-model/bin/archive-meta.ts`); checkout runner `node packages/data-model/bin/archive-meta.ts` remains |
| The preview seeding archive (`mongo-backup-preview`) | Section 4 | No service, and no issue owns it ([checklist §10](./d4p-preview-checklist.md#10-preview-railway-service-plan-text-only)) |
| The nightly compare's PlanetScale point-in-time provider | Sections 7 and 11 | Built (#3017 K16): `--provider planetscale` / `COMPARE_PROVIDER=planetscale` with `COMPARE_PLANETSCALE_*`. Image and nightly runner exist (#3275); founder deploy, spikes S4/S5 and decision 11 / G3 token scoping remain |
| Canary planting through the bridge, and its revert | Section 7 | Plan/sign/verify/revert built (#3262); `scripts/migration/canary-plant.mjs` plants when `COMPARE_CANARY_MONGO_URI` is set (3017-F-canary decides custody). Bridge withheld-event hook exists; who runs plant/revert nightly is founder |
| The gated preview workload mode | Sections 3 and 7 | Built off-by-default (#3017): `--allow-preview` plus `D4P_WORKLOAD_ALLOW_PREVIEW=1` skips the loopback host check; foreign databases and `mongodb+srv` stay refused. Default still loopback-only (exit 4) |
| The transaction-site journeys through preview | Section 11 | Pending (#3014 follow-up) |
| `bridge_rw`'s table grants in the role manifest | Sections 5 and 6 | Generated into `roles.sql` (#3026); existence-guarded until the objects exist. Re-apply `roles.sql` after the load (section 5) so they attach |
| Load-window CREATE for `etl_loader` | Section 5 | Built: `packages/db/roles/etl-load-open.sql`, `etl-load-defaults.sql`, `etl-load-close.sql`. Standing `roles.sql` still grants USAGE only |
| The `bridge_cdc` role with `getClusterParameter` and `listCollections` | Section 6 | The generated role lacks both, so the bridge cannot start; the delta is the G6 owner's decision (#3015, [bridge_cdc privileges](../../apps/sync-bridge/README.md#bridge_cdc-privileges)) |
| Holding the loader's post-load uniques under the empty-oplog fallback | Section 5 | Built: `load` `--defer-uniques` skips unique post-load steps as `deferred-empty-oplog`; `apply-uniques` builds them after `status --wait-past` |
| The lag-0 barrier wait as a command | Section 10 | Built: `sync-bridge wait-barrier` (`apps/sync-bridge/src/flip/wait-command.ts`); `waitForBarrier` is the library (#3247) |
| The Nest driver fence, report then enforce | Section 10 | Built, off by default (`LEGACY_WRITE_FENCE`, `LEGACY_WRITE_FENCE_MODE`); setting it is Gate 2. The 7-day report run has not been done |
| The G6 Mongo fence and unfence in `ops-run` | Section 10 | Not built (#3042 S6), after the preview G6 identities (#3015) |
| The flip and rollback preflight | Section 10 | Built: the preflight library (`apps/sync-bridge/src/flip/preflight.ts`, #3242) runs inside `bin/flip.ts` (#3389) |
| The flip planner, the rollback planner and `reverse-run` | Section 10 | `reverse-run` built (#3282). Flip and rollback planners built as libraries (#3280); CLI built as `apps/sync-bridge/bin/flip.ts` (#3389) |
| The stray-write detector wired into the forward run | Section 10 | Built (#3291, merged 2026-10-06); detector core #3259 |
| The erasure ledger replay (I9) | Section 10, rollback step 9 | Built (#3390): `runErasureReplay` in `apps/sync-bridge/src/erasure/`; dry-run default, digest-gated apply; Nest appends Mongo `erasure_ledger` on anonymize |
| Railway: running a one-off bridge command with the service's variables | Sections 6 and 7 | UNVERIFIED. The bridge image's main process is `run`, not an idle shell as in ops-run |
| Railway: stopping a service for an hour and restarting the same deployment | Section 8 | UNVERIFIED; prove it in this run ([cutover runbook](./cutover-runbook.md#what-is-not-built-or-proven-yet), `railway down` rows) |
| PlanetScale: triggering a primary failover, and its error window | Section 9 | UNVERIFIED, spike S2 |
| The W1 S5 preview kit: definer apply, roles:diff, Hyperdrive verification and the admin session rotation | Section 4 and the S5 gates | Draft; nothing has been run. Runbook: [w1-s5-runbook.md](./w1-s5-runbook.md) |

## 1. Preconditions, in order

1. **P1 to P3** of the [checklist](./d4p-preview-checklist.md): `gogocash-preview`
   created and ledgered (`d4p-create-preview-database`), the preview-data
   provenance decision applied (the recommended synthetic re-seed), Railway
   sleep off for the preview API and mongo-preview, and mongo-preview's
   replica-set check PASS.
2. **G1 and G2**, or **W-1** as the preview alternative. A `preview` PASS of
   `g1-processor-transfer-update` and `g2-branch-protection` still meets the
   tracker's gates. A PASS `w-1-synthetic-only-preview-waiver` (synthetic
   data only; `data_class: synthetic`) also meets `prereq-g1` and
   `prereq-g2` on preview. W-1 never applies to production or to real
   customer data
   ([production runbook, ledger conventions](./d4-production-runbook.md#ledger-conventions)).
3. **G7** (#3035) before any preview service is created
   ([checklist §10](./d4p-preview-checklist.md#10-preview-railway-service-plan-text-only)).
4. **The preview G6 role split** (#3015): a `bridge_cdc` principal holding the
   role and, once the G6 owner approves it, the proposed delta the bridge
   cannot start without (section 0); an `ops_barrier` principal; and the
   ops-run principal of **K-D6** (a dedicated preview-only Mongo user for
   `OPS_RUN_MONGO_URI`, least privilege per the g6-identities plan).
   `ops-run g6-roles-drift --environment preview` PASS (exit 0); it needs
   `viewRole` on admin (ops-run decision 11).
5. **The G4 evidence source** is **K-D5**: `OPS_RUN_G4_SOURCE=github`
   (GitHub check-runs plus a founder-supplied run id; ref PR #3365;
   [§1.5](#15-the-g4-evidence-source-selector)). The latest scheduled
   restore drill must PASS within 7 days or less. Until the line is set,
   every `ops-run --apply`, on preview too, exits 4
   (`G4_EVIDENCE_SOURCE_NOT_CONFIGURED`).
6. **Images and services (Gate 2).** Publish `sync-bridge`, `ops-run` and
   `migration-loader` with `migration-image-publish.yml` from one main SHA
   to the **K-D7** registry recorded in `d4p-preview-decisions`, create
   `sync-bridge-preview`, `ops-run-preview` and
   `migration-loader-preview` from the digests the step summaries print, as
   the checklist's plan describes, and set each credential by name only
   ([production runbook §9](./d4-production-runbook.md#9-credentials)). The
   preview credentials are preview's own; no production value is copied.

## 1.5 The G4 evidence-source selector

ops-run reads the newest scheduled restore-drill PASS through
`OPS_RUN_G4_SOURCE`. Unset, empty or `unconfigured` fails closed: every
`--apply` exits 4 with `G4_EVIDENCE_SOURCE_NOT_CONFIGURED`. No CLI flag
selects a source. Leftover tokens without the selector do not enable G4.
The ≤7-day freshness rule is applied after the adapter returns (exactly 7
days is a PASS; one millisecond more is STALE).

**K-D5** (2026-10-07 16:51 ICT, `d4p-preview-decisions`) picks
`OPS_RUN_G4_SOURCE=github`. The founder still sets that one line on the
ops-run service, plus the companion names below. The other rows stay as
alternatives, not the preview default.

| Choice | Config line | Also set |
| --- | --- | --- |
| Depot read token | `OPS_RUN_G4_SOURCE=depot` | `OPS_RUN_G4_DEPOT_TOKEN` |
| GitHub check-run | `OPS_RUN_G4_SOURCE=github` | `OPS_RUN_G4_GITHUB_TOKEN` and `OPS_RUN_G4_GITHUB_RUN_ID` (the decimal check-run id of the scheduled PASS; Depot reports as GitHub check-runs, not Actions runs) |
| Evidence-bucket record | `OPS_RUN_G4_SOURCE=bucket` | `OPS_RUN_G4_BUCKET_ACCOUNT` (32 hex), `OPS_RUN_G4_BUCKET_NAME`, `OPS_RUN_G4_BUCKET_ACCESS_ID`, `OPS_RUN_G4_BUCKET_ACCESS_KEY`; optional `OPS_RUN_G4_BUCKET_OBJECT` (default `g4/mongo-restore-drill.json`) |

The drill does not yet write the bucket record; choosing bucket still needs
that enablement. Production credentials wait on G2 (#2785). Preview-only
credentials for synthetic data may proceed under a PASS W-1. Do not paste
values into this runbook. Companion names and the adapter contracts live in
[apps/ops-run/README.md](../../apps/ops-run/README.md#how-the-gates-work).

## 2. Preview G5: the retention horizon (Gate 2)

The bridge's pre-open check refuses pre-images that never expire
(`PREIMAGE_EXPIRY_OFF`), and the kill-and-resume needs the 72 h window, so G5
runs on preview first ([G5 runbook §1](./g5-runbook.md#1-order-of-operations),
step 1; its [open discrepancy 1](./g5-runbook.md#5-open-discrepancies)
recommends that #3014 owns it). `oplog-retention` refuses a replica set with
more than one member.

```bash
railway ssh --environment preview --service ops-run-preview -- \
  'ops-run oplog-window --environment preview'
railway ssh --environment preview --service ops-run-preview -- \
  'ops-run oplog-retention --environment preview'
railway ssh --environment preview --service ops-run-preview -- \
  'ops-run oplog-retention --apply --operator <name> --environment preview --confirm-plan-digest <plan_digest>'
railway ssh --environment preview --service ops-run-preview -- \
  'ops-run oplog-window --environment preview --post-apply'
```

The last check must PASS (exit 0). Ledger `oplog-retention`. Stage the
start-command flag for mongo-preview's next restart
([G5 runbook §2](./g5-runbook.md#2-the-reviewed-start-command-change)).

## 3. The collMod and its storage impact (P4, Gate 2)

Each command runs in `ops-run-preview` through the image's `ops-run` wrapper,
as one quoted argument, with `OPS_RUN_MONGO_URI` naming the database
`images-on` changes ([in the container](../../apps/ops-run/README.md#in-the-container)).

1. **The baseline, before creating an image-enabled `sync_barrier`.**
   `ops-run preimage-storage --environment preview` records pre-image totals,
   the oplog size and maximum, filesystem headroom and each regular
   collection's sizes and `avgObjSize`
   ([the check](../../apps/ops-run/README.md#the-preimage-storage-check)). A
   baseline PASSes only while no regular collection in the target has images.
   `sync_barrier` is a regular collection too. If it or any other collection
   already has images, stop: this is not a valid before-images baseline.
   Do not disable images or relabel a post-apply record to manufacture one.
2. **Then create `sync_barrier`.** Create it once with the break-glass
   administrator, with `changeStreamPreAndPostImages` enabled, so the
   coverage check below proves it has images and `ops-run sync-barrier` can
   run in section 10 ([ops-run decision 10](../../apps/ops-run/README.md#open-founder-decisions)).
   Which tool creates it is UNVERIFIED: whether the mongo-preview image ships
   mongosh is unconfirmed (checklist §10). Record that the baseline preceded
   its creation; eligible collection counts can consequently differ by one.
3. **List the databases.** `ops-run images-coverage --environment preview`
   names every regular collection without images, in every non-system
   database (exit 6 until the collMod is done).
4. **`images-on`, once per database it names**: the dry-run, then the apply
   with its digest.

   ```bash
   railway ssh --environment preview --service ops-run-preview -- \
     'ops-run images-on --environment preview'
   railway ssh --environment preview --service ops-run-preview -- \
     'ops-run images-on --apply --operator <name> --environment preview --confirm-plan-digest <plan_digest>'
   ```

   Ledger `images-on`, one entry per database, with its `plan_digest`, its
   `database` and its `applied_at`.
5. **A sample of writes**: updates, replaces and deletes on the synthetic
   application target, mongo-preview database `test`, through preview app
   journeys the founder runs. The gated `d4p-workload.mjs` is not a substitute:
   even with `--allow-preview` and `D4P_WORKLOAD_ALLOW_PREVIEW=1`, its
   throwaway-server guard refuses a server holding `test` (exit 4). It accepts
   only `admin`, `config`, `local` and `d4p_workload_*` databases, and writes
   into its own throwaway database. Do not weaken that guard or count its
   separate-server writes as this application's storage-impact sample.
   Write nothing else meanwhile: the pre-image totals are server-wide.
6. **The post-apply record.** `ops-run preimage-storage --environment preview
   --post-apply` PASSes when every regular collection has images. The
   difference between the two records is the storage impact; the check does
   not subtract them. Both records' counts fit a ledger entry's `pre_counts`
   and `post_counts` (proposed step `d4p-preimage-storage`).
7. **Coverage.** `ops-run images-coverage --environment preview` must PASS
   (exit 0). Keep it with the `images-on` entries.
8. **Size the alert.** Feed the measured growth into the
   [G5 disk-headroom worksheet](./g5-runbook.md#4-disk-headroom-sizing-worksheet);
   production section 4 sizes its growth from this measurement.

## 4. The preview seeding archive and T0

1. **Take a fresh archive** (Gate 2) with the preview backup job: a full-cluster
   `mongodump --oplog` by `scripts/backup/mongo-r2-backup.sh` into a
   preview-only bucket. No preview backup service exists and no issue owns
   one (founder question 1). The archive must be:
   - later than every `images-on` apply: its key's UTC stamp is after the
     last `images-on` entry's `applied_at`; and
   - strictly later than the last `purge-*` or `backfill-*` apply, whatever
     its environment (the archive rule in
     `scripts/migration/lib/archive-age.mjs`).
2. **Read its metadata** next to the archive, never on a laptop.
   In the loader image: `migration-loader archive-meta --archive <archive.gz>`.
   In a checkout: `node packages/data-model/bin/archive-meta.ts <archive.gz>`
   (or `npm run archive:meta -w @gogocash/data-model -- <archive.gz>`). Either
   prints one `archive-meta/v1` line. With oplog bounds, **start** =
   `oplog.first_ts` (inclusive) and **T0** = `oplog.last_ts`
   ([plan §6.1](./zero-loss-plan.md#61-snapshot-point-and-t0)).
3. **The empty-oplog fallback is likely on a quiet preview.** When both bounds
   are null (nothing was written during the dump), start and T0 are the
   archive key's stamp minus 10 minutes. `init` and the loader then need
   `--archive-key <final object key>`, the loader gives every row that
   start as `_src_ts`, and the store records `start_mode =
   empty-oplog-fallback`. Pass `load` `--defer-uniques` so unique post-load
   steps are SKIPPED `deferred-empty-oplog` (indexes, triggers and write
   rules still build). Verify the load itself (counts and v1); I6 does not
   treat those uniques as missing. `status --wait-past` (section 6) holds
   the dump-end gate; then `migration-loader apply-uniques` builds the
   deferred uniques. To avoid the fallback, run preview journeys during the
   dump so its oplog is not empty.
4. **Ledger `d4-seed-archive`**, with `archive_key` (the final object key,
   never a `.incoming/` key or a bucket name) and `applied_at`. Counts come
   from the metadata. This is the first ledger step of the D4-P run start
   ([Run start](#run-start-how-the-7-day-run-is-recorded)).

**The 48 h open clock starts here.** The stream must open within 48 h of the
start ([production runbook §7](./d4-production-runbook.md#7-pre-open-assertions)).
The 7-day exit streak does **not** start until `d4-stream-open` (section 6).

### Run start: how the 7-day run is recorded

The preview 7-day run is a ledgered sequence, all `environment: preview`,
copied from [TEMPLATE.md](./ledger/TEMPLATE.md). Record each step as soon as
it PASSes; do not backfill later nights against an unledgered open.

| Order | Step id | When | What the entry must carry |
| --- | --- | --- | --- |
| 1 | `d4-seed-archive` | After this section's archive and archive-meta | `archive_key`, `applied_at`, value-free counts from metadata; `result: PASS` |
| 2 | `d4-seed-load` | After section 5 load + verify | Deployment id as `run_id`, verify outcome; `result: PASS` |
| 3 | `d4-stream-open` | When section 6 opens the stream | Deployment id as `run_id`, start and T0, archive-meta sha256; `result: PASS` |

**Counting nights begin on the UTC date of `d4-stream-open`.** A night before
that date does not count toward the streak (exit tracker
`nightly-compares`). Run the daily evidence loop of section 7; when seven
consecutive EXACT nights and coverage are MET, finish with section 12
(`d4-exit-status.mjs` then ledger `d4p-exit`).

See [ledger/README.md](./ledger/README.md#d4-p-run-start-and-exit).

## 5. The load (Gate 2)

In `migration-loader-preview`, as rehearsal 3 runs it
([D3 runbook](./d3-runbook.md#rehearsal-3-a-planetscale-branch-amendment-a1),
flags in [the loader README](../../apps/migration-loader/README.md#commands)).

Standing [`packages/db/roles/roles.sql`](../../packages/db/roles/roles.sql)
gives `etl_loader` only USAGE (via `domain_usage`) and gives `verify_ro` no
SELECT. `postgres` owns the schemas that file creates. The loader
([`target.ts`](../../apps/migration-loader/src/target.ts)) CREATE SCHEMAs,
functions and tables first, so a load as `etl_loader` without the window
files fails `permission denied`. Production uses the same `roles.sql` and
the same loader role, so the same window files apply there.

**Privilege model (founder decision):** scoped CREATE for `etl_loader`
limited to the load window, plus SELECT for `verify_ro` through
`ALTER DEFAULT PRIVILEGES`, then `REASSIGN OWNED` back to the applying
role so `roles.sql` can GRANT to `bridge_rw`. No dedicated DDL-owner role
(that would add a 16th manifest role, `SET ROLE` in the loader, and
creator-admin snapshot churn).

1. **CREATE EXTENSION** for the schema's extensions first; the list is
   `pg_trgm` today (the `involve_shops` text index; D3 names the same
   extension). The founder, as database owner / `postgres`, runs
   `CREATE EXTENSION IF NOT EXISTS pg_trgm` before the load. The six G3
   extensions may already be present from preview create. The loader also
   runs `CREATE EXTENSION IF NOT EXISTS` for each extension its plan needs;
   during the open window `etl_loader` has CREATE on the database, so a
   trusted extension it still needs can install. A target that already
   holds one planned table is refused (`target-not-empty`).
2. **Open the load window** as `postgres`. libpq defaults the database
   name to the user name, so always pass `-d` / `PGDATABASE` (the preview
   database is `gogocash-preview`, never a database named `etl_loader`):

   ```sh
   psql -X -v ON_ERROR_STOP=1 -d "$PGDATABASE" -f packages/db/roles/etl-load-open.sql
   psql -X -v ON_ERROR_STOP=1 -d "$PGDATABASE" -f packages/db/roles/etl-load-defaults.sql
   ```

   Open grants CREATE on the eight D1 schemas plus `raw` and `sync`, CREATE
   on the current database (for `raw__*` schemas), and USAGE on `raw` /
   `sync` to `etl_loader` and `verify_ro` (`CREATE TABLE sync.t` needs
   USAGE as well as CREATE; D1 schemas already have USAGE via
   `domain_usage`). Defaults run as `postgres` with
   `ALTER DEFAULT PRIVILEGES FOR ROLE etl_loader` (`postgres` cannot
   `SET ROLE etl_loader`: membership is SET FALSE) so future tables get
   SELECT and future schemas get USAGE for `verify_ro`.
3. **`migration-loader load`** as `etl_loader` into `gogocash-preview`:
   `--target psql`, `--expect-db test` (the preview application database,
   plan §7.6), `--archive-key <final object key>`, `--register` and
   `--hmac-key-file` (a preview key, never production's). Add
   `--defer-uniques` under the empty-oplog fallback (section 4 step 3). The
   connection comes from the libpq `PG*` environment only: the direct port
   5432 and `PGSSLMODE=verify-full`, which the loader requires for a TCP
   host. The default `--register-status signed` refuses every `proposed`
   row, which is every committed row today. **K-D9 Q2** uses
   `--register-status any` on synthetic preview data only; production keeps
   `signed`.
4. **`migration-loader verify`** as `verify_ro`, with the load's flags plus
   `--load-report <load-report.json>` and a new `--out` (do not pass
   `--defer-uniques`; verify refuses it). Exit 0 means every gating check
   passed. Under the empty-oplog fallback, I6 skips deferred uniques; after
   `status --wait-past` (section 6), run
   `migration-loader apply-uniques` with the same archive flags, the load
   report, and a new `--out`, only after the founder chooses the DDL execution
   context in section 5.1. It is not a `verify_ro` command.
5. **Close the load window**, then **re-apply `roles.sql`** and the ownership hand-off, as `postgres`:

   ```sh
   psql -X -v ON_ERROR_STOP=1 -d "$PGDATABASE" -f packages/db/roles/etl-load-close.sql
   psql -X -v ON_ERROR_STOP=1 -d "$PGDATABASE" -f packages/db/roles/roles.sql
   psql -X -v ON_ERROR_STOP=1 -d "$PGDATABASE" -f packages/db/roles/admin-definer-owner.sql
   ```

   `roles.sql` grants each caller EXECUTE before ownership moves, so the hand-off must follow every apply of `roles.sql`, not only the first.

   Close `REASSIGN OWNED` the loaded objects to `postgres` (so the
   existence-guarded column GRANTs can run; object owner only), REVOKEs
   CREATE from `etl_loader`, and GRANT SELECT ON ALL TABLES to `verify_ro`.
   The second `roles.sql` apply is what attaches `bridge_rw` to the typed
   tables. The local dress rehearsal
   (`node scripts/migration/d4p-dress-rehearsal.mjs`) runs load/verify as
   `etl_loader` / `verify_ro` on loopback Postgres 18. Its bridge connects as
   `postgres`, and the harness creates sync schemas after its final role apply;
   it does not prove `bridge_rw` grants on those objects or deferred-unique
   owner-run completion. The documentation ordering correction does not change
   that harness or remove the pending least-privilege rehearsal proof.
6. **Record** `T_etl` and `T_verify`. Ledger `d4-seed-load`, with the
   deployment id as `run_id` and the verify result. Remove the `etl_loader`
   and `verify_ro` variables from `migration-loader-preview` once the load
   verifies.

### 5.1 Deferred uniques: founder DDL context decision

**Blocked pending founder choice when `--defer-uniques` was used.**
`apply-uniques` executes unique-index DDL after section 6's `status --wait-past`.
Section 5's close has already reassigned the tables to `postgres` and revoked
CREATE from `etl_loader`; `verify_ro` has SELECT only. Reopening CREATE alone
does not restore table ownership. Do not run the deferred DDL as either role,
leave the load window open across bridge catch-up, or add standing grants.

| Option | Execution context | Review needed |
| --- | --- | --- |
| Owner-run completion (recommended, conditional) | Founder runs deferred DDL as the verified current table owner, expected to be `postgres` when that role applied the close, outside the loader service's standing credential context | Explicitly approve break-glass owner execution and custody; use the same archive, register, HMAC input and load report, then satisfy the report-coverage and catalog stop gates below |
| Scoped loader completion | A separately reviewed temporary ownership/DDL window for `etl_loader`, followed by ownership return, close and role-diff verification | Approve the exact ownership handoff, grants, duration and undo; no such follow-up window is supplied here |

Owner-run completion needs no new standing grants, but the founder must choose
and approve it. The manifest reserves `postgres` for break-glass, not ordinary
service connections. The CLI accepts its configured `PGUSER` but has no
ownership preflight: PostgreSQL enforces ownership when DDL executes.
`etl-load-close.sql` transfers ownership to `CURRENT_USER`, not a hard-coded
role. Verify the actual owner and schema privileges before approving execution.
No option is selected or executed by this runbook correction.

**Completion requirements and stop gates:**

1. Keep the original value-free load report, archive reference, reviewed code
   SHA, register, HMAC input and load scope. A successful `--check-args` checks
   local inputs and output boundaries only; it does not connect, verify
   ownership, validate the actual archive bytes or prove dump-end was passed.
2. After the bridge's `status --wait-past` succeeds, only the founder-approved
   owner context may run `apply-uniques`. No privileged credential is installed
   as a standing service credential by this procedure.
3. Compare **every exact `(table, name)` tuple** whose original load-report
   constraint is `kind: unique`, `result: SKIPPED`,
   `reason: deferred-empty-oplog` against `apply-uniques-report.json`.
   Every expected tuple must occur exactly once with `result: PASS`, no
   reason or SQLSTATE, no extra tuple, and the report must have `failure: null`.
   Missing, duplicate, extra, SKIPPED or FAIL rows stop completion. Zero
   applied rows is not deferred-unique completion: the CLI can return PASS
   when the re-planned target matches none of the report's deferred steps.
   The report-only check below enforces this coverage; it never connects.
4. **Catalog validation remains a stop gate, pending a reviewed procedure.**
   Report coverage is not independent proof of installed indexes. Derive each
   actual schema, table and index name from the same `planTarget` / emitted DDL;
   a report's `name` can be a contract index name rather than its emitted
   Postgres name. Check exact table association, uniqueness and validity in
   `pg_index`, plus expected keys and predicates. The current CLI exposes no
   standalone post-build catalog verification command, and this correction
   does not invent one or claim live ownership/catalog validation.
5. **No blind retry after partial DDL success.** The command executes each
   unique separately and continues after a failure; prior successful DDL can
   remain. Its report is not a retry plan. Preserve it, reconcile the actual
   catalog with the expected emitted DDL, then obtain a reviewed recovery
   procedure before another apply. Do not edit the original report to force
   a narrower retry or drop successful indexes.
6. **Archive verification after CDC is not a completion check.** The ordinary
   loader `verify` compares target rows with the original disposed archive;
   after bridge writes, differences can be legitimate. Its original load
   report also still marks deferred uniques skipped, so I6 omits them.
   `apply-uniques-report.json` is not a replacement load report. Preserve the
   earlier load/verify evidence; do not rewrite it or claim another archive
   verify proves current-mirror parity. Use the reviewed nightly compare for
   mirror parity and resolve the catalog stop gate before recording completion.

#### Proposed one-time founder current-owner procedure

This is the recommended preparation path, conditional on live checks and
founder approval of the execution context. Run only in the approved
loader/archive environment, never by copying an archive or a database
credential onto the Mac. Do not run through an ordinary service credential
or install a standing owner credential on `migration-loader-preview`.

Before the DDL invocation, the founder must independently confirm:

- the source is synthetic mongo-preview database `test` and the target is
  `gogocash-preview`, with the reviewed code/image SHA;
- load and archive verification were recorded before CDC, the ETL window
  was closed, and the bridge's `status --wait-past` returned success;
- the securely configured connection is the actual current owner of every
  target table and has the required schema privileges; `postgres` is only
  the expected owner when it applied the close, not an automatic assumption;
- the original archive, final archive key, register, HMAC input, load report
  and `all`/`present` scope match the load; the output directory is new or empty
  outside every checkout, and the catalog-verification/recovery procedure is
  reviewed. These live and catalog checks remain pending.

The Dockerfile copies this exact CLI entry into the image. The variables
below are existing input paths, the archive key and the original load scope;
no connection setting or credential is shown. `--check-args` does not open a
connection, so it cannot satisfy the ownership or dump-end conditions above.

Use Bash for the argument array below.

```bash
args=(
  apply-uniques
  --archive "$ARCHIVE"
  --archive-key "$ARCHIVE_KEY"
  --expect-db test
  --target psql
  --register "$REGISTER"
  --register-status any
  --hmac-key-file "$HMAC_KEY_FILE"
  --scope "$LOAD_SCOPE"
  --load-report "$LOAD_REPORT"
  --out "$UNIQUE_OUT"
)
node /app/apps/migration-loader/bin/migration-loader.ts "${args[@]}" --check-args
# Founder only, after every condition above is independently satisfied:
node /app/apps/migration-loader/bin/migration-loader.ts "${args[@]}"
```

Do not pass `--defer-uniques` to this command. Preserve
`$UNIQUE_OUT/apply-uniques-report.json` even on a failure; run the report-only
coverage check below and the separately reviewed catalog check before
recording completion. If any check fails, stop without a blind retry.

Run this report-only check where the two value-free reports already reside.
It reads only those reports and prints counts. It is not an apply, catalog
check, live PASS or authorization. It intentionally stops when no unique was
deferred. Both variables below are file paths, not connection settings.

<!-- deferred-unique-coverage:start -->
```sh
node --input-type=module - "$LOAD_REPORT" "$UNIQUE_REPORT" <<'NODE'
import { readFileSync } from 'node:fs';
try {
  const [loadPath, applyPath] = process.argv.slice(2);
  const load = JSON.parse(readFileSync(loadPath, 'utf8'));
  const apply = JSON.parse(readFileSync(applyPath, 'utf8'));
  const requireValid = (ok) => { if (!ok) throw new Error('invalid'); };
  requireValid(load?.version === 1 && load.relation === 'v1' &&
    load.result === 'PASS' && load.failure === null && Array.isArray(load.constraints));
  requireValid(apply?.version === 1 && apply.result === 'PASS' &&
    apply.failure === null && Array.isArray(apply.constraints));
  const key = (row) => {
    requireValid(row?.kind === 'unique' && typeof row.table === 'string' &&
      row.table.length > 0 && typeof row.name === 'string' && row.name.length > 0);
    return JSON.stringify([row.table, row.name]);
  };
  const expected = new Set();
  for (const row of load.constraints) {
    if (row?.reason !== 'deferred-empty-oplog') continue;
    requireValid(row.result === 'SKIPPED');
    const id = key(row);
    requireValid(!expected.has(id));
    expected.add(id);
  }
  requireValid(expected.size > 0);
  const completed = new Set();
  for (const row of apply.constraints) {
    const id = key(row);
    requireValid(expected.has(id) && !completed.has(id) && row.result === 'PASS' &&
      row.reason === null && row.sqlstate === null);
    completed.add(id);
  }
  requireValid(completed.size === expected.size);
  console.log(`coverage: COMPLETE expected=${expected.size} applied=${completed.size}`);
} catch {
  console.error('coverage: STOP; reports need reconciliation');
  process.exitCode = 1;
}
NODE
```
<!-- deferred-unique-coverage:end -->

## 6. Bridge init, run and lag 0 (P5, Gate 2)

The production runbook's [stream open](./d4-production-runbook.md#8-stream-open)
applies as written on preview. In order:

1. **Schema (K-D8).** The founder, as schema owner, applies
   `apps/sync-bridge/src/state/sync-schema.sql`, then
   `apps/sync-bridge/src/state/control-schema.sql`, then
   `packages/db/roles/roles.sql`. The manifest's existence-guarded grants
   attach only after their objects exist; re-apply it after any schema change,
   even when section 5 already applied it after the load. `bridge_rw` grants come
   from #3026 generated grants, not a hand-written list. Keep `backup_ro` as
   the one-group design and the `bridge_cdc` delta as the #3015 docs state.
2. **`init`, once per seeding archive**, in `sync-bridge-preview`, with the
   archive-meta line on stdin; add `--archive-key` only under the fallback.
   Keep the sha256 it prints for the ledger. How a one-off command reaches
   the service is UNVERIFIED (section 0).
3. **`run`**: deploy the service on its pinned digest. It takes the writer
   lock, runs the [pre-open assertions](./d4-production-runbook.md#7-pre-open-assertions)
   and opens the stream at the archive start. `SYNC_BRIDGE_PG_URL` is the
   direct port 5432 with `sslmode=verify-full`, never a pooler (exits 2 and 6).
   Leave `SYNC_BRIDGE_PREOPEN_MARGIN_SECONDS` unset on preview; `=0` is
   loopback-only (the local dress rehearsal, `node scripts/migration/d4p-dress-rehearsal.mjs`).
4. **Lag 0**, then, under the fallback, past the dump's end:

   ```bash
   node bin/sync-bridge.ts status --wait-lag-zero --timeout <seconds>
   node bin/sync-bridge.ts status --wait-past 'Timestamp(<dump end, rounded up>, 0)' --timeout <seconds>
   ```

   Each exits 0 when its condition holds, 7 on timeout, and 3 or 4 at once
   on a `RESEED_REQUIRED` or `HALTED` store.
5. **Ledger `d4-stream-open`**: the deployment id as `run_id`, the start and
   T0, and the archive-meta sha256.
6. **Arm the dead-man's paging** once lag first reaches 0. During the
   catch-up it stays silent and `lag-high` pages every 5 minutes through
   `SYNC_BRIDGE_PAGE_URL`; both are expected.

A halt on preview clears without a digest: `clear-halt --reason <stored halt
code> --operator <name> --environment preview` checks, probes and clears on
its first run, and prints a `d4-clear-halt` ledger draft
([clearing a halt](../../apps/sync-bridge/README.md#clearing-a-halt)).
`RESEED_REQUIRED` needs a fresh archive (section 4) and a load into a new
database or branch.

## 7. Daily evidence and the exit tracker

1. **The bridge's export, at least daily** and before every tracker run, in
   `sync-bridge-preview`:

   ```bash
   node bin/export-evidence.ts --environment preview --out <dir>
   ```

   It writes `bridge-metrics-preview.json` and `coverage-stream-preview.json`
   under fixed names, so each export replaces the last
   ([evidence exports](../../apps/sync-bridge/README.md#evidence-exports)).
   Move them to the private evidence store
   ([plan §2.3](./zero-loss-plan.md#23-where-things-run-control-surfaces));
   how the files get there is decided with the compare service (#3017).
2. **One coverage file per environment and source.** The tracker sums every
   coverage file in its evidence directory, so a dated or renamed copy beside
   the newest counts twice. Keep at most one workload file
   (`coverage-workload-preview.json`, from
   [the local workload proof](./d4p-preview-checklist.md#12-local-workload-proof)).
3. **The nightly compare**: one `d4-compare-night/v1` file per night from
   `migration-compare night --evidence-out compare-night-preview-<night>.json
   --environment preview` with `--provider planetscale` (or the nightly
   runner with `COMPARE_PROVIDER=planetscale`) once the founder has set
   `COMPARE_PLANETSCALE_*`, planted canaries (`COMPARE_CANARY_MONGO_URI` /
   3017-F-canary) and measured S4/S5
   ([§7.5](#75-s4s5-planetscale-pitr-onto-a-throwaway-branch-gate-2)) with the
   [spike harness](../../apps/migration-compare/README.md#spike-harness-s4-and-s5)
   (`apps/migration-compare/spike/pitr/spike-pitr.ts`, #3240) on a throwaway
   PlanetScale database, never on `gogocash-preview`: its writer creates its
   own markers table and needs a fresh database per run.
4. **Optional preview pg_dump restore drill** (founder dispatch only): once a
   preview `pg_dump -Fc` producer writes to the preview-only R2 bucket,
   dispatch [`.depot/workflows/pg-restore-drill-preview.yml`](../../.depot/workflows/pg-restore-drill-preview.yml)
   from `main` with the dump's exact `archive_key` (or empty for newest ≤ 36 h).
   Never on a schedule, push or PR. Separate secrets
   (`PG_BACKUP_PREVIEW_R2_*`, `PG_RESTORE_DRILL_PREVIEW_DEADMAN_URL`). Agents
   never dispatch. This proves the dump is restorable; it is not the S4/S5
   PlanetScale PITR spike.
5. **The tracker**, where the evidence is, never on a laptop:

   ```bash
   node scripts/migration/d4-exit-status.mjs --env preview --evidence <dir> --coverage-min <N>
   ```

   On preview it gates on `prereq-g1`, `prereq-g2`, `prereq-collmod`,
   `prereq-seed-archive`, `prereq-seed-load`, `prereq-stream-open`,
   `nightly-compares` (7 nights) and `coverage`; `prereq-g1` and
   `prereq-g2` are also MET via a PASS `w-1-synthetic-only-preview-waiver`.
   The rest are `info`
   ([production runbook §10](./d4-production-runbook.md#10-running-checks-and-the-exit-tracker)).
   Exit 0 is MET. `<N>` is the founder's coverage threshold.

## 7.5 S4/S5: PlanetScale PITR onto a throwaway branch (Gate 2)

The nightly compare's PlanetScale provider waits on spikes S4 (restore lands
between two bridge groups / commit-at-target semantics) and S5 (time for a
new or restored branch to accept a session). Run them on a **throwaway**
PlanetScale database or branch the founder creates for the spike, never on
the `gogocash-preview` primary and never on `gogocash-prod`. Agents never
create branches, restore points or credentials.

Use the harness in
[migration-compare README · Spike harness](../../apps/migration-compare/README.md#spike-harness-s4-and-s5)
(`apps/migration-compare/spike/pitr/spike-pitr.ts`). Connection strings come
from a hidden prompt or a secret-manager pipe, never argv. Wait at least
five minutes after the writer before the first restore (the console cannot
target the last five minutes).

```bash
# UNVERIFIED Console steps: create a fresh throwaway database (or empty
# branch) for this spike only. Then, with its verify-full URL at each prompt:
node apps/migration-compare/spike/pitr/spike-pitr.ts writer --count 200 > "$EVID/spike-pitr-markers.json"
# S4: in the Console, restore a throwaway branch to a time from markers.json.
# Start the timer as the restore starts (restored branch's connection string).
node apps/migration-compare/spike/pitr/spike-pitr.ts timer
node apps/migration-compare/spike/pitr/spike-pitr.ts reader \
  --markers "$EVID/spike-pitr-markers.json" --target <the restore time>
# S5: create an empty throwaway branch and a branch-from-backup in the
# Console; run timer against each.
node apps/migration-compare/spike/pitr/spike-pitr.ts timer
```

Restore to a marker's `start`, its `commit_clock`, and a few milliseconds
either side (with `--gap-ms 0` and a wider gap). Keep only the value-free
JSON lines as evidence. Delete the throwaway database or branch when the
spike is ledgered. A daily check must fail any rehearsal branch older than
seven days (Amendment A1; `rehearsal-branch-age.yml`).

Ledger (proposed body under an existing compare or spike entry, or a short
`d4p-pitr-spike` fill): S4 verdicts (`MATCH` / `UNCERTAIN` / `MISMATCH`
counts only), S5 `elapsed_ms` for empty and restored branches, and the
evidence keys. No hostname, connection string or id.

## 8. The 1 h kill-and-resume on preview (Gate 2)

- **Before:** lag 0, the oplog and pre-image margin above 24 h (the
  bridge's 5-minute source check pages `margin-low` under it), and, once the
  compare runs, a recent exact night at 0 unplanned diffs.
- **Kill:** stop `sync-bridge-preview` for one hour at an announced time. The
  silent bridge makes the dead-man's provider page: expected, and proof the
  route works. How to stop and restart the same deployment is UNVERIFIED
  (section 0).
- **Resume:** restart the same digest. Pass: no `RESEED_REQUIRED`, `status
  --wait-lag-zero` returns 0, and the next exact night has 0 unplanned diffs.
- **Ledger `d4-kill-resume`** with the deployment ids as `run_id` and the
  stop and restart times. The preview tracker prints it as `info`.

The owner-run 1 h soak on a local replica set (#3020) is the repository proof
that comes first; it is not this step.

## 9. A PlanetScale failover rehearsal while the bridge runs (Gate 2)

K-D2 created preview as cluster B (PS-5 single node). This rehearsal
needs HA, so resize `gogocash-preview` to cluster A before this drill.
A single node cannot fail over
([A1.15](./approved-program.md#amendment-a115);
[approved program, preview trade-off](./approved-program.md#a15-revised-cost-rows-monthly-list-prices-2026-10-02-replace-with-p0-invoices)).
Whether a single node can be resized to HA in place is UNVERIFIED.

1. **Before:** lag 0, and writes flowing through founder-run synthetic preview
   application journeys on `test`. The throwaway workload cannot target this
   server (section 3 step 5). Note the writer epoch `status` prints.
2. **Trigger** a primary failover of `gogocash-preview` from the PlanetScale
   Console. The Console path and the error window are UNVERIFIED (spike S2):
   time it, and record the window as S2 evidence.
3. **Watch** the bridge's log. PlanetScale ends direct connections on a
   failover, so expect `waiting for the writer lock (attempt n, cause
   ECONNRESET)` or a similar transport code, then `took the writer lock again
   (writer epoch e)`, with no process exit and no Railway restart
   ([single writer](../../apps/sync-bridge/README.md#single-writer)). A store
   read or an apply that fails during the failover can still halt
   (`sql-error`); clear it as in section 6.
4. **After:** `status` shows a higher writer epoch, `--wait-lag-zero` returns
   0, and the next exact night has 0 unplanned diffs.
5. **Ledger** (proposed step `d4p-failover-rehearsal`): the epochs before and
   after, the wait outcome, any halt code and the measured window.

## 10. The freeze, flip and rollback drill

One drill with the reverse mirror and the stray-write detector, on one group
the founder picks (founder question 6), in the order of plan
[§8](./zero-loss-plan.md#8-route-a-per-domain-flip-the-approved-strangler-default)
and [§8.1](./zero-loss-plan.md#81-reverse-mirror-specification-both-routes-built-in-the-foundation).
`reverse-run`, the stray-write detector wiring and the flip/rollback CLI
(`bin/flip.ts`, #3389) are built (section 0). The drill still waits for
#3042 S6. The driver fence is built and off by default; setting it is Gate 2.
The
[cutover runbook's per-wave variant](./cutover-runbook.md#11-route-a-the-per-wave-variant)
uses the same order. Every step is Gate 2.

**Freeze and verify:**

| Step | What | Command on main |
| --- | --- | --- |
| 1 | The Nest driver fence in report mode for 7 days (every read path that writes), then enforce | Built, off by default (`LEGACY_WRITE_FENCE`, `LEGACY_WRITE_FENCE_MODE`); setting it is Gate 2. The 7-day report run has not been done |
| 2 | The G6 Mongo fence: revoke insert, update and remove on the group's collections from every custom role except `bridge_reverse`, checked by negative probes | Fence: #3042 S6. Probe: `scripts/migration/g6-negative-probe.mjs` (#3015) |
| 3 | The full verify at T-60 on a point-in-time restore to a barrier at least 5 minutes old, then the in-window delta verify and the parity oracle | Pending: the compare's provider (#3017); the delta verify is a library (`apps/migration-compare/src/delta/run-delta.ts`, #3272) whose Mongo adapter and CLI are not built (#3011); parity's Postgres side (decision 8, #3011 PAR2) |

**The switch, in the §8.1 order:**

| Step | What | Command on main |
| --- | --- | --- |
| 4 | Barrier lag 0: write a barrier, then wait until the bridge has applied it | `ops-run sync-barrier --apply` as `ops_barrier` (built, [the sync barrier](../../apps/ops-run/README.md#the-sync-barrier)); `sync-bridge wait-barrier --id <barrier_id> --operation-time 'Timestamp(<t>, <i>)' --timeout <seconds> --database <name>` (from `SYNC_BRIDGE_PG_URL` only) |
| 5 | Record `T_switch` | By hand, in the drill's entry |
| 6 | Stop forward apply for the flipped groups | `bin/flip.ts flip` (#3389); the planner calls `pauseForward` (#3239, #3280) |
| 7 | Capture triggers enabled and the outbox empty for the group | `bin/flip.ts flip` (#3389); the preflight library (#3242) |
| 8 | Flip the `sync.ownership` rows, and switch the routes, the side-effect jobs and the TTL purges | `bin/flip.ts flip` (#3389); the flip planner (#3280). Routes, side-effect jobs and TTL purges stay founder PENDING |
| 9 | Deploy | The founder's deploy |
| 10 | Start the consumer, with the stray-write detector reading the flipped namespaces | `reverse-run` built (#3282); detector wiring built (#3291) |

How long the drill holds the flip before the rollback is founder question 5;
plan §8 soaks a real wave's flip for 14 days on preview.

**Rollback, plan §8 steps 1 to 9.** `bin/flip.ts rollback` (#3389) drives
the rollback planner (#3280). Each step names what exists:

1. Fence Postgres: REVOKE the app role's DML, then `pg_terminate_backend`.
   The fence SQL is UNVERIFIED on PlanetScale (spike S7).
2. Drain the outbox to 0 and verify (`reverse-run`, built #3282).
3. Record `T_rb` after the last mirror write; stop the consumer; disable the
   group's enqueue triggers.
4. Disable the group's Postgres TTL purges.
5. Flip the ownership rows back to Mongo and restore `bridge_rw`'s column
   grants, in one step. The grant generator is a library
   (`apps/sync-bridge/src/flip/grants.ts`, #3245).
6. Unfence Mongo, only after step 1: re-grant what step 2 of the freeze
   revoked, and check that a canary write succeeds (#3042 S6).
7. Switch routes, side-effect jobs and R2-deleting jobs back.
8. Restart forward apply at `T_rb` only if it is inside both windows: the
   bridge resumes a group flipped back with a `since_token` (#3239), which
   the rollback planner sets from the checkpoint. Otherwise run the
   per-group re-seed ([plan §7.3](./zero-loss-plan.md#73-resume-failure-and-re-seed)),
   which is not automated. Never resume a pre-flip token.
9. Replay the erasure ledger (I9): `runErasureReplay` (#3390) with the restore
   point / `T_rb` wall time. Dry-run first; production apply needs
   `--confirm-plan-digest`. PASS only when `erased_subjects_present=0`.

After the rollback, `status --wait-lag-zero` returns 0 and the next exact
night has 0 unplanned diffs. Ledger: proposed step `d4p-flip-drill`, whose
body gives each step's outcome, beside the `sync-barrier` entries ops-run
drafts. Run the drill before the 7-night streak (founder question 5).

## 11. §14.2-B against the real build

Dispatch `.depot/workflows/sync-bridge-conformance.yml` on the main SHA the
preview images were published from (a founder dispatch). It runs the rs0,
Postgres 18 and crash tiers and writes a step summary with the entry's
`post_counts` and result: PASS only when every covered case passed and no
case in the registry is pending
([production runbook §11](./d4-production-runbook.md#11-the-production-kill-and-resume-and-142-b)).
Ledger `d4-conformance-14-2-b` with the green run id as `run_id`. The preview
tracker prints it as `info`.

The plan's scope also lists the transaction sites through preview journeys;
that workload is pending (section 0).

## 12. The 7-day exit and the `d4p-exit` entry

The exit is **7 consecutive days at 0 unplanned diffs, plus coverage**
([plan §7.6](./zero-loss-plan.md#76-d4-p-preview-first-run-before-any-production-collmod-or-oplog-gate-2)).
It closes the run that [Run start](#run-start-how-the-7-day-run-is-recorded)
opened with `d4-seed-archive` → `d4-seed-load` → `d4-stream-open`.

1. Confirm the three run-start entries are PASS and in order (seed archive
   before load before stream open; see
   [ledger conventions](./d4-production-runbook.md#ledger-conventions)).
2. Run the tracker where the evidence lives, never on a laptop:

   ```bash
   node scripts/migration/d4-exit-status.mjs --env preview --evidence <dir> --coverage-min <N>
   ```

   Exit 0 is MET: the newest night is yesterday or today (UTC), 7 counting
   nights run back from it (none before the `d4-stream-open` date), and every
   (collection × operation) pair reached `<N>`.
3. The tracker does not gate the rest of the §7.6 scope on preview. Before
   recording the exit, check by hand that each has a PASS entry: the storage
   impact (section 3), the kill-and-resume (8), the failover rehearsal (9),
   the drill (10), §14.2-B and the transaction-site journeys (11).
4. **Ledger `d4p-exit`**, `environment: preview`, with `applied_at`: the id of
   the job or deployment that ran the tracker as `run_id`; `post_counts` with
   the night streak and the pairs that reached `<N>`; a body that names the
   scope entries above and cites the three run-start step ids; `result: PASS`
   only when the tracker is MET and every scope entry passed.

The production tracker reads `d4p-exit` as `prereq-d4p-exit`, and decision 9
(#3036) then gates any production live mirror.

## Ledger steps

Each entry follows [the ledger](./ledger/README.md) and the production
runbook's [ledger conventions](./d4-production-runbook.md#ledger-conventions),
with `environment: preview` and `applied_at`. A proposed step id needs the
founder's approval (founder question 7).

| Step id | Recorded by | Preview tracker | Section |
| --- | --- | --- | --- |
| `g1-processor-transfer-update` | The founder, as a preview entry | gating (or via W-1) | 1 |
| `g2-branch-protection` | The founder, as a preview entry | gating (or via W-1) | 1 |
| `w-1-synthetic-only-preview-waiver` | The founder, preview only, synthetic data only | gating alternative to G1/G2 | 1 |
| `d4p-preview-decisions` | The founder, K-D2–K-D9 defaults | not read by the tracker; K-D4 still open (ordering conflict: preview created before K-D4) | checklist |
| `oplog-retention` | The `ops-run oplog-retention` apply | not read | 2 |
| `d4p-preimage-storage` (proposed) | The founder, from the two `preimage-storage` records | not read | 3 |
| `images-on` | Each `ops-run images-on` apply, one per database | gating | 3 |
| `d4-seed-archive` | The founder, with `archive_key` (run start 1/3) | gating | 4 |
| `d4-seed-load` | The founder, after the verify (run start 2/3) | gating | 5 |
| `d4-stream-open` | The founder, when the stream opens (run start 3/3; counting nights begin) | gating | 6 |
| `d4-clear-halt` | The draft `clear-halt` prints | not read | 6 |
| `d4-kill-resume` | The founder | info | 8 |
| `d4p-failover-rehearsal` (proposed) | The founder | not read | 9 |
| `sync-barrier` | The draft `ops-run sync-barrier` prints | not read | 10 |
| `d4p-flip-drill` (proposed) | The founder | not read | 10 |
| `d4-conformance-14-2-b` | The founder, with the green run id | info | 11 |
| `d4p-exit` | The founder, at the exit | read by `--env production` | 12 |

## Open founder questions

K-D2–K-D9 (2026-10-07 16:51 ICT, K-D2 changed 16:59 ICT to cluster B)
are recorded in `d4p-preview-decisions`
([A1.14](./approved-program.md#amendment-a114),
[A1.15](./approved-program.md#amendment-a115)).
Resize preview to cluster A before the D4-P exit failover drill.
#3042 decisions 2, 4 and 5, and #3046, stay not decided. The private
evidence bucket (#3048) must exist before the preview backup.

1. **The preview seeding archive (K-D9 Q1, decided).** #3014 owns
   `mongo-backup-preview`, with the production backup script and a
   preview-only bucket, as the checklist's plan describes.
2. **The disposition register on preview (K-D9 Q2, decided).** On the
   synthetic preview data of the provenance decision only, run with
   `--register-status any` and ledger it; production keeps `signed`.
3. **`bridge_rw`'s grants (K-D8, decided).** Use the generated grants in
   `packages/db/roles/roles.sql` (#3026); do not hand-write a parallel list.
   For preview, the founder owns the schemas and applies `sync-schema.sql`,
   then `control-schema.sql`, then `roles.sql` (section 6). After the seeding
   load, re-apply `roles.sql` so those existence-guarded grants attach to the
   typed tables (section 5).
   Keep `backup_ro` as the one-group design and
   the `bridge_cdc` delta as the #3015 docs state.
4. **The empty-oplog fallback (K-D9 Q4, decided).** Run the load's verify
   straight after the load, before `init`, while the target equals the
   archive, and hold only the checks after the stream opens with
   `status --wait-past`; and add a loader flag that defers the post-load
   uniques until that wait returns (#3022).
5. **The drill's hold and the streak.** The compare's typed check after a
   flip is not designed, and the plan sets no hold for a drill. Recommended:
   hold the drill's flip for at least one day with 0 lost and 0 stray writes,
   then roll back, all before the 7-night streak starts, so no counting night
   has a flipped group.
6. **The drill's group.** Recommended: one W1 market-config collection, the
   first real wave, with no money path.
7. **The proposed step ids (K-D9 Q7, decided).** Approve
   `d4p-preimage-storage`, `d4p-failover-rehearsal` and `d4p-flip-drill`.
8. **Coverage sources.** The throwaway workload's report counts its own
   change stream, not mongo-preview `test` or the bridge. Do not use it as
   proof of preview application journeys. If a later reviewed writer produces
   both workload and bridge evidence for the same writes, retain only one
   source so no write counts twice.
9. **Gating the rest of the scope** (#3179). Recommended: keep the tracker's
   preview profile as it is and require the scope entries in the `d4p-exit`
   entry, as section 12 does.
