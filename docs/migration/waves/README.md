# Migration waves W1–W7: scope, placement rules and decisions

**Status.** W1's 37 ops are the committed scope. W2–W7 are the **proposed** scope; each waits for its Gate-1 decisions. Nothing here moves traffic: `packages/api-contract/owners.json` keeps every op on Nest in every environment until a wave's Gate-2 flip. Evidence: `main` at 57dbd115a (2026-10-11). The W1 design was written at 5596ee9b6.

The route lists live in [`packages/api-contract/waves.json`](../../../packages/api-contract/waves.json). [`packages/api-contract/test/waves.spec.ts`](../../../packages/api-contract/test/waves.spec.ts) re-derives them from the code on every run. Each wave has a design document: [W1](./W1.md), [W2](./W2.md), [W3](./W3.md), [W4](./W4.md), [W5](./W5.md), [W6](./W6.md), [W7](./W7.md).

## Summary

- **Every route has exactly one place.**
  - The 629 manifest routes split into W1 37, W2 27, W3 54, W4 112, W5 190, W6 57 and W7 128.
  - Three buckets hold 24 ops that no wave ports: `retire` 12, `stays-nest-until-W1` 4 and `stays-nest-until-P10` 8.
- **The order is the program's,** W1 → W7 ([approved program §6](../approved-program.md#waves)). Every wave first builds and proves its ops in code-only slices, then flips sub-scopes on preview, each one a Gate-2 step followed by a soak: 14 days for most flips, 7 days for W4's Telegram switch (`W4.md:109`) and the W5 public-read flip (S6b, `W5.md:137`), and 30 days for W7's switch. W6 routes nothing.
- **Main changes from the program's wave table:**
  - The policy and category cluster moves from W2 to W5.
  - Commerce/Stripe moves from W7 to W5.
  - Play Integrity (op 35 and the `play-integrity` module) moves from W4 to W7: the withdraw guards consume its challenge.
  - Read-only views of money move from W4 and W5 to W7 by the placement rule: 384, 487, 488, 496, 358 and 360. The writers of money tables move from W6 too: 165, 596 and 38 (decision 11).
  - Top brands (305–306) stay in W1 as proposed, but the offer-delete transaction writes them and `searchboostrules`, so W1 and W5 cannot both own it (decision 12).
  - The users-row ops of W4 (W4u, 59 ops) flip in W7's switch, if the founder chooses W4 Option B.
  - W6 is built and shadowed in W6 and flips with W7, as the program says.
  - W7's switch therefore routes 244 ops: W7 128, W6 57 and W4u 59.
- **Preview leaves Railway at P10.** No wave retires a preview Railway service by itself. `gogocash-api-preview` and `mongo-preview` leave at P10, after W7's soak ([approved program §6](../approved-program.md#s6); [A1.18](../approved-program.md#amendment-a118)).
- **Decisions needed:** the ranked list under "Founder decisions (Gate 1)" below.

## The waves

| Wave | Schemas | Ops | customer-api | admin-api | ingress | Flips in | Design |
|---|---|---|---|---|---|---|---|
| W1 | `app_config` | 37 | 7 | 30 | 0 | W1 | [W1.md](./W1.md) |
| W2 | `content` | 27 | 5 | 22 | 0 | W2 | [W2.md](./W2.md) |
| W3 | `engagement`, `spend` | 54 | 27 | 23 | 4 | W3 | [W3.md](./W3.md) |
| W4 | `identity` | 112 | 52 | 59 | 1 | W4. W4u flips in W7 under Option B. | [W4.md](./W4.md) |
| W5 | `catalog` | 190 | 56 | 132 | 2 | W5 | [W5.md](./W5.md) |
| W6 | `rewards` | 57 | 22 | 32 | 3 | W7 (`flips_with`) | [W6.md](./W6.md) |
| W7 | `money_core` | 128 | 35 | 88 | 5 | W7 | [W7.md](./W7.md) |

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

