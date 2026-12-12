# Neon PostgreSQL 19 Production Cutover Runbook & Go/No-Go Checklist (`#6438`)

Canonical execution runbook for **Stage 4 Switch (`#6440`)** from Railway MongoDB `rs0` to Neon PostgreSQL 19 (Singapore). Every numbered step names an explicit **Owner**, **Command**, **Pass Check**, and **Abort / Rollback**.

> [!CAUTION]
> **Production Protection Rule (`#6438`):** Production environments and databases are founder-protected. Never print or commit connection strings, passwords, or encryption keys — reference secrets strictly via environment variable names or `_FILE` paths (`chmod 600`), and obtain explicit Founder `"go"` authorization before every production mutation step.

---

## 1. Go / No-Go Gate Table

All gates below MUST be **GO** before entering `T-24h`. Any **NO-GO** halts the switch with Railway MongoDB remaining primary.

| Gate                                                 | Ticket / Source   | Required Evidence                                                                                                                                                                                                                                | Owner                          | Status |
| ---------------------------------------------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------ | ------ |
| **Gate A (Legal & Privacy)**                         | `#6435` / `#6351` | Updated Privacy Notice (Singapore Neon PG 19 + R2 encrypted backup disclosure) and Neon DPA signed off by Founder                                                                                                                                | Founder                        | `[ ]`  |
| **Gate B (Latency & Load)**                          | `#6437` / `#6432` | Neon preview `p50`/`p95`/`p99` query latencies and `EXPLAIN` plans pass `scripts/migration/speed-limits.json` via `scripts/migration/speed-benchmark.mjs`                                                                                        | Backend Platform               | `[ ]`  |
| **S4.2 Readiness Check**                             | `#6439`           | `scripts/migration/neon-prod-readiness-check.mjs --mode=pre-cutover --check-db` outputs `PASS` for env vars, `sslmode=verify-full&channel_binding=require`, role model (`verifyRolePrivileges`), encryption keys, alerts, and applied migrations | Backend Platform               | `[ ]`  |
| **`origin/production` Sync**                         | Release Ops       | `origin/production` points to the tested release commit carrying all Stage 2/3/4 migration & runtime parity fixes (verified green on Depot CI)                                                                                                   | Release Shepherd               | `[ ]`  |
| **Neon PG 19 `production` Migrated**                 | `#6409` / `#6433` | All SQL migrations applied (`npm run pg:migrate`) and least-privilege roles provisioned via `scripts/migration/postgres-roles.mjs` (no IP allow list: Option B)                                                                                  | Backend Platform               | `[ ]`  |
| **Stage 3 Rehearsal & Fresh-Reader Preview Dry Run** | `#6434` / `#6438` | Forward & reverse rehearsals (`scripts/migration/stage3-rehearsal.mjs`) passed AND an independent fresh reader completed every step below on `preview` with Founder sign-off                                                                     | Independent Operator + Founder | `[ ]`  |

---

## 2. Ordered Switch Phases

### T-24h: Pre-Cutover Readiness & Backup Verification

1. **Confirm `origin/production` sync and S4.2 pre-cutover readiness**
   - **Owner:** Backend Platform Lead
   - **Command:** `git fetch origin production && git rev-parse origin/production && node scripts/migration/neon-prod-readiness-check.mjs --mode=pre-cutover --check-db --rotation-owner=<owner> --rotation-date=<YYYY-MM-DD> --json`
   - **Pass Check:** Exit `0` with all checks `PASS` (`POSTGRES_PRODUCTION_ENABLED` still off/unset, `sslmode=verify-full`, `channel_binding=require`, `server_version_num >= 190000`, `DB_ROLES` passing `verifyRolePrivileges` for the runtime roles, migration count matching repo SQL files).
   - **Abort / Rollback:** Stop cutover scheduling immediately; resolve failing `FAIL`/`MISSING` checks on `preview`/staging before re-running readiness.

