# v2 Home engagement: Daily Rewards, More from GoGoCash, Flash Sale, Floating widget

Date: 2026-09-27. Worktree: `/Users/kunanonjarat/Developer/gogocash-v2-wt`. Branch: `codex/v2-engagement` (clean). Base: `a5e28339b`.
Status: **plan only**. No code, flags, data, or deployments have been changed.
Inputs: four read-only feature scouts. Their surprising claims were checked against the code at the base commit. Corrections made to scout claims are listed in the Appendix.

---

## TL;DR

- **What ships:** four v2-only Home surfaces, each behind a fail-closed client flag and a fail-closed server kill switch. With every flag off, the app behaves exactly as it does today.
  1. **Daily Rewards.** A Gojek-style 7-day check-in track that replaces the v2 Daily Bonus card. It pays GoGoQuest Points, at most 50 per Bangkok day. Completing Day 7 also issues one free-withdrawal (fee-waiver) coupon, bound to the member. The card's "Use" hands the code to the withdraw screen through a one-shot in-memory handoff and opens plain `/withdraw`, so the code never goes in a URL. Ads are an optional **boost** and never **gate** the check-in.
  2. **More from GoGoCash.** A two-column promotion feed at the bottom of Home. It loads 20 items per page from one new server-composed endpoint and stops at 60 items with a "See all promotions" link.
  3. **Flash Sale.** An admin-curated, time-boxed strip directly under the service grid. It shows a real countdown and real server values only, with no invented prices, "sold" counts, or boosted rates.
  4. **Floating widget.** An admin-configured, animated bubble on v2 Home. It can be dragged anywhere, snaps to the nearest side edge, and opens a closed in-app destination or an allow-listed https link.
- **Recommended path:** reuse the existing rails wherever possible. That means the fee-coupon and withdraw transaction, the rewarded-ads SSV mint, the points ledger idempotency, the app-open-popup per-market singleton pattern, and the banner-destination contract. No new vendor, no new native dependency, no Lottie. The whole change can ship over the air (OTA).
- **Main tradeoff:** the free-withdrawal coupon is the only cash-cost item. It needs owner decisions D5 to D8, a security review, and a separate kill switch (`DAILY_CHECKIN_COUPON_ENABLED`) before it turns on. Points stay non-withdrawable and are excluded from prize rank by construction.
- **Decision needed:** approve D1 to D12 below. Wave 0 contains only reversible, decision-independent work and can start now. The public API contracts in Wave 1 are Gate 1 and wait for approval.

---

## Owner decisions needed

Every one of these has a recommended default. Slices marked as blocked wait for the relevant decision. Everything else proceeds.

**Owner approval 2026-09-27** ("ok go with your daily rewards defaults"): **D1–D8 are approved as recommended**, with D1 set to the owner's schedule 5/10/15/20/25/35/50 (160 per cycle). For D8 the suggested alert thresholds are the defaults; `DAILY_CHECKIN_COUPON_ENABLED` stays off until the owner turns it on. The owner later narrowed D8 the same day to one alert: more than 50 coupons issued per Bangkok day, with no monthly THB threshold. **Flash Sale follows the owner's Gojek reference** (IMG_2203): a bar pinned above the tab bar that opens a Flash Sale page, not an inline slot (D10 updated below). **D9–D12 were approved as recommended the same day** (owner: "Approve all 4"). Two later owner calls the same day: **only superadmins may disable system-issued Daily Rewards coupons** (the admin UI hides the action from other roles; the incident runbook says a superadmin is needed), and **claiming Daily Rewards requires the latest Terms** (`current_required`; the public schedule preview stays open). The owner asked for maximum parallel development, so the 2–3-agent cap below is raised.

| # | Decision | Recommended default | Why | Blocks |
|---|---|---|---|---|
| D1 | Daily points schedule | **D1 5 · D2 10 · D3 15 · D4 20 · D5 25 · D6 35 · D7 50** (160 per cycle; owner-approved 2026-09-27). The values live in the server env `DAILY_CHECKIN_SCHEDULE` and are validated as exactly 7 integers in 1..50. | Every day stays at or under 50, and Day 7 is the peak, which pulls members toward completing the cycle. For scale, purchases pay 1 point per ฿1 of sale and social quest tasks pay 50. Changing a value needs no build. | S11 config only |
| D2 | Streak rule | **If a member misses a Bangkok day, the cycle resets to Day 1. After Day 7 the next claim starts a new cycle at Day 1. Points and coupons already earned are never taken back. No retroactive claims or streak-savers in v1.** | This is the simplest rule to explain and test. It matches the Shopee and SHEIN pattern and gives the strongest habit pull. A streak-saver (for example, watching an ad) can come later. | none (state machine in S00) |
| D3 | What counts as the daily action | **Opening the app and tapping Claim.** Server-authenticated, one claim per Bangkok day. Affiliate clicks, Shop Now, GoGoTrack mints and GoGoLink are **not** rewarded. | Paying for affiliate clicks is incentivised traffic, which breaks network terms and pollutes attribution (see the gogocash-activation skill). The Day-7 coupon only has value to members who hold real withdrawable cashback, so it already pulls them toward shopping. | none |
| D4 | Role of rewarded ads | **Boost, not gate.** After claiming, a member can watch one ad per day for `boost = min(base, 50 − base)` extra points: +5/+10/+15/+20/+25/+15/0, so day totals are 10/20/30/40/50/50/50 and never exceed 50. **Retire the standalone 5-a-day Daily Bonus in v2.** The legacy shell is unchanged. | Web has no ad SDK (`supportsRewardedAd:false`) and iOS ATT limits ads, so gating would lock out web, LINE and iOS members. The SSV mint is already the only trusted mint. The boost ships dark while `REWARDED_ADS_ENABLED` stays off. | S12, boost UI in A1 |
| D5 | Do check-in points count toward the monthly GoGoQuest prize rank? | **No, not in v1.** Rows use action `daily_checkin`, `conversion_id: 0`, and a non-quest key, which excludes them from all three leaderboard paths by construction. The rules sheet discloses this. The label stays "GoGoQuest Points". | Prize rank pays out withdrawable cash. Up to about 1,075 points a month from taps and ads would shift the prize distribution. Revisit after 30 days of claim data, for example through a capped `quest_task_v2` daily task. | S11 key/action |
| D6 | Free-withdrawal coupon terms | **One `waive` coupon per completed cycle. It is valid for 30 Bangkok days, with at most 1 unused at a time.** A Day 7 claimed while the member already holds an active coupon grants points only, and the card says so. **THB bank transfer only in v1**: in non-TH lanes Day 7 grants points only and the card explains why. A coupon restored after an admin reject keeps its expiry, extended to 7 days from the restore if less than that remains. It is not restored when the member already holds another active Daily Rewards coupon (`restore_skipped`). GoGoPass interplay is handled with rules-sheet copy only. | This bounds liability to one outstanding waiver per member. The USD manual/stablecoin lane does not apply coupons (withdraw.service.ts bank-transfer lane only). A coupon and a GoGoPass waiver cannot both apply to the same withdrawal. Either way the member pays no fee, so v1 needs copy, not new withdraw UX. | S10, S11 coupon branch, D3-admin |
| D7 | Who can receive the coupon | **A verified phone (`verified_phone_e164`, unique index `uniq_user_verified_phone_e164`) and no scheduled deletion.** Points stay open to every signed-in member who has accepted terms. | This blunts multi-account farming at the cheapest point in the flow. The card shows the reason a member is ineligible and links to the existing profile phone verification. | S11 |
| D8 | Cost ceiling before the coupon flag turns on | **Owner chose 2026-09-27: alert at more than 50 coupons issued per Bangkok day, with no monthly THB threshold.** Built as `DAILY_CHECKIN_COUPON_DAILY_ALERT` (default 50): the ops alert `ops.rewards.daily_checkin_coupon_budget` goes to `OPS_ALERT_EMAIL` and superadmins at most once per Bangkok day, carries counts only, and never blocks or fails a claim. (The suggestion was more than 50 coupons a day or more than 1,000 THB of redeemed waivers a month.) | The waiver cost is `FeeRate.fee_withdraw_thb` for each redemption. The live value is admin-configured and has not been verified (test fixtures use 20 to 30 THB). The natural cap is about 4.3 coupons per member per month. The production user base was about 800 accounts on 2026-08-16. | coupon flag only |
| D9 | Data source for More from GoGoCash | **New public `GET /offer/home-feed`, composed on the server** with an opaque cursor, market scoping, and a 5-minute snapshot. This is a public contract change, so it is Gate 1. | The alternative, composing on the client, inherits three problems: public `GET /offer` has no sort (offer.service.ts ~1063-1072), so pages repeat or skip rows; its payloads are heavy; and `public-coupons` has no market scoping, so VN and PH sessions would see Thai coupons. | S13 (A2 falls back to client-compose if rejected) |
| D10 | What a Flash Sale is | **An admin-curated, time-boxed showcase of existing coupons and brands, with real values and a real countdown.** The window is 1 to 48 hours, with up to 12 items and 1 live campaign per market. It shows as a **Gojek-style bar pinned above the v2 tab bar on Home** (lightning glyph, "Flash Sale" and a live countdown chip, a one-line promise, an arrow, and × to hide it for that campaign). The bar opens a **Flash Sale page at `/flash-sale`** that lists the items. A GoGoCash-funded boosted cashback rate is **phase 2** and needs its own Gate 1 for ledger and reconciliation. | No boosted-rate concept exists in the offer schema. Showing a rate we don't pay would be a false money promise. Because the bar is an overlay, not a composer module, it needs no new module id. A new id would force `isCompleteHomeLayout` into a lockstep admin and API deploy. | S14, A3, D1-admin |
| D11 | Floating widget scope and dismissal | **v2 Home only** (mobile and tablet, not desktop and not legacy). **One live widget per market.** Tapping **×** hides it until the next Bangkok day. Destinations are either a closed in-app key (the banner-destination contract, e.g. `quest`, `shop:<id>`) or an https URL checked by the same validator as banners. | This is Gojek's pattern. A global overlay would cover money forms (withdraw, method create) and primary CTAs. The closed keys mean a widget cannot be saved pointing somewhere the app cannot route. | S15, A4, D2-admin |
| D12 | Floating widget animation | **The admin uploads a required static PNG/WebP and optionally an animated WebP/GIF (at most 300 KB), then picks a motion preset: `none`, `bob`, `pulse` or `wiggle`.** The app uses Reanimated 4.6 plus expo-image (`autoplay` prop present). **No Lottie in v1.** | Lottie would be a new native dependency, which means an EAS rebuild and loses OTA. Reduce Motion falls back to the static image with no loop. Drag uses `PanResponder`, the pattern already used in `SortSheet.tsx` and `CategorySwitchSheet.tsx`, because react-native-gesture-handler is **not** installed. | A4, S15 |

