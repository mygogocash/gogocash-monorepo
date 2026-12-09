# Postgres & Neon Monitoring Alerts (#6431)

Operational runbook for all seven Postgres and Neon database alerts emitted by `PostgresAlertMonitor` (`apps/api/src/data-access/postgres/postgres-monitor.ts`). Alert payloads never include query parameters, SQL literals, connection URIs, hostnames, or member identifiers.

## Alert Index

| Code                        | Severity   | Default Owner      | Trigger Summary                                                          | Runbook Section                                          |
| --------------------------- | ---------- | ------------------ | ------------------------------------------------------------------------ | -------------------------------------------------------- |
| `pg.connection_errors`      | `critical` | `backend-platform` | Pool connect/idle errors at or above threshold                           | [#pg-connection-errors](#pg-connection-errors)           |
| `pg.pool_exhausted`         | `critical` | `backend-platform` | Pool waiting queue or utilization saturates                              | [#pg-pool-exhausted](#pg-pool-exhausted)                 |
| `pg.slow_statement`         | `warning`  | `backend-platform` | Statement latency exceeds slow threshold                                 | [#pg-slow-statement](#pg-slow-statement)                 |
| `pg.serialization_retries`  | `warning`  | `backend-platform` | Repeated SQLSTATE `40001`/`40P01` retries or exhaustion                  | [#pg-serialization-retries](#pg-serialization-retries)   |
| `pg.compute_restart`        | `critical` | `infra-oncall`     | Neon compute restart or replication disconnect (`57P01`/`57P02`/`57P03`) | [#pg-compute-restart](#pg-compute-restart)               |
| `pg.storage_or_cost_budget` | `warning`  | `infra-billing`    | Neon storage quota or monthly cost budget threshold crossed              | [#pg-storage-or-cost-budget](#pg-storage-or-cost-budget) |
| `pg.scheduler_lock_owner`   | `critical` | `ops-oncall`       | Scheduler lock lost, expired, or unexpected owner                        | [#pg-scheduler-lock-owner](#pg-scheduler-lock-owner)     |

---

### pg-connection-errors

- **Code:** `pg.connection_errors`
- **Owner:** `backend-platform`
- **Severity:** `critical`
- **Threshold:** `>= 3` connection or pool error events before a healthy connect/query clears the counter (configurable via `connectionErrorThreshold`).
- **Recovery:** Clears automatically when a new client connects or a statement succeeds with `connectionErrors` reset to `0`.
- **Response:**
  1. Check Railway API/worker logs for safe SQLSTATE / Node error codes (`ENOTFOUND`, `ETIMEDOUT`, `28P01`, `53300`) — connection strings are never logged.
  2. Check Neon Console compute status and active endpoints (`preview` vs `production`).
  3. Verify `POSTGRES_URL` uses `sslmode=verify-full` and pooled endpoint settings match `apps/api/src/config/data-store.config.ts`.

---

### pg-pool-exhausted

- **Code:** `pg.pool_exhausted`
- **Owner:** `backend-platform`
- **Severity:** `critical`
- **Threshold:** `waitingCount >= 1` or active/total utilization `>= 90%` of configured pool `max` (`poolWaitingThreshold`, `poolUtilizationThreshold`).
- **Recovery:** Clears automatically when `waitingCount === 0` and pool utilization drops below `75%` (`poolUtilizationRecoveryThreshold`).
- **Response:**
  1. Inspect active transactions and long-running queries in Neon Console (`pg_stat_activity` — read states/durations only, do not paste PII).
  2. Check for unclosed `pool.connect()` clients or missing `idle_in_transaction_session_timeout` enforcement.
  3. Verify Neon pooler limits vs `POSTGRES_POOL_SIZE` across Railway replicas before scaling instances.

---

### pg-slow-statement

- **Code:** `pg.slow_statement`
- **Owner:** `backend-platform`
- **Severity:** `warning`
- **Threshold:** `>= 3` statements in the monitor window exceeding `1000ms` (or single statement `>= 5000ms`, configurable via `slowStatementMs` / `slowStatementCountThreshold`).
- **Recovery:** Clears when consecutive statements complete below `slowStatementMs` (`slowStatementRecoveryCount`).
- **Response:**
  1. Inspect Neon query insights / `pg_stat_statements` top normalized digests (never capture bound query parameters).
  2. Run `EXPLAIN (ANALYZE, BUFFERS)` in a throwaway/preview session against synthetic data to check for sequential scans on large tables.
  3. Confirm hot-path indexes (`0061_hot_path_indexes.sql` and domain migrations) are present on the target database.

---

### pg-serialization-retries

- **Code:** `pg.serialization_retries`
- **Owner:** `backend-platform`
- **Severity:** `warning`
- **Threshold:** `>= 5` retryable transaction collisions (`40001` serialization failure or `40P01` deadlock) in window or any exhausted retry batch (`serializationRetryThreshold`).
- **Recovery:** Clears after `>= 5` consecutive conflict-free transactions (`serializationRecoveryCount`).
- **Response:**
  1. Identify which money-path or lock-update transaction hit `40001` or `40P01` contention from metric/module counts.
  2. Check for wide lock acquisition order differences or overlapping batch jobs writing the same member/offer rows.
  3. Confirm `TransactionRetry` is active around the contended path before increasing concurrency.

---

### pg-compute-restart

- **Code:** `pg.compute_restart`
- **Owner:** `infra-oncall`
- **Severity:** `critical`
- **Threshold:** Any Neon compute/replication restart signal (`57P01`, `57P02`, `57P03`, `ECONNRESET`, or compute generation change).
- **Recovery:** Clears after `>= 2` consecutive successful pool queries/connects confirm compute readiness (`computeRestartRecoveryCount`).
- **Response:**
  1. Verify Neon status page and branch compute auto-suspend / autoscaling history.
  2. Confirm `pg.Pool` re-established healthy connections (`pg.connection_errors` also clear) and no background jobs stalled mid-batch.
  3. Check if an OOM or heavy migration/vacuum triggered the restart before re-enabling heavy batch scripts.

---

### pg-storage-or-cost-budget

- **Code:** `pg.storage_or_cost_budget`
- **Owner:** `infra-billing`
- **Severity:** `warning`
- **Threshold:** Storage usage `>= 80%` of storage quota OR projected/actual Neon monthly spend `>= 80%` of monthly cost budget (`storageBudgetPercentThreshold`, `costBudgetPercentThreshold`).
- **Recovery:** Clears when both storage utilization and Neon cost budget utilization drop below `75%` (`budgetRecoveryPercentThreshold`) or after budget/quota adjustment.
- **Response:**
  1. Check Neon Console Billing & Usage breakdown (compute hours, active branches, storage/WAL history).
  2. Prune stale preview branches or expired retention rows (`pg_total_relation_size` per table, non-PII aggregate only).
  3. Escalate to the founder (`infra-billing`) before raising compute limits or Neon budget caps.

---

### pg-scheduler-lock-owner

- **Code:** `pg.scheduler_lock_owner`
- **Owner:** `ops-oncall`
- **Severity:** `critical`
- **Threshold:** Scheduler lock missing (`no_owner`), expired (`expired`), or held by an unexpected owner (`unexpected_owner`).
- **Recovery:** Clears when the expected active worker instance holds a valid non-expired lease in `scheduler_locks`.
- **Response:**
  1. Verify only one scheduler owner instance is active per environment (`CRON_ENABLED` / `SCHEDULER_LOCK_ENABLED` single-stack ownership per `knowledge/delivery/kill-switches.md`).
  2. Check for stale/crashed worker containers on Railway before manually expiring a lease.
  3. Confirm subsequent scheduled ticks log healthy lock acquisition without `WriteFenceLostError`.