2. **Verify offsite backups and run clean PostgreSQL 19 restore drill**
   - **Owner:** Infra / Backup Owner
   - **Command:** `bash scripts/backup/mongo-r2-backup.sh && bash scripts/backup/postgres-r2-backup.sh --dump`, download the uploaded `.dump.enc`, `.sha256`, and `.meta.json` from R2 (`POSTGRES_BACKUP_R2_BUCKET`) to `<local-enc-path>`, then run `bash scripts/backup/postgres-r2-backup.sh --check-freshness --max-age-hours=26 --enc-path=<local-enc-path> && node scripts/backup/postgres-restore-drill.mjs --drill --enc-path=<local-enc-path>`
   - **Pass Check:** Both MongoDB and Postgres R2 archives upload cleanly with `.sha256` sidecars, freshness passes `< 26h`, and `postgres-restore-drill.mjs` emits `status: "PASS"` with exact table row and SHA-256 checksum parity (matching [docs/RECOVERY.md](../RECOVERY.md)).
   - **Abort / Rollback:** Abort cutover if either backup or restore drill fails; fix R2 credentials/dump integrity and repeat drill before proceeding.

3. **Apply schema migrations, least-privilege roles, and 72h reverse-capture triggers on Neon PG 19 `production`**
   - **Owner:** Backend Platform Lead (on Founder `"go"`)
   - **Command:** `POSTGRES_PRODUCTION_ENABLED=1 POSTGRES_URL="$(cat "$POSTGRES_MIGRATOR_DIRECT_URI_FILE")" npm run pg:migrate:dry -w gogocash-api && POSTGRES_PRODUCTION_ENABLED=1 POSTGRES_URL="$(cat "$POSTGRES_MIGRATOR_DIRECT_URI_FILE")" npm run pg:migrate -w gogocash-api -- --apply --confirm-target=<pg-host>/<db>` (one-off shell env only using the direct non-`-pooler` `gogocash_migrator` URI so `runMigrations` holds its session advisory lock while Railway runtime `POSTGRES_PRODUCTION_ENABLED` stays off until Step 13), set up roles per [docs/runbooks/postgres-access-and-rotation.md](postgres-access-and-rotation.md), and install reverse triggers via `REPLAY_PG_URI_FILE=<pg-secret-file> REPLAY_MONGO_URI_FILE=<mongo-secret-file> node scripts/migration/pg-to-mongo-reverse-replay.mjs --install-triggers --confirm-target=<mongo-host>` (per [docs/runbooks/postgres-reverse-replay.md](postgres-reverse-replay.md) / `#6429`; `--confirm-target` must match the **MongoDB** host).
   - **Pass Check:** Zero pending migrations remain, `gogocash_api_a` / `gogocash_api_b` / `gogocash_worker` lack DDL privileges (`42501`), and `pg_reverse_write_log` triggers are ready while production API still serves from MongoDB.
   - **Abort / Rollback:** Drop any partial migration branch in Neon and re-provision clean `production` branch from Neon snapshot; MongoDB remains live and untouched.

4. **Publish T-24h member maintenance notice and verify Postgres alerting channels**
   - **Owner:** Member Support / Ops Lead
   - **Command:** Post EN/TH/VI notice from Section 4 (`LINE OA` / web notice) and confirm alert webhook/heartbeat targets from [docs/runbooks/postgres-alerts.md](postgres-alerts.md) report `ok`.
   - **Pass Check:** Notices published across scheduled channels and test alert sink verified reachable without printing secrets.
   - **Abort / Rollback:** Postpone maintenance window notice if any Gate A/B or readiness blocker reopens before T-15m.

---

### T-15m: Pre-Freeze Guardrails & Callback Hold Arm

5. **Engage withdrawal & settlement emergency brakes (`WITHDRAWALS_ENABLED=false`, `WITHDRAWAL_SETTLEMENTS_ENABLED=false`)**
   - **Owner:** Incident Commander / Founder
   - **Command:** Set `WITHDRAWALS_ENABLED=false` and `WITHDRAWAL_SETTLEMENTS_ENABLED=false` on Railway `gogocash-api` (via Railway dashboard / scoped CLI on Founder `"go"`) and verify `GET /health` returns `200` while payout signing and `on_chain_signature` reservation routes return `503`.
   - **Pass Check:** `scheduler-ownership` boot log shows `withdrawals=false` and `WITHDRAWAL_SETTLEMENTS_ENABLED=false`; in-flight payout queue drains to `0` active broadcasts and zero new `on_chain_signature` reservations can be issued.
   - **Abort / Rollback:** Restore `WITHDRAWALS_ENABLED=true` and `WITHDRAWAL_SETTLEMENTS_ENABLED=true` if cutover is cancelled before T-0 freeze.

