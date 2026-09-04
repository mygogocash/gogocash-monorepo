---
type: Flow
title: GoGoLink
description: Paste a merchant URL, match a live offer, mint a per-user tracking link, open the tracked deeplink.
tags: [audience:public, cashback, involve]
timestamp: 2026-07-28T00:00:00Z
---

# GoGoLink

Paste a merchant product/store URL → match it to a live catalog offer → mint a
per-user tracking link (`aff_sub=user_id:<id>`) → open the tracked deeplink so
the purchase attributes cashback to that user.

## 3-state rollout

Resolved in `apps/app/src/config/featureFlags.ts` via `resolveGoLinkMode()`:

| Env | Effect when set |
| --- | --- |
| `EXPO_PUBLIC_ENABLE_GOLINK=0` | `hidden` — tab and paste box removed; **wins over everything** |
| `EXPO_PUBLIC_GOLINK_COMING_SOON` unset / not `"0"` | `comingSoon` — visible, non-clickable (fail-**closed** default) |
| `EXPO_PUBLIC_GOLINK_COMING_SOON=0` | `enabled` — fully clickable / live flow |

**Launch requires** an explicit `EXPO_PUBLIC_GOLINK_COMING_SOON=0` on each
profile. Removing `ENABLE_GOLINK=0` alone only moves a profile from `hidden` to
`comingSoon`.

- Native: `apps/app/eas.json` beta + production pin `GOLINK_COMING_SOON=0`
- Web: Railway **build** variable on `app-web` (Dockerfile already declares the
  ARG) — rebuild required; `EXPO_PUBLIC_*` is inlined at export time

## Client match vs API preview

| Concern | Client (`golinkResolve.ts`) | API (`golink-preview.util.ts`) |
| --- | --- | --- |
| Purpose | Brand token → catalog offer | SSRF-safe Open Graph fetch |
| Match rule | Alias suffix / DNS-label + short TLD tail | Exact / `.${suffix}` against 61 host suffixes |
| IP hosts | Rejected | Rejected (`isIP`) |
| `konvy.com` | No alias — registrable-label fallback | Allowlisted |

Do **not** use `host.includes(needle)` — that over-matches
`shopee-scam.example.com`. Parity is locked by
`golink-host-alias-parity.test.ts` (lists stay in two apps because the API does
not runtime-load `@gogocash/contracts`).

## Live-flow requirements

Resolution is skipped unless `accountDataSource === "backend"`. Minting needs an
authenticated user. Cashback activation is fail-closed: the app never opens the
merchant's raw/shared `tracking_link` when a user-owned link cannot be proven.

Catalog fetch must **search by brand token** (`buildGoLinkCatalogQuery`), not
scrape `GET /offer?limit=100&page=1`. Staging TH has 121 country-filtered
offers; Shopee sits on page 2 of an unscoped page-1 scrape, which falsely
surfaces "This store isn't supported by GoGoLink yet."

### Client mint timeout (`affiliateDeeplink.ts`)

`POST /affiliate/tracking-link` can take tens of seconds when auth refresh +
provider latency stack (API `PROVIDER_TIMEOUT_MS` is 10s each). The Shop Now
overlay only covers ~2.5s. The client therefore caps the mint await at
`DEFAULT_MINT_TIMEOUT_MS` (**2500**) and returns `null` with a
`MintFallbackReason` (`timeout`, `missing_auth`, `rate_limited`, …).

Both Shop Detail and GoGoLink remain inside GoGoCash on mint `null`. Shop Detail
keeps its retry wall open; GoGoLink closes the result dialog and shows a retry
toast. The request includes the catalog `source`, and the API validates the
exact live `(source, offer_id, merchant_id)` tuple before dispatching through
the affiliate provider registry. Product-targeted URLs must also match an
authoritative merchant host. Accesstrade offers require an admin-reviewed
`merchant_domains` value because its campaign feed exposes a provider redirect,
not a trustworthy advertiser website.

Do not raise the client timeout without also covering the overlay / UX wait.
Lost attribution is measurable via the fallback reason — treat `timeout` /
`server_error` differently from `missing_auth`.

### Shopee Commission Xtra (Option A)

For Shopee TH product URLs that embed `i.{shopId}.{itemId}`,
`/product/{shopId}/{itemId}`, or `/{username}/{shopId}/{itemId}` (the shape
short links expand to), resolution also queries
`GET /explore/shops?shopId=<id>&country=Thailand`. A hit prefers that Involve
Xtra shop: boosted `cashbackRate`, pre-minted `trackingLink`, Shop Now via an
awaited `registerXtraClick` (no `/deeplink/generate` mint). That authenticated
endpoint writes the receipt and returns the exact server-decorated member link;
the client does not construct `aff_sub`. The merchant opens only after the
receipt write succeeds. Xtra rows without a
parent offer id are hidden because the API has no server-registerable catalog
identity for them.

