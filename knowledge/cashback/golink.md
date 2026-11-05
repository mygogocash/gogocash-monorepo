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

A preview walk that redirected and then got a non-2xx at the destination still
returns `resolvedUrl` (Open Graph fields null), so the client judges the real
destination instead of failing as `link_unresolved` (#2587). A non-2xx on the
first request, with no redirect, still returns all-null.

## Funnel measure (#2587 slice 0)

Every settled paste emits one `golink_paste_resolved` event: `status`
(`matched`, `unmatched`, `product_not_covered`, `coverage_check_failed`,
`link_unresolved`, `invalid_url` for a paste rejected before resolution, or
`sign_in_required` for a guest's valid paste stopped at the sign-in gate),
`brand_token`, `unmatched_reason` (`no_brand_token`, `no_catalog_match`,
`resolution_error`), `is_xtra` and `was_short_link`. No URL rides on it. The
emit is best-effort and cannot change the resolution.

## Server resolver (#2587 slice 1)

`POST /golink/preview` with `{ url, resolve: true, country? }` adds a
`decision` to the usual Open Graph fields. Without `resolve` the response is
unchanged. It is the same route, so the same 30/min per-IP limit applies.

| Field | Meaning |
| --- | --- |
| `status` | `matched`, `unmatched`, `product_not_covered`, `coverage_check_failed`, `link_unresolved`, `invalid_url` |
| `reason` | `merchant_domain_match`, `catalog_match`, `xtra_shop_match`, `no_brand_token`, `no_catalog_match`, `no_xtra_coverage`, `xtra_lookup_failed`, `short_link_unresolved`, `shopee_food_not_supported`, `invalid_url` |
| `brand_token`, `was_short_link` | Which token was matched, and whether the paste was a redirect-only short link. |
| `offer` | Uses the app's `GoLinkOfferLike` field names. It is non-null only when `status` is `matched`. Xtra offers carry `isXtra` and `xtraShopId`, never `tracking_link` (#3130): `POST /involve/xtra-click` loads the shop link from the row and adds the member tag. |

The decision carries no link at all: no raw partner link from any stored field
(#3130), and not the judged URL either (the walk's `resolvedUrl` already rides
on the preview fields beside it). It holds only what the app needs to start a
tracked activation through the existing member-tagged flows: the signed-in
mint for a catalog offer, or `POST /involve/xtra-click` for an Xtra shop. The
Xtra coverage check reads the shop row through the internal
`ExploreService.findShopCoverage`, because the public `/explore/shops`
projection carries no `trackingLink`.

`decision: null` means the resolver failed (for example, a catalog outage).
The server makes the same decisions the client does:

- It matches catalog offers with the shared matcher in
  `golink-offer-match.ts`, which Compare also uses.
- An allow-listed host takes its brand token from the preview allowlist. Any
  other host falls back to its registrable label, so `oppo.com` and
  `central.co.th` can match.
- Short links are expanded by the same SSRF-bounded walk. The server makes no
  new outbound fetch.
- A Shopee TH product is covered only by an Xtra row. It never falls back to
  the parent campaign.
- A ShopeeFood link settles as `unmatched` with `shopee_food_not_supported`
  (#4951). It is an `spf.shopee.co.th` link, or, on a Shopee host, a
  `/now-food` page or a link tagged `utm_medium=affiliate_food` (the
  `mmp.shopee.co.th/mmp/v1/uls_click` hop an spf link redirects to, #2615).
  A pasted one is refused before any catalog read. For a short link the
  brand-token lookup has already started, so the refusal comes before the
  merchant-domain and Xtra reads. The preview walk stops at the first
  ShopeeFood hop without requesting it and reports that hop as `resolvedUrl`,
  because the real spf link redirects on through allow-listed Shopee hosts.
  ShopeeFood is a separate affiliate programme, so a Shopee marketplace link
  cannot track its orders. Nothing is minted. The client fallback refuses the
  same links with the same reason. With the server resolver on, the app also
  turns a server `matched` on a ShopeeFood paste or destination into the
  refusal, so an API rollback cannot mint one. `golink_paste_resolved`
  carries no `unmatched_reason` for it on either path.

One thing is new: an admin-reviewed `merchant_domains` entry on the judged host
wins over the name guess. If two offers claim the same host, neither wins.

**Untrusted input.** The pasted link is member input, so:

- The route refuses a `url` longer than 2048 characters, one with credentials
  (`user:pass@`), or one that is not an http(s) URL (400). `country` must be
  two letters, and unknown body fields are refused.
- The resolver settles an IP host, an undotted host, credentials, an explicit
  port or an oversized value as `invalid_url` before any catalog read.
- Only the preview walk fetches, and only allow-listed marketplace hosts
  (https, no credentials, no port, every DNS answer public, every redirect
  re-validated, at most 5 redirects, 5 s, 512 KiB). A host the resolver judges
  by name alone (`oppo.com`) is never fetched.
- Failures log the host only, never the path or query string.
- The route keeps its 30/min per-IP rate limit.

No Shopee shop gets the #2254 / GGC-332 parent-mint exception. Its allow-list
(`GOGOLINK_PARENT_PRODUCT_MINT_DOGFOOD_SHOP_IDS` in `golinkResolve.ts`) has been
empty since #2449 reverted the dogfood on 5 Sep 2026, and the mint still refuses
Shopee product links for Involve 5031/103877 (`product-deeplink-policy.ts`).
Both resolvers settle an uncovered Shopee TH product as `product_not_covered`,
so the server resolver changes no Shopee verdict. If a device test on #2254
ever lifts that block, a shop allow-list must go into the server resolver as
well as the app.

The app only asks the server when `EXPO_PUBLIC_ENABLE_GOLINK_SERVER_RESOLVER=1`.
The flag is fail-closed. Since founder decision D32 (29 Oct 2026) it is `"1"`
in every eas.json build profile, both web Dockerfiles and docker-bake. An OTA
does not read eas.json: it reads the EAS `production` environment, so the value
must be `"1"` there too. `scripts/validate-production-mobile-ota-env.mjs` pins
that value in `EXPECTED_VALUES`, so a production OTA is refused until the EAS
`production` value is `"1"`. Before the next OTA, set `"1"` in the EAS
`production` and `preview` environments. Rollback: set it to `"0"` where the
build reads it. For an OTA, change the EAS `production` value and the
`EXPECTED_VALUES` pin to `"0"` in the same change. The preflight refuses an
EAS-only `"0"`, and the pin reaches production only through a promote, because
`scripts/ota-update-production.sh` publishes only when HEAD equals `main`,
`preview` and `production`. A store build reverts through eas.json, a Depot-built
app-web image through docker-bake.hcl, and a Railway-built web image through the
app-web Railway variable (`Dockerfile.web.railway`). With the flag on, the app
still falls back to the client resolver on any error: a non-2xx response, a
missing decision, or a malformed decision.
Two client-side rules still apply on top of the server's answer. With
`EXPO_PUBLIC_ENABLE_INVOLVE_XTRA_SHOPS` off, an Xtra outcome is downgraded to
`product_not_covered`. A server `invalid_url` settles as `unmatched` and is
reported as `no_brand_token`. `golink_paste_resolved` keeps the same
properties on both paths.

## Sign-in required (#2587, founder decision 2026-10-03)

GoGoLink paste-to-resolve requires sign-in. The app gates guests
unconditionally; the API enforces it only behind a flag, because installed
native builds send the preview with no token.

**API.** `POST /golink/preview` carries `GoLinkPreviewSignInGuard`, then the
30/min per-IP rate limit (unchanged). The guard reads
`GOLINK_PREVIEW_REQUIRE_SIGNIN` on every request:

- Literal `1`: it runs `FirebaseAuthGuard` (401 without a valid member token,
  session revocation honoured), then `TermsAcceptanceGuard` with the route's
  `essential` classification. A member who owes the new Terms can still
  resolve a link, because resolving writes nothing; the mint stays
  `current_required`.
- Unset or any other value: the route is public exactly as before.

The route inventory counts the route as `public` (the guard is classed with
optional auth, since the static inventory cannot read the flag). The flag is
in `knowledge/delivery/kill-switches.md`, `apps/api/.env.example` and
`docs/railway-env-matrix.md`.

**App.** The preview goes through the shared authenticated client
(`getSharedMobileApiClient`), so a member's request carries the session token
and gets the usual refresh retry; an unrecoverable 401 clears the stored
member session, like every other member route. A guest who pastes a valid
link into any GoGoLink entry point (the sheet in both presentations, or the
Home hero banner) sees "Sign in to check this link for cashback." and goes to
`/login?callbackUrl=%2Fgolink`; nothing is resolved, the API is not called,
and `golink_paste_resolved` is emitted with `status: sign_in_required`. On
native the session is read asynchronously, so only a settled read counts as a
guest: a paste in the moment before it settles resolves as it does today
rather than sending a member to sign-in. Fixtures mode keeps the demo flow.
The gate is `goLinkPasteSignInRoute` in
`apps/app/src/features/goLinkSignInGate.ts`.

**Rollout.**

1. Ship the app change: an OTA for native (it is JS only) and the next
   app-web image for web. The API flag stays unset, so older builds keep
   resolving.
2. Wait until the update is adopted by nearly all active native installs;
   older builds send no token. `golink_paste_resolved` with
   `status: sign_in_required` shows how many guest pastes the new builds stop.
3. Set `GOLINK_PREVIEW_REQUIRE_SIGNIN=1` on `gogocash-api`. It is read per
   request, so no deploy is needed.
4. Rollback: unset it. The route reopens at once. A build that still sends no
   token while the flag is on gets 401 on every paste and degrades to the
   client resolver (an empty preview, or `link_unresolved` for a short link).

## Failure reasons (#2587 slice 2)

With the server resolver on, the hook keeps the server's `decision.reason` on
the resolution state. `goLinkResolutionFailureCopy` in
`goLinkFailureRemedy.ts` turns the status and reason into a title, a next step
and a retryable flag. The legacy dialog reads it directly. The v2 sheet keeps
the same words as `tc()` literals, because its boundary test bans that module
and non-literal `tc()` calls; a render test holds the two dialogs to the same
words.

| Server status / reason | What the member reads |
| --- | --- |
| `unmatched` / `no_catalog_match` | "This store isn't supported by GoGoLink yet." plus "Browse shops in GoGoCash…" |
| `unmatched` / `no_brand_token` | "We couldn't tell which store this link is from." plus "Paste a link to a product or store page…" |
| `invalid_url` | "This doesn't look like a shop link." plus "Copy the full link…" |
| `unmatched` / `shopee_food_not_supported` | "ShopeeFood links aren't supported by GoGoLink yet." plus "GoGoLink can't track cashback on ShopeeFood orders." (also on the client path, #4951) |
| `product_not_covered`, `coverage_check_failed`, `link_unresolved` | Unchanged; each already names its reason and next step |

With the flag off, the client path sets no reason except for a ShopeeFood
link, and every other status keeps its existing copy. When the Xtra flag
overrides the server's status, the reason is dropped, so the copy matches the
status shown. The new strings live in
`mobile-overlay.{en,th,vi}.json`.

## The rate on a match (#3129)

Both result dialogs show `goLinkCashbackLabel` (`features/goLinkCashbackLabel.ts`),
which is the app's one member-rate rule, `memberCashbackRate`
(`api/memberCashbackRate.ts`), the same one the shop page reads: the headline
rule (`formatMerchantCashback`: `commission_store`, then `product_type` rows,
the highest % row, otherwise the highest THB/USD fixed amount, cut to 2
decimals) through "a real rate, or nothing" (`resolveListRate`). Only the
member fields go in, never the partner's `commissions` text. With no member
rate the card says "Earn cashback" and shows no figure, never "0%". See
[rate-display](./rate-display.md#member-rate-only-3129). `product_type` reaches the dialog on `GET /offer`
list rows (client path) and on the server decision, which keeps only the rate
fields of each row. An Xtra shop shows its own boosted rate and never its
parent's rows.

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
Xtra shop: boosted `cashbackRate`, Shop Now via an awaited `registerXtraClick`
keyed on `xtraShopId` (no `/deeplink/generate` mint). The public explore
projection carries no `trackingLink` (#3130): coverage is the row's shop
identity, and the API loads the shop's pre-minted link itself. That authenticated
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
upgraded — re-pasting the product URL surfaces the Xtra offer).

### GGC-331 — `s.shopee.co.th` paste is coverage, not expand

Verified 2026-09-04 against production `POST /golink/preview` and
`GET /explore/shops`.

The modal **"Cashback isn't available for this shop's products yet."** plus
footer **"Link from s.shopee.co.th"** is `product_not_covered`, not unmatched
host and not `link_unresolved`.

| Check | Result |
| --- | --- |
| Short-link expand | Works. `https://s.shopee.co.th/8KpFUUfV1s` → `https://shopee.co.th/opaanlp/12700335/43081183143?…` (HTTP 301 under the API User-Agent `GoGoCash-GoLinkPreview/1.0`; a browser UA often gets a 200 ULS interstitial instead). |
| Shopee TH catalog | Live. `Shopee` (offer 5031 / merchant 103877, 0.29%) and `Shopee TH (KOL) - CPS` (5030 / 103876, 18.13%). |
| Shop 12700335 Xtra | Empty. `GET /explore/shops?shopId=12700335&country=Thailand` returns `total: 0`. Production Xtra inventory otherwise has thousands of shops. |
| Parent product mint | Blocked. `involve:5031:103877` is in `UNVERIFIED_PRODUCT_DEEPLINK_CAMPAIGNS` (#1410 / #2254). Do not lift without signed-in Android product+attribution proof. 5030 is KOL-only and not enrolled. |
| Footer host | Was the **pasted** host, even after a successful expand. That is why the screenshot read as an allowlist miss. The coverage modal now prefers `productPreview.resolvedUrl`. |

A canonical product URL for the same shop takes the same fail-closed path.
Enabling `EXPO_PUBLIC_ENABLE_INVOLVE_XTRA_SHOPS` does not save this shop; it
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