6. **Disable background schedulers on Railway (`gogocash-worker` / `gogocash-api`)**
   - **Owner:** API & Scheduler Owner
   - **Command:** Set `CRON_ENABLED=false` and `QUEST_TASK_V2_ENABLED=false` (scale down/stop `gogocash-worker`) so zero scheduled jobs write during the freeze window.
   - **Pass Check:** Boot/container status confirms zero active cron holders and zero `scheduler_locks` lease renewals in progress.
   - **Abort / Rollback:** Re-enable `CRON_ENABLED=true` and `QUEST_TASK_V2_ENABLED=true` on Railway Mongo-backed worker if aborting before T-0.

7. **Arm Cloudflare callback-hold worker (`FREEZE_HOLD_ACTIVE=1`, `HOLD_STORE_DO`)**
   - **Owner:** Edge / Cloudflare Owner
   - **Command:** Verify callback-hold tests (`node --test scripts/migration/callback-hold/callback-hold.test.mjs scripts/migration/callback-hold/callback-hold-do.test.mjs`), deploy/confirm `gogocash-callback-hold` (`scripts/migration/callback-hold/worker.mjs` + `scripts/migration/callback-hold/hold-store-do.mjs` with `HOLD_STORE_DO` Durable Object binding and `HOLD_ADMIN_TOKEN` / `HOLD_ENCRYPTION_KEY` secrets), flip `FREEZE_HOLD_ACTIVE=1`, and query `GET /__hold/status` with `Authorization: Bearer $HOLD_ADMIN_TOKEN` following [docs/runbooks/callback-hold-freeze.md](callback-hold-freeze.md).
   - **Pass Check:** Probe to held callback route returns `202 Accepted` with `{ "status": "held", "seq": ... }` and encrypted payload in `HOLD_STORE_DO` (zero plaintext reflection), and `GET /__hold/status` reports `{ "freezeHoldActive": true, "heldCount": ... }`.
   - **Abort / Rollback:** Drain any already-held records via `POST /__hold/replay` (with `Authorization: Bearer $HOLD_ADMIN_TOKEN`) against live Mongo-backed API, confirm `heldCount === 0`, and set `FREEZE_HOLD_ACTIVE=0`.

---

### T-0 Freeze & Copy: Write Stop, ETL Copy, and Exact Parity

8. **Enable Cloudflare maintenance mode for member & admin write surfaces**
   - **Owner:** Edge / Cloudflare Owner
   - **Command:** Enable edge maintenance rule (`503` maintenance response on `app.gogocash.co`, `admin.gogocash.co`, and non-callback `api.gogocash.co` routes while preserving callback-hold routes).
   - **Pass Check:** Member/admin web routes serve the maintenance page; callback routes still return `202 Accepted` from `gogocash-callback-hold`.
   - **Abort / Rollback:** Disable Cloudflare maintenance rule only after rolling back `FREEZE_HOLD_ACTIVE` and confirming MongoDB `rs0` is writable.

9. **Run `#6485` signature reservation census before freezing MongoDB `rs0`**
   - **Owner:** DB & Migration Owner
   - **Command:** `MONGO_URI="$(cat "$FREEZE_MONGO_URI_FILE")" node scripts/ops/signature-reservation-census.mjs --confirm-target=<hosts>/<database>`
   - **Pass Check:** Output reports `openCount === 0` (`status: 'pending'` across `issued|expired_unverified|executed_unclaimed`).
   - **Abort / Rollback:** **ABORT** if `openCount > 0`: do NOT freeze `rs0`; keep `WITHDRAWALS_ENABLED=false` and `WITHDRAWAL_SETTLEMENTS_ENABLED=false` until chain reconciliation (`#6485` Part 2) clears every open reservation.

10. **Freeze Railway MongoDB `rs0` against all writes (`freeze-runner.mjs`)**
    - **Owner:** DB & Migration Owner (on Founder `"go"`)
    - **Command:** `FREEZE_MONGO_URI_FILE=<secret-file> FREEZE_HOLD_SECONDS=3600 node scripts/migration/freeze-runner.mjs --confirm-target=<mongo-host>`
    - **Pass Check:** Output confirms `stepDown` + `replSetFreeze` active, probe write refused (`NotWritablePrimary`), and full collection read succeeds on `secondaryPreferred` (leave terminal running to renew every 2s).
    - **Abort / Rollback:** Run `FREEZE_MONGO_URI_FILE=<secret-file> node scripts/migration/freeze-runner.mjs --abort --confirm-target=<mongo-host>` after stopping the renewal process, then restore schedulers and lift maintenance.

