# Gate B Brief — Measured Speed, Rehearsal, Freeze & Rollback (`#6437`)

> **Scope:** Part of `#6437` (Neon S3.13 Gate B). Prepared for Founder (`Fronk`) acceptance of Decision **`D9`** (freeze length), Pillar 2 latency ceilings, and open risks before `#6436` / `#6440`.

---

## 1. Real-Size Speed Benchmark (`#6432`)

Measured **2026-12-08** on synthetic production-scale data matching [stage-0-evidence.md](./stage-0-evidence.md) (`760` users, `60` brands, `262` offers, `47,696` conversions, `16,891` points, `96` withdraws, `120` wallet adjustments, `18` app-chrome cells; `5` warmup + `50` measured iterations/route) comparing throwaway local MongoDB 8.3.7 (`rs0`) vs PostgreSQL 19.0 (`0001`–`0061` incl. `0061_performance_indexes.sql`, analyzed before timing). Source: [postgres-speed-benchmark.md](../runbooks/postgres-speed-benchmark.md) & [speed-limits.json](../../scripts/migration/speed-limits.json).

| Route (`speed-benchmark.mjs`)                                     | Mongo p50 / p95 / p99 (ms) | PG19 p50 / p95 / p99 (ms) | PG19 `EXPLAIN` Scan Types                                                                                                                                                  | Limit (p50/p95/p99) | Status   |
| ----------------------------------------------------------------- | -------------------------- | ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- | -------- |
| `app_chrome_home_read` (`GET /app-chrome`)                        | 0.528 / 0.817 / 0.956      | 0.104 / 0.263 / 0.492     | `Seq Scan on market_app_chrome`                                                                                                                                            | 15 / 35 / 75        | **PASS** |
| `offer_catalog_list_filter` (`GET /offers`)                       | 0.498 / 0.677 / 0.693      | 0.204 / 0.357 / 0.515     | `Seq Scan on offers`                                                                                                                                                       | 20 / 45 / 90        | **PASS** |
| `brand_offers_detail` (`GET /brands/:id`)                         | 0.29 / 0.532 / 0.849       | 0.15 / 0.319 / 0.371      | `Seq Scan on brands; Seq Scan on offers`                                                                                                                                   | 20 / 45 / 90        | **PASS** |
| `user_wallet_summary` (`GET /withdraw/check`)                     | 0.532 / 0.801 / 0.974      | 0.395 / 0.701 / 0.807     | `Index Scan on users(users_pkey); Bitmap Heap Scan on conversions; Bitmap Index Scan(idx_conversions_user_created); Seq Scan on withdraws; Seq Scan on wallet_adjustments` | 25 / 60 / 100       | **PASS** |
| `conversions_by_user_status` (`GET /conversions`)                 | 0.339 / 0.624 / 0.966      | 0.215 / 0.435 / 0.538     | `Bitmap Heap Scan on conversions; Bitmap Index Scan(idx_conversions_user_created)`                                                                                         | 20 / 45 / 90        | **PASS** |
| `withdraws_by_user` (`GET /withdraw`)                             | 0.155 / 0.414 / 0.702      | 0.105 / 0.244 / 0.481     | `Seq Scan on withdraws`                                                                                                                                                    | 20 / 45 / 90        | **PASS** |
| `point_ledger_sum_list` (`GET /point`)                            | 0.319 / 0.516 / 0.825      | 0.168 / 0.343 / 0.415     | `Bitmap Heap Scan on points; Bitmap Index Scan(idx_points_user_created); Index Scan on points(idx_points_user_created)`                                                    | 20 / 45 / 90        | **PASS** |
| `admin_pending_offers_queue` (`GET /admin/offers?status=pending`) | 0.182 / 0.506 / 0.699      | 0.291 / 8.059 / 10.582    | `Seq Scan on offers`                                                                                                                                                       | 20 / 45 / 90        | **PASS** |

- **Verdict:** **8/8 PASS (`0` ceiling breaches).** Hot ledger paths (`conversions`, `points`, `users`) use `0061` B-tree indexes (`0.17–0.40 ms` p50, `< 0.85 ms` p99). Railway Singapore → Neon AWS `ap-southeast-1` baseline ([stage-0-evidence.md](./stage-0-evidence.md)): `3.662 ms` pooled / `3.646 ms` direct TCP RTT p50 (`#6339`), `1.85 ms` single-statement p50 & `24.78 ms` 10-stmt tx p50 (`#6340`), `0` lost/duplicate writes across `100` forced Neon compute restarts (`#6342`, reconnect p95 `1,433 ms` pooled).

---

## 2. Rehearsal, Boot Smoke & Archive Run Gate (`#6434`, `#6424`, `#6436`)

