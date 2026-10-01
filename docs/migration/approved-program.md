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
| W7   | withdraw, admin money routes, wallets, coupons, mycashback, referrals, postbacks, commerce/Stripe, plus W6                                                                          | conversions, withdraws*, usermycashbacks (1.41M), users money group      | ~100 + W6              | 16         | R0     | The users row is the lock, so the cluster flips once, last                                                                 |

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