11. **Execute idempotent MongoDB -> Neon Postgres streaming copy (`mongo-to-pg-copy.mjs`)**
    - **Owner:** DB & Migration Owner
    - **Command:** `COPY_MONGO_URI_FILE=<mongo-secret-file> COPY_PG_URI_FILE=<pg-secret-file> node scripts/migration/mongo-to-pg-copy.mjs --confirm-target=<pg-host>`
    - **Pass Check:** All `193` MongoDB collections / `204` `CORE_TABLE_ORDER` Postgres tables complete with zero unretried errors, and checkpoint log reports `status=complete` without printing any URI or PII.
    - **Abort / Rollback:** On unrecoverable copy failure, stop copy, run `freeze-runner.mjs --abort --confirm-target=<mongo-host>` to restore MongoDB primary, and follow Section 3 abort path (Neon has zero live traffic).

12. **Execute exact parity verification (`verify-mongo-pg-parity.mjs`)**
    - **Owner:** DB & Migration Owner
    - **Command:** `COPY_MONGO_URI_FILE=<mongo-secret-file> COPY_PG_URI_FILE=<pg-secret-file> node scripts/migration/verify-mongo-pg-parity.mjs --confirm-target=<pg-host>`
    - **Pass Check:** Per-table row counts, unique keys, foreign keys, 100% per-member satang/point sum invariants, and `verifySignatureReservations` parity on `withdraws` report **`0` discrepancies (`PASS`)**.
    - **Abort / Rollback:** **Mandatory abort on ANY non-zero diff:** do NOT flip `DATA_STORE`; abort freeze (`freeze-runner.mjs --abort`), resume MongoDB `rs0` writes, replay held callbacks to MongoDB (`POST /__hold/replay`), and investigate diff offline.

---

### Switch & Smoke: Flip Production Store to Neon PG 19

13. **Switch Railway `gogocash-api` and `gogocash-worker` to Neon Postgres**
    - **Owner:** Incident Commander / Founder (explicit `"go"`)
    - **Command:** Set `DATA_STORE=postgres`, `POSTGRES_PRODUCTION_ENABLED=1`, `POSTGRES_URL` (`?sslmode=verify-full&channel_binding=require`, role `gogocash_api_a` for API and `gogocash_worker` for worker), keeping `WITHDRAWALS_ENABLED=false` and `WITHDRAWAL_SETTLEMENTS_ENABLED=false` initially, and run `node scripts/migration/neon-prod-readiness-check.mjs --mode=cutover --check-db --rotation-owner=<owner> --rotation-date=<YYYY-MM-DD> --json`.
    - **Pass Check:** Readiness reports `PASS` (its `DB_ROLES` check verifies `gogocash_api_a` and `gogocash_worker`, the default runtime roles; after a rotation, name the live API login with `--runtime-roles=<api login>,gogocash_worker`), and `gogocash-api` boots with `store=postgres` and zero `POSTGRES_URL` validation errors.
    - **Abort / Rollback:** Revert `DATA_STORE=mongo`, remove `POSTGRES_PRODUCTION_ENABLED`, abort MongoDB freeze (`freeze-runner.mjs --abort`), and reboot `gogocash-api` on MongoDB `rs0` (zero Postgres member writes have happened yet).

14. **Run targeted production smoke checks and enable schedulers on `gogocash-worker` only**
    - **Owner:** API & Scheduler Owner + Fresh Verification Lead
    - **Command:** Verify `GET /health` (`200`), auth login/session, home catalog, wallet balance read, Shop Now click mint, and admin read route; then start `gogocash-worker` with `CRON_ENABLED=true`, `QUEST_TASK_V2_ENABLED=true`.
    - **Pass Check:** All smoke endpoints return expected `2xx` shapes (`x-railway-*` present, zero `5xx`), and boot log confirms single-stack `scheduler-ownership legacy_crons=true quest_v2=true`.
    - **Abort / Rollback:** If any smoke check fails, stop `gogocash-worker` immediately and execute Section 3 rollback (`pg-to-mongo-reverse-replay.mjs` if any test write occurred, then revert `DATA_STORE=mongo`).

