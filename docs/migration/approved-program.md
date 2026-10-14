# Plan — Migrate GoGoCash infra + backend to Cloudflare (preview lane first)

> **About this copy.** The program as approved on 2026-09-27, committed by #3048 so that the
> migration issues can cite it. Passages naming credentials, hostnames or bucket names, or
> describing unremediated exposures (including the H0 step details), were moved to the private
> risk register and replaced with "see the private risk register"; vendor links and product
> hostnames are named in plain words. Counts are as of approval; the
> [zero-loss plan's errata](./zero-loss-plan.md#errata-2026-10-01) has current figures.
> Files named as future work (`apps/api/src/common/migration-write-fence.ts`, `apps/app/edge/contract.mjs`,
> `phase0-evidence.md`, `coupling-register.md`, `data-clusters.json`) do not exist yet, and
> `RECOVERY.md` is `docs/RECOVERY.md`.
>
> **Amended 2026-10-02:** the database vendor is now PlanetScale Postgres, an HA cluster in the same region; Neon is the fallback. See [Amendment A1](#amendment-a1).
>
> **Amended 2026-10-06 11:22 ICT:** production uses Postgres **18** (PlanetScale create screen **18.6**), not 17. See [Amendment A1.10](#amendment-a110).
>
> **Amended 2026-10-06 11:49 ICT:** 18.6 safety close-out without a live DB — every-PR `postgres:18.6` proof, `pg_signal_autovacuum_worker` allowlist, G3 §4b post-create checks. See [Amendment A1.11](#amendment-a111).
>
> **#3023 backup filenames (2026-10-06):** the nightly `pg_dump` is a Railway cron (`scripts/pg-backup/railway.json`), not a Depot `pg-backup.yml`. The weekly drill is `.depot/workflows/pg-restore-drill.yml`. Both stay draft: do not merge or give secrets until #2785 is closed and keys are rotated. P1 step 8's `pg-backup.yml` name is reviewed text; read it as that Railway producer.
>
> **Amended 2026-10-07 16:48 ICT:** D4-P preview may proceed without G1 and G2 when preview holds synthetic data only (ledger W-1). G1 and G2 stay required for production and for any real customer data. See [Amendment A1.13](#amendment-a113).
>
> **Amended 2026-10-07 16:51 ICT:** D4-P preview defaults (K-D2–K-D9) are the docs' recommended choices. Ledger `d4p-preview-decisions`. See [Amendment A1.14](#amendment-a114).
>
> **Amended 2026-10-07 16:59 ICT:** K-D2 is preview cluster B (PS-5 single node, 5 USD/mo), not A. Resize to HA (A) before the D4-P exit failover drill. See [Amendment A1.15](#amendment-a115).
>
> **Draft amendment A1.16 (2026-10-07):** `gogocash-preview` was created 7 Oct 2026. Founder-approval field on the create-preview ledger stays `PENDING-FOUNDER` until step 8. K-D4 ordering conflict is open. See [Amendment A1.16](#amendment-a116).
>
> **Draft amendment A1.17 (2026-10-10):** the organization stays on GitHub Free, so branch protection cannot exist. A preview-only Cloudflare Workers token may be created without GitHub Team and branch protection, under compensating controls (ledger W-2, `PENDING-FOUNDER`). Production still needs H0 step 3 in full. See [Amendment A1.17](#amendment-a117).
>
> **Draft amendment A1.18 (2026-10-10):** the founder will retire all of Railway. No new service goes on Railway, and each Railway service retires as soon as its replacement passes on preview. The MongoDB-bound migration services leave together with MongoDB. See [Amendment A1.18](#amendment-a118).
>
> **Draft amendment A1.19 (2026-10-10):** the agent may hold one credential for `gogocash-preview` only, and run the preview database steps under W-1 (ledger W-3, `PENDING-FOUNDER`). Every other K-D4 rule stands. See [Amendment A1.19](#amendment-a119).
>
> **Code inventory 2026-10-07:** `fx_rate_snapshots` (contract v2, optional `period` from #3368) and `conversions.ingest_fx_pending` are in the #3029 census inventory ([census.md](./census.md#code-inventory-after-3332-2026-10-07)). Collection counts in §1 remain the 2026-09-27 snapshot.
>
> **Draft amendment A1.20 (2026-10-14):** the existing Nest API and worker may run on Cloudflare Containers as an interim host, so that Railway's compute retires within weeks while Route A continues. MongoDB stays on Railway and is reached through an Access-protected Cloudflare Tunnel. Production waits on a preview spike, and every production step is a founder Gate-2 step. See [Amendment A1.20](#amendment-a120).

**Evidence:** discovery workflow `wf_66528639-d52` (7 readers) and design workflow `wf_00edafe3-355` (3 research agents, 3 competing plans, 2 judges, a synthesis step and 3 adversarial reviewers). Raw outputs stay in the private session scratchpad and are not committed. The reviewers found 5 critical and 28 high issues; every one is folded in below and tagged **[R]**.

**TL;DR**

- **Recommended solution (as decided):** **Neon Postgres 17.11** in AWS Singapore (`aws-ap-southeast-1`) becomes the system of record. Workers reach it through **Cloudflare Hyperdrive**.
  - The API is rewritten as **six Hono Workers**.
  - A **gateway Worker** on the unchanged API hostnames routes each of the 553 ops to Nest or to Workers.
  - A temporary Railway **sync bridge** keeps Mongo and Postgres consistent.
  - The work runs as **7 domain waves on preview**. The money core flips once, last, and production replays the waves only in gated bundles.
- **Expected output:** preview serves 553/553 ops from Workers with 0 contract drift and 0 money diffs over 30 days. The end state:
  - Cloudflare for compute, edge, storage and DNS, plus Neon for data.
  - Postgres with PITR (RPO goes from about 24 h to minutes) in place of a single-node Mongo.
  - Edge-served web and an isolated withdrawal signer.
- **Main tradeoff:**
  - About **200 engineer-weeks P50** (175–240 range). With the current team (1–2 humans plus agents, as decided) that is **about 3 years (26–43 months)** of mostly serial work.
  - Neon is billed by compute-hour and separately from Cloudflare. Steady-state hosting is therefore likely **higher** than today (≈ $110–380/mo against ≈ $90–150), so the cost driver is not met. The case rests on latency, security, resilience, and consolidating everything except the database.
- **Decisions:**
  - Full program with the current team: **decided**.
  - Neon Singapore: **decided**.
  - H0 production hotfixes now: **decided**, with each step still needing its own Gate-2 approval.
  - Early production of the platform wins: **unanswered**. The default is to hold production and re-ask at the P2 exit with evidence (§15).

---

## 1. Context

<a id="fixed-decisions"></a>**Why:** the founder named four drivers: cost, TH/SEA latency, one platform, and security/resilience. **Fixed decisions (2026-09-27):** port off MongoDB to a Cloudflare-native database; fully rewrite the backend onto Workers with no long-term Containers; **execute on the preview lane only**, with production gated on preview evidence.

<a id="today"></a>**Today (verified):**

- **API** (`apps/api`): NestJS ^12 on Express 5, about 203k LOC, 57 modules and **553 ops / 83 controllers**, per `apps/api/src/audit/api-route-inventory.spec.ts:502-513`. About 184 Mongoose schemas over 108 collections. **43 `withTransaction` sites:** 16 money core, 12 policy, 12 identity/legal, 3 catalog. Money is stored as a JS double. `users` doubles as the money lock row (`withdraw.service.ts:5088-5124`).
- **Worker** (`apps/api/src/worker.ts`): the same AppModule. 41 jobs, 9 of them sub-minute. Mongo-lease outboxes. Legacy crons have no lock, only the `CRON_ENABLED` gate (`common/legacy-cron-gate.ts:13-17`). The heartbeat needs `RAILWAY_SERVICE_NAME` (`ops-alert/scheduler-heartbeat.writer.ts:49`).
- **Data:** Railway single-node `rs0` (network access: see the private risk register), about 1.49M docs (1.41M in `usermycashbacks`). Preview uses a database literally named `test`. R2 already holds media and the nightly `mongodump`. The Atlas copy is stale (see the private risk register).
- **Admin:** Next 16.3.5, next-auth v4, a Node `src/proxy.ts` gate, and a BFF to the API's private Railway hostname (`apps/admin/src/lib/adminUpstreamSafety.ts`; see the private risk register).
- **Customer web:** an Expo 58 static export behind nginx (`apps/app/nginx.conf.template`). It carries a 2,551-char CSP, `/__/auth` and `/ingest` proxies, strict 404s and a beta 308, locked by 20+ contract tests.
- **Already on Cloudflare:** the product DNS zone (proxied, with Access on the admin hosts), R2, Image Resizing and the `packages/admin-mcp` Worker.
- **Delivery:** Depot CI with ff-only lanes main → preview → production. Incident **#2785** (forged commits built into production) is contained; remediation status: see the private risk register.

<a id="s2"></a>

## 2. Challenge once (sequencing, not relitigating)

The chosen path is the most expensive and highest-risk option available. The sequencing below keeps it safe. **Every phase ends at a stop point that keeps its value on its own.** A stop means rolling back to the last clean point; the bridge is never left running indefinitely.

Ranked hotspots:

1. The money core: snapshot isolation must become `FOR UPDATE`/`SERIALIZABLE`, and double-precision money must become exact scaled integers.
2. Index fidelity: 236 unique, 172 partial and ~20 TTL indexes, plus collations.
3. Contract compatibility with installed native apps.
4. The sync bridge's lifetime.
5. The hot key.
6. PDPA across two stores.
7. **A moving target** **[R]**: Nest grew from 89k to 203k LOC in about 2 months.

## 3. Target architecture

| Component                                     | Cloudflare product                                                                                                                                                                                                                   | Notes                                                                                                                                                                                                                                                                                                                                                                                                        |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `gogocash-gateway`                            | Worker Routes on the preview and staging API hosts (later the production API host, **and the beta API host** **[R]**)                                                                                                                | Per-op routing via a ControlPlaneDO: overrides plus brake-only kill switches. It **rebuilds headers on every origin fetch:** pins `x-real-ip` to the inbound `cf-connecting-ip`, strips spoofable headers, and injects `CF_EDGE_HEADER` **[R]**. `invocation_logs=false`.                                                                                                                                    |
| `gogocash-customer-api`, `gogocash-admin-api` | Hono 4 + `@hono/zod-openapi`, zod 4, `placement.region="aws:ap-southeast-1"`                                                                                                                                                         | Each has its **own Hyperdrive config and Postgres role** **[R]**. Only admin-api holds `JWT_ADMIN_SECRET`.                                                                                                                                                                                                                                                                                                   |
| `gogocash-ingress`                            | Worker                                                                                                                                                                                                                               | Postbacks and HMAC webhooks (raw body), plus the Telegram webhook (grammY). A `postback-hold` Queue. Logs and traces **off**.                                                                                                                                                                                                                                                                                |
| `gogocash-jobs`                               | SchedulerDO + Cron Trigger heartbeat, Queues (each with a DLQ), Workflows, DO limiters                                                                                                                                               | DB work goes through a placed fetch entrypoint (placement ignores alarm, cron and queue handlers).                                                                                                                                                                                                                                                                                                           |
| `gogocash-signer`                             | No routes, RPC only, SignerNonceDO                                                                                                                                                                                                   | Accepts **only a reservation id** and re-reads it under its own SELECT-only role, with a daily-volume circuit breaker, a separate human-held deploy token and two-person review **[R]**.                                                                                                                                                                                                                     |
| `gogocash-app-web`                            | Workers Static Assets + Worker                                                                                                                                                                                                       | `run_worker_first` covers HTML, `.well-known/*`, `*.map`, `sw.js` and navigation routes, and the CSP is set in code on every HTML response **[R]**.                                                                                                                                                                                                                                                          |
| Admin                                         | Interim: Railway admin → an Access service-token BFF host on preview → gateway. Target: OpenNext, if the spike passes.                                                                                                               |                                                                                                                                                                                                                                                                                                                                                                                                              |
| System of record                              | **Neon PG 17.11, `aws-ap-southeast-1`**. Preview: Launch plan, one project, autoscale 0.25–1 CU. Production: **Scale** plan (uptime SLA, up to 30-day history), autoscale sized from P0 measurements. **Scale-to-zero OFF on both.** | Hyperdrive uses Neon's **direct (non-`-pooler`) connection string** with `pg@>8.16.3` or postgres.js, never the Neon serverless driver (Cloudflare's Hyperdrive guide for Neon). Two Hyperdrive modes: **caching disabled** for money, auth and read-after-write paths; cached for catalog only. **Neon branches** carry ETL rehearsals, the production-snapshot dry run, DR restores and CI test databases. |
| Evidence storage                              | A new **private** R2 evidence bucket per environment, with HMAC-signed routes                                                                                                                                                        |                                                                                                                                                                                                                                                                                                                                                                                                              |
| Temporary                                     | `apps/sync-bridge` on Railway, one per environment                                                                                                                                                                                   | Removed after each environment's W7 window.                                                                                                                                                                                                                                                                                                                                                                  |

**Hostnames never change.** API, web, admin and every postback or webhook host+path stay as they are; mobile binaries and the Salt Edge URL-bound signature depend on them.

## 4. Database, schema and money

- **Why Postgres, not D1:**
  - D1 rejects `BEGIN`, and only `batch()` is atomic, which cannot express the 16 read-branch-write money transactions.
  - D1 is REST-only from outside Cloudflare (1,200 req/5 min), so Nest could not share data with it during the strangler.
  - D1 is single-threaded per database, has no Singapore jurisdiction, and DO SQLite cannot query across objects.
  - **What would flip it:** D1 shipping GA interactive transactions plus an ASEAN jurisdiction.
- **Why Neon (founder pick) and what it costs:**
  - For: Singapore residency, PG 17.11, branching, history up to 30 days on Scale, and an official Hyperdrive guide.
  - Against: it is billed separately from Cloudflare, so the one-invoice goal is lost for the database.
  - Against: compute is billed per CU-hour ($0.106 on Launch, $0.222 on Scale, storage $0.35/GB-month; Neon's pricing page), so an always-on database costs more than PlanetScale's $47 HA SKU.
  - Against: there is no hot-standby replica, so availability comes from Neon's storage redundancy plus compute restart. **P0 measures the compute-restart RTO**; UNVERIFIED until then.
  - PlanetScale remains the documented fallback.
- **Hyperdrive limits:** PG ≤17.x (pin 17, not Neon's 18.6), no advisory locks, LISTEN/NOTIFY, SQL PREPARE or session SET. A lint rule bans all four.
- **Connection budget [R]:** Neon's `max_connections` scales with compute size. In P0, measure it at the chosen minimum and maximum CU and write it into ADR-001. Example split: TX 12, cached 4, bridge 3, fence 2, ops 2. Set `max_concurrency` on every Queue consumer and `lock_timeout='2s'`. Set the autoscaling minimum so the budget holds at the smallest size.
- <a id="s4-schema"></a>**Schema (`packages/db`, drizzle-kit, migrations applied only by Depot):**
  - One schema per context.
  - `id CHAR(24)` keeps ObjectId hex (JWT `sub`, deep links, PostHog).
  - **Per-field-group `src_ts`** columns **[R]**.
  - JSONB plus zod for mixed fields.
- <a id="s4-money"></a>**Money [R, critical]:**
  - An asset/exponent table with THB=2 and **USD/USDT/cUSD=6**, matching `withdrawCurrencyScale`.
  - **On-chain amounts are `NUMERIC(78,0)` base units**, stored with chain id, token and decimals.
  - Points get their own declared scale, and asset codes are `VARCHAR`.
  - New `packages/money` reproduces **every Nest rounding function bit-for-bit** (`Math.round`, the EPSILON variant, `toFixed(2)`), backed by property tests over 10⁷ doubles. The ETL **never re-rounds**: a value is either exact at scale or logged to `sync.money_conversion_anomalies`.
  - Any move to half-even is a finance-signed change made only after the flip.
- **Isolation:** per-user serialization uses `SELECT … FOR UPDATE`, replacing `$inc withdraw_lock_seq`. Multi-row read-then-write uses `SERIALIZABLE` plus a `withTx` retry on 40001/40P01. No external I/O inside a transaction (lint rule). Each of the 43 sites gets a written decision and a named concurrency test in `docs/migration/tx-sites.md`.
- **Index fidelity:** generate DDL from a **fresh live `listIndexes`** export, including **collations** **[R]**; for example the case-insensitive unique on `withdraws.tx_hash` becomes `lower(tx_hash)`.
  - Non-sparse uniques become `NULLS NOT DISTINCT`.
  - Partial indexes become `WHERE` predicates.
  - TTL indexes become `expires_at` plus batched deletes.
  - A CI parity diff runs with written waivers.
  - A boot fence replaces the `hello.setName` probes.
- <a id="s4-least-privilege"></a>**Least privilege [R]:**
  - Per-Worker roles: `customer_rw`, `admin_rw`, `ingress_rw`, `jobs_rw`, `signer_ro`, `bridge_rw`, `shadow_ro`, `ops_ro`, and a time-boxed `ops_break_glass`.
  - Money state transitions run only through `SECURITY DEFINER` functions that check invariants.
  - `sslmode=verify-full`.
- <a id="s4-sync-bridge"></a>**Sync bridge (`apps/sync-bridge`):**
  - **Backfill:** a cursor scan by `_id`, with transforms in `packages/data-model/transforms/*` shared by CDC, golden tests and the ETL.
  - **Forward CDC:** `changeStreamPreAndPostImages` with `fullDocument:'required'` **[R]**. Events are **grouped by `(lsid, txnNumber)` and applied as one Postgres transaction** **[R]**. Upserts are monotonic on `src_ts`, and deletes propagate.
  - **Reverse mirror:** an AFTER trigger feeds `mirror_outbox`, and the bridge applies field-level `$set` to Mongo. **Loop suppression keys on `session_user='bridge_rw'`, never on a GUC** **[R]**.
  - **Reconciler:** hourly counts, `(id,src_ts)` hashes and per-user money sums. It alerts on any mismatch or when lag p99 exceeds 15 s.
  - **Prerequisite:** production Mongo ≥ 6.0.
- **Write fence [R]:** the Nest driver-level fence (`apps/api/src/common/migration-write-fence.ts`, `LEGACY_WRITE_FENCE[_MODE]`) **plus a Mongo-role fence** that uses `revokePrivilegesFromRole` on owned collections. The Mongo fence exists because most of the 149 scripts bypass Nest.

<a id="s5"></a>

## 5. Strangler mechanics

- **Routing files:** `packages/api-contract/route-manifest.json` is generated from `apps/api/scripts/generate-api-route-inventory.ts`. It lists guards, roles, `@RateLimit`, the DTO, statuses **and admin `scope`** (AdminScopeService call sites) **[R]**. Alongside it: a hand-kept `safety.json`, `owners.json[env]`, and a CI drift test. The matcher resolves in Nest registration order.
- <a id="s5-rules"></a>**Rules:**
  - One writer per table or field group.
  - Canary **reads only**. Writes flip from 0 to 100% atomically together with data ownership.
  - Transaction clusters never split.
  - **Payout and identity-to-money fields** (`address`, payout destinations, `withdrawmethods`, `verified_phone_e164`, `email_mcb`) stay in the **money group** until W7 **[R]**.
- **Error envelope [R]:** a byte-identical port of `SanitisedExceptionFilter`: `{statusCode, message, allowlisted code/reference_counts/retry_after_seconds, timestamp, path}`. A class-validator-compatible message map is generated from the metadata of 2,336 DTO decorators. Golden normalizers compare status plus `Set-Cookie`, `Content-Type`, `Location` and `Cache-Control`.
- **Harness (`packages/api-contract-golden`):**
  - A deterministic record/replay lane.
  - Live shadow of safe reads under `shadow_ro`.
  - A write lane on cloned state.
  - `db-conformance.yml`: the same concurrency suite on both stacks (50-way withdraw → exactly 1 winner, SKIP LOCKED leases, a mixed-case `tx_hash` duplicate rejected).
  - An **authorization matrix** (op × role × region × channel, including 403 and filtered-row negatives) **[R]**.
  - An hourly `preview-journeys.yml`.
  - Diffs are **order-sensitive by default** and have **per-op sample floors** **[R]**.
- **Internal surfaces [R]:** Workers verify `Cf-Access-Jwt-Assertion` themselves on `/__control/*` and `/internal/*`, whatever the transport. Service-binding callers get narrow `WorkerEntrypoint` RPC classes instead of the whole fetch handler. Path-normalization tests cover `%5F_control` and `//__control`.
- **Nest-only verification lane [R]:** until production cutover, keep an owners.json lane pinned to Nest for every op (for example the staging API host), because production still runs that code. Production `promote.yml` requires green pre-deploy verify **and** golden replay on that lane.
- **Nest change policy [R, critical]:** once a wave starts, new features in its domain are **built Workers-first**, and Nest gets only security and money fixes. Otherwise every Nest change ships with a golden fixture and a matching Workers PR. Each wave has a scope-freeze date, and a **port-tax line** of 20–40% per wave is budgeted.

<a id="s6"></a>

## 6. Phased roadmap

| Phase  | Goal                                                              | ew (P50–P90)                           | Indicative month (current team, cumulative P50) | Stop point                          |
| ------ | ----------------------------------------------------------------- | -------------------------------------- | ----------------------------------------------- | ----------------------------------- |
| **H0** | **Production security hotfixes (not migration; each Gate 2)**     | 1–2                                    | 0–1                                             | n/a                                 |
| P0     | Evidence and go/no-go spikes                                      | 4–6                                    | 1                                               | yes                                 |
| P1     | Control plane and hardening                                       | 8–11                                   | 3                                               | yes, the value stands alone         |
| P2/W0  | Gateway pass-through, Workers kernel, bridge, harness             | 18–24                                  | 7                                               | yes (bridge stopped, gateway stays) |
| F      | Frontend track (customer web, admin spike)                        | 8–14                                   | 9                                               | independent                         |
| P3/W1  | Market config (owned) plus catalog read-ahead                     | 7–10                                   | 10                                              | yes, **velocity recalibration #1**  |
| P4/W2  | Policy, categories, search, legal content, media                  | 10–15                                  | 13                                              | go/no-go #1                         |
| P5/W3  | Notifications, outboxes → Queues, support inbox, spend, ops-alert | 12–17                                  | 15                                              | **recalibration #2**                |
| P6/W4  | Identity, access, consent, entitlements                           | 18–26                                  | 19                                              | go/no-go #2                         |
| P7/W5  | Affiliate tracking, commercial catalog                            | 16–23                                  | 23                                              |                                     |
| P8/W6  | Rewards engine in shadow (≥30 daily cycles)                       | 16–23                                  | 26                                              | **W7 go/no-go**                     |
| P9/W7  | Money core freeze and flip, signer                                | 14–21                                  | 29                                              |                                     |
| P10    | Preview decommission, DR drill, evidence pack (+30-day soak)      | 3–5                                    | 31                                              |                                     |
| P11    | Production (gated bundles PC-A..E)                                | ≥25–35% of preview wave effort **[R]** | 36+                                             | per bundle                          |

The months assume about 1.5 effective FTE at 85% utilization, about 1.3 ew per week, running **mostly serially**. With the current team, F, W5 and W6 cannot overlap as the parallel plan assumed. Agent leverage is UNVERIFIED. Replace these months with measured ew per op and per kLOC after W1 and after W3, and re-baseline before go/no-go #1 **[R]**.

**Program cadence for the current team (as decided):**

- **Quarterly go/no-go review** with the founder, based on measured velocity, the port-tax trend and the two-stack cost. Stopping always means rolling back to the last clean point.
- **The Nest change policy is mandatory from W1** (§5). Over about 3 years, the port tax is the main risk to convergence.
- **Shrink before porting:** each wave starts by deleting dead routes and modules (reuse `apps/api/src/dead-scaffold-removal.spec.ts`) and measuring route usage on production from PostHog/API logs. Unused operations are retired rather than ported, each as its own decision.
- **Agent use:** agents write transforms, zod schemas, handlers and golden fixtures. Humans own the transaction-site decisions, the security reviews and every Gate-2 flip. Do not run full test suites in workflow agents (180 s watchdog); run them from the main thread.

<a id="h0"></a>

### H0: production security hotfixes (do now, independent of the migration) [R, critical]

The step details are in the private risk register. The steps stay listed here so that references to them resolve.

1. <a id="h0-step-1"></a>See the private risk register.
2. <a id="h0-step-2"></a>Retire the Atlas rollback copy; the R2 dumps are the rollback copy (see the private risk register).
3. <a id="h0-step-3"></a>Finish #2785 human actions 1–5 (credential revocation and rotation; see the private risk register). **Buy GitHub Team** and enforce branch protection on main, preview and production (no force-push, PRs required).
4. <a id="h0-step-4"></a>See the private risk register.

### P0: evidence and spikes (read-only plus throwaway resources)

- <a id="p0-hard-gate"></a>**Hard gate [R]:** no new Cloudflare, Neon or signer credential exists until H0 step 3 is done.
- **Collect:**
  - A zone and account snapshot via a read-only token: Workers Paid, plan, Bot Fight Mode, WAF, Transform and Redirect rules, Worker routes, Access apps.
  - The cost baseline from 3 months of invoices (`docs/cloudflare-migration/cost-baseline.md`).
  - The env-name census, names only.
  - The preview scheduler-owner map.
  - The TH latency baseline from PostHog `api_slow_response` by endpoint group.
  - Beta API host traffic by app version **[R]**.
  - The partner IP-allowlist inventory and the registered postback host+path pairs.
- **Spikes:**
  - A placed Worker → Hyperdrive → Neon Singapore (direct endpoint, scale-to-zero off): p50/p95 for 1, 5 and 20 queries from BKK.
  - 1,000 concurrent withdraws → exactly 1 winner.
  - Gateway on a throwaway host: client IP, signed Stripe/RevenueCat webhooks and an Involve postback arrive byte-identical, 10 MB multipart, a 25 s mint, and the CF-Connecting-IP on the BFF and admin-mcp paths.
  - Hono startup with 250 routes.
  - Change-stream kill and resume.
  - **Neon-specific:**
    - `max_connections` at the minimum and maximum CU.
    - Latency during autoscale transitions.
    - Compute-restart RTO: restart the compute under a 1 s lease-poll load and measure the error window.
    - PITR restore to a branch: time and correctness.
    - Measured CU-hours under replayed preview load, which feeds the cost model.
- <a id="p0-audits"></a>**Audits on the restore-drill copy only:** money precision against the asset scales, atomic amounts, the null/missing census, duplicates against intended uniques, and a collation census (new read-only `apps/api/scripts/audit-money-precision.ts`).
- **Maps:** `docs/migration/tx-sites.md`, `coupling-register.md`, and `data-clusters.json` (with a CI drift check).
- **Other:** a consented Thai slip OCR eval on Workers AI. ADRs 001–004. Amend `knowledge/delivery/legacy-gcp.md:31`.
- **PDPA [R]:** sign the DPA and update the privacy notice **before any production-derived byte leaves Railway**. Rehearsal branches are deleted within 7 days.
- **Exit:**
  - Placed DB round trip p95 ≤ 5 ms per query, and a 5-query BKK route at or below the Nest p95.
  - Neon compute-restart error window ≤ 60 s, with money paths failing closed during it.
  - Otherwise fall back to PlanetScale or rethink.
  - 1,000/1,000 withdraw trials with one winner.
  - Gateway overhead p95 ≤ 10 ms.
  - The partner-allowlist list is empty, or each entry has an egress plan.
  - `docs/migration/phase0-evidence.md` records every spike as PASS/FAIL.

### P1: control plane and hardening (Nest changes inert by default)

1. **Delivery:**
   - wrangler pinned in `infra/cloudflare/package.json`.
   - `.depot/workflows/workers-deploy.yml`, which runs the provenance checks **before `npm ci`**, asserts the SHA, and uploads with `wrangler versions upload --tag <sha>`.
   - `scripts/cloudflare-deployment-identity.mjs`, a sibling of `railway-deployment-identity.mjs`.
   - `scripts/cloudflare-rollback.mjs`, restricted to a known-good allowlist.
   - `scripts/cloudflare-apply-secrets.sh`, cloned from `railway-apply-secrets.sh` (stdin only, refuses xtrace).
   - `scripts/cloudflare-config.test.mjs`: `workers_dev`/`preview_urls` false, ≤100 names per Worker, a negative fixture.
   - Pilot on admin-mcp.
2. **Heartbeat fix (spec first):** `SCHEDULER_OWNER_NAME` with a fallback to `RAILWAY_SERVICE_NAME`. Alert on a never-beaten or doubled owner, and ping `OPS_HEARTBEAT_PING_URL`.
3. **Platform-neutral identity:** `DEPLOY_ENV` and `DEPLOY_REVISION`, dual-read, in `deployment-proof.ts`, `revenuecat-deployment-environment.ts`, the QA guard, `adminUpstreamSafety.ts` and `webEnvManifest.mjs`.
4. **Schedulers:** a per-job `LEGACY_CRON_DISABLED_JOBS` in `legacy-cron-gate.ts`, with the sweep spec covering all 41 stable ids. Nest `JOB_FENCE_BACKEND=none|postgres` (preview only).
5. **Edge trust [R]:** create and verify a **Transform Rule that injects `CF_EDGE_HEADER` on the preview and staging API hosts _before_ setting `CF_EDGE_SECRET`**, or defer the secret to P2. The admin BFF verifies the Access JWT and forwards the staff IP. The exit test: two client IPs produce two buckets on mobile, web, admin-mcp and a postback.
6. **Webhooks:**
   - WAF skip rules for the exact webhook paths only.
   - Bot Fight Mode off on the API hosts.
   - Signed and unsigned probes in `staging-smoke.yml`.
   - A 5-minute synthetic postback that alerts on anything other than 200 (Involve disables a URL after repeated non-2xx; `involve.controller.ts:173-175`).
   - Salt Edge callback hardening (see the private risk register).
7. **Redaction [R]:** `packages/edge-kit/src/redact.ts` ports `apps/api/src/common/sanitise-log-url.ts` **exactly**: it redacts **every** query value and path patterns such as `/bot\d+:[^/]+`. A canary-token test must pass. Traces are **off** on every Worker that sees secret URLs, and **no traces go to PostHog** (PDPA); traces stay in Cloudflare.
8. **Preview data platform:**
   - A Neon project `gogocash-preview` on the Launch plan in `aws-ap-southeast-1`, PG 17, scale-to-zero off.
   - A protected `main` branch, plus time-boxed rehearsal and CI branches deleted within 7 days.
   - Per-Worker Hyperdrive configs and roles.
   - A nightly `pg-backup.yml` (`pg_dump -Fc` to R2) and a weekly `pg-restore-drill.yml` cloned from `mongo-restore-drill.yml`.
9. **Liveness and DR:** set `sleepApplication:false` on api-preview (`apps/api/railway.preview.json:17`). **Close #1088 as a hard exit** (oplog restore plus dead-man pings) **[R]**.

- **Exit:**
  - admin-mcp deployed by CI and identity PASS.
  - A rollback drill in ≤ 5 minutes.
  - An induced owner stop pages within 10 minutes.
  - Two concurrent `daily_points` runs → 1 execution.
  - The postback canary is green for 7 days.
  - `cd apps/api && npm test` green (baseline 516 suites / 6,632 tests).

<a id="p2"></a>

### P2/W0: gateway, kernel, bridge, harness

- **Contract and gateway:**
  - `packages/api-contract`.
  - `apps/gateway` with `/__gateway/proof` and the ControlPlaneDO. Brakes return the exact Nest 503 for the `WITHDRAWAL*` and `MINIPAY_ENABLED` route sets.
  - Routes go live 10% → 100%. admin-mcp moves to a service binding.
- **Kernel and data:**
  - `packages/workers-kernel`: jose HS256 over the same secrets, Firebase x509 verification, Access JWKS, `bcryptjs` verifying existing `$2b$` hashes, guard order auth → terms → rateLimit, a RateLimiterDO.
  - `packages/db`.
  - <a id="p2-bridge"></a>`apps/sync-bridge`, budgeted at 10–12 ew, with first read-models for the auth fields, admin roles and terms.
  - The harness.
- **Pre-deploy verify:** `pre-deploy-verify.yml` and `scripts/railway-acceptance.sh` check both the Nest SHA and the gateway proof.
- <a id="p2-dry-run"></a>**Full production-snapshot ETL dry run [R]:** all 108 collections with 0 constraint violations, on a restricted branch covered by the DPA.
- **Exit:**
  - 100% of preview API traffic through the gateway for 7 days, with 0 gateway 5xx.
  - The canary token absent from every sink.
  - Bridge lag p99 < 5 s, checksums at 0, kill-and-resume passing.
  - JWT cross-verification green.
  - The brake drill returns the 503 within 10 s.
- **Rollback:** delete the Worker routes (seconds), then stop the bridge.

<a id="waves"></a>

### Wave phases P3–P9 (each: tables and transforms → backfill and CDC → handlers → golden 100% → shadow ≥99.5% with 0 unexplained diffs in the last 1,000 → 7-day report-mode fence → enforce → flip ownership and routes together → soak → rehearsed reverse runbook, about 15 minutes)

| Wave | Modules                                                                                                                                                                             | Key collections                                                          | Ops                    | Tx         | Risk   | Why here                                                                                                                   |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | ---------------------- | ---------- | ------ | -------------------------------------------------------------------------------------------------------------------------- |
| W1   | app-chrome, home-layout, countries, app-open-popup, auth-provider-availability, market-availability, admin config ops, plus read-ahead of offer/catalog GETs                        | market_*, countries, banners, topbrandconfigs                            | 35–45 (+25 read-ahead) | 1          | R3     | No foreign writers; first TH latency win; proves the flip loop                                                             |
| W2   | policy, categories, admin search/discover, legal content, media (Images binding with metadata stripping, #1861), google-drive retire                                                | policies, policy_*, categories, legal_documents                          | 70–80                  | 11         | R3     | First real tx cluster, no money edge; first cron handover                                                                  |
| W3   | notification, campaigns, analytics, support-inbox, spend (OCR per decision), ops-alert, dashboard (`$facet` → CTEs)                                                                 | outbox delivery state, pushdevices, `support_*`, `spend_*`               | 50–60                  | 0          | R2/R1  | Retires Mongo-as-queue; the watchdog covers both runtimes before any money job moves; evidence moves to the private bucket |
| W4   | auth, user, legal acceptance, pdpa, play-integrity, product-access, customer-billing, memberships, telegram (webhook), registration (Postgres tx + outbox, freeze at `occurred_at`) | users **identity group only**, user_identities, OTP, `admin_*`, `pdpa_*` | 110–120                | 12         | R1     | The kernel and W3 email are ready; money fields stay with Nest                                                             |
| W5   | involve (except the postback), xtra, affiliate syncs, golink (SSRF: DoH plus per-hop checks), compare, brand, sponsor, gototrack, the offer remainder                               | offers (except `extra_point`), deeplinks, affiliate_mint_reservations    | ~120                   | 3          | R2     | `offers` has 9 writer modules, so it moves after identity                                                                  |
| W6   | point, quest-task-engine, quest-provisional-score, tasks, partner, ads, **in shadow**                                                                                               | shadow_* only                                                            | 55–60 (not routed)     | 16 decided | R0-adj | Proves ledger equivalence with zero user impact; **≥30 zero-diff daily cycles**                                            |
| W7   | withdraw, admin money routes, wallets, coupons, mycashback, referrals, postbacks, commerce/Stripe, fx, plus W6                                                                      | conversions (incl. `ingest_fx_pending`), `fx_rate_snapshots`, withdraws*, usermycashbacks (1.41M), users money group | ~100 + W6              | 16         | R0     | The users row is the lock, so the cluster flips once, last                                                                 |

<a id="cross-wave-erasure"></a>**Cross-wave erasure [R]:** a single erasure orchestrator with an erasure ledger. Each store's current owner runs its step, and the Nest purge component stays until W7. The 03:00 UTC purge becomes an event with steps per context. There is a data inventory of every new store (Queues, DO, Workflows, logs, R2) with retention and an erasure path, and a lint rule forbids PII in Workflow params. The W4 exit is 0 rows for the user in a dual-store scan.

**Script path [R]:** a per-wave inventory of the 149 scripts (port, retire or keep on Nest), budgeted at 4–8 ew. The end state is `packages/ops`, run as audited Depot `ops-run` jobs from an allowlist, dry-run by default, under `ops_ro` or a time-boxed `ops_break_glass`.

<a id="w7-freeze"></a>**W7 freeze and flip (target under 30 minutes, rehearsed twice on clones):**

1. Edge brakes on and `WITHDRAWALS_ENABLED=false`. Money jobs are disabled per job.
2. **Driver and Mongo-role fences enforced on every money collection.**
3. **An unconditional postback hold:** validate the token, return the partner's expected 200, and enqueue to `postback-hold` (14-day retention).
4. CDC catch-up to lag 0, then a per-user reconcile with 0 diffs.
5. Flip atomically and pre-seed `job_runs` for the flip-day windows.
6. Drain the hold, then unfreeze in stages: postbacks → crons → withdraw requests → settlements.
7. Keep the reverse mirror for ≥ 14 days.

The signer holds a preview **testnet key only**. The exit test is 500-way withdraw concurrency with exactly 1 winner.

### P10: preview decommission

After the window: stop the mirror, set all preview owners to Workers, scale Nest and the bridge to 0 and then delete them (Gate 2), and keep a final Mongo archive for 90 days. Run a full DR drill.
**Exit:** 553/553 ops on Workers, and 30 days at SLO with 0 money diffs.

<a id="p11"></a>

### P11: production (every step Gate 2; entry requires the DPA and notice, retired Cloud Run and Atlas, a key-custody decision, a Neon **Scale** production project, and a human-dispatched Specified-Workers token)

- **PC-A:** gateway pass-through on the production and beta API hosts, plus customer web on Workers. The default is to hold until P10; the founder re-decides at the P2 exit (§15).
- **PC-B/C/D:** bundles W1–W3, W4–W5 and W6–W7, each with 2 ETL rehearsals and a 30-day mirror window. The W7 freeze runs **19:00–20:30 UTC** (02:00–03:30 BKK); money jobs need ≥ 14 production shadow cycles first.
- **PC-E:** decommission Railway and Mongo, delete the Nest modules, rewrite `RECOVERY.md`, `knowledge/delivery/deploy-lanes.md` and `docs/railway-env-matrix.md`, and publish the cost comparison.
- **Beta API host retirement:** a minimum-version force-update, then a 308 or 410, as its own decision.

### F: frontend track (parallel)

- **Customer web:**
  - `apps/app/edge/contract.mjs` is the single source. It renders `nginx.conf.template` byte-identically and drives the Worker.
  - `not_found_handling:"none"` plus `run_worker_first`.
  - AASA and assetlinks served as `application/json` with `no-cache`.
  - `/__/auth` and `/ingest` proxies (the latter behind the Rate Limiting binding).
  - Keep `webExportEnvGuard.mjs` and fail-open ARG parity (gogocash-feature-flags).
  - Port the nginx contract tests to a parity table.
  - Start on preview and app-staging.
  - **Exit:** 14 days of 0 probe failures, **a positive CSP-header probe per route** **[R]**, `scripts/verify-firebase-oauth-redirects.mjs` PASS plus a manual iOS Safari Google sign-in, and the correct AASA from Apple's CDN.
- **Admin:** a 1.5-ew OpenNext spike on Next 16.3.5 (Node `proxy.ts` is experimental). Test next-auth v4 on workerd and a 32 MiB upload in a 128 MB isolate. The fallback is a wrapper Worker or staying on Railway.

## 7. Schedulers and outboxes

- **Engine:**
  - A singleton **SchedulerDO** stores Nest's exact spec and timezone strings and evaluates them with croner (seconds, IANA timezone) using ms alarms.
  - One `* * * * *` Cron Trigger re-arms it and pings the dead-man URL.
  - **Workflow ids are `${jobId}_${yyyyMMddHHmmss}`**, created with `createBatch`. **A throw is never treated as "already fired"**; it pages **[R]**.
  - Runs are fenced in `ops.job_runs UNIQUE(job, window_start)`.
- **Fire times:** preserved exactly. **Never set TZ.**
  - The 5 BKK-pinned jobs: 03:30 → 20:30 UTC, 05:00 → 22:00, 06:00 → 23:00, 06:15 → 23:15.
  - The UTC jobs stay UTC: points 00:00, payout 00:01, purge 03:00, second offsets kept.
  - A parity test checks the next 400 instants for all 41 sites.
- **Handover:** always stop-then-start, with 5 fence layers. A gap of one interval is acceptable; two owners never are.
- **Sub-minute drains:**
  - Commit-then-enqueue to Queues, plus a 1-minute `FOR UPDATE SKIP LOCKED` sweeper.
  - Consumers are idempotent on the outbox id, and every queue has a DLQ.
  - The Optimise 12 s throttle moves into a VendorRateLimiterDO.

## 8. Security, secrets and PDPA

- **Security-review gates:**
  - SR-1: edge trust and control plane.
  - SR-2: auth kernel, redaction and bridge credentials.
  - SR-3: media.
  - SR-4: webhooks.
  - SR-5: identity and PDPA.
  - SR-6: SSRF and partner credentials.
  - SR-7: signer and ledger.
  - SR-8: pre-production.
- **Hot key:**
  - Preview uses a new testnet key as a GA Worker secret, **not Secrets Store** (open beta).
  - Production uses a KMS non-exportable secp256k1 key behind the signer (decision later).
  - Retire every other copy of the key after the window (see the private risk register).
  - Correct the knowledge doc that says the key is "unused".
- **PDPA:**
  - Neon (AWS Singapore) and the Cloudflare products (Workers, Hyperdrive, Queues, DO, Workflows, Logs, Workers AI) are new processors. Sign a DPA with Neon and update `docs/legal/thai-alignment/drafts/privacy-notice.filled.md:222-236` **before** any production-derived data moves **[R]**.
  - Backup-retention disclosure.
  - Dual-store erasure.
  - Consented OCR eval.

## 9. CI/CD and release control plane

- **Depot only:** no Workers Builds and no PR preview URLs (#2785).
- **Tokens:** preview uses a Specified-Workers token without routes or DNS, and routes and DNS stay human-held. Production is dispatched by a human in P11. The signer is excluded from every CI token.
- **Kill switches:** ControlPlaneDO brakes (≤ 5 s memo), Postgres `ops.runtime_flags` that **fail closed** for money, and never KV for money flags.
- **Env vars:** about 185 names against 128 per Worker, split across 6 Workers with bindings in place of `MONGO_URI`/`R2_*`/`RAILWAY_*`, plus one zod-validated JSON config var per Worker.

## 10. Observability and DR

- **Logs and metrics:** Workers Logs (7 days) with invocation logs off on URL-secret Workers, Logpush to private R2 with a field allowlist, and Analytics Engine for shadow diffs, bridge lag, per-op TH p95, DLQ depth and job fire/miss counts.
- **Alerts:** bridge lag or mismatch, 0 or 2 scheduler owners, DLQ age over 1 h, postback canary not 200, fence hits, identity mismatch, zone drift.
- **Backups:** Neon history (7 days on preview Launch, up to 30 days on production Scale) with point-in-time restore to a new branch, plus a nightly `pg_dump` to R2, plus **a copy outside the production Cloudflare account** (a separate account with a write-only token and bucket lock) **[R]**. PDPA disclosure: erased data persists for the history window plus the dump retention.
- <a id="s10-dr"></a>**Cross-store DR runbook [R]:** restore Mongo (oplog PITR) and Neon (a branch at the same timestamp) to a common timestamp, rewind the bridge checkpoints, and reconcile to 0 diffs. Drill it before go/no-go #1 and again before PC-B.

## 11. Cost (monthly, list prices 2026-09-27; replace with P0 invoices)

|                                                                     | Today (UNVERIFIED)   | Target                                              |
| ------------------------------------------------------------------- | -------------------- | --------------------------------------------------- |
| Railway (all services, Mongo, crons)                                | ≈ $55–200            | $0 (admin ≈ $5–10 if it stays)                      |
| GCP parked + Atlas copy                                             | $1–67                | $0                                                  |
| Workers Paid + DO/Queues/Workflows/Hyperdrive/Logs                  | ≈ $0–5               | ≈ $5–13                                             |
| Neon production (Scale, $0.222/CU-h, always on, 0.5–2 CU autoscale) | —                    | ≈ $81–324 (≈ $162 at 1 CU average) + storage ≈ $1–5 |
| Neon preview (Launch, $0.106/CU-h, always on, 0.25–1 CU)            | —                    | ≈ $19–77                                            |
| R2, Images, Workers AI                                              | $1–3                 | ≈ $2–10                                             |
| GitHub Team (H0) / optional zone Pro                                | —                    | +$16 / +$20–25                                      |
| **Total**                                                           | **≈ $90–150 likely** | **≈ $110–380, likely ≈ $200**                       |

The Neon rows are list prices from Neon's pricing page, 2026-09-27; replace them with P0-measured CU-hours. Holding production at a lower CU or using the Launch plan (≈ $77 at 1 CU, 7-day history, no SLA) cuts cost but weakens DR, and would be its own decision.

**Transition:** the preview dual-stack costs about +$30–95/mo for about 30 months. It peaks at about $250–450/mo during the production overlap windows.

**Honest net:** the cost driver is not met at steady state with Neon; hosting rises by about $0–230/mo. The one-off cost is about 200 ew of engineering plus at least 3 external security reviews. Track the drivers that _do_ improve as KPIs:

- TH p95 per endpoint group against the P0 baseline.
- RPO: about 24 h down to minutes.
- Platforms: 3 down to 2 (Cloudflare plus Neon).
- Signer blast radius.

## 12. Top risks

| Risk                                                                      | Mitigation                                                                                                                                  |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Money semantic drift (isolation, rounding)                                | Per-site isolation decisions, `packages/money` bit-exact, db-conformance, ≥30 zero-diff shadow cycles, flip rehearsed twice                 |
| Index or collation guard lost                                             | DDL from live `listIndexes` including collations, CI parity diff, P0 duplicate cleanup                                                      |
| Bridge divergence; program stalls with two stacks forever                 | Transaction-grouped CDC, identity-based loop suppression, Mongo-role fence, hourly reconcile, stop = roll back to the last clean point      |
| Capacity vs a moving target                                               | Nest change policy, port-tax budget, P50/P90 estimates, recalibration after W1/W3, W7 only when funded                                      |
| Money cron double-run or silent death                                     | P1 heartbeat fix, per-job gates, 5 fence layers, valid Workflow ids, induced-stop drills                                                    |
| Postback loss                                                             | Exact-path WAF skips, BFM off, 5-minute canary, validated-200 hold during freezes                                                           |
| Rate-limit trust collapse                                                 | Transform Rule before the secret, `x-real-ip` pinning, two-IP bucket tests                                                                  |
| Native-app contract break                                                 | Exact `SanitisedExceptionFilter` port, message map, header normalizers, hostnames unchanged                                                 |
| Admin RBAC regression                                                     | Authorization matrix incl. region scope and channel, negative goldens                                                                       |
| Hot key misuse                                                            | Reservation-id-only signer, circuit breaker, separate deploy token, KMS in production                                                       |
| Log/trace leakage of secrets or PII                                       | Full query redaction, traces off on URL-secret Workers, no traces to PostHog                                                                |
| PDPA (new processors, two stores)                                         | DPA and notice before data moves, erasure orchestrator, data inventory                                                                      |
| Neon compute restart or autoscale blip on the money path (no hot standby) | P0 RTO measurement; scale-to-zero off; money paths fail closed; `withTx` retry; fallback to PlanetScale HA if the error window is over 60 s |
| Neon cost overrun (CU-hours from 1 s pollers and Hyperdrive pools)        | Commit-then-enqueue replaces 1 s polls; P0-measured CU budget; Neon usage alert; right-size the autoscale range quarterly                   |
| About 3-year serial program with the current team                         | Quarterly go/no-go, shrink-before-port, mandatory Workers-first policy, every phase a clean stop point                                      |

## 13. Verification (PASS/FAIL receipts per phase)

- **Reused skills:**
  - gogocash-api-testing: `cd apps/api && npm test`, **main thread only**, because workflow agents have a 180 s watchdog.
  - gogocash-depot-ci: REST check-runs, `node --test scripts/ci-workflows.test.mjs`.
  - gogocash-promote: ff-only lanes.
  - gogocash-identity, gogocash-activation, gogocash-posthog, gogocash-feature-flags, gogocash-ota-vs-native, gogocash-app-web-images, gogocash-admin.
- **Checks per phase:**
  - **P0:** `docs/migration/phase0-evidence.md` with spike commands and p50/p95, 1,000/1,000 withdraw winners, and audit counts.
  - **P1:** `node --test scripts/cloudflare-config.test.mjs` (the negative fixture must fail); identity PASS on admin-mcp; rollback ≤ 5 min; heartbeat specs RED → GREEN; induced-stop page ≤ 10 min; one concurrent `daily_points` run; two-IP bucket test; API suite green.
  - <a id="s13-w0"></a>**W0:** `npm run audit:api-route-inventory` (`apps/api/package.json:12`) equals the manifest; `scripts/railway-acceptance.sh` and pre-deploy verify green through the gateway on ≥ 3 promotes; canary-token scan of every sink = 0; bridge kill-and-resume; `pg-restore-drill` PASS; full-snapshot ETL with 0 violations.
  - **W1–W5:** `api-golden.yml` 100%, shadow ≥ 99.5%, db-conformance and the authorization matrix green on both stacks, hourly `preview-journeys.yml`, e2e Playwright through the new path, 0 reconcile diffs, 0 enforce-mode fence hits, and a rollback drill with equal checksums.
  - **W6/W7:** ≥ 30 zero-diff cycles (report signed by the founder), 500-way withdraw concurrency with one winner, postbacks held = ingested, RTO ≤ 30 min.
  - **P10/P11:** 553/553 ops on Workers, DR drill, production-smoke plus the postback canary, the AASA served by Apple's CDN after the web flip, and cost against the model.

## 14. Decisions deferred to their phase (with recommendations)

- **OCR:** Workers AI if the Thai eval passes, otherwise QR-only (P0 eval, W3).
- **Admin runtime:** Railway interim, then OpenNext if the spike passes (F).
- **Key custody:** KMS remote signer (before P11).
- **Deploy authority:** CI for preview, human-dispatched production (P11).
- **Registration:** asynchronous quest enrollment via outbox, freeze at `occurred_at` (W4).
- **Telegram:** move to a webhook (W4).
- <a id="s14-bug-for-bug"></a>**Bug-for-bug policy:** replicate, then fix after the flip (W1).
- <a id="s14-rollback-windows"></a>**Rollback windows:** 14 days on preview, 30 days in production and for W7.
- **Retire parked GCP:** before PC-A.

<a id="s15"></a>

## 15. Gate-1 decisions

| #   | Decision                                     | Status (2026-09-27)                                                                                                                         |
| --- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Commitment and capacity                      | **Decided: full program, current team** (about 3 years, serial; quarterly go/no-go)                                                         |
| 2   | Database vendor                              | **Decided: Neon PG 17.11, `aws-ap-southeast-1`** (preview on Launch, production on Scale; PlanetScale is the fallback)                      |
| 3   | H0 production security hotfixes              | **Decided: do all of H0 now.** Each step still needs its own Gate-2 approval before execution.                                              |
| 4   | Early production of the platform wins (PC-A) | **Unanswered.** Default is to hold until P10. Re-ask at the P2 exit, noting that holding delays every user-visible benefit about 2.5 years. |

**Execution order once this plan is approved:**

1. **H0 step 1** first (see the private risk register).
2. H0 steps 2–4.
3. P0 read-only evidence, which can run in parallel with H0.
4. The P0 Neon and Cloudflare spikes, only after H0 step 3 (credential gate).
5. P1.

Before starting, run `sc worktree status --json` to confirm the target branch, and get Gate-2 approval for every production mutation.

<a id="amendment-a1"></a>

## Amendment A1 (2026-10-02): database vendor

**TL;DR**

- **Decision:** the system of record is **PlanetScale Postgres 18** (create-screen point release **18.6**) in AWS Singapore (`aws-ap-southeast-1`), as an HA cluster (one primary and two replicas), reached from Workers through **Cloudflare Hyperdrive**. It replaces Neon PG 17.11 in [Gate-1 decision 2](#s15). The 2026-10-02 vendor choice was PlanetScale; the major version is **18** per [A1.10](#amendment-a110) (2026-10-06 11:22 ICT).
- **Why:** HA removes the "no hot standby" risk this program carried on Neon. The database becomes a fixed monthly SKU instead of CU-hours. PlanetScale can also be provisioned from the Cloudflare dashboard and billed on the Cloudflare invoice.
- **Cost effect:** the two database rows fall from about $101–406/mo (Neon) to about $52–134/mo (PlanetScale list prices), before storage, backup and egress extras. The steady-state total moves from a row sum of about $124–480/mo to about $75–208/mo.
- **What stays the same after A1.10:** Postgres 18 (the founder's choice; see the Version row in A1.3), the Singapore region, Hyperdrive and its four SQL limits (the old 17.x version cap in [§4](#4-database-schema-and-money) no longer applies), the schema, money and isolation design, `tx-sites.md`, the waves, the gates and the zero-loss plan's invariants. Neon becomes the fallback.

**Decided by:** Founder, 2026-10-02 (vendor). Version restated 2026-10-06 11:22 ICT (A1.10). **Still open:** the provisioning and billing route, decided at G3 (see A1.7).

This amendment does not rewrite the reviewed text above it. Where the text above names Neon, read it through the mapping table below. A dated note in the "About this copy" block at the top of this document points here.

**Correction to the decision record (2026-10-02).** The decision cited Hyperdrive supporting only PostgreSQL 9.0–17.x. Cloudflare Hyperdrive docs (Supported databases and features, updated 2026-09-30) list 9.0 to 18.x. PlanetScale has no in-place major-version upgrade. **Superseded by [A1.10](#amendment-a110):** on 2026-10-06 11:22 ICT the founder chose Postgres 18 (PlanetScale create screen 18.6) so G3 does not select 17.

### A1.1 Why PlanetScale Postgres

- **Availability.** An HA cluster has a primary and two replicas across three availability zones. The Neon plan had a single compute, so a compute restart was an outage ([§4](#4-database-schema-and-money), [§12](#12-top-risks)). The remaining risk is the error window during a failover. Its length through Hyperdrive is **UNVERIFIED**; P0 spike S2 measures it on the money paths.
- **Cost.** PlanetScale bills a fixed monthly SKU. Singapore list prices for an HA cluster are PS-5 $15, PS-10 $47, PS-20 $71 and PS-40 $119 per month (PlanetScale pricing page, 2026-10-02). The Neon rows above assumed an always-on database at $0.106–0.222 per CU-hour.
- **One dashboard (option).** A PlanetScale database can be created from the Cloudflare dashboard and billed on the Cloudflare invoice at standard PlanetScale pricing (PlanetScale docs: Cloudflare; Cloudflare Hyperdrive docs: PlanetScale Postgres and MySQL). The database still lives in a PlanetScale account; the final configuration (name, region, cluster size) is done on PlanetScale's side after a redirect. That would restore the one-invoice goal that [§4](#4-database-schema-and-money) gave up for the database. Whether to use it is decided at G3.
- **Hyperdrive.** Cloudflare publishes a Hyperdrive guide for PlanetScale Postgres (Cloudflare Hyperdrive docs: PlanetScale Postgres and MySQL). PlanetScale publishes a Cloudflare Workers tutorial (PlanetScale docs: Postgres Cloudflare Workers tutorial).

### A1.2 Rejected options

| Option                       | Decision | Reason                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ---------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| PlanetScale Neki             | Rejected | It is a Platform Preview. Platform Preview features are "Beta Features", and Neki "is not covered by any service level agreement" (PlanetScale docs: Neki). A system of record needs an SLA, so this alone rules it out. The founder's 2026-10-02 decision also cited Hyperdrive supporting only Postgres 9.0–17.x. That no longer holds: Hyperdrive now lists 9.0 to 18.x (Cloudflare Hyperdrive docs: Supported databases and features, updated 2026-09-30).                                                                                                                 |
| PlanetScale Vitess (MySQL)   | Rejected | It discards the Postgres design this program is built on. Every per-site decision in `docs/migration/tx-sites.md` is written for Postgres semantics: READ COMMITTED with `SELECT … FOR UPDATE`, or Postgres `SERIALIZABLE` (SSI) with a `withTx` retry on SQLSTATE 40001/40P01. The DDL uses `NULLS NOT DISTINCT` and partial indexes, which MySQL lacks, and JSONB operators and indexing, which MySQL's JSON type does not match. On-chain amounts are `NUMERIC(78,0)`, above MySQL's 65-digit `DECIMAL` limit. Moving to MySQL re-opens every site decision and the schema. |
| Neon (the previous decision) | Fallback | It stays the documented fallback. If PlanetScale fails a P0 exit criterion below, the founder re-decides between Neon and a rethink. No GoGoCash Neon project exists yet, so there is nothing to migrate or delete.                                                                                                                                                                                                                                                                                                                                                            |

### A1.3 Mapping: Neon assumption to PlanetScale Postgres

"Verified" means the named source was read on 2026-10-02. "UNVERIFIED" means nobody has measured or read it yet; the named P0 spike (A1.4) or gate measures it. No value below that is marked UNVERIFIED may be cited as fact.

| Area              | Neon assumption (text above, zero-loss plan)                                                          | PlanetScale Postgres replacement                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Status                                                                                                                                                                                                                                                                                                                                                            |
| ----------------- | ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Version           | PG 17.11, pinned to 17 because Neon defaults to 18.6                                                  | PostgreSQL 18, currently 18.6 ([A1.10](#amendment-a110), 2026-10-06 11:22 ICT). PlanetScale lists 17.11 and 18.6. New databases default to the latest version, so G3 takes 18 (create-screen 18.6) and records the cluster point release. There is no in-place major-version upgrade: moving later means a new database plus an online import. Hyperdrive lists 9.0 to 18.x. The 2026-10-02 row chose 17; A1.10 replaces that choice.                                                                                                                                                                                                                                                                                                                                 | Verified (PlanetScale docs: Supported versions; Cloudflare Hyperdrive docs: Supported databases and features, updated 2026-09-30; founder decision 2026-10-06 11:22 ICT)                                                                                                                                                                                          |
| Region            | `aws-ap-southeast-1`                                                                                  | AWS ap-southeast-1 (Singapore)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Verified (PlanetScale docs: Regions)                                                                                                                                                                                                                                                                                                                              |
| Availability      | One compute; availability from storage redundancy plus compute restart; no hot standby                | Primary plus two replicas across three availability zones; the provider elects a new primary from the replicas                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Topology verified (PlanetScale pricing page; PlanetScale docs: Postgres replicas). Error window **UNVERIFIED**, spike S2                                                                                                                                                                                                                                          |
| Durability (RPO)  | Neon storage redundancy                                                                               | A commit is acknowledged only after it is durably stored on and confirmed by at least one replica. It can become visible to other sessions before that acknowledgement. No RPO figure is published.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Acknowledgement rule verified (PlanetScale docs: Postgres replicas, "Data consistency and replication lag"). Zero acknowledged-but-lost commits across a failover **UNVERIFIED**, spike S2                                                                                                                                                                        |
| Uptime SLA        | Scale plan SLA                                                                                        | PlanetScale SLA for HA clusters                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | **UNVERIFIED**: the founder reads the SLA terms before G3                                                                                                                                                                                                                                                                                                         |
| Hyperdrive guide  | Cloudflare's Hyperdrive guide for Neon; `pg@>8.16.3` or postgres.js; never the Neon serverless driver | Cloudflare Hyperdrive docs: PlanetScale Postgres. The driver rule (`pg@>8.16.3` or postgres.js, never PlanetScale's serverless driver) is unchanged.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Verified                                                                                                                                                                                                                                                                                                                                                          |
| Endpoint          | Neon direct (non-`-pooler`) connection string                                                         | Three paths: the direct Postgres port (5432); the local PgBouncer on port 6432 (included, primary only); or a dedicated primary PgBouncer on port 6432, selected by a bouncer-name suffix on the username (paid). Direct connections are terminated on every failover, resize and upgrade. A dedicated primary PgBouncer keeps client connections through resizes, upgrades and most failovers.                                                                                                                                                                                                                                                                                                                                                                              | Verified (PlanetScale docs: Postgres PgBouncer; Postgres operations philosophy). Which path Hyperdrive uses, and whether Hyperdrive accepts the suffixed username: **UNVERIFIED**, spike S1                                                                                                                                                                       |
| Replica reads     | None                                                                                                  | Replicas are read-only. PlanetScale never routes queries to replicas automatically: a replica read needs a replica suffix on the username over a direct connection, or a dedicated replica PgBouncer. The default path is therefore primary-only. Money, auth and read-after-write paths use the primary only. Replica reads need their own decision.                                                                                                                                                                                                                                                                                                                                                                                                                        | Verified (PlanetScale docs: Postgres replicas; Postgres PgBouncer)                                                                                                                                                                                                                                                                                                |
| Connections       | `max_connections` scales with CU; set the autoscale minimum so the budget holds                       | `max_connections` per cluster SKU; the budget (TX 12, cached 4, bridge 3, fence 2, ops 2) must fit the chosen SKU                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | **UNVERIFIED**, spike S3                                                                                                                                                                                                                                                                                                                                          |
| Sizing changes    | Autoscale between CU limits; scale-to-zero off                                                        | A fixed SKU, always on. A size change is an explicit resize, and a resize terminates database connections.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Fixed SKU verified (PlanetScale pricing page); connection termination verified (PlanetScale docs: Postgres operations philosophy). Resize error window **UNVERIFIED**, spike S2                                                                                                                                                                                   |
| History and PITR  | 7 days on Launch, up to 30 days on Scale; restore to a new branch                                     | Point-in-time recovery into a new branch in the same region. Default window: from 2 days ago up to 5 minutes before now (backups every 12 hours, kept 2 days). It is longer only with a custom backup schedule, manual backups or "Prevent backup deletion", which can add charges. A restore does not restore extensions and resets user-defined role passwords. Backups up to 2× disk size are included; above that, $0.023/GB-month.                                                                                                                                                                                                                                                                                                                                      | Verified (PlanetScale docs: Postgres point-in-time recovery; Postgres backups). The schedule GoGoCash sets for the 30-day production history and the pre-flip snapshot is recorded at G3, and S8 prices it                                                                                                                                                        |
| PITR timing       | PITR restore to a branch, timed in P0                                                                 | A restore builds a new branch cluster                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Restore time **UNVERIFIED**, spike S4                                                                                                                                                                                                                                                                                                                             |
| Branches          | Copy-on-write branches with native `expires_at`, created by neonctl or the Console                    | Each branch is an isolated database with its own storage; copy-on-write is not documented. An empty branch is a single-node PS-DEV instance (from $5/month depending on region, limited performance, no replicas) and does not copy the schema. A branch restored from a backup or a point in time has schema and data, and inherits the parent's cluster size and cost unless another size is chosen. Extensions are not carried. A database allows 100 development branches by default. Expiry is enforced by a scripted daily check that fails on any `rehearsal-*` branch older than 7 days; this replaces the check in [§6 of the zero-loss plan](./zero-loss-plan.md#6-stage-d3-full-backfill-rehearsals--2--3-ew-repeatable), which tests for a missing `expires_at`. | Mechanism verified (PlanetScale docs: Postgres branching; Postgres backups). Creation time **UNVERIFIED**, spike S5. Native expiry **UNVERIFIED**                                                                                                                                                                                                                 |
| Branch protection | `main` protected (zero-loss plan G3 and §12)                                                          | Only organization and database administrators can delete production branches. An equivalent of Neon's protected branch is not assumed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Deletion rule verified (PlanetScale docs: Postgres branching). Any further protection **UNVERIFIED** (G3 checklist)                                                                                                                                                                                                                                               |
| LSN restore       | Branch at an LSN (`parent_lsn`) for the exact nightly compare                                         | No LSN target is assumed. The compare is redesigned around a point-in-time restore (A1.4, S4; #3017).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | **UNVERIFIED**, spike S4                                                                                                                                                                                                                                                                                                                                          |
| Re-seed           | Load into a new branch, then promote (before the first flip)                                          | Load into a new database or branch, verify, then switch each Hyperdrive config to it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | **UNVERIFIED**, spike S5 and the D4-P rehearsal                                                                                                                                                                                                                                                                                                                   |
| Cross-store DR    | Neon branch at the Mongo PITR timestamp ([§10](#s10-dr))                                              | PlanetScale point-in-time restore to the same timestamp, which must be at least 5 minutes old                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | **UNVERIFIED**, spike S4                                                                                                                                                                                                                                                                                                                                          |
| Roles             | SQL-created roles (Console roles inherit `neon_superuser`); the Neon owner role is break-glass only   | SQL-created roles with per-Worker GRANTs ([§4](#s4-least-privilege)); the provider-created default `postgres` role is break-glass only                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Verified (PlanetScale docs: Postgres roles; Cloudflare Hyperdrive docs: PlanetScale Postgres)                                                                                                                                                                                                                                                                     |
| Fence             | REVOKE DML from the app role plus `pg_terminate_backend`, checked with a canary                       | The same SQL, run by the admin role. The default `postgres` role inherits `pg_signal_backend`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Inheritance verified (PlanetScale docs: Postgres roles). The fence canary itself: **UNVERIFIED**, spike S7                                                                                                                                                                                                                                                        |
| LSN reads         | `pg_current_wal_insert_lsn()` behaviour on Neon storage                                               | Stock Postgres behaviour                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Whether the app role may call it: **UNVERIFIED**, spike S7                                                                                                                                                                                                                                                                                                        |
| Compare key       | A project-scoped Neon API key in the `compare` service (decision 11)                                  | A PlanetScale service token limited to the production database: create and delete a branch from a point in time, and create a role on that branch, because a restore resets role passwords. A role with a TTL is one option.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | TTL roles verified (PlanetScale docs: Postgres roles). Token scoping **UNVERIFIED** (G3 checklist)                                                                                                                                                                                                                                                                |
| Audit trail       | Neon's operation log exported to the ledger at each gate                                              | A PlanetScale audit log, if it covers Postgres operations; until proven, the ledger records CLI or API JSON output at each gate                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | **UNVERIFIED** (G3 checklist)                                                                                                                                                                                                                                                                                                                                     |
| Network access    | No IP Allow on Launch, so password and TLS until Scale                                                | PlanetScale IP restrictions take CIDR rules, optionally per role or schema. Hyperdrive connects from Cloudflare's shared IP ranges, so a rule can admit Cloudflare as a whole but not this account alone. Password plus `sslmode=verify-full` remains the control.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Verified (PlanetScale docs: Postgres IP restrictions; Cloudflare Hyperdrive docs: FAQ)                                                                                                                                                                                                                                                                            |
| Private link      | Not planned                                                                                           | AWS PrivateLink or a Hyperdrive private-database path                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | **UNVERIFIED**; not needed for P0                                                                                                                                                                                                                                                                                                                                 |
| Extensions        | Neon has no DocumentDB extension (FerretDB rejection)                                                 | The FerretDB rejection stands on its missing transactions alone. PlanetScale always installs `pg_strict`, which cannot be removed; per database or per role it can block UPDATE and DELETE without a WHERE clause. Migration, re-seed and rollback scripts use TRUNCATE or an explicit WHERE either way. Restores and new branches do not carry extensions, so every loader and verify runbook runs CREATE EXTENSION first.                                                                                                                                                                                                                                                                                                                                                  | PlanetScale docs for Postgres **18.6** (read 2026-10-06): pgcrypto 1.4, uuid-ossp 1.1, citext 1.8, pg_trgm 1.6, unaccent 1.1 (`CREATE EXTENSION`, no restart); pg_stat_statements 1.12 (⭐ superuser + dashboard enable + restart). The same names existed on 17.11 with older versions (pgcrypto 1.3, citext 1.6, pg_stat_statements 1.11). Always-on and not removable: pgextwlist, pginsights, pg_pscale_utils, `pg_strict` (PlanetScale docs: Postgres extensions; pg_strict). Vanilla `postgres:18.6` CI (`pg18-proof.yml`) creates the six named extensions. Cluster `CREATE EXTENSION` / `pg_available_extensions` on `gogocash-prod`: **UNVERIFIED** until G3 / S7 ([A1.11](#amendment-a111)). The `pg_strict` setting for SQL-created roles: **UNVERIFIED**, spike S7. ICU nondeterministic collations, which the Mongo index baseline exporter assumes: **UNVERIFIED**, spike S7 |
| Logical repl.     | Not used                                                                                              | Documented. The plan still does not use it: D4 reads Mongo change streams and the reverse mirror is a trigger outbox.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Verified (PlanetScale docs: Postgres logical replication and CDC)                                                                                                                                                                                                                                                                                                 |
| Collation         | Neon's default is C.UTF-8; `COLLATE "C"` pinned anyway                                                | Unchanged: `COLLATE "C"` is pinned in the DDL                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Provider default **UNVERIFIED**; not load-bearing                                                                                                                                                                                                                                                                                                                 |
| Maintenance       | Outside the Neon maintenance window                                                                   | PlanetScale docs say maintenance windows are temporarily disabled for Postgres; image updates are optional instead. Cutover dates avoid any update the operator schedules.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Verified (PlanetScale docs: Postgres maintenance windows). How and when updates are applied to GoGoCash databases: **UNVERIFIED** (G3 checklist)                                                                                                                                                                                                                  |
| Deletion          | Deleted Neon projects recoverable for 7 days; undeletable `_old_` branches                            | PlanetScale deleted-database recovery and residual copies                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | **UNVERIFIED**; the retention budget (#3028) waits for it                                                                                                                                                                                                                                                                                                         |
| Agent access      | Neon MCP scoped to the preview project                                                                | A PlanetScale MCP, only if it can be limited to the preview database; otherwise no MCP. No agent touches production-derived data either way.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | **UNVERIFIED** (decision 2)                                                                                                                                                                                                                                                                                                                                       |
| Railway RTT       | Railway → Neon RTT p95 ≤ 5 ms                                                                         | Railway → PlanetScale RTT p95 ≤ 5 ms in the same AWS region                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | **UNVERIFIED**, spike S1                                                                                                                                                                                                                                                                                                                                          |
| Chaos suite       | A compute restart mid-group                                                                           | A primary failover mid-group                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Test case to add (#3018)                                                                                                                                                                                                                                                                                                                                          |
| Usage alert       | Neon usage alert on CU-hours                                                                          | An alert on storage, backup and egress extras, and on the invoice line                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Alert availability **UNVERIFIED** (G7)                                                                                                                                                                                                                                                                                                                            |
| Long job          | A direct or pooled Neon connection (`tx-sites.md`)                                                    | A direct PlanetScale connection on port 5432, which PlanetScale recommends for long-running transactions and `pg_dump`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Verified (PlanetScale docs: Postgres PgBouncer)                                                                                                                                                                                                                                                                                                                   |

**Gates and phases.**

- [P0 hard gate](#p0-hard-gate): read "Cloudflare, Neon or signer credential" as "Cloudflare, PlanetScale or signer credential". A database created from the Cloudflare dashboard is still a new credential.
- P0 exit: read "Neon compute-restart error window ≤ 60 s" as "PlanetScale failover error window ≤ 60 s (spike S2)". Read "fall back to PlanetScale" as "fall back to Neon".
- [P1 step 8](#p1-control-plane-and-hardening-nest-changes-inert-by-default): read the Neon project `gogocash-preview` on Launch as a PlanetScale database `gogocash-preview` (see the cost rows below). The nightly `pg-backup.yml` and weekly `pg-restore-drill.yml` are unchanged.
- [P11](#p11) entry: read "a Neon **Scale** production project" as "a PlanetScale HA production database at the P0-sized SKU, with the SLA read".
- [§12](#12-top-risks): read "Neon compute restart or autoscale blip … fallback to PlanetScale HA" as "PlanetScale failover or resize error window on the money path (spike S2); fallback to Neon". Read "Neon cost overrun (CU-hours …)" as "overrun on disk, backup, egress and restore-branch extras; budget from spike S8; an alert on the invoice line".
- KPI "Platforms: 3 down to 2" holds (Cloudflare plus PlanetScale). Invoices go to 1 under the Cloudflare-billed route, or stay at 2 under a direct PlanetScale account.

### A1.4 Revised P0 spikes

These replace the "Neon-specific" spike list in P0 and the Neon target of the first P0 spike (Worker → Hyperdrive latency). The other P0 spikes are unchanged. Each one records PASS or FAIL in `docs/migration/phase0-evidence.md`. All run on throwaway clusters with synthetic data, after H0 step 3.

| Id  | Spike                          | What it measures                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Exit                                                                                                                                                                 |
| --- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S1  | Hyperdrive latency from BKK    | A placed Worker → Hyperdrive → PlanetScale Singapore primary: p50/p95 for 1, 5 and 20 queries, over the direct port (5432) and over a dedicated primary PgBouncer (6432, paid). Whether Hyperdrive accepts a username with the bouncer-name suffix, and whether named prepared statements work through two transaction-mode poolers (Hyperdrive and PgBouncer). A Railway → PlanetScale RTT probe.                                                                                                                                                           | The existing P0 exit: placed round trip p95 ≤ 5 ms per query; the 5-query route ≤ Nest p95                                                                           |
| S2  | Failover error window          | Trigger a primary failover, and a resize, under a 1 s lease-poll load plus concurrent withdraws through Hyperdrive. Run it on the direct port and through a dedicated primary PgBouncer: PlanetScale documents that direct connections are terminated on each failover and resize. Record the error window, and compare acknowledged commits with rows. PlanetScale's typical figures (detection and election 10 s or less; a planned promotion under 5 s; failover after a 30 s timeout if the primary cannot shut down cleanly) are not a contractual RTO. | Error window ≤ 60 s; money paths fail closed; 0 acknowledged commits lost                                                                                            |
| S3  | Connections per SKU            | `max_connections` on PS-5 and on the candidate production SKU, against the connection budget plus Hyperdrive's pool                                                                                                                                                                                                                                                                                                                                                                                                                                          | The budget fits the chosen SKU; values written into ADR-001                                                                                                          |
| S4  | PITR restore                   | Restore time on a synthetic database of production size; the finest restore granularity; whether a restore lands between two applied bridge groups. The last 5 minutes are not a valid target, so each restore point is at least 5 minutes old. The per-restore cost: a restored branch inherits the parent's cluster size unless a smaller size is chosen.                                                                                                                                                                                                  | Restore time fits the nightly compare and the T-60 verify; the T-60 barrier is at least 5 minutes old when the restore starts; the redesigned compare passes (#3017) |
| S5  | Branch creation                | Time to create an empty branch and a branch from a backup, until the "branch.ready" webhook fires                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Fits ETL rehearsals, CI test databases and the re-seed runbook                                                                                                       |
| S6  | Logical replication (optional) | Availability and settings, only if a design change adopts it. The current plan does not.                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Not run unless needed                                                                                                                                                |
| S7  | Roles, fence and extensions    | SQL-created roles, per-Worker GRANTs, REVOKE plus `pg_terminate_backend` from the admin role, `pg_current_wal_insert_lsn()` from the app role, the `pg_strict` setting for SQL-created roles, and ICU nondeterministic collations                                                                                                                                                                                                                                                                                                                            | The fence canary passes; every role matches the SQL manifest; the collation and `pg_strict` results are written into ADR-001                                         |
| S8  | Measured extras                | Disk size, backup size (including any custom backup schedule) and egress under replayed preview load                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Feeds the cost rows below; replaces the CU-hour measurement                                                                                                          |

**Nightly compare redesign (#3017).** Neon could branch at an exact LSN. The redesign does not need one. The bridge applies one group per transaction, in order, and records each group in `sync.checkpoint_history`. The compare restores to a point in time after the last group at or before T0 and before the next group. That point must be at least 5 minutes old. It then sets the `verify_ro` password on the restored branch, reads the restored copy of `sync.checkpoint_history` and refuses to compare unless the highest `seq` equals the expected one. A wrong restore point therefore aborts the night instead of producing false diffs. Spike S4 shows whether the restore granularity leaves room between groups.

### A1.5 Revised cost rows (monthly list prices, 2026-10-02; replace with P0 invoices)

These rows replace the two Neon rows in [§11](#11-cost-monthly-list-prices-2026-09-27-replace-with-p0-invoices). The other rows are unchanged.

| Row                    | Configuration                                                                                                                                                                                                                                                          | Monthly                              |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| PlanetScale production | HA (primary + 2 replicas), starting at PS-20; P0 may size it to PS-10 or PS-40                                                                                                                                                                                         | $71 (range $47–119)                  |
| PlanetScale preview    | Recommended: PS-5 HA. Alternative: PS-5 single node                                                                                                                                                                                                                    | $15 (single node: $5)                |
| Extras (both)          | Disk beyond the included 10 GB, backups above 2× disk at $0.023/GB-month (a custom schedule for 30-day history adds to this), egress, a dedicated PgBouncer, extra replicas (each about one third of the HA SKU), restored or rehearsal branches at their cluster size | Not in the SKU price; measured by S8 |

**Preview trade-off.** A single node saves $10/mo. It cannot rehearse a failover, so the D4-P drill and the chaos suite's failover case would need a throwaway HA cluster. The recommendation is PS-5 HA, so preview runs the production topology. This is a recommendation, not a decision.

**Production during D3/D4.** `gogocash-prod` is a mirror, not the system of record, during D3 and D4. It can start on the smallest HA SKU that passes S3 and move to the P0-sized SKU at T-30. This replaces [decision 7 of the zero-loss plan](./zero-loss-plan.md#decision-7). It is one database's resize, with no org-wide repricing.

**Steady-state total.** All totals sum the §11 rows the same way. "Low" takes every row at its low end, with GitHub Team, without admin on Railway and without zone Pro. "High" takes every row at its high end, with admin on Railway at $10 and zone Pro at $25. "Start" takes the recommended database SKUs (PS-20 HA production, PS-5 HA preview), Workers and R2 at their high ends, and no admin on Railway or zone Pro.

| Total              | Arithmetic (Railway admin + Workers + database rows + R2 and Images + GitHub Team + zone Pro) | Monthly |
| ------------------ | --------------------------------------------------------------------------------------------- | ------- |
| Neon, low          | $0 + $5 + ($81 + $1 storage + $19) + $2 + $16 + $0                                            | $124    |
| Neon, high         | $10 + $13 + ($324 + $5 storage + $77) + $10 + $16 + $25                                       | $480    |
| PlanetScale, low   | $0 + $5 + ($47 + $5) + $2 + $16 + $0                                                          | $75     |
| PlanetScale, start | $0 + $13 + ($71 + $15) + $10 + $16 + $0                                                       | $125    |
| PlanetScale, high  | $10 + $13 + ($119 + $15) + $10 + $16 + $25                                                    | $208    |

The PlanetScale totals exclude the extras row. The database rows alone go from $101–406 (Neon) to $52–134 (PlanetScale). §11 states its Neon total as "≈ $110–380, likely ≈ $200"; its own rows sum to $124–480 by the method above. The comparison uses the row sums for both.

**Net.** The "today" figure in §11 is ≈ $90–150 (UNVERIFIED). The PlanetScale range overlaps it, so the cost driver is no longer clearly missed at steady state. It is not proven met either: the extras and the P0 invoices decide. The transition overlap estimate in §11 is not restated here; it is re-derived from P0 invoices.

### A1.6 PDPA

- G1 changes. "The Databricks, Inc. (Neon) DPA executed and filed" becomes "the database vendor's DPA executed and filed", with a vendor assessment and a subscription to sub-processor changes. The privacy notice §10.1/§11 lists PlanetScale (Singapore storage plus its sub-processors) in place of Neon. PlanetScale's sub-processor list is **UNVERIFIED**.
- If the database is provisioned and billed through Cloudflare, the contracting party for the database, and so the DPA counterparty, is **UNVERIFIED**. The database still sits in a PlanetScale account (PlanetScale docs: Cloudflare). The founder names the counterparty before G1 is published (6 Oct 2026: no counsel review of the privacy notice).
- The [§8](#8-security-secrets-and-pdpa) rule is unchanged: the DPA and the notice come before any production-derived data moves.
- The backup disclosure changes with the vendor. Erased data persists for the PlanetScale PITR window (2 days by default, longer under any custom backup schedule) plus the `pg_dump` retention.

### A1.7 Open decision (G3)

The provisioning and billing route is decided at the gate that creates the database (G3):

- **Cloudflare-billed:** created from the Cloudflare dashboard, finished on PlanetScale's side, billed on the Cloudflare invoice. One invoice. The contracting party and DPA counterparty are founder-named (A1.6; 6 Oct 2026).
- **Direct PlanetScale account:** a PlanetScale DPA with PlanetScale as the counterparty. Two invoices.

**Founder record (2026-10-06 13:11 ICT):** the Cloudflare-billed route was used. See [A1.12](#amendment-a112). The DPA-counterparty fact in A1.6 stays `PENDING-FOUNDER` until the founder names it in the G1 ledger.

Either way, the database is created on major version 18 (PlanetScale create-screen default 18.6). Do not select 17. [A1.10](#amendment-a110).

The G3 checklist also records: the selected major version (18) and the cluster's point release, the backup schedule and resulting PITR window, the SLA terms, service-token scoping, the audit log, how and when updates are applied (maintenance windows are currently disabled for Postgres), and whether the production branch can be protected beyond the administrator-only deletion rule (it replaces `main` protected; **UNVERIFIED**).

### A1.8 Affected issues

- #3009 (epic): retitle to PlanetScale Postgres; scope otherwise unchanged.
- #3011 (cutover kit): "the org on Scale at T-30" becomes "the production database at its P0-sized SKU at T-30".
- #3014 (D4-P): the preview database is a PlanetScale database; the MCP scoping in decision 2 is re-checked.
- #3017 (nightly compare): the Neon branch at an LSN is replaced by the restore-point design in A1.4; the credential becomes a scoped PlanetScale token that can also set a role password on the restored branch.
- #3018 (chaos suite): the compute-restart case becomes a primary failover mid-group.
- #3019 (raw zone spike): the budget test uses disk and backup growth (S8) instead of Neon WAL and history growth.
- #3020 (sync-bridge): the pre-flip whole-branch re-seed becomes a new database or branch plus a Hyperdrive switch.
- #3022 (D3 rehearsals): rehearsal 3 loads into a PlanetScale branch with an age-based daily expiry check; neonctl steps are replaced.
- #3023 (backups): vendor-neutral; the rationale now reads "PlanetScale PITR alone sits inside the same vendor".
- #3024 (G3): creates the PlanetScale database (Postgres 18 / create-screen 18.6) instead of the Neon project; the route decision in A1.7 is made here.
- #3028 (retention budget): the Neon history windows, branch expiry and deleted-project recovery are replaced by PlanetScale's. The default 2-day PITR window is verified; the rest is UNVERIFIED.
- #3031 (G1): the database vendor's DPA replaces the Databricks, Inc. (Neon) DPA; the counterparty question in A1.6 is added.
- #3036 (decisions): decisions 2, 7 and 11 are restated for PlanetScale.
- #3048 (commit the plans): its body names "Workers rewrite + Neon"; no change to its scope.
- #2975 (GitHub apps): the Neon GitHub App's write access can be reviewed now that this program targets PlanetScale, with Neon only the fallback; whether another project uses it is UNVERIFIED.
- Not affected: #3044 and #3092 (data contracts and D1 draft DDL) are vendor-neutral Postgres work.

### A1.9 What is unchanged

- PostgreSQL 18 after [A1.10](#amendment-a110) (the founder's choice), AWS Singapore, Hyperdrive, and the Hyperdrive limits in [§4](#4-database-schema-and-money): no advisory locks, LISTEN/NOTIFY, SQL PREPARE or session SET, enforced by a lint rule. The §4 entry "PG ≤17.x" is no longer a Hyperdrive limit: Hyperdrive lists 9.0 to 18.x (Cloudflare Hyperdrive docs, updated 2026-09-30).
- Two Hyperdrive modes: caching off for money, auth and read-after-write paths; cached for catalog only.
- The schema, money and isolation design, the per-site decisions in `docs/migration/tx-sites.md`, per-Worker roles and `SECURITY DEFINER` money functions, `sslmode=verify-full`.
- The nightly `pg_dump` to R2, the copy in a separate account and the weekly restore drill.
- The waves, the strangler, the gates G0–G8, the ledger, and the zero-loss plan's invariants I1–I9.
- The repository redaction rules, including the Neon id rule in `scripts/check-migration-docs.mjs`: Neon is still the fallback. A rule for PlanetScale identifier shapes waits until those shapes are known, and comes with tests.
- `docs/migration/adr-0001-equivalence-v1.md` is a signed artifact and is not edited. Read "Neon" there as "the Postgres target".
- `docs/migration/README.md` (title, intro and the credential gate), the `tx-sites.md` title and `docs/migration/ledger/README.md` name Neon as the vendor only; read them as PlanetScale Postgres. Package descriptions, the data contract schema title and two script comments also say Neon. No test pins them; a separate code PR renames them.

<a id="amendment-a110"></a>

### A1.10 (2026-10-06 11:22 ICT): Postgres 18

**Decided by:** Founder (Kunanon), 6 Oct 2026 11:22 ICT.

**TL;DR**

- **Decision:** GoGoCash production PlanetScale Postgres for G3 (#3024) uses the **latest major version, Postgres 18**. The PlanetScale create screen offers **18.6**. This replaces the A1 (2026-10-02) choice of 17.
- **Why:** Hyperdrive already lists 9.0–18.x. PlanetScale has no in-place major upgrade, so creating 17 now would force a later new-database move to 18. The founder chose 18 before G3.
- **What to create:** major version 18 (accept the create-screen default 18.6). Do not select 17. Record the cluster point release from `SHOW server_version`.
- **CI and throwaway engines:** Depot sidecars, the pg_dump producer, round-trip and restore-drill images, and conformance Postgres pin `postgres:18.6` (OCI index digest recorded 2026-10-06; `postgres:18` and `postgres:18.6` resolved to the same digest). Use 18.6 where a patch is specified, otherwise major 18.
- **PGlite:** `@electric-sql/pglite` 0.3.16 remains PostgreSQL **17.5** in-process. Those proofs are not a production engine. No PG 18 PGlite is in this tree.
- **Extensions:** PlanetScale docs for Postgres 18.6 (read 2026-10-06) list pgcrypto 1.4, uuid-ossp 1.1, citext 1.8, pg_trgm 1.6, unaccent 1.1, and pg_stat_statements 1.12. Cluster-side `CREATE EXTENSION` on `gogocash-prod` is still G3 / S7; see [A1.11](#amendment-a111).
- **No live mutation:** this amendment is a plan and pin change. It does not create a PlanetScale database, sign a ledger, or change Railway/Depot/PlanetScale settings.

Nothing else in A1 (vendor, region, HA, Hyperdrive, Neon fallback, spikes, cost rows, PDPA, G3 billing route) is reopened.

<a id="amendment-a111"></a>

### A1.11 (2026-10-06 11:49 ICT): Postgres 18.6 safety close-out (no live DB)

**Decided by:** Founder (Kunanon), 6 Oct 2026 11:49 ICT — close the open PG18 items as far as possible without creating `gogocash-prod`.

**TL;DR**

- **Every-PR CI:** `.depot/workflows/pg18-proof.yml` starts digest-pinned `postgres:18.6`, asserts `SHOW server_version` starts with 18.6, `CREATE EXTENSION` for pgcrypto / uuid-ossp / citext / pg_trgm / pg_stat_statements / unaccent, applies `packages/db/roles/roles.sql` twice, runs `roles:diff` against a live snapshot, and smokes pg@8.22.0 from `@gogocash/migration-loader`. It has no path filter. Heavy path-filtered PG18 suites (sync-bridge conformance, migration-loader image, migration-compare, pg-backup round trip) are unchanged.
- **Allowlist:** PostgreSQL 18 adds the predefined role `pg_signal_autovacuum_worker`. It is now a verified `postgresql` entry in `packages/db/roles/provider-roles.json`. PGlite 17.5 proofs treat the postgresql allowlist as a superset. PlanetScale-only roles (`pscale_superuser` and its `GRANT … WITH ADMIN OPTION` set, PlanetScale docs: Postgres roles) stay off the allowlist until the first G3 snapshot.
- **Docs vs cluster:** PlanetScale docs (Extensions, Supported versions, Roles; read 2026-10-06) cover the plan's extension names on 18.6. Cluster `CREATE EXTENSION`, `pg_strict` per SQL-created role, ICU nondeterministic collations, `sslmode=verify-full` against the PlanetScale CA, fence canary, `postgres` `NOSUPERUSER`, and `creator_admin_grants` remain G3 / S7. Exact Cursor checks: [g3-checklist §4b](./g3-checklist.md#4b-cursor-checks-immediately-after-create).
- **No live mutation:** this amendment does not create a PlanetScale database, sign a ledger, or change Railway/Depot/PlanetScale settings.

Nothing else in A1 / A1.10 is reopened.

<a id="amendment-a112"></a>

### A1.12 (2026-10-06 13:11 ICT): `gogocash-prod` created (G3 incomplete)

**Decided by:** Founder (Kunanon), 6 Oct 2026 13:11 ICT — create the production database on the Cloudflare-billed route. Agents still must not connect, create passwords, finish Hyperdrive, or sign the ledger.

**TL;DR**

- **Route:** Cloudflare-billed (A1.7). Org `gogocash`, database `gogocash-prod`.
- **Cluster:** Postgres 18.6, AWS ap-southeast-1 (Singapore), PS-5 HA (one primary and two replicas), EBS, x86-64, 15 USD/mo on the Cloudflare invoice. Status at the record was Initializing.
- **Not done:** no passwords or SQL roles; Cloudflare Hyperdrive unfinished; C1–C9, `roles.sql`, `roles:diff`, and the four step-7 JSON files still wait. G3 is not PASS.
- **Founder path:** [gogocash-prod-post-create.md](./gogocash-prod-post-create.md) after the cluster is ready. Follow-up allowlist PR for PlanetScale-only roles (`pscale_superuser` and the GRANTs the first snapshot names) cites that snapshot.

**No live mutation by agents:** this amendment records a founder Console create. It does not sign a ledger, rotate a credential, or change Railway, Depot, or Hyperdrive.

Nothing else in A1 / A1.11 is reopened.

<a id="amendment-a113"></a>

### A1.13 (2026-10-07 16:48 ICT): synthetic-only preview waiver (W-1)

**Decided by:** Founder (Kunanon), 7 Oct 2026 16:48 ICT — D4-P preview may proceed without G1 and G2 when preview holds synthetic data only.

**TL;DR**

- **Scope:** preview only. `gogocash-preview`, the mongo-preview sync-bridge, the preview loader, and preview G5/G6.
- **Condition:** synthetic data only, via `scripts/migration/synthetic-preview-seed.mjs` and the Option A re-seed. No production Mongo dump, credential or personal data may reach `gogocash-preview`. mongo-preview must be re-seeded synthetic before any dump that feeds the preview mirror.
- **Ledger:** `w-1-synthetic-only-preview-waiver`. The 2026-10-07 fill is `PASS`. A PASS lets the D4-P tracker treat `prereq-g1` and `prereq-g2` as MET on preview. Production never reads W-1 as a substitute; production G1/G2 remain unmet.
- **Expiry:** revoked automatically if any real customer data is detected. It never applies to production.
- **Still required:** G1 (processor-transfer notice) and G2 (#2785 key rotation) for production and for any real customer data.
- **P0 hard gate:** still blocks production, Cloudflare and signer credentials until H0 step 3 / G2. A preview-only PlanetScale credential for `gogocash-preview` may be created when W-1 is ledgered PASS and preview is synthetic-only.

**No live mutation by agents:** this amendment records the waiver. It does not create a database, rotate a key, or merge the ledger entry.

Nothing else in A1 / A1.12 is reopened.

<a id="amendment-a114"></a>

### A1.14 (2026-10-07 16:51 ICT): D4-P preview defaults (K-D2–K-D9)

**Decided by:** Founder (Kunanon), 7 Oct 2026 16:51 ICT — D4-P preview defaults, ledger `d4p-preview-decisions` (`PASS`). K-D2 later changed by [A1.15](#amendment-a115). K-D4 stays founder-owned and is not done.

**TL;DR**

- **K-D2:** originally preview cluster A, PS-5 HA (15 USD/mo) at 16:51 ICT. Superseded by [A1.15](#amendment-a115): cluster B, PS-5 single node (5 USD/mo). Resize to cluster A before the D4-P exit failover drill.
- **K-D3:** preview data provenance Option A, synthetic re-seed (checklist §11).
- **K-D4:** founder-owned and pending. The founder scopes or disconnects the MCP connectors. Required before `gogocash-preview` is created.
- **K-D5:** G4 evidence source `OPS_RUN_G4_SOURCE=github` (GitHub check-runs plus a founder-supplied run id; ref PR #3365). The latest scheduled restore drill must PASS within 7 days or less.
- **K-D6:** ops-run uses a dedicated preview-only Mongo user for `OPS_RUN_MONGO_URI`, least privilege per the g6-identities plan.
- **K-D7:** the GitHub Container Registry org recorded in the ledger entry (3042-F1).
- **K-D8** (#3151): `bridge_rw` grants come from #3026 generated grants. For preview, the founder applies `roles.sql`, owns the schemas and applies `sync-schema.sql`. Keep `backup_ro` as the one-group design and the `bridge_cdc` delta as the #3015 docs state.
- **K-D9:** runbook Q1 — #3014 owns the seed archive; Q2 — `--register-status any` on synthetic only; Q4 — verify before `init` and defer uniques; Q7 — approve the proposed step ids.
- **Deferred, not decided:** #3042 decisions 2, 4 and 5, and #3046.
- **#3048:** the private evidence bucket must exist before the preview backup.

**No live mutation by agents:** this amendment records the defaults. It does not create a database, rotate a key, or merge the ledger entry.

Nothing else in A1 / A1.13 is reopened.

<a id="amendment-a115"></a>

### A1.15 (2026-10-07 16:59 ICT): K-D2 is preview cluster B

**Decided by:** Founder (Kunanon), 7 Oct 2026 16:59 ICT — K-D2 is cluster B, the single-node option, not A.

**TL;DR**

- **K-D2 (changed):** preview cluster B, PS-5 single node (5 USD/mo), Postgres 18, AWS ap-southeast-1 (checklist §2).
- The D4-P exit failover drill needs HA. Resize preview to cluster A before that drill.
- Nothing else in A1.14 is reopened (K-D3–K-D9, deferred items, #3048).

**No live mutation by agents:** this amendment records the change. It does not create or resize a database, rotate a key, or merge the ledger entry.

<a id="amendment-a116"></a>

### A1.16 (2026-10-07, draft): `gogocash-preview` created

**Status:** draft amendment recording what landed on 2026-10-07. Founder
approval of this amendment text: **PENDING-FOUNDER**. The create-preview
ledger entry's `result` is also `PENDING-FOUNDER` until checklist step 8
(live `roles:diff` on a `--print-query` snapshot) passes.

**Recorded facts** (ledger
[`d4p-create-preview-database`](./ledger/entries/2026-10-07-d4p-create-preview-database.md),
PRs #3380, #3382; load-window companions #3381):

- Database: `gogocash-preview`, PlanetScale Postgres **18.6**, AWS
  ap-southeast-1, PS-5 single node (K-D2), x86-64 (aarch64 not offered in
  that region), Cloudflare-billed route.
- Data class: synthetic only under W-1
  (`w-1-synthetic-only-preview-waiver`).
- IP restrictions: none on preview by founder decision. Production IP
  restriction deferred to G3.
- Role manifest and sync-bridge state schemas applied; live step-8
  `roles:diff` still open.

**Open conflict — K-D4 ordering:** [A1.14](#amendment-a114) /
`d4p-preview-decisions` required K-D4 (MCP connector scope) before
`gogocash-preview` is created. The database now exists and K-D4 is still
not done. Do not resolve this silently. K-D4 remains required before any
production access. Founder decision on the ordering breach:
**PENDING-FOUNDER**.

**No live mutation by agents:** this draft records what already happened.
It does not create or resize a database, rotate a key, complete K-D4, or
change production.

<a id="amendment-a117"></a>

### A1.17 (2026-10-10, draft): preview Cloudflare lane on GitHub Free (W-2)

**Status:** draft. Founder approval of this text: **PENDING-FOUNDER**. The founder's merge of this pull request is the approval record (D5 waived). Ledger [`w-2-github-free-preview-cloudflare`](./ledger/entries/2026-10-10-w-2-github-free-preview-cloudflare.md) stays `PENDING-FOUNDER` until its preconditions are confirmed.

**Why:** on 2026-10-10 the founder was asked how to clear G2 and answered "keep on free plan". On GitHub Free a private repository can have neither branch protection nor rulesets. [H0 step 3](#h0-step-3) as written can therefore never pass, and the [P0 hard gate](#p0-hard-gate) would block every Cloudflare credential indefinitely, including the preview lane's.

**TL;DR**

- **Scope:** one Cloudflare API token for the preview lane only. It uploads versions of `gogocash-app-web-preview`, `gogocash-admin-preview`, `gogocash-admin-synthetic-api-preview` (the admin's only upstream, preview D2, #3427) and `gogocash-gateway-preview` through `.depot/workflows/workers-deploy.yml`. It never covers production, DNS, routes, custom domains, Access, cache or WAF rules, R2, databases or signer keys.
- **Replaces, for this scope only:** H0 step 3's "Buy GitHub Team and enforce branch protection on main, preview and production". Production still needs H0 step 3 in full, or a later amendment.
- **Still required before the token exists:**
  1. #2785 human actions 1–5 are done (credential revocation and rotation).
  2. A clean hidden-code branch sweep, and provenance PASS on `main`.
  3. A read-only list of the account's Workers is recorded in the W-2 ledger entry. Cloudflare cannot scope Workers Scripts:Edit to named Workers, so every non-preview Worker on the account is exposed to this token and must be listed.
- **Compensating controls, in place of server-side branch protection:**
  - **Token:** account permission Workers Scripts:Edit only, with no zone permissions. It expires in 90 days or less and is stored only as the Depot secret `CLOUDFLARE_WORKERS_PREVIEW_TOKEN`.
  - **Workflow:** dispatch-only. A secret-free verify job proves the SHA is a first-parent commit of `main`, the hidden-code scan is clean and provenance passes, before the upload job can read the token (#3423).
  - **Traffic stays human-held:** attaching or removing a route or custom domain needs zone permissions the token does not have. It stays a founder dashboard action.
  - **Preview-only material:** preview Workers hold preview-only secrets (runbook D3), and the admin reaches a synthetic upstream (D2).
  - **Tripwires stay:** `check-hidden-code`, provenance, and the founder's interactive merges.
- **Residual risk, accepted by merging:**
  - Without branch protection, anyone with write access can push to `main`, so a malicious commit can pass the first-parent check. The verify job is a tripwire, not a lock.
  - Workers Scripts:Edit can deploy versions, not only upload them, to any Worker on the account. It can also turn on a Worker's `workers_dev` address. A stolen token could replace the preview gateway once it carries the preview API hostname and read preview API traffic.
  - Both are acceptable only while preview is synthetic-only ([W-1](#amendment-a113)).
- **Revoked if:**
  - hidden-code or provenance FAILs on `main`
  - real customer data is detected on preview (W-1 expiry)
  - the token is found outside Depot
  - 90 days pass

  Revoking means deleting the token in the Cloudflare dashboard. Routes are removed separately if needed.

**No live mutation by agents:** this amendment records the decision. It creates no token, route, Worker or secret, and it does not change production.

<a id="amendment-a118"></a>

### A1.18 (2026-10-10, draft): retire Railway service by service

**Status:** draft. Founder approval of this text: **PENDING-FOUNDER**. The founder's merge of this pull request is the approval record (D5 waived).

**Why:** on 2026-10-10 the founder said "please continue migrate to planetscale as well" and "we will retire all railway related". Today the program puts its temporary migration services on Railway (§3 hosting table; D4-P checklist §10), and it retires Railway only at [P11 PC-E](#p11).

**TL;DR**

- **Rule:** no new service goes on Railway. Each Railway service retires as soon as its replacement has passed on preview, and on production under P11's gates.
- **Already moved (preview, 2026-10-10):** the preview customer web and the gateway in front of the preview API run on Cloudflare Workers (ledger entry `cf-preview-upload-founder-mac`, #3430, and the Cloudflare preview runbook). Railway is still the origin behind the gateway, and the rollback for the web.
- **Order of retirement:**

  | Railway service | Leaves when | Replacement |
  | --- | --- | --- |
  | Preview customer web | After a 14-day Worker soak with 0 probe failures | `gogocash-app-web` Worker (live since 2026-10-10) |
  | Preview admin | After D2 phase 2 passes: an Access-authenticated upstream to the preview API | OpenNext admin Worker (#3421, #3427) |
  | `pg-backup` (#3023, not yet created) | Never created on Railway | A scheduled Depot job that writes to the R2 backup buckets |
  | Migration loader and compare | When they run without Railway's private network (inferred for the loader, which reads archives from R2) | Depot dispatch jobs |
  | Sync bridge, ops-run Mongo steps, `mongo-backup` | With MongoDB, after each environment's W7 | None: their work ends with MongoDB |
  | API and worker | After W7 (API) and the W2–W4 job handovers (worker) | The Workers waves (Route A) |
  | MongoDB | After D4 and W7 | PlanetScale (`gogocash-preview`, `gogocash-prod`) |

- **Why the MongoDB-bound services stay until MongoDB leaves:** they reach MongoDB over Railway's private network. Moving them first would expose MongoDB outside Railway, a security regression in exchange for a few months of savings.
- **Open strategic question, not decided here:** under Route A, the API and MongoDB leave only after W7. Leaving Railway sooner needs a separate Gate-1 decision. The options:
  - Route B: keep Nest and move it to Postgres behind `DB_BACKEND`. The spike measured P50 83 and P90 125 engineer-weeks ([route-b-calibration](./route-b-calibration.md)).
  - Host Nest elsewhere for a while. This conflicts with the fixed decision of no long-term Containers.
- **Cost:** each retired service removes its Railway line. The PC-E cost comparison publishes the totals.

**No live mutation by agents:** this amendment records the plan. Retiring or deleting any Railway service stays a founder Gate-2 step.

<a id="amendment-a119"></a>

### A1.19 (2026-10-10, draft): agent access to the preview database (W-3)

**Status:** draft. Founder approval of this text: **PENDING-FOUNDER**. The founder's merge of this pull request is the approval record (D5 waived). Ledger [`w-3-agent-preview-database-credential`](./ledger/entries/2026-10-10-w-3-agent-preview-database-credential.md) stays `PENDING-FOUNDER` until its preconditions are recorded.

**Why:** on 2026-10-10, before travelling, the founder chose to let the agent run the preview-only database steps. [K-D4](./ledger/entries/2026-10-08-founder-delegated-decisions.md) gives the agent no PlanetScale connector, and keeps agent local-exec off while a database credential is open on the machine.

**TL;DR**

- **Scope:** the agent may hold one credential, for `gogocash-preview` only:
  - It is the connection string of a role on that database.
  - The founder creates it in the PlanetScale dashboard and stores it in the founder's macOS Keychain.
  - It never covers `gogocash-prod`. There is still no PlanetScale MCP and no organization-wide `pscale` login.
- **Optional, also preview-only:** a mongo-preview user limited to the preview database, as K-D6 already plans for ops-run, for the synthetic re-seed.
- **What the agent may run with it, all under W-1 (synthetic data only):**
  - D4-P checklist step 8: re-apply `sync-schema.sql` and `roles.sql`, then run `roles:diff`.
  - The `pg_trgm` extension (#3026).
  - Synthetic seeding and loads, compares, and the G5/G6 rehearsals on preview.
- **Railway (K-D4 still open):** the agent's machine today holds a Railway login and connector that reach production. Replace them with a Railway project token scoped to the preview environment, or disconnect them. The agent does not use production variables.
- **K-D4's local-exec rule:** amended for this one preview credential only. Every other K-D4 rule stands.
- **Revoked if:**
  - real customer data appears on preview (W-1)
  - the credential is found outside the Keychain
  - any production access is attempted
  - 30 days pass

  Revoking means deleting the role's password in PlanetScale.

**No live mutation by agents:** this amendment creates no role, credential or database change.

<a id="amendment-a120"></a>

### A1.20 (2026-10-14, draft): interim Nest hosting on Cloudflare Containers (Option B)

**Status:** draft. Founder approval of this text: **PENDING-FOUNDER**. The founder's merge of this pull request is the approval record (D5 waived). Merging adopts the plan, the exceptions and the stop conditions below. It runs no production step: each one stays a separate founder Gate-2 step with its own ledger entry.

**Why:** [A1.18](#amendment-a118) left one strategic question open. Under Route A, the API, the worker and MongoDB leave Railway only after W7, around month 29 of [§6](#s6). Route B, Nest on Postgres, measured P50 83 and P90 125 engineer-weeks ([route-b-calibration](./route-b-calibration.md)). On 2026-10-14 the founder answered "ok go with B": host the existing Nest API and worker on Cloudflare Containers for a while, so that Railway's compute retires within weeks while Route A's waves continue underneath. The same day the founder ruled on the database: "mongodb on railway for now".

**TL;DR**

- **One fixed decision amended.** The [fixed decisions](#fixed-decisions) say "no long-term Containers". From this merge they read "no Containers except the interim Nest". The existing Nest image runs the API (`dist/main`) and the worker (`dist/worker`) on Cloudflare Containers with no functional change. Nothing else goes on Containers, no feature is built for them, and the [Nest change policy](#s5) stands. Route A's waves still retire this Nest one wave at a time. Its containers go at each environment's W7 exit: [P10](#p10-preview-decommission) on preview, [P11 PC-E](#p11) in production.
- **Sunset review:** 2027-04-14, then at every quarterly go/no-go ([§6](#s6)). With the invoices, the MongoDB path's incident record and Route A's progress in hand, the founder decides whether the interim continues.
- **MongoDB stays on Railway** until D4 and W7 move it to PlanetScale, as A1.18 orders. No new database vendor and no data copy. MongoDB's own settings change only for a security patch and the optional TLS hardening below, each a Gate-2 step.
- **How MongoDB is reached:** a Cloudflare Tunnel connector inside Railway's private network, an Access application that admits only service tokens, and `cloudflared access tcp` inside each container. Railway's TCP proxy stays ruled out.
- **Production waits on a preview spike (P-B0)** that must prove the path's stability, placement near Singapore and latency. If the spike fails, Option B stops: production does not change, and Nest stays on Railway under Route A.
- **What leaves Railway:** the API, the worker, the admin and the customer web, in both environments. **What stays:** MongoDB and the services bound to it: `mongo-backup`, the new connector, and the migration services A1.18 keeps with MongoDB.
- **Cost:** about $80–160 a month, against about $25 today. Option B buys an earlier exit from Railway's compute, not a saving.
- **Timeline:** about 9–10 weeks from this merge to retiring Railway's production compute, if every gate passes the first time. This is an estimate (UNVERIFIED).

**Shape.** Each environment gets two container Workers, one for the API and one for the worker, with no route, no `workers_dev` address and no preview URLs. The gateway reaches the API's Worker over a service binding, so hostnames do not change. The API runs as two named instances: a request moves to the other instance only if it was never forwarded, and a write is never sent twice. Production containers never sleep. Placement is constrained to the APAC region, and each instance's Durable Object is hinted to South-East Asia, which is best effort only (Containers docs: Placement, updated 2026-10-01; Durable Objects docs: Data location, updated 2026-06-26).

**How the containers reach MongoDB.**

| Hop | What runs | Control |
| --- | --- | --- |
| Container | Nest connects to a loopback listener opened by `cloudflared access tcp`, a pinned and checksum-verified binary in the image | The service token comes from environment variables, never from arguments |
| Cloudflare edge | One Access application on a dedicated Tunnel hostname | A single Service Auth policy that admits the API's and the worker's tokens for that environment and nothing else |
| Tunnel | One Tunnel per environment | Its only route is MongoDB's port 27017 on Railway's private network; anything else returns 404 |
| Railway | A new connector service: `cloudflared` pinned by digest, auto-update off, 2 replicas, no public domain, no volume | Outbound connections only, so no inbound port opens on Railway. The connector token is a sealed variable |
| MongoDB | The same single-member `rs0` | Each container signs in as its own [G6](./g6-identities.md) user, `gogocash_api_rw` or `gogocash_worker_rw`, never the shared credential |

The containers' connection string sets `replicaSet=rs0` and `directConnection=true`, because the member's advertised private name does not resolve inside a container. It also sets `MONGO_APP_NAME`, and pool idle limits below the idle cut the spike measures.

**Why this path.** Containers pass only HTTP and HTTPS on ports 80 and 443 through Worker handlers and bindings (Containers docs: Outbound traffic, updated 2026-10-12), so a Workers VPC binding cannot carry MongoDB's protocol from a container. Client-to-Tunnel, which Cloudflare recommends for long-lived connections, needs Cloudflare's client software inside the container, and Cloudflare's container guide for it requires a TUN device and NET_ADMIN (Cloudflare Mesh docs: Run Mesh in containers, updated 2026-09-16); Containers do not support iptables changes (Containers FAQ, updated 2026-10-05). The documented path left is TCP streamed over a WebSocket to an Access-protected Tunnel hostname. Cloudflare's Tunnel docs point long-lived connections to Client-to-Tunnel instead (Tunnel docs: Routing, updated 2026-09-11), and Cloudflare may restart servers when it releases code, which ends WebSocket connections (Cloudflare docs: WebSockets, updated 2026-08-14). That is why production waits on the spike.

**Security posture.** This amendment gives MongoDB no internet-facing port; its current network access is in the private risk register, and P-B2 confirms it. The new internet-facing surface is one Access application per environment that admits two service tokens. [A1.18](#amendment-a118) calls reaching MongoDB from outside Railway a security regression. This is a bounded form of it, accepted because Containers offer no fully private path: weaker than today's Railway-only path, and stronger than Railway's TCP proxy, which stays ruled out. Controls:

1. **Order.** The Access application exists before the Tunnel route. The spike, and again P-B2, prove that a client with no token or a revoked token gets no MongoDB handshake.
2. **Tokens.** One per consumer per environment. Each expires in 180 days or less, with Cloudflare's expiring-token alert on and overlapping rotation of one hour to 30 days (Access docs: Service tokens, updated 2026-10-02). Service tokens consume no seats (Access docs: Seat management, updated 2026-05-01).
3. **Least privilege behind the edge.** G6 users only. The shared credential never leaves Railway.
4. **A patched server first.** Production `mongod` runs a release with the fix for CVE-2025-14847 (8.0.17 or later on the 8.0 line) before any production route exists. The repository does not record production's version ([G5 runbook](./g5-runbook.md) item 3).
5. **No other way in.** Only the gateway reaches the container Workers. Containers SSH is on by default (Containers docs: SSH, updated 2026-10-12), so it is turned off, or holds only the founder's key.
6. **Cloudflare sees MongoDB's bytes.** The repository's MongoDB setup uses no TLS ([replica-set runbook](../railway-mongo-replica-set.md)), so the edge would handle the wire protocol unencrypted in memory; P-B2 confirms production's setting. Optional hardening, decided in P-B2: `preferTLS` on `mongod` with a private CA, so that the containers' traffic is encrypted end to end. It costs one Gate-2 restart.

**Residual risk the founder accepts by merging:**

- The database path now depends on Cloudflare's Tunnel, Access and WebSocket transport as well as on Railway. If any of them fails, the API fails closed until it recovers: no MongoDB, so no writes. Until P-B4 the fallback is Railway; after it, the only fallback is repair.
- A stolen service token together with a stolen G6 password reaches MongoDB from the internet. Neither does alone.
- MongoDB round trips pay the distance between the container and Singapore. Containers can be constrained to a region such as APAC but not to a city, a Durable Object and its container may run in different places, and a restart can move a container (Containers docs: Placement, updated 2026-10-01; Architecture, updated 2026-09-30). The spike measures this; production waits on it.

**Exceptions this amendment grants:**

| Rule | Exception | Ends |
| --- | --- | --- |
| A1.18: no new service goes on Railway | One connector service per environment, as above | When MongoDB leaves that environment |
| [Replica-set runbook](../railway-mongo-replica-set.md): the API connection string must not include `directConnection=true` | The Containers-hosted Nest only, always with `replicaSet=rs0`, so that the driver still checks the set name | While `rs0` has one member, and at the latest when MongoDB leaves |
| [P0 hard gate](#p0-hard-gate): no new Cloudflare credential before [H0 step 3](#h0-step-3) | Option B's runtime credentials only: one Tunnel token per environment, held by Railway, and two Access service tokens per environment, held as secrets of the container Workers. The founder creates them; no agent and no CI system holds them | When MongoDB leaves. For everything else, H0 step 3 is unchanged |
| [§15](#s15) decision 4: hold PC-A until P10 | The gateway on the production and beta API hosts, and the production admin and customer web on Workers, as Option B's production steps | Not time-boxed: they are Route A's end state anyway |

**The worker and its jobs.** The worker runs as one always-on container, never more than one. Its scheduled jobs (41 at approval, 9 of them sub-minute; [§1](#today)) stay inside it, so no job moves to Cron Triggers. A Cron Trigger that fires once a minute only restarts the worker if it has stopped. The [§7](#7-schedulers-and-outboxes) handover rule applies: stop the Railway worker and confirm that its heartbeat has stopped, then start the container worker. Two owners never run at once. Two code changes land first, inert on Railway:

- [P1](#p1-control-plane-and-hardening-nest-changes-inert-by-default) step 2's `SCHEDULER_OWNER_NAME`. The container worker reports its own owner name, so the existing watchdog sees a second owner if one ever appears.
- A boot check. A container started as the API refuses to start unless `CRON_ENABLED` and `TELEGRAM_POLLER_ENABLED` are both the literal `false`. Any other value, unset included, runs the legacy money crons, which have no lock.

**Railway-only variables and configuration.** 21 API source files read variables that only Railway injects. Without them the heartbeat stops writing, the deployment proof refuses, and environment checks misread preview as production, or as local. P1 step 3's `DEPLOY_ENV` and `DEPLOY_REVISION`, dual-read and inert on Railway, land before any container takes traffic. A Worker holds at most 128 variables and secrets, 5 KB each (Workers docs: Limits, updated 2026-10-12). The API reads at least 154 names, so the API and the worker each get their own container Worker, and plain configuration is packed into a few JSON values that the container unpacks at start.

**Credentials and deploys.**

- The founder uploads and deploys the container Workers from the founder's machine with the existing wrangler login, as for the preview Workers today ([ledger](./ledger/entries/2026-10-10-cf-preview-upload-founder-mac.md)). No CI token is created for Containers.
- Wrangler needs Docker or a Docker-compatible tool to push an image (Containers docs: Image management, updated 2026-09-30). The founder's machine has none today. The founder either installs one before P-B0, or a later amendment adds a Containers credential to CI.
- The image is the Trivy-scanned API image plus a pinned `cloudflared`, built and scanned by the Images workflow. The digest that runs is the digest that was scanned. GitHub's registry is not among Containers' supported sources, so the founder copies that digest into Cloudflare's registry.
- [W-2](#amendment-a117)'s token is not created while production runs on Containers in this account. Workers Scripts:Edit cannot be scoped below the account, so it would reach the production container Workers and the secrets they hold. A CI token waits for the preview-only Cloudflare account the [preview runbook](../cloudflare-migration/preview-runbook.md) names.

**Partners that allowlist an egress IP.** Containers have no documented static egress IP (Containers docs: Outbound traffic, updated 2026-10-12). Cloudflare's dedicated egress IPs are an Enterprise feature for Gateway traffic (Cloudflare One docs: Egress policies, updated 2026-10-12). P-B2 records whether Railway's static outbound IPs are on for the API and the worker, and which partners, if any, allowlist them; this is the P0 partner inventory. If none do, nothing changes. If one does, that partner moves to credential-only access or to Cloudflare's ranges before P-B3, or its integration blocks P-B3.

**PDPA and processors.** No new vendor. Cloudflare, already a processor for R2, becomes the application host and carries MongoDB traffic in transit, and containers may run anywhere in the APAC region rather than only in Singapore. Before the first production request runs on a container:

- the founder confirms that Cloudflare's customer DPA covers Workers, Containers, Durable Objects, Logs, Tunnel and Access (UNVERIFIED);
- the privacy notice's §10.1 and §11 list Cloudflare as the application host, with its locations. Adding these rows to draft [3.3](../legal/thai-alignment/drafts/privacy-notice-v3.3-processor-transfer.bilingual.md) before it is published avoids a second notice cycle. That changes the [G1 production entry](./ledger/entries/2026-10-06-g1-processor-transfer-update-production.md)'s content digest, and may move its effective date.

Container output goes to Workers Logs, kept seven days, with container logs included (Cloudflare observability pricing, updated 2026-10-05). It is a new store for the [data inventory](./data-inventory.md). Preview stays synthetic-only under [W-1](#amendment-a113), as A1.17 already requires.

**Cost (monthly; list prices read 2026-10-14; replaced by P-B0's measurements):**

| Line | Today | During Option B |
| --- | --- | --- |
| Railway | About $20: the Pro plan fee, which includes $20 of usage. The usage estimate for the cycle ending 2026-10-28 is $15.60 ([G7 worksheet](./g7-cost-worksheet.md); no invoices recorded) | About $20 while MongoDB stays, plus MongoDB's egress at $0.05/GB, unmeasured |
| Workers Paid | $5 | $5 |
| Containers and Durable Objects, production | — | About $42 with two `basic` API instances and a `basic` worker, if P-B0 shows they fit; about $114 with two 1 vCPU / 4 GiB API instances and a `standard-1` worker |
| Containers and Durable Objects, preview | — | About $13–18: the API sleeps when idle, the worker does not |
| **Total** | **About $25** | **About $80–160** |

Arithmetic: memory costs $6.57 per GiB-month and disk $0.18 per GB-month while a container runs; CPU costs $52.56 per fully busy vCPU-month and is billed on active use; Workers Paid includes about $0.73 of container use (Containers docs: Pricing, updated 2026-10-05). API instances are assumed at 0.1–0.2 vCPU and the worker at 0.05 vCPU. Each always-on container is assumed to keep its Durable Object active, at $12.50 per million GB-s beyond 400,000, billed at 128 MB per object (Durable Objects docs: Pricing, updated 2026-09-30). The double-hosting window adds little to Railway's bill, because its usage sits inside the plan's included $20; the window's cost is the Containers bill from P-B0 on.

**Order and gates:**

| Phase | Scope | Exit | Who acts |
| --- | --- | --- | --- |
| P-B0 spike | Preview, synthetic data, a test host behind Access | All 18 spike criteria below pass | The agent builds. The founder creates the connector, the Access application, the tokens and the preview G6 users, and uploads |
| P-B1 preview cutover | Preview | The gateway sends all preview traffic to the containers and the container worker owns the jobs, for 14 days with no Sev-1 and P-B0's latency held; one rollback drill under 5 minutes | The founder uploads and switches; the agent verifies |
| P-B2 production readiness | Production, no traffic change | G6 users; a patched `mongod`; the production MongoDB path; the production gateway in pass-through for 7 days; the production admin and customer web on Workers; the notice and the DPA in force; the partner inventory; release tooling; a security review | The founder, Gate 2 for each production change; the agent builds |
| P-B3 production cutover | Production | The API moves 10% → 50% → 100% over at least 48 hours; the worker hands over in a quiet window; a 14-day soak | The founder, Gate 2 for each step |
| P-B4 Railway retirement | Both environments | The hostnames move off Railway origins first; then Railway's compute is deleted | The founder, Gate 2 |

Ledger step ids for the production steps: `b-production-mongo-path`, `b-production-gateway`, `b-production-admin-cutover`, `b-production-web-cutover`, `b-production-api-cutover`, `b-production-worker-handover` and `b-railway-compute-retire`.

**P-B0's criteria.** Each is recorded as PASS or FAIL, with its measurement, in a committed evidence file that holds no hostname, token or value:

1. The path works: readiness reports MongoDB up, and a synthetic write and a `withTransaction` round trip succeed through the container.
2. A client with no token, or a revoked one, gets no MongoDB handshake, and the Access application was created before the route.
3. A wrong `replicaSet` name fails server selection.
4. A 72-hour soak under mixed synthetic load, with connector restarts, killed `cloudflared` processes, container restarts and long idle periods injected, ends with no unrecovered error and a reconcile of acknowledged writes with 0 differences.
5. MongoDB round trip p95 is 5 ms or less, and the five busiest endpoint groups' p95, measured from Bangkok, is within 10 ms of Railway's at the same time.
6. Placement holds across at least 20 starts, or a boot check moves a badly placed instance within two attempts.
7. The API is ready within 60 s at p95, and the worker exits within 30 s of SIGTERM.
8. An instance size exists with peak memory at 75% or less and CPU p95 at 70% or less, inside the cost range above.
9. An API-role container with `CRON_ENABLED` unset refuses to boot, and the watchdog sees exactly one owner.
10. Two client IPs get two rate-limit buckets.
11. Signed webhooks, a 10 MB upload and the 25-second mint call behave as on Railway.
12. Each container Worker stays within 128 names of 5 KB or less.
13. The image that runs is the image that was scanned, and it runs as a non-root user.
14. The measured usage projects to $200 a month or less in production.
15. SSH, routes and secrets are locked down as above, and no token appears in a process list.
16. An independent security review leaves no open Critical or High finding.
17. Preview journeys pass on the G6 users, with no authorization errors.
18. The four transaction sites that call out to other services ([tx-sites](./tx-sites.md)) each have a written decision on what a retry repeats.

**Rollback.** Until P-B4, Railway's API, worker, admin and customer web stay deployable at the same commit.

- **API:** the gateway sends traffic back to Railway in seconds, either by setting the container share to 0 or by redeploying its previous version. Deleting the gateway route sends traffic straight to Railway, as on preview.
- **Worker:** stop the container worker, confirm that its heartbeat has stopped, then start the Railway worker.
- **Admin and customer web:** delete the Worker route.
- **After P-B4:** rollback means the previous container version, or recreating the Railway services from their config files, which takes hours. P-B4 is the one step that is not quickly reversible.

The production soak is 14 days, shorter than the 30 days in [§14](#s14-rollback-windows), because no data moves and the rollback is a routing change. The founder may lengthen it at the gate.

**A1.18's retirement table, read with these rows:**

| Railway service | Leaves when | Replacement |
| --- | --- | --- |
| Preview API and its jobs | After P-B1's 14-day soak | Containers-hosted Nest (interim), behind the preview gateway |
| Production admin | After its Worker cutover has soaked 7 days, and before the production API moves | OpenNext admin Worker with the AdminUpstream binding |
| Production customer web | After a 14-day Worker soak with 0 probe failures | `gogocash-app-web` Worker |
| Production API and worker | At P-B4, after P-B3's 14-day soak | Containers-hosted Nest (interim). The Workers waves (Route A) remain the end state |
| MongoDB connector (new) | With MongoDB | None: its work ends with MongoDB |

Every other row stands: MongoDB leaves after D4 and W7, and `mongo-backup`, the sync bridge and the ops-run MongoDB steps leave with it. This amendment answers A1.18's open strategic question. It does not move the MongoDB-bound migration services onto the Tunnel: change streams are the longest-lived connections of all, and that would need its own decision.

**Option B stops, and production stays on Railway or returns to it, if:**

- a P-B0 criterion fails and the founder does not approve a changed criterion;
- containers cannot be held near Singapore within the latency bar;
- the notice and the DPA are not in force;
- a partner allowlist cannot be resolved;
- the Containers bill passes $200 a month without the founder's re-approval;
- a data inconsistency is traced to the MongoDB path.

**No live mutation by agents:** this amendment records the decision and the plan. It creates no container, Worker, Tunnel, Access application, token, route, DNS record or Railway service, deletes nothing on Railway, and changes no production setting. Every live step above is the founder's.
