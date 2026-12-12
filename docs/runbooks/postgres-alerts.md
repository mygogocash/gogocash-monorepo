# Postgres & Neon Monitoring Alerts (#6431)

Operational runbook for all seven Postgres and Neon database alerts emitted by `PostgresAlertMonitor` (`apps/api/src/data-access/postgres/postgres-monitor.ts`). Alert payloads never include query parameters, SQL literals, connection URIs, hostnames, or member identifiers.

## How an alert reaches you

1. **Watching.** `DataAccessModule` builds one `PostgresAlertMonitor` per process and attaches it to the Postgres pool. The API container (`gogocash-api`) and the worker container (`gogocash-worker`) each have their own pool and their own monitor. The monitor wraps every connection the pool hands out, so a statement inside a transaction (taken with `pool.connect()`) is timed and counted exactly like a one-off `pool.query()`. This API has no Prisma client, so there is no second database path to cover.
2. **Sending.** When an alert changes state (firing, or back to ok), `PostgresAlertDeliveryService` (`apps/api/src/ops-alert/postgres-alert-delivery.service.ts`) sends it through `OpsAlertService`, the same path as every other ops alert. The alert code is the ops alert event key, so the seven alerts also appear under Alert routing and in the email counts in Admin.
3. **Quiet by design.** An alert sends at most one "firing" email and one "recovered" email per 10-minute window, however often it flaps and however many containers see it: the window is part of the sent-ledger key that the API and the worker share.
4. **Reading the email.** The subject reads `Database alert (critical): ...` or `Database recovered: ...`. The body gives the state, the severity, the owner and the section of this runbook. It carries counters and error codes only.

## Where the storage and lock alerts come from