15. **Re-enable withdrawals & settlements (`WITHDRAWALS_ENABLED=true`, `WITHDRAWAL_SETTLEMENTS_ENABLED=true`) and verify all 7 Postgres alerts**
    - **Owner:** Incident Commander / Founder (explicit `"go"`)
    - **Command:** Set `WITHDRAWALS_ENABLED=true` and `WITHDRAWAL_SETTLEMENTS_ENABLED=true` on `gogocash-api`, verify `getSign` / payout check healthy, and confirm all 7 alerts in [postgres-alerts.md](postgres-alerts.md) report `ok`.
    - **Pass Check:** `scheduler-ownership` shows `withdrawals=true`, all 7 alerts (`pg.connection_errors`, `pg.pool_exhausted`, `pg.slow_statement`, `pg.serialization_retries`, `pg.compute_restart`, `pg.storage_or_cost_budget`, `pg.scheduler_lock_owner`) are `ok`.
    - **Abort / Rollback:** Immediately set `WITHDRAWALS_ENABLED=false` and `WITHDRAWAL_SETTLEMENTS_ENABLED=false` on any payout anomaly and trigger Section 3 rollback if DB state or latencies breach thresholds.

---

### Unfreeze & Replay: Lift Freeze, Drain Held Callbacks, and Verify

16. **Lift Cloudflare edge maintenance mode**
    - **Owner:** Edge / Cloudflare Owner
    - **Command:** Remove Cloudflare maintenance rule on `app.gogocash.co`, `admin.gogocash.co`, and `api.gogocash.co`, keeping `FREEZE_HOLD_ACTIVE=1` temporarily until held queue drains.
    - **Pass Check:** Live web and API routes serve members normally (`200`), while partner callbacks continue landing safely in `HOLD_STORE_DO` until drain completes.
    - **Abort / Rollback:** Re-enable Cloudflare maintenance rule immediately if elevated `5xx` or auth failures occur, and evaluate Section 3 rollback.

17. **Replay held partner callbacks in strict arrival order and clear freeze (`FREEZE_HOLD_ACTIVE=0`)**
    - **Owner:** Edge / Cloudflare Owner + API Owner
    - **Command:** Invoke `POST /__hold/replay` with `Authorization: Bearer $HOLD_ADMIN_TOKEN` against `gogocash-callback-hold` (`HOLD_STORE_DO` -> `https://api.gogocash.co`) per [callback-hold-freeze.md](callback-hold-freeze.md), confirm `GET /__hold/status` reports `heldCount === 0`, then set `FREEZE_HOLD_ACTIVE=0`.
    - **Pass Check:** `POST /__hold/replay` returns `{ replayed, remaining: 0, haltedOnStatus: null }`, `GET /__hold/status` confirms `{ "freezeHoldActive": false, "heldCount": 0 }`, zero `5xx` halts occur, and subsequent live partner callbacks pass through directly to Postgres-backed API.
    - **Abort / Rollback:** If replay halts on non-`2xx` / `5xx`, leave `FREEZE_HOLD_ACTIVE=1` (order preserved in `HOLD_STORE_DO`), diagnose failing endpoint or roll back via Section 3 before replaying to MongoDB.

18. **Enforce read-only warm buffer on Railway MongoDB `rs0` (`#6441`) and confirm 72h reverse capture**
    - **Owner:** DB & Migration Owner
    - **Command:** Lock Railway MongoDB `rs0` application roles/mode to read-only warm standby (`#6441`) before terminating `freeze-runner.mjs` renewal, and verify `pg_reverse_write_log` (`docs/runbooks/postgres-reverse-replay.md`) records post-switch Postgres mutations.
    - **Pass Check:** Zero non-replay writes reach MongoDB `rs0`, and `pg_reverse_write_log` sequence advances cleanly on Postgres smoke writes.
    - **Abort / Rollback:** If reverse log triggers show errors, assess immediately whether to fix trigger or execute Section 3 rollback before T+72h divergence grows.

---

### T+72h Watch & Close: Monitoring, Reverse Buffer, and Clean Exit