Product URLs whose shop has no Xtra row resolve NO offer and render
`product_not_covered` (#1828): the parent Shopee campaign deeplink is proven
(build 0.7.0 (73)) to drop the member on the home feed, so falling back to it
would advertise a rate that never pays. Shop/home links still mint through the
parent campaign. A FAILED `/explore/shops` lookup is tracked apart from an
empty result: coverage UNKNOWN renders the retryable `coverage_check_failed`
state, never the non-retryable verdict copy.

**Temporary #2254 / GGC-332 Track A dogfood (CEO Gate 2):** empty-Xtra product
URLs for shop IDs `12700335` (primary) and `33910323` (optional historical) may
fall through to the parent Involve offer (`5031` / merchant `103877`) — the live
catalog rate, never an invented one. All other empty-Xtra Shopee products stay
fail-closed. KEEP or REVERT after Android PASS/FAIL on GH #2254. This is not
Option 2 (all empty-Xtra → parent CPS) and does not flip
`EXPO_PUBLIC_ENABLE_INVOLVE_XTRA_SHOPS`.

**Short links resolve before matching (#1410).** For redirect-only Shopee hosts
(`shp.ee`, `*.shp.ee`, `s.shopee.*`) the hook runs the preview redirect walk
FIRST and judges the expanded destination — Xtra lookup, coverage gate, and the
mint target all key on it. A walk that cannot resolve the link — including one
that answers with another redirect-only URL (the server returns the current url
on any 2xx, so an interstitial echoes the short link back) — fails closed as
`link_unresolved` (no offer, no rate). Pasted values are normalized to a
schemed URL first (`normalizeGoLinkUrl`): the paste validator accepts
scheme-less links, but every gate keys on `safeHttpUrl`. `openGoLinkTracked`
re-asserts the coverage gate at the click boundary, so a target that expands to
a Shopee TH product on a non-Xtra offer refuses with reason
`product_not_covered` instead of minting the parent campaign (accepted
limitation: the click-time refusal does not do an Xtra lookup, so a covered
shop reached via a non-short marketing redirect is refused rather than
upgraded — re-pasting the product URL surfaces the Xtra offer). The #2254
dogfood shop IDs above are the only click-boundary exception, and only when
the matched offer is parent Involve 5031/103877.

### GGC-331 — `s.shopee.co.th` paste is coverage, not expand

Verified 2026-09-04 against production `POST /golink/preview` and
`GET /explore/shops`.

On current production (before this dogfood), the modal **"Cashback isn't
available for this shop's products yet."** plus footer **"Link from
s.shopee.co.th"** is `product_not_covered`, not unmatched host and not
`link_unresolved`. With the #2254 temp allow, this sample shop reaches parent
mint; the footer still prefers the expanded host.

| Check | Result |
| --- | --- |
| Short-link expand | Works. `https://s.shopee.co.th/8KpFUUfV1s` → `https://shopee.co.th/opaanlp/12700335/43081183143?…` (HTTP 301 under the API User-Agent `GoGoCash-GoLinkPreview/1.0`; a browser UA often gets a 200 ULS interstitial instead). |
| Shopee TH catalog | Live. `Shopee` (offer 5031 / merchant 103877, 0.29%) and `Shopee TH (KOL) - CPS` (5030 / 103876, 18.13%). |
| Shop 12700335 Xtra | Empty. `GET /explore/shops?shopId=12700335&country=Thailand` returns `total: 0`. Production Xtra inventory otherwise has thousands of shops. |
| Parent product mint | Temporary #2254 / GGC-332 dogfood: `UNVERIFIED_PRODUCT_DEEPLINK_CAMPAIGNS` is empty so Android can prove product vs Home. KEEP empty after PASS; REVERT `involve:5031:103877` after FAIL. Client still fail-closes empty-Xtra products except shops `12700335` and `33910323`, which may mint parent 5031/103877. 5030 is KOL-only and not enrolled. Do not invent rates. |
| Footer host | Was the **pasted** host, even after a successful expand. That is why the screenshot read as an allowlist miss. The coverage modal now prefers `productPreview.resolvedUrl`. |

A canonical product URL for the same shop takes the same parent-mint dogfood
path for `12700335` / `33910323` only. Enabling
`EXPO_PUBLIC_ENABLE_INVOLVE_XTRA_SHOPS` does not save other empty shops; it
only restores Xtra mint for shops that actually have a row. Explore stays dark
on production EAS (`"0"`) until that flag is an explicit launch.

## Surfaces

- `/golink` redirects home unless fully `enabled` (`app/golink.tsx`)
- Home paste box + both bottom-nav copies — see
  [bottom-nav-duplication](../surfaces/bottom-nav-duplication.md)
- Homepage primary CTA is shop-pick, not this paste box — see
  [homepage-cta](./homepage-cta.md)

## Related

[first-shop](./first-shop.md) (Week A: mint after login; logged-out paste stays inert),
[offer](./offer.md), [commission-parsing](./commission-parsing.md),
[postback-pipeline](../ledger/postback-pipeline.md)
