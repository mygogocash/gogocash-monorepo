# Zero-data-loss plan v3 (reviewed twice): MongoDB (Railway) → Neon Postgres, all three routes (2026-09-30)

> **About this copy.** Plan v3 as reviewed on 2026-09-30, committed by #3048 for the migration
> epic (#3009). Passages naming credentials, hostnames, bucket or project names, the principal
> the services run as, or unremediated exposures were moved to the private risk register and
> replaced with "see the private risk register". References to the held v2 plan say that the
> item belongs to a held follow-up outside this plan. "Approved …", P# and W# references link
> into [the approved program](./approved-program.md), and decision references link to §16.
> The reviewed text is otherwise unchanged: corrections found after the review are in the
> [errata](#errata-2026-10-01) at the end.

**TL;DR**

- **Result:** two adversarial passes rebuilt this plan.
  - The first pass (`wf_beae41d5-2cd`: 6 lenses, 6 skeptics, 94 findings kept) found six ways the first draft could still lose data:
    1. T0 was read from the wrong clock.
    2. A skip rule dropped repeated writes inside one transaction.
    3. "Missing" and "null" collapsed together.
    4. jsonb reordered or rejected BSON.
    5. The role fence couldn't work, because every consumer shares one database principal (see the private risk register).
    6. Erasure flowed one way only.
  - The second pass (`wf_3debee9a-d95`, 40 issues) made the plan executable. Every step now has a named executor and a permitted place to run, and founder continuity is covered.
- **Recommended path:**
  - A shared foundation (D0–D4) with these controls built in:
    - a raw BSON landing zone;
    - an exact nightly compare at a consistent point;
    - a preview-first run;
    - the reverse mirror and stray-write detector.
  - Pre-flip controls: G6 (fenceable identities), G8 (a second on-call human), and the per-user parity oracle.
  - Route A stays the default. The route is decided at the **D3 exit** (§13a).
- **Expected output:** invariants I1–I9 and I5b, machine-checked under one signed equivalence relation. Before any flip: 14 exact nightly compares whose diffs equal exactly the planted canaries, plus full write-path coverage. At every freeze, every user's data bundle is identical on both stores.
- **Main tradeoff:** the foundation is **≈ 29 / 45 ew (5–8 months at 1.3 ew/week)**. That includes the reverse mirror and the infrastructure the review found missing. Route B is **≈ 60 / 90 ew, provisional**. Nothing production-derived is processed before G1 (DPA and notice) and G2 (#2785).
- **Decision needed now:**
  - **[D-0](#d-0)**: keep the existing weekly drill on Depot, adding value-free outputs only.
  - **[Decision 2](#decision-2)**: the AI/MCP scope rule.
  - Everything else is staged in §16. The "Now" list in §13 needs no production data and no new credential.

## What the reviews changed

| Area                 | Before                                   | Now                                                                                                                                                                               | Why (evidence)                                                                                                                                        |
| -------------------- | ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| T0                   | The restored copy's operationTime        | The first and last oplog ts **derived from the archive itself** by an archive reader. A producer sidecar comes later and is optional (§6.1).                                      | The drill restores into a standalone node with no operationTime (`mongo-restore-drill.yml:69-74`). The backup image ships only mongodump and aws-cli. |
| Idempotency          | "Apply only if clusterTime > `_src_ts`"  | One ordered applier: groups by (lsid, txnNumber), folded per document, token committed in the same PG transaction (§7.1)                                                          | Events share clusterTimes. The old rule dropped repeated writes inside one transaction (`quest-task-progress.service.ts:708-716`, 1236-1247).         |
| Missing vs null      | Nullable columns                         | `_null_present` (default: missing), enforced by the encoder plus a trigger. Split tables keep per-group metadata.                                                                 | Sparse indexes include explicit nulls, and payouts depend on `$exists:false` (`withdraw.service.ts:6276, 6455`).                                      |
| Mixed / `_extra`     | jsonb                                    | `json` (EJSON v2) or `bytea` fidelity columns; jsonb only as a derived column                                                                                                     | jsonb loses key order, duplicate keys, U+0000, NaN, ±Inf and BSON types.                                                                              |
| Role fence           | Revoke from every user except the bridge | G6: user-defined collection roles, the shared principal retired, and the stray-write detector for field groups                                                                    | See the private risk register.                                                                                                                        |
| Erasure              | Mongo → PG only                          | Both ways (I5b), no resurrection (I9), a retention budget                                                                                                                         | The notice promises deletion within 90 days of closure (`apps/app/src/legal/privacyNoticeMarkdown.ts`, row 1).                                        |
| Gate zero            | Find the unknown writer                  | Prove the collection is **frozen**, plus a counsel disposition                                                                                                                    | "HISTORICAL / READ-ONLY" (`scripts/selective-sync-beta-db.sh:51-54`)                                                                                  |
| Where jobs run       | Depot or laptops, unclear                | Depot ephemeral jobs with supply-chain controls, or **private Railway services** (`ops-run`, `migration-loader`, `sync-bridge`, `compare`) built from digest-pinned images (§2.3) | Depot can't reach Railway's private Mongo and must hold no production Neon credential. #2785 ran inside builds.                                       |
| Who does what        | "CTO"                                    | Named executors (Founder / Agent / Automation / Counsel), a continuity plan and G8 (§2.0, §2.4)                                                                                   | The CTO is this AI agent, which §15 bars from production.                                                                                             |
| Re-seed after a flip | Whole-branch replace                     | Per-group, in-place staging swap (§7.3)                                                                                                                                           | A branch promote would wipe PG-owned writes.                                                                                                          |
| Verification         | Live nightly hash                        | An exact compare at a consistent point, a **canary manifest** (synthetic namespace only), a coverage-based exit                                                                   | A live compare races writes. Planted diffs must be listed in advance.                                                                                 |
| Route B size         | 30–45 ew                                 | ≈ 60 / 90 ew, provisional; D4 mandatory                                                                                                                                           | About 1,745 model call sites; 65 mocked suites                                                                                                        |

---

## 0. Zero-data-loss invariants

Every stage passes every invariant that applies to it. "Signed" always means an entry in the migration ledger (§2.2).

| #   | Invariant                                                                                                                                                                                                                                                                                                                                   | How it is checked                                                                                                                                                                                                                                                                                                                                                                            |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| I1  | **Completeness.** Every document in every collection of every non-system database, including namespaces the code doesn't know, maps to exactly one row after the signed disposition (§3.1). Snapshot phases allow no exclusions. In the live mirror, a TTL disappearance is valid only when it matches a delete event in `sync.delete_log`. | Per (database, collection), from `listDatabases` + `listCollections` on the restored full dump (skip only `admin`/`config`/`local`): `countDocuments` = `count(*)`. Counts are re-asserted after restore and at the end of census, ETL and verify.                                                                                                                                           |
| I2  | **Field fidelity** under relation v1 (§0.1), after `applyDisposition`.                                                                                                                                                                                                                                                                      | The §0.1 comparator over **raw BSON** (never parsed JS objects) for 100% of documents, stamped with the relation version. With the raw zone: `applyDisposition(archive BSON)` = `raw.docs` byte-exact, and `raw.docs` ≡v1 `toMongo(typed rows)`.                                                                                                                                             |
| I3  | **Money exactness.** Each double is stored as its shortest round-trip decimal and proven bit-exact by D2. −0 is counted in D0; per field it is either kept (`<f>_neg_zero`) or waived by finance. A value that isn't exact at its asset scale is registered, never adjusted.                                                                | Non-promoted doubles from Mongo are compared value by value with PG numerics, then summed per (user, currency as the runtime reads it with missing = THB, field) with one exact-decimal library. Never with `$sum`, `$toDecimal`, float8 `SUM` or `float8::numeric`. `count(sync.money_conversion_anomalies)` = the audit's `not_exact_at_scale`, and 0 values change outside that register. |
| I4  | **No missed writes.** T0 and the stream start come from the archive (§6.1), never from a restored node's clock. Events are applied in stream order, grouped by transaction, and the token commits in the same PG transaction (§7.1). A resume failure sets `RESEED_REQUIRED` (§7.3).                                                        | The CLI refuses to start without a committed token or an archive-derived start. Before a flip, "lag 0" means a `sync_barrier` document written by `ops_barrier` has been applied.                                                                                                                                                                                                            |
| I5  | **Mongo deletes and erasures propagate:** delete, TTL, `$unset`, anonymization.                                                                                                                                                                                                                                                             | The dual-store erasure scan (from the D0 user-key map) returns 0 over typed tables, fidelity columns, `raw.*` and every `sync.*` table. Exception: the **id-only registers** (`sync.delete_log`, the erasure ledger, `sync.money_conversion_anomalies`, and the resume tokens, which embed document ids) are checked for ids only, with no values, inside their retention.                   |
| I5b | **Erasure also propagates back after a flip.** Every PG DELETE or anonymizing UPDATE, including key removal from fidelity columns, reaches Mongo as a delete or `$unset` (§8.1).                                                                                                                                                            | The same scan across both stores. The final Mongo archive is taken only after it passes.                                                                                                                                                                                                                                                                                                     |
| I6  | **No constraint silently drops or blocks a row.** Duplicates are resolved before constraints exist, and `ON CONFLICT DO NOTHING` is never used in loads. While Mongo owns a table, PG enforces nothing Mongo doesn't (§4.1).                                                                                                                | The constraint build is clean. For each sparse or partial unique, the Mongo indexed-document count (hinted, on the ephemeral copy) equals the PG partial-index row count.                                                                                                                                                                                                                    |
| I7  | **Identity is preserved** in both type and value. PG-native inserts use real ObjectIds (§4.2).                                                                                                                                                                                                                                              | Id-set equality on (BSON type, value) per collection                                                                                                                                                                                                                                                                                                                                         |
| I8  | **Always recoverable.** The reverse mirror runs 14 d on preview and 30 d in production and for [W7](./approved-program.md#waves). Every rollback copy has an expiry inside the §11.1 budget.                                                                                                                                                | Restore drills for both stores; `sync.checkpoint_history`                                                                                                                                                                                                                                                                                                                                    |
| I9  | **No resurrection.** No restore or rollback brings back an erased user.                                                                                                                                                                                                                                                                     | Every restore runbook replays **erasure-ledger** entries newer than the restore point, then runs the dual-store scan, which must pass before writes reopen.                                                                                                                                                                                                                                  |

The per-user parity oracle (§9.5) is a functional test: I1, I2 and I7 already prove storage completeness, and the oracle proves the application still _returns_ the data.

### 0.1 Equivalence relation v1 (one implementation, signed)

`packages/data-model/equivalence.ts` is used by D2, D3, the nightly compare, every flip verify and the reverse-mirror tests. Any change to it, or to a transform, re-runs the full-snapshot D2. The Agent drafts it; the Founder signs it. Finance co-signs R3 waivers; finance is the Founder unless an accountant is named.

- **R1: presence is exact.** Missing ≠ null ≠ `''` ≠ `[]` ≠ `{}`.
- **R2: type is exact** for non-numeric BSON types, including Binary subtype, regex flags, ObjectId vs string and Date vs string.
- **R3: numeric subtypes.**
  - Declared numeric columns compare by exact real value across Int32, Int64 and Double, but only for contract fields marked `numeric_subtype_normalized`. The code has 0 `$type` filters on double/int/long and 14 on `'number'`.
  - −0 ≠ +0 unless waived per field. NaN = NaN.
  - Mixed, `_extra` and unknown fields keep exact types.
- **R4: order.**
  - Arrays are exact: order and duplicates.
  - Mixed, `_extra` and fidelity columns are byte-exact.
  - Key order at the top level or in typed subdocuments can be waived per collection, but only with a recorded grep showing no whole-subdocument equality queries and no dependence on `$objectToArray` order.
- **R5: strings are byte-exact.**
- **R6:** only the normalizations listed in the contract are allowed.

Lint bans the following in transforms and comparators: `stableValue`, `checksumRows` and `bsonDocumentChecksum` (`missing-orders.migration.ts:109-167`), `JSON.stringify`, and relaxed EJSON.

## 1. Facts that shape the plan

**Data**

- **Collections.** The [approved program](./approved-program.md#today) counts 108. The code has 161 `createForClass` files plus about 31 raw collection names. D0 reconciles the number per database.
- **`usermycashbacks`.**
  - 1,410,613 docs with **no writer** in this repo. Repo docs call it a frozen historical import, and its count didn't change from 2026-07-25 to 07-28.
  - Money settles only through `users.mycashback_linked_ids` and `withdraws.mycashback_id` (`user.service.ts:1686-1691`).
  - It holds about 1.41M legacy identities with no access or erasure path (#2229).
- **Money is stored as doubles.** Some of it sits inside arrays (`usermycashbacks.balance[].amount`). A few fields hold minor units, and `authorization_amount_atomic` is a string. The money audit is tolerance-based.
- **Presence and types.**
  - Presence matters: 125 `default: null` props in 34 schemas; 218+ `$exists:`.
  - Types vary per path: `offers.offer_id` is a string or a number; `user_id` is a string or an ObjectId.
  - Partial uniques filter on `$type`.
- **Live indexes ≠ code.** `users` has undeclared uniques (`mobile_1`, `phone_1`, `wallet_address_1`, `email_1`); `conversion_id_1` is unique live; `autoIndex:false` appears in 76 files.
- **No direct PG equivalent for:**
  - the multikey unique on `mycashback_linked_ids`, the **only guard** against double-paying a MyCashback balance;
  - the case-insensitive partial unique on `withdraws.tx_hash`;
  - about 20 TTL indexes;
  - a text index;
  - Mixed-path indexes.

**Writers and runtime**

- **Writers.**
  - `users` has about 17 writer files, `offers` about 14, `conversions` about 9.
  - 47 `withTransaction` decision sites plus about 51 session sites; 136 upserts; 88 `$inc`; E11000 handling in 79 files.
  - About 45–47 scheduler sites. The gates separate from CRON are `QUEST_TASK_V2_ENABLED`, `QUEST_PROVISIONAL_SCORE_MODE`, `SCHEDULER_WATCHDOG_ENABLED` and `TELEGRAM_POLLER_ENABLED`.
- **Writes outside the normal write paths.**
  - Boot seeders write on start.
  - Some GETs write, and **every rate-limited request writes `rate_limit_hits`**, which fails closed with a 500.
  - 98 scripts touch Mongo; 51 write.
  - 11 inbound provider endpoints exist.
- **Mongoose behavior outside the data:** timestamps on 141 schemas, 15 immutability pre-hooks, defaults on hydration, and 963 `required` / 227 `enum` props against 29 `runValidators` sites.
- **No maintenance mode exists**, on the server or in the app. Installed apps treat a mint 503 as a frozen shop (`mintFailureKind.ts:28-38`; `frozenShopUx.ts:40-44`).

**Tooling and PDPA**

- **Backups and drills.**
  - The backup image has only mongodump and aws-cli and records **no oplog position**. Archives are kept forever when `BACKUP_RETENTION_DAYS` is unset, so historical archives exist for G0-a.
  - The drill runs a standalone `mongo:8.3.7` with the TTL monitor on and checks count floors only, for `gogocash` only.
- **PDPA.** Users are soft-anonymized at day 30 (`DELETION_GRACE_DAYS`). `withdraws`, `conversions` and `points` are retained. Legacy `id_card`/`passport` values may still be stored (UNVERIFIED).
- **Size.** About 1.3 GB, about 1.49M docs, under 1k users, about 0.12 rps.

## 2. Gates, executors and control surfaces

### 2.0 Executors

| Executor       | Who                                                                         | May do                                                                                     |
| -------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| **Founder**    | The only human                                                              | Consoles and CLIs, production credentials, approvals, secret windows                       |
| **Agent**      | The AI CTO                                                                  | Repo PRs, synthetic data, preview-scoped tools. **Never production** (§15).                |
| **Automation** | A named Depot job or private Railway service with a named credential (§2.3) | Only what its ledgered step digest allows                                                  |
| **Counsel**    | `<firm>`, engaged by `<date>`                                               | Dispositions for national IDs, legacy credentials and the 1.41M legacy rows; notice timing |
| **Finance**    | The Founder, unless an accountant is named                                  | Money waivers                                                                              |

Counsel's open questions, each with the plan default, the evidence and the date an answer is needed, are in the [counsel brief](./counsel-brief.md) (#3034).

**Standing exception [D-0](#d-0)** (a ledgered founder decision, needed now). The existing weekly drill keeps restoring production archives on Depot on its current basis. Before G1 it may add **only value-free outputs**: counts, `dbHash`, the archive-prelude server version, and the first and last oplog ts. Everything else in D0 waits for G1 + G2, with no waiver.

### 2.1 Gates

| Gate      | Requirement                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Executor                                                             | Evidence                                                                                                                                                                                                                   |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **G0-a**  | **`usermycashbacks` is frozen.** Dispatch the drill with `archive_key` over ≥ 4 historical weekly archives plus the newest. Emit only {ns, count, max `_id` time, max `createdAt`/`updatedAt`, `dbHash`}.                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Automation (under [D-0](#d-0))                                       | Identical values across the fingerprinted archives                                                                                                                                                                         |
| **G0-b**  | **Auth census.** A 7-day export of the MongoDB service logs from Railway, reduced by a value-free filter to (user, appName) pairs from "Successfully authenticated" and "client metadata" lines. Sample daily if log retention is shorter.                                                                                                                                                                                                                                                                                                                                                                                                                                    | Founder                                                              | Ledgered pair list                                                                                                                                                                                                         |
| G0 action | If anything changed, and the writer is not a named, contracted system: open the notice §17 incident assessment (72 h), contain it, and G0 blocks D4. Before D3, founder and counsel record the disposition of the 1.41M rows (migrate / archive-only / delete) under #2229.                                                                                                                                                                                                                                                                                                                                                                                                   | Founder + Counsel                                                    | Ledger entry                                                                                                                                                                                                               |
| **G1**    | **Processor and transfer update published:**<br>- the Databricks, Inc. (Neon) DPA executed and filed, with a vendor assessment and a subscription to sub-processor changes;<br>- Depot's terms/DPA reviewed and its runner region recorded;<br>- notice §10.1/§11 lists **Neon** (Singapore storage plus US sub-processors) and **Depot**, the R2 row covers backups, and the §11.1 windows are stated;<br>- actual R2 locations recorded for the Mongo backup bucket, the pg_dump bucket and the separate-account bucket (APAC hint for new buckets);<br>- ops alerts and tickets value-free.                                                                                | Founder (+ Counsel)                                                  | The published revision (version, SHA, date) and dispatch receipt. Either 30 days elapsed (if notice §20 applies) or a counsel memo saying it doesn't.                                                                      |
| **G2**    | **#2785 actions 1–5 done**, each ledgered, **including GitHub Team plus branch protection** ([approved H0 step 3](./approved-program.md#h0-step-3): squash-only merges; no force-push or deletion on main/preview/production; PRs required). `check:hidden-code:branches` clean and `check:provenance` PASS on main. **No waiver** for production-derived data or production credentials.                                                                                                                                                                                                                                                                                     | Founder                                                              | `gh api repos/mygogocash/gogocash-monorepo/branches/main/protection` → 200; ledger entries                                                                                                                                 |
| **G3**    | **`gogocash-prod` project on the current Launch plan**:<br>- `aws-ap-southeast-1`, PG 18, scale-to-zero off, `main` protected;<br>- app, loader and verify roles SQL-created; the Neon-created owner role is break-glass only;<br>- every client asserts `sslmode=verify-full` in its startup self-test;<br>- no IP Allow on Launch, so password + TLS only until Scale.<br>The org moves to Scale at T-30 before the first production system-of-record flip (org-wide: it reprices the other project in the Neon org). `gogocash-preview` never holds production-derived data.                                                                                               | Founder runs a neonctl checklist the Agent drafts                    | `neonctl projects get <id> -o json` (region, pg_version, history); `neonctl branches list -o json` (main protected); `SELECT rolname FROM pg_roles WHERE rolcanlogin` diffed against the SQL role manifest                 |
| **G4**    | Backup verified: a scheduled restore-drill PASS ≤ 7 days old                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Automation; the Agent reads the summary                              | Depot run id                                                                                                                                                                                                               |
| **G5**    | **Retention horizon.**<br>- `replSetResizeOplog {minRetentionHours:72}` now (immediate, but it reverts on restart).<br>- Stage `--oplogMinRetentionHours 72` in the reviewed start command, to take effect at the next founder-scheduled restart window. Until then, a weekly check re-applies it after any restart.<br>- `setClusterParameter {changeStreamOptions:{preAndPostImages:{expireAfterSeconds:259200}}}` (persists).<br>- Window: `db.getReplicationInfo().timeDiffHours` ≥ 72 at the weekly peak, recorded weekly until the bridge metric exists.<br>- A disk-headroom alert sized from a dry run of the largest bulk script.<br>- Both windows disclosed in G1. | Founder via `railway ssh`/`ops-run`                                  | `getCmdLineOpts().parsed.storage.oplogMinRetentionHours === 72` after the restart; weekly values ledgered                                                                                                                  |
| **G6**    | **Fenceable identities** (before the first enforce-mode fence or the first production Route-B rehearsal; a preview copy of the role split comes before D4-P). See the steps below the table.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Founder runs role scripts the Agent generates from the D0 writer map | 7 days of G0-b-style census showing only these identities; `usersInfo`/`rolesInfo` (names only) with no root, `readWrite` or `readWriteAnyDatabase` on any consumer; a negative write probe per principal (expect code 13) |
| **G7**    | **Spend headroom.** Record whether Railway's workspace **hard** limit is set and its value. Raise it to ≥ 2× projected spend **before any new Railway service is created**: a hit takes production Mongo and the API offline. Alerts at 75% and 90%; a Neon usage alert.                                                                                                                                                                                                                                                                                                                                                                                                      | Founder (dashboard)                                                  | Settings recorded                                                                                                                                                                                                          |
| **G8**    | **Second on-call human** (before the first production flip). A named, contracted person with a scoped DB user who has completed the §7.5 SIGSTOP drill and the rollback runbook, and is on the pager rotation.                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Founder                                                              | Drill ledger entry                                                                                                                                                                                                         |

**G6 steps:**

1. Create user-defined roles with collection-level privileges:
   - `gogocash_api_rw` and `gogocash_worker_rw`;
   - `gogocash_ops_rw`, used only through `ops-run`, with operators attributed by appName;
   - `bridge_cdc` (find + changeStream);
   - `bridge_reverse` (write on flipped collections only);
   - `ops_barrier` (insert on `sync_barrier` only);
   - `ext_mcb_writer`, only if G0 finds a writer.

   `backup` keeps its built-in role.

2. Move every consumer to its own principal, with a distinct appName each.
3. Retire the shared principal: a founder-held break-glass admin, then revoke or drop the old user. Session caveat: see the private risk register.
4. Operator logins use `gogocash_ops_rw` (access path: see the private risk register).
5. Regenerate the roles whenever a deploy adds a collection.
6. Delete the parked Cloud Run service or remove its Atlas URI, and **delete Atlas** ([approved H0 step 2](./approved-program.md#h0-step-2)). Until then, Atlas is listed in §11.1.

On Neon, the fence is REVOKE of DML from the SQL-created app role plus `pg_terminate_backend`, checked with a canary.

### 2.2 Migration ledger

- **Entries.** `docs/migration/ledger/` holds one PII-free entry per Gate-2 step and per "signed" item. Fields: step id; environment; plan digest; operator (per-person DB user after G6); approver; the quoted approval and timestamp; pre/post counts; run id; result. Raw evidence goes to the private evidence bucket.
- **Forgery protection.** `automerge.yml` refuses any PR touching `docs/migration/ledger/**`: a fail-closed step, pinned by `scripts/ci-workflows.test.mjs`. An entry counts only if its commit is **signed by the Founder's personal key** (fingerprint in `docs/migration/ledger/README.md`) and merged interactively. `check:provenance` verifies the signer for ledger paths.
- **Batching.** One ledgered **stage charter** can pre-approve a listed set of step digests for a stage, so the founder isn't asked per step.
- **Neon's operation log** is exported into the ledger at each gate.

### 2.3 Where things run (control surfaces)

- **Depot ephemeral jobs** are the only place a production archive is restored before D3, together with the private services below.
  - Any job that installs dependencies next to a restored archive first runs `npm run check:hidden-code:branches` and `npm run check:provenance`, then `npm ci --ignore-scripts` from a pinned main SHA.
  - `MONGO_BACKUP_R2_*` is passed **only to the fetch step**.
  - The network is disconnected after the restore (`docker network disconnect bridge <container>`).
  - Depot never holds a `gogocash-prod` credential.
- **Private Railway services** (digest-pinned images built by Depot from a provenance-checked main SHA; no public domain; watchPatterns and branch auto-deploy off):
  - **`ops-run`:** Gate-2 mutations. `ops-run <step> --dry-run` prints the plan and a 16-hex `plan_digest`. The founder then runs `railway ssh --service ops-run -- ops-run <step> --apply --confirm-plan-digest=<digest>`. The tool recomputes the plan against live state and refuses on any mismatch, then emits a draft ledger entry.
  - **`migration-loader`:** rehearsal 3, the D4 seeding load and every re-seed. It holds an R2 read-only key and the `etl_loader` password of exactly **one** `rehearsal-*` branch, which the founder creates and injects, and deletes with the branch.
  - **`sync-bridge`:** §7.
  - **`compare`:** §7.4. It holds a project-scoped Neon API key ([decision 11](#decision-11)) and `verify_ro`.
- **Never:** a laptop, local Docker, `backup:restore-proof:local`, or an agent or MCP server, for any production-derived data.

### 2.4 Continuity (one human)

1. **Halting is always allowed.** The Agent and Automation may halt, pause or stop any stream or mirror, and re-seed preview, without approval. Only resume, flip and production re-seed need the Founder.
2. The nightly compare needs no daily founder step: the project-scoped key lives only in the `compare` service ([decision 11](#decision-11)).
3. Break-glass credentials live in a password manager with **emergency access for a named second person**.
4. **G8** is required before the first production flip.
5. The 72 h oplog clock is the budget for an unattended halt. Pages go to the Founder, then to the G8 person.

## 3. Stage D0: census and data contracts (counts and shapes only; ≈ 2 / 3 ew)

**Tooling.**

- The census is a Node script, `scripts/migration/census.mjs`, depending only on `bson@7.3.1` and the **archive reader** (§13 Now item). It reads raw documents from the archive stream, so duplicate keys, key order and invalid UTF-8 survive.
- It uses the restored mongod (started with `--setParameter ttlMonitorEnabled=false`, asserted via `getParameter`) only for counts, hinted index counts, `validate({full:true, checkBSONConformance:true})` and `dbHash`.
- The drill asserts that the drill image version equals the **archive prelude's `server_version`**, checks out the pinned main SHA under the §2.3 controls, disconnects the network, runs the census and raises `timeout-minutes` as needed.
- It runs after G1 + G2. Only [D-0](#d-0)'s value-free outputs run earlier.
- Cleanup: delete the archive, `docker rm -f -v`, and let Depot destroy the VM.
- **Production is never scanned.**

**Scans:**

1. **Namespaces.** Every database and collection, with its options (collation, validator, capped, timeseries, clustered/expire, `viewOn`, image option). An unexpected non-empty database blocks.
2. **Key census.**
   - Paths are arrays of JSON-Pointer-escaped segments.
   - Per path: BSON type distribution; separate counts of missing, null, `''`, `[]` and `{}`; maximum array length; maximum depth.
   - Value-like segments (24-hex, ≥ 6 digits, email, E.164, UUID, date) become `<key:type>`, and levels with more than 50 keys become `<map>`.
3. **BSON edge census** (per path):
   - `.`- and `$`-prefixed keys, EJSON-wrapper-named keys, integer-like keys;
   - case-insensitive key collisions, and collisions with reserved column names;
   - Binary subtypes and regex flags;
   - −0, NaN and ±Inf; Decimal128; the Int32/Int64/Double split;
   - dates outside the JS or PG range;
   - U+0000 and invalid UTF-8;
   - maximum document size (alert above 8 MB);
   - duplicate field names;
   - non-ASCII `tx_hash` values.

   Every nonzero counter needs a contract disposition: block, type-tag or fidelity column.

4. **Ids.** `_id` types and every `*_id` type split, cross-checked against `$type` partial indexes.
5. **Dates.** Formats and parse rate.
6. **Uniqueness.**
   - Duplicates against every intended or live unique, keyed as §4 defines (type class + canonical value; lowercase for ci).
   - The hinted indexed-document count per sparse or partial unique.
   - For `mycashback_linked_ids`, normalized as `new ObjectId(String(v)).toHexString()`: (a) same-type repeats per user, (b) cross-type repeats per user, (c) cross-user collisions. Each (c) is a money-risk ticket.
7. **References.** Orphan counts, plus the **user-key map**: ObjectId/string `user_id`, `assigned_user_id`, `converted_user_id`, `referred_by`/`referrer_id`, the `actor_key` HMAC, support-thread membership, `mycashback_linked_ids`. The erasure scan and the parity oracle both use it.
8. **Indexes and money.** Indexes from the archive metadata plus `listIndexes`. The money-audit rules are ported into the census, with `not_exact_at_scale` (`scale(shortest_decimal(v)) > asset_scale`), `negative_zero` and `non_canonical_numeric_string`, bucketed by residue (≤ 1e-7, ≤ 1e-6, > 1e-6).
9. **Sizes.** `dbStats`; later, the weekly size of `config.system.preimages`.
10. **Writer map.** Per collection and field group, including boot seeders, R2-deleting jobs and side-effect jobs. It feeds G6 and §9.3.

**Output.** Versioned contracts, `packages/db/contracts/<db>.<collection>.json`, validated by `contract.schema.json` (v0 is a Now item), in git without values. Dispositions:

- `migrate`;
- `migrate-as-fidelity`;
- `exclude-ephemeral`: only for issued, pending state deleted on consumption (`siwe_nonces`, `rate_limit_hits`). **Never** for replay-protection, idempotency, reservation or session state: `telegram_auth_replays`, `affiliate_mint_reservations` and the admin refresh chains migrate with `expires_at`;
- `unknown` → blocks.

Contracts also record per path: the type set; the post-flip meaning of NULL; the fidelity format; `__t`; the money scale; and every constraint, marked Mongo-enforced yes/no.

**Exit:**

- no `unknown`, and 0 undisposed edge counters;
- every duplicate and orphan has a ticket (fixed in Mongo first via `ops-run`, or modeled);
- the reconciled count, the user-key map and the `usermycashbacks` disposition are recorded.

### 3.1 Stage D0.5: sensitive-field disposition (Gate 1 + Gate 2; before full-snapshot D2, D3 and D4)

- **Register.** `docs/migration/disposition-register.md` has one row per path: data class, notice row or legal basis, decision (keep / keep-restricted / purge-before-migrate / exclude-from-transform / hmac), approver (Counsel for national IDs, legacy credentials and the 1.41M rows), counts and ledger id.
- **Pre-filled rows:**
  - `users.id_card`, `users.passport`: **purge-before-migrate**. The schema "does not delete stored values" (`user.schema.ts:294-308`). The purge is irreversible and needs a pre-apply dump (`purge-identity-document-fields.ts:1-45`). Whether it ran in production is UNVERIFIED.
  - `usermycashbacks.withdrawalPassword`, `buyerToken`: purge or exclude, decided from `audit:usermycashbacks-governance --json` (run by Automation after G1 + G2).
  - `spend_import_jobs.payload`: exclude-from-transform; drain queued jobs before any cutover.
  - `conversions.raw`: keep-restricted, or trim.
  - `withdraws.account_number` and `payout_correction_previous_*`: keep-restricted (5-year basis), with column grants and masking.
  - GoGoTrack detections: run `backfill-gototrack-detection-retention.ts` first.
- **Execution.** Production purges run **after the code deploy the script needs**, through `ops-run`: dry-run count → apply → post-count 0. Each pre-apply dump goes to a named, restricted location with a dated deletion.
- **Archive rule.** Full-snapshot D2, D3 and D4 use only an archive newer than the last apply. Decide the fate of the pinned 2026-07-28 archive before setting `BACKUP_RETENTION_DAYS`.
- **Invariants.** I1 and I2 compare `applyDisposition(doc)`. An unregistered field blocks the backfill. For D4 behavior, see §7.2.

## 4. Stage D1: lossless target schema (`packages/db`, drizzle-kit; ≈ 4 / 6 ew)

| Mongo                                                                                                                     | Postgres                                                                                                                                                                                                                                                            | Zero-loss detail                                                                                                                                                                                                                            |
| ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Collection                                                                                                                | A table in a per-domain schema                                                                                                                                                                                                                                      | Identifiers are quoted, ≤ 63 bytes and unique after truncation; case collisions get deterministic suffixes                                                                                                                                  |
| `_id` ObjectId                                                                                                            | `id text COLLATE "C" PRIMARY KEY CHECK (id ~ '^[0-9a-f]{24}$')` (the same for ObjectId reference columns)                                                                                                                                                           | Not `char(24)`. Neon's default is C.UTF-8; the collation is pinned anyway because the local Docker PG image uses en_US.                                                                                                                     |
| `_id` string or mixed                                                                                                     | `id text COLLATE "C"`; a mixed-type `_id` uses the §4 multi-type key                                                                                                                                                                                                | —                                                                                                                                                                                                                                           |
| Declared scalar                                                                                                           | A typed column, nullable while Mongo owns the table                                                                                                                                                                                                                 | NOT NULL only per §4.1                                                                                                                                                                                                                      |
| **Presence**                                                                                                              | `_null_present text[] NOT NULL DEFAULT '{}'` lists the declared columns whose source value was an explicit null; an unlisted NULL means missing. Arrays, subdocuments and Mixed get `<field>_state CHECK IN ('missing','null','empty','value')`.                    | Enforcement is in §4.2. The contract states the post-flip meaning of NULL.                                                                                                                                                                  |
| **Multi-typed path**                                                                                                      | `<col>__t smallint` plus a value column wide enough for every observed type                                                                                                                                                                                         | Only where the census shows more than one type                                                                                                                                                                                              |
| Undeclared / unknown                                                                                                      | `_extra_ejson json` (canonical EJSON v2 from an order-preserving walker), or `_extra_bson bytea` where the census flags `$`/wrapper keys, duplicates, NUL or invalid UTF-8; plus a **derived** `_extra jsonb` for queries only                                      | Only register-approved keys. The fidelity column is the only input to toMongo, I2 and the reverse mirror.                                                                                                                                   |
| Mixed / Object / `any[]`                                                                                                  | `<f>_ejson json` or `<f>_bson bytea`, plus a derived `<f> jsonb` for queries                                                                                                                                                                                        | Post-flip writers use one `packages/data-model` encoder                                                                                                                                                                                     |
| Subdocument arrays                                                                                                        | A child table `(parent_id, ordinal, …)` plus the parent's `<field>_state`                                                                                                                                                                                           | **Money paths are never json/jsonb**, e.g. `money.usermycashback_balances(parent_id, ordinal, _id text COLLATE "C", amount numeric, currency text NULL, "lastUpdated"/"createdAt"/"updatedAt" timestamptz(3), _null_present, _extra_ejson)` |
| Money (double)                                                                                                            | `numeric` (no typmod) holding the **shortest round-trip decimal**; no scale CHECK in D1; `<f>_neg_zero` only where D0 counts −0 and finance keeps it                                                                                                                | Non-exact values go to `sync.money_conversion_anomalies(collection, _id, path, f8_bits, shortest_decimal, proposed_minor, residue_class)`. Lint bans `float8::numeric`.                                                                     |
| Minor-unit ints; atomic or decimal strings                                                                                | `bigint`; `<col>_text text` (the original) plus a derived `numeric(78,0)`/`numeric`                                                                                                                                                                                 | `_text` may be dropped only if D0 shows 0 non-canonical values                                                                                                                                                                              |
| Decimal128 / Timestamp / regex (only if found)                                                                            | numeric + `__t` / `bigint (t<<32\|i)` + `__t` / pattern + flags text                                                                                                                                                                                                | —                                                                                                                                                                                                                                           |
| Date                                                                                                                      | `timestamptz(3)`                                                                                                                                                                                                                                                    | PG-native writers truncate to milliseconds                                                                                                                                                                                                  |
| Buffer                                                                                                                    | `bytea` plus `<col>__subtype` where non-zero subtypes exist                                                                                                                                                                                                         | —                                                                                                                                                                                                                                           |
| NUL / invalid UTF-8                                                                                                       | Only in the fidelity column; the typed column is NULL and flagged via `__t`                                                                                                                                                                                         | Never stripped                                                                                                                                                                                                                              |
| Enum                                                                                                                      | `text`; the CHECK is added at the flip                                                                                                                                                                                                                              | —                                                                                                                                                                                                                                           |
| **Split tables** (e.g. `users` identity at [W4](./approved-program.md#waves), money at [W7](./approved-program.md#waves)) | **Each metadata column has exactly one owning group:**<br>- `_null_present_<group>`;<br>- `_extra_*` belongs to the Mongo-owned group until W7;<br>- `_row_hash_<group>`, `_src_ts_<group>`;<br>- `bridge_rw` gets grants only on the Mongo-owned group's metadata. | A split namespace's `raw.docs` stays forward-written until its last group flips, and is never a rebuild base for PG-owned paths                                                                                                             |
| Metadata (single-owner tables)                                                                                            | `_src_ts`, `_image_source`, `_migrated_at`, `_row_hash`                                                                                                                                                                                                             | —                                                                                                                                                                                                                                           |

**Index rules** (from the live `listIndexes`, never from code):

- **Non-sparse unique** → `UNIQUE NULLS NOT DISTINCT`.
- **Sparse unique**, single field → `CREATE UNIQUE INDEX … (col) NULLS NOT DISTINCT WHERE col IS NOT NULL OR 'col' = ANY(_null_present)`.
- **Sparse unique**, compound → the OR of every key's presence test.
- **`$exists:true`** in a partial filter → the same presence test.
- **`$type`** goes through `__t` (`'number'` → `__t IN (1,16,18,19)`; `'objectId'` → `__t = 7`), or `IS NOT NULL` where the census proves one type.
- **Unique over a multi-typed path**, e.g. `offers {source, offer_id}` → keyed on `(type_class, canonical_value)`.
  - `type_class` maps `__t {1,16,18,19}` → number, 2 → string, 7 → objectId.
  - Numbers use the shortest canonical decimal, so 5 = 5.0 as in Mongo; other types use the exact value.
  - The same key applies to a mixed-type `_id` PK.
- **Collation-ci unique** → `CREATE UNIQUE INDEX … ON money.withdraws (lower(tx_hash)) WHERE <translated partialFilterExpression>`, e.g. `tx_hash IS NOT NULL AND tx_hash <> ''` (plus `tx_hash__t = 2` if the census finds more than one type). lower() equals ICU strength 2 only for ASCII, so the census asserts ASCII hex; otherwise use a nondeterministic ICU collation.
- **`mycashback_linked_ids`:**
  - The original array stays in its fidelity column, plus `_state`.
  - `identity.mycashback_link_owner(mycashback_id text COLLATE "C" PRIMARY KEY CHECK (mycashback_id ~ '^[0-9a-f]{24}$'), user_id text COLLATE "C" NOT NULL)` holds each user's distinct valid ids, normalized as `new ObjectId(String(v)).toHexString()` to match the resolver (`resolveLinkedMyCashbackIds` in `apps/api/src/user/mycashback-link.ts`).
  - This is deliberately stricter than Mongo for cross-type pairs, backed by the D0 (c) tickets, and is the only §4.1 exception.
  - Ported code catches SQLSTATE 23505.
- **TTL:**
  - `expires_at timestamptz(3)` reproduces Mongo exactly: NULL when the field is missing or not a BSON Date (string dates never expire); the earliest date for arrays; the `partialFilterExpression` as the purge predicate.
  - The purge is **disabled while Mongo owns the table**, and enabled in the flip's Gate-2 step with a canary.
- **Text index** → `tsvector`/`pg_trgm`.
- **Mixed-path indexes** → expression indexes on the derived jsonb.
- **CI parity.** The Mongo baseline must match the PG catalog (with waivers), plus the indexed-document count (I6).

### 4.1 Constraint policy while Mongo owns a table

While Mongo writes a table, PG enforces only what live Mongo also enforces. Anything stricter halts the mirror, and the 72 h clock starts.

- **Allowed now:** primary keys; uniques identical to a live Mongo unique; `mycashback_link_owner`.
- **Only at the flip:**
  - **NOT NULL**, only where the census **and** all owning writers guarantee presence: `ADD CONSTRAINT c CHECK (col IS NOT NULL) NOT VALID; VALIDATE CONSTRAINT c; ALTER COLUMN col SET NOT NULL; DROP CONSTRAINT c`. On PG 18, NOT VALID works only for CHECK and FK.
  - **Enum, type and scale CHECKs:** NOT VALID, then VALIDATE.
  - **FOREIGN KEYs:** NOT VALID, and VALIDATE only where D0 shows 0 orphans; otherwise they stay NOT VALID (still enforced on new rows) and the orphan report continues.
- **Never** `ON DELETE CASCADE` or `SET NULL` on mirrored or retained tables. Orphans are data.
- **No triggers or DEFAULTs that change mirrored values,** except the reverse-mirror enqueue trigger, the §4.2 presence trigger and the metadata columns.

### 4.2 PG-native write rules (from the first PG-owned write)

- **Ids.** `packages/data-model/ids.ts` generates real ObjectIds with a timestamp prefix. Code reads `_id` time (`gogopass-value-preview.service.ts:198`) and pages by `_id`.
- **Time.** Truncated to milliseconds.
- **Mongoose timestamps are reproduced**: `createdAt` on insert; `updatedAt` on every update-type operation; honor the 3 `timestamps:false` overrides.
- **Immutability.** The 15 pre-hooks become REVOKE UPDATE/DELETE plus a BEFORE trigger, exempting only `bridge_rw` while Mongo owns the table and the erasure orchestrator.
- **Presence enforcement.**
  - Every PG-native write goes through the `packages/data-model` encoder, which sets or clears `_null_present` per the contract's post-flip NULL meaning.
  - A BEFORE INSERT OR UPDATE trigger removes a column from `_null_present` whenever it becomes non-NULL.
  - CI lint rejects raw SQL writes to contracted tables outside the encoder.
- **Unknown keys.** Before the first PG-owned write, a test must prove the pinned zod version passes `_extra` and Mixed keys through, or that the schemas opt in explicitly. Otherwise the wave is blocked.
- **Grants.** App and reporting roles get no access to `sync.*`, `raw.*`, fidelity columns or `_extra`.
- **Money arithmetic** (the [approved bug-for-bug policy](./approved-program.md#s14-bug-for-bug)):
  - The 88 `$inc` sites keep IEEE semantics: compute in JS under `FOR UPDATE` and store the shortest decimal, or use `((x::float8 + $1::float8)::text)::numeric`. Never `numeric + numeric` on legacy double fields. Reads use `Number(text)`.
  - The [approved exact minor-unit column](./approved-program.md#s4-money) (`<f>_minor bigint`, `numeric(78,0)` on-chain) is added and made authoritative at the owning wave ([W7](./approved-program.md#waves), or the Route B cutover), verified as Σminor = the scaled Σ + registered anomalies.

**D1 exit:**

- DDL generated from the contracts; index parity green; identifiers checked; the §4.1 deferral list recorded.
- The extensions used, and their availability on the PlanetScale fallback, recorded.
- The **contract-drift gate:** a sweep spec fingerprints every `createForClass` schema and every raw `.collection('<name>')` literal. CI fails unless the contract and the transform version change in the same PR.

## 5. Stage D2: transforms proven lossless (≈ 4 / 6 ew)

- **The pair and the law.** `toPg(rawBson) → rows` and `toMongo(rows) → BSON`, with bson wrapper types (Int32, Double, Long, ObjectId, BSONRegExp, Binary with subtype), never bare JS numbers. The law: `equivalent_v1(rawBson, BSON.serialize(toMongo(toPg(rawBson))))` holds for **every document** in the restored snapshot.
- **Reads.** Every read uses `{promoteValues:false, promoteLongs:false, promoteBuffers:false, bsonRegExp:true}` or `raw:true`.
  - A startup self-test runs fixtures: Int32 5, Double 5.0, −0.0, NaN, Int64 2^53+1, `/a/sx`, Binary subtype 4.
  - **Pin bson 7.3.1 exactly.** Migration code uses the mongodb copy the API resolves (7.6.0); the self-test runs on 7.5.0 and 7.6.0.
- **Property cases:**
  - raw-BSON duplicate keys, key permutations, integer-like/`$`/dotted keys, wrapper names;
  - Int32 vs Double; −0 and NaN in Mixed;
  - two explicit nulls rejected, two missing accepted;
  - 3 updates to one document in one transaction; insert→update and insert→delete in one transaction;
  - PG-native → Mongo → PG with µs timestamps and new ObjectIds;
  - mycashback cross-type pairs;
  - TTL `expires_at` for string, array and missing values.
- **Money.** `packages/money` has two jobs: (1) lossless double↔decimal conversion, property-tested over 10⁷ doubles, with `numeric → float8` tested as well; (2) bit-for-bit parity with Nest's rounding ([approved §4](./approved-program.md#s4-money)).
- **Exit.** 0 failures under v1. The full-snapshot run happens **only in the ephemeral Depot job** under the §2.3 controls. Synthetic and property runs may be local.

## 6. Stage D3: full backfill rehearsals (≈ 2 / 3 ew, repeatable)

1. **Source.**
   - The newest archive (after the collMod if it will seed D4), restored with the drill machinery: standalone, TTL monitor off, counts asserted.
   - **T0 = the archive's last oplog ts** (§6.1).
   - Rehearsals 1–2 load into an ephemeral postgres:18 (C.UTF-8) inside the Depot job.
   - **Rehearsal 3 runs in the private `migration-loader` Railway service** (§2.3) and loads into a `rehearsal-<date>` branch of `gogocash-prod`. The Founder creates that branch with `neonctl branches create --name rehearsal-<date> --expires-at <now+7d>` (Console or neonctl; no child branches allowed), sets the `etl_loader`/`verify_ro` passwords (Console reset or psql, never through an agent), stores them as service variables, and deletes both with the branch. A daily check fails on any branch without `expires_at`.
   - Depot never connects to `gogocash-prod`.
2. **Load.** In `_id` order with COPY; constraints and uniques built after the load. A failure fails the run; rows are never skipped.
3. **Verify** (the suite reused at every freeze):
   - I1 counts; I2 over 100%; I3 per value and per sum;
   - I6 build plus indexed counts; I7 id sets;
   - orphans = the D0 census; the anomaly reconciliation; frozen counts;
   - a non-gating media-reference report, in which dangling references must not increase.
4. **Timing.** Record `T_etl` and `T_verify` against **one budget used everywhere**: `T_etl + T_verify ≤ 1/3 of the freeze window` (A: [W7](./approved-program.md#w7-freeze) = 30 min; B: the T+15–45 slot = 30 min).
5. **Exit.** 3 consecutive clean rehearsals, and a runbook with the measured timings.

### 6.1 Snapshot point and T0

- **Archive reader** (a Now item). A pure Node module on `bson@7.3.1` that gunzips and demuxes a mongodump archive stream into:
  - the prelude (`server_version`);
  - per-namespace metadata (options, indexes);
  - raw documents;
  - the **first and last oplog ts**.

  The drill writes a value-free `<key>.meta.json` evidence file from it.

- **Stream start.** `startAtOperationTime = first oplog ts` (inclusive). **Skip a transaction group only if its max clusterTime ≤ last oplog ts (T0)**; apply every other group in full, including any of its events before T0. This handles transactions that straddle the snapshot point without assuming how the server emits them; §14.2-A proves the bounds.
- **Empty archive oplog** (no writes during the dump). Start at the key's timestamp − 10 min, and apply the fallback rules: snapshot rows get `_src_ts` = start; no uniques and no verify until the checkpoint passes the dump's end time.
- **Before opening the stream, assert:** the live oplog's first entry is ≤ the start with ≥ 24 h margin, and `now − start < expireAfterSeconds − 24 h`. Otherwise use a fresh archive.
- **Producer sidecar** (optional hardening, before D4, a ledgered Gate 2). Written by the backup job behind `BACKUP_SIDECAR=1`: `pre_dump_optime`, `post_dump_optime` and `oplog_last_ts`.
  - It is best-effort: a failure never fails the dump.
  - The image test is updated, and one manual execution proves it (`scripts/backup/README.md` step 6).
- **Freeze.** Counts are recorded after restore and re-asserted at the end of census, ETL and verify.

## 7. Stage D4: live mirror (Route C; ≈ 5 / 7 ew, plus the raw zone, compare and reverse mirror)

- **Service and credentials.**
  - The private **`sync-bridge`** service (§2.3).
  - Mongo `bridge_cdc`: find + changeStream on the app DB, plus `clusterMonitor` (or find on `local.oplog.rs`) for the window metric.
  - PG `bridge_rw`: SQL-created, with column-level write only on Mongo-owned groups and their metadata.
  - The bridge refuses a `MONGO_URI` with no explicit database, and asserts at startup that every contracted collection exists.
- **Prerequisites, in order:**
  1. G5 and G7.
  2. A Gate-2 **collMod of every collection** (`changeStreamPreAndPostImages`) via `ops-run`, verified through `listCollections` options.
  3. Then the seeding archive.
- **Stream options.** `fullDocument:'whenAvailable'`, `fullDocumentBeforeChange:'off'`, `showExpandedEvents:true`, and `$changeStreamSplitLargeEvent` last (a 12 MiB spend upload plus its claim update exceeds 16 MB).
- **Future collections.** A shared Mongoose base option enables images on new collections. CI fails on a new `autoCreate:false` schema or an uncontracted raw name. Every 5 minutes the bridge checks every namespace's image option and pages on a gap.
- **Errors.**
  - Without the raw zone, a transform error or dead letter halts the **whole** stream at the last committed checkpoint and pages.
  - With the raw zone, capture continues and only derivation halts (§7.2).
  - The applier resumes only after a fix, or after a ledgered skip-with-raw-copy inside the retention margin; otherwise `RESEED_REQUIRED`.
  - `sync.unmapped_events` holds metadata only.
- **Deletes** apply as deletes and log to `sync.delete_log` (id + time; kept for the longest backup window + 7 d; readable by `verify_ro`). Re-seeds replay deletes from it.
- **Checks.** Lag and counts every 5 minutes; PG-internal checks hourly (raw vs typed under v1; money per value); the exact compare nightly (§7.4); canaries daily. No production scans.
- **Exit:**
  - **14 consecutive exact nightly compares whose diff set equals exactly that night's signed canary manifest**: 0 unplanned diffs, 100% of planted diffs found;
  - every (collection-with-writer × insert/update/replace/delete) observed ≥ N times, topped up by a scripted D4-P workload;
  - 0 dead letters, 0 namespaces without images, 0 unresolved unmapped events;
  - §14.2-B green;
  - a 1 h kill-and-resume proven.

### 7.1 Apply algorithm

- **One ordered applier.** No per-collection tokens and no parallel apply.
- **Groups.** A group is a maximal run of events with the same (lsid, txnNumber); a transaction can span several oplog entries and clusterTimes. Events without an lsid (8.x batched writes) group by identical clusterTime. A group closes when the key changes or `postBatchResumeToken` passes it, never at a getMore boundary. Contiguity is proven by §14.2-A.
- **Commit.** Fold per documentKey in stream order (the last post-image or delete wins). In one PG transaction, write the folded rows, `raw.docs`, the token and a `checkpoint_history` row. There is **no per-row skip**; the applier halts if `_src_ts` would regress across distinct clusterTimes.
- **Field groups.** Write only Mongo-owned groups and their metadata (§4 split tables).
- **Missing post-image.** Rebuild it as `toMongo(PG row or raw.docs) ⊕ updateDescription` (`updatedFields`, `removedFields`, `truncatedArrays`, `disambiguatedPaths`). Mark `_image_source=delta`, alert, and re-verify. Halt if the base row is missing.
- **Split events.** Reassemble by `splitEvent {fragment, of}`.
- **Expanded events:**
  - `create` → alert, collMod via `ops-run`, contract;
  - index or collection changes (`createIndexes`, `dropIndexes`, `modify`) → an index-drift alert that blocks flips;
  - `drop` / `rename` / `dropDatabase` / `invalidate` → halt with a written resume path, never a skip.

### 7.2 Raw landing zone (adopt after a 1-week spike; decision 10)

- **Table.** `raw.docs(ns text, id bytea, doc bytea /* exact BSON of applyDisposition(doc) */, cluster_time bigint, token bytea, sha256 bytea, PRIMARY KEY (ns, id))`.
  - It holds latest state only, written in the checkpoint transaction and removed on delete events.
  - It is covered by the erasure scan, frozen when its (last) group flips, and dropped per collection after the soak.
  - **Only `bridge_rw` writes it; `bridge_rw` (derive, delta rebuild) and `verify_ro` read it.**
- **Unregistered paths in D4.** Capture continues, and the value is stored in `raw.docs` as **keep-restricted pending a register decision within 72 h**. Derivation of that path halts and alerts. If the decision is purge, the value is removed from `raw.docs` and the register applied.
- **Derivation.** Typed tables are `derive(raw)`: in the same transaction for contracted collections, or asynchronously behind per-collection watermarks with their own dead letter. Flips and verifies wait until derive = capture. A transform fix is a re-derive, not a Mongo re-scan.
- **Spike.** Replay one production day (in `migration-loader`). Adopt if WAL/PITR growth fits the budget and apply p99 < 1 s.

### 7.3 Resume failure and re-seed

- **Triggers.** `ChangeStreamHistoryLost`, `InvalidResumeToken`, `ChangeStreamFatalError`, or any Mongo restore during D4.
- **Response.** Persist `sync.state=RESEED_REQUIRED`, stop applying, page, and mark Route C readers stale. **The CLI refuses to start at "now"**, or without a token or an archive-derived start.
- **Before any flip:** fresh archive → D3 load into a new branch (in `migration-loader`) → stream per §6.1 → lag 0 plus an exact verify → promote. Keep the old branch until the new one verifies.
- **After the first flip: re-seed only the Mongo-owned (ns, field_group)s, in place.**
  1. Load the fresh archive's rows for those groups into staging tables on the live branch.
  2. Stream per §6.1 into staging and verify exactly.
  3. Swap the Mongo-owned columns or tables in one transaction.

  **Never promote a branch over PG-owned tables.** Verify PG-owned groups with a full scan of Mongo against `toMongo(PG)` after the outbox drains.

- **CI drill.** Start at `Timestamp(1,1)` and expect `RESEED_REQUIRED`. A §14.2-B case covers a `RESEED_REQUIRED` after [W1](./approved-program.md#waves) has flipped, with W1 writes during the re-seed: expect 0 diffs and 0 lost PG writes.

### 7.4 Exact nightly compare

- **History.** `sync.checkpoint_history(seq, group_max_cluster_time, resume_token, lsn_before pg_lsn, committed_at)`. Resume tokens embed document ids and are kept within retention. The first statement of each apply transaction reads `pg_current_wal_insert_lsn()`; its behavior on Neon is checked in the spike.
- **Nightly steps:**
  1. Take T0 from the archive.
  2. Find the first history row with `group_max_cluster_time > T0`.
  3. Branch at its `lsn_before`: REST `parent_lsn`, `neonctl branches create --parent <branch>@<lsn>`, or `create_snapshot` with lsn then restore. The MCP `create_branch` has no LSN parameter.
  4. Restore the same archive and compare 100% under v1.
  5. Delete the branch the same day.

  Set Neon history ≥ 2 days.

- **Where it runs.** The private **`compare`** service. It holds an R2 read-only key, `verify_ro` and, by default, a **project-scoped Neon API key** ([decision 11](#decision-11)). Protected `main` regenerates child-branch role passwords, so a key is needed. The key is never held by Depot.
- **Fallback.**
  - Rows with `_src_ts ≤ T0` are compared exactly against the archive.
  - Rows changed later are rechecked against production (`bridge_cdc`, throttled, `maxTimeMS`, off-peak). A diff counts only if it persists across 2 rechecks 5 minutes apart. This production read is itself a Gate 2.
- **Canaries.**
  - Only synthetic documents in a `sync_canary` namespace (or tagged synthetic users excluded from reconciliation).
  - Listed in a manifest before the compare, and reverted by re-derive afterwards.
  - The withheld-event hook exists only for `sync_canary`.
  - A night with a missed canary doesn't count.

### 7.5 Alert routes and dead-man

- **Dead-man.** `SYNC_BRIDGE_DEADMAN_URL` uses the same dead-man provider as `BACKUP_DEADMAN_URL` and `OPS_HEARTBEAT_PING_URL`, with phone escalation (a new paging vendor would be a Gate-1 item). The bridge pings every 60 s only while all of these hold:
  - the forward checkpoint is ≤ 60 s old and within 60 s of Mongo's operationTime;
  - the oldest `mirror_outbox` row is < 60 s old;
  - derive lag is < 60 s.

  The compare service has its own dead-man.

- **Routing.** Alerts never go through the Mongo-backed ops-alert ledger. Pages go to the Founder, then to the G8 person. The alert set: diff, dead letter, halt, `RESEED_REQUIRED`, lag p99 > 15 s, reverse lag > 5 min, oplog/pre-image margin < 24 h, disk, index drift, missing images.
- **Behavior.** A halt never advances the checkpoint.
- **Drill.** SIGSTOP the bridge; a page must arrive within 10 minutes.

### 7.6 D4-P: preview-first run (before any production collMod or oplog Gate 2)

- **Source.** Preview Mongo: `test` plus any stray `gogocash` DB found by `listDatabases`. Sleep off on api-preview and mongo-preview.
- **Gates.** G1 + G2, or a ledgered PASS `w-1-synthetic-only-preview-waiver` when preview holds synthetic data only. W-1 never applies to production or to real customer data.
- **Preview defaults.** K-D2–K-D9 are ledgered as `d4p-preview-decisions` ([A1.14](./approved-program.md#amendment-a114), [A1.15](./approved-program.md#amendment-a115)). K-D2 is cluster B (PS-5 single node); resize to HA (cluster A) before the D4-P exit failover drill. K-D4 (MCP scope) is founder-owned and pending, and is required before `gogocash-preview` is created. #3042 decisions 2, 4 and 5, and #3046, stay not decided. The private evidence bucket (#3048) must exist before the preview backup.
- **Target.** `gogocash-preview`.
- **Scope:**
  - collMod storage impact;
  - the full bridge with kill-and-resume;
  - a scripted workload over every (collection × op) plus the 47 transaction sites through preview journeys;
  - **the preview G6 role split plus one freeze/flip/rollback drill with the reverse mirror and the stray-write detector** (built in the foundation, §13);
  - §14.2-B against the real build.
- **Exit.** 7 consecutive days at 0 unplanned diffs, plus coverage.
- **Production.** Production D3 is the [approved P2](./approved-program.md#p2-dry-run) "production-snapshot ETL dry run on a restricted branch covered by the DPA". **Production D4 is a new deliverable** that needs founder approval ([decision 9](#decision-9)).

### 7.7 Build vs buy

Off-the-shelf CDC is rejected for the system of record: no option meets I2 type fidelity, source-transaction grouping, access over Railway's private network and "no new processor" at once.

- **Debezium and Estuary** could come later as an analytics feed, after a DPA.
- **DMS and Airbyte** are rejected. **FerretDB** is rejected: it has no commit/abortTransaction, and Neon has no DocumentDB extension.

## 8. Route A: per-domain flip (the approved strangler; default)

Waves ([W1 → W7](./approved-program.md#waves), money last) are **transaction clusters** (per `tx-sites.md`), never modules. Each flip:

1. **Freeze.**
   - The Nest driver fence runs 7 days in report mode (listing every read path that writes), then enforce.
   - The G6 Mongo fence: `revokePrivilegesFromRole` of collection-level insert/update/remove (and any granted DDL) on the wave's collections, from every custom role except `bridge_reverse`, checked by negative probes.
   - Exempt from the fence: `rate_limit_hits`, OTP, nonce, handoff and `sync_barrier`.
   - **Field-group flips** ([W4](./approved-program.md#waves) users identity; [W5](./approved-program.md#waves) offers except `extra_point`) can't be role-fenced. They rely on §8.2, and their exit requires 0 unmatched flipped-path events over the soak.
2. **Verify.** Run the full §6 suite at **T-60** on a barrier-consistent branch. In-window: lag 0 (a `sync_barrier` document from `ops_barrier` has been applied), then the delta verify since T-60 plus the §9.5 parity oracle for the domain.
3. **Switch (one Gate-2 step).** Update the `sync.ownership` rows and the routes; switch the domain's side-effect and R2-deleting jobs (§9.3); enable its PG TTL purges with a canary. Record `T_switch`.
4. **Reverse mirror** per §8.1.
5. **Soak.** 14 days on preview; 30 days in production and for [W7](./approved-program.md#waves).

**Rollback** (the inverse of the §8.1 flip order):

1. Fence PG: REVOKE the app role's DML, then `pg_terminate_backend`.
2. Drain the outbox to 0 and verify.
3. Record `T_rb` after the last mirror write; stop the consumer; disable the group's enqueue triggers.
4. Disable the group's PG TTL purges.
5. Flip the `sync.ownership` rows back to Mongo and restore `bridge_rw`'s column grants (one Gate-2 step).
6. Unfence Mongo: re-grant the revoked privileges, only after step 1. Check that a canary write succeeds.
7. Switch routes, side-effect jobs and R2-deleting jobs back (§9.3).
8. Restart forward CDC at `T_rb` only if it is inside both windows; otherwise run the **per-group re-seed** (§7.3). Never resume a pre-flip token.
9. Replay the erasure ledger (I9).

**Cross-group reads.** Nest money logic that reads PG-owned identity fields through the reverse mirror sees lagged data. List each such read, and either keep the field Mongo-owned or gate the read on lag 0. The money cluster flips once, last, in the rehearsed ≤ 30-min [W7](./approved-program.md#w7-freeze) window.

### 8.1 Reverse mirror specification (both routes; built in the foundation)

- **Ownership.** `sync.ownership(ns, field_group, owner, since_token, since_lsn)`. Forward writes only Mongo-owned groups and reverse only PG-owned groups, both enforced by column grants.
- **Capture.** An AFTER INSERT OR UPDATE OR DELETE trigger on PG-owned tables enqueues `(ns, doc_id, field_group, xid)` whenever a PG-owned column changes (children enqueue their parent), whatever the `session_user`. This supersedes the [approved](./approved-program.md#s4-sync-bridge) `session_user='bridge_rw'` suppression (record it in an ADR).
- **Consumer.** One consumer, or strict per-`doc_id` serialization.
  - It reads PG in one REPEATABLE READ snapshot.
  - It builds `$set`/`$unset` for PG-owned paths with the D2 toMongo (bson wrappers, `__t`, `$unset` for NULLs not in `_null_present`).
  - It uses `replaceOne` only for whole-collection PG ownership, and `deleteOne` when the row is gone.
  - It deletes outbox rows after the Mongo write succeeds. **Never advance a watermark over sequence ids.**
- **Writes** use the raw driver as `bridge_reverse`, never Mongoose.
- **Rejections.** Any Mongo rejection (E11000, DocumentValidationFailure, BSONObjectTooLarge, Unauthorized) **halts and pages**.
- **Erasure.** PG DELETEs and anonymizing UPDATEs go out as `deleteOne`/`$unset` (I5b). The mirror keeps running through Mongo's read-only window.
- **Echoes.** `sync.mirror_writes(ns, doc_id, field_group, write_seq, paths_hash, written_at)` holds one row per reverse write.
  - A forward event whose PG-owned-paths hash matches **any** unechoed row for that key from the last 10 minutes is an echo: mark that row and all older rows for the key as echoed.
  - A forward event that matches no row is a stray write (§8.2).
  - A row still unechoed after 60 s pages as a lost reverse write.
- **Order at a flip:**
  1. Barrier lag 0.
  2. Record `T_switch`.
  3. Stop forward apply for the flipped groups.
  4. Check the triggers are enabled (always, before a flip) and the outbox is empty.
  5. Flip the ownership rows.
  6. Deploy.
  7. Start the consumer.

### 8.2 Stray-write detector

- After a flip, the forward watcher keeps reading flipped namespaces.
- An event on a PG-owned path that matches no `sync.mirror_writes` row is a **stray write**. It goes to `sync.stray_writes` (ns, HMAC(_id), token and paths; values encrypted with a 30-day TTL if kept) and pages.
- If it fires in report mode, split the flipped fields into their own collection (Gate 2) before enforcing.
- In Route B, after cutover, any Mongo write event not produced by the mirror is a stray write.

## 9. Route B: one-shot cutover (keep NestJS; re-opens the approved fixed decision to rewrite onto Workers)

**Build:**

- **Calibration spike first (1–2 ew).** Port legal-documents (tx-sites 22–28) plus one CRUD-heavy module, then re-project from the measured ew per call site (≈ 1,745 model calls, 56 aggregates, 47 transaction sites). **Provisional: ≈ 60 / 90 ew.**
- **Repository interface** behind `DB_BACKEND=mongo|postgres`, reproducing §4.2.
- **Ports:**
  - transactions → `FOR UPDATE`/`SERIALIZABLE` with retry;
  - upserts → `ON CONFLICT (target)`;
  - arrays → child-table or fidelity operations;
  - regex → ILIKE or trigram;
  - `$lookup` → joins;
  - `$inc` → IEEE parity.
- **Tests.** The existing suite is mostly mocks (65 suites use `getModelToken`). Add §9.5 and the 50-way withdraw suite.
- **Scripts.** 98 touch Mongo and 51 write; each is ported or retired through `ops-run`.
- **Nest change policy from day 1:** any PR touching a model updates both backends. A 20% port tax is budgeted at P90.
- **D4 is mandatory for B** (the runbook's barrier, stray-write watcher and lag-aware shadow reads all need a live stream).

### 9.1 Inbound provider inventory and hold

| Path                                                                            | Auth                                          | Writes                                | Window strategy                                                                                                                      |
| ------------------------------------------------------------------------------- | --------------------------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| GET `/involve/postback`; GET+POST `/accesstrade/postback`, `/optimise/postback` | Query-token guards                            | conversions                           | **Edge hold:** return 200 and store the request byte-exact                                                                           |
| POST `/customer-billing/webhooks/revenuecat`                                    | Authorization + signature (300 s window)      | revenuecat inbox                      | No hold. Return non-2xx and let RevenueCat retry (confirm the schedule in the provider docs at build); keep window + drain inside it |
| POST `/commerce/payments/stripe/webhook`                                        | stripe-signature (5 min tolerance)            | orders, payments, carts, reservations | No hold. Non-2xx; Stripe retries for up to 3 days with fresh signatures                                                              |
| POST `/spend/bank-link/callbacks`                                               | Salt Edge RSA (see the private risk register) | spend                                 | Enforce the signature before the window; hold only if the signature has no timestamp (UNVERIFIED)                                    |
| POST `/webhooks/line-messaging`                                                 | x-line-signature                              | support                               | Hold; turn on LINE redelivery first (it's off by default)                                                                            |
| GET+POST `/webhooks/facebook-messenger`                                         | Verify token + x-hub-signature-256            | support                               | Hold (retry behavior UNVERIFIED)                                                                                                     |
| GET+POST `/ads/rewarded/ssv`                                                    | SSV; 15 min permit TTL                        | permits, points                       | Stop permit **issuance** ≥ 15 min before T-0 and keep redemption on (needs an issue-vs-redeem gate)                                  |
| POST `/partner/v1/events`                                                       | PartnerCredentialGuard (24 h replay window)   | receipts, quest outbox                | Hold if signature freshness allows (UNVERIFIED); drain within 24 h                                                                   |
| POST `/v1/partner/events`                                                       | Bearer + X-Gogo-Signature HMAC                | attribution                           | Hold                                                                                                                                 |
| Telegram                                                                        | Outbound poller (worker)                      | —                                     | Stops with the worker                                                                                                                |

**Rules:**

- The table is generated from `apps/api/src/audit/api-route-inventory.ts` (method, path, guards, raw-body flag) into `docs/migration/inbound-manifest.json`. A sweep spec fails when a write route with a non-member guard or a raw body lacks a row.
- It applies on every ingress: the production API hostname, the beta API hostname if it resolves, and the Railway-provided API domain (see the private risk register), which is blocked for the window.
- The hold stores requests byte-exact and encrypted, for ≤ 14 days. The drain replays FIFO per provider id through the unchanged handler, deduplicated by capture id.
- **PASS = held = ingested** for every path.

### 9.2 Maintenance mode (build it; none exists)

- **Guard.** A Nest global `APP_GUARD`, placed before RateLimitGuard and switched by env at deploy.
  - It returns `503 {code:'maintenance', retry_after_seconds}` plus `Retry-After` to every non-GET/HEAD request and to GETs that write (tasks/*, the Involve GET, SSV). Hold-listed paths are exempt.
  - It covers the Railway-provided domain only while an API deployment exists (T+50–T+75). While no deployment exists, the edge rule serves maintenance on the Cloudflare hosts, and the Railway-provided domain shows Railway's own no-deployment response.
- **The mint and click-out** return a **non-503** 5xx, because installed apps read 503 as a frozen shop. The app patch that treats `maintenance` as retryable is a **Now** item, because OTA adoption takes time.
- **Other controls.** Ephemeral namespaces are exempt from the fence (or rate limiting moves to an in-memory store for the window). `GOGOCASH_ADMIN_MCP_WRITES` is off.
- **Rehearsal check.** Crawl every customer GET: each must return 2xx or the maintenance status, never 500.

### 9.3 Freeze manifest (generated)

- **Listed:**
  - every legacy-cron-gate job and every `@Cron/@Interval/@Timeout` site, with gate and owner;
  - every `onModuleInit`/`onApplicationBootstrap` writer;
  - GET routes that write;
  - the Telegram poller and scripts;
  - R2-deleting jobs (quest-media-cleanup, policy-media-cleanup, the purge's export deletion);
  - external side-effect jobs (push, email, LINE replies, on-chain broadcast, partner APIs).
- **T-0 settings, on both api and worker:**
  - `CRON_ENABLED=false`
  - `QUEST_TASK_V2_ENABLED=false`
  - `QUEST_PROVISIONAL_SCORE_MODE=off`
  - `SCHEDULER_WATCHDOG_ENABLED=false` (on-call watches manually)
  - `WITHDRAWALS_ENABLED=false`
  - worker stopped

  **PASS** = each scheduler-ownership boot line reads all-off.

- **Boot seeders** skip collections owned by the other store. A fenced restart is expected to fail boot, so the abort path unfences first.
- **Side-effect and R2-deleting jobs** run only on the stack that owns their data, and switch with it.

### 9.4 Timed cutover runbook

**Rehearsals.** 2 forward and 2 rollback runs within the timebox under write load, on an rs0 clone (drill machinery with `--replSet` + `rs.initiate`, a Neon branch, clone services, the hold on a throwaway host), including a reverse-mirror kill-and-resume.

**Date.** Outside the Neon maintenance window; ≥ 24 h from any quest grace end and from month-end; no pending withdrawal past its SLA date.

| Time     | Step (executor)                                                                                                                                                                                                      |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T-7 d    | D4 exit met; reverse mirror tested; §9.5 green for 14 days                                                                                                                                                           |
| T-24 h   | TH/EN inbox and push saying what pauses; support macro; app-open popup; LINE redelivery on (Founder)                                                                                                                 |
| T-60 min | **Full §6 verify on a barrier-consistent branch** (Automation)                                                                                                                                                       |
| T-15 min | Record the api and worker deployment ids. Hold canary 200; outboxes drained; leases free; 0 `broadcast` withdrawals; 0 `provider_started` reservations; SSV issuance stopped                                         |
| T+0      | Hold on → maintenance edge rule on → §9.3 settings → Founder runs `railway down -s gogocash-worker -e production -y`, then `-s gogocash-api`, and confirms REMOVED                                                   |
| T+10     | G6 fence via `ops-run`; canary writes fail for every principal except `ops_barrier` (`sync_barrier` only) and `bridge_reverse` (flipped collections)                                                                 |
| T+15     | `sync_barrier` written; lag 0 = barrier applied                                                                                                                                                                      |
| T+15–45  | Delta verify since T-60, plus §9.5 parity. **Abort by T+45:** redeploy the recorded deployment ids with maintenance on, verify the boot line, unfence, maintenance off, drain the hold into Mongo, crons back on     |
| T+45     | Record `T_switch`; stop forward apply; triggers on and outbox empty; flip ownership; grant DML to the app role after the fence canary                                                                                |
| T+50     | **Point of no return = the app role's first PG write.** Stage `DB_BACKEND=postgres`; deploy the API with maintenance on; the boot line shows `db_backend=postgres maintenance=on`; start the reverse-mirror consumer |
| T+60     | Smoke tests on a tagged synthetic account only                                                                                                                                                                       |
| T+75     | Maintenance off; drain the hold (FIFO, dedup, held = ingested) → crons → withdraw requests → settlements; the worker last                                                                                            |
| After    | "Service restored" push; make-good through Missing Orders with an extended deadline                                                                                                                                  |

**Rollback** within 30 days follows the §8 rollback steps, then a stop-start back to Mongo in reverse order.

### 9.5 Per-user parity oracle and shadow reads

- **Oracle.**
  - `gatherForUserRaw(userId)` is side-effect-free (it never calls `requestDataExport`).
  - Its sections are the PDPA gather set **plus** conversions, the users money group, points totals, pending withdrawals, quest progress, wallet adjustments, the billing ledger and referral payouts. Keys come from the D0 user-key map.
  - It runs for **every user** on the same snapshot with `mongo` and with `postgres`, and blocks in-window. Output is HMAC ids and section names only.
- **Shadow reads (before T-7).**
  - `DB_BACKEND=mongo` with `DB_SHADOW=postgres` on safe GETs, under a read-only role.
  - Diffs are order-sensitive and lag-aware.
  - **Exit:** every customer GET op sampled ≥ N times, with **0 diffs outside a signed per-op list of known nondeterministic fields** in the last 1,000 per op over 14 days.

## 10. Route C: data-only verified replica

- **Contents.** D0–D4 plus the reverse mirror, which is used only for the D4-P drill. They deliver a continuously verified Neon copy and the zero-loss proof. Reporting reads typed tables under a read-only role; `raw.*` and fidelity columns aren't readable.
- **Exit.** The §7 exit. The route decision is at the **D3 exit** (§13a).
- **Stop point.** Route C runs until the chosen route's first flip, or until a founder-set stop date ([decision 16](#decision-16)), after which the bridge stops and the replica is deleted per §11.1.

## 11. PDPA across two stores

- **Erasure.** Both directions (I5, I5b) with no resurrection (I9), via the [approved erasure orchestrator and ledger](./approved-program.md#cross-wave-erasure) in both routes. The purge runs on the owning store.
- **Scope.** The disposition register (§3.1), the retention budget (§11.1) and the data inventory (§11.2).

### 11.1 Retention budget

Accounts are anonymized at day 30, and the notice promises deletion **within 90 days of closure** (subject to its listed rows). So every copy lives **≤ 60 days after the purge**, unless G1 discloses a longer window.

| Copy                                   | Window                                                                           |
| -------------------------------------- | -------------------------------------------------------------------------------- |
| Mongo nightly dumps                    | 30 d (`BACKUP_RETENTION_DAYS=30`, after deciding the pinned July archive)        |
| Neon history                           | Launch 7 d in D3/D4; Scale ≤ 30 d from T-30                                      |
| pg_dump (both accounts)                | 30 d lifecycle                                                                   |
| Separate-account lock                  | ≤ 30 d, with lifecycle delete at lock + 1 d                                      |
| Pre-flip Neon snapshot / Mongo archive | `--expires-at` ≤ flip + 30 d                                                     |
| Rehearsal branches                     | `expires_at` ≤ 7 d                                                               |
| Final Mongo archive                    | Only after the I5b scan passes; ≤ 60 d; named readers; deletion logged           |
| Atlas copy                             | Until deleted (G6 step 6; [approved H0 step 2](./approved-program.md#h0-step-2)) |
| Pre-images                             | 72 h                                                                             |
| Oplog                                  | ≥ 72 h and variable; holds update deltas with values; disclosed                  |
| Postback hold                          | ≤ 14 d, purged after drain                                                       |

Deleted Neon projects stay recoverable for 7 days, and restores create `_old_` branches, some of which can't be deleted. List them in the inventory.

### 11.2 Migration data inventory

| Store                                      | Contents                                                                   | Max age                          | Reader               | Erasure                                                |
| ------------------------------------------ | -------------------------------------------------------------------------- | -------------------------------- | -------------------- | ------------------------------------------------------ |
| `sync.unmapped_events`, `sync.dead_letter` | Metadata only                                                              | 14 d after resolution            | verify_ro            | Delete by _id                                          |
| `sync.delete_log`                          | Id + time                                                                  | Longest backup window + 7 d      | verify_ro            | Never (re-seeds replay deletes from it); id-only check |
| **Erasure ledger**                         | User id, keyed HMAC of email/phone, erasure time, stores completed         | Longest backup window + 7 d      | Erasure orchestrator | Never (I9 replays from it); id-only check              |
| `mirror_outbox`                            | Dirty keys, no values                                                      | Deleted on apply; alert if > 1 h | bridge               | —                                                      |
| `sync.mirror_writes`                       | Hashes of unechoed writes                                                  | Deleted when echoed or after 1 h | bridge               | Delete by doc                                          |
| `sync.stray_writes`                        | Metadata; values encrypted if kept                                         | 30 d                             | on-call              | Delete by _id or user                                  |
| `sync.checkpoint[_history]`                | Tokens (embed document ids), LSNs                                          | History window + 7 d             | bridge               | Id-only check                                          |
| `sync.money_conversion_anomalies`          | Ids, bits, decimals                                                        | With the financial record        | Finance              | With the record; id-only check                         |
| `raw.docs`                                 | Latest BSON after disposition (plus keep-restricted pending values ≤ 72 h) | Until its last group's soak ends | bridge_rw, verify_ro | Delete events + scan                                   |
| Postback hold                              | Encrypted requests                                                         | ≤ 14 d                           | drain                | Purge by capture id                                    |
| Census and verifier outputs                | Counts, HMAC ids                                                           | 90 d                             | Founder              | —                                                      |

## 12. Safety nets, monitors, decommission

- **Mongo.** Nightly `--oplog` dumps (with the A2 retry fix, a held follow-up outside this plan) at 30-day retention; the weekly drill writing archive-reader evidence; the final archive per §11.1. The reverse mirror keeps running through Mongo's read-only window.
- **Neon.** Launch history in D3/D4; Scale 30-day PITR from T-30; `main` protected; nightly `pg_dump -Fc` with a 30-day lifecycle in both accounts; a weekly `pg-restore-drill.yml`.
- **Cross-store DR.** Rewind `sync.checkpoint_history`, then replay the erasure ledger (I9).
- **Post-flip invariant monitors**, baselined on the T0 snapshot:
  - no negative balances;
  - ≤ 1 active withdraw per user lock;
  - no stale `broadcast`;
  - postbacks received = conversions upserted;
  - orphans ≤ the D0 census;
  - balance vs ledger, where a ledger exists.

  Money checks every 15 minutes, the rest hourly.

- **Decommission.** Disable pre/post images after the last stream; drop `bridge_cdc`, `bridge_reverse` and the ops users; drop `raw.*` and `sync.*` payloads per §11.2. **Stopping the reverse mirror is a Gate 2**: it is the last loss-free rollback point.

## 13. Effort, sequencing and cost

| Work                                                                                                             | P50 / P90 (ew)                                                                                                                                                                                                                                     |
| ---------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| G0-a fingerprint step in the drill                                                                               | 0.25 / 0.5                                                                                                                                                                                                                                         |
| Ledger skeleton + automerge exclusion                                                                            | 0.25 / 0.5                                                                                                                                                                                                                                         |
| `ops-run` runner (proven on local rs0)                                                                           | 1 / 1.5                                                                                                                                                                                                                                            |
| Archive reader + `migration-loader`/`compare` image (mongod 8.x, mongorestore, reader)                           | 1 / 1.5                                                                                                                                                                                                                                            |
| D0 census and contracts                                                                                          | 2 / 3                                                                                                                                                                                                                                              |
| D0.5 disposition and purges                                                                                      | 0.5 / 1 (+ counsel lead time)                                                                                                                                                                                                                      |
| D1 schema (incl. contract schema, generator, drift gate)                                                         | 4 / 6                                                                                                                                                                                                                                              |
| D2 transforms and comparator                                                                                     | 4 / 6                                                                                                                                                                                                                                              |
| D3 rehearsals                                                                                                    | 2 / 3                                                                                                                                                                                                                                              |
| §14.2-A probes + §14.2-B suite                                                                                   | 2 / 4                                                                                                                                                                                                                                              |
| D4 forward bridge                                                                                                | 5 / 7                                                                                                                                                                                                                                              |
| Raw zone (incl. spike)                                                                                           | 1 / 2                                                                                                                                                                                                                                              |
| Exact nightly compare                                                                                            | 0.5 / 1                                                                                                                                                                                                                                            |
| `pg-restore-drill.yml`                                                                                           | 0.5 / 1                                                                                                                                                                                                                                            |
| Reverse mirror + stray-write detector                                                                            | 4 / 6                                                                                                                                                                                                                                              |
| Preview G6 role split + D4-P run                                                                                 | 0.75 / 1.5 (+ 7–14 d calendar)                                                                                                                                                                                                                     |
| **Foundation subtotal**                                                                                          | **≈ 29 / 45**                                                                                                                                                                                                                                      |
| Production G6 identity split                                                                                     | 0.5 / 1 (+ founder windows)                                                                                                                                                                                                                        |
| App patch: `maintenance` retryable (OTA)                                                                         | 0.5 / 1 (start now)                                                                                                                                                                                                                                |
| Route B build (provisional until the spike)                                                                      | ≈ 60 / 90                                                                                                                                                                                                                                          |
| Route B cutover kit (maintenance guard, postback hold service 1 / 2, freeze manifest, parity/shadow, rehearsals) | ≈ 6 / 10                                                                                                                                                                                                                                           |
| Route A                                                                                                          | [Approved](./approved-program.md#s6) 175–240; the foundation **replaces** its [P0 audits](./approved-program.md#p0-audits), [P2 bridge](./approved-program.md#p2-bridge) and [P2 dry run](./approved-program.md#p2-dry-run) (the totals don't add) |

**Calendar** at 1.3 ew/week: the foundation takes ≈ 22 / 35 weeks (5–8 months), plus ≥ 3 weeks of soak. Foundation + Route B ≈ 17 / 26 months (provisional).

**Sequence:**

1. **Now: no production data, no new credential.**

   **Agent (repo PRs):**
   - **First PR:** `feat(data-model): equivalence relation v1 over raw BSON` (details at the end of this section).
   - `packages/money`: shortest round-trip conversion, with property tests.
   - The archive reader, tested on synthetic dumps from local rs0.
   - §14.2-A capture probes on local rs0 (`docker-compose.e2e.yml` + `scripts/e2e-init-mongo-rs.sh`).
   - Contract schema v0, the code-derived contract generator, D1 draft DDL and the drift sweep spec. Acceptance: DDL generates for all schema files, plus a code-vs-live index diff report.
   - The inbound-manifest generator from `api-route-inventory.ts`, with its sweep spec. Acceptance: all 11 endpoints classified.
   - The maintenance guard (inert, flag off) and the app `maintenance`-retryable patch (OTA).
   - The ledger skeleton and the automerge exclusion.
   - `ops-run`, proven against local rs0.
   - Commit the [approved program](./approved-program.md) as `docs/migration/approved-program.md` (values-free) and link this plan's "approved …" references to its anchors.

   **Founder (value-free, today):**
   - GitHub Team and branch protection ([approved H0 step 3](./approved-program.md#h0-step-3); needed for G2).
   - Record the Railway hard-limit setting and raise it to ≥ 2× before any new service (G7).
   - Record Depot's runner region (G1).
   - Engage counsel.
   - Decide **[D-0](#d-0)** and [decision 2](#decision-2).
   - Run the preview index baseline: `npm run export:mongo-index-baseline -w gogocash-api -- --json --no-multikey-probe` via `railway ssh` on gogocash-api-preview, output to the evidence bucket, with a ledger entry declaring index definitions and estimated counts non-personal.

   **Automation (under [D-0](#d-0)):** G0-a over historical archives.

2. **After G2 (the #2785 due date belongs to a held follow-up outside this plan) and G1 is published** (plus 30 days if notice §20 applies, so mid-December 2026 at the earliest; UNVERIFIED): D0 → D0.5 decisions and purges → a fresh archive → full-snapshot D2 (Depot) → D3 rehearsals 1–2 (Depot), then rehearsal 3 (`migration-loader`).
3. **At the D3 exit:** the route decision (§13a, [decision 8](#decision-8)).
4. **Before D4:** G5 + G7 → the collMod via `ops-run` → the seeding archive → preview G6 split + D4-P (7–14 d) → production D4 ([decision 9](#decision-9)).
5. **Before the first production flip:** production G6, G8, the reverse mirror proven, and Scale at T-30.

**Incremental cost:**

- D3/D4 on Launch: ≈ $19/mo at 0.25 CU always-on.
- Scale: $40 / $81 / $162 per month at 0.25 / 0.5 / 1 CU, with the other project in the Neon org repriced ≈ 2.1×.
- Private Railway services: ≈ $10–25/mo together (bridge, compare, loader, ops-run; UNVERIFIED until sized).
- Storage: < $2/mo.

**First PR:** `feat(data-model): equivalence relation v1 over raw BSON`. It has no upstream dependency and needs no credentials, network, Mongo or Neon.

- **`packages/data-model` scaffolding:**
  - `package.json`: `@gogocash/data-model`, private, `bson` 7.3.1 exact, typescript/vitest per the `packages/brand-shell` template;
  - `tsconfig.json`.
- **Source:**
  - `src/bson-walk.ts`: an order-preserving element iterator that keeps duplicate names and never decodes strings;
  - `src/equivalence.ts`: `equivalentV1(a, b, {numericNormalizedPaths, topLevelKeyOrderWaived})` → `{relation:'v1', equal, diffs:[{path, kind, aType, bType}]}`, with no values;
  - `src/index.ts`.
- **Tests:**
  - `test/fixtures/raw-bson-writer.ts`: duplicate keys, invalid UTF-8, NUL, −0, NaN, Int32/Int64/Double, Binary subtype 4, `/a/sx`, Decimal128, out-of-range dates;
  - `test/equivalence.spec.ts`: a positive and a negative case per R1–R6;
  - `test/no-values.spec.ts`;
  - `test/banned-apis.spec.ts`.
- **Docs:** `docs/migration/adr-0001-equivalence-v1.md`.
- **Wiring:** the `.depot/workflows/ci.yml` packages job, `.githooks/pre-push`, and the workspace list in `scripts/ci-workflows.test.mjs`.
- **Acceptance:** `npm run typecheck -w @gogocash/data-model` and `npm run test -w @gogocash/data-model` green in CI and pre-push; `node --test scripts/ci-workflows.test.mjs` and `npm run knip` pass.

### 13a. Route decision criteria (decided at the D3 exit)

1. **Fidelity:** D2 has 0 failures under v1; 3 clean D3 rehearsals; `T_etl + T_verify` ≤ 1/3 of the freeze window.
2. **B feasibility:**
   - the calibration-spike P90 is ≤ 90 ew;
   - Railway → Neon RTT p95 is ≤ 5 ms from the actual region (UNVERIFIED);
   - a representative Nest request is ≤ 1.2× today's p95.
3. **Zero-loss exposure:** months of split field-group ownership (A) against ≈ 30 days of reverse mirror (B).
4. **Time to PG with PITR as system of record:** A ≈ month 29–36, against B = build + foundation.
5. **Cost:** dual-store months × (Neon + services + Railway).
6. **Capacity** and the port-tax trend.

**The options:**

- **A:** the [approved default](./approved-program.md#s5).
- **B′:** B, then the Workers strangler on the shared Neon DB. This needs a [Gate-1 re-decision](./approved-program.md#s15). The repositories stay Hyperdrive-safe (no advisory locks, session SET or PREPARE), and money transitions move into the [approved SECURITY DEFINER functions](./approved-program.md#s4-least-privilege).

D4 is mandatory for every route.

## 14. Verification (every result is PASS / FAIL / SKIPPED, with its run id)

- **Census:** `node scripts/migration/census.mjs` inside the drill. TS scripts: `npm run <script> -w gogocash-api` (i.e. `cd apps/api && node -r ./scripts/register-swc-runtime.cjs scripts/<x>.ts`).
- **Round-trip:** `npm run test:roundtrip -w @gogocash/data-model -- --snapshot <archive> --relation v1`, in the ephemeral Depot job only.
- **Full verify:** `node apps/sync-bridge/scripts/verify.mjs --suite full --relation v1`, covering counts, v1, money per value and per sum, id sets, constraints, orphans, indexed counts, anomalies, images and the G0 fingerprint diff.
- **Drills:** the erasure-replay drill; the dead-man drill; §14.2-A and §14.2-B.
- **Lint bans:** `float8::numeric`, `stableValue`, `JSON.stringify` in transforms, target-less `ON CONFLICT DO NOTHING`, `$out`/`$merge` on contracted collections, raw SQL writes outside the encoder.
- **Workspace wiring:** every new workspace (`@gogocash/data-model`, `@gogocash/money`, `@gogocash/db`, `apps/sync-bridge`) is added to the `ci.yml` packages job, `.githooks/pre-push` and the `ci-workflows.test.mjs` workspace list **in the same PR**.

### 14.1 Output contract

- Emit only `{namespace, path, BSON types, counts, HMAC-SHA-256(_id) with a per-run key}`, through custom reporters.
- Normalize value-like path segments.
- Tickets and waivers carry counts and HMAC ids only.
- Run the [approved W0 canary-token scan](./approved-program.md#s13-w0) of every sink.
- Redact logs the way `sanitise-log-url` does.

### 14.2 Conformance and chaos

**§14.2-A capture-assumption probes** (a Now item; no bridge; local rs0; run on 8.0.28 and on the production `server_version` from the newest archive prelude). Each probe asserts one behavior:

1. All events of one transaction share (lsid, txnNumber) and are contiguous.
2. How a transaction committed across `startAtOperationTime` is emitted.
3. Whether unordered `insertMany` events share a clusterTime on 8.x.
4. `$changeStreamSplitLargeEvent` fragments for a > 16 MB post-image.
5. Expanded events for create, createIndexes and collMod.
6. A `mongodump --oplog` under write load, then a restore: the first and last oplog ts bound every write missing from the scanned data.

**§14.2-B full suite** (`.depot/workflows/sync-bridge-conformance.yml`, before D4 and before every flip). It runs production's mongod version with `--replSet` (plus the SERVER-121912 workaround) and postgres:18 C.UTF-8, with afterStage hooks.

- **Capture and apply:**
  - `kill -9` at every stage; an ambiguous COMMIT; a compute restart mid-group; duplicate delivery;
  - 3 updates per transaction; insert→update and insert→delete; an 8.x batch;
  - a > 16 MB straddling transaction; a dump under load;
  - a start at `Timestamp(1,1)`;
  - missing images (delta rebuild);
  - DDL events;
  - split events (the 12 MiB spend job);
  - a 1.4M `updateMany` burst;
  - a global halt;
  - `RESEED_REQUIRED` after [W1](./approved-program.md#waves) has flipped.
- **Reverse mirror:**
  - out-of-order commits; two workers on one document; a link moving between users;
  - a null-null sparse collision; two users clearing email (→ `$unset`);
  - an echo race (V1, V2 before V1's echo → no false stray);
  - a stray script write on a split users document; a fence against a db-wide grant;
  - a CDC restart at `T_rb`;
  - a PG-owned identity null set while a Mongo money event on the same user is in flight → presence preserved and exactly one reverse write.
- **Fidelity:** raw-BSON fixtures; PG-native µs timestamps and new ObjectIds → mirror → compare = 0.
- **Ops:** SIGSTOP → page within 10 min; the re-seed runbooks end to end; canary manifest matched.
- **Model test:** a seeded randomized mix of transactions, bulk writes and failures.

## 15. What I will not do without your explicit go

- **Production actions.** No run against production Mongo (the census uses restored archives). No `collMod`, oplog resize, role change, fence, flip, cutover, purge or deletion; each is a Gate 2, executed through `ops-run` or by the Founder.
- **Data movement.** No production-derived byte processed before G1 + G2 (except [D-0](#d-0)'s value-free outputs), and no production credential before G2.
- **Where archives are processed.** Only in the ephemeral Depot job under the §2.3 controls, or in a private Railway migration service (`migration-loader`, `sync-bridge`, `compare`). Never on a laptop, in local Docker, or through `backup:restore-proof:local`.
- **AI and MCP.** No AI agent or MCP server, read-only ones included, gets access to `gogocash-prod`, rehearsal branches, restored archives or production Mongo. The Neon MCP is re-authorized scoped to `gogocash-preview`, and restored archives never listen on a port an MCP server targets.
- **Streams.** No stream opened at "now" or without an archive-derived start, and no dead-lettered event skipped without a ledger entry.
- **Approvals.** Every Gate-2 approval and "signed" item goes into the §2.2 ledger (signed commits).

## 16. Founder decisions (grouped by stage)

**Now:**

- <a id="d-0"></a>**D-0.** Keep the existing weekly drill on Depot on its current basis, adding only value-free outputs before G1 (recommended). Or pause the drill until G1.
- <a id="decision-2"></a>**2. AI/MCP scope.** Re-authorize the Neon MCP scoped to `gogocash-preview`, and ban agent/MCP access to production-derived data (recommended).

**Before D0:**

- <a id="decision-1"></a>**1. D0 timing.** D0 runs after G1 lists Depot and G2 passes, with no waiver. Only [D-0](#d-0)'s outputs run earlier.

**Before D3:**

- <a id="decision-3"></a>**3. `usermycashbacks` disposition** (with counsel). Migrate only rows that are linked or inside the notice window and purge or hold the rest (recommended), or migrate all 1.41M.
- <a id="decision-4"></a>**4. D0.5 purges.** `id_card`/`passport` purge-before-migrate; `withdrawalPassword`/`buyerToken` purge or exclude; the location and deletion date of the pre-apply dump.
- <a id="decision-5"></a>**5. Retention budget.** `BACKUP_RETENTION_DAYS=30` and the fate of the 2026-07-28 archive; final archive ≤ 60 d; lock ≤ 30 d. Or disclose longer windows.
- <a id="decision-6"></a>**6. Sign relation v1** (the Founder; the Founder also co-signs as finance unless an accountant is named).
- <a id="decision-7"></a>**7. Neon plan timing.** `gogocash-prod` on Launch for D3/D4; the org moves to Scale at T-30 (which reprices the other project in the Neon org).

**At the D3 exit:**

- <a id="decision-8"></a>**8. Route framing.** Evaluate B′ with §13a (recommended; the default stays A), or restrict the choice to A.

**Before D4:**

- <a id="decision-9"></a>**9. Production D4.** Approve it as a new deliverable after D4-P, or stop at the [approved P2 dry run](./approved-program.md#p2-dry-run).
- <a id="decision-10"></a>**10. Raw landing zone.** Adopt after the spike (recommended).
- <a id="decision-11"></a>**11. Compare credential.** A project-scoped Neon API key held only by the `compare` service (recommended), or the Founder runs the nightly branch step, or accept the fallback compare.
- <a id="decision-12"></a>**12. Money −0**, only if D0 finds any: `<f>_neg_zero` or a finance waiver, per field.

**Before a flip or cutover:**

- <a id="decision-13"></a>**13. G8.** Name and contract a second on-call human.
- <a id="decision-14"></a>**14. Postback hold storage.** Encrypted byte-exact replay through the unchanged handler (recommended).
- <a id="decision-15"></a>**15. Comms and make-good.** The T-24 h notice, and Missing Orders claims for purchases made during the window.
- <a id="decision-16"></a>**16. Route C stop date.**

## 17. How this reconciles with the approved program

The approved program is committed as [approved-program.md](./approved-program.md).

| Topic                | Approved                                                                                 | Resolution here                                                                                                                     |
| -------------------- | ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Preview first        | [Preview lane only](./approved-program.md#fixed-decisions)                               | D4-P first; production D3 = the [approved P2 dry run](./approved-program.md#p2-dry-run); production D4 by [decision 9](#decision-9) |
| Workers rewrite      | [A fixed decision](./approved-program.md#fixed-decisions)                                | A is the default; B/B′ re-open it explicitly at the D3 exit                                                                         |
| Money                | [Scaled integers, anomalies logged, ETL never re-rounds](./approved-program.md#s4-money) | Lossless numeric until the owning wave, then minor units; the anomalies table from D0                                               |
| src_ts               | [Per field group](./approved-program.md#s4-schema)                                       | Per group on split tables, with per-group metadata ownership                                                                        |
| Loop suppression     | [`session_user='bridge_rw'`](./approved-program.md#s4-sync-bridge)                       | Superseded by ownership, column grants and column-diff enqueue (ADR)                                                                |
| Bridge lifetime      | [Never left running indefinitely](./approved-program.md#s2)                              | Route C has a stop date                                                                                                             |
| Credential gate      | [No new credential](./approved-program.md#p0-hard-gate) until #2785                      | Strict G2 for production; W-1 (`w-1-synthetic-only-preview-waiver`) synthetic-only preview; [D-0](#d-0) limited to value-free outputs |
| Scale timing         | [At P11 entry](./approved-program.md#p11)                                                | Launch for D3/D4; Scale at T-30                                                                                                     |
| Rollback windows     | [14 d preview / 30 d production and W7](./approved-program.md#s14-rollback-windows)      | Adopted                                                                                                                             |
| Transaction clusters | [Never split](./approved-program.md#s5-rules)                                            | A global halt or the raw zone; waves = clusters                                                                                     |
| Shadow reads         | [≥ 99.5% at wave exits](./approved-program.md#waves)                                     | §9.5 for both routes                                                                                                                |
| Erasure              | [Orchestrator, ledger, inventory](./approved-program.md#cross-wave-erasure)              | Both routes, plus I5b, I9 and §11.2                                                                                                 |
| DR                   | [Rewind the bridge checkpoints](./approved-program.md#s10-dr)                            | `sync.checkpoint_history`, plus the per-group re-seed                                                                               |
| Bridge budget        | [10–12 ew](./approved-program.md#p2-bridge)                                              | Forward 5/7 + reverse 4/6 + raw 1/2 + compare 0.5/1; replaces [P2](./approved-program.md#p2), not additive                          |

## Errata (2026-10-01)

Corrections found after the review. They are recorded here instead of rewriting reviewed text. Code facts were checked at `99f469d1f`.

1. **G5 ordering.** §2.1 G5 says to apply `replSetResizeOplog` "now", and §13 step 4 lists "G5 + G7 → the collMod via `ops-run` → the seeding archive → preview G6 split + D4-P → production D4". §7.6 governs: D4-P runs on preview before any production collMod or production oplog Gate 2. The "now" in G5 describes when the setting takes effect (immediately, until the next restart), not when it is scheduled.
2. **Maintenance error code.** §9.2 and §13 write the code as `maintenance`. The adopted contract (founder decision D3) is `MAINTENANCE`. Writes answer 503 with `retry_after_seconds` and a `Retry-After` header. The mint and click-out family answers 504, never 503, because installed apps read a mint 503 as a frozen shop. `POST /auth/refresh` is exempt from the guard (#3040).
3. **Transaction sites.** §1, §7.6 and §9 count 47 `withTransaction` sites. There are 51 real sites in 30 non-spec files under `apps/api/src`, plus the test double in `apps/api/src/daily-checkin/testing/fake-mongo.ts` that the tx-sites sweep also counts: 52 in 31 files, which matches the per-file counts in [tx-sites.md](./tx-sites.md).
4. **`withdraw.service.ts` citations.** The two `$exists:false` payout filters cited in "What the reviews changed" as `withdraw.service.ts:6276, 6455` are now at `withdraw.service.ts:5615` and `:5794` (`legacy_rank_payout_completed_at: { $exists: false }`). The file has 6,141 lines.
5. **Other drifted citations.** `user.service.ts:1686-1691` (§1) is now analytics error logging; the MyCashback settlement notes it points to are at `user.service.ts:1729-1742`. Both `quest-task-progress.service.ts` ranges in "What the reviews changed" have drifted: `708-716` is now constructor injection, and `1236-1247` is now the end of a return-object literal and a #2586 doc comment. The repeated writes they cite are now at `quest-task-progress.service.ts:796-804` (`applyOutboxInSession` inserts the ingestion row as `processing`, then sets its final status at `:925-929` in the same session) and `:1377-1388` (`acquireAwardCapacity` increments `quest_task_award_lock_seq` on the beneficiary). Re-find them by method name before citing them again.
6. **Ledger signatures.** §2.2 counts a ledger entry only if its commit is signed by the Founder's key, and has `check:provenance` verify the signer. Neither works as written: squash merges replace commit signatures, and `check:provenance` exits 0 without checking anything when `PROVENANCE_EVENT` is not a lane push or a scheduled audit, which includes every pull request. Decision D5 (adopted 2026-10-01 on the owner's go; built in #3043) replaces it with a detached SSH signature over each ledger entry, verified per entry by `scripts/check-migration-ledger.mjs` in the DevSecOps provenance job; automerge refuses ledger PRs. Until the founder registers the signing key in [the ledger](./ledger/README.md), no ledger entry meets §2.2's signer requirement.
7. **Schema counts** (§1, non-spec `apps/api/src`). `createForClass` is in 166 files with 200 calls (the plan says 161 files). `autoIndex:false` is in 77 files (76). `default: null` appears 140 times in 37 schema files (125 in 34). `timestamps: true` is declared in 144 schema files (the plan says 141 schemas); a plain grep finds 146 files because 2 non-schema files mention it only in comments. The raw `.collection('<name>')` count depends on scope; #3044 records it.
8. **G2 branch protection (founder decision D6).** G2 describes approved H0 step 3 as "squash-only merges; no force-push or deletion on main/preview/production; PRs required", while the approved step says "no force-push, PRs required". Both texts are kept as reviewed, but G2 checks neither list. Requiring PRs on `preview` and `production` would block `promote.yml`, which fast-forwards both lanes with a direct `git push`, and neither text rules out an admin bypass. G2 checks the adopted D6 settings instead:
   - `main`: PRs required, squash-only merges, `enforce_admins` on, no force-push or deletion.
   - `preview` and `production`: pushes restricted to a dedicated machine identity, so the promote fast-forwards keep working; `enforce_admins` on; no force-push or deletion.
   - Both classic branch protection and the `bypass_actors` of every ruleset that targets these branches are checked. A bypass in either fails G2.
   - The evidence covers all three branches, not only `main`: the `branches/<branch>/protection` call returns 200 with these settings for `main`, `preview` and `production`, and the rulesets that target them are recorded with their `bypass_actors`.
9. **Approved program.** The §13 "Now" item that commits the approved program is done by #3048.
10. **Database vendor (2026-10-02).** The founder replaced Neon with PlanetScale Postgres 18, an HA cluster (primary plus two replicas) in AWS Singapore, reached through Hyperdrive ([Amendment A1](./approved-program.md#amendment-a1) in the approved program). Neki and Vitess are rejected; Neon is the fallback. The reviewed text is kept. Where it names Neon, read it as follows; anything marked UNVERIFIED in Amendment A1 stays unverified until its P0 spike runs.
    - **Title and §10** ("→ Neon Postgres", "a continuously verified Neon copy"), "What the reviews changed" ("no production Neon credential"), §13 ("needs no credentials, network, Mongo or Neon") and §13a B′ ("the shared Neon DB"): the vendor name only. Read "PlanetScale Postgres".
    - **§2.1 G1** ("the Databricks, Inc. (Neon) DPA"; the notice "lists **Neon**"): the database vendor's DPA, and the notice lists PlanetScale. If the database is billed through Cloudflare, the contracting party is UNVERIFIED and counsel decides it (#3031).
    - **§2.1 G3** ("`gogocash-prod` project on the current Launch plan", "PG 18, scale-to-zero off, `main` protected", "a neonctl checklist", "no IP Allow on Launch", "The org moves to Scale at T-30"): a `gogocash-prod` PlanetScale database, created through the route decided at G3 (Cloudflare-billed or direct), with major version 18 selected (create-screen default 18.6) because new PlanetScale databases default to 18. The SQL-created roles, `sslmode=verify-full` and the role-manifest diff are unchanged. There is no org-wide repricing; the database moves to its P0-sized SKU at T-30 (#3024). Only administrators can delete a PlanetScale production branch; whether it can be protected further is UNVERIFIED and recorded at G3.
    - **§2.1 G6 note** ("On Neon, the fence is REVOKE … plus `pg_terminate_backend`"), **§2.1 G7** ("a Neon usage alert") and **§2.2** ("Neon's operation log"): the same fence SQL, checked by spike S7; an alert on storage, backup and egress extras; and the ledger records CLI or API JSON output until a PlanetScale audit log is proven.
    - **§2.3** (`migration-loader` holds the password of one `rehearsal-*` branch; `compare` holds "a project-scoped Neon API key") and **§16 decision 11**: a PlanetScale branch, and a PlanetScale service token whose scoping is UNVERIFIED. A restore resets role passwords, so the token or the runbook must also set the role password on each restored branch.
    - **§4** ("Neon's default is C.UTF-8"): no change; `COLLATE "C"` is pinned anyway.
    - **§6 rehearsal 3** ("`neonctl branches create … --expires-at`", "A daily check fails on any branch without `expires_at`"), **§7.6** ("a restricted branch covered by the DPA") and **§9.4** ("a Neon branch" for rehearsals; "Outside the Neon maintenance window"): a PlanetScale branch created from a backup, with a daily check that fails on any rehearsal branch older than 7 days (it replaces the check for a missing `expires_at`). PlanetScale has currently disabled maintenance windows for Postgres; how updates are applied is recorded at G3. Branch timing is spike S5 (#3022).
    - **§7.2** (WAL and PITR growth "fits the budget"): measured as disk and backup growth, spike S8 (#3019).
    - **§7.3** ("D3 load into a new branch … promote"): load into a new database or branch, verify, then switch the Hyperdrive configs. The rule "Never promote a branch over PG-owned tables" stands (#3020).
    - **§7.4** ("Branch at its `lsn_before`", "Set Neon history ≥ 2 days", `pg_current_wal_insert_lsn()` "on Neon"): redesigned in #3017 around a point-in-time restore checked against the restored `sync.checkpoint_history`, as Amendment A1 describes. The PITR window stays ≥ 2 days, which is the PlanetScale default; every restore point is at least 5 minutes old.
    - **§7.7** ("Neon has no DocumentDB extension"): FerretDB stays rejected for its missing transactions alone.
    - **§8 step 2 and §9.4 T-60** ("a barrier-consistent branch"): a point-in-time restore that must finish inside the window, to a barrier at least 5 minutes old; spike S4 measures it before the route decision.
    - **§11.1 and §12** ("Neon history", "Pre-flip Neon snapshot", "Deleted Neon projects stay recoverable for 7 days", "**Neon.** Launch history in D3/D4; Scale 30-day PITR from T-30"): the PlanetScale PITR window (default 2 days, longer only with a custom backup schedule recorded at G3, which can add charges), backups, and deleted-database recovery and residual copies (UNVERIFIED until the G3 checklist records them) (#3028).
    - **§13 cost** ("D3/D4 on Launch", "Scale: $40 / $81 / $162") and **§13a cost** ("Neon + services + Railway"): read the cost rows in Amendment A1. **§13 step 5** and **§16 decision 7** ("Scale at T-30", "Neon plan timing"): the production database moves to its P0-sized SKU at T-30.
    - **§13a** ("Railway → Neon RTT p95 is ≤ 5 ms"): Railway → PlanetScale, still UNVERIFIED, spike S1.
    - **§14.2** ("a compute restart mid-group"): a primary failover mid-group (#3018).
    - **§15 and §16 decision 2** ("The Neon MCP is re-authorized scoped to `gogocash-preview`"): a PlanetScale MCP only if it can be limited to the preview database; otherwise none. The ban on agent access to production-derived data is unchanged.
    - **§17** ("Scale timing"): as for decision 7 above.
11. **I3 register count (founder decisions on #3022, 2026-10-04).** §0 I3 says "`count(sync.money_conversion_anomalies)` = the audit's `not_exact_at_scale`". That count also includes numeric strings, which the register never holds, because the register holds money doubles in typed cells only. Read I3's last sentence as follows. The D3 verify's anomaly reconciliation (#3022) is built this way.
    - **What is compared.** The register is compared with the census money rules (scan 8) per (collection, path, `residue_class`). On the census side the input is the double-only residue buckets (`le_1e_7`, `le_1e_6`, `gt_1e_6`), plus NaN and ±Infinity, which count against the register rows with a NULL `residue_class`. `not_exact_at_scale` itself is not compared. Neither are Decimal128 values, which are not doubles, nor money paths that the model keeps only in their ejson fidelity column, which `toPg` never registers. There are none since #3026 gave `rewardlists.data.*.reward`, a mixed-type field, a derived numeric that `toPg` registers. The verify reports the census counts on such paths as `untyped`.
    - **Exact where judged.** The comparison is exact wherever the census and `toPg` read every row's currency at one scale.
    - **Bounded where not.** On a by-field path, the census leaves a missing, null or unrecognised currency unjudged (`scale_unchecked`). It also judges a case or space variant, or a market currency such as VND, at a scale different from `toPg`'s, because `toPg` reads a missing currency as THB and any other non-exact code at the contract's scale. On such a path, the register may differ from the census by at most the number of those rows. The verify reports that number, value-free, as `currency_unjudged`. I3's per-value check still checks every register row under the "missing = THB" rule.
    - **`census.json` cross-check.** `scripts/migration/lib/i3-census-cross-check.mjs` compares an already-loaded money-conversion anomaly register with the census money-rule residue buckets per (collection, path, `residue_class`), exact where judged and bounded by `currency_unjudged` otherwise, and reports `untyped` paths without comparing them. `scripts/migration/test/i3-census-cross-check.test.mjs` covers that, including a tampered residue count. `census.json` records the archive identity (`scripts/migration/lib/archive-identity.mjs`, `scripts/migration/test/archive-identity.test.mjs`): the key's shape, a caller-supplied sha256, the prelude `server_version`, and the first and last oplog timestamps. A real-archive census still waits on the founder drill.
12. **Postgres major version (2026-10-06 11:22 ICT).** Amendment A1 chose PlanetScale as vendor on 2026-10-02 with Postgres 17. [Amendment A1.10](./approved-program.md#amendment-a110) records the founder's decision to use **Postgres 18** (PlanetScale create screen **18.6**) for G3. Read every G3/D4-P "select 17 explicitly" instruction as "take 18 / 18.6; do not select 17". Throwaway CI images follow that pin. PGlite 0.3.16 stays PostgreSQL 17.5.
13. **Ledger signatures (D5 waived, 2026-10-06).** Founder decision 2026-10-06 11:38 ICT, quoted exactly: "skip signature and merge". Detached SSH signatures (D5, #3043) are no longer required. A ledger entry counts as approved when the founder merges the pull request that contains it. `scripts/check-migration-ledger.mjs` still checks fields, value rules and G7 PASS math; it does not require a `.sig` or a registered signer. `allowed_signers` and optional detached signatures remain in the tree for a future re-enable.
14. **G1 privacy notice (2026-10-06).** Founder (Kunanon) decided not to consult legal counsel on the privacy notice. He supplies the privacy-notice facts and publishes the revision himself. G1 executor is Founder. Merge of the filled ledger PR is the approval (signatures waived 6 Oct 2026 under D5). Read §2.1 G1 "Founder (+ Counsel)" and "a counsel memo saying it doesn't" as founder-filled facts. Errata 10's "counsel decides" the Cloudflare-billed DPA counterparty is the founder. The [G1 checklist](./g1-checklist.md) is the runbook.
15. **Census inventory after #3332 and #3368 (2026-10-07).** Code now includes collection `fx_rate_snapshots` (last-good FX rates; contract v2 optional `period` is the BOT published day, `source` required) and pending state `conversions.ingest_fx_pending` (SEA orders stored Pending in original currency until a USD rate is available). The approved program's 108-collection count in §1 is the 2026-09-27 snapshot; D0 reconciles. Both belong in the #3029 census and map to `money_core` (W7). See [census.md](./census.md#code-inventory-after-3332-2026-10-07) and [data-contracts.md](./data-contracts.md).
