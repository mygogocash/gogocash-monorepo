---
type: Runbook
title: v2 Home engagement surfaces
description: Operator notes for Flash Sale and the floating widget on v2 Home. Real values only, one live campaign or widget per market, and server flags as the runtime brake.
tags: [audience:internal, surfaces]
timestamp: 2026-09-27T00:00:00Z
---

# v2 Home engagement surfaces

Four surfaces appear only on v2 Home, on phone and tablet
(`shellVariant === "v2"`). Desktop and the legacy shell never show them. Full
plan:
[2026-09-27-v2-engagement](../../docs/superpowers/plans/2026-09-27-v2-engagement.md).
Visual rules are in [v2-design-system](./v2-design-system.md).

Each surface has two flags:

- **A client flag.** This is a build-time ceiling, pinned to `"0"` in every
  `eas.json` profile and both web Dockerfiles. Changing it needs a new bundle.
- **A server flag.** This is the runtime brake. It is read per request, and
  only the literal `1` turns it on.

The server flags are described in [kill-switches](../delivery/kill-switches.md).

| Surface | Client flag | Server flag | Admin |
| --- | --- | --- | --- |
| Daily Rewards card (`quest_promo` slot) | `EXPO_PUBLIC_ENABLE_DAILY_CHECKIN` | `DAILY_CHECKIN_ENABLED`, `DAILY_CHECKIN_COUPON_ENABLED` | none; only a superadmin can disable issued coupons. Policy: [daily-checkin](../rewards/daily-checkin.md) |
| More from GoGoCash feed | `EXPO_PUBLIC_ENABLE_HOME_V2_MORE_FEED` | `HOME_FEED_ENABLED` | none (server-composed) |
| Flash Sale bar and `/flash-sale` page | `EXPO_PUBLIC_ENABLE_FLASH_SALE` | `FLASH_SALE_ENABLED` | `/banner/flash-sale` |
| Floating widget | `EXPO_PUBLIC_ENABLE_FLOATING_WIDGET` | `FLOATING_WIDGET_ENABLED` | `/banner/floating-widget` |

Both admin pages need `banner:view` to read and `banner:manage` to write. There
are no new permission keys. Admin routes keep working while the server flag is
off, so preview can seed a campaign or widget before the flag flips.

## Flash Sale

**What it is.** An admin-curated, time-boxed showcase of existing coupons and
brands.

- **Real values only.** No invented prices, no "sold" counts, and no boosted
  cashback rates.
- Brand items carry no promo value.
- The "{n}% claimed" bar needs `claimedPct`, which v1 never sends.
- A GoGoCash-funded boosted rate is phase 2 and needs its own Gate 1 for the
  ledger and reconciliation.

**Where members see it**

- **Home bar.** A Gojek-style bar pinned above the v2 tab bar. It shows a
  lightning glyph, "Flash Sale", a countdown computed from the server clock,
  the campaign subtitle (or the fallback "Limited-time deals, today only"), and
  an arrow.
  - Tapping the bar opens `/flash-sale`.
  - × hides the bar for that campaign until the campaign ends. This is stored
    on the device, and a new campaign shows again.
  - The bar reports the room it takes through
    `onVisibilityChange(visible, overlayHeight)`. The height grows with larger
    text. The rule for the Home integration: while the bar shows, lift the
    Back-to-top pill and the floating widget by `overlayHeight + 8` and pad the
    scroll to match, so they never overlap the bar and the last row scrolls
    clear of it. `FLASH_BAR_HEIGHT` is only the plate's minimum height.
- **Page `/flash-sale`.** Public, no sign-in. It has a countdown hero and a
  two-column grid of up to 12 items. Each item opens `/shop/{brandId}`.
  - With the build flag off, the route redirects to `/coupons`.
  - When nothing is live, the page shows the honest empty state "No flash sale
    right now" with a link to `/coupons`.
- **Upcoming.** From 12 hours before the start, the bar shows "Flash Sale
  starts at {local time}". No items are exposed before the start.
- At 0 the app refetches once, then the bar collapses.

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

- Live items are re-checked on every uncached read:
  - coupons: public-coupon eligibility plus the parent offer's market
  - brands: active and selling in the country

  An item that fails is dropped without an error. If no item is eligible, the
  answer is `none`.
- Answers are cached for 30 seconds per market on each replica. An admin write
  clears only the cache on the replica that handled it, so other replicas can
  serve the old answer for up to 30 seconds.
- Upcoming campaigns are not item-checked. A campaign whose items are all
  ineligible shows "starts at", then collapses to nothing at the start.
- Known race: two overlapping saves at the same moment can both commit. Members
  still see one campaign, the one with the earliest `starts_at`.

**Operating**

- Before saving, check that each coupon is public, live and in-market.
- To end one campaign early, disable or delete it.
- To leave a market dark, give it no campaign.
- To stop Flash Sale everywhere, set `FLASH_SALE_ENABLED=0`.

## Floating widget

**What it is.** An admin-configured, animated bubble on v2 Home only.

- It never appears on other tabs, so it never covers money forms or primary
  buttons.
- It hides while a keyboard, the search overlay or a sheet is open.
- Members can drag it. It snaps to the nearest side edge, and its position is
  saved per device and per widget id.