| Check                                                                                                 | Measured Scope & Outcome                                                                                                                                                                                                                                                                                                                                                                |
| ----------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Local PG 19 Forward + Reverse Rehearsal** (`stage3-rehearsal.mjs` / `.test.mjs`, `#6434` / `#6429`) | **PASS** (`~2s` forward + `~1s` reverse; `60` core migrations `0001`–`0060`, `204` parent / `206` parity tables, `--resume-from`, idempotent replay, fail-closed row/cent/compensating-`0.01` drift proofs, and `--include-reverse` PG→Mongo trigger capture + idempotency + trigger removal).                                                                                          |
| **Hosted Neon `preview` Forward Runs & Pooled Boot Smoke** (`#6434` / `#6424` / `#6589`)              | **PASS** (`2` synthetic forward runs on hosted Neon PG 19 `preview` + pooled `-pooler` boot smoke via [stage2-boot-smoke.postgres.spec.ts](../../apps/api/src/data-access/postgres/stage2-boot-smoke.postgres.spec.ts) under [postgres-tests-on-neon-preview.md](../runbooks/postgres-tests-on-neon-preview.md) `sslmode=verify-full` / synthetic-only / `0`-leaked-schema guardrails). |
| **Real-Size Timed Copy Baseline** ([stage-0-evidence.md](./stage-0-evidence.md) S0.4, `#6343`)        | **PASS** (`95,738 ms` = `1 min 36 s` for `193` tables / `1,669,597` rows / `1.63 GB` COPY + `653` indexes + checksums over Bangkok internet vs `600,000 ms` `10 min` cap).                                                                                                                                                                                                              |
| **`#6436` Real-Archive Forward Rehearsal**                                                            | **BLOCKED ON GATE A (`#6435`)** — zero production rows may be copied or restored on Neon until Gate A closes. Targets **newest nightly archive** per founder decision `"archive-0728: A"` (`#6460`, 17 Nov 2026).                                                                                                                                                                       |

**Pre-registered `#6436` Pass Conditions (must hold before `#6436` / `#6440` close):**

1. Runs only **after Gate A (`#6435`)**, on explicit Founder `"go"`, in a notice-allowed environment, emitting **counts only** (zero PII/IDs/URIs).
2. `verify-mongo-pg-parity.mjs`: `0` unique-key conflicts, `0` FK errors, `0` count/checksum diffs, and `100%` exact per-member satang/point balance parity under `D11` (or every diff listed for Founder decision).
3. Step durations (copy, index/check, total) recorded against `D9`, and temporary archive copy deleted and verified gone.

---

## 3. Freeze Target (`D9`) & Rollback Window ([neon-production-cutover.md](../runbooks/neon-production-cutover.md))

- **`D9` Planned Write-Freeze Target:** **`15–30 min`** (`~03:00–03:30 ICT`, UTC+7) — Cloudflare edge maintenance (`503`), `callback-hold` (`202 Accepted`, AES-256-GCM encrypted in `HOLD_STORE` for up to 14 days), `WITHDRAWALS_ENABLED=false`, `CRON_ENABLED=false` / `QUEST_TASK_V2_ENABLED=false`, `freeze-runner.mjs` (`stepDown` + `replSetFreeze`), streaming copy (`mongo-to-pg-copy.mjs`), mandatory `0`-diff `verify-mongo-pg-parity.mjs`, then `DATA_STORE=postgres` switch + ordered callback replay.
- **Rollback Buffer:** **`72h`** PG→Mongo reverse-replay triggers (`pg_reverse_write_log` via `pg-to-mongo-reverse-replay.mjs`, [postgres-reverse-replay.md](../runbooks/postgres-reverse-replay.md)) + **`14–30d`** warm read-only Railway MongoDB `rs0` standby (`#6441`) before Stage 5 MongoDB retirement (`#6442`–`#6447`).

---

## 4. Open Risks

1. **Gate A (`#6435`) still open:** Blocks `#6436` real-archive rehearsal and `#6440` cutover until Privacy Notice v3.4 (`#6351`), Neon DPA (`D2`), and `D10` (`#2229`) close (see [gate-a-founder-checklist.md](./gate-a-founder-checklist.md)).
2. **Real-archive copy & Railway-to-Neon upload path unmeasured on PG 19:** `S0.4` ran at `26 MB/s` over Bangkok internet (`95.7 s`); `#6436` will confirm actual newest-archive throughput and `0061` index build time (`61` migrations vs `60` in `stage3-rehearsal.mjs` synthetic fixtures; `neon-prod-readiness-check.mjs` checks all `61` files).
3. **`admin_pending_offers_queue` (`GET /admin/offers?status=pending`) tail:** Currently `p95 = 8.059 ms / p99 = 10.582 ms` (well under `45 / 90 ms` limits) via `Seq Scan on offers` (`262` rows); add partial index `ON offers (status, datetime_created DESC) WHERE status = 'pending'` if catalog grows past `~5,000` rows.
4. **Pre-cutover ops prerequisites:** Neon prod plan / PITR window (`D1`, `#6439`), `POSTGRES_ALLOWED_CIDRS` static egress `/32` blocks, and fresh-reader `preview` cutover dry run (`#6438` Section 5) must be green before `T-24h`.

---

## 5. Founder Sign-Off (`#6437` / `D9`)

- [ ] **Decision `D9` (Freeze window):** Accept **`15–30 min`** planned write freeze (`~03:00–03:30 ICT`), `72h` reverse replay, and `14–30d` warm MongoDB buffer (or specify alternative: `____________________`).
- [ ] **Speed limits:** Accept Pillar 2 ceilings in [speed-limits.json](../../scripts/migration/speed-limits.json) (`p50 <= 15–25 ms`, `p95 <= 35–60 ms`, `p99 <= 75–100 ms`).
- [ ] **`#6436` sequence:** Keep `#6436` **BLOCKED** until Gate A (`#6435`) closes; authorize `#6436` only via separate Founder `"go"` after Gate A.
- **Founder (`Fronk`) approval / date (UTC+7):** `____________________`
