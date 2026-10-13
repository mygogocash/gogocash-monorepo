# Migration waves W1–W7: scope, placement rules and decisions

**Status.** W1's 37 ops are the committed scope. W2–W7 are the **proposed** scope; each waits for its Gate-1 decisions. Nothing here moves traffic: `packages/api-contract/owners.json` keeps every op on Nest in every environment until a wave's Gate-2 flip. Evidence: `main` at 57dbd115a (2026-10-11). The W1 design was written at 5596ee9b6.

The route lists live in [`packages/api-contract/waves.json`](../../../packages/api-contract/waves.json). [`packages/api-contract/test/waves.spec.ts`](../../../packages/api-contract/test/waves.spec.ts) re-derives them from the code on every run. Each wave has a design document: [W1](./W1.md), [W2](./W2.md), [W3](./W3.md), [W4](./W4.md), [W5](./W5.md), [W6](./W6.md), [W7](./W7.md).

## Summary

- **Every route has exactly one place.**
  - The 629 manifest routes split into W1 37, W2 27, W3 54, W4 116, W5 192, W6 60 and W7 119.
  - Three buckets hold 24 ops that no wave ports: `retire` 12, `stays-nest-until-W1` 4 and `stays-nest-until-P10` 8.
- **The order is the program's,** W1 → W7 ([approved program §6](../approved-program.md#waves)). Every wave first builds and proves its ops in code-only slices, then flips sub-scopes on preview, each one a Gate-2 step with a 14-day soak.
- **Main changes from the program's wave table:**
  - The policy and category cluster moves from W2 to W5.
  - Commerce/Stripe moves from W7 to W5.
  - The users-row ops of W4 (W4u, 61 ops) flip in W7's switch, if the founder chooses W4 Option B.
  - W6 is built and shadowed in W6 and flips with W7, as the program says.
  - W7's switch therefore routes 240 ops: W7 119, W6 60 and W4u 61.
- **Preview leaves Railway at P10.** No wave retires a preview Railway service by itself. `gogocash-api-preview` and `mongo-preview` leave at P10, after W7's soak ([approved program §6](../approved-program.md#s6); [A1.18](../approved-program.md#amendment-a118)).
- **Decisions needed:** the ranked list under "Founder decisions (Gate 1)" below.

## The waves

| Wave | Schemas | Ops | customer-api | admin-api | ingress | Flips in | Design |
|---|---|---|---|---|---|---|---|
| W1 | `app_config` | 37 | 7 | 30 | 0 | W1 | [W1.md](./W1.md) |
| W2 | `content` | 27 | 5 | 22 | 0 | W2 | [W2.md](./W2.md) |
| W3 | `engagement`, `spend` | 54 | 27 | 23 | 4 | W3 | [W3.md](./W3.md) |
| W4 | `identity` | 116 | 52 | 63 | 1 | W4. W4u flips in W7 under Option B. | [W4.md](./W4.md) |
| W5 | `catalog` | 192 | 56 | 134 | 2 | W5 | [W5.md](./W5.md) |
| W6 | `rewards` | 60 | 23 | 34 | 3 | W7 (`flips_with`) | [W6.md](./W6.md) |
| W7 | `money_core` | 119 | 34 | 80 | 5 | W7 | [W7.md](./W7.md) |

Worker targets follow one rule:
- signed inbound webhooks, callbacks and postbacks go to `gogocash-ingress`;
- every other role-gated op goes to `gogocash-admin-api`, and so do the public admin login and session routes under `/admin`. The exception is `GET /admin/referral-bonus-percent`, which the app calls;
- the rest goes to `gogocash-customer-api`.

The gateway will route by `owners.json`. The target Worker is derived from this rule, not stored.

## How a route is placed

1. **Module rule.** A route belongs to the wave of its controller's module.
   - The module is the longest `domains.json` module prefix of the controller file, mapped through `schemas`. This is the DDL generator's own rule (`packages/db/ddl/domains.json:2`).
   - The root `admin` entry places no route, because it exists to place the `admin/schemas/*` collections.
   - First-match is not used: it would let `admin` → identity claim every `admin/*` money controller.
2. **Pending module mappings.** Module entries the wave designs propose and the founder has not approved yet. They place routes only (see "Pending map changes" below).
3. **Handler rules.** A wave may take whole controllers by name, and adopt or drop single handlers by the service calls in their bodies.
   - Example: the `AdminController` handlers that call money services belong to W7.
   - The test asserts that every rule still matches a route.