19. **Monitor T+1h, T+24h, and T+72h metrics, alerts, and daily reconciliation**
    - **Owner:** On-Call Rotation + Backend Platform Lead
    - **Command:** Review `5xx` rates, `p95` latencies against `scripts/migration/speed-limits.json`, all 7 alerts in [postgres-alerts.md](postgres-alerts.md), and daily conversion/wallet/referral reconciliation.
    - **Pass Check:** Zero unresolved critical alerts (`pg.connection_errors`, `pg.pool_exhausted`, `pg.compute_restart`, `pg.scheduler_lock_owner`), zero money-ledger drift, and cost/storage within budget.
    - **Abort / Rollback:** If any persistent Section 3 rollback trigger fires within T+72h, execute `pg-to-mongo-reverse-replay.mjs` and revert to Railway MongoDB `rs0`.

20. **Close 72h reverse-replay trigger window at T+72h (on Founder `"go"`)**
    - **Owner:** DB & Migration Owner + Founder
    - **Command:** After T+72h reconciliation passes cleanly, run `REPLAY_PG_URI_FILE=<pg-secret-file> REPLAY_MONGO_URI_FILE=<mongo-secret-file> node scripts/migration/pg-to-mongo-reverse-replay.mjs --remove-triggers --confirm-target=<mongo-host>` (per `docs/runbooks/postgres-reverse-replay.md` / `#6429`; `--confirm-target` must match the **MongoDB** host) while keeping Railway MongoDB `rs0` warm read-only for the full **14–30 days** buffer (`#6441`).
    - **Pass Check:** Reverse triggers removed cleanly without locking production traffic; MongoDB `rs0` snapshot & warm read-only instance preserved for 14–30 days.
    - **Abort / Rollback:** If an anomaly appears right before T+72h, defer `--remove-triggers` and hold rollback window open until resolved.

21. **Schedule Stage 5 MongoDB retirement (`#6442`–`#6447`) after the 14–30 day warm buffer**
    - **Owner:** Founder + Backend Platform Lead
    - **Command:** Download the latest R2 `.dump.enc`, `.sha256`, and `.meta.json` to `<local-enc-path>`, verify freshness via `bash scripts/backup/postgres-r2-backup.sh --check-freshness --max-age-hours=26 --enc-path=<local-enc-path>`, and confirm 14–30 days incident-free Neon PG 19 operation before authorizing Stage 5 MongoDB archive & cleanup.
    - **Pass Check:** Explicit Founder written go-ahead recorded prior to deleting Railway MongoDB `rs0` or Mongoose adapters.
    - **Abort / Rollback:** Extend the `#6441` warm buffer if any delayed partner settlement or audit discrepancy remains under investigation.

---

## 3. Rollback Decision & Execution Trigger

Execute rollback **immediately** (roll back first, debug second) if ANY trigger below occurs between Switch (`Step 13`) and `T+72h` (`Step 20`):

- API `5xx` error rate exceeds **1%** for 5 consecutive minutes or login/auth breaks for active sessions.
- Any unrecoverable balance, conversion, withdrawal, or referral ledger mismatch appears.
- `pg.connection_errors` or `pg.compute_restart` persists for `> 5 min`, or `pg.serialization_retries` exhausts on money paths.
- `pg.scheduler_lock_owner` indicates split-brain or lost scheduler ownership.

### Rollback Procedure (`#6429` Reverse Replay -> Warm MongoDB `rs0` `#6441`)

1. **Freeze money writes & incoming traffic:** Set `WITHDRAWALS_ENABLED=false` and `WITHDRAWAL_SETTLEMENTS_ENABLED=false`, disable `gogocash-worker` (`CRON_ENABLED=false`, `QUEST_TASK_V2_ENABLED=false`), set `FREEZE_HOLD_ACTIVE=1`, and enable Cloudflare maintenance mode.
2. **Replay Postgres writes back to Railway MongoDB `rs0` (`#6429`):** Run `REPLAY_PG_URI_FILE=<pg-secret-file> REPLAY_MONGO_URI_FILE=<mongo-secret-file> node scripts/migration/pg-to-mongo-reverse-replay.mjs --confirm-target=<mongo-host>` (documented in `docs/runbooks/postgres-reverse-replay.md`; `--confirm-target` must match the **MongoDB** host) to idempotently apply all `pg_reverse_write_log` mutations (`seq`-ordered) onto the warm MongoDB `rs0` buffer (`#6441`, retained **14–30 days** post-cutover). Confirm exit `0` and `0` unreplayable rows.
3. **Flip API & Worker back to MongoDB:** Set `DATA_STORE=mongo` and unset `POSTGRES_PRODUCTION_ENABLED` on Railway `gogocash-api` and `gogocash-worker`; verify `GET /health` returns `200` with `store=mongo`.
4. **Restore schedulers, replay held callbacks, and unfreeze:** Lift maintenance mode, drain `HOLD_STORE_DO` via `POST /__hold/replay` (with `Authorization: Bearer $HOLD_ADMIN_TOKEN`) against Mongo-backed `api.gogocash.co` until `GET /__hold/status` confirms `heldCount === 0`, set `FREEZE_HOLD_ACTIVE=0`, re-enable `WITHDRAWALS_ENABLED=true` and `WITHDRAWAL_SETTLEMENTS_ENABLED=true` on Founder `"go"`, and post incident notice.

