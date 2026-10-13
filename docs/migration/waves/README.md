# Migration waves W1–W7: scope, placement rules and decisions

**Status.** W1's 37 ops are the committed scope. W2–W7 are the **proposed** scope; each waits for its Gate-1 decisions. The placement rule is this design's proposal, which the founder has not adopted (decision 11). Nothing here moves traffic: `packages/api-contract/owners.json` keeps every op on Nest in every environment until a wave's Gate-2 flip. Evidence: `main` at 52cc58e08 (2026-10-13). The W1 design was written at 5596ee9b6.

The route lists live in [`packages/api-contract/waves.json`](../../../packages/api-contract/waves.json). [`packages/api-contract/test/waves.spec.ts`](../../../packages/api-contract/test/waves.spec.ts) re-derives them from the code on every run. Each wave has a design document: [W1](./W1.md), [W2](./W2.md), [W3](./W3.md), [W4](./W4.md), [W5](./W5.md), [W6](./W6.md), [W7](./W7.md).

## Summary

- **Every route has exactly one place.**
  - The 635 manifest routes split into W1 37, W2 29, W3 54, W4 122, W5 201, W6 59 and W7 112.
  - Three buckets hold 21 ops that no wave ports: `retire` 12, `stays-nest-until-W1` 1 and `stays-nest-until-P10` 8.
  - Main added six saved-item routes (595–600, #3443) since the last review. The module rule places them in W5: `domains.json` maps `saved` to `catalog`, as an unreviewed guess (`_guesses`), which W5 S0 reviews (W5 Gate-1 Q12).
- **The order is the program's,** W1 → W7 ([approved program §6](../approved-program.md#waves)). Every wave first builds and proves its ops in code-only slices, then flips sub-scopes on preview, each one a Gate-2 step followed by a soak: 14 days for most flips, 7 days for W4's Telegram switch (W4 slice S7) and the W5 public-read flip (W5 slice S6b), and 30 days for W7's switch. W6 routes nothing.
- **Main changes from the program's wave table:**
  - The policy and category cluster moves from W2 to W5.
  - Commerce/Stripe moves from W7 to W5.
  - Play Integrity (op 35 and the `play-integrity` module) moves from W4 to W7: the withdraw guards consume its challenge.
  - The placement rule (decision 11) moves a writer to the latest wave among the tables it writes, so the money writers 165, 602 and 38 move from W6 to W7.
  - The same rule keeps a read in its module's wave, whatever tables it reads. So the reads that earlier drafts moved by table stay in their modules: 140, 410 and 419 in W2; 243, 244, 256, 257, 384, 487, 488 and 496 in W4; 74, 358, 360, 518 and the public banner reads 505–507 in W5; 195 and 196 in W6.
  - The MyCashback linking routes 258–260 write nothing: `MyCashbackLinkingClosedGuard` throws before their handler runs. They are not writers, so they stay in `user` (W4).
  - Top brands (305–306) stay in W1 as proposed, but the offer-delete transaction writes them and `searchboostrules`, so W1 and W5 cannot both own it (decision 12).
  - The users-row ops of W4 (W4u, 67 ops) flip in W7's switch, if the founder chooses W4 Option B.
  - W6 is built and shadowed in W6 and flips with W7, as the program says.
  - W7's switch therefore routes 239 ops: W7 112, W6 59, W4u 67 and `POST /offer` (510), which W5 holds to this switch because it writes `offers.extra_point`.
- **Preview leaves Railway at P10.** No wave retires a preview Railway service by itself. `gogocash-api-preview` and `mongo-preview` leave at P10, after W7's soak ([approved program §6](../approved-program.md#s6); [A1.18](../approved-program.md#amendment-a118)).
- **Decisions needed:** the ranked list under "Founder decisions (Gate 1)" below.

## The waves

| Wave | Schemas | Ops | customer-api | admin-api | ingress | Flips in | Design |
|---|---|---|---|---|---|---|---|
| W1 | `app_config` | 37 | 7 | 30 | 0 | W1 | [W1.md](./W1.md) |
| W2 | `content` | 29 | 5 | 24 | 0 | W2 | [W2.md](./W2.md) |
| W3 | `engagement`, `spend` | 54 | 27 | 23 | 4 | W3 | [W3.md](./W3.md) |
| W4 | `identity` | 122 | 57 | 64 | 1 | W4. W4u flips in W7 under Option B. | [W4.md](./W4.md) |
| W5 | `catalog` | 201 | 67 | 132 | 2 | W5. `POST /offer` (510) flips in W7 (held writer). | [W5.md](./W5.md) |
| W6 | `rewards` | 59 | 23 | 33 | 3 | W7 (`flips_with`) | [W6.md](./W6.md) |
| W7 | `money_core` | 112 | 27 | 80 | 5 | W7 | [W7.md](./W7.md) |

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
   - On a controller with a module wave, a handler rule moves only writers. It names the tables they write (`writes`), and the test checks that the latest wave among those tables, in the draft DDL with the pending re-maps, is the wave that takes the op.
   - `AdminController` and the named controllers have no module wave (the root `admin` entry places no route), so their rules place reads too. Example: the `AdminController` handlers that call money services, reads included, belong to W7.
   - The test asserts that every rule still matches a route and that no named controller has a module wave.
4. **Buckets.** Hand-kept, with a reason per op, and subtracted from every wave.
5. **Invariants.**
   - Every route sits in exactly one wave or bucket.
   - No rule derives an op into two waves.
   - Each wave owns exactly the schemas `domains.json` assigns it.
   - A routed op leaves its module's wave only as a writer that a handler rule drops, so no read moves (the read rule).
   - The reads that earlier drafts moved, or would have moved, by table stay in their module's wave (`MODULE_READS` in the test). The held money-field writers and the cross-wave reads are pinned too (`HELD_FIELD_WRITERS`, `CROSS_WAVE_READ_TABLES`).

**Read-only and writer ops that span waves.** This rule is the design's proposal: the founder has not adopted it (decision 11).

- **Writers.** An op that writes goes to the latest wave among the tables it writes (the data-owner rule), and a transaction cluster stays whole. So the money writers are W7 whatever their module: the Involve postback 66 and the `/tasks/*` conversion routes 602–606 and 608 (`conversions`), the conversion cron 165 (`conversions`, `referralpayouts`), the referral programme save 197 (`referralprogrammes`), the daily check-in claim 38 (`withdraw_fee_coupons`), and the referral writers 238–242 and 245. The MyCashback linking routes 258–260 write nothing (see Reads). The terms writers 141–142 are W4 (`users`, `terms_*`), and the search and boost rule writers 411–413 and 420–422 are W5 (`searchboostrules`, pending re-map to `catalog`). The admin audit row (`admin_activity_events`, written through the shared audit outbox) does not place an op.
- **Writers held to a later flip.** Four groups write a later wave's tables but keep their place in `waves.json`, because the rule constrains the flip, not the port. W4u's sign-in, registration, phone and profile ops write money-group `users` fields and the sign-in side tables (`referralvisits`, `referralfunneldays`, `quests`, `quest_outbox`, `quest_account_transitions`, `quest_source_config_fence`; `W4.md`, Summary): W4 builds them, and under Option B they flip in W7's switch, while Option A would first need the money-field port and the side-effect relays (decision 4). `PUT /admin/top-brands` (306) writes `offers.extra_store` (W5), so W1 does not flip it before the founder's W1 re-scope (decision 12). The W1 uploads 281, 588, 332, 334 and 336 write W2's `media_original_archive` and flip in W2 S9, which retires that writer. `POST /offer` (510, W5) and `PATCH /point/admin-quest/{id}/tasks` (176, W6) write `offers.extra_point`, a money-group field (`domains.json` `splits`): they keep W5 and W6 and flip with W7's switch, because W5's flip covers `offers` except `extra_point`. `waves.json` names W7 for 510 in W5's `flips_with` map, and W6 flips with W7, so `flipWaveOf` resolves both to W7.
- **Reads.** A read-only op stays in its controller module's wave: the module rule, with the pending mappings. A read changes no ownership, so it reads a later wave's tables through the forward mirror, behind the fail-closed freshness gate (decision 9). Each wave document lists these under "Cross-wave reads", with their tables. So the admin bell list and unread count (487–488), the credit-score detail (384), the GoGoPass redemptions list (496) and the referral and MyCashback reads (243, 244, 256, 257) stay in W4; the Involve conversion report (74) and the missing-order stats and detail (358, 360) stay in W5; the referral programme reads (195, 196 and 200), the catch-up dry run (166) and the daily check-in status (36) stay in W6. The public banner reads (505–507) stay in W5, the `offer` module's, and read only W1 tables. A read of an earlier wave's tables stays too: the featured-terms read (518) is W5 and reads W2's `featuredsearchterms` (`offer/offer.service.ts:1152-1158`). A read of a later wave's tables stays too, as a cross-wave read: the terms status (140, W2) reads `users` (W4), and the search-rule lists (410, 419, W2) read `searchboostrules` and `offers` (W5). An op is read-only when its handler writes no table, with two exceptions: an admin read that only appends its audit row (`recordAdminRead`), and the FX rate cache fill below. `MyCashbackLinkingClosedGuard` throws before the handlers of 258–260 run (`user/user.controller.ts:688, 705, 728`), so those write nothing and are read-only too.
- **FX cache.** Nest's FX helper upserts `fx_rate_snapshots` (money_core, W7) when a live fetch succeeds after its 10-minute memory cache has expired (`utils/helper.ts:23, :56-61`; `fx/fx-rate-store.service.ts:97-99`). That fill caches an external rate and can be re-derived from it, and W7 Q4 makes the table refresher-owned, so it is not a domain write. The reads that reach the helper (74, 159 and 166) stay in their modules. Their Worker ports read the snapshot through the mirror and never fill it, and each lists `fx_rate_snapshots` under its cross-wave reads.
- **No module wave.** The root `admin` entry places no route. So `AdminController` handlers are placed one by one by the screen their service serves (banners W1, stored media W2, admin identity W4, offers and categories W5, money W7), and the controllers of unmapped `admin/*` directories by name: the dashboard in W3, as the program names it, and universal search, feature status and the untagged-orders report in W7, where every table they read is on Postgres (master plan P7, P8, P10).
- **Boot hooks** gate by the wave that flips the table they touch ("Boot hooks by wave" below).

## Pending map changes

These mappings are proposed, not approved. The test holds the module entries in `PROPOSED_MODULES` and the collection entries in `PROPOSED_COLLECTIONS`, and fails once `domains.json` or the generated DDL adopts one, so the entry is removed in that PR. `topbrandconfigs` waits for the W1 re-scope, so it is not in `PROPOSED_COLLECTIONS`. Collection re-maps change the DDL. They happen in the owning wave's S0, with `npm run generate:ddl -w @gogocash/db`.

| Mapping | Proposed value | Wave | Why |
|---|---|---|---|
| module `policy` (its `policies` and `policy_*` collections); collections `categories` and `searchboostrules` | `catalog` | W5 | The policy fence and category revisions are written inside every catalog writer's transaction ([tx-sites](../tx-sites.md), "Cross-wave couplings") |
| module `play-integrity` | `money_core` | W7 | The challenge nonce is consumed by the withdraw guards |
| module `admin/gogopass` | `identity` | W4 | GoGoPass admin reads, today caught by the root `admin` entry, the redemptions list (496) included: it reads `gogopass_benefit_redemptions` (a `withdraw` table, money core) through the mirror |
| modules `admin/affiliate-catalog`, `admin/brand-pages`, `admin/commission-management`, `admin/involve-quota`, `admin/missing-orders`, `admin/stuck-reservations`, `admin/tracking-links`, `admin/tracking-liveness`, `affiliate`, `compare`, `golink` | `catalog` | W5 | Directories without a schema whose routes write or read catalog tables |
| modules `accesstrade`, `optimise`, `admin/rejection-reasons`, `admin/transactions`, `admin/withdraw-fee-coupons` | `money_core` | W7 | Directories without a schema whose routes write money tables |
| collections `commerce_carts`, `commerce_inventory_reservations`, `commerce_orders`, `commerce_payment_attempts` | `catalog` | W5 | Commerce updates catalog inventory (`catalog/commerce.service.ts:606-616`). `domains.json` maps these four collections to `money_core`; the proposal follows the inventory they change (decision 13) |
| collection `mycashbackclaimotps` | `money_core` | W7 | Its writers are the admin MyCashback claims (300–301), in tx site 2. The user linking routes write nothing (their guard throws first) |
| collection `topbrandconfigs` | `catalog` | W5 | Only with the W1 re-scope: offer writers write it |
| `flip_overrides` (new key) for `analytics_outbox`, `partner_order_notices`, `scheduled_flow_health`, `opsalertdeliveries` and `scheduler_heartbeats` | flip with W7; `scheduler_heartbeats` never flips (`P10`) | W3 → W7; W3 → P10 | The run-time writers of the first four are money paths. `scheduler_heartbeats` is written by every Nest process until P10, because the liveness jobs stay on Nest, so it stays Mongo-owned and leaves with Nest; the Workers twins keep their own liveness record (`ops.job_runs`, W3). The key does not exist yet: the parser rejects unknown keys (`packages/db/src/ddl/domains.ts:57-63`), so S0 adds it. |

`domains.json` also carries one unreviewed guess: module `saved` maps to `catalog` (`_guesses`, `packages/db/ddl/domains.json:135`), added with the saved-item routes in #3443. The module rule places 595–600 in W5 by it, and W5 S0 reviews it (W5 Gate-1 Q12).

## Placement decisions

Where the wave designs disagreed, or no design claimed an op, the clearest rule decides. Indexes are `registration_index` in the route manifest.

| Ops | Placement | Rule |
|---|---|---|
| Policy 39–47, categories 326/327/524/525, search and boost rule writes 411–413 and 420–422 | W5 | Transaction clusters never split ([approved program §5](../approved-program.md#s5-rules)) |
| Search and boost rule lists 410, 419 | W2 | Reads in `admin/search` (W2). They read `searchboostrules` and `offers` (W5) through the mirror |
| Policy QA failure injection 48–49 | stays-nest-until-P10 | An in-process fault hook for Nest's own policy saga, bound to Railway env |
| Terms accept and decline 141–142 | W4 | They write `users` and the `terms_*` tables (identity) |
| Terms status 140 | W2 | A read in `legal-documents` (`legal-documents/legal-document.service.ts:854-886`). It reads `users` (W4) through the member read model, so it flips only once W3 S1's member kernel is green |
| `GET /admin/stored-media/stream` 338 | W2 | An `AdminController` handler that reads only W2 data (R2 media) |
| `GET /offer/search/featured` 518 | W5 | A read in `offer`. It reads W2's `featuredsearchterms` (`offer/offer.service.ts:1152-1158`) |
| Google Drive 7–13 | retire | No caller and no table |
| Discover 405–409 | W2 | Retire candidate; the admin-screen usage check decides |
| `GET /admin/universal-search` 446; `GET /admin/feature-status` 396; `GET /admin/untagged-orders/weekly` 445 | W7 | No module wave: their `admin/*` directories have no mapping, so named-controller rules place them. In W7 every table they read is on Postgres. 445 shares its service with the untagged-orders job, which moves in W7 (master plan P7, P8, P10). |
| Dashboard 344–346 | W3 | No module wave; the program names it in W3. Its cross-wave reads are listed in `W3.md` |
| Admin bell mark-read 489–490 | W4 | They write only `admin_notification_reads` |
| Admin bell list and unread count 487–488; `GET /admin/credit-scores/{userId}` 384; `GET /admin/gogopass/redemptions` 496 | W4 | Reads in `admin/notifications`, `admin/credit-scores` and `admin/gogopass` (W4). They read `withdraws`, `conversions` or `gogopass_benefit_redemptions` (W7) through the mirror (decision 11) |
| Missing-order stats and detail 358, 360 | W5 | Reads in `admin/missing-orders` (W5). They read `conversions` (W7) through the mirror |
| Referral and MyCashback reads 243, 244, 256, 257 | W4 (W4u) | Reads in `user`: `referralclaims` (243, `user/user.service.ts:1087-1111`), `referralvisits` (244, `user/referral-view-forget.ts:65`), and `users` and `usermycashbacks` (256 and 257, `user/user.service.ts:2794-2883`). 257 only appends its audit row. Their writers are W7 (238–242, 245) |
| MyCashback linking routes 258–260 | W4 (W4u) | Their guard `MyCashbackLinkingClosedGuard` throws before the handler (`user/user.controller.ts:688, 705, 728`; `user/mycashback-linking-closed.guard.ts:7-10`), so the claim service's writes never run. Each public method calls `assertNewLinkingClosed()` first (`user/mycashback-claim.service.ts:205, 251, 309`). The writes come after it: `:225` and `:243` in `requestEmailClaim`, `:277` and `:294` in `verifyEmailClaim`, and `:176` in `linkAccounts`, which only `verifyEmailClaim` (`:285`) and `claimByPhoneToken` (`:348`) call. They write nothing and join `user`. W4 Gate-1 Q12 decides whether to port them as constants. |
| Catch-up dry run 166 (`GET /point/catchup-purchase-ggq`) | W6 | Read-only (`apply: false`, `point/point.controller.ts:284-286`) in `point` (W6). It reads `conversions` (W7) through the mirror. Its dry run fills the FX cache on a cold fetch (`point/tasksService.ts:343`, before the return at `point/purchase-ggq-catchup.ts:272`); its Worker port reads the snapshot and does not fill it |
| Daily check-in status 36 | W6 | A read in `daily-checkin` (W6, `packages/db/ddl/domains.json:43`). It reads `withdraw_fee_coupons` (W7) through the mirror (`daily-checkin/daily-checkin.service.ts:640` → `withdraw/daily-checkin-coupon-issuer.ts:398-415`) |
| `GET /admin/regions` 302 | stays-nest-until-W1 | `AdminController` has no module wave, so the screen rule places it: the regions screen serves `admin_regions` (W1). A proposed W1 addition; W1 waits for its re-scope. |
| Public banner reads 505–507 | W5 (W5e) | Reads in `offer`, which maps to `catalog` (`offer/offer.controller.ts:114-130`). The read rule keeps them in the module's wave. They read only W1 banner tables (`banners`, `specific_page_banners`, `all_brand_banners`), which flip earlier, so they are not cross-wave reads. |
| Top brands 305–306; market availability 76–77; banner admin 332–337 | W1 (unchanged) | Proposals recorded: top brands to W5, market availability to W7, banners to sub-scope W1b |
| `POST /play-integrity/challenge` 35 | W7 | Its nonce is consumed by the seven withdraw guards (`withdraw/withdraw.controller.ts:169,288,317,428,493,552,575`). It departs from `domains.json:60` and the program's W4 (`approved-program.md:321`); decision 13 |
| `GET /user/referrer/{code}` 237 | W4 | It reads `users` only; W4 drops only the money writers |
| User-contact OTP 550–552 | W7 | Under W4 Option B the `users` row flips once, in W7 |
| Commerce/Stripe 107–115; storefront 91–106 and 545–547 | W5 | One writer per table: `catalog_products` cannot be split |
| Involve postback 66 | W7 | It ingests conversions into `conversions` |
| `POST /involve/conversion-all` 74 | W5 | A read in `involve`: `involve/involve-reporting.service.ts:56-367` reads `users`, `feerates`, `conversions` and, through the FX helper (`involve/involve-reporting.service.ts:276, 300, 324, 344`), `fx_rate_snapshots` (W7). It writes no domain table; the FX fill is excepted (see Reads). It computes payouts with `checkWithdraw`'s stages (master plan P22), so W5 ports that arithmetic bit-exact ("Shared pieces") |
| Scaffold stubs 67, 68, 156, 310; `GET /tasks/update-offers/{id}` 601 | retire | Stubs return fixed strings. 601 duplicates `POST /admin/affiliate/sync-offers` (`affiliate-catalog-admin.service.ts:107`); `docs/railway-execution-runbook.md:152` still lists `/tasks/update-offers/:id` as the break-glass route, which changes before the retire. |
| `/tasks/*` conversion routes 602–606 and 608; `GET /point/save-points` 165; `POST /rewards/daily-checkin/claim` 38; referral programme save 197 | W7 | They write money-core tables: `conversions`, `referralpayouts`, `referralprogrammes` (197, `point/referral-programme.service.ts:672, 681`), or `withdraw_fee_coupons` (38, `daily-checkin/daily-checkin.service.ts:416` → `withdraw/daily-checkin-coupon-issuer.ts:339`). 602, 165 and 38 move from W6 for that reason (`tasks.service.ts:289-330`, `point/tasksService.ts:167,207`). |
| Referral programme reads 195, 196 and 200 | W6 | Reads in `point`: `getForApp` and `getForAdmin` only `findOne` on `referralprogrammes` and `feerates` (`point/referral-programme.service.ts:115-150, 401-435`). Op 200 (`point/quest-task-insights.controller.ts:89`) reads `referralprogrammes` only when `REFERRAL_V2_ENABLED` is `true` (`quest-task-engine/quest-referral-earnings.service.ts:123-127`) |
| `offers.extra_point` writers: `POST /offer` 510 (W5), `PATCH /point/admin-quest/{id}/tasks` 176 (W6) | W5 and W6, held to W7 | A money-group field, not a table (`domains.json` `splits`). Each keeps its module's wave and flips with W7's switch: `offer/offer.service.ts:1640, 1738`; `point/quest-admin.service.ts:760, 769`. W5's flip covers `offers` except `extra_point`. |
| Saved items 595–600 (`SavedController`) | W5 (W5a) | Added by #3443. `saved` maps to `catalog` in `domains.json`, as an unreviewed guess (`_guesses`). The writes touch only `saved_items` (`saved/saved-items.service.ts:162, 179`); the save and list paths read `involve_shops` only (`saved/saved-items.service.ts:75, 102`) |
| Deployment proof 502–503; `GET /`, `/robots.txt`, `/health`, `/health/ready` 0–3 | stays-nest-until-P10 | Nest's own attestation and probes |

## Buckets

| Bucket | Ops | Meaning |
|---|---|---|
| `retire` | Google Drive 7–13; 67, 68 (Involve stubs); 156 (`POST /point`); 310 (`POST /admin`); 601 | Deleted in the owning wave's S0, never ported |
| `stays-nest-until-W1` | 302 | Served by Nest until the founder's W1 re-scope adds `GET /admin/regions` to W1 |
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

`freeze-manifest.json` `lifecycle_hooks` lists 26 `onModuleInit` and `onApplicationBootstrap` hooks. Each one runs at Nest's boot, so it is gated before the fence of the wave that flips the table or DDL it writes or indexes: the table's own wave, or, for a table that `flip_overrides` moves to a later wave (`W3.md`, Scope), that later wave. A hook whose table never flips (`scheduler_heartbeats`, which `flip_overrides` keeps on Mongo until P10) needs no gate and leaves with Nest. A hook that touches no table follows its module (the module rule). The number is the hook's index in `lifecycle_hooks`.

| Wave | Hooks | Hooks (index) |
|---|---|---|
| W1 | 6 | `AdminScopeService` (2; seeds `admin_regions`), `AppChromeService` (3), `AuthProviderAvailabilityService` (4; no table), `CountriesService` (6), `LandingRailMarketIndexReporter` (12; writes `landingrailconfigs`, `offer/landing-rail-market-index.reporter.ts:40, 65`), `SpecificPageBannerMarketIndexReporter` (14; indexes `specific_page_banners`, a W1b reporter; `W1.md`, Jobs and other non-HTTP work) |
| W3 | 1 | `SpendImportService` (21; `createIndexes()` with no catch, `spend/spend-import.service.ts:66-68`) |
| W4 | 4 | `AdminNotificationService` (0; indexes `admin_notification_reads`, `admin/notifications/admin-notification.service.ts:178-185`), `AdminRoleService` (1), `RateLimitSharedModule` (5), `ProductAccessService` (19) |
| W5 | 5 | `InvolveTrackingLivenessService` (9; indexes `involve_tracking_liveness_runs`, `involve/involve-tracking-liveness.service.ts:144`), `InvolveService` (10, 11; the partner API token warm-up at `involve/involve.service.ts:660-662` runs on every stack), `OfferService` (13; drops the legacy `offer_id_1` index on `offers`, `offer/offer.service.ts:789-798`), `TrackingTapService` (22; the TTL index on `tracking_taps`, `tracking-tap/tracking-tap.service.ts:157-170`) |
| W6 | 4 | `DailyCheckinService` (7), `QuestMediaCleanupService` (16), `QuestMediaWriteService` (17), `QuestProvisionalScoreStartupGuard` (20) |
| W7 | 5 | `FxRateStoreService` (8), `ReferralProgrammeService` (18; writes `referralprogrammes`, `point/referral-programme.service.ts:369-373`), `PayoutShadowHistogramModule` (23), `SolanaRailStatusService` (24; writes data, makes an on-chain call and starts a `setInterval` timer, `withdraw/solana/solana-rail-status.service.ts:119-127`), `StablecoinWithdrawFeeSeed` (25; writes `feerates`, `withdraw/stablecoin-withdraw-fee.seed.ts:31-33`) |
| Nest until P10 | 1 | `SchedulerHeartbeatWriter` (15; writes `scheduler_heartbeats`, `ops-alert/scheduler-heartbeat.writer.ts:80-89`, which never flips: the writer stays on Nest until P10, so the hook needs no gate) |

Hooks 12 and 14 sit in the `offer` module but write or index W1 tables, so they gate in W1, as `W1.md` already plans (Jobs and other non-HTTP work). Hook 15 sits in the `ops-alert` module (engagement, W3) and writes `scheduler_heartbeats`, which never flips: every Nest process writes it until P10, so the hook needs no gate. Hook 18 sits in the `point` module (rewards, W6) but writes `referralprogrammes` (money core), so it gates in W7.

## Shared pieces

Each shared piece is built once, by the first wave that flips with it. Member auth is the one exception: W3 S1 builds it as code, and W2 flips op 140 on it once S1 is green.

| Piece | Built in | Used by |
|---|---|---|
| Admin auth pipeline; golden harness and authorization matrix | W1 | all |
| Flip enablers: driver fence, G6 fence, reverse specs, Route A DML grant, flip-time constraints; gateway owner routing and brakes | W1 | all |
| One audit outbox, relayed into Mongo `admin_activity_events` until W7 | W1 | W2, W3, W4, W5, W7 (W3 admin controllers append audit rows, `support-inbox/admin-support-inbox.controller.ts:166,195,230,291`) |
| Media library (Images and R2) | W2 | W1b, W3 (spend uploads, support images), W4, W5, W6/W7, W7 |
| Member auth (Firebase ID tokens, session read-model, terms guard) | W3 (S1, code only) | W2 (op 140, which flips only once W3 S1 is green), W4–W7 |
| RateLimiterDO (kernel, `approved-program.md:298`, not W3) | P2 kernel | W1 (582 and 587 carry `RateLimitGuard`), W3–W7 |
| Multipart parity (`app-open-popup-admin.controller.ts:99`, `floating-widget-admin.controller.ts:65`, `admin/admin.controller.ts:1317,1364,1412`) | W2 (built in S4; exit at S9) | W2 S9 (281, 588, 332, 334, 336); W3 (spend imports 128 and slip read 129, `spend/spend.controller.ts:263`, `:301-308`; S12); W4 (avatar 251, `user/user.controller.ts:532`); W5 (42, 321, 327, 510, 529, 538, 540; `policy/policy.controller.ts:113-117`, `brand/brand.controller.ts:61, 138, 186`); W6 (167, 168, 175); W7 (317). Op 167 takes multipart and JSON: it carries `FileFieldsInterceptor` (`point/point.controller.ts:288-294`), and the admin client sends JSON (`apps/admin/src/lib/api/client/conversions.ts:85-88`). |
| `gogocash-jobs` (scheduler Durable Object, `ops.job_runs`, Queues, Workflows), email and push, `gogocash-ingress` with hold, erasure orchestrator | W3 | W4–W7 |
| bcrypt parity, Access JWT for MCP, Google service-account token | W4 | W4 |
| Involve token Durable Object, conversion observer, stray-write detector | W5 | W5, W7 |
| Conversion payout arithmetic (`checkWithdraw`'s payout stages, bit-exact) | W5 (op 74) | W7 (balance engine) |
| Shadow schema, role and Worker; comparator | W6 | W6, W7 |
| Signer, nonce Durable Object, money SQL functions, postback hold | W7 | W7 |

Nest preparation, inert by default, comes first:
- the per-job cron gate and the platform-neutral heartbeat (P1 steps 2 and 4);
- ownership gates on the boot seeders (`AdminScopeService` and `AdminRoleService` fail Nest's boot under a fence today; `SpendImportService.onModuleInit` must be gated before the first fence; `W3.md`, Jobs and other non-HTTP work);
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
9. **Fail-closed freshness gates** on the mirrored data that Workers read: the admin and member auth data and the cross-wave reads of each wave (N = 5 s), and a Nest reverse-freshness gate after W4a. *Recommended: yes.*
10. **The flip planner grants Route A DML** in the ownership transaction. App roles reach codec columns only through SECURITY DEFINER functions. *Recommended: yes.*
11. **The placement rule for writers and reads** ("Read-only and writer ops that span waves"). It is this design's proposal; the founder has not adopted it. A writer moves to the latest wave among the tables it writes: 165, 602 and 38 move from W6 to W7. A read stays in its module's wave and reads later tables through the mirror, behind the freshness gate: 243, 244, 256, 257, 384, 487, 488 and 496 stay in W4; 74, 358, 360, 518 and the banner reads 505–507 in W5; 36, 166, 195, 196 and 200 in W6; 140, 410 and 419 in W2. The MyCashback linking routes 258–260 write nothing, so they stay in W4. The FX cache fill is excepted from the writer rule (see Reads). *Recommended: yes.* The alternative moves each read with the last wave it reads, which ties every read-only view of later data to that wave's flip and makes a read's place depend on its tables rather than its code.
12. **Top brands (305–306) and the offer-delete transaction.** The delete writes `topbrandconfigs` (W1) and `searchboostrules` (W5) in one transaction (`offer/offer.service.ts:1378, 1389`), so W1 and W5 cannot both own it. *Recommended: move 305–306 to W5; W1 keeps the banners and landing rails.*
13. **Commerce/Stripe (107–115) and Play Integrity (35).** Both depart from the program's wave table and from `domains.json`. Commerce follows the catalog module into W5; if the founder rejects it, `CommerceController` (107–112), `AdminCommerceController` (113–114) and `CommercePaymentsController` (115) move to W7 with a W5 drop and a W7 adopt (`catalog/catalog.controller.ts:247`, `:310`, `:351`). Play Integrity follows its module into W7. *Recommended: adopt both, as proposed.*
14. **W-3 credential renewal.** A1.19 revokes the preview credential after 30 days, but the waves need it for about two years. *Recommended: a renewal decision at each wave gate, recorded in a ledger entry.*

## Known limits of the drift test

- **Handler rules are hand-kept.** A handler that starts writing a later wave's table is not caught until a rule in `waves.spec.ts` names the call. The test does catch a route added, moved or re-mapped, a module re-mapped, a rule that matches nothing, a changed collection or split (`PINNED_TABLES`), a pending re-map adopted (`PROPOSED_MODULES`, `PROPOSED_COLLECTIONS`), and a handler rule on a module's controller whose `writes` tables do not put the op in the rule's wave. It does not check that the handlers write the tables a rule names. `CROSS_WAVE_READ_TABLES` checks each listed read against its module wave and each listed table's wave, not that the read touches the table it lists.
- **Cross-wave reads come from a static scan.** Reads never move, so the drift test does not need them; it pins only the reads that earlier drafts moved, or would have moved, by table (`MODULE_READS`). The "Cross-wave reads" lists in the wave documents come from a scan of every W1–W6 handler's service calls (seven levels deep, Mongoose models and `$lookup` stages; guard, admin-scope and product-access reads excluded) at 52cc58e08. A read the scan missed is added to its wave document when found; it does not move.
- **Sources outside this repository.** The wave plans (`wave-W<n>-plan.md`), the master plan (its P, C and J items), `w1-admin-api-plan.md` and `railway-workloads-plan.md` are not committed. Their line citations are the authors' references and cannot be checked here.

## Corrections to the source documents

Each correction is made in the owning wave's S0 documentation PR:
- **A1.18's worker row** ([A1.18](../approved-program.md#amendment-a118)): the worker leaves after W7, because 30 scheduled sites still run on Nest after W5 (27 in W7 and 3 until P10).
- **The wave table** ([approved program §6](../approved-program.md#waves)):
  - W1 "no foreign writers" is false for `topbrandconfigs`.
  - W2's cluster, transaction count and collections need updating.
  - W4's "identity group only" premise is false for registration, phone claim, MiniPay and profile writes.
  - W6 omits `daily-checkin`.
  - The program counts 553 ops; the manifest has 635.
- **Schedulers:** 50 sites, 3 timers and 14 Bangkok-pinned crons, not 41 and 5.
- **[tx-sites](../tx-sites.md):** the summary says 47 sites, but there are 52 rows (`:33-84`). Labels to correct: site 21 (`identity-legal-admin / W4`, but W1a-2 owns it, `W1.md`, Scope); sites 48–49 (`referral / W6`, `tx-sites.md:80-81`, but the program and `W7.md` (Tables and transaction clusters) place them in W7); site 51 (`money-core / W7`, but `sponsor` maps to `catalog`, `domains.json:68`, and W5 owns it, `W7.md`, Tables and transaction clusters); and the `feerates` collection. Site 7 is not on the list: sites 1–17 all carry `money-core / W7`, which `W6.md` (Tables and transaction clusters) follows.
- **`freeze-manifest.json` `get_writers`:** add `GET /customer-billing/gogopass`, `GET /user/rating` and `GET /go/{code}`.
- **Preview topology:** preview has no worker service. Preview jobs run in `gogocash-api-preview`, the cron owner at `scripts/railway-apply-secrets.sh:229-231`. The Telegram poller's location is UNVERIFIED: it starts only with a real `TELEGRAM_BOT_TOKEN` (`common/telegram-poller-gate.ts:22-31`), and the repo does not show whether preview sets one.