- × hides it until the next Bangkok day.

**Admin rules** (`PUT /admin/floating-widget/:market`)

- **At most 3 widgets per market set.** Each save replaces the whole set, and
  saving an empty list clears the market.
- **One live widget per market.** The public read returns only the single
  enabled, in-window widget with the highest priority. The window includes the
  start and excludes the end. Priority runs from 0 to 100, and ties keep set
  order.
- The label is 1 to 40 characters and is also the accessibility label.
- **Images:**
  - A static PNG or still WebP is required. It goes through the image
    optimiser.
  - An animated GIF or WebP is optional, **at most 300 KB**, and is stored
    unchanged.
  - Both must be https URLs on the media origin: the `R2_PUBLIC_BASE_URL`
    origin, or `https://media.gogocash.co` as the fallback. Upload them through
    the page.
- **Motion presets:**
  - `none`
  - `bob`: moves up 7dp
  - `pulse`: scales to 1.08
  - `wiggle`: rotates ±8°, 3 times

  Loops pause when Home is unfocused or the app is in the background. Reduce
  Motion shows the static image with no loop. v1 has no Lottie.
- **Destination allowlist.** A destination is one of:
  - a closed in-app key from the banner-destination contract
    (`isBannerAppDestination`, for example `quest` or `shop:<id>`)
  - a credential-free https URL that passes the banner validator

  The link is checked on save, on read, and again on tap. An invalid link hides
  the widget instead of opening anything. External URLs have no host allowlist
  in v1. If one is wanted, add it in the contract (`isFloatingWidgetHttpsUrl`)
  so the app, admin and API change together.
- The schedule takes `startsAt` and `endsAt` with a `Z` or `±hh:mm` offset, and
  the start must be before the end.
- Saves write the admin activity `floating_widget.replaced`. Uploads write
  `floating_widget.media_uploaded`.
- Country admins can read and write only their assigned markets. Popup writes
  are stricter (HQ-only).

**Market fallback** (the same rule as the app-open popup)

- No country, or TH: the TH set.
- A CMS market (TH, VN, PH, LA, ID, MY, MM): only that market's own set, or
  nothing.
- A registered browse region without its own set, such as SG: the TH set.
- Anything else: nothing.

**Operating**

- The public read has no server cache, so a change shows on the app's next
  fetch.
- To pull one widget, disable it or save the set without it.
- To leave a market dark, save an empty set.
- To stop widgets everywhere, set `FLOATING_WIDGET_ENABLED=0`.

## More from GoGoCash feed

- `HOME_FEED_ENABLED` is global. There is no per-market switch.
- The server builds one snapshot per market per 5-minute bucket, on each
  replica.
- Items never carry tracking or destination URLs, or voucher codes.
- Brands are ordered by customer cashback, highest first. v1 has no editorial
  ordering.

## Preview and rollout

### Admin-managed appearance

Banner → Flash Sale and Banner → Floating widget retain their existing
permissions, market rules and publishing behavior: **Save publishes enabled
content**. Appearance controls and phone previews are local drafts until Save
is confirmed by the API. The preview can switch between light and dark without
changing the admin dashboard theme. Reset appearance is also a draft until Save.

- Flash Sale offers Current coral, GoGoCash green, Blue and Custom. Custom
  uses solid backgrounds and separate background, text and accent colors for
  light and dark mode. Colors must be opaque `#RRGGBB`; text/background
  contrast must be at least 4.5:1 and accent/background at least 3:1. Themes
  affect the Home bar and page header, not product cards or money figures.
- Widgets support 48, 64 or 80 dp, Circle, Rounded square or Original artwork,
  and four starting corners. Defaults remain 64 dp, circular, bottom-right.
  A customer's saved drag position wins over the starting corner and is
  clamped to the available space when the viewport or Flash Sale height changes.
- Both existing contracts carry optional nullable `appearance`. Omission on
  update preserves stored appearance (widgets match by stable `widgetId`);
  explicit `null` resets. No backfill is needed. Appearance changes do not
  change IDs or clear customer dismissal choices.
- Validation and presentation come from
  `packages/contracts/src/engagement-appearance.ts`. Invalid admin input is
  rejected; malformed appearance on a public read falls back to defaults.
- Home re-entry, foreground return and pull-to-refresh revalidate configuration
  without polling; Flash Sale still respects its 30-second cache. Expired
  widgets hide on the device clock even if the next request stalls, with long
  expiry deadlines re-armed locally. At large text sizes the bar stacks its
  title and countdown and reports its measured height to the widget bounds.

Release the API support before the admin and customer bundles. A client update
is needed once to understand appearance; later supported appearance edits do
not require another rebuild. Keep local validation separate from authorized
preview and production deployment.

1. Set the server flags to `1` on the preview API.
2. Turn the client flags on only in a dogfood EAS profile or a preview web
   build.
3. Seed one Flash Sale and one widget in preview admin.
4. Restart Metro without `CI=1` before collecting device evidence, because
   `CI=1` serves a stale bundle.
5. Production goes TH first. Rollback is a server flag set to `0`. Issued
   coupons and points stay.
