---
type: Runbook
title: v2 Home engagement surfaces
description: Operator notes for the design-mix Home engagement cards (Daily Rewards, More feed, Flash Sale, floating widget). Real values only, one live campaign or widget per market, and server flags as the runtime brake.
tags: [audience:internal, surfaces]
timestamp: 2026-10-18T00:00:00Z
---

# v2 Home engagement surfaces

Four cards from the gogocash-v2 Home appear on the design-mix Home, ported in
the design-mix stack (home group: the app side; engagement group: the API and
admin). Every one of them needs three switches. The design-mix piece is on by
default; the client and server flags ship off:

- **The design-mix piece**, in `EXPO_PUBLIC_DESIGN_MIX`: `homeDailyRewards`,
  `homeMoreFeed`, `homeFlashSale`, `homeFloatingWidget`. On unless the lane
  sets `none` (since 2026-10-23, see
  [design-mix-default](../delivery/design-mix-default.md)).
- **A client flag.** A build-time ceiling, pinned to `"0"` on every lane.
  Changing it needs a new bundle.
- **A server flag.** The runtime brake. It is read per request, and only the
  literal `1` turns it on. Each one is described in
  [kill-switches](../delivery/kill-switches.md).

| Surface | Client flag | Server flag | Admin |
| --- | --- | --- | --- |
| Daily Rewards card | `EXPO_PUBLIC_ENABLE_DAILY_CHECKIN` | `DAILY_CHECKIN_ENABLED` (+ `DAILY_CHECKIN_SCHEDULE`) | none |
| More from GoGoCash feed | `EXPO_PUBLIC_ENABLE_HOME_V2_MORE_FEED` | `HOME_FEED_ENABLED` | none (server-composed) |
| Flash Sale bar | `EXPO_PUBLIC_ENABLE_FLASH_SALE` | `FLASH_SALE_ENABLED` | `/banner/flash-sale` |
| Floating widget | `EXPO_PUBLIC_ENABLE_FLOATING_WIDGET` | `FLOATING_WIDGET_ENABLED` | `/banner/floating-widget` |

Both admin pages need `banner:view` to read and `banner:manage` to write. There
are no new permission keys. Admin routes keep working while the server flag is
off, so a campaign or widget can be seeded before the flag flips.

## Daily Rewards

- One claim per member per Asia/Bangkok day (UTC+7, no DST), decided by the
  server clock. The cycle day follows the D2 streak rule in
  `@gogocash/contracts` (`nextCheckinState`): a missed day restarts at Day 1.
- Each claim writes, in one transaction, one `daily_checkins` row (unique
  `user_id + day_key`) and one `points` row: `action: daily_checkin`,
  `conversion_id: 0`, `idempotency_key: daily_checkin:{userId}:{dayKey}`.
  Double taps, retries and concurrent claims grant once; the rest answer
  `200` with `replayed: true`.
- Points per day come from `DAILY_CHECKIN_SCHEDULE` (7 integers, 1 to 50).
  The daily cap is 50. Rows with `conversion_id: 0` never join a GoGoQuest
  prize rank.
- Status and claim need the member's latest Terms (`current_required`, 428
  otherwise). The guest schedule preview is public.
- **Not ported from v2:** the Day-7 free-withdrawal coupon (it issues
  withdraw-fee coupons) and the rewarded-ad boost (it changes the rewarded-ads
  mint). Day 7 pays points only; status always reports `boost: null` and
  `coupon: { status: 'none', eligible: false }`, which is how the card knows
  both are off.
- PDPA: the export carries the member's check-ins; account erasure deletes
  them (`DailyCheckinDataModule`).

## Flash Sale

**What it is.** An admin-curated, time-boxed showcase of existing coupons and
brands.

- **Real values only.** No invented prices, no "sold" counts, and no boosted
  cashback rates. Brand items carry no promo value.

**Admin rules.** The server validates these, and the page shows its 400 and
409 messages verbatim.

- The market is an ISO-2 code. The title is at most 40 characters, and the
  optional subtitle at most 60.
- The window is 1 to 48 hours, both bounds included. Times are entered with an
  explicit market-timezone offset; a bare local time is a 400.
- A campaign has 1 to 12 unique items. Each item is a coupon `_id` or an offer
  (brand) `_id`. A coupon's parent offer must sell in the chosen market.
- **One live campaign per market.** An enabled campaign that overlaps another
  enabled campaign in the same market gets a 409 that names the other one.
- Every write adds an admin activity row.

**Serving (`GET /flash-sale/current?country=`, 60 requests per minute)**

- Nothing is readable earlier than 12 hours before the start, and an upcoming
  campaign exposes no items.
- Live items are re-checked on every uncached read (coupons: public-coupon
  eligibility plus the parent offer's market; brands: active and selling in
  the country). An item that fails is dropped; if none is eligible, the answer
  is `none`.
- Answers are cached for 30 seconds per market on each replica. An admin write
  clears only the cache on the replica that handled it.

**Operating:** to end one campaign early, disable or delete it. To stop Flash
Sale everywhere, set `FLASH_SALE_ENABLED=0`.

## Floating widget

**Admin rules** (`PUT /admin/floating-widget/:market`)

- **At most 3 widgets per market set.** Each save replaces the whole set, and
  saving an empty list clears the market.
- **One live widget per market:** the enabled, in-window widget with the
  highest priority (0 to 100). The window includes the start and excludes the
  end.
- The label is 1 to 40 characters and is also the accessibility label.
- **Images:** a static PNG or still WebP is required and goes through the image
  optimiser. An animated GIF or WebP is optional, **at most 300 KB**, and is
  stored unchanged. Both must be https URLs on the media origin
  (`R2_PUBLIC_BASE_URL`, or `https://media.gogocash.co`); upload them through
  the page.
- **Destination allowlist:** a closed in-app key from the banner-destination
  contract, or a credential-free https URL that passes the banner validator.
  The link is checked on save, on read, and again on tap.
- Country admins can read and write only their assigned markets.

**Market fallback** (the app-open popup rule): no country or TH reads the TH
set; a CMS market reads only its own set; a registered browse region without a
set reads the TH set; anything else reads nothing.

**Operating:** the public read has no server cache. To pull one widget, disable
it or save the set without it. To stop widgets everywhere, set
`FLOATING_WIDGET_ENABLED=0`.

## More from GoGoCash feed

- `HOME_FEED_ENABLED` is global. There is no per-market switch.
- The server builds one snapshot per market per 5-minute bucket, on each
  replica.
- Items never carry tracking or destination URLs, or voucher codes
  (`findForbiddenEngagementFields` in `@gogocash/contracts` is the test).

## Rollout

1. Set the server flags to `1` on the preview API (Daily Rewards also needs
   `DAILY_CHECKIN_SCHEDULE`).
2. Turn the design-mix pieces and client flags on only in a preview build.
3. Seed one Flash Sale and one widget in preview admin.
4. Production goes TH first. Rollback is a server flag set to `0`; points
   already granted stay.
