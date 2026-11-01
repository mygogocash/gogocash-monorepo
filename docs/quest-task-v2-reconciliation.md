# Quest task-v2 event reconciliation

Use this command when task-v2 source transitions exist but their outbox rows
were missed, base referral rows are marked for repair, or provider-verified
conversion quarantine needs an authoritative retry.

Prerequisites:

- `QUEST_TASK_V2_ENABLED=true`
- `MONGO_URI` points to the intended replica set or mongos
- Node.js 26 or newer (the API package engine requirement)
- run against one environment at a time; confirm dev/staging/production before
  proceeding

## Rollout status (2026-07-18)

`QUEST_TASK_V2_ENABLED=true` on Railway dev and staging since 2026-07-18;
production is NOT yet enabled. Dev and staging Mongo are authenticated
single-node replica sets (rs0; mongo 8.0.4 dev / 8.3.4 staging) and
transactions commit.

The provider-identity index migration below was executed on both envs:
`conversions.conversion_id_1` (legacy `unique: true`) was dropped and recreated
non-unique; identity uniqueness is now enforced by the composite unique index
`uniq_conversion_provider_identity` on
(source, provider_account, provider_conversion_id), partial-filtered to string
identity fields. The staging pre-check found 0 duplicate identity groups across
2907 string-identity conversions (all `source=involve`). All 18
`QUEST_TASK_V2_REQUIRED_INDEXES` of that date plus the canonical fence doc
`quest_source_config_fence` (fence_key `task-v2-source-config-v1`, revision 0)
were in place on both envs. #2772 (2026-09-19) added a 19th,
`quest_task_progress.quest_progress_scope_lookup`; an env migrated before it
needs the migration re-run, and `assertReady()` returns 503 on every sign-up
and conversion ingest until that index exists. Legacy quest backfill and
membership reconciliation were no-ops at rollout time (0 quests, 0
memberships, 0 membership tiers, 0 legacy reward manifests/resolution
commands/social rewards on both envs).

Exact-once acceptance passed 7/7 on both dev and staging on 2026-07-18:
friend_referral (account_created) credited the referrer 100 pts; spend_target
(THB) credited the buyer 200 pts; brand_purchase completed=true with 0 pts
(progress-only by design); replaying the same conversion `source_event_id`
credited zero additional points. GitHub issue #353 was closed 2026-07-18 with
acceptance evidence.

## Required provider-identity index migration

Before enabling task-v2 for the first time in an environment (as of 2026-07-18
this applies only to production — dev and staging have already completed this
migration and run with `QUEST_TASK_V2_ENABLED=true`), keep
`QUEST_TASK_V2_ENABLED=false`, pause conversion writers, and inspect the target
database:

```sh
npm run migrate:conversion-provider-identity -w gogocash-api
```

The dry run is read-only. Besides legacy rows (`needs_backfill`), canonical
provider-identity collisions (`duplicate_identities`) and whether the old raw
`conversion_id` uniqueness is still present (`legacy_unique_index_present`), it
runs the same preflight apply runs and reports:

- `topology` (`ready`, `set_name`, `logical_session_timeout_minutes`): ready
  only for a replica set with logical sessions (a mongos is refused here);
- `unique_index_duplicates`: duplicate key groups (up to 25 per index) that
  would fail a missing unique index, such as `points.uniq_point_idempotency_key`;
- `index_spec_conflicts` / `index_key_conflicts`: a same-name index with
  another spec, or the same key under another name;
- `blockers` (one message per problem, including a malformed fence) and
  `ready_to_apply`;
- `missing_task_v2_indexes`, `task_v2_indexes_ready`, `canonical_fence_ready`
  and `migration_complete`.

The preflight fields describe the database as it was when the run started. The
command exits 0 only when `ready_to_apply` and `migration_complete` are both
true, so a dry run exits 1 while blockers remain and also while there is still
work to apply; read `blockers` to tell the two apart. Resolve every blocker,
then apply with the exact database name printed by the dry run:

```sh
npm run migrate:conversion-provider-identity -w gogocash-api -- --apply --confirm-database=<database>
```

Apply refuses while `QUEST_TASK_V2_ENABLED` is `true` (trimmed, any case) in
the shell it runs from, or without the matching `--confirm-database`. It then
runs the same preflight and refuses before any write while a blocker exists; that
refusal prints the blockers and exits 1 without a JSON report. The controlled
order is: backfill `source/provider_account/provider_conversion_id`, create the
compound unique provider index (replacing a same-name one that fails the
contract), drop the old raw-id unique index, recreate `conversion_id` as a
non-unique lookup index, create every task-v2
transition/outbox/ingestion/progress/contribution/state/Point identity index,
and seed the deterministic source/config fence. The Conversion schema disables
automatic index creation so application bootstrap cannot race the provider
identity swap. Task-v2 readiness re-verifies the exact index names, keys,
uniqueness, and partial filters before source mutations, reusing a verified
result for at most 30 s per process (a failed check is never reused). Resume writers
only after the apply report shows `provider_index_ready: true`,
`legacy_unique_index_present: false`, `task_v2_indexes_ready: true`,
`canonical_fence_ready: true` and `migration_complete: true` (exit 0).

The apply is not atomic. From the first task-v2 index until the fence exists,
`durableJournalRequired()` returns 503 for every sign-up and conversion ingest,
even with the flag off, so keep the whole apply inside the window. If it dies
partway, fix forward: correct the cause and re-run apply, which is idempotent
and resumes. Do not insert the fence by hand.