**Read-only and writer ops that span waves.** A writer of a `money_core` table moves to W7 whatever its module: 165, 596–600, 602, 195–197 (`referralprogrammes`) and 38 (`withdraw_fee_coupons`). A read-only op moves with the last wave among the tables or flags it reads, unless its module is one the program names for a wave ([approved program, wave table](../approved-program.md#waves)); such an op keeps the program's wave. So the dashboard stays in W3, the `point` module keeps the catch-up dry run (166) in W6, and `customer-billing`, `offer` and `support-inbox` keep their reads in W4, W5 and W3. The daily check-in module is named in W6 once decision 2 amends the row, so its status read (36) stays there. Universal search and feature status move in W7. The read rule moves the admin bell list and unread count, the credit-score detail, the GoGoPass redemptions list, and the missing-order stats and detail to W7.

## Pending map changes

These mappings are proposed, not approved. The test holds the module entries in `PROPOSED_MODULES` and fails once `domains.json` adopts one, so the entry is removed in that PR. Collection re-maps change the DDL. They happen in the owning wave's S0, with `npm run generate:ddl -w @gogocash/db`.

| Mapping | Proposed value | Wave | Why |
|---|---|---|---|
| module `policy` (its `policies` and `policy_*` collections); collections `categories` and `searchboostrules` | `catalog` | W5 | The policy fence and category revisions are written inside every catalog writer's transaction ([tx-sites](../tx-sites.md), "Cross-wave couplings") |
| module `play-integrity` | `money_core` | W7 | The challenge nonce is consumed by the withdraw guards |
| module `admin/gogopass` | `identity` | W4 | GoGoPass admin reads, today caught by the root `admin` entry, except the redemptions list (496), which reads `gogopass_benefit_redemptions` (a `withdraw` table, money core) and is W7 |
| modules `admin/affiliate-catalog`, `admin/brand-pages`, `admin/commission-management`, `admin/involve-quota`, `admin/missing-orders`, `admin/stuck-reservations`, `admin/tracking-links`, `admin/tracking-liveness`, `affiliate`, `compare`, `golink` | `catalog` | W5 | Directories without a schema whose routes write or read catalog tables |
| modules `accesstrade`, `optimise`, `admin/rejection-reasons`, `admin/transactions`, `admin/withdraw-fee-coupons` | `money_core` | W7 | Directories without a schema whose routes write money tables |
| collections `commerce_carts`, `commerce_inventory_reservations`, `commerce_orders`, `commerce_payment_attempts` | `catalog` | W5 | Commerce updates catalog inventory (`catalog/commerce.service.ts:606-616`). `domains.json` maps these four collections to `money_core`; the proposal follows the inventory they change (decision 13) |
| collection `mycashbackclaimotps` | `money_core` | W7 | Its only writers are the MyCashback claims, in tx site 2 |
| collection `topbrandconfigs` | `catalog` | W5 | Only with the W1 re-scope: offer writers write it |
| `flip_overrides` (new key) for `analytics_outbox`, `partner_order_notices`, `scheduled_flow_health`, `scheduler_heartbeats`, `opsalertdeliveries` | flip with W7 | W3 → W7 | Their run-time writers are money paths or every Nest process. The key does not exist yet: the parser rejects unknown keys (`packages/db/src/ddl/domains.ts:57-63`), so S0 adds it. |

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
| Admin bell mark-read 489–490 | W4 | They write only `admin_notification_reads` |
| Admin bell list and unread count 487–488; `GET /admin/credit-scores/{userId}` 384; `GET /admin/gogopass/redemptions` 496; missing-order stats and detail 358, 360 | W7 | Read-only, and their data is money (`withdraws`, `conversions`, `gogopass_benefit_redemptions`). The rule moves a read to the last wave it reads. The bell's list moves while its mark-read stays (decision 11). |
| Catch-up dry run 166 (`GET /point/catchup-purchase-ggq`) | W6 | Read-only (`apply: false`, `point/point.controller.ts:284-286`). It reads `conversions`, but its module `point` is named in W6 (`approved-program.md:323`), so the read rule does not move it. |
| `GET /admin/regions` 302; public banner reads 505–507 | stays-nest-until-W1 | They read W1 tables. Proposed W1 additions; W1 waits for its re-scope. |
| Top brands 305–306; market availability 76–77; banner admin 332–337 | W1 (unchanged) | Proposals recorded: top brands to W5, market availability to W7, banners to sub-scope W1b |
| `POST /play-integrity/challenge` 35 | W7 | Its nonce is consumed by the seven withdraw guards (`withdraw/withdraw.controller.ts:169,288,317,428,493,552,575`). It departs from `domains.json:60` and the program's W4 (`approved-program.md:321`); decision 13 |
| `GET /user/referrer/{code}` 237 | W4 | It reads `users` only; W4 drops only handlers that call money services |
| User-contact OTP 550–552 | W7 | Under W4 Option B the `users` row flips once, in W7 |
| Commerce/Stripe 107–115; storefront 91–106 and 545–547 | W5 | One writer per table: `catalog_products` cannot be split |
| `POST /involve/conversion-all` 74; Involve postback 66 | W7 | Payout arithmetic and conversion ingest are money core |
| Scaffold stubs 67, 68, 156, 310; `GET /tasks/update-offers/{id}` 595 | retire | Stubs return fixed strings. 595 duplicates `POST /admin/affiliate/sync-offers` (`affiliate-catalog-admin.service.ts:107`); `docs/railway-execution-runbook.md:152` still lists `/tasks/update-offers/:id` as the break-glass route, which changes before the retire. |
| `/tasks/*` conversion routes 596–600 and 602; `GET /point/save-points` 165; `POST /rewards/daily-checkin/claim` 38; referral programme 195–197 | W7 | They write money-core tables: `conversions`, `referralpayouts`, `referralprogrammes`, or `withdraw_fee_coupons` (38, `daily-checkin/daily-checkin.service.ts:416` → `withdraw/daily-checkin-coupon-issuer.ts:339`). 596, 165 and 38 move from W6 for that reason (`tasks.service.ts:289-330`, `point/tasksService.ts:167,207`). |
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

## Boot hooks by wave

`freeze-manifest.json` `lifecycle_hooks` lists 26 `onModuleInit` and `onApplicationBootstrap` hooks. Each one runs at Nest's boot, so it is gated before the fence of the wave that flips the table or DDL it writes or indexes: the table's own wave, or, for a table that `flip_overrides` moves to a later wave (`W3.md:43`), that later wave. A hook that touches no table follows its module (the module rule). The number is the hook's index in `lifecycle_hooks`.

| Wave | Hooks | Hooks (index) |
|---|---|---|
| W1 | 6 | `AdminScopeService` (2; seeds `admin_regions`), `AppChromeService` (3), `AuthProviderAvailabilityService` (4; no table), `CountriesService` (6), `LandingRailMarketIndexReporter` (12; writes `landingrailconfigs`, `offer/landing-rail-market-index.reporter.ts:40, 65`), `SpecificPageBannerMarketIndexReporter` (14; indexes `specific_page_banners`, a W1b reporter, `W1.md:96-98`) |
| W3 | 1 | `SpendImportService` (21; `createIndexes()` with no catch, `spend/spend-import.service.ts:66-68`) |
| W4 | 4 | `AdminNotificationService` (0; indexes `admin_notification_reads`, `admin/notifications/admin-notification.service.ts:178-185`), `AdminRoleService` (1), `RateLimitSharedModule` (5), `ProductAccessService` (19) |
| W5 | 5 | `InvolveTrackingLivenessService` (9; indexes `involve_tracking_liveness_runs`, `involve/involve-tracking-liveness.service.ts:144`), `InvolveService` (10, 11; the partner API token warm-up at `involve/involve.service.ts:660-662` runs on every stack), `OfferService` (13; drops the legacy `offer_id_1` index on `offers`, `offer/offer.service.ts:789-798`), `TrackingTapService` (22; the TTL index on `tracking_taps`, `tracking-tap/tracking-tap.service.ts:157-170`) |
| W6 | 4 | `DailyCheckinService` (7), `QuestMediaCleanupService` (16), `QuestMediaWriteService` (17), `QuestProvisionalScoreStartupGuard` (20) |
| W7 | 6 | `FxRateStoreService` (8), `SchedulerHeartbeatWriter` (15; writes `scheduler_heartbeats`, which `flip_overrides` moves to W7, `ops-alert/scheduler-heartbeat.writer.ts:80-89`; its writer stays on Nest until P10), `ReferralProgrammeService` (18; writes `referralprogrammes`, `point/referral-programme.service.ts:369-373`), `PayoutShadowHistogramModule` (23), `SolanaRailStatusService` (24; writes data, makes an on-chain call and starts a `setInterval` timer, `withdraw/solana/solana-rail-status.service.ts:119-127`), `StablecoinWithdrawFeeSeed` (25; writes `feerates`, `withdraw/stablecoin-withdraw-fee.seed.ts:31-33`) |

Hooks 12 and 14 sit in the `offer` module but write or index W1 tables, so they gate in W1, as `W1.md:96-98` already plans. Hook 15 sits in the `ops-alert` module (engagement, W3) but writes a table that flips with W7, so it gates in W7. Hook 18 sits in the `point` module (rewards, W6) but writes `referralprogrammes` (money core), so it gates in W7.

## Shared pieces

Each shared piece is built once, by the first wave that flips with it:

| Piece | Built in | Used by |
|---|---|---|
| Admin auth pipeline; golden harness and authorization matrix | W1 | all |
| Flip enablers: driver fence, G6 fence, reverse specs, Route A DML grant, flip-time constraints; gateway owner routing and brakes | W1 | all |
| One audit outbox, relayed into Mongo `admin_activity_events` until W7 | W1 | W2, W3, W4, W5, W7 (W3 admin controllers append audit rows, `support-inbox/admin-support-inbox.controller.ts:166,195,230,291`) |
| Media library (Images and R2) | W2 | W1b, W3 (spend uploads, support images), W4, W5, W6/W7, W7 |
| Member auth (Firebase ID tokens, session read-model, terms guard) | W3 | W4–W7 |
| RateLimiterDO (kernel, `approved-program.md:298`, not W3) | P2 kernel | W1 (582 and 587 carry `RateLimitGuard`), W3–W7 |
| Multipart parity (`app-open-popup-admin.controller.ts:99`, `floating-widget-admin.controller.ts:65`, `admin/admin.controller.ts:1317,1364,1412`) | W2 (built in S4; exit at S9) | W2 S9 (281, 588, 332, 334, 336); W3 (spend imports 128 and slip read 129, `spend/spend.controller.ts:263`, `:301-308`; S12); W4 (avatar 251, `user/user.controller.ts:532`); W5 (321, 327, 510, 529); W6 (168, 175); W7 (317). Op 167 takes a JSON body and is not multipart. |
| `gogocash-jobs` (scheduler Durable Object, `ops.job_runs`, Queues, Workflows), email and push, `gogocash-ingress` with hold, erasure orchestrator | W3 | W4–W7 |
| bcrypt parity, Access JWT for MCP, Google service-account token | W4 | W4 |
| Involve token Durable Object, conversion observer, stray-write detector | W5 | W5, W7 |
| Shadow schema, role and Worker; comparator | W6 | W6, W7 |
| Signer, nonce Durable Object, money SQL functions, postback hold | W7 | W7 |

Nest preparation, inert by default, comes first:
- the per-job cron gate and the platform-neutral heartbeat (P1 steps 2 and 4);
- ownership gates on the boot seeders (`AdminScopeService` and `AdminRoleService` fail Nest's boot under a fence today; `SpendImportService.onModuleInit` must be gated before the first fence, `W3.md:97`);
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
| `compare-preview` (#3017) and `migration-loader-preview` (#3022) | When they run without Railway's private network (A1.18 row, `approved-program.md:886`) |
| Config files no wave doc names: `apps/migration-compare/railway.json:6` (cron `30 18 * * *`), `scripts/pg-backup/railway.json:12` (cron `0 18 * * *`), `apps/migration-loader/railway.json` (restart never, no cron) | A1.18 rows: `pg-backup` is never created on Railway; compare and loader leave as above |

**Critical path.** These steps must happen in order:
1. The Gate-1 decisions.
2. The Nest preparation and W1's code-only enablers.
3. The preview data plane, which needs the W-3 credential and the bridge.
4. The flips of W1, W2, W3, W4 and W5, each with 14-day soaks.
5. W6's 30 consecutive zero-diff daily cycles.
6. W7's switch and its 30-day soak.
7. P10.

The program's cumulative P50 for P10 is month 31 ([approved program §6](../approved-program.md#s6)). The code-only slices of every wave can run in parallel once W1's admin pipeline and golden harness exist. That shortens the build, not the serial flips and soaks.

**W-3 credential.** The waves need the preview credential (A1.19) from W1 S5 to W7 S9, about two years. A1.19 revokes it after 30 days (`approved-program.md:924`; ledger `2026-10-10-w-3-agent-preview-database-credential.md`). Decision 14 decides the renewal rule.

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
11. **Read-only and writer moves to W7.** Apply the rule as written: 384, 487–488, 496, 358 and 360 (reads in unnamed modules) and 165, 596 and 38 (writers) move to W7. 166 stays in W6, because the `point` module is named in W6, and 36 stays in W6 once decision 2 names `daily-checkin`. The bell's mark-read stays in W4. *Recommended: yes.* The alternative exempts admin views from the rule, which weakens it for every later wave.
12. **Top brands (305–306) and the offer-delete transaction.** The delete writes `topbrandconfigs` (W1) and `searchboostrules` (W5) in one transaction (`offer/offer.service.ts:1378, 1389`), so W1 and W5 cannot both own it. *Recommended: move 305–306 to W5; W1 keeps the banners and landing rails.*
13. **Commerce/Stripe (107–115) and Play Integrity (35).** Both depart from the program's wave table and from `domains.json`. Commerce follows the catalog module into W5; if the founder rejects it, `CommerceController` (107–112), `AdminCommerceController` (113–114) and `CommercePaymentsController` (115) move to W7 with a W5 drop and a W7 adopt (`catalog/catalog.controller.ts:247`, `:310`, `:351`). Play Integrity follows its module into W7. *Recommended: adopt both, as proposed.*
14. **W-3 credential renewal.** A1.19 revokes the preview credential after 30 days, but the waves need it for about two years. *Recommended: a renewal decision at each wave gate, recorded in a ledger entry.*

## Known limits of the drift test

- **Handler rules are hand-kept.** A handler that starts calling a money service is not caught until a rule in `waves.spec.ts` names the call. The test does catch a route added, moved or re-mapped, a module re-mapped, a rule that matches nothing, and a changed collection or split (`PINNED_TABLES`). It does not check which tables a handler writes.
- **The read rule is applied to the review's sample.** The moves above cover the read-only ops the review named, and the program-named modules keep their waves. Other read-only ops in unnamed modules of W1–W6 that read a W7 table are not swept yet.
- **Sources outside this repository.** The wave plans (`wave-W<n>-plan.md`), the master plan (its P, C and J items), `w1-admin-api-plan.md` and `railway-workloads-plan.md` are not committed. Their line citations are the authors' references and cannot be checked here.

## Corrections to the source documents

Each correction is made in the owning wave's S0 documentation PR:
- **A1.18's worker row** ([A1.18](../approved-program.md#amendment-a118)): the worker leaves after W7, because 30 scheduled sites still run on Nest after W5 (27 in W7 and 3 until P10).
- **The wave table** ([approved program §6](../approved-program.md#waves)):
  - W1 "no foreign writers" is false for `topbrandconfigs`.
  - W2's cluster, transaction count and collections need updating.
  - W4's "identity group only" premise is false for registration, phone claim, MiniPay and profile writes.
  - W6 omits `daily-checkin`.
  - The program counts 553 ops; the manifest has 629.
- **Schedulers:** 50 sites, 3 timers and 14 Bangkok-pinned crons, not 41 and 5.
- **[tx-sites](../tx-sites.md):** the summary says 47 sites, but there are 52 rows (`:33-84`). Labels to correct: site 21 (`identity-legal-admin / W4`, but W1a-2 owns it, `W1.md:44`); sites 48–49 (`referral / W6`, `tx-sites.md:80-81`, but the program and `W7.md:96` place them in W7); site 51 (`money-core / W7`, but `sponsor` maps to `catalog`, `domains.json:67`, and W5 owns it, `W7.md:96`); and the `feerates` collection. Site 7 is not on the list: sites 1–17 all carry `money-core / W7`, which `W6.md:61` follows.
- **`freeze-manifest.json` `get_writers`:** add `GET /customer-billing/gogopass`, `GET /user/rating` and `GET /go/{code}`.
- **Preview topology:** preview has no worker service. Preview jobs run in `gogocash-api-preview`, the cron owner at `scripts/railway-apply-secrets.sh:229-231`. The Telegram poller's location is UNVERIFIED: it starts only with a real `TELEGRAM_BOT_TOKEN` (`common/telegram-poller-gate.ts:22-31`), and the repo does not show whether preview sets one.
