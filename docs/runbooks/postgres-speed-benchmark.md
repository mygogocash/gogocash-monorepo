# PostgreSQL 19 vs MongoDB Speed Benchmark (Gate B — #6432)

Gate B benchmark comparing the top GoGoCash API query patterns across MongoDB 8.3.7 and PostgreSQL 19.0 (with migrations `0001`–`0061` applied, including secondary B-tree indexes in `0061_performance_indexes.sql`) on synthetic data matching the production row counts recorded in [stage-0-evidence.md](../migration/stage-0-evidence.md).

## Stored Limits and Runner

- **Limits file:** [speed-limits.json](../../scripts/migration/speed-limits.json) (Pillar 2 sub-100ms backend ceilings: `p50 <= 15–25 ms`, `p95 <= 35–60 ms`, `p99 <= 75–100 ms`).
- **Benchmark CLI:** [speed-benchmark.mjs](../../scripts/migration/speed-benchmark.mjs)
- **Unit & self-contained smoke test:** [speed-benchmark.test.mjs](../../scripts/migration/speed-benchmark.test.mjs)

### Commands

```bash
# Dry-run plan (zero DB connections)
node scripts/migration/speed-benchmark.mjs --dry-run

# Self-contained smoke test (~1:25 synthetic dataset on local MongoDB 8.3.7 + PG 19.0)
POSTGRES_TEST_BIN="$HOME/.cache/gogocash-pg19/pgsql/bin" \
  MONGO_TEST_CACHE_DIR=/Users/kunanonjarat/Developer/gogocash/.cache/mongodb \
  node --test scripts/migration/speed-benchmark.test.mjs

# Full real-size self-contained benchmark (exits non-zero on any limit breach)
POSTGRES_TEST_BIN="$HOME/.cache/gogocash-pg19/pgsql/bin" \
  MONGO_TEST_CACHE_DIR=/Users/kunanonjarat/Developer/gogocash/.cache/mongodb \
  node scripts/migration/speed-benchmark.mjs --self-contained --scale=real
```

## Measured `--scale=real` Results (2026-12-08)

- **Synthetic dataset:** `760` users, `60` brands, `262` offers, `47,696` conversions, `16,891` points, `96` withdraws, `120` wallet adjustments, `18` app-chrome cells (`5` warmup + `50` measured iterations per route).
- **Environment:** Throwaway local MongoDB 8.3.7 replica set (`rs0`) + throwaway local PostgreSQL 19.0 (`0001`–`0061`, analyzed prior to timing).

| Route | Mongo p50 / p95 / p99 (ms) | PG19 p50 / p95 / p99 (ms) | PG19 EXPLAIN Scan Types | Limit (p50/p95/p99) | Status |
| --- | --- | --- | --- | --- | --- |
| `app_chrome_home_read` (`GET /app-chrome`) | 0.528 / 0.817 / 0.956 | 0.104 / 0.263 / 0.492 | `Seq Scan on market_app_chrome` | 15 / 35 / 75 | PASS |
| `offer_catalog_list_filter` (`GET /offers`) | 0.498 / 0.677 / 0.693 | 0.204 / 0.357 / 0.515 | `Seq Scan on offers` | 20 / 45 / 90 | PASS |
| `brand_offers_detail` (`GET /brands/:id`) | 0.29 / 0.532 / 0.849 | 0.15 / 0.319 / 0.371 | `Seq Scan on brands; Seq Scan on offers` | 20 / 45 / 90 | PASS |
| `user_wallet_summary` (`GET /withdraw/check`) | 0.532 / 0.801 / 0.974 | 0.395 / 0.701 / 0.807 | `Index Scan on users(users_pkey); Bitmap Heap Scan on conversions; Bitmap Index Scan(idx_conversions_user_created); Seq Scan on withdraws; Seq Scan on wallet_adjustments` | 25 / 60 / 100 | PASS |
| `conversions_by_user_status` (`GET /conversions`) | 0.339 / 0.624 / 0.966 | 0.215 / 0.435 / 0.538 | `Bitmap Heap Scan on conversions; Bitmap Index Scan(idx_conversions_user_created)` | 20 / 45 / 90 | PASS |
| `withdraws_by_user` (`GET /withdraw`) | 0.155 / 0.414 / 0.702 | 0.105 / 0.244 / 0.481 | `Seq Scan on withdraws` | 20 / 45 / 90 | PASS |
| `point_ledger_sum_list` (`GET /point`) | 0.319 / 0.516 / 0.825 | 0.168 / 0.343 / 0.415 | `Bitmap Heap Scan on points; Bitmap Index Scan(idx_points_user_created); Index Scan on points(idx_points_user_created)` | 20 / 45 / 90 | PASS |
| `admin_pending_offers_queue` (`GET /admin/offers?status=pending`) | 0.182 / 0.506 / 0.699 | 0.291 / 8.059 / 10.582 | `Seq Scan on offers` | 20 / 45 / 90 | PASS |

**Verdict:** **PASS** (`0` limit violations across all 8 routes on both MongoDB 8.3.7 and PostgreSQL 19.0).

## Query Plan & Gate B Notes

1. **Large Ledger & Attribution Tables (`conversions`, `points`, `users`):** PostgreSQL 19.0 uses the primary key (`users_pkey`) and the B-tree indexes from `0061_performance_indexes.sql` (`idx_conversions_user_created`, `idx_points_user_created`), delivering `0.17–0.40 ms` median and `< 0.85 ms` p99 on `user_wallet_summary`, `conversions_by_user_status`, and `point_ledger_sum_list` — faster than MongoDB 8.3.7 at real size.
2. **Small Catalog/Config Tables (`market_app_chrome`, `brands`, `offers`, `withdraws`):** At `18–262` rows (`1–4` heap pages), the PostgreSQL planner intentionally chooses `Seq Scan` over `idx_offers_brand_disabled`, `idx_offers_country_disabled`, and `idx_withdraws_user_created` because a single-page sequential read outperforms a B-tree probe (`0.10–0.20 ms` median).
3. **Slow-Tail Note (`admin_pending_offers_queue`):** Measured PG19 `p95 = 8.059 ms` / `p99 = 10.582 ms` remains well below the `45 ms / 90 ms` Gate B limit, while showing the only `> 1 ms` tail among the 8 routes. `offers` currently has no secondary index on `(status, datetime_created DESC)`; if the `offers` catalog grows significantly past `~5,000` rows, adding a partial B-tree index (`CREATE INDEX ... ON offers (status, datetime_created DESC) WHERE status = 'pending'`) in a future migration will eliminate full-table sorting on the admin review queue.
