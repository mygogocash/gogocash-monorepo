# Fast-Track Full Migration Plan: MongoDB → Neon Postgres & Customer Web → Cloudflare Workers (`1A 2A 3A 4A`)

**Founder Decision Record:** Approved `1A 2A 3A 4A` on **7 Dec 2026** (updating `#2137` and `#6529`, running alongside `#6394` and `#6446`).

---

## 1. Verified Baseline (7 Dec 2026)

| Track / Layer | Current State |
| --- | --- |
| **CI, Bot & Lesson Drag** | GitHub Code Scanning Default Setup disabled (`not-configured`, `-12 to 20 min/PR`); `kody-ai`, `qodo-code-review`, `Bugbot`, `macroscopeapp` uninstalled; [PR #8192](https://github.com/mygogocash/gogocash-monorepo/pull/8192) cuts Semgrep/Trivy/CodeRabbit fixture noise and caps `docs/agents/lessons/` to permanent architectural invariants. |
| **Stage 1 (DAL on MongoDB)** | **78.1% moved** (`1,938 / 2,481` model calls across `239` adapter files); **`44` files / `543` calls remain** (`471` in founder-locked files = `86.7%`, `147` in transactions = `33.1%`). |
| **Stage 2 (Postgres)** | **`78` SQL tables already written** across `apps/api/src/data-access/postgres/migrations/0001`–`0042`; **`15` Postgres adapters** built (only `daily-checkin`, `point`, and `transaction` wired to `DATA_STORE=postgres`); `0` migrations applied to Neon yet. |
| **Stage 3 (Cutover Tooling)** | `scripts/migration/freeze-runner.mjs`, `scripts/migration/mongo-readonly-drill.mjs`, and `scripts/ops/usage-census.mjs` merged; copy tool (`#6425`), exact verifier (`#6426`), callback hold (`#6428`), and Postgres CI (`#6422`) still to build. |
| **Live Production DB** | Railway MongoDB `rs0`: `760` users, `262` offers, `96` withdrawals, `47,696` conversions, `1.67M` documents (`1.41M` in `usermycashbacks`) across `193` collections ([stage-0-evidence.md](./stage-0-evidence.md)). |
| **Customer Web (`#6394`)** | `packages/customer-web-worker/` already implements nginx proxy/route/header parity (`worker.ts`, `proxy.ts`, `routes.ts`, `headers.ts`, `wrangler.jsonc`); waiting on `#4020` static export slice switch. |

---

## 2. Locked Decisions (`1A 2A 3A 4A`)

- **`1A` — Fast-track remaining Stage 1 (`44` files / `543` calls):** Ship in **10–12 batched domain PRs** (Batches B1–B11 below). No new MongoDB wire-command JSON recordings (`PR A`), no unwired adapter-only PRs (`PR B`), and no per-PR `--totals` churn (`#6667`). Keep real-Mongo contract and contention tests on **Tier 1 money paths**; use founder batch approval (`locked: B`).
- **`2A` — Shared core-table Postgres repositories:** Under Stage 2, `71` shared collections account for `70.4%` (`1,749 / 2,485`) of all API calls (e.g., `Offer` in `34` folders, `User` in `34`, `Conversion` in `27`, `Withdraw` in `17`). Build **one canonical Postgres repository per core table** under `apps/api/src/data-access/postgres/repos/` and delegate module ports onto it rather than duplicating per-folder Postgres adapters.
- **`3A` — Direct `pg` query layer:** Replace Prisma 7.10.1 raw SQL (`@prisma/client` / `@prisma/adapter-pg`) with direct `pg` (`pg.Pool` / `PoolClient` + thin typed SQL helpers) in a dedicated Phase 2 foundation PR while only 15 adapters exist—eliminating Prisma's `timestamptz` offset bug, `NaN`/float workaround, SWC `prisma:compile` step, stub schema engine, and 95 extra dev packages.
- **`4A` — Parallel Track A + Track B, Defer Compute Move:** Run **Track A (Neon PG 19 full DB migration)** and **Track B (Customer Web → Cloudflare Workers `#6394`)** in parallel; defer API, Worker, and Admin Railway exit to **Track C (`#6446` D8)** after Neon cutover.

---

## 3. Track A — Neon Postgres Full Migration (Phases 0–4, ~6–7 Weeks)

### Phase 0 — Merge `#8192`, Run Census & Land Postgres CI *(Days 1–3)*

1. **Merge [PR #8192](https://github.com/mygogocash/gogocash-monorepo/pull/8192)** (founder merge for `.depot/workflows/devsecops.yml`).
2. **Run `#6539` production usage census** (founder read-only run using [usage-census.md](../runbooks/usage-census.md)) and post results on `#6529`.
3. **Retire zero-row / zero-traffic modules & completed one-off backfills** before porting them (evaluate `catalog/commerce.service.ts` [30 calls] and single-use backfill scripts).
4. **Land Postgres CI container (`#6422`):** Add a real PostgreSQL 19 service container job in `.depot/workflows/` so every Stage 2 Postgres adapter is gated automatically on PRs.
5. *(Optional)* Retire the 5 CI unit specs reading `apps/api/src/test-support/recorded/**` and evaluate retiring `.depot/workflows/mongo-recorded-nightly.yml` so the 83 MB (`15,269` files) of Mongo wire-command JSONs can be pruned early (otherwise prune in Stage 5).

### Phase 1 — Close Remaining Stage 1 (`44` Files / `543` Calls → Batches B1–B11) *(Weeks 1–2)*

| Batch | Tickets | Files Included | Calls (Tx) | Gate / Notes |
| --- | --- | --- | ---: | --- |
| **B1: Non-money cleanup & backfills** | `#6400`, `#6465`, `#6402`, `#6399` | `email/email-undeliverable.ts` (1), `involve/provider-shop-backfill.ts` (2), `involve/rejection-reason-backfill.ts` (2), `involve/involve-tracking-relink-apply.ts` (1), `admin/membership/membership-tier-assignment-migration.ts` (4), `admin/money-operations/admin-money-operations.service.ts` (4), `admin/withdraw-reservation-release.ts` (3) | 17 (3) | Unlocked; delete any completed one-off backfills instead of moving |
| **B2: Admin core** | `#6402`, `#6405` | `admin/admin.service.ts` (41) | 41 (14) | Unlocked; real-Mongo transaction tests |
| **B3: Brand & Catalog** | `#6464` | `brand/brand.service.ts` (39), `catalog/commerce.service.ts` (30 — delete instead if census shows unused) | 69 (9) | Founder-locked (`locked: B`) |
| **B4: User & Referral Helpers** | `#6467`, `#6399` | `user/user.service.ts` (8), `referral-claim-settle.ts` (7), `referral-reconcile.ts` (5), `referral-reconcile.service.ts` (3), `merged-account-lock.ts` (2), `mycashback-link-subject.ts` (2), `referral-visit-conversion.ts` (2), `merged-account.ts` (1), `referral-chain.ts` (1), `referral-code.util.ts` (1), `referrer-card.ts` (1) | 33 (6) | Mixed locked (`locked: B` batch) |
| **B5: Admin Referrals & Repair** | `#6405` | `admin/referrals/referrals.service.ts` (37), `referral-attribution-repair.service.ts` (14) | 51 (12) | Founder-locked (`locked: B`) |
| **B6: Admin Rewards & Wallets** | `#6405` | `admin/rewards/reward-list.service.ts` (11), `scheduled-reward-payout.service.ts` (8), `compensation-order.ts` (4), `scheduled-reward-cancel.service.ts` (3), `admin/wallets/wallets.service.ts` (20), `wallet-adjustment-command.ts` (4) | 50 (28) | Founder-locked (Tier 1 money: contention + idempotency tests) |
| **B7: Point Core & Referral Bonuses** | `#6403`, `#6405` | `point/point.service.ts` (59), `referral-bonus-settle.ts` (12), `referral-programme.service.ts` (12), `referral-bonus-clawback.ts` (11), `referral-bonus-hook.ts` (7), `referral-bonus-writer.ts` (1) | 102 (11) | Founder-locked (Tier 1 money) |
| **B8: Withdraw Support & Expiry** | `#6405` | `admin/payout-details-expiry/payout-details-expiry.service.ts` (16), `withdraw/user-contact-otp.service.ts` (11), `partner-reversal-line.ts` (7), `quest-provisional-score-reconciliation.service.ts` (6), `admin-member-erasure.service.ts` (5), `cashback-lock.ts` (4), `conversion-order-number-keys.ts` (2), `conversion-offer-identity.util.ts` (1) | 52 (15) | Founder-locked (Tier 1 money) |
| **B9–B10: Withdraw Service Core** | `#6405` | `withdraw/withdraw.service.ts` (128 calls, 49 tx — split cleanly into Reads/Checks + Writes/`runSerializedWithdraw` across 2 PRs) | 128 (49) | Founder-locked (Tier 1 money lock + race suite) |
| **B11: Stage 1 Exit (`#6407`)** | `#6407` | Refresh totals once, verify `0` unmoved calls, enable full-API `lint-model-injection.mjs` enforcement, close `#6389`. | 0 | Automated gate |

### Phase 2 — Stage 2 Postgres Built Smart *(Weeks 2–5)*

1. **Direct-`pg` switch (`3A`) + Wire existing 15 adapters:** Port the existing 15 Postgres adapters & `TransactionPostgresAdapter` off `@prisma/client` onto `pg` (`pg.Pool` / `PoolClient` + typed query/date/numeric helpers), remove Prisma build/runtime deps, and wire all 15 adapters into `DATA_STORE=postgres` DI providers.
2. **Schema completion (`#6409`, `#6864`):** Diff live collections from `#6539` against existing `78` tables (`0001`–`0042`), add remaining SQL migrations (`0043`–`005x`), recreate Neon project on **PostgreSQL 19**, and run `pg:migrate --apply` on Neon `preview`.
3. **Shared Core-Table Repos (`2A`) in 4 waves** under `apps/api/src/data-access/postgres/repos/` with thin module-port delegates:
   - **Wave 1 (`#6410`, `#6411`, `#6412`):** `pg-offers` (34 folders), `pg-brands`, `pg-categories`, `pg-deeplinks`, `pg-involve-shops`, `pg-banners`, small config tables.
   - **Wave 2 (`#6414`, `#6415`, `#6416`):** `pg-users` (34 folders), `pg-user-admins`, `pg-memberships`, `pg-membership-tiers`, `pg-notifications`, `pg-support`, `pg-ops`.
   - **Wave 3 (`#6413`, `#6417`, `#6419`):** `pg-tracking-taps`, `pg-sponsor`, `pg-gogosense`, `pg-partner-feeds`, non-money `pg-admin-*` tables.
   - **Wave 4 (`#6418`, `#6420`, Tier 1 strict):** `pg-conversions` (27 folders), `pg-withdraws` + `pg-withdraw-methods` + `pg-withdraw-coupons`, `pg-points`, `pg-quests` + `pg-mission-orders`, `pg-fee-rates`, `pg-wallet-adjustments`, `pg-user-mycashbacks`, `pg-referrals`, `pg-scheduled-rewards`.
4. **Right-sized Stage 2 verification:**
   - **Tier 1 (Money Core):** Full Postgres contract tests + forced-contention concurrency tests (per-member locks, idempotency replay, double-claim/double-withdraw races, exact minor-unit sums) + Mongo-vs-Postgres parity tests in CI.
   - **Tier 2 (Standard CRUD / Admin / Content):** Shared port contract tests against CI Postgres container + HTTP smoke tests (no per-module dual-store parity harnesses or manual mutants).
5. **Expiry sweeps (`#6421`), ops scripts (`#6423`) & Stage 2 exit (`#6424`):**
   - Replace 27 MongoDB TTL indexes with one table-driven cleanup loop (`DELETE ... WHERE expires_at < now() LIMIT 5000`) on `gogocash-worker`.
   - Port only active ops scripts in `script-inventory.json`; boot full `gogocash-api` and `gogocash-worker` on `DATA_STORE=postgres` against Neon `preview` with CI Postgres + E2E smoke green.

### Phase 3 — ETL Copy Tool, Exact Verifier & Rehearsals *(Weeks 5–6)*

- **`#6425` Copy tool:** Single idempotent, resumable MongoDB → Postgres streaming loader (`COPY` / batched inserts; `1.67M` docs copies in `<10 min` over Singapore `3.7 ms` RTT).
- **`#6426` Exact verifier:** Standalone read-only verifier checking per-table row counts, every unique key & FK, and **100% per-member balance invariants** (available/pending/paid cashback, point balance, referral totals, withdrawal totals to exact satang/minor units).
- **`#6427`, `#6428`, `#6406` Freeze & edge hold:** Edge maintenance page + Cloudflare partner callback hold queue (`#6428`), `gogocash-worker` stop, and `freeze-runner.mjs` MongoDB zero-write proof.
- **`#6430`, `#6431`, `#6433`, `#6435` Ops & legal gates:** Postgres R2 backup/restore drill, Neon roles/pool alerts, Gate A privacy notice + DPA.
- **`#6434`, `#6436`, `#6432` Rehearsals & speed check:** Two full dry-run cutovers (synthetic Neon `preview` + 28 Jul production archive) and top-route latency verification.

### Phase 4 — Production Cutover (`#6440`) & MongoDB Retirement (`#6393`) *(Weeks 6–7)*

1. **Provision Neon PG 19 `production` (`#6439`):** Apply migrations (`pg:migrate --apply` with `POSTGRES_PRODUCTION_ENABLED=1`), keep API on MongoDB.
2. **Cutover window (`#6440`, ~03:00 ICT, 15–30 min freeze):** Enable Cloudflare maintenance + callback hold → stop `gogocash-worker` & run `freeze-runner.mjs` → run `#6425` copy + `#6426` exact verifier (`0` diffs required; abort & unfreeze Mongo on any diff) → flip `DATA_STORE=postgres` + `POSTGRES_PRODUCTION_ENABLED=1` on Railway `gogocash-api` & `gogocash-worker` → smoke-test health, auth, wallet, Shop Now, admin → lift maintenance & replay held callbacks.
3. **72-hour watch & 14–30 day rollback buffer (`#6441`):** Daily reconciliation; keep Railway MongoDB `rs0` warm/read-only for 14–30 days.
4. **Stage 5 retire Mongo (`#6442`–`#6447`):** Encrypted final Mongo archive to R2 → delete Railway MongoDB + parked Cloud Run rollback → delete all `*.mongo.adapter.ts`, `apps/api/src/test-support/recorded/**` (`-83 MB`), Mongoose deps, and Mongo audit/inventory scripts → update `knowledge/` docs.

---

## 4. Track B (Parallel) — Customer Web → Cloudflare Workers (`#6394`, ~1–2 Weeks)

Runs independently of DB Stages 1–4 using existing `packages/customer-web-worker/`:

1. Lock `#4020` static export scope (ship slice 7 static export first or ship current export onto Workers and layer catalog pages after).
2. Deploy preview Worker beside nginx (`#6449`) and verify all 7 proxy/auth/PostHog/share paths from [customer-web-on-workers.md](./customer-web-on-workers.md).
3. Wire deploy gate (`#6450`) and edge caching/CSP hashes (`#6451`).
4. Flip `app.gogocash.co` DNS to Cloudflare Workers (`#6452`) with instant edge rollback, then retire Railway `app-web` nginx (`#6453`).

---

## 5. Track C (Post-Cutover) — Full Railway Exit Evaluation (`#6446` D8)

Executed only **after** Neon is live in production and MongoDB is retired:

1. Move `apps/admin` (`admin.gogocash.co`) to Cloudflare Workers (OpenNext) per [railway-exit-register.md](../railway-exit-register.md).
2. Run `#6354` compute/cost/latency benchmark for `gogocash-api` + `gogocash-worker` between Railway Singapore (`3.7 ms` RTT to Neon) and Cloudflare compute.