Five of the seven alerts are raised from what the pool sees while it works. A database that is filling up and a scheduler lock that ran out leave no trace in that traffic, so a scheduled job reads them (#6431, part B).

- **The job.** `DatabaseStatusCron` (`apps/api/src/ops-alert/database-status.cron.ts`) runs every 5 minutes in every process that uses the Postgres store: the API container, the worker container and the preview API. It gives what it reads to that process's own monitor, so the alert is sent the same way as the other five. It is not behind `CRON_ENABLED`. It only reads and alerts, like the scheduler heartbeat watchdog, and the API containers (which run with `CRON_ENABLED=false` and never hold the lock) are the ones that can notice the worker's lock running out.
- **What it costs.** One short read-only transaction on one pooled connection: the one `scheduler_locks` row for the scheduler key (a primary key lookup) and `pg_database_size(current_database())`. There is no table scan and no write, and the transaction has a 5-second statement timeout. When neither check is switched on, it reads nothing.
- **When the read fails.** Nothing is fed. A database that cannot answer neither raises nor clears these two alerts, because the connection alerts cover that case. The job logs `Database status check failed.` with the error.
- **Switches.** `DATABASE_STATUS_CHECK_ENABLED=false` stops the job on that service. Only the literal `false` does. An alert that is open when it is switched off stays open, with no "recovered" email, until the job runs again or the process restarts. `POSTGRES_STORAGE_LIMIT_GIB` turns the storage check on; unset, it is off. The lock check runs only where `SCHEDULER_LOCK_ENABLED=1`. The two new switches are listed in `knowledge/delivery/kill-switches.md`, and both are on the forwarded list in `packages/api-container/src/config.ts`, so a value set on the Cloudflare Worker reaches the containers.

## Who receives it

All seven alerts go to the ops alert mailbox (`OPS_ALERT_EMAIL`) and to every Super Admin account. The owner in the email (`backend-platform`, `infra-oncall`, `infra-billing`, `ops-oncall`) says who should act on the alert. It is a label, not an address: today all four owners reach the same recipients.

## Alert Index

| Code                        | Severity   | Default Owner      | Trigger Summary                                                                                 | Runbook Section                                          |
| --------------------------- | ---------- | ------------------ | ----------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| `pg.connection_errors`      | `critical` | `backend-platform` | Failed pool connects, idle-connection errors or connection-level statement errors               | [#pg-connection-errors](#pg-connection-errors)           |
| `pg.pool_exhausted`         | `critical` | `backend-platform` | Pool waiting queue or utilization saturates                                                     | [#pg-pool-exhausted](#pg-pool-exhausted)                 |
| `pg.slow_statement`         | `warning`  | `backend-platform` | Statement latency exceeds slow threshold                                                        | [#pg-slow-statement](#pg-slow-statement)                 |
| `pg.serialization_retries`  | `warning`  | `backend-platform` | Repeated SQLSTATE `40001`/`40P01` retries                                                       | [#pg-serialization-retries](#pg-serialization-retries)   |
| `pg.compute_restart`        | `critical` | `infra-oncall`     | Compute restart signal on a statement or idle connection (`57P01`/`57P02`/`57P03`/`ECONNRESET`) | [#pg-compute-restart](#pg-compute-restart)               |
| `pg.storage_or_cost_budget` | `warning`  | `infra-billing`    | Database size at or above 80% of `POSTGRES_STORAGE_LIMIT_GIB` (off until set; no cost feed)     | [#pg-storage-or-cost-budget](#pg-storage-or-cost-budget) |
| `pg.scheduler_lock_owner`   | `critical` | `ops-oncall`       | Scheduler lock expired or held by an unexpected owner on two checks in a row                    | [#pg-scheduler-lock-owner](#pg-scheduler-lock-owner)     |

`pg.storage_or_cost_budget` and `pg.scheduler_lock_owner` cannot be seen from the pool's traffic. A job reads them from the database every 5 minutes: see [Where the storage and lock alerts come from](#where-the-storage-and-lock-alerts-come-from).

---

### pg-connection-errors

- **Code:** `pg.connection_errors`
- **Owner:** `backend-platform`
- **Severity:** `critical`
- **Threshold:** `>= 3` connection errors since the last successful new connection (configurable via `connectionErrorThreshold`). A connection error is a refused or timed-out `pool.connect()` (this includes waiting 15 seconds for a free connection), an error on an idle connection, or a statement that failed on the connection itself (restart codes, a reset or refused socket, SQLSTATE class `08`). A statement the database refused (a unique violation, a `40001` collision, a statement timeout) is not a connection error.
- **Recovery:** Clears automatically when the pool opens a new connection successfully, which also resets the counter to `0`. Statements on connections that were already open do not count, so after an outage it clears when traffic or the idle timeout makes the pool connect again.
- **Response:**
  1. Check the Cloudflare logs of the API and worker containers (`gogocash-api`, `gogocash-worker`, and `gogocash-api-preview` on preview) for safe SQLSTATE / Node error codes (`ENOTFOUND`, `ETIMEDOUT`, `28P01`, `53300`). Connection strings are never logged.
  2. Check Neon Console compute status and active endpoints (`preview` vs `production`).
  3. Verify `POSTGRES_URL` uses `sslmode=verify-full` and pooled endpoint settings match `apps/api/src/config/data-store.config.ts`.

---

### pg-pool-exhausted

- **Code:** `pg.pool_exhausted`
- **Owner:** `backend-platform`
- **Severity:** `critical`
- **Threshold:** `waitingCount >= 1`, or checked-out connections `>= 90%` of the pool `max` (`POSTGRES_POOL_SIZE`) (`poolWaitingThreshold`, `poolUtilizationThreshold`).
- **Recovery:** Clears when `waitingCount === 0` and pool utilization drops below `75%` (`poolUtilizationRecoveryThreshold`). The pool is sampled when it reports activity (a new connection, a checkout, a release or a removal), so it clears on the next pool event, not on a timer.
- **Response:**
  1. Inspect active transactions and long-running queries in Neon Console (`pg_stat_activity`: read states and durations only, do not paste PII).
  2. Check for unclosed `pool.connect()` clients or missing `idle_in_transaction_session_timeout` enforcement.
  3. Verify Neon pooler limits vs `POSTGRES_POOL_SIZE` across the API and worker containers (each holds its own pool) before scaling instances.

---

### pg-slow-statement

- **Code:** `pg.slow_statement`
- **Owner:** `backend-platform`
- **Severity:** `warning`
- **Threshold:** `>= 3` statements in a row taking `1000ms` or more, or a single statement taking `5000ms` or more (configurable via `slowStatementMs` / `slowStatementCountThreshold` / `slowStatementCriticalMs`). The time is measured on the connection, from sending the statement to its answer; time spent waiting for a free pool connection is not included.
- **Recovery:** Clears when `3` consecutive statements complete below `slowStatementMs` (`slowStatementRecoveryCount`).
- **Response:**
  1. Inspect Neon query insights / `pg_stat_statements` top normalized digests (never capture bound query parameters).
  2. Run `EXPLAIN (ANALYZE, BUFFERS)` in a throwaway/preview session against synthetic data to check for sequential scans on large tables.
  3. Confirm hot-path indexes (`0061_hot_path_indexes.sql` and domain migrations) are present on the target database.

---

### pg-serialization-retries

- **Code:** `pg.serialization_retries`
- **Owner:** `backend-platform`
- **Severity:** `warning`
- **Threshold:** `>= 5` retryable transaction collisions (`40001` serialization failure or `40P01` deadlock) since the last run of 5 clean commits in a row (`serializationRetryThreshold`). The retry helper gives up after `MAX_ATTEMPTS` (`10`, in `transaction.postgres.adapter.ts`), so a transaction that runs out of retries has already crossed this threshold; nothing sends a separate "exhausted" signal.
- **Recovery:** Clears after `5` consecutive successful commits with no collision in between (`serializationRecoveryCount`). The monitor counts a bare `COMMIT` that succeeds as one clean commit.
- **Response:**
  1. Identify which money-path or lock-update transaction hit `40001` or `40P01` contention from metric/module counts.
  2. Check for wide lock acquisition order differences or overlapping batch jobs writing the same member/offer rows.
  3. Confirm `TransactionRetry` is active around the contended path before increasing concurrency.

---

### pg-compute-restart

- **Code:** `pg.compute_restart`
- **Owner:** `infra-oncall`
- **Severity:** `critical`
- **Threshold:** Any restart signal (`57P01`, `57P02`, `57P03` or `ECONNRESET`) on a statement or on an idle connection.
- **Recovery:** Clears after `>= 2` consecutive successful new pool connections confirm compute readiness (`computeRestartRecoveryCount`).
- **Response:**
  1. Verify Neon status page and branch compute auto-suspend / autoscaling history. Neon can suspend an idle compute and start it again on its own; the connections the pool held through that suspend die, which looks exactly like a restart, so this alert can fire once and clear itself. If the restarts line up with the branch's suspend setting, it is not an incident.
  2. Confirm `pg.Pool` re-established healthy connections (`pg.connection_errors` also clear) and no background jobs stalled mid-batch.
  3. Check if an OOM or heavy migration/vacuum triggered the restart before re-enabling heavy batch scripts.

---

### pg-storage-or-cost-budget

- **Code:** `pg.storage_or_cost_budget`
- **Owner:** `infra-billing`
- **Severity:** `warning`
- **Threshold:** The size PostgreSQL reports for the database the API reads (`pg_database_size`) `>= 80%` of `POSTGRES_STORAGE_LIMIT_GIB`, a number of GiB (`storageBudgetPercentThreshold`). The check is off until that variable has a value, and then it runs every 5 minutes. Use a plain decimal such as `10` or `0.5`. A value that is not a positive plain number (`abc`, `0`, `-1`, `1e3`) keeps the check off and logs `POSTGRES_STORAGE_LIMIT_GIB is not a positive number of GiB, so the storage check is off.` once per process, without the value. The size is a floor for what Neon bills: the bill also counts the history Neon keeps for instant restore, other databases and other branches. Cost is not part of this alert: the app never holds a Neon API key or CLI session (`knowledge/platform/neon.md`, rule 1), so it cannot read spend. Neon's own spending email for the GoGoCash organization is the cost alarm; it emails the organization admins at 80% and 100% of the monthly limit.
- **Recovery:** Clears when the size drops below `75%` of the limit (`budgetRecoveryPercentThreshold`), either because data was removed or because the limit was raised. A check that cannot read the database leaves the alert as it was.
- **Response:**
  1. Check Neon Console Billing & Usage breakdown (compute hours, active branches, storage/WAL history).
  2. Prune stale preview branches or expired retention rows (`pg_total_relation_size` per table, non-PII aggregate only).
  3. Escalate to the founder (`infra-billing`) before raising compute limits, Neon budget caps or `POSTGRES_STORAGE_LIMIT_GIB`.

---

### pg-scheduler-lock-owner

- **Code:** `pg.scheduler_lock_owner`
- **Owner:** `ops-oncall`
- **Severity:** `critical`
- **Threshold:** The scheduler lock row (`legacy-scheduler:v1` in `scheduler_locks`) is found wrong on `2` checks in a row (`schedulerLockAnomalyThreshold`), so the alert comes about 5 to 10 minutes after the lock goes wrong. Wrong means the lease has run out (a lease lasts 60 seconds and its holder renews it well inside that), or the row names a different owner than the one this process expected. The email says which: `lease expired`, `unexpected owner` or `missing owner`. Two checks keep a worker deploy from paging anyone: the old worker releases the lease as it stops and the new one takes it again within a minute or two. The check runs only where `SCHEDULER_LOCK_ENABLED=1`.
  - A process that holds the lock expects its own token on the row.
  - A process that does not hold it (the API containers never do, they run with `CRON_ENABLED=false`) has no opinion about who should, so for it only a lease that has run out counts.
  - No row at all is no verdict: the scheduler has not run against this database yet, which is the normal state of a fresh database branch.
- **Recovery:** Clears on the first check that finds a live lease held by the expected owner. Clearing never waits for a second check. A check that cannot read the database leaves the alert as it was.
- **Response:**
  1. Verify only one scheduler owner instance is active per environment (`CRON_ENABLED` / `SCHEDULER_LOCK_ENABLED` single-stack ownership per `knowledge/delivery/kill-switches.md`).
  2. Check the `gogocash-worker` container's status and logs in Cloudflare for a stale or crashed worker before manually expiring a lease.
  3. Confirm subsequent scheduled ticks log healthy lock acquisition without `WriteFenceLostError`.
  4. Expect `ops.scheduler.heartbeat_stale` (the scheduler heartbeat watchdog) to arrive too in a real worker outage: it reports a dead owner after 10 minutes without a heartbeat, from a different record. Both together confirm the outage; this alert alone points at the lock row.

---

## Limits to know about

- **The database is down.** The sent-ledger that stops duplicate emails lives in the same database, so while it is unreachable a "firing" email can be delayed or lost. The delivery service retries a failed send three times (waiting 20 seconds, then 90 seconds, then 5 minutes), then logs `Database alert <code> (<state>) was not delivered after 3 retries.` and gives up. A retry of an alert that has changed state in the meantime (it recovered, or fired again) is dropped, so a "firing" email never arrives after its own "recovered" email. A pending retry lives in memory, so a restart of that container drops it; the new process raises the alert again if the condition is still there. The designed backstop for a total outage is an outside heartbeat monitor: the daily scheduler digest pings the address in `OPS_HEARTBEAT_PING_URL` after it sends, and the outside monitor raises its own alarm when the ping stops. That backstop is not live on Cloudflare yet. A container only receives the variables on the forwarded list in `packages/api-container/src/config.ts`. The key is on that list now (#6431, part B), but nothing sets a value for it, so the digest still skips the ping. Until someone sets a value on the Cloudflare Worker for production, do not count on it: while the database is down, the only direct sign is `GET /health/ready` failing. Treat the URL as a secret: anyone who has it can send a ping that says "alive".
- **A send that fails after the claim is not replayed.** The sent-ledger takes its claim before the mail goes out and keeps it, so an occurrence is emailed at most once (`apps/api/src/ops-alert/ops-alert.service.ts`, invariant 2). A retry therefore only helps when the ledger could not be reached. If the claim was taken and the send then failed (the mail service refused it, or the admin lookup failed), the retry finds the claim, sends nothing, and logs `Database alert <code> (<state>) was already claimed when retried.` The ledger row ends with `status = 'failed'` and is not replayed by anything. A row can also stay `claimed`: the database became unreachable between the claim and the write that records how the send went, the process stopped in that gap, or the mail went out and writing `sent` then failed. So a `claimed` row does not say whether the mail was delivered, and one from the last few minutes may be a send still in progress. To look for either kind, read only: `select event_key, status, provider_error_kind, created_at from ops_alert_deliveries where event_key like 'pg.%' and status in ('claimed', 'failed') order by created_at desc limit 20;`. Replaying an alert by hand is a decision for whoever reads the row, because a `network` or `provider_error` failure, and any `claimed` row, may have been delivered anyway. A way to resume such a claim safely (the same mail-service idempotency key, only for failures that cannot have been delivered) would change the ledger for every ops alert, so it is not part of this work.
- **No ops mailbox.** With `OPS_ALERT_EMAIL` unset or not an address, nothing is sent and nothing is retried.
- **Driver errors lose their detail.** The pool redacts driver errors before the monitor sees them and keeps only the code. An error with no code cannot be classified, so it is not counted as a restart.
- **One process, one view.** Counters live in the process that saw the errors. The API and the worker can raise the same alert at different moments; the shared ledger turns that into one email per window. The status check works the same way: every process runs it on its own 5-minute clock, so a lock or storage alert can arrive once per process when their checks fall in different windows.
- **A second firing in the same window is not sent.** The window is part of the ledger key, so an alert that fires, recovers and fires again inside 10 minutes emails the first firing and the recovery only. The mailbox then ends on "recovered" while the alert is firing again, and nothing re-announces it when the window ends: the next email comes with the next change of state. If a "recovered" email does not match what you see, check `GET /health/ready` and the database's own console before you trust it.
- **A restart does not close an open alert.** Each process starts with every alert healthy. If an alert fired, its email went out, and the container was replaced while the condition was still there, the new process raises it again only if the condition is still there when it checks. If the condition cleared in between, no "recovered" email follows, and the earlier "firing" email stays open in the mailbox.
- **A database call that never answers.** One delivery waits on the ledger, the admin lookup and the mail service. If a database call goes silent before the mail is sent, the delivery is given up after 3 minutes and logged as `Database alert <code> (<state>) did not finish within 180 seconds and was given up on before its mail was sent`, and the next delivery for that alert goes ahead. The stuck call itself is not cancelled, but a delivery that was given up on never sends: if it answers later it logs `Ops alert <code> was marked stale by its caller before it was sent`, and its ledger row stays `claimed` and is not replayed. The alert is tried again on the schedule above under a new ledger row (the key ends in `:retry1`, then `:retry2`), so the stuck row cannot turn the retry into a duplicate that sends nothing, even when the alert recovered and fired again in the same window. Two limits remain. A given-up row keeps its window: another process that finds it sends nothing for that state and window, so the retry is what carries the alert. And when only one process stalls, another may already have emailed that window, and the retry then emails it once more.
- **A mail that is slow to be accepted.** Once the mail service has the mail, the delivery is not given up on at 3 minutes. The next delivery for that alert waits for the mail service (it limits its own send to about 10 seconds), and for 30 seconds more at most, so a "recovered" email cannot overtake the "firing" one. If the mail service is still silent after that, the next delivery goes ahead and logs `Database alert <code> (<state>) is still waiting on the mail transport`, and the slow mail may then arrive after it. It is not sent twice: its ledger row is kept, so the retry finds it claimed. A mail the mail service has accepted counts as sent even while the database is still slow to record it.
- **One process claims an occurrence once.** A process remembers for half an hour what it did about each alert, state and window. An occurrence it sent, or found already claimed, is not claimed again, and one that failed is tried again only on the schedule above. This is what stops the delivery's own database statements from feeding the pool alert: on a pool of one connection any statement fills the pool, so each claim would raise the alert again. Keep `POSTGRES_POOL_SIZE` at 2 or more (the default is 10). With 1, `pg.pool_exhausted` fires on ordinary traffic and you get one "firing" and one "recovered" email per window.
- **Storage is a floor, and cost has no feed.** The storage alert measures one database against a limit somebody chose in `POSTGRES_STORAGE_LIMIT_GIB`, so it says nothing until that is set, and it can stay quiet while the Neon bill grows through history or branches. The monitor can take a cost figure, but nothing gives it one: reading Neon spend needs an API key, and this project does not allow one. Neon's spending email is the cost alarm.
- **A preview database can raise the lock alert on its own.** The preview API has no worker, so nothing renews a lease there. If the preview database holds a lease row that has run out (left by an earlier worker, or copied from another branch), the alert fires about 10 minutes after the preview API starts, with nothing wrong. To keep preview quiet, set `DATABASE_STATUS_CHECK_ENABLED=false` on the preview Worker. The email goes to the ops mailbox and to every Super Admin account in the database the preview API reads, so check what that is before you leave it on.