Ops note, no decision needed: when Daily Rewards is enabled for TH, move `quest_promo` to directly after the service grid in the TH home composer. This is an admin action with no code change.

---

## v2 Home composition after integration (mobile/tablet, `shellVariant === "v2"`)

```
HomeV2Header (pinned) · greeting / hero / ads banner          (unchanged)
HomeServices                                                   (unchanged)
liveHomeModules (server order):
  top_brands → HomeV2TopBrandsRail                             (unchanged)
  categories → HomeV2PromotionsGrid                            (unchanged)
  landing_rails → PromoSection                                 (unchanged)
  quest_promo → HomeV2DailyRewardsCard  if isDailyCheckinEnabled() else <DailyBonusSection/>
HomeV2MoreFeed              NEW; after the module loop; null when flag off/empty
overlays (siblings of HomeScrollFrame inside phoneFrame):
  BackToTopPill (bottom-centre, after 3 viewports, only when feed on)
  HomeV2FlashSaleBar (pinned above the tab bar; null unless live/upcoming and not dismissed)
  HomeV2FloatingWidget (draggable, edge-snapped, clamped to overlay bounds)
```

**Bottom-inset rule.** One helper, owned by I-home: `overlayBottom = tabBarHeight + insets.bottom + 12 + (flashBarVisible ? overlayHeight + 8 : 0)`. `flashBarVisible` and `overlayHeight` are the two arguments of `HomeV2FlashSaleBar`'s `onVisibilityChange(visible, overlayHeight)`. `overlayHeight` is the room the docked bar takes above its `bottom`: the plate plus the room above it for the × badge. It is measured once the bar is laid out, grows with larger text, and before the first layout equals `flashSaleBarOverlayEstimate(fontScale)`. The bar reports `(false, 0)` when hidden or unmounted and calls again whenever the value changes. `FLASH_BAR_HEIGHT` is only the plate's minimum height, so never lift by it. The Flash Sale bar itself sits at `tabBarHeight + insets.bottom + 8`, and Home's scroll content gets bottom padding sized from the same `overlayHeight` while the bar shows, so it never hides the last row.

- BackToTopPill sits at `overlayBottom`, centred.
- The widget's y position is clamped to `[headerBottom + 22, screenH − overlayBottom − 64]`. The top gap is 22dp, not 8dp: the × badge's 44dp hit box is centred on the bubble's corner, so it reaches 22dp above the bubble and would otherwise sit under the pinned header, which takes its taps.
- The widget snaps to the left or right edge (16dp inset), so it never collides with the centred pill.
- Flash Sale is the pinned bar. The pill and the widget sit above it while it shows.

---

## Per-feature UX spec

All surfaces share these rules:

- Use v2 tokens (`v2Tokens.ts`) and primitives (`SurfaceCard`, `SectionHeaderV2`, `StatusChip`, `ShimmerBlock`, `SparkleField`, `useSessionEntrance`).
- Money figures use `inkStrong` and never colour. No "฿" on points. Every number comes from the server; nothing is invented.
- Touch targets are at least 44dp. Dark mode through `v2Surfaces`. Reduce Motion (`useReducedMotion`) removes loops, entrances, and sparkles.
- English is the `tc()` key. TH and VI overlays land in the same PR (I-i18n).

### 1. Daily Rewards (`HomeV2DailyRewardsCard`)

**Layout**

- A `SurfaceCard` with 16dp gutter.
- Header: "Daily Rewards" (17/700, `accessibilityRole="header"`) and a trailing (i) button with 44dp hit-slop. The (i) opens `DailyRewardsRulesSheet`, which covers:
  - the server schedule table
  - "Resets daily at {time}" (from `questDailyResetLocalMinutes`; this is 00:00 in TH/VN and 01:00 in PH/SG/MY)
  - the miss-a-day rule
  - "points aren't cash and can't be withdrawn"
  - "doesn't count toward monthly prize rankings"
  - coupon terms and expiry, and the GoGoPass note
  - that the ad boost is optional
- Track: 7 equal columns (about 37dp each at 320dp width). Each column has a 32–36dp token and a `+N` label (13/600) underneath. Token states:
  - claimed: filled disc with a check
  - today: highlighted outline box around the column (Gojek IMG_2203)
  - upcoming: muted disc
  - Day 7: a voucher glyph (not a coin), plus a `StatusChip` "Free withdrawal" when the coupon applies
  - At large text sizes the track wraps to 4 + 3.
- Bottom bar: a pill with text on the left and a primary button on the right.

**CTA by state**

| State | Text | Action |
|---|---|---|
| guest | "Sign in to start your streak" | "Sign in" → `/login` with callback (`Link asChild`, flat style) |
| unclaimed | — | "Claim today's +{points}" |
| claimed | "Come back tomorrow for +{next}" | Secondary "Watch a video for +{boost}" only if the ads flag is on, `supportsRewardedAd` is true, and `boost.available` |
| boost pending | "We're confirming your bonus" | Reuses the DailyBonus pending semantics |
| Day-7 coupon active | "Free withdrawal ready · Use by {date}" | "Use" → `handOffWithdrawCoupon(code)`, then `router.push` to plain `/withdraw`. The withdraw screen takes the code once on mount to prefill the coupon field. No `?coupon=` and no code in any URL |
| coupon ineligible | "Verify your phone to receive your free withdrawal" (or the lane or holding reason) | Link to `profileVerifyPhone` |
| coupon redeemed or expired | Quiet caption | — |

**Other states**

- loading: shimmer track and button, with no numbers
- error: inline "Couldn't load Daily Rewards" with Retry, and no toast loop
- offline: Claim disabled, "You're offline"
- server 404 `DAILY_CHECKIN_DISABLED`: the card unmounts and the slot collapses
- claim in flight: spinner, and retries reuse the same `Idempotency-Key`
- replay (`replayed:true`): treated as success, then refetch
- terms not accepted: the existing TermsAcceptance flow. Claiming needs the latest Terms, so stale Terms answer `428 TERMS_REACCEPTANCE_REQUIRED` and the card shows "Accept the latest Terms to claim"
- day rollover while the card is open: refetch on focus, on AppState `active`, and at `next_reset_at`

**Motion**

- `useSessionEntrance` runs once per session.
- A successful claim springs today's token to a check (`spring.bouncy`, reserved for good news), fires one `SparkleField` burst, and ticks the number in.
- Day 7 gets a slightly larger celebration, and the coupon row slides in.

**Accessibility**

- Each token has a label such as "Day 3, 15 points, claimed". Day 7 adds "plus one free withdrawal".
- The track is a list.
- After a claim, `announceForAccessibility("You got 15 points. Day 3 of 7.")`.
- Focus order: header → info → track → CTA.

### 2. More from GoGoCash (`HomeV2MoreFeed`)

**Layout**

- `SectionHeaderV2` "More from GoGoCash", with no action.
- Two equal columns. Each row is as tall as its taller card (Grab-style, not masonry). The gap is `v2Space.sm`.
- Card:
  - `v2Shape.card` radius, hairline border, `elevationCss('card')` in light mode only
  - a 1:1 `expo-image` (cover, `memory-disk`, `recyclingKey=id`, low priority). With no image it falls back to the brand catalog tint plus `BrandLogoTile`. Never a stock image.
  - bottom-left `PromoTag` built only from server numbers ("฿20 off", "10% off", "Code"). No tag when there is no value, and never 0%.
  - brand caption 13/600 muted
  - title 15/700, 2 lines
  - meta line 13 muted: "Min. spend ฿300 · Ends in 2 days", or "Cashback up to" plus `resolveListRate` in `inkStrong`