### Emergency back-out of a partial apply

Only if this exact procedure was rehearsed on a restore of the same backup,
and only while the fence is still absent and writers are still paused:

1. Drop every index `durableJournalRequired()` counts as a task-v2 artifact:
   any index on a contract collection with a contract index's name or key,
   including `conversions.uniq_conversion_provider_identity`. Leave the two
   allowed baselines in place: `conversions.conversion_id_1` and a
   contract-matching `points.uniq_point_idempotency_key`.
2. Prove `conversion_id` has no duplicates. This must return nothing:

   ```javascript
   db.conversions.aggregate(
     [
       { $group: { _id: "$conversion_id", n: { $sum: 1 } } },
       { $match: { n: { $gt: 1 } } },
       { $limit: 25 },
     ],
     { allowDiskUse: true },
   )
   ```

3. Make `conversion_id_1` UNIQUE again: drop the non-unique one and run
   `db.conversions.createIndex({ conversion_id: 1 }, { name: "conversion_id_1", unique: true })`.
4. Re-run the dry run (it exits 1): expect `legacy_unique_index_present: true`
   and `canonical_fence_ready: false`. Then resume writers and confirm a
   sign-up succeeds.

Step 3 is not optional. Without the fence, conversion ingest takes the legacy
path, which upserts Involve rows by `conversion_id`
(`conversion-lifecycle.service.ts`) and relies on the unique index to turn a
racing postback and pull into one row. Left non-unique, both can insert, giving
two paying conversions. The backfilled provider fields can stay.

### Known failure mode

A same-name index with a different spec cannot be created over. It does not
no-op: it would abort apply partway, after conversions changed and before the
fence. The preflight now reports it in `index_spec_conflicts`, and apply
refuses before any write. Once the fence exists, a required index that is
missing or drifted (for example an env migrated before #2772) makes
`QuestTaskTransactionService.assertReady()` throw `Quest task-v2 identity index
preflight failed (<names>)`: sign-ups and conversion ingest return 503, and
with the flag on the outbox consumer throws before leasing a row, so rows sit
at `status: pending` with `attempts: 0`. Nest's `Scheduler` logger records the
error on every tick. If pending counts do not drain and attempts stay at 0,
re-run the index migration dry run and check the report before investigating
anything else. Related payload contract: `affiliate_conversion` outbox payloads
must carry top-level `source` / `provider_account` / `provider_conversion_id` /
`occurred_at` (not only nested under `payload.current`), otherwise
`canonicalConversionIdentity` throws "Conversion provider identity is
missing."

## Event repair

From `apps/api`:

```sh
node -r ./scripts/register-swc-runtime.cjs scripts/reconcile-quest-task-events.ts --limit=500 --quarantine-limit=100
```

The command is idempotent. It immediately requeues bounded `retryable` outbox
rows, creates only missing deterministic outbox rows,
marks base-referral repair on recovered account events when the unchanged +50
row is absent, and asks the authoritative lifecycle to resolve only quarantine
rows that a provider pull has populated with both `authoritative_payload` and
`authoritative_verified_at`. It never promotes the original non-authoritative
postback payload. The normal outbox consumer then performs progress and Point
effects transactionally. It does not expose an arbitrary award command.
With `CASHBACK_LOCK_ENABLED=1`, a resolution that applies or replays the
verified payload also locks the order's member cashback when the order is now
Confirmed (#3106, logged with `stage=after_reconciliation`; see
`knowledge/delivery/kill-switches.md`).

The outbox repair in this command scans every transition from the start. The
60 s scheduled reconciliation does not: one process at a time holds a lease on
`quest_reconciliation_cursors` (`_id: quest-task-v2:outbox-reconciliation:v1`),
reads up to 10 pages of 100 transitions per source after the stored
`account_high_water_id` / `conversion_high_water_id`, skips transitions younger
than 2 minutes, and advances the stored ids page by page. Transition rows are
immutable, so a scanned row is never rescanned. A first tick on a database
with no cursor starts from the oldest transition and works through the backlog
over later ticks. Run this command when you need an immediate full scan, for
example after a backfill.

Verify after each run:

```javascript
db.quest_outbox.countDocuments({ status: "retryable" })
db.quest_outbox.countDocuments({ status: "pending" })
db.quest_conversion_quarantine.countDocuments({ status: "pending" })
db.quest_event_ingestions.countDocuments({ status: "retryable" })
```

Re-run the command after correcting a transient provider, FX, or topology
failure. Do not delete source transitions, outbox rows, progress rows, or Point
rows as rollback, and preserve the immutable evidence for diagnosis. Disabling
`QUEST_TASK_V2_ENABLED` stops evaluation (the outbox consumer and reconciler
no-op on their next tick) but not journaling: once the fence exists, sign-ups
and conversions keep writing transitions and `pending` outbox rows, which drain
when the flag returns. While it is off, task-v2 revision publication and admin
edits of task_v2 quest config return 503, and GoGoPass enrollment stays paused. On a migrated database do not drop task-v2 indexes or
the fence (either leaves sign-ups and conversion ingest on 503), and do NOT
restore the legacy unique `conversion_id_1` index — `assertReady()` rejects it,
and identity uniqueness is enforced by the composite unique index
`uniq_conversion_provider_identity` on
(source, provider_account, provider_conversion_id). The rehearsed back-out of a
partial apply above is the only exception.