---

## 4. On-Call Roster, Escalation & Member Notice Templates

### On-Call Roster & Escalation Matrix

| Role                                | Primary Owner                  | Escalation SLA        | Scope During Switch                                                                                         |
| ----------------------------------- | ------------------------------ | --------------------- | ----------------------------------------------------------------------------------------------------------- |
| **Incident Commander / Final Gate** | Founder (`Fronk`)              | Immediate (`< 5 min`) | Every production `"go"`, withdrawal brake, rollback decision                                                |
| **DB & Migration Owner**            | Backend Platform Lead (`Krit`) | `< 5 min`             | `freeze-runner.mjs`, `mongo-to-pg-copy.mjs`, `verify-mongo-pg-parity.mjs`, `pg-to-mongo-reverse-replay.mjs` |
| **Edge / Cloudflare Owner**         | Infra / Edge On-Call           | `< 5 min`             | Cloudflare maintenance toggle, `callback-hold` `FREEZE_HOLD_ACTIVE`, `replayHeldCallbacks`                  |
| **API & Scheduler Owner**           | Backend On-Call                | `< 5 min`             | Railway `gogocash-api` / `gogocash-worker` env flips, `scheduler-ownership`, `postgres-alerts.md`           |
| **Member Support & Notices**        | Ops / CS Lead                  | `< 15 min`            | LINE OA, social, and email/web member notices                                                               |

**Escalation Path:** Primary Role -> Backend Platform Lead (`Krit`) within `5 min` -> Founder (`Fronk`) immediately for any `Abort / Rollback` trigger or money-path anomaly.

### English (EN)

- **Pre-Switch / Maintenance Notice:**
  > **Scheduled System Upgrade:** GoGoCash will perform a brief database upgrade on **[Date] from 03:00 to 03:30 (Bangkok time, UTC+7)**. App login, shopping links, and withdrawals will be temporarily paused during this 30-minute window. Your cashback, GoGoPoints, referral rewards, and withdrawal history remain completely safe. Thank you for your patience!
- **Completion Notice:**
  > **Upgrade Complete:** GoGoCash is back online and all services (shopping cashback, wallet, and withdrawals) are running normally. If you spot anything unusual with your account, please contact our support team via LINE OA.

### Thai (TH)

- **ประกาศแจ้งปิดปรับปรุงระบบชั่วคราว:**
  > **แจ้งปิดปรับปรุงระบบตามกำหนดการ:** GoGoCash จะดำเนินการอัปเกรดฐานข้อมูลในวันที่ **[วันที่] เวลา 03:00 – 03:30 น. (เวลาประเทศไทย)** ในช่วงเวลาประมาณ 30 นาทีดังกล่าว การเข้าสู่ระบบ การเปิดลิงก์ช้อปปิ้ง และการถอนเงินจะไม่สามารถใช้งานได้ชั่วคราว ยอดแคชแบ็ค คะแนน GoGoPoints รางวัลแนะนำเพื่อน และประวัติธุรกรรมของท่านจะยังคงปลอดภัยครบถ้วน ขออภัยในความไม่สะดวกครับ/ค่ะ
- **ประกาศเปิดให้บริการตามปกติ:**
  > **อัปเกรดระบบเสร็จสมบูรณ์แล้ว:** ขณะนี้ GoGoCash กลับมาเปิดให้บริการตามปกติทุกฟีเจอร์แล้ว ท่านสามารถช้อปปิ้งรับแคชแบ็คและทำรายการถอนเงินได้ทันที หากพบปัญหาการใช้งาน กรุณาติดต่อทีมซัพพอร์ตผ่าน LINE OA ครับ/ค่ะ