- The whole card is one `BrandDetailLink` → `/shop/{brandId}` with `sourceSection:'home_feed'`. Nothing opens a tracking URL.
- A reserved "Ad" chip renders only when `sponsored === true`, which v1 never sends.

**Paging**

- The Home `ScrollView` stays. I-home calls `feed.loadMore()` when `isNearScrollEnd(nativeEvent, 1.5 viewports)`, guarded against a request already in flight.
- Page size 20. `FEED_MAX_ITEMS = 60`, then the footer "You're all caught up" and a secondary button "See all promotions" → `/coupons`.
- Items are deduped against the ids already rendered in Promotions and Top Brands. A fully deduped page triggers at most 2 automatic hops.
- Cards are `React.memo`. Only page 1 gets the entrance animation (`useSessionEntrance('home:feed:{id}', index % 6, 'pop')`), and later pages fade in.
- Phase 2, only if low-end Android profiling shows jank: move Home onto a single FlashList.

**States**

- hidden: flag off, or page 1 is empty
- first load: 2 shimmer rows with `accessibilityRole="progressbar"`
- loading more: 2 shimmer cards
- page 1 error: inline "Couldn't load promotions" with Retry. It never blocks Home.
- page N error: footer "Couldn't load more" with Retry
- offline: footer "You're offline" with Retry
- pull-to-refresh and region change both reset to page 1
- A polite announcement, "More promotions loaded", follows each page append.

### 3. Flash Sale (`HomeV2FlashSaleBar` + `/flash-sale`)

Owner reference: the Gojek bar in IMG_2203 (2026-09-27).

**Bar (Home overlay, pinned above the v2 tab bar)**

- One row, at least 56dp tall, on a deals-tinted plate with a soft diagonal gradient, rounded top corners, and a shadow through `elevationCss`.
- Left: a lightning glyph. Then "Flash Sale" (17/800) with a countdown chip "01:22:18" (tabular numerals, white on the deals accent, meeting AA contrast), and a one-line promise from the campaign (`subtitle`, admin copy, max 60 characters) or the fallback "Limited-time deals, today only".
- Right: a round arrow button. An × in the top-right corner (a 44dp hit area) hides the bar **for that campaign id** until it ends. The dismissal is stored on the device with a safe storage wrapper.
- Tapping the bar or the arrow opens `/flash-sale`. Tapping × never opens the page.
- The countdown uses the server clock: `endsAt − (Date.now() + (serverNow − receivedAt))`. The visible text updates every second. The accessibility label ("Flash Sale, ends in 1 hour 22 minutes, opens deals") updates every minute.
- `upcoming` (at most 12 hours before start): "Flash Sale starts at {local time}", with no countdown pulse.
- At 0 it refetches once. If the server says `none`, the bar slides down and away (an instant fade under Reduce Motion).
- Loading, error and flag off render nothing. It is a non-critical promo, and errors are logged.
- Motion: a slide-up entrance once per session, and a gentle lightning shimmer every 8s while live (4 times per session at most). Both are off under Reduce Motion, and both pause when Home is unfocused.

**Page `/flash-sale`**

