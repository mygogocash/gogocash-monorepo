# Cutover runbook: the timed freeze, switch and abort

The timed cutover of [plan §9.4](./zero-loss-plan.md#94-timed-cutover-runbook)
(#3011): the date rules, the timeline from T-7 d to the morning after, the
abort-by time, the point of no return, the rollback and the rehearsals that
prove them. Route B (one-shot) and Route A (per wave) are written as two
variants, because the route is [decision 8](./zero-loss-plan.md#decision-8)
and it is still open. The [D4 runbook](./d4-production-runbook.md) covers
seeding and the stream; this runbook starts after its exit.

**Status:** skeleton draft. Nothing in it has been executed or rehearsed, and
several commands it names are not built yet (next section). #3011 RB2 replaces
each placeholder with the shipped command and imports that tool's step id.

**Who runs what.** The agent never touches production
([plan §15](./zero-loss-plan.md#15-what-i-will-not-do-without-your-explicit-go)).
Every production action below is a Founder or Gate-2 step and is ledgered
([plan §2.2](./zero-loss-plan.md#22-migration-ledger)); each row names its
executor. Automation means a named private Railway service (`compare`,
`sync-bridge`) running only what its ledgered step allows
([plan §2.3](./zero-loss-plan.md#23-where-things-run-control-surfaces)). A
stage charter can pre-approve the window's step digests (plan §2.2,
batching), so the founder is not asked step by step against the clock. An
`ops-run` apply whose recomputed digest differs from the approved one still
refuses (exit 3).

**Target ([Amendment A1](./approved-program.md#amendment-a1)).** PlanetScale
Postgres 18, `gogocash-prod`, an HA cluster of one primary and two replicas in
AWS Singapore, reached through Hyperdrive. Neon is only the fallback. Where
the plan names the old vendor, read it through erratum 10 of the
[plan errata](./zero-loss-plan.md#errata-2026-10-01): the T-60 verify is a
point-in-time restore rather than a branch at an LSN, and the date rule
follows the PlanetScale update policy rather than a maintenance window.

## What is not built or proven yet

Each row stays open until its slice merges or its spike, gate or rehearsal
records a result. Documentation is not a measurement.

| Piece                                                                                                                      | Where this runbook uses it                         | Status                                                                                                                                                                                                                                 |
| -------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The Mongo fence and unfence steps in `ops-run` (G6 `revokePrivilegesFromRole` and the re-grant, each checked by a canary)  | T+10, the abort path, rollback step 6, Route A T+0 | Not built (#3042 S6). The production G6 identities come first (#3015)                                                                                                                                                                  |
| The Nest driver write fence (`LEGACY_WRITE_FENCE`, `LEGACY_WRITE_FENCE_MODE`) and the four W1 boot-writer gates            | T-7 d (report), T+0 (enforce), the abort path      | Built, off by default. The interceptor, the boot check and the gates are in the code, and their opt-in real-Mongo proofs run only against a loopback replica set. Not proven: the 7-day report run on preview, and the fenced-clone boot drill on preview with the G6 role fence (Gate 2)|
| The lag-0 barrier wait                                                                                                     | T-60, T+15, the switch                             | Built: `sync-bridge wait-barrier` (`apps/sync-bridge/src/flip/wait-command.ts`); `waitForBarrier` is the library (#3247)                                                                                                                |
| The flip planner (the §8.1 order, digest-gated)                                                                            | T+45, the Route A switch                           | Built: `apps/sync-bridge/bin/flip.ts flip` (#3389) drives the planner (#3280). Dry-run is the default; `--apply` needs `--confirm-plan-digest`. Where flips run, and their privileged Postgres credential (`SYNC_BRIDGE_FLIP_PG_URL`), is a founder decision (#3016 FD-EXEC) |
| The reverse-mirror consumer, `reverse-run`                                                                                 | T+50, the rollback                                 | Built: `node bin/sync-bridge.ts reverse-run` (#3282)                                                                                                                                                                                   |
| The rollback planner (the §8 rollback steps 1–9)                                                                           | Section 12                                         | Built: `apps/sync-bridge/bin/flip.ts rollback` (#3389) drives the planner (#3280). Dry-run is the default; `--apply` needs `--confirm-plan-digest`                                                                                      |
| The T-15 precheck                                                                                                          | T-15                                               | Built: `npm run cutover:precheck -w gogocash-api` (#3267). Hold canary SKIPPED until `INBOUND_HOLD_ENABLED=1`                                                                                                                           |
| The delta verify since the T-60 barrier                                                                                    | T+15–45                                            | Library merged (`apps/migration-compare/src/delta/run-delta.ts`, #3272). Mongo adapter / cutover CLI still open                                                                                                                         |
| Every-user parity ([plan §9.5](./zero-loss-plan.md#95-per-user-parity-oracle-and-shadow-reads))                            | T-7 d, T+15–45                                     | Mongo driver: `npm run parity:all-users -w gogocash-api` (#3248). Postgres side: `npm run parity:all-users -w @gogocash/migration-compare` (#3011 PAR2; decision 17 keeps `pg` out of apps/api). Shadow reads OFF unless `DB_SHADOW=postgres` |
| The inbound hold and its drain                                                                                             | T+0 to T+75, the abort path                        | Built OFF by default: `INBOUND_HOLD_ENABLED=1` plus `INBOUND_HOLD_KEY_FILE` (#3011 X5, decision 14). Drain through the hold service until held = ingested                                                                              |
| The maintenance edge rule and the hold on every ingress                                                                    | T+0 to T+50                                        | Founder configuration after X5 (#3011 FD-EDGE)                                                                                                                                                                                         |
| The maintenance crawl (every customer GET answers 2xx or the maintenance status)                                           | Rehearsals                                         | Built: `npm run audit:maintenance-crawl -w gogocash-api`                                                                                                                                                                               |
| The PlanetScale point-in-time provider of the compare                                                                      | T-60                                               | An interface only. The compare CLI refuses it until spikes S4 and S5, the [G3 checklist](./g3-checklist.md) and [decision 11](./zero-loss-plan.md#decision-11)                                                                         |
| The Route B data layer behind `DB_BACKEND=mongo\|postgres`                                                                 | T+50                                               | Not built ([plan §9](./zero-loss-plan.md#9-route-b-one-shot-cutover-keep-nestjs-re-opens-the-approved-fixed-decision-to-rewrite-onto-workers)). Nothing reads `DB_BACKEND` yet, so the boot line prints `postgres` as `mongo(invalid)` |
| The erasure ledger replay (I9)                                                                                             | Rollback step 9                                    | Built (#3390 / #3398): `sync-bridge erasure-replay` (`apps/sync-bridge/bin/erasure-replay.ts`, `runErasureReplay`). Dry-run is the default; `--apply` needs `--confirm-plan-digest`. Nest writes Mongo `erasure_ledger` on anonymize; dual-store scan PASS when `erased_subjects_present=0`. Preview drill: [reseed-runbook.md § I9](./reseed-runbook.md#i9-erasure-replay-drill-preview-restore) |
| Railway: `railway down` removes the live deployment, and the deployment list then shows it as `REMOVED`                    | T+0                                                | UNVERIFIED. Read `railway down --help`; prove it in a rehearsal                                                                                                                                                                        |
| Railway: whether a variable change on a service with no deployment starts one, and how to stage a change without deploying | T+0 to T+50, the abort path                        | UNVERIFIED. On a running service a variable change redeploys it (`apps/api/src/common/maintenance-mode.ts`)                                                                                                                            |
| Railway: redeploying a recorded deployment id after `railway down`, and whether it takes the service's current variables   | The abort path                                     | UNVERIFIED; prove it in a rehearsal. Railway's deployment-actions docs say a Rollback restores the variables with the image, so the abort redeploys only the T+0 ids (section 6), whose variables are the T+0 set either way           |
| The split withdrawal switches and the closed-test mode in the generated `t0_settings`                                      | T+0, the abort path, section 10                    | Not generated: `t0_settings` sets only `WITHDRAWALS_ENABLED`, so section 6 adds the rest by hand. Follow-up for the freeze manifest generator, `apps/api/src/audit/freeze-manifest.ts`                                                 |
| PlanetScale: the restore time and granularity of a point-in-time restore                                                   | T-60                                               | UNVERIFIED, spike S4                                                                                                                                                                                                                   |
| PlanetScale: how updates are applied to the production database                                                            | The date rules                                     | UNVERIFIED until the G3 checklist (#3024) records it. Maintenance windows are currently disabled for Postgres (A1)                                                                                                                     |
| PlanetScale: the error window of a primary failover or a resize                                                            | The whole window                                   | UNVERIFIED, spike S2                                                                                                                                                                                                                   |

## Ledger steps

Every entry follows [the ledger](./ledger/README.md): a file in
`docs/migration/ledger/entries/` copied from the template, checked by
`node scripts/check-migration-ledger.mjs`, with the founder's detached
signature. Entries hold step ids, counts, digests, run ids and deployment ids,
never hostnames, connection strings, document values or document ids.

- `environment` is `production` for every step except the rehearsals (open
  question 3).
- Add `applied_at` (UTC, ISO 8601, ending in `Z`) to every entry, and
  `scope`: `all` for Route B, `w1` to `w7` for a Route A wave.
- `cutover-deployment-ids` adds `api_deployment_id` and
  `worker_deployment_id`; `cutover-services-down` adds
  `api_t0_deployment_id` and `worker_t0_deployment_id`. A rehearsal entry
  adds `rehearsal: 1` or `rehearsal: 2`.
- Decision D5 (detached SSH signatures) was waived 2026-10-06 11:38 ICT
  ("skip signature and merge"). An entry counts when the founder merges the
  PR that contains it. That is the approval for every step here.
- `scripts/migration/test/cutover-runbook.test.mjs` pins this table. #3011 RB2
  moves each id to the tool that writes its entry.

| Step id                      | Route | When                                    | Executor                       | What the entry records                                                                                                                                                                                       |
| ---------------------------- | ----- | --------------------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `cutover-go`                 | Both  | T-7 d                                   | Founder (signed)               | The preconditions of section 1 with their evidence ids, and the window checked against the date rules of section 2                                                                                           |
| `cutover-t60-verify`         | Both  | T-60 min                                | Automation (`compare`)         | The run id, the expected checkpoint seq, the restore verdict and the suite verdict                                                                                                                           |
| `cutover-deployment-ids`     | B     | T-15 min                                | Founder (signed)               | The api and worker deployment ids live before the window                                                                                                                                                     |
| `cutover-precheck`           | B     | T-15 min                                | Founder (read-only run)        | The precheck's counts and verdict per check                                                                                                                                                                  |
| `cutover-services-down`      | B     | T+0                                     | Founder (Gate 2)               | Hold on, edge rule on, the T-0 settings with each variable's pre-window state and the boot-line verdicts, the T+0 deployment ids the abort path redeploys, then the worker and the api `REMOVED`, with times |
| `cutover-mongo-fence`        | Both  | T+10 (Route A: T+0)                     | Founder via `ops-run` (Gate 2) | The revoked privileges as a plan digest, and the canary result per principal                                                                                                                                 |
| `sync-barrier`               | Both  | T-60 min and T+15 (Route A: the window) | Founder via `ops-run` (Gate 2) | The step `ops-run` already drafts: the barrier insert. The lag-0 wait's verdict joins it                                                                                                                     |
| `cutover-delta-verify`       | Both  | T+15–45                                 | Automation                     | The run id and the verdict, value-free                                                                                                                                                                       |
| `cutover-parity`             | Both  | T+15–45                                 | Automation                     | The run id, the snapshot points and the verdict, members as HMAC ids only                                                                                                                                    |
| `cutover-abort`              | Both  | By T+45, only if taken                  | Founder (Gate 2)               | The reason code and the time of each abort step                                                                                                                                                              |
| `cutover-switch`             | Both  | T+45                                    | Founder (Gate 2)               | `T_switch`, the flipped scope, the preflight verdict and the fence canary                                                                                                                                    |
| `cutover-postgres-deploy`    | B     | T+50                                    | Founder (Gate 2)               | The new api deployment id, its boot line verdict and the consumer start: the point of no return                                                                                                              |
| `cutover-smoke`              | B     | T+60                                    | Founder (signed)               | The smoke results on the tagged synthetic account                                                                                                                                                            |
| `cutover-reopen`             | B     | T+75                                    | Founder (Gate 2)               | Maintenance off, held = ingested counts, and the time each switch came back on                                                                                                                               |
| `wave-driver-fence-report`   | A     | T-7 d                                   | Founder (Gate 2)               | The report-mode deploy and, after 7 days, the count of read paths that write                                                                                                                                 |
| `wave-driver-fence-enforce`  | A     | T+0                                     | Founder (Gate 2)               | The enforce-mode deploy                                                                                                                                                                                      |
| `wave-soak-exit`             | A     | 14 or 30 days after T+0                 | Founder (signed)               | The soak result, including 0 unmatched flipped-path events for a field-group flip                                                                                                                            |
| `cutover-rollback`           | Both  | Within 30 days, only if run             | Founder (Gate 2)               | `T_rb`, each rollback step's verdict and the forward restart or re-seed                                                                                                                                      |
| `cutover-rehearsal-forward`  | Both  | Before `cutover-go`, twice              | Founder (signed)               | The run ids and each step's clock time against the abort-by time and the point of no return                                                                                                                  |
| `cutover-rehearsal-rollback` | Both  | Before `cutover-go`, twice              | Founder (signed)               | The run ids, each rollback step's time, and the reverse kill-and-resume result                                                                                                                               |

## 1. Preconditions

Both routes, each met and ledgered before `cutover-go`:

1. **The D4 exit** (#3012): `node scripts/migration/d4-exit-status.mjs --env production`
   reports every criterion met.
2. **The reverse mirror tested**: the #3016 done-when, the
   [§14.2-B](./zero-loss-plan.md#142-conformance-and-chaos) reverse-mirror
   cases.
3. **§9.5 green for 14 days**: every-user parity across both stores, and
   shadow reads with 0 diffs outside the signed per-op list.
4. **The rehearsals passed** (section 13).
5. **G6, G8 and G4.** G6 in production (#3015), so the fence can tell the
   principals apart. G8 (#3010, decision 13), a second on-call human who has
   run the rollback runbook. G4, a scheduled restore-drill PASS no older than
   7 days, without which `ops-run --apply` refuses.
6. **The database ready.** The production database at its P0-sized SKU since
   T-30 d (A1, decision 7 as amended), and the PlanetScale update policy
   recorded in the G3 checklist (#3024).
7. **The maintenance OTA adopted.** The OTA published to `production` and
   `production-closed` on runtime 1.0.10, with the #3043 adoption threshold
   reached before the maintenance guard (#3040) is switched on in production
   ([maintenance contract](./maintenance-contract.md)).
8. **The decisions**: 8 (route), [14](./zero-loss-plan.md#decision-14) (hold
   storage) and [15](./zero-loss-plan.md#decision-15) (comms and make-good),
   and where flips and rollbacks run with their privileged Postgres
   credential (#3016 FD-EXEC).
9. **The G5 horizon in force**: 72 h of oplog and 259200 s of pre-images. A
   rollback restarts forward CDC at `T_rb` only inside both windows
   (section 12).
10. **The ledger signing key registered.**

Route B also needs its data layer, the hold (X5) and the maintenance edge rule
(FD-EDGE) built and rehearsed. A Route A wave also needs its
[wave exit criteria](./approved-program.md#waves): golden 100%, shadow reads
at 99.5% or more with 0 unexplained diffs in the last 1,000, and 7 days of the
driver fence in report mode.

## 2. Choosing the date

The founder fixes the window in `cutover-go` and checks it against each rule.
Every rule holds for the whole window: from T-60 to T+75 for Route B, and from
T-60 to the end of the switch for a Route A wave.

- **PlanetScale update policy.** No PlanetScale update is applied or scheduled
  on the production database during the window. Amendment A1: PlanetScale has
  currently disabled maintenance windows for Postgres and image updates are
  optional, so cutover dates avoid any update the operator schedules. How
  updates are applied to our databases is UNVERIFIED until the G3 checklist
  (#3024) records it. Until then this rule cannot be checked, and
  `cutover-go` cannot be signed.
- **Quest grace and month-end.** The window is 24 h or more from the end of
  any quest grace period, and 24 h or more from month-end, on either side.
  Check month-end on both the UTC and the Bangkok (UTC+7) calendar.
- **Withdrawals.** No pending withdrawal is past its SLA date, checked
  read-only and value-free at T-7 d and again at T-24 h. No command counts it
  yet (open question 6).
- **The slot.** A W7 window runs in the approved slot, 19:00–20:30 UTC
  (02:00–03:30 Bangkok, [W7 freeze](./approved-program.md#w7-freeze)). The
  plan sets no slot for Route B (open question 5).

## 3. The T-60 full verify

Both routes. Plan §8 step 2 and the §9.4 T-60 row run the full §6 suite on a
"barrier-consistent branch". Under A1 (erratum 10, spike S4) that is a
point-in-time restore of the production database to a point after the group
that applied a barrier, and the restore has to finish inside the window.

1. **Write the barrier** early enough that the restore can start at T-60,
   allowing for the lag-0 wait and the 5-minute rule below:
   `ops-run sync-barrier --apply`, Founder via `ops-run`, Gate 2
   ([the sync barrier](../../apps/ops-run/README.md#the-sync-barrier)). It
   prints `barrier_id` and `operation_time`. Ledger `sync-barrier`.
2. **Wait for lag 0**: `sync-bridge wait-barrier --id <barrier_id>
   --operation-time 'Timestamp(<t>, <i>)' --timeout <seconds> --database
   <name>` (from `SYNC_BRIDGE_PG_URL` only; the id is never printed). The
   barrier is applied and the checkpoint is at or past its clusterTime
   ([the lag-0 barrier wait](../../apps/sync-bridge/README.md#the-lag-0-barrier-wait)).
   Record the `sync.checkpoint_history` seq of
   the group that applied it as the expected seq.
3. **Wait until the restore point is at least 5 minutes old.** A
   point-in-time restore cannot target the last 5 minutes (A1). The restore
   point comes after the commit of the group that applied the barrier, which
   trails the barrier's write by the bridge lag, so time the 5 minutes from
   that group's commit, not from the barrier's write.
4. **Restore** to a point after that group and before the next one, chosen
   from `sync.checkpoint_history` the way the nightly compare chooses its
   point ([migration-compare](../../apps/migration-compare/README.md)). Refuse
   unless the restored `max(seq)` equals the expected seq, so a wrong restore
   point stops the verify instead of producing false diffs. If open question 2
   is answered as recommended, the restore point is the one the archive's T0
   selects instead, and the expected seq is that group's seq rather than the
   barrier group's; the 5-minute wait then runs from that group's commit. Set
   the `verify_ro` password on the restored branch, because a restore resets
   role passwords.
5. **Run the full suite**
   ([plan §6](./zero-loss-plan.md#6-stage-d3-full-backfill-rehearsals--2--3-ew-repeatable)
   step 3: I1, I2, I3, I6, I7, orphans, the anomaly reconciliation and frozen
   counts) between the restore and Mongo's state at the same point. How
   Mongo's side is read is open question 2.
6. **Delete the restored branch** the same day
   ([data inventory](./data-inventory.md), note 8).

**Timing.** Spike S4's exit is that the restore time fits the T-60 verify, to
a barrier at least 5 minutes old (erratum 10). This runbook applies the limit
to the restore point, the stricter reading, since every restore point must be
at least 5 minutes old. Until S4 runs, whether the T-60 slot is long enough is
UNVERIFIED.

**Go rule.** The verify's PASS is required before T+0. A FAIL, or a verify
still running at T-15, is a no-go: the window is postponed with nothing
stopped. Ledger `cutover-t60-verify` (Automation, the `compare` service).

The delta verify in the window compares every key changed after this
barrier, so the barrier's clusterTime is the T-60 point for the rest of the
window.

## 4. Route B: the one-shot timeline

| Time     | Step                                                                                                                                                                                                                                  | Executor                                                                                  | Ledger step                                               |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| T-7 d    | The preconditions met (section 1) and the window checked (section 2): the D4 exit, the reverse mirror tested, §9.5 green for 14 days                                                                                                  | Founder (signed)                                                                          | `cutover-go`                                              |
| T-24 h   | The TH and EN inbox message and push saying what pauses, the support macro and the app-open popup; LINE redelivery on (decision 15); the second withdrawal SLA check; dry-runs for the window's `ops-run` steps                       | Founder                                                                                   | —                                                         |
| T-60 min | The barrier, then the full verify on a point-in-time restore (section 3)                                                                                                                                                              | Founder via `ops-run` (Gate 2) writes the barrier; Automation (`compare`) runs the verify | `sync-barrier`, `cutover-t60-verify`                      |
| T-15 min | The T-15 settings in effect; the api and worker deployment ids recorded; the precheck: hold canary 200, outboxes drained, leases free, 0 `broadcast` withdrawals, 0 `provider_started` reservations, SSV issuance stopped (section 5) | Founder                                                                                   | `cutover-deployment-ids`, `cutover-precheck`              |
| T+0      | Hold on, then the maintenance edge rule on, then the §9.3 settings and the T+0 deployment ids recorded, then `railway down` on the worker and then the api, each confirmed `REMOVED` (section 6)                                      | Founder (Gate 2)                                                                          | `cutover-services-down`                                   |
| T+10     | G6 fence through `ops-run`; canary writes fail for every principal except `ops_barrier` (`sync_barrier` only) and `bridge_reverse` (flipped collections)                                                                              | Founder via `ops-run` (Gate 2)                                                            | `cutover-mongo-fence`                                     |
| T+15     | `sync_barrier` written; lag 0 means the barrier is applied (section 7)                                                                                                                                                                | Founder via `ops-run` (Gate 2)                                                            | `sync-barrier`                                            |
| T+15–45  | The delta verify since the T-60 barrier, plus §9.5 parity for every user. **Abort by T+45** if either has not passed (section 8)                                                                                                      | Automation runs the verifies; Founder (Gate 2) runs any abort                             | `cutover-delta-verify`, `cutover-parity`, `cutover-abort` |
| T+45     | Record `T_switch`; stop forward apply; triggers on and the outbox empty; flip ownership; grant DML to the app role after the fence canary (section 9)                                                                                 | Founder (Gate 2)                                                                          | `cutover-switch`                                          |
| T+50     | **Point of no return.** Stage `DB_BACKEND=postgres`; deploy the api with maintenance on; the boot line shows `db_backend=postgres maintenance=on`; start the reverse-mirror consumer                                                  | Founder (Gate 2)                                                                          | `cutover-postgres-deploy`                                 |
| T+60     | Smoke tests on a tagged synthetic account only                                                                                                                                                                                        | Founder                                                                                   | `cutover-smoke`                                           |
| T+75     | Maintenance off; drain the hold (FIFO, dedup, held = ingested), then crons, then withdraw requests, then settlements; the worker last (section 10)                                                                                    | Founder (Gate 2)                                                                          | `cutover-reopen`                                          |
| After    | The "service restored" push; make-good through Missing Orders with an extended deadline; the monitors; the 30-day rollback window                                                                                                     | Founder                                                                                   | —                                                         |

## 5. T-15: deployment ids and the precheck

- **The T-15 settings** (`t_minus_15_settings` in the
  [freeze manifest](./freeze-manifest.json)):
  `REWARDED_ADS_PERMIT_ISSUANCE_PAUSED=1` on the api. Permits live 15
  minutes, so issuance stops at least 15 minutes before T+0
  ([plan §9.1](./zero-loss-plan.md#91-inbound-provider-inventory-and-hold));
  SSV redemption of permits already issued keeps working. A variable change
  redeploys the api, so apply it early enough that the boot line confirms the
  pause by T-15.
- **Record the deployment ids** once that redeploy has converged:

  ```sh
  railway deployment list --service gogocash-api --environment production
  railway deployment list --service gogocash-worker --environment production
  ```

  Take the id of each service's live deployment (status `SUCCESS`, or
  `SLEEPING`) and ledger the two in `cutover-deployment-ids` as
  `api_deployment_id` and `worker_deployment_id`: the record of what ran
  before the window. The abort path does not redeploy these. They carry the
  pre-window variables (maintenance off, crons and withdrawals on), and
  Railway's Rollback restores a deployment's variables along with its image.
  The T+0 settings redeploy both services once more on the same build, and
  section 6 records those ids for the abort path.

- **The precheck** (`npm run cutover:precheck -w gogocash-api`, #3267):
  read-only and value-free, through the read-only source facade in the api
  container. Each check is PASS, FAIL or SKIPPED with counts and HMAC ids
  only, and the exit is non-zero on any FAIL:
  - 0 withdrawals in `broadcast`;
  - 0 reservations in `provider_started`;
  - every outbox drained (the outbox collections of the freeze manifest's
    side-effect jobs);
  - every lease free;
  - SSV issuance paused;
  - the hold canary answers 200 when `INBOUND_HOLD_ENABLED=1` (otherwise
    SKIPPED / `HOLD_NOT_BUILT`).

  Ledger `cutover-precheck`.

- **Go or no-go.** T+0 starts only with the T-60 verify PASS, the precheck
  PASS and both ids recorded. Otherwise the window is postponed. Nothing has
  stopped, so unsetting the SSV pause is the only undo.

## 6. T+0: the founder takes the services down

One Gate-2 step, `cutover-services-down`, in this order:

1. **Hold on** for every hold-listed path ([inbound manifest](./inbound-manifest.json),
   [plan §9.1](./zero-loss-plan.md#91-inbound-provider-inventory-and-hold)) on
   every ingress: the production API hostname, the beta API hostname if it
   resolves, and the Railway-provided API domain, which is blocked for the
   window. The PASS for every path is held = ingested.
2. **Maintenance edge rule on.** While no api deployment exists, the edge
   serves the maintenance contract on the Cloudflare hosts: 503 for writes and
   504 for the mint and click-out family, with code `MAINTENANCE`
   ([maintenance contract](./maintenance-contract.md)).
3. **The §9.3 settings** on both services, in one change: `t0_settings` in
   the freeze manifest (`CRON_ENABLED=false`, `WITHDRAWALS_ENABLED=false` and
   the rest)
   ([plan §9.3](./zero-loss-plan.md#93-freeze-manifest-generated)), plus:
   - `WITHDRAWAL_REQUESTS_ENABLED=false` and
     `WITHDRAWAL_SETTLEMENTS_ENABLED=false`. The request and settlement gates
     are each the master switch and their own switch
     (`apps/api/src/withdraw/withdraw-gate.ts`), so with only the master off,
     restoring it would reopen both in one redeploy, and section 10 could not
     bring requests back before settlements;
   - `PRODUCTION_CLOSED_TEST_MODE=false`, if it is `true`. Closed-test mode
     refuses to boot either service unless `WITHDRAWALS_ENABLED` and
     `WITHDRAWAL_REQUESTS_ENABLED` are `true`
     (`assertProductionClosedWithdrawalContainment`, in the boot preflight
     both entry points share);
   - `MAINTENANCE_MODE_ENABLED=1`, so any api deployment started in this
     window, by the abort path or at T+50, boots with the guard on.

   Record the pre-window state of every variable this change sets (its value,
   or unset) in the entry: the reopen and the abort restore exactly those.
   Each service's `scheduler-ownership` boot line must read off for every key
   in `boot_line_all_off`: that is the §9.3 PASS, and it proves the settings
   every later boot in the window starts with.

4. **Record the T+0 deployment ids** once that change has converged and both
   boot lines have passed: each service's new live deployment, as
   `api_t0_deployment_id` and `worker_t0_deployment_id`. Their variables are
   the T+0 set with maintenance on, so the abort path can redeploy them
   whether a redeploy takes the deployment's own variables or the service's
   current ones (section 8). They are recorded before either service goes
   down, so a removed service always has a safe id to come back on.
5. **Take the worker down, then the api.** The worker goes first: it runs the
   schedulers and the side-effect jobs.

   ```sh
   # UNVERIFIED: read `railway down --help` and `railway deployment list --help`
   # first, and prove the flags and the REMOVED status in a rehearsal.
   railway down -s gogocash-worker -e production -y
   railway deployment list --service gogocash-worker --environment production
   railway down -s gogocash-api -e production -y
   railway deployment list --service gogocash-api --environment production
   ```

6. **Confirm `REMOVED`.** Each list shows the latest deployment as `REMOVED`
   and no deployment in `SUCCESS` or `SLEEPING`. Only then is the step PASS.

The entry records each sub-step's time, the pre-window state of each variable,
the boot-line verdicts, the T+0 deployment ids and both `REMOVED`
confirmations, with `dashboard` for the hold and the edge rule.

## 7. T+10 to T+45: fence, barrier and the in-window verify

- **T+10, the fence** (`cutover-mongo-fence`; the `ops-run` step is not built,
  #3042 S6). `revokePrivilegesFromRole` of collection-level insert, update and
  remove, and any granted DDL, on every collection, from every custom role
  except `bridge_reverse`. Exempt: `rate_limit_hits`, OTP, nonce, handoff and
  `sync_barrier`
  ([plan §8](./zero-loss-plan.md#8-route-a-per-domain-flip-the-approved-strangler-default)
  step 1). Canary writes then fail with code 13 for every principal except
  `ops_barrier` and `bridge_reverse`, checked with
  `scripts/migration/g6-negative-probe.mjs` ([G6](./g6-identities.md)).
- **T+15, the barrier** (`sync-barrier`), then the lag-0 wait
  (`sync-bridge wait-barrier`). Once the barrier is applied, every write committed before
  the fence is in Postgres. A halted bridge fails the wait
  (`barrier-halted`) and the switch must not go on over it: unless the halt
  is cleared and the barrier applied before T+45, abort.
- **T+15 to T+45, the in-window verify.** Both checks block:
  - the delta verify (`apps/migration-compare/src/delta/run-delta.ts`,
    #3272; Mongo adapter / cutover CLI still open): only the keys whose
    `raw.docs` clusterTime is after the T-60 barrier, fenced Mongo against
    Postgres, under relation v1, value-free (`cutover-delta-verify`);
  - every-user parity on one snapshot per side (`cutover-parity`): Mongo via
    `npm run parity:all-users -w gogocash-api`, Postgres via
    `npm run parity:all-users -w @gogocash/migration-compare`.

  The budget is the §6 rule `T_etl + T_verify ≤ 1/3 of the freeze window`,
  which for Route B is the 30-minute T+15–45 slot
  ([plan §6](./zero-loss-plan.md#6-stage-d3-full-backfill-rehearsals--2--3-ew-repeatable)
  step 4).

## 8. The abort path (by T+45)

**Abort-by time: T+45.** Until the switch, Mongo is still the system of record
and the app role has written nothing to Postgres, so the abort only undoes the
window. If the in-window verify has not passed by T+45, or any step since T+0
failed, the founder aborts. A failure between T-15 and T+0 is not an abort:
the window is postponed with nothing stopped (section 5). The window is never
stretched past T+45 to let a verify finish. After the switch the abort path no
longer applies: going back is the rollback (section 12).

`cutover-abort` (Founder, Gate 2) records each step's time:

1. **Unfence Mongo**: re-grant the privileges revoked at T+10 (the unfence
   step in `ops-run`, #3042 S6, not built) and check that a canary write
   succeeds for each principal. It comes first because a fenced restart is
   expected to fail boot
   ([plan §9.3](./zero-loss-plan.md#93-freeze-manifest-generated)); the freeze
   manifest lists 10 data-write and 11 index-ddl boot hooks. The §9.4 table
   puts the unfence after the boot line; see open question 1.
2. **Redeploy the api's T+0 deployment id** (`api_t0_deployment_id`,
   section 6 step 4). Its own variables and the service's current ones are
   the same T+0 set with `MAINTENANCE_MODE_ENABLED=1`, so it boots with
   maintenance on and everything off whichever set the redeploy takes. The
   T-15 ids are never redeployed here (section 5). The worker stays down.
3. **Check the boot line**: `maintenance=on`, every `boot_line_all_off` key
   off, and `db_backend=mongo`. If the boot line reads anything else,
   `railway down` the api at once and confirm `REMOVED`, set the service's
   variables back to the T+0 set with maintenance on, and repeat step 2.
4. **Maintenance off**: unset `MAINTENANCE_MODE_ENABLED` on the api (a
   variable change redeploys; the boot line then reads `maintenance=off`) and
   turn the maintenance edge rule off.
5. **Drain the hold** into Mongo: FIFO per provider, deduplicated by capture
   id, through the unchanged handler, until held = ingested (#3011 X5c). Then
   turn the hold off. What happens to calls that arrive during the drain is
   decided with the hold (decision 14).
6. **Crons and withdrawals back on, as in section 10 steps 3 to 5.** Each is
   an api variable change back to the pre-window state `cutover-services-down`
   recorded, checked on the boot line, in this order: crons first; then
   withdraw requests, with `WITHDRAWAL_SETTLEMENTS_ENABLED=false` still set,
   so the boot line reads `withdrawal_requests=on withdrawal_settlements=off`;
   then settlements. Then unset `REWARDED_ADS_PERMIT_ISSUANCE_PAUSED`, bring the
   worker back last (redeploy `worker_t0_deployment_id`, which boots all-off,
   then restore its pre-window variables, which redeploys it), and check that
   both boot lines read their pre-window state.

**From a partial T+0.** Start from the state T+0 left, and skip every step
that undoes something T+0 never did. Nothing is fenced before T+10, so step 1
is skipped. An api that is still running keeps its deployment: skip steps 2
and 3, and steps 4 to 6 restore only what the T+0 change set. A worker that is
still running is restored in step 6 by its pre-window variables alone.

**From a failed switch.** If the switch fails before its one transaction
(section 9, step 5) commits, ownership has not flipped and this abort path
still applies, but forward apply was stopped at switch step 3: restart it for
every group from its checkpoint before step 1, so the writes Mongo takes after
the unfence reach Postgres. Once that transaction has committed, going back is
the rollback (section 12).

The forward bridge keeps running throughout, or runs again from its restart
after a failed switch, and the app role writes nothing to Postgres. Send the
"service restored" message, delete the T-60 restore, and re-plan the window.

## 9. The switch and the point of no return

**Point of no return: the app role's first Postgres write.** It falls at T+50
at the earliest, so treat T+50 as the point of no return. The app role has no
live client until the Postgres-backed api boots at T+50. The first write is
then one of its boot hooks (today's freeze manifest classifies 10 of them as
data-write) or, failing that, the T+60 smoke tests. From then on Postgres
holds writes that reach Mongo only through the reverse mirror, so the only way
back is the rollback (section 12). Between T+45 and T+50 ownership has already
flipped: going back is also the rollback, with an empty outbox, so its drain
step has nothing to send.

**T+45, the switch** (`cutover-switch`, Founder, Gate 2;
`node bin/flip.ts flip` (#3389); dry-run is the default; `--apply` needs
`--confirm-plan-digest`), in the
[§8.1 order](./zero-loss-plan.md#81-reverse-mirror-specification-both-routes-built-in-the-foundation):

1. Lag 0 holds: the T+15 barrier is applied, and the fence has stopped every
   write to the fenced collections since.
2. Record `T_switch` (the forward token and the LSN).
3. Stop forward apply for every group.
4. Check that the triggers are enabled (ALWAYS) and the outbox is empty (the
   preflight, #3016 V6a, merged).
5. In one transaction: flip the `sync.ownership` rows, switch `bridge_rw`'s
   column grants (#3016 V6d, merged) and grant DML to the app role. The grant
   follows the fence canary, which shows the app role is refused before it.

**T+50, the deploy** (`cutover-postgres-deploy`, Founder, Gate 2):

1. Stage `DB_BACKEND=postgres` on the api, with maintenance still on.
2. Deploy the api's Route B build. Its boot line must read
   `db_backend=postgres maintenance=on`.
3. Start the reverse-mirror consumer:
   `node bin/sync-bridge.ts reverse-run` (#3282). From here every Postgres
   write is mirrored back to Mongo.

**T+60, smoke tests** (`cutover-smoke`) on a tagged synthetic account only,
never a member's account.

## 10. Reopening at T+75 and after

`cutover-reopen` (Founder, Gate 2), in this order. Steps 1 and 3 to 5 are api
variable changes (each a redeploy) checked on the boot line, and each restores
the pre-window state `cutover-services-down` recorded:

1. **Maintenance off**: unset `MAINTENANCE_MODE_ENABLED` (the boot line reads
   `maintenance=off db_backend=postgres`) and turn the edge rule off.
2. **Drain the hold**: FIFO per provider, deduplicated, through the unchanged
   handler, until held = ingested.
3. **Crons back on**: `CRON_ENABLED` and every other T+0 setting except
   `WITHDRAWALS_ENABLED`, `WITHDRAWAL_REQUESTS_ENABLED`,
   `WITHDRAWAL_SETTLEMENTS_ENABLED`, `SOLANA_WITHDRAW_ENABLED` and
   `PRODUCTION_CLOSED_TEST_MODE`. The boot line reads `legacy_crons` and the
   other keys at their pre-window state, and still
   `withdrawals=off withdrawal_requests=off withdrawal_settlements=off`.
4. **Withdraw requests back on**: `WITHDRAWALS_ENABLED` and
   `WITHDRAWAL_REQUESTS_ENABLED`, with `WITHDRAWAL_SETTLEMENTS_ENABLED=false`
   still set. The master alone gates nothing else, so the boot line reads
   `withdrawal_requests=on withdrawal_settlements=off` (when requests were on
   before the window).
5. **Settlements back on**: `WITHDRAWAL_SETTLEMENTS_ENABLED`,
   `SOLANA_WITHDRAW_ENABLED` and `PRODUCTION_CLOSED_TEST_MODE`. The boot line
   reads `withdrawal_settlements` at its pre-window state, which is `off` in
   closed-test mode.
6. **The worker last**, on the Route B build with `DB_BACKEND=postgres` and
   its pre-window variables, checked on its own boot line.
7. **SSV issuance resumed**: unset `REWARDED_ADS_PERMIT_ISSUANCE_PAUSED`.

After the window:

- The "service restored" push, and make-good through Missing Orders with an
  extended deadline (decision 15).
- The post-flip invariant monitors
  ([plan §12](./zero-loss-plan.md#12-safety-nets-monitors-decommission)): the
  checks are merged (#3157); `withdrawBalanceSource` (MON2) and the hold's
  `postbacks.received` counter are wired as ports. A scheduled Nest runner
  (MON1) is still open — call `readMoneyInvariants` /
  `readHourlyInvariants` from ops until it lands.
- The stray-write detector: after the cutover, any Mongo write the mirror did
  not produce is a stray write
  ([plan §8.2](./zero-loss-plan.md#82-stray-write-detector)).
- The reverse mirror stays on for the 30-day rollback window (section 12).
- The T-60 restore is deleted the same day.

## 11. Route A: the per-wave variant

Route A flips one wave at a time
([plan §8](./zero-loss-plan.md#8-route-a-per-domain-flip-the-approved-strangler-default)).
Waves are transaction clusters, with money last
([approved waves](./approved-program.md#waves)). There is no `railway down`:
one wave's routes move to Workers and the rest of the api keeps serving. Each
wave uses the controls above: the T-60 verify (section 3), the barrier, the
in-window verify, an abort-by point before the switch, and a point of no
return at the app role's first Postgres write to the wave's tables. Entries
carry `scope: w1` to `w7`.

| When   | Step                                                                                                                                                                                                                                                                                                                                                                                | Executor                                                                                          | Ledger step                                              |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| T-7 d  | The wave's exit evidence and the window checked (section 2); the Nest driver fence goes into report mode on the wave's collections for 7 days, listing every read path that writes                                                                                                                                                                                                  | Founder (signed) for the go; Founder (Gate 2) for the report-mode deploy                          | `cutover-go`, `wave-driver-fence-report`                 |
| T-60   | The barrier, then the full verify on a point-in-time restore (section 3)                                                                                                                                                                                                                                                                                                            | Founder via `ops-run` (Gate 2) writes the barrier; Automation (`compare`) runs the verify         | `sync-barrier`, `cutover-t60-verify`                     |
| T+0    | The freeze: the driver fence enforced, and the G6 Mongo fence on the wave's collections, checked by negative probes. A field-group flip (W4 users identity, W5 offers except `extra_point`) cannot be role-fenced and relies on the [stray-write detector](./zero-loss-plan.md#82-stray-write-detector)                                                                             | Founder (Gate 2) deploys the driver fence; Founder via `ops-run` (Gate 2) applies the Mongo fence | `wave-driver-fence-enforce`, `cutover-mongo-fence`       |
| Window | The barrier and lag 0, then the delta verify since the T-60 barrier and §9.5 parity for the domain                                                                                                                                                                                                                                                                                  | Founder via `ops-run` (Gate 2) writes the barrier; Automation runs the verifies                   | `sync-barrier`, `cutover-delta-verify`, `cutover-parity` |
| Abort  | Before the switch: if a verify has not passed by the wave's abort-by time, re-grant the Mongo privileges with a canary, put the driver fence back in report mode, and stop                                                                                                                                                                                                          | Founder (Gate 2)                                                                                  | `cutover-abort`                                          |
| Switch | One Gate-2 step in the §8.1 order: record `T_switch`; stop forward apply for the wave's groups; triggers on and the outbox empty; flip the ownership rows; switch the routes and the domain's side-effect and R2-deleting jobs; enable its Postgres TTL purges with a canary; deploy; start the consumer. The app role's first write to the wave's tables is the point of no return | Founder (Gate 2)                                                                                  | `cutover-switch`                                         |
| Soak   | 14 days on preview, 30 days in production and for W7. A field-group flip exits only with 0 unmatched flipped-path events over the soak                                                                                                                                                                                                                                              | Founder (signed)                                                                                  | `wave-soak-exit`                                         |

- **Timebox.** W7, the money cluster, flips once, last, in under 30 minutes in
  the approved slot, rehearsed twice on clones
  ([W7 freeze](./approved-program.md#w7-freeze)). It also takes Route B's
  money controls: edge brakes on and `WITHDRAWALS_ENABLED=false` with
  `WITHDRAWAL_REQUESTS_ENABLED=false` and
  `WITHDRAWAL_SETTLEMENTS_ENABLED=false` (section 6), money jobs disabled per
  job, an unconditional postback hold, a per-user reconcile with 0 diffs, and
  the staged unfreeze (postbacks, then crons, then withdraw requests, then
  settlements, each switch restored as in section 10). For the other waves the
  approved wave loop rehearses each reverse runbook at about 15 minutes. Each
  wave's abort-by time comes from its rehearsals and is recorded in its
  `cutover-go`.
- **Budget.** `T_etl + T_verify ≤ 1/3 of the freeze window`, which is 30
  minutes for W7 (plan §6 step 4).
- **What customers see.** What a wave's routes answer while the fence is
  enforced (the maintenance contract or a hold) is set per wave in its
  `cutover-go`. The plan specifies it only for W7.

## 12. Rollback within 30 days

The rollback window is 30 days in production and for W7, and 14 days on
preview ([approved rollback windows](./approved-program.md#s14-rollback-windows)).
Within it, the rollback follows the
[plan §8 rollback steps](./zero-loss-plan.md#8-route-a-per-domain-flip-the-approved-strangler-default),
the inverse of the §8.1 flip order. For Route B, a stop-start back to Mongo
wraps them (below). The executor is `node bin/flip.ts rollback` (#3389),
which drives the #3016 V6c rollback planner; dry-run is the default;
`--apply` needs `--confirm-plan-digest`. See
[reverse-flip-runbook.md](./reverse-flip-runbook.md). Ledger
`cutover-rollback` (Founder, Gate 2), with `T_rb`.

What the steps wait on:

- **Step 6**, unfencing Mongo only after Postgres is fenced (step 1), needs
  the `ops-run` unfence step (#3042 S6), checked by a canary.
- **Step 7** switches the routes, the side-effect jobs and the R2-deleting
  jobs back by the freeze manifest
  ([plan §9.3](./zero-loss-plan.md#93-freeze-manifest-generated)).
- **Step 8** restarts forward CDC at `T_rb` only inside both G5 windows (72 h
  of oplog, 259200 s of pre-images); otherwise it runs the per-group re-seed
  ([plan §7.3](./zero-loss-plan.md#73-resume-failure-and-re-seed),
  [D4 runbook section 12](./d4-production-runbook.md#12-halt-and-re-seed)).
  Never resume a pre-flip token.
- **Step 9** replays the erasure ledger (I9) with
  `sync-bridge erasure-replay` (`bin/erasure-replay.ts` / `runErasureReplay`,
  #3390 / #3398): dry-run is the default; `--apply` needs
  `--confirm-plan-digest`; the dual-store scan must report
  `erased_subjects_present=0` before writes reopen.

**Route B: the stop-start wraps the §8 steps.**
[Plan §9.4](./zero-loss-plan.md#94-timed-cutover-runbook) runs the §8 steps
"then a stop-start back to Mongo". Read that way, §8 step 1 fences Postgres
while the Postgres-backed api still serves, so every customer and inbound
write fails with a permission error instead of the maintenance contract, and
an edge-held affiliate postback or a LINE webhook (unless redelivery is on)
can be lost. This runbook puts the hold, maintenance and `railway down` first,
as at T+0 (open question 7):

1. **Hold on** for every hold-listed path on every ingress (section 6 step 1).
2. **Maintenance on**: the edge rule, then `MAINTENANCE_MODE_ENABLED=1` and
   the T+0 switches of section 6 step 3 on both services in one change,
   recording each variable's state before it, so the Mongo build boots with
   the guard on and everything off.
3. **Take the Postgres-backed worker down, then the api**, each with
   `railway down` and confirmed `REMOVED`.
4. **Fence Postgres**, then the rest of §8 steps 1 to 6: the outbox drained to
   0, `T_rb` recorded and the consumer stopped, the TTL purges off, ownership
   flipped back, and Mongo unfenced with a canary.
5. **Deploy the Mongo build** with `DB_BACKEND=mongo`, maintenance still on:
   §8 step 7, with the routes, side-effect jobs and R2-deleting jobs back on
   Mongo. Its boot line reads `db_backend=mongo maintenance=on` with every
   `boot_line_all_off` key off.
6. **§8 steps 8 and 9** with maintenance still on: forward CDC restarted at
   `T_rb` or the per-group re-seed, then the erasure replay, whose dual-store
   scan must pass before writes reopen (I9).
7. **Reopen** in the section 10 order, restoring the state step 2 recorded,
   with the worker on the Mongo build and `DB_BACKEND=mongo`.

Its exact commands land with V6c and #3011 RB2.

The G8 person must have run this rollback in a rehearsal before the first
production flip.

## 13. Rehearsals

The plan requires 2 forward and 2 rollback runs within the timebox, under
write load, including a reverse-mirror kill-and-resume
([plan §9.4](./zero-loss-plan.md#94-timed-cutover-runbook)). Each run is
founder-approved (#3011 FD-REHEARSE) and never touches the production services
or the production database.

- **Where.** An rs0 clone (the restore-drill machinery with `--replSet` and
  `rs.initiate`), a PlanetScale branch created from a backup (a daily check
  fails on any rehearsal branch older than 7 days, erratum 10), clone
  services, and the hold on a throwaway host.
- **Data.** A production-derived clone only under the §2.3 controls, after G1
  and G2; otherwise the synthetic preview seed
  (`scripts/migration/synthetic-preview-seed.mjs`) at production size (open
  question 3).
- **Load.** A write load across every collection with a writer
  (`scripts/migration/d4p-workload.mjs`) runs from before T-60 to after T+75,
  so the fence, the barrier and the verifies are proven under writes.
- **Forward runs** follow section 4 end to end (section 11 for a wave).
  **Rollback runs** follow a forward run, then section 12 end to end,
  including the forward restart at `T_rb` or the per-group re-seed.
- **Reverse kill-and-resume.** At least one run kills the reverse consumer
  while the outbox holds rows, then resumes it: the outbox drains to 0, no
  reverse write stays unechoed past 60 s, and nothing is written twice.
- **Also proven**: the Railway rows of the first section (`railway down` and
  `REMOVED`, staging variables with no deployment, redeploying a recorded id),
  the T-60 restore time (after spike S4), and the maintenance crawl: every
  customer GET answers 2xx or the maintenance status, never 500
  ([plan §9.2](./zero-loss-plan.md#92-maintenance-mode-build-it-none-exists)).
- **Recorded per run**: the clock time of every step against the abort-by time
  (T+45) and the point of no return (T+50), `T_etl` and `T_verify` against
  1/3 of the window, held = ingested, the boot lines and every verdict. A run
  that misses the abort-by time fails, and the timebox is re-planned rather
  than stretched.
- **Ledger** `cutover-rehearsal-forward` or `cutover-rehearsal-rollback`
  (Founder, signed), with `rehearsal: 1` or `rehearsal: 2` and the run ids.

## Open founder questions

1. **The abort path's order.** The §9.4 table redeploys, checks the boot line
   and then unfences; §9.3 says a fenced restart is expected to fail boot, "so
   the abort path unfences first". This runbook follows §9.3. Recommended:
   unfence first. The services are down, so nothing can write before the
   redeploy, and a rehearsal records whether a fenced boot fails.
2. **Mongo's side of the T-60 verify.** The plan fixes the Postgres side (a
   barrier-consistent restore) but not how Mongo's state at that point is
   read. Recommended: an archive taken after the T-60 barrier is applied,
   compared under the nightly compare's rules at the point its T0 selects,
   plus the §6 checks. The barrier is at or before that T0, so the delta
   verify from the barrier still covers every later key. The archive's time
   then counts against the T-60 slot (spike S4 and the rehearsals).
3. **Rehearsal data and ledger environment.** Recommended: the first forward
   and rollback pair on the synthetic seed at production size, with no G1 or
   G2 dependency and ledger `environment: preview`; the second pair on a
   restored production archive under §2.3 after G1 and G2, with
   `environment: production`.
4. **Rehearsing the abort path.** The plan's protocol has no abort run, yet the
   abort redeploys a removed deployment against the clock. Recommended: one
   extra forward run stopped at T+45 through section 8, on top of the plan's
   four.
5. **The Route B slot.** Recommended: the approved W7 slot, 19:00–20:30 UTC
   (02:00–03:30 Bangkok).
6. **The withdrawal SLA count.** No command counts pending withdrawals past
   their SLA date. Recommended: add it to the T-15 precheck (#3011 PRE) as a
   read-only, value-free count, and run it at T-7 d and T-24 h as well.
7. **The Route B rollback order.** Plan §9.4 runs the §8 rollback steps, then
   a stop-start back to Mongo. Taken literally, Postgres is fenced while the
   Postgres-backed api still serves: writes fail with a permission error, not
   the maintenance contract, and held postbacks and LINE webhooks can be lost.
   Recommended: the stop-start wraps the §8 steps (section 12): the hold,
   maintenance and both services down first, then §8 steps 1 to 6, the Mongo
   deploy as step 7, and the reopening only after steps 8 and 9. A rollback
   rehearsal records the time it takes.