4. **Buckets.** Hand-kept, with a reason per op, and subtracted from every wave.
5. **Invariants.**
   - Every route sits in exactly one wave or bucket.
   - No rule derives an op into two waves.
   - Each wave owns exactly the schemas `domains.json` assigns it.

**A read-only op that spans waves** moves with the last wave among the tables or flags it reads, unless the program names its wave. The dashboard is named in W3 ([approved program, wave table](../approved-program.md#waves)); universal search and feature status move in W7.

## Pending map changes

These mappings are proposed, not approved. The test holds the module entries in `PROPOSED_MODULES` and fails once `domains.json` adopts one, so the entry is removed in that PR. Collection re-maps change the DDL. They happen in the owning wave's S0, with `npm run generate:ddl -w @gogocash/db`.

| Mapping | Proposed value | Wave | Why |
|---|---|---|---|
| module `policy` (its `policies` and `policy_*` collections); collections `categories` and `searchboostrules` | `catalog` | W5 | The policy fence and category revisions are written inside every catalog writer's transaction ([tx-sites](../tx-sites.md), "Cross-wave couplings") |
| module `play-integrity` | `money_core` | W7 | The challenge nonce is consumed by the withdraw guards |
| module `admin/gogopass` | `identity` | W4 | GoGoPass admin reads, today caught by the root `admin` entry |
| modules `admin/affiliate-catalog`, `admin/brand-pages`, `admin/commission-management`, `admin/involve-quota`, `admin/missing-orders`, `admin/stuck-reservations`, `admin/tracking-links`, `admin/tracking-liveness`, `affiliate`, `compare`, `golink` | `catalog` | W5 | Directories without a schema whose routes write or read catalog tables |
| modules `accesstrade`, `optimise`, `admin/rejection-reasons`, `admin/transactions`, `admin/withdraw-fee-coupons` | `money_core` | W7 | Directories without a schema whose routes write money tables |
| collections `commerce_carts`, `commerce_inventory_reservations`, `commerce_orders`, `commerce_payment_attempts` | `catalog` | W5 | Commerce writes `catalog_products` inventory, and touches no money table |
| collection `mycashbackclaimotps` | `money_core` | W7 | Its only writers are the MyCashback claims, in tx site 2 |
| collection `topbrandconfigs` | `catalog` | W5 | Only with the W1 re-scope: offer writers write it |
| `flip_overrides` (new key) for `analytics_outbox`, `partner_order_notices`, `scheduled_flow_health`, `scheduler_heartbeats`, `opsalertdeliveries` | flip with W7 | W3 → W7 | Their run-time writers are money paths or every Nest process |

## Placement decisions

Where the wave designs disagreed, or no design claimed an op, the clearest rule decides. Indexes are `registration_index` in the route manifest.

| Ops | Placement | Rule |
|---|---|---|
| Policy 39–47, categories 326/327/524/525, search and boost rules 410–413 and 419–422 | W5 | Transaction clusters never split ([approved program §5](../approved-program.md#s5-rules)) |
| Policy QA failure injection 48–49 | stays-nest-until-P10 | An in-process fault hook for Nest's own policy saga, bound to Railway env |
| Terms status, accept and decline 140–142 | W4 | They write `users` and the `terms_*` tables (identity) |
| `GET /offer/search/featured` 518; `GET /admin/stored-media/stream` 338 | W2 | They read only W2 data (featured terms; R2 media) |
| Google Drive 7–13 | retire | No caller and no table |
| Discover 405–409 | W2 | Retire candidate; the admin-screen usage check decides |
| `GET /admin/universal-search` 446; `GET /admin/feature-status` 396; `GET /admin/untagged-orders/weekly` 445 | W7 | Read-only and cross-wave: the last wave they read. 445 shares its service with the untagged-orders job, which moves in W7. |
| Dashboard 344–346 | W3 | Named in W3 by the program |
| Admin bell 487–490 | W4 | It writes only `admin_notification_reads` |
| `GET /admin/regions` 302; public banner reads 505–507 | stays-nest-until-W1 | They read W1 tables. Proposed W1 additions; W1 waits for its re-scope. |
| Top brands 305–306; market availability 76–77; banner admin 332–337 | W1 (unchanged) | Proposals recorded: top brands to W5, market availability to W7, banners to sub-scope W1b |
| `POST /play-integrity/challenge` 35 | W7 | Its nonce is consumed by the withdraw guards |
| `GET /user/referrer/{code}` 237 | W4 | It reads `users` only; W4 drops only handlers that call money services |
| User-contact OTP 550–552 | W7 | Under W4 Option B the `users` row flips once, in W7 |
| Commerce/Stripe 107–115; storefront 91–106 and 545–547 | W5 | One writer per table: `catalog_products` cannot be split |
| `POST /involve/conversion-all` 74; Involve postback 66 | W7 | Payout arithmetic and conversion ingest are money core |
| Scaffold stubs 67, 68, 156, 310; `GET /tasks/update-offers/{id}` 595 | retire | Stubs return fixed strings. 595 duplicates `POST /admin/affiliate/sync-offers`. |
| `/tasks/*` conversion routes 597–600 and 602; referral programme 195–197 | W7 | They write `conversions` and `referralprogrammes` (money core) |
| Deployment proof 502–503; `GET /`, `/robots.txt`, `/health`, `/health/ready` 0–3 | stays-nest-until-P10 | Nest's own attestation and probes |

## Buckets

| Bucket | Ops | Meaning |
|---|---|---|
| `retire` | Google Drive 7–13; 67, 68 (Involve stubs); 156 (`POST /point`); 310 (`POST /admin`); 595 | Deleted in the owning wave's S0, never ported |
| `stays-nest-until-W1` | 302; 505–507 | Served by Nest until the founder's W1 re-scope adds them to W1 |
| `stays-nest-until-P10` | 0–3; 48–49; 502–503 | Served by Nest until P10. The four probes are then answered by the Workers; the rest leave with Nest. |

## Scheduled jobs by handover wave

**Rule:**
- A job moves in the wave that owns the tables it writes, and switches with its data ([zero-loss plan](../zero-loss-plan.md), "Side-effect and R2-deleting jobs").
- A job that only reads and notifies moves with the last wave whose data it reads.
- The liveness jobs stay on Nest until Nest retires, with Workers twins from the first handover.

| Handover | Scheduled sites | Notes |
|---|---|---|
| W2 | 0 | The three policy R2 jobs move with the policy cluster to W5 |
| W3 | 8 | The first cron handover. Channel usage, campaigns, spend import, support retention, PostHog deletions, trial reminder, and the push and expo-receipt drains. The last two require the notification-intent seam; without it they move in W7. |
| W4 | 1 | PDPA export retention. The Telegram poller becomes an ingress webhook (W4t). |
| W5 | 11 | Affiliate and catalog jobs, the Involve token (a Durable Object), and the three policy jobs |
| W6 | 0 | Shadow twins only |
| W7 | 27 | Money and rewards jobs, the ops reports that read money data, the GoGoPass and RevenueCat jobs (W4u), and the Nest purge component |
| Nest until P10 | 3 | Heartbeat writer, watchdog, healthy digest |

The 50 sites are listed in [`freeze-manifest.json`](../freeze-manifest.json). The program's count of 41 sites is stale.

## Shared pieces

Each shared piece is built once, by the first wave that flips with it:

| Piece | Built in | Used by |
|---|---|---|
| Admin auth pipeline; golden harness and authorization matrix | W1 | all |
| Flip enablers: driver fence, G6 fence, reverse specs, Route A DML grant, flip-time constraints; gateway owner routing and brakes | W1 | all |
| One audit outbox, relayed into Mongo `admin_activity_events` until W7 | W1 | W2, W4, W5, W7 |
| Media library (Images and R2) | W2 | W1b, W4, W5, W6/W7, W7 |
| Member auth (Firebase ID tokens, session read-model, terms guard), RateLimiterDO, multipart parity | W3 | W4–W7 |
| `gogocash-jobs` (scheduler Durable Object, `ops.job_runs`, Queues, Workflows), email and push, `gogocash-ingress` with hold, erasure orchestrator | W3 | W4–W7 |
| bcrypt parity, Access JWT for MCP, Google service-account token | W4 | W4 |
| Involve token Durable Object, conversion observer, stray-write detector | W5 | W5, W7 |
| Shadow schema, role and Worker; comparator | W6 | W6, W7 |
| Signer, nonce Durable Object, money SQL functions, postback hold | W7 | W7 |

Nest preparation, inert by default, comes first:
- the per-job cron gate and the platform-neutral heartbeat (P1 steps 2 and 4);
- ownership gates on the boot seeders (`AdminScopeService` and `AdminRoleService` fail Nest's boot under a fence today);
- the notification and erasure delegation flags (W3);
- the admin reverse-freshness gate (W4).

## Railway on preview

| Service | Leaves |
|---|---|
| `gogocash-app-preview` | After the 14-day soak of the customer web Worker ([A1.18](../approved-program.md#amendment-a118)) |
| `gogocash-admin-preview` | After D2 phase 2 passes ([A1.18](../approved-program.md#amendment-a118)) |
| `gogocash-api-preview` (HTTP and every preview job: preview has no worker) | P10 |
| `mongo-preview` | P10, after the reverse-mirror window. A final archive is kept for 90 days. |
| Sync bridge, ops-run, `mongo-backup-preview` (not created yet) | With MongoDB at P10. Creating them needs an A1.18 exception, decision 2 below. |

**Critical path.** These steps must happen in order:
1. The Gate-1 decisions.
2. The Nest preparation and W1's code-only enablers.
3. The preview data plane, which needs the W-3 credential and the bridge.
4. The flips of W1, W2, W3, W4 and W5, each with 14-day soaks.
5. W6's 30 consecutive zero-diff daily cycles.
6. W7's switch and its 30-day soak.
7. P10.

The program's cumulative P50 for P10 is month 31 ([approved program §6](../approved-program.md#s6)). The code-only slices of every wave can run in parallel once W1's admin pipeline and golden harness exist. That shortens the build, not the serial flips and soaks.

## Founder decisions (Gate 1)

Ranked by what they unblock. Each wave document lists its own questions in full.

1. **Adopt this placement** (`waves.json` W2–W7, buckets, drift test). *Recommended: yes.* No runtime effect.
2. **Amend A1.18.**
   - (a) Let the sync bridge (forward and reverse), ops-run and `mongo-backup-preview` run on Railway's private network until MongoDB leaves.
   - (b) The worker leaves after the W7 money job handover, not after W2–W4.

   *Recommended: yes.* Without (a) no preview flip has a bridge.
3. **Approve the W-3 preview credential** ([A1.19](../approved-program.md#amendment-a119)), with Hyperdrive, roles and grants per Worker, when W1's enablers are green. *Recommended: yes.*
4. **W4 Option B.** W4a and W4b flip in W4; W4u flips with the `users` row in W7, and `address` and `verified_phone_e164` stay in the money group ([approved program §5](../approved-program.md#s5-rules)). *Recommended: B.*
5. **The policy and category cluster flips with W5's core switch.** *Recommended: yes.*
6. **The data-owner rule for jobs:** W3 hands over 8 jobs, and the ops reports stay on Nest until W7. *Recommended: yes.*
7. **A per-job cron gate in Nest,** with `ops.job_runs` on Workers only. Drop the Postgres job fence in Nest, which decision 17 rules out. *Recommended: yes.*
8. **One shared audit outbox,** relayed idempotently into Mongo until W7. *Recommended: yes.*
9. **Fail-closed freshness gates** on the mirrored admin and member auth data (N = 5 s), and a Nest reverse-freshness gate after W4a. *Recommended: yes.*
10. **The flip planner grants Route A DML** in the ownership transaction. App roles reach codec columns only through SECURITY DEFINER functions. *Recommended: yes.*

## Corrections to the source documents

Each correction is made in the owning wave's S0 documentation PR:
- **A1.18's worker row** ([A1.18](../approved-program.md#amendment-a118)): the worker leaves after W7, because 27 scheduled sites still run on Nest after W5.
- **The wave table** ([approved program §6](../approved-program.md#waves)):
  - W1 "no foreign writers" is false for `topbrandconfigs`.
  - W2's cluster, transaction count and collections need updating.
  - W4's "identity group only" premise is false for registration, phone claim, MiniPay and profile writes.
  - W6 omits `daily-checkin`.
  - The program counts 553 ops; the manifest has 629.
- **Schedulers:** 50 sites, 3 timers and 14 Bangkok-pinned crons, not 41 and 5.
- **[tx-sites](../tx-sites.md):** the summary says 47 sites, but there are 52 rows. Site labels 7, 21 and 51 and `feerates` are mislabelled, and line numbers have drifted.
- **`freeze-manifest.json` `get_writers`:** add `GET /customer-billing/gogopass`, `GET /user/rating` and `GET /go/{code}`.
- **Preview topology:** preview has no worker service. Preview jobs and the Telegram poller run in `gogocash-api-preview` (`scripts/railway-apply-secrets.sh:229-231`).