### Vietnamese (VI)

- **Thông báo bảo trì theo lịch:**
  > **Thông báo nâng cấp hệ thống:** GoGoCash sẽ tiến hành nâng cấp cơ sở dữ liệu vào ngày **[Ngày] từ 03:00 đến 03:30 (giờ Việt Nam/Bangkok, UTC+7)**. Trong khoảng 30 phút này, tính năng đăng nhập, kích hoạt hoàn tiền mua sắm và rút tiền sẽ tạm ngưng. Toàn bộ số dư hoàn tiền, điểm GoGoPoints, thưởng giới thiệu và lịch sử giao dịch của bạn vẫn được giữ nguyên an toàn. Cảm ơn bạn đã thông cảm!
- **Thông báo hoàn tất nâng cấp:**
  > **Nâng cấp hoàn tất:** GoGoCash đã hoạt động bình thường trở lại trên mọi tính năng. Bạn có thể tiếp tục mua sắm nhận hoàn tiền và rút tiền ngay bây giờ. Nếu cần hỗ trợ, vui lòng liên hệ đội ngũ CSKH qua LINE OA.

---

## 5. Preview Dry-Run Fresh-Reader Sign-Off Checklist

Required before `#6438` can be marked complete and before `#6440` production cutover may start:

- [ ] **Fresh-reader assignment:** An operator who did **not** author this runbook ran the entire `T-24h` -> `T+72h` + Section 3 Rollback sequence against Neon `preview` and staging MongoDB.
- [ ] **Zero-ambiguity check:** Every command, `--confirm-target` host rule, env var name, and rollback trigger worked verbatim with zero side-channel questions to the author (any unclear step fixed in this file before sign-off).
- [ ] **Dry-run parity & callback replay proof:** Preview `verify-mongo-pg-parity.mjs` reported `0` diffs, held callbacks drained cleanly via `POST /__hold/replay` until `GET /__hold/status` confirmed `heldCount === 0` in `HOLD_STORE_DO`, and all 7 alerts in [postgres-alerts.md](postgres-alerts.md) remained `ok` or cleanly resolved.
- [ ] **Preview rollback drill proof (`#6429`):** Synthetic post-switch Postgres mutations replayed idempotently back to staging MongoDB via `scripts/migration/pg-to-mongo-reverse-replay.mjs` with `0` data loss.
- [ ] **Founder (`Fronk`) sign-off (`#6438`):** Founder has read this runbook and explicitly approved the Go/No-Go gates, on-call roster, EN/TH/VI member notices, and preview dry-run receipt.

### Preview Fresh-Reader Dry-Run Receipt

- **Date:** `2026-12-08`
- **Fresh-Reader Verifier:** `@verifier-edge`
- **Unresolved Defects:** `0`
- **Offline / Synthetic Check Commands:**
  - `MONGO_TEST_CACHE_DIR="${MONGO_TEST_CACHE_DIR:-$PWD/.cache/mongodb}" node --test scripts/migration/neon-cutover-runbook.test.mjs scripts/migration/neon-prod-readiness-check.test.mjs scripts/ops/signature-reservation-census.test.mjs scripts/migration/callback-hold/callback-hold.test.mjs scripts/migration/callback-hold/callback-hold-do.test.mjs`
  - `MONGO_URI="mongodb://127.0.0.1:27017/gogocash" node scripts/ops/signature-reservation-census.mjs --confirm-target=127.0.0.1:27017/gogocash --dry-run`
  - `FREEZE_MONGO_URI="mongodb://127.0.0.1:27017/gogocash" node scripts/migration/freeze-runner.mjs --confirm-target=127.0.0.1 --dry-run`
  - `node scripts/migration/verify-mongo-pg-parity.mjs --dry-run`
  - `node scripts/migration/pg-to-mongo-reverse-replay.mjs --dry-run`
  - `MONGO_TEST_CACHE_DIR="${MONGO_TEST_CACHE_DIR:-$PWD/.cache/mongodb}" POSTGRES_TEST_BIN="${POSTGRES_TEST_BIN:-$HOME/.cache/gogocash-pg19/pgsql/bin}" node scripts/migration/stage3-rehearsal.mjs --self-contained --include-reverse --confirm-target=127.0.0.1`