- A v2 header with a back button. A hero band with the title, the live countdown (the same model as the bar) and the promise.
- A 2-column grid of up to 12 item cards: a 1:1 image (the parent offer's `banner_mobile`, or the catalog tint plus logo), a `PromoTag` value, the brand name, and a 2-line title.
- An optional "{n}% claimed" bar appears only when the server sends `claimedPct`, which it sends only for finite-quantity coupons after the `quantity_used` writer is verified.
- Tap → `BrandDetailLink` `/shop/{brandId}` with `sourceSection:'flash_sale'`.
- `none` shows an honest empty state ("No flash sale right now") with a link to `/coupons`. There is no fake teaser.
- Error: retry. Offline: the cached last response, marked stale. Pull to refresh.
- Public route with no login required. Legacy and desktop open the same page in the legacy shell styling, or redirect to `/coupons` if the flag is off.

### 4. Floating widget (`HomeV2FloatingWidget`)

**Size and position**

- A 64dp bubble with a 48dp+ hit target, a soft shadow, and `accessibilityRole="link"`. Its label is the admin label.
- Default position: bottom-right, just above `overlayBottom`.

**Drag and tap**

- Drag uses `PanResponder` driving Reanimated shared values. While lifted the bubble scales to 1.06 and its shadow grows.
- On release it snaps with `withSpring` to the nearest side edge (16dp inset), and y is clamped to the overlay bounds that I-home passes as props.
- The position is saved per device, keyed by `widget_id` (AsyncStorage, same pattern as `onboarding/onboardingSeen.ts`, with try/catch and a default on failure).
- Tap vs drag: movement of 6dp or less counts as a tap. A tap resolves the destination through `resolveBannerAppDestinationPath` (app) or `safeHttpUrl` + `Linking.openURL` (external).

**Dismiss**

- A 20dp "×" badge with a 44dp hit area at the top-left corner, and the accessibility action "Dismiss".
- The dismissal is stored until the next Bangkok day key.

**Animation**

- The animated image uses `autoplay={!reduced && focused && appActive}`.
- The motion preset loops as transform-only Reanimated animations, with a rest delay between runs (the same rhythm as `CustomerLineOfficialFab`: rise 720ms, settle 720ms, rest 1400ms). Presets:
  - `bob`: translateY −7
  - `pulse`: scale 1.08
  - `wiggle`: ±8° rotate, 3 times
- A spring entrance plays once per session.
- The animation pauses when Home is unfocused or the app is backgrounded.
- Reduce Motion: static image, no loop, instant snap.

**Hidden when**

- desktop, the legacy shell, or the flag is off
- no active widget, or the widget was dismissed today
- a keyboard, search overlay or sheet is open. I-home passes `hidden`.

**Guardrail**

`floating-overlay-contract.test.ts` fails on any line matching `/floating.*refresh|refresh.*overlay|ReloadFab|PwaUpdate|updateAvailable/i` anywhere in `src/`. Avoid those words on one line in these files, for example write "refetch", not "refresh".

---

## Contracts

The API loads `@gogocash/contracts` at Node runtime (since #1823; `offer.service.ts:41-45` imports runtime values). New contract files use **explicit `.ts` internal specifiers**, so no API mirror or parity spec is needed. `packages/contracts` has no test runner, so contract tests live in consumer workspaces (see S00).

### API

The member is always taken from `req.user.sub` and never from the body or params.

| Route | Guards | Response / notes |
|---|---|---|
| `GET /rewards/daily-checkin` | `FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard` (30/min), `@TermsAccess('current_required')` (owner 2026-09-27: claiming needs the latest Terms; stale Terms answer `428 TERMS_REACCEPTANCE_REQUIRED`) | `{ day_key, timezone:'Asia/Bangkok', next_reset_at, daily_point_cap:50, schedule_version, cycle:{ current_day, claimed_today, streak_length, days:[{day, points, reward:'points'\|'points_and_withdraw_fee_waiver', state:'claimed'\|'today'\|'upcoming'}] }, boost:{available, points, claimed}\|null, coupon:{ status:'none'\|'active'\|'redeemed'\|'expired', code?, expires_at?, currency?, eligible, ineligible_reason?:'phone_unverified'\|'lane_unsupported'\|'deletion_scheduled'\|'already_holding' } }`. `404 {code:'DAILY_CHECKIN_DISABLED'}` when off. `503 {code:'DAILY_CHECKIN_MISCONFIGURED'}` on a bad schedule or TTL. |
| `GET /rewards/daily-checkin/schedule` | public, RateLimit | `{ days:[{day, points, reward}], daily_point_cap }` for the guest preview. 404 when off. |
| `POST /rewards/daily-checkin/claim` | same as GET, RateLimit 10/min/user, `Idempotency-Key` header required, body `{}` | `200 { ...status, granted:{points, cycle_day, streak_length, coupon_issued}, replayed }`. A second claim on the same day returns the original grant with `replayed:true` (200, not 409). |
| `POST /ads/rewarded/permit` `{placementId:'daily_checkin_boost'}` | existing guards | `403 DAILY_CHECKIN_BOOST_UNAVAILABLE` unless today is claimed and the boost is unclaimed. The permit snapshots `day_key` and `boost_points`. The SSV mint uses action `daily_checkin_boost` and key `ssv:{txn}`. |
| `GET /offer/home-feed?country=&cursor=&limit=` | public, RateLimitGuard | `limit` is 1..30 (default 20). `cursor` is base64url of at most 512 chars; malformed returns 400. Response `{ items: HomeFeedItem[], nextCursor, snapshotAt }`. `HomeFeedItem` is a union of `coupon`, `deal` (`offerId` required) and `brand` (raw `cashbackRate`). The server interleaves `[coupon, deal, coupon, deal, brand, brand]`, sorts each pool with an `_id` tiebreak, caches per `(country, 5-min bucket)`, and uses cursor `{v:1, snap, offset}`. Items **never** include `tracking_link`, `destination_url`, `competitor_rates`, or voucher code values. Image and logo URLs are allowed. Flag off returns `{items:[], nextCursor:null}`. |
| `GET /flash-sale/current?country=` | public, RateLimitGuard 60/min | `{ status:'none'\|'upcoming'\|'live', serverNow, campaign:null\|{ id, title, startsAt, endsAt, items?: FlashSaleItem[] } }`. Items are present only when live, and each is re-checked on read: coupons through `isPublicCouponEligible` plus parent-offer market scope, brands through `ACTIVE_OFFER_FILTER` plus country. Zero eligible items returns `none`. Cached in process for 30s per market. Flag off returns `{status:'none'}`. |
| `GET /floating-widget?country=` | public | `{ widget:null\|{ id, label, imageUrl, animatedImageUrl\|null, motion, link:{kind:'app', destination}\|{kind:'external', url}, endsAt } }`: the single active widget with the highest priority. Flag off returns `{widget:null}`. |
| `GET\|POST\|PUT\|DELETE /admin/flash-sales` | `AuthAdminGuard, RolesGuard`, `RequirePermission('banner:view'\|'banner:manage')` | Validation: ISO2 market (`parseIso2`), title of at most 40 characters, a window of 1 to 48 hours, 1 to 12 unique brand-linked refs, and no overlap with another enabled campaign in the same market. Every write adds an admin activity row. |
| `GET\|PUT /admin/floating-widget/:market`, `POST /admin/floating-widget/media` | same guards, `banner:*` | Replace-set of at most 3 widgets. Links are checked with `isBannerAppDestination` or the banner https validator. Images must be on the media host. Animated assets are at most 300 KB. No new permission keys. |

### Schema (expand-only; nothing removed or renamed)

- **NEW `daily_checkins`** `{ user_id, day_key, cycle_id, cycle_day 1..7, points, schedule_version, point_idempotency_key, coupon_id?, createdAt }`.
  - Indexes: unique `{user_id:1, day_key:1}` and `{user_id:1, createdAt:-1}`.
  - A new empty collection, so autoIndex stays on (same as `rewarded_ad_permits`).
  - Create the collection and its indexes at module init, because transactions must not be the first thing to create the collection.
- **`points`**: new action values only. `daily_checkin` rows use key `daily_checkin:{userId}:{dayKey}` and `conversion_id: 0`. Boost rows use `daily_checkin_boost` and `ssv:{txn}`.
- **`withdraw_fee_coupons`** gains optional fields:
  - `assigned_user_id`: indexed, sparse
  - `source`: `'daily_checkin'`; absent means admin-authored
  - `source_key`: unique partial where it is a string, value `daily_checkin:{userId}:{cycleId}`
  - Codes are `FREEWD-` plus 8 Crockford base32 characters (40 bits or more). No existing document has `source_key`, so the unique partial index cannot conflict. Attest it with `listIndexes` before enabling the coupon flag.
- **`rewarded_ad_permits`**:
  - The placement enum gains `daily_checkin_boost`.
  - Optional `boost_points`.
  - A new unique partial index `{user_id, day_key}` for consumed boost permits.
- **NEW `flash_sale_campaigns`** `{ market, title, starts_at, ends_at, enabled, items:[{kind:'coupon'|'offer', ref_id, position}], created_by, updated_by, timestamps }`, index `{market:1, enabled:1, starts_at:1, ends_at:1}`.
- **NEW `floating_widget_sets`**: the per-market singleton pattern from `app_open_popup_sets`. Fields: `{ key, market (unique sparse), widgets:[{ widget_id, enabled, priority, label, image_static_url, image_animated_url?, motion, link_kind, link, starts_at, ends_at }] }`.

### Flags (all default OFF)

**Server.** Every server flag is read per request and treats only the exact string `'1'` as on. All of them get rows in `knowledge/delivery/kill-switches.md`.

| Flag | Notes |
|---|---|
| `DAILY_CHECKIN_ENABLED` | |
| `DAILY_CHECKIN_COUPON_ENABLED` | The separate brake on the money-cost part |
| `DAILY_CHECKIN_SCHEDULE` | Invalid values return 503 |
| `DAILY_CHECKIN_COUPON_TTL_DAYS` | Default 30; invalid values return 503 |
| `DAILY_CHECKIN_COUPON_DAILY_ALERT` | D8 alert threshold, default 50 coupons per Bangkok day. Not a brake: invalid values fall back to 50 with a config warning |
| `HOME_FEED_ENABLED` | |
| `FLASH_SALE_ENABLED` | |
| `FLOATING_WIDGET_ENABLED` | |

**Client.** These are the build-time ceiling. `EXPO_PUBLIC_*` values are inlined at build time, so flipping one needs a new bundle; the server flags are the runtime brakes.

- `EXPO_PUBLIC_ENABLE_DAILY_CHECKIN`, `EXPO_PUBLIC_ENABLE_HOME_V2_MORE_FEED`, `EXPO_PUBLIC_ENABLE_FLASH_SALE`, `EXPO_PUBLIC_ENABLE_FLOATING_WIDGET`.
- Each uses a `=== "1"` resolver, which inverts the file's fail-open default (same pattern as `resolvePushNotificationsEnabled`).
- Each is pinned to `"0"` in every `apps/app/eas.json` profile, declared as `ARG …=0` plus `ENV` in both `Dockerfile.web.railway` and `Dockerfile.web.depot`, and listed in `.env.example`, `expo-public-enable-flags.test.ts`, and `docs/railway-env-matrix.md`.

**Per-market off switch:**

- Daily Rewards: hide `quest_promo` in the composer.
- Flash Sale and widget: leave the market without a campaign or widget.
- Feed: no per-market switch; `HOME_FEED_ENABLED` is global.

### Analytics (`@gogocash/analytics-schema`; enums and ints only; no URLs, codes or free text)

| Event | Side | Props | Status |
|---|---|---|---|
| `daily_reward_viewed` | client | `state:'guest'\|'unclaimed'\|'claimed'\|'cycle_complete', cycle_day` | new |
| `daily_reward_claim_tapped` / `daily_reward_boost_tapped` | client | `cycle_day` | new |
| `daily_reward_coupon_use_tapped` | client | — | new |
| `points_granted` | server | `reason:'daily_checkin'\|'daily_checkin_boost'`, `source:'daily_checkin'` | existing. Fixes the hard-coded `source:'conversion_approval'` (point.service.ts:438) through an optional parameter. |
| `streak_continued` / `streak_broken` | server | `streak_length, streak_type:'daily_checkin'` | existing (declared, no producer yet), planned → active |
| `withdraw_fee_coupon_issued` | server | `source:'daily_checkin', discount_mode:'waive'` | new |
| `home_rail_viewed` | client | `rail_id:'more_from_gogocash', rail_type:'feed', rail_position, item_count`, once per session | existing, no emitter yet |
| `home_feed_item_clicked` | client | `item_kind, position, page_index` | new |
| `home_feed_end_reached` | client | `items_seen, pages, reason:'exhausted'\|'cap'` | new |
| `flash_sale_viewed` / `flash_sale_item_clicked` | client | `campaign_id, status` / `campaign_id, item_kind, position` | new |
| `floating_widget_viewed` / `_clicked` / `_dismissed` | client | `widget_id` (+ `destination_kind:'app'\|'external'`) | new |
| `BRAND_DETAIL_SOURCE_SECTIONS` | — | add `'home_feed'`, `'flash_sale'` | expand-only |

Redemption stays on the existing `withdraw_requested` funnel. No per-impression events.

---

## Admin

- **Flash Sale:** `apps/admin/src/app/(admin)/(others-pages)/banner/flash-sale/page.tsx`.
  - Campaign list with status (scheduled, live or ended) filtered by market.
  - Editor: market, title, start and end in the **market timezone with an explicit label**, an item picker (coupon or brand search through the existing admin list endpoints), and a live preview.
  - Save errors show the server message. Per the gogocash-admin skill: no mock-mode silent saves and no generic toasts.
- **Floating widget:** `…/banner/floating-widget/page.tsx`.
  - A per-market set of up to 3 widgets.
  - Upload of a static image and an optional animated image.
  - Motion preset picker with an in-browser preview (CSS keyframes that match the presets).
  - Destination picker: a closed key dropdown plus a param field, or an https URL.
  - Schedule, priority, and an enabled toggle.
- **Withdraw-fee coupons:** the list hides `source='daily_checkin'` by default. An opt-in filter, "System-issued (Daily Rewards)", shows the assigned member, expiry, and redemption status. Bulk-disable of that filter is the fastest way to revoke issued coupons during an incident. Only a superadmin may enable or disable a system-issued Daily Rewards coupon (owner 2026-09-27). The API enforces this from the coupon's `source`, not its shape: any other role gets 403, and even a superadmin can change nothing on those rows except enabled/disabled. The admin UI hides the Enable, Disable and bulk-disable controls on system-issued rows from other roles and shows them a note that a superadmin must act.
- **Deferred to later:** a read-only Daily Rewards panel (schedule_version, claims today, coupons issued vs redeemed), and moving `DAILY_CHECKIN_SCHEDULE` from env into an audited admin document.

---

## Security and abuse

Security review is **required** before any Daily Rewards server flag turns on outside preview, because the change touches financial state (the fee waiver) and the points ledger. Treat the ledger work as R1 per `knowledge/rewards/task-engine.md`.

- **AuthZ.**
  - Every member route takes `req.user.sub` only. Guards run in the order `FirebaseAuthGuard → TermsAcceptanceGuard → RateLimitGuard`, as in `rewarded-ads.controller.ts`.
  - Admin routes use `AuthAdminGuard + RolesGuard + RequirePermission('banner:*')`.
- **Idempotency and concurrency.** The claim is one Mongo transaction that writes:
  - the `daily_checkins` row (unique `user_id + day_key`)
  - a Point row keyed `daily_checkin:{uid}:{day}`, checked with `assertSamePointLedgerEffect`
  - on Day 7, a coupon with a unique `source_key`

  Double taps, retries, and concurrent claims produce exactly one grant and at most one coupon. The client sends a stable `Idempotency-Key` for each `day_key`. The boost allows at most 1 consumed permit per user per day (unique partial index), and SSV stays the only mint.
- **Day authority.** Only the server decides the day, using `bangkokDayKey(now)` (UTC+7, no DST). The device clock and any client-sent dates or amounts are ignored. `next_reset_at` is the next `17:00Z`. Tests cover `16:59:59Z` and `17:00:00Z` landing on different days, plus month and year rollover.
- **Per-user limits.**
  - GET 30/min, claim 10/min, preview-fee gains `RateLimitGuard` (it has none today, see `withdraw.controller.ts` ~395)
  - 1 claim per day and 1 boost per day
  - at most 1 active coupon
  - at most 50 points per day, enforced on the server by the schedule validator plus the boost formula
- **Coupon as a bearer secret.**
  - The coupon is bound to `assigned_user_id` and checked in lookup, preview and create. Anyone else gets the same generic `"Coupon code not found."`, so ownership cannot be probed.
  - Codes carry at least 40 random bits.
  - The code is never logged and never sent in analytics, push payloads, or any URL. On web the router writes query params into `window.location`, and analytics attach the page URL to every event, so "Use" never builds `/withdraw?coupon=`. It stores the code in a one-shot in-memory handoff (`apps/app/src/withdraw/withdrawCouponHandoff.ts`: never persisted, cleared on the first read, expired after 60 seconds) and opens plain `/withdraw`, which takes the code once on mount.
- **Fee-waiver redemption ledger.** Redemption runs inside the existing serialized, Idempotency-Key-replayed withdraw transaction (`runSerializedWithdraw`, which guards `$inc quantity_used`, writes `withdraw_fee_coupon_redemptions` unique on `coupon_id + user_id + withdraw_id`, and writes an admin activity row).
  - An admin reject restores the coupon through the existing claim-by-delete path (`admin.service.ts`, `restore-withdraw-fee-coupon.ts`), which reopens the member's own coupon. Only a move to `rejected` from a non-rejected status restores, and only the transaction whose `findOneAndDelete` removes the redemption row may give back the unit.
    - A restored Daily Rewards coupon keeps its expiry, raised to the Bangkok end of day 7 days after the restore if it was earlier. Activity `withdraw.fee_coupon.restored` names it by `coupon_id` only, never the code.
    - **D6 exception.** If the member already holds another active Daily Rewards coupon (a newer one issued while this withdrawal was pending, because a reserved coupon does not count as held), the redemption row is still deleted but the coupon is not restored: it stays `quantity_used: 1` with no redemption row. The reject writes activity `withdraw.fee_coupon.restore_skipped` with `reason: 'already_holding'`, `coupon_id` and `held_coupon_id`. Reconciliation must expect these rows.
    - A disabled (revoked) coupon stays disabled after a restore. Admin-authored coupons are restored as before, with no expiry change.
  - Every issue writes a system-actor admin activity row. Reconciliation invariant: **coupons issued = completed eligible cycles**, and **redemptions ≤ issued**.
  - The coupon only waives a fee and never creates balance.
- **Device and account farming.**
  - Points are non-withdrawable (`checkWithdraw` never reads Point rows) and excluded from prize rank (D5).
  - The coupon requires a verified unique phone and no scheduled deletion, and it is only useful to members with real approved cashback at or above the withdraw minimum.
  - Residual risks, monitored rather than blocked in v1:
    - delete, wait for the 30-day purge, and re-register with the same phone
    - one bank `account_no` shared across several members. The withdraw-method identity is per `(user_id, account_no)` only.
  - Add a weekly reconciliation query later for an `account_no` that redeems `daily_checkin` coupons for more than one member.
  - Play Integrity already covers withdraw actions (Android only, default off) and does not fit a cross-platform check-in.
- **Public endpoints** (feed, Flash Sale, widget):
  - rate-limited, with bounded DTOs (country max 60, cursor max 512 base64url, limit clamped)
  - items are drawn only from active, brand-linked, market-scoped rows
  - no tracking or destination URLs
  - scheduled campaigns and widgets are not readable before their window opens
- **Widget link safety.** Destinations are validated when the admin saves them (closed keys or the banner https validator) and again at tap time (`resolveBannerAppDestinationPath` or `safeHttpUrl`). An invalid link hides the widget rather than opening anything.
- **Privacy (PDPA).** `daily_checkins` and member-assigned coupons are added to the account-deletion purge (`UserService.purgeDueAccountDeletions`, through an injected `DailyCheckinMemberDataService`, the same pattern as `PlayIntegrityMemberDataService`) and to the PDPA export (`pdpa-gather.service.ts`). Analytics carry no PII.

---

## Rollout and rollback

1. **Merge dark.** Every server and client flag is off. The flag-off render tests prove today's Home, with the legacy `DailyBonusSection` in the v2 `quest_promo` slot and no new sections or overlays.
2. **Preview.**
   - Set all server flags to `1` on the preview API.
   - Turn on the client flags only in a dogfood EAS profile or preview web build.
   - Seed one Flash Sale and one widget in preview admin.
   - Collect device evidence on Android and iOS. Restart Metro without `CI=1`, because `CI=1` serves a stale bundle.
3. **Security review** of S10, S11 and S12, and **index attestation** (`listIndexes`) on `withdraw_fee_coupons`, `rewarded_ad_permits` and `daily_checkins`.
4. **Production (TH first):**
   - Turn on `DAILY_CHECKIN_ENABLED=1` with `COUPON=0` and `HOME_FEED_ENABLED`, `FLASH_SALE_ENABLED`, `FLOATING_WIDGET_ENABLED`.
   - Ship the client flags by OTA. JS only, no native change; confirm with the gogocash-ota-vs-native skill.
   - After 7 or more days of points-only data **and** the D8 budget alert being live (`OPS_ALERT_EMAIL` set, `withdraw_fee_coupon_source_created_at` attested), turn on `DAILY_CHECKIN_COUPON_ENABLED=1`.
   - Turn on the boost only when `REWARDED_ADS_ENABLED` is launched.
5. **Signals.**
   - Success: `daily_reward_claim_tapped → points_granted(daily_checkin)` conversion, D7 streak completion rate, day-2 and day-7 return, `home_feed_item_clicked` CTR, `flash_sale_item_clicked` CTR, `floating_widget_clicked`.
   - Failure: 5xx or 503 on the new routes, `replayed` rate above 5% (a client retry loop), coupons issued above the D8 threshold, and redemptions that don't reconcile with issued coupons.
6. **Rollback.**
   - Set a server flag to `0`. It is read per request.
   - Effects: the Daily card unmounts (404), the feed returns `[]` and hides, Flash Sale returns `none` and hides, the widget returns `null` and hides.
   - Issued coupons remain ordinary fee coupons. Revoke them with the admin bulk-disable on the system-issued filter if needed; that needs a superadmin.
   - Points rows stay. The schema is expand-only, so no down-migration is needed.
   - Client flags are only a build-time ceiling and are not needed for rollback.

---

## Shared mount points (each owned by exactly one integrator slice)

| File | Owner | v1 change |
|---|---|---|
| `apps/app/src/screens/CustomerHomeScreen.tsx` | **I-home** | Four mounts, the `isNearScrollEnd` hook-in to `handleMobileScroll`, the overlay bounds, and BackToTopPill |
| `apps/app/src/account/usePublicCatalogPullToRefresh.ts` | **I-home** | Refetch `['home-feed']`, `['flash-sale']`, `['floating-widget']`, `['daily-checkin']` |
| `apps/app/app/_layout.tsx`, `apps/app/app/(tabs)/_layout.tsx` | **I-home** | **None in v1**, because the widget is Home-only (D11). I-home owns them if D11 changes to global. |
| `apps/app/src/navigation/routes.ts` | **I-home** | Add the public `flash-sale` → `/flash-sale` entry (the owner chose the Gojek bar and page). Every other destination already exists: `/withdraw`, `profileVerifyPhone`, `/shop/:id`, `/coupons`, `/login`. |
| `apps/app/src/messages/mobile-overlay.{en,th,vi}.json`, `apps/app/src/__tests__/i18n-screen-copy-coverage.test.ts` | **I-i18n** | Merge each UI slice's `i18n.pending.json` (`[{en, th, vi}]`), then delete the pending files |
| `apps/app/src/config/featureFlags.ts`, `apps/app/eas.json`, `apps/app/Dockerfile.web.{railway,depot}`, `apps/app/.env.example`, `apps/app/src/__tests__/expo-public-enable-flags.test.ts`, `docs/railway-env-matrix.md` | **S02** | Add the 4 fail-closed flags |
| `packages/contracts/src/index.ts` | **S00** | 4 export lines |
| `packages/analytics-schema/src/{index,metadata,project}.ts` | **S01** | All events for all 4 features |
| `apps/api/src/app.module.ts`, `apps/api/src/user/user.service.ts` (purge hook), `apps/api/src/pdpa/pdpa-gather.service.ts` | **I-api** | 3 module imports and the member-data wiring |
| `apps/api/src/offer/offer.service.ts` | **S03** | Extraction only. S13 and S14 import the extracted helper. |
| `apps/api/src/offer/offer.module.ts` | **S13** | Register the home-feed controller and service |
| `knowledge/delivery/kill-switches.md`, `knowledge/rewards/*` | **K1** | Server flag rows and the policy page |
| `apps/admin/src/layout/AppSidebarContent.tsx`, `apps/admin/src/lib/bannerAdminSurfaces.ts`, `apps/admin/src/lib/mockApiCore.ts` | **I-admin** | Nav entries and mock handlers that refuse silent saves |
| `packages/contracts/src/home-layout.ts`, `packages/contracts/src/app-chrome.ts` | — | **Do not touch.** A new module id would force a lockstep deploy. `app-chrome.ts` is being edited on `codex/in-app-chat`. |

**Cross-branch conflict watch.** `codex/in-app-chat` also edits `featureFlags.ts`, `routes.ts`, `analytics-schema/src/metadata.ts`, `kill-switches.md`, `eas.json` and both Dockerfiles. Keep this branch's edits as append-only blocks and rebase before the integrator wave. If that branch merges first, reuse its `useRefetchOnLiveResume` hook instead of A1's local resume hook.

---

## Sliced task list (disjoint ownership; maximum parallelism)

**How to run it**

- A wave is a dependency layer. Inside a wave, slices own disjoint files and can run in any order.
- The owner raised the parallelism cap (2026-09-27: "try to do parallel development as much as possible"). Slices in a wave run concurrently in one worktree because they own disjoint files; a slice whose files overlap a running wave gets an isolated worktree.
- Workflow agents run **targeted** tests only. The 180s watchdog kills full suites, so full suites run from the main thread in Wave 3.
- New `sc` worktrees need `npm ci` before push.

**Test commands**

- API: `npm run test -w gogocash-api -- --testPathPatterns=<pattern>` (gogocash-api-testing skill)
- App: `npm --prefix apps/app run test -- <path>` and `npm --prefix apps/app exec vitest run --config vitest.render.config.ts <path>` (gogocash-app-testing skill)
- Admin: `npm --prefix apps/admin run test -- <path>`
- Analytics: `npm --prefix packages/analytics-schema run test`
- Contracts: `npm --prefix packages/contracts run typecheck`

### Wave 0: foundations (no owner decision needed, except S10, which needs D6 and D7)

**S00 contracts**

- **Owns:**
  - `packages/contracts/src/{daily-checkin,home-feed,flash-sale,floating-widget}.ts`
  - `packages/contracts/src/index.ts` (export lines)
  - `apps/app/src/__tests__/engagement-contracts.test.ts`
- **Accept:**
  - `parseDailyCheckinSchedule(raw)` accepts exactly 7 integers in 1..50 and rejects everything else.
  - `nextCheckinState({lastDayKey,lastCycleDay}, todayKey)` returns: consecutive day → +1; same day → claimed no-op; gap → 1; after day 7 → 1.
  - `boostPointsFor(base, cap=50)` returns `min(base, cap−base)`, and 0 on day 7.
  - The home-feed cursor codec round-trips and rejects malformed input, input over 512 characters, and a wrong `v`.
  - `validateFlashSaleWindow`: 1 to 48 hours, 1 to 12 unique items.
  - `validateFloatingWidget`: motion enum, link via `isBannerAppDestination` or https, at most 3.
  - Feed and Flash Sale item types have no tracking or destination URL fields.
- **Tests:** vitest on each validator and the state machine, including month and year rollover keys, plus `packages/contracts` typecheck.
- **Depends:** —

**S01 analytics**

- **Owns:**
  - `packages/analytics-schema/src/{index,metadata,project}.ts`
  - `packages/analytics-schema/src/__tests__/schema-contract.test.ts`
  - new `…/__tests__/engagement-events.test.ts`
- **Accept:**
  - Every event in the Analytics table, with enum and int props only.
  - `streak_*` flips from planned to active and names its producer.
  - `points_granted.source` gains `daily_checkin`.
  - `BRAND_DETAIL_SOURCE_SECTIONS` gains `home_feed` and `flash_sale`.
- **Tests:** analytics-schema vitest.
- **Depends:** —

**S02 flags**

- **Owns:** the flag row in Shared mount points.
- **Accept:**
  - `isDailyCheckinEnabled`, `isHomeMoreFeedEnabled`, `isFlashSaleEnabled`, `isFloatingWidgetEnabled`, each with a pure `resolve…(value)` that uses `=== "1"`.
  - `"0"` in every eas.json profile.
  - `ARG` and `ENV` in both Dockerfiles, plus `.env.example` and matrix rows.
- **Tests:** `expo-public-enable-flags.test.ts` and a new resolver unit test in the same file.
- **Depends:** —

**S03 api-shared**

- **Owns:**
  - `apps/api/src/utils/bangkok-day.ts` (+spec)
  - `apps/api/src/ads/rewarded-ads-day.ts` (re-export only)
  - `apps/api/src/offer/public-coupon-eligibility.ts` (+spec)
  - `apps/api/src/offer/offer.service.ts` (the extraction of `isPublicCouponEligible`, `pickPublicCoupon`, `couponBangkokBoundary`, currently at ~604-660)
- **Accept:** behaviour is unchanged. The existing offer and public-coupons specs are green without edits.
- **Tests:** `--testPathPatterns='offer.service|public-coupon-eligibility|bangkok-day|rewarded-ads'`.
- **Depends:** —

**S10 api-coupon-ownership**

- **Owns:**
  - `apps/api/src/withdraw/schemas/withdraw-fee-coupon.schema.ts`
  - `apps/api/src/withdraw/resolve-withdraw-fee.ts`
  - `apps/api/src/withdraw/withdraw.service.ts` (only the coupon lookup, preview and create coupon queries)
  - `apps/api/src/withdraw/withdraw.controller.ts` (only the preview-fee RateLimit)
  - new `apps/api/src/withdraw/daily-checkin-coupon-issuer.ts`
  - `apps/api/src/admin/withdraw-fee-coupons/*` (source filter)
  - specs
- **Accept:**
  - Expand-only fields. Admin-authored coupons behave byte-identically.
  - An assigned coupon redeems only for its owner. Everyone else gets `"Coupon code not found."` from lookup, preview and create, and `coupon_not_owned` stays internal.
  - The issuer takes a session and creates a waive coupon with quantity 1, `usage_per_user` 1, lane currency, `applies_to:['bank_transfer']`, and `end_at` at the Bangkok end of day of issue + TTL. It is idempotent on `source_key`.
  - The issuer refuses when the member already holds an active coupon, returning `already_holding`.
  - Admin reject restores the owner's coupon, extended to 7 days from the restore if less remains (D6). When the member already holds another active Daily Rewards coupon, the reject skips the restore and writes `withdraw.fee_coupon.restore_skipped` (`reason: 'already_holding'`).
  - preview-fee is rate-limited.
  - The admin list hides `source='daily_checkin'` unless the filter is on.
- **Tests:** additions to `resolve-withdraw-fee.spec`, ownership cases in `withdraw.service.spec`, the admin reject restore spec, the admin list filter spec, and the issuer concurrency case.
- **Depends:** — (blocked on D6 and D7)

### Wave 1: features (parallel lanes; API contracts are Gate 1 and wait for D9 to D12)

**S11 api-daily-checkin**

- **Owns:**
  - `apps/api/src/daily-checkin/*`: module, controller, service, `daily-checkin-enabled.ts`, `schemas/daily-checkin.schema.ts`, `daily-checkin-member-data.service.ts`, specs
- **Accept:**
  - The routes and guards in the Contracts table.
  - The claim transaction writes the `daily_checkins` row, a session-aware Point insert (modelled on `adminCreatePoint` at `point.service.ts:567`, **not** `addPointsToUser`), and the Day-7 coupon through the S10 issuer, all in one session.
  - Double and concurrent claims produce exactly one ledger row and at most one coupon. A replay returns `replayed:true`.
  - The Bangkok boundary cases pass.
  - Flag unset → 404. Bad schedule or TTL → 503. `COUPON` off → points only, with the card data saying so.
  - Emits `points_granted`, `streak_*`, and `withdraw_fee_coupon_issued`.
  - Eligibility reasons match D7.
- **Tests:** service and controller specs (`--testPathPatterns=daily-checkin`), with mongodb-memory-server if the point specs already use it.
- **Depends:** S00, S01, S03, S10

**S13 api-home-feed**

- **Owns:**
  - `apps/api/src/offer/home-feed.{service,controller}.ts`
  - `apps/api/src/offer/dto/home-feed-query.dto.ts`
  - `apps/api/src/offer/offer.module.ts`
  - specs
- **Accept:**
  - Public and rate-limited, with the DTO bounds.
  - Pools are market-scoped (coupons through the parent offer's `countryEligibilityClause`), and deals without `offerId` are dropped.
  - Interleave pattern with stable `_id` tiebreaks. A cursor from an expired snapshot rebuilds and continues from its offset.
  - No forbidden fields; a test serialises a page and greps for them.
  - Flag off returns `[]`.
- **Tests:** `--testPathPatterns=home-feed`.
- **Depends:** S00, S03 (blocked on D9)

**S14 api-flash-sale**

- **Owns:**
  - `apps/api/src/flash-sale/*`: module, public and admin controllers, service, schema, dto, `flash-sale-enabled.ts`, specs
- **Accept:**
  - Public `current` returns `none`, `upcoming` or `live` using the server clock, and `serverNow` is always present.
  - Items are re-checked on read, and zero eligible items gives `none`.
  - Admin CRUD validation and overlap rejection, plus audit rows.
  - A campaign is not readable before `starts_at − 12h`.
  - 30s cache per market.
- **Tests:** `--testPathPatterns=flash-sale`.
- **Depends:** S00, S03 (blocked on D10)

**S15 api-floating-widget**

- **Owns:**
  - `apps/api/src/floating-widget/*`: module, public and admin controllers, service, schema, dto, validators, specs
  - `apps/api/src/media/media-folders.config.ts` (the `floating-widget` folder)
- **Accept:**
  - Per-market singleton replace-set of at most 3 widgets. Public returns the single active widget with the highest priority.
  - Link validation on write. Media host check. Animated upload of at most 300 KB.
  - Flag off returns `null`.
  - Unknown market falls back like the popup service does.
- **Tests:** `--testPathPatterns=floating-widget`.
- **Depends:** S00 (blocked on D11 and D12)

**A1 app-daily-rewards**

- **Owns:**
  - `apps/app/src/rewards/dailyCheckin/{dailyCheckinApi.ts, dailyCheckinModel.ts, useDailyCheckin.ts, useDailyCheckinResume.ts, dailyCheckinCopy.ts, i18n.pending.json}`
  - `apps/app/src/screens/home/{HomeV2DailyRewardsCard.tsx, DailyRewardsRulesSheet.tsx}`
  - `apps/app/src/__tests__/{daily-checkin-model.test.ts, home-v2-daily-rewards.render.test.tsx}`
- **Accept:**
  - A strict parser: an invalid payload throws, and no field is defaulted to a number.
  - One `Idempotency-Key` per `day_key`, and replay counts as success.
  - Refetch on focus, on AppState active, and at `next_reset_at`.
  - Every state in the UX spec renders, including the flag-off and 404 unmount.
  - Boost shows only when the ads flag, `supportsRewardedAd` and `boost.available` are all true.
  - "Use" hands the code off in memory (`handOffWithdrawCoupon`) and pushes plain `/withdraw`. The code appears in no URL and no analytics call.
  - Reduce Motion, per-token labels, the claim announcement, and 44dp targets.
- **Tests:** model vitest and a render test for each state.
- **Depends:** S00, S01, S02

**A2 app-more-feed**

- **Owns:**
  - `apps/app/src/screens/home/moreFeed/{homeFeedApi.ts, homeFeedModel.ts, useHomeFeed.ts, HomeV2MoreFeed.tsx, HomeFeedCard.tsx, moreFeedCopy.ts, i18n.pending.json}`
  - `apps/app/src/__tests__/{home-feed-model.test.ts, home-v2-more-feed.render.test.tsx}`
- **Accept:**
  - `useInfiniteQuery` keyed `['home-feed', apiUrl, region]`, following the `customerAccountResource.ts` pattern. Fixtures mode returns `[]`.
  - Exports `isNearScrollEnd(nativeEvent, viewports)` and an imperative `loadMore` handle.
  - Dedupe against the ids passed in, with at most 2 auto-hops.
  - Cap of 60, then the footer and "See all promotions" → `/coupons`.
  - Every state in the UX spec. Page 1 alone gets the entrance.
  - No tracking URLs are ever opened.
- **Tests:** model and render vitest.
- **Depends:** S00, S01, S02

**A3 app-flash-sale**

- **Owns:**
  - `apps/app/src/screens/home/flashSale/{flashSaleApi.ts, flashSaleModel.ts, useFlashSale.ts, HomeV2FlashSaleBar.tsx, FlashSaleCountdown.tsx, flashSaleDismissal.ts, flashSaleCopy.ts, i18n.pending.json}`
  - new `apps/app/src/screens/v2/flashSale/FlashSaleScreenV2.tsx` and new route `apps/app/app/flash-sale.tsx`
  - `apps/app/src/__tests__/{flash-sale-model.test.ts, home-v2-flash-sale.render.test.tsx, flash-sale-screen-v2.render.test.tsx}`
- **Accept:**
  - The countdown is computed from the server offset and is not affected by the device clock.
  - At 0 it refetches once, then collapses.
  - The `none`, `upcoming` and `live` states match the spec, on both the bar and the page.
  - × hides the bar for that campaign id only, and the choice survives a restart. A new campaign shows again.
  - The bar reports `onVisibilityChange(visible, overlayHeight)` so I-home can lift the overlays by `overlayHeight + 8` and pad the scroll to match. `FLASH_BAR_HEIGHT` is only the plate's minimum height, not the room the bar takes.
  - The claimed bar appears only when `claimedPct` is present.
  - The accessibility label updates each minute.
  - Cards open `/shop/{id}` with `flash_sale`.
  - The flag off makes `/flash-sale` redirect to `/coupons`.
  - `expo-route-files` and the route-registry parity tests list the new route. I-home adds the `routes.ts` entry.
- **Tests:** model vitest (fake timers, skewed device clock), a render test for each status of the bar and the page, and dismissal persistence.
- **Depends:** S00, S01, S02

**A4 app-floating-widget**

- **Owns:**
  - `apps/app/src/screens/home/floatingWidget/{floatingWidgetApi.ts, floatingWidgetModel.ts, useFloatingWidget.ts, HomeV2FloatingWidget.tsx, floatingWidgetCopy.ts, i18n.pending.json}`
  - `apps/app/src/__tests__/{floating-widget-model.test.ts, home-v2-floating-widget.render.test.tsx}`
- **Accept:**
  - Pure `snapToEdge` and `clampToBounds`. The persisted position is restored and clamped when the screen size changes.
  - Tap below the 6dp threshold, drag above it.
  - Destination resolution for app and external links, where an invalid link hides the widget.
  - Dismissal is stored per Bangkok day.
  - The motion presets are transform-only, pause when unfocused or backgrounded, and are disabled under Reduce Motion (static image, `autoplay` false).
  - The widget takes bounds and `hidden` as props.
  - `floating-overlay-contract.test.ts` still passes.
- **Tests:** model vitest, a render test (tap routes, dismiss hides, reduced motion shows the static image), and `floating-overlay-contract.test.ts`.
- **Depends:** S00, S01, S02

**D1 admin-flash-sale**

- **Owns:**
  - `apps/admin/src/app/(admin)/(others-pages)/banner/flash-sale/page.tsx`
  - `apps/admin/src/components/flash-sale/*`
  - `apps/admin/src/lib/flashSaleApi.ts` (+test)
- **Accept:**
  - List and editor as specified. Market-timezone labels.
  - Server validation errors are shown verbatim. No silent saves in mock mode.
- **Tests:** vitest for the component and API client.
- **Depends:** S00 (the S14 shape comes from the contract)

**D2 admin-floating-widget**

- **Owns:**
  - `…/banner/floating-widget/page.tsx`
  - `apps/admin/src/components/floating-widget/*`
  - `apps/admin/src/lib/floatingWidgetApi.ts` (+test)
- **Accept:** upload, preset preview, destination picker, schedule. Refuses more than 3 widgets or an invalid link before the request is sent.
- **Tests:** admin vitest.
- **Depends:** S00

**D3 admin-coupon-source-filter**

- **Owns:**
  - `apps/admin/src/components/coupon/WithdrawFeeCouponTable.tsx` (+test)
  - `apps/admin/src/app/(admin)/(others-pages)/coupon/withdraw-fee/page.tsx`
  - new `apps/admin/src/lib/withdrawFeeCouponSourceFilter.ts`
- **Accept:** system-issued coupons are hidden by default. The filter shows the member, expiry and redemption status, and supports bulk-disable. Disable and bulk-disable of system-issued Daily Rewards coupons show only to superadmins; other roles see those rows read-only with a note that a superadmin must disable them (owner 2026-09-27).
- **Tests:** admin vitest.
- **Depends:** S10

### Wave 2: integration (disjoint integrators; I-home and I-i18n can run in parallel)

**S12 api-ad-boost**

- **Owns:**
  - `apps/api/src/ads/{rewarded-ads.service.ts, rewarded-ads-enabled.ts, rewarded-ads.module.ts, schemas/rewarded-ad-permit.schema.ts, dto/create-rewarded-ad-permit.dto.ts}`
  - `apps/api/src/point/point.service.ts` (only an optional `analyticsSource` parameter on `addPointsToUser`)
- **Accept:**
  - A boost permit is issued only when today is claimed and the boost is unclaimed. SSV mints the snapshotted amount, and the day total stays at or under 50.
  - At most 1 consumed boost per day.
  - Legacy `daily_bonus` is unchanged. The `ad_reward` source label is fixed.
- **Tests:** `--testPathPatterns=rewarded-ads` (precondition, cap, replay, expired permit).
- **Depends:** S11 (blocked on D4)

**I-api**

- **Owns:**
  - `apps/api/src/app.module.ts`
  - `apps/api/src/user/user.service.ts` (purge hook only)
  - `apps/api/src/pdpa/pdpa-gather.service.ts`
- **Accept:**
  - DailyCheckin, FlashSale and FloatingWidget modules are imported.
  - Purge and export include `daily_checkins` and assigned coupons.
  - The API boots with all flags unset: no module-init failure, and every new public route returns its flag-off shape.
- **Tests:** `--testPathPatterns='app.module|pdpa-gather|user.service'` and a boot smoke.
- **Depends:** S10, S11, S13, S14, S15

**I-admin**

- **Owns:**
  - `apps/admin/src/layout/AppSidebarContent.tsx`
  - `apps/admin/src/lib/bannerAdminSurfaces.ts`
  - `apps/admin/src/lib/mockApiCore.ts`
- **Accept:**
  - Banner › Flash Sale and Banner › Floating widget appear under `banner:view`.
  - Mock mode returns an explicit "not available in mock mode" error on writes.
- **Tests:** admin sidebar and surface tests.
- **Depends:** D1, D2, D3

**I-i18n**

- **Owns:** the i18n row in Shared mount points.
- **Accept:**
  - Every `i18n.pending.json` string is merged into the en, th and vi overlays, and the pending files are deleted.
  - Coverage assertions are added for the four surfaces.
  - No English fallback in TH or VI.
- **Tests:** `i18n-screen-copy-coverage.test.ts` and the overlay parity test.
- **Depends:** A1, A2, A3, A4

**I-home**

- **Owns:** the Home rows in Shared mount points.
- **Accept:**
  - The composition matches the diagram.
  - With every flag off, v2 Home is byte-identical in behaviour: legacy `DailyBonusSection`, and no feed, strip or widget.
  - `isNearScrollEnd` drives `loadMore`.
  - The overlay bounds helper is passed to A4 and lifts above the Flash Sale bar by the bar's reported `overlayHeight + 8` while the bar shows (see the Bottom-inset rule). BackToTopPill shows after 3 viewports only when the feed is on.
  - The Flash Sale bar is mounted as an overlay above the tab bar, with matching scroll bottom padding. `routes.ts` gains the public `flash-sale` entry.
  - Pull-to-refresh refetches the four new keys.
  - Desktop and the legacy shell are untouched, and `floating-overlay-contract` stays green.
- **Tests:** new `apps/app/src/__tests__/home-v2-engagement.render.test.tsx` (flags off, each flag on, all on), `home-design-parity.test.ts`, `floating-overlay-contract.test.ts`.
- **Depends:** A1, A2, A3, A4

**K1 docs**

- **Owns:**
  - `knowledge/rewards/daily-checkin.md` (new)
  - `knowledge/rewards/index.md`
  - `knowledge/delivery/kill-switches.md`
  - `knowledge/surfaces/v2-home-engagement.md` (new)
- **Accept:**
  - The policy page covers: schedule authority, the Bangkok day, the streak rule, leaderboard exclusion, the coupon lifecycle and restore, and the reconciliation invariant.
  - Seven server flag rows.
  - Flash Sale and widget operator notes.
- **Tests:** `npm run knowledge:generate && npm run knowledge:check`.
- **Depends:** S11, S13, S14, S15

### Wave 3: verification (main thread, not workflow agents)

1. Full app suites: `npm --prefix apps/app run test`, `npm --prefix apps/app run test:render`, `npm --prefix apps/app run typecheck`.
2. Full API suite: `npm run test -w gogocash-api`.
3. Admin and analytics suites, `git diff --check`, and `npm run knowledge:check`.
4. `security-review` on S10, S11 and S12. A fresh-context `code-review` of the full diff. All Critical and High findings resolved.
5. Device evidence on Android and iOS against preview, with flags on in the dogfood build:
   - claim, replay, and the day-rollover edge
   - Day-7 coupon → in-memory handoff → plain `/withdraw` prefill, with no code in the URL
   - feed paging to the cap
   - Flash Sale countdown to zero
   - widget drag, snap, tap, dismiss, and Reduce Motion
   - dark mode, and text scale at 200%
6. Mobile web export and a Playwright smoke that runs with flags off, then flags on.

---

## Cost and risk

- **Cash cost.**
  - The only cash cost is fee waivers: `FeeRate.fee_withdraw_thb` × redemptions. The live value is unknown (fixtures use 20 to 30 THB).
  - The limits are at most 1 active coupon per member and about 4.3 cycles per month.
  - Worked example: 100 members completing every cycle and redeeming every coupon would cost 430 × 20–30 THB ≈ **8,600–12,900 THB a month**. Real redemption is bounded by members who hold at least the withdraw minimum, and is bounded again by D8.
  - Points cost nothing while they stay non-withdrawable and out of prize rank.
- **Revenue.** The ad boost adds at most 1 rewarded impression per active member per day. Retiring the 5-a-day placement lowers impression volume but keeps one clear cap.
- **Infrastructure.**
  - About 60 small indexed writes per active member per month (check-ins plus points), and about 4 coupon documents.
  - The feed snapshot is cached per country per 5 minutes. Flash Sale is cached for 30s.
  - No cron, vendor, or native dependency, and no new recurring cost.
- **Risks and mitigations.**
  - (a) Bearer-coupon leakage → ownership binding, generic errors, preview-fee rate limit.
  - (b) Farming → verified phone, non-withdrawable points, reconciliation query (residual risk accepted for v1).
  - (c) Feed memory and egress on low-end Android → the 60-item cap, low-priority images, and a FlashList migration only if profiling shows jank. It is unknown whether the image CDN can serve thumbnails.
  - (d) Flash Sale "claimed" bar accuracy → hidden until the `quantity_used` writer is verified.
  - (e) Merge conflicts with `codex/in-app-chat` → append-only blocks and a rebase before Wave 2.
  - (f) A pre-existing bug: `getMyPointSumEveryMonth` looks up `'conversion'` instead of `'conversions'` (point.service.ts ~4277). Check-in and ad points will show in the Quest "points by month" bars while never counting toward rank. This is out of scope here and should be filed separately.
  - (g) The client flags are build-time only. The runtime brake is always the server flag.

---

## Appendix: scout claims verified or corrected at `a5e28339b`

- **Verified.**
  - The v2 `quest_promo` slot renders the legacy `DailyBonusSection` (`CustomerHomeScreen.tsx` ~784).
  - `issuePermit` accepts only `daily_bonus`.
  - `bangkokDayKey` is UTC+7.
  - `addPointsToUser` hard-codes `source:'conversion_approval'` (:438).
  - `POST /withdraw/preview-fee` has no `RateLimitGuard`.
  - `verified_phone_e164` has a unique index.
  - `HOME_LAYOUT_MODULE_IDS` is a closed set of 5.
  - `isPublicCouponEligible` is module-private in `offer.service.ts` (~604).
  - `@shopify/flash-list` 2.3.2, `expo-image` ~58.0.2 (with the `autoplay` prop), and Reanimated 4.6.0 are installed.
- **Corrected.**
  - v2 Home components live in `apps/app/src/screens/home/HomeV2*.tsx`. No `screens/v2/home/` directory exists, so the scout's proposed paths were moved.
  - analytics-schema has no `__typetests__/payloads.ts`. Contract coverage lives in `src/__tests__/schema-contract.test.ts`.
  - `packages/contracts` has no test runner, so contract tests live in consumer workspaces.
  - react-native-gesture-handler and Lottie are **not** installed, so drag uses `PanResponder`.
  - The API now imports `@gogocash/contracts` at runtime, so new contracts need no mirror.
  - Feed item types may carry image and logo URLs. Only tracking and destination URLs are banned.
