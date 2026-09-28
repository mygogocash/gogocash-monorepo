# Country Operating System (Grab/Gojek-grade) for GoGoCash

| Field | Value |
| --- | --- |
| Status | Draft (revised after design review) |
| Author | GoGoCash CTO (design, not implemented) |
| Date | 2026-08-23 |
| Baseline | `main` @ `b3ac8c43` (`/Users/kunanonjarat/Developer/gogocash-monorepo`) |
| Surface | Admin (`admin.gogocash.co`) + API (`gogocash-api`) + customer app (`apps/app`) |
| Money-path class | Per-market payout brake (`market_availability.withdrawals_enabled`) + fee-rule gate |
| Internal tracker | Epic #1889 stays open through Laos. This OS is a parallel programme. |
| Founder lock | Country is a tenant. HQ customizes features and UX/UI from admin without a deploy, inside a closed catalog the binary already implements. |

---

## Overview

GoGoCash already treats country as a commercial market for placement, payouts, chrome, auth overlay, top-brands, and landing rails. It does **not** treat country as a tenant for the two surfaces a Vietnamese member actually sees first: home banners and app-open popups. Those are still global singletons (`bannerModel.findOne()` with no filter; `app_open_popup_sets` key `default`). A VN session therefore paints Thai CMS. Top-brands already ladder `exact market → TH → legacy untagged`; banners must **not** copy that ladder.

This programme ships a Country Operating System: one Markets cockpit for the four markets the binary already knows (`TH`, `VN`, `PH`, `LA`), market-key of the two remaining global CMS singletons (home banners and app-open popups; top-brands and landing-rails already have `market` and a leaky TH ladder this Phase 0 must not copy), a product matrix bounded by the compiled catalog, and later a country registry so SG/MY/ID are data rather than another `TH | VN | PH | LA` union.

**Phase 0 is the only implementable slice.** User-visible proof: one Markets cockpit that runs the four countries we already have, and the Vietnamese home no longer shows Thai banners. Later phases are contracted now so the cockpit is not painted into a corner. They are not built here.

**Success condition:** a `superadmin` on `admin.gogocash.co` opens `/markets`, sees TH/VN/PH/LA with live launch/brake/fee/legal/chrome summaries, drills into `/markets/VN`, and operates that country through the **existing** PATCH/PUT endpoints. A VN customer session calling `GET /offer/banner-home?country=VN` and `GET /app-open-popups?country=VN` receives VN rows or empty — never the untagged Thai singleton. Releasing a payout brake when `MarketReadiness.feeRule === 'missing'` returns **409**, not a toast-and-hope.

---

## Background & Motivation

### What already exists (must reuse, not replace)

Country is already a tenant on the money path and on several CMS collections. The OS is an operator surface plus the two CMS leaks that still cross the border. It is not a new market enum.

| Capability | Source of truth | Admin | Public / client |
| --- | --- | --- | --- |
| Launch + payout brake | `market_availability` via `resolveMarketAvailability` | `GET/PATCH /admin/market-availability` · `MarketAvailabilityPanel` | none (admin-only) |
| Product chrome | `market_app_chrome` one row per `(market, slot)` | `GET/PATCH /admin/app-chrome` · `AppMenuPanel` | `GET /app-chrome?market=` |
| Auth overlay | `auth_provider_availability` triple `(platform, provider, market)`; absent = no opinion | `GET/PATCH /admin/auth-provider-availability?market=` | `GET /auth/provider-availability?market=` |
| Withdraw fee region | `FeeRate.withdraw_regions` matched by `resolveWithdrawFeeRule` | `GET /admin/get-fee-rate` · Fee Structure | withdraw quote |
| Legal variants | `<slug>-<market>` optional; base still used at signup | `GET /admin/legal-documents` | `getCurrentForMarket`; registration stays BASE |
| Top brands | `TopBrandConfig.market`; **leaky** ladder exact → TH → untagged | `GET/PUT /admin/top-brands?market=` | `GET /offer/top-brands?country=` |
| Landing rails | `LandingRailConfig.market`; same leaky ladder; `railId` still **globally unique** | `GET/PUT /admin/landing-rails?market=` | `GET /offer/landing-rails?country=` |
| Home banners | `banners` collection, **no `market`**, `findOne()` | `GET/POST /admin/banner-home` | `GET /offer/banner-home` (no query) |
| App-open popups | singleton `key: 'default'`, **no `market`**, Asia/Bangkok window | `GET/PUT /admin/app-open-popups` | `GET /app-open-popups` (no query) |

Verified facts the cockpit and gates must preserve:

- `WITHDRAW_MARKETS = ['TH', 'VN', 'PH', 'LA']` in `packages/contracts/src/market-withdraw.ts`. `apps/api/src/utils/market.ts` `SUPPORTED_MARKETS` is the same tuple. `HOME_MARKET` / `DEFAULT_WITHDRAW_MARKET` is `TH` and cannot be closed (`HOME_MARKET_ALWAYS_LAUNCHED_MESSAGE`, API 409).
- `toMarket` / `toWithdrawMarket` fold unknown input to TH on **write**. `parseMarketListFilter` does **not** fold on **read**. Banner/popup public reads must follow the read-side pattern, not the write-side fold.
- Empty `market_availability` = only TH launched, every market's brake off (payouts RUNNING). An unlaunched market refuses payouts regardless of its brake (`isMarketWithdrawalEnabled`).
- Production posture this OS must not silently change: TH open; VN+PH open with payouts paused; LA closed; LA fee missing. Founder-stated PH fee is USD 1 / min 5 authored. Admin mock (`apps/admin/src/lib/mockApiCore.ts`) still reports PH `feeRule: 'missing'` so a local preview can show the warning — that mock is **not** production. Verify the 409 against the real API.
- `MarketReadiness.feeRule` is **advisory today**. Comment in `market-availability.service.ts`: "Advisory, never enforced: this reports, it does not block." PH was opened with no fee rule and nothing in the product stopped it. Phase 0 turns **unpause** into a gate. Launch stays advisory.
- Legal variants are optional. Zero means "using the base documents", not "missing". `registrationTermsAcceptance` still validates BASE terms (`legal-document.service.ts` `getCurrentForMarket` is deliberately unused on signup).
- Auth overlay: absent cell = no opinion, client compiled defaults. iOS 4.8 is enforced on the **resolved** base⊕overlay matrix (`violatesIosEquivalentLoginRule`), 409 on write, client coerce on read.
- `EXPO_PUBLIC_ENABLE_GOLINK=0` still wins over App menu globally (`resolveMarketGoLinkMode` in `apps/app/src/navigation/appChrome.ts`).
- Home, Wallet, Profile never move. No 6th tab. `APP_CHROME_SLOTS` today: `bottom_nav_4`, `feature.golink`, `feature.quest`, `mobile.density`. Destinations are a closed enum. Admin cannot invent a href.
- Theme is global. No color picker exists; none is added.
- `LAUNCHED_MARKETS` and `WITHDRAWAL_REQUESTS_ENABLED_<MARKET>` are retired (`knowledge/delivery/kill-switches.md`). Mongo is the source of truth. Global `WITHDRAWALS_ENABLED` / `WITHDRAWAL_REQUESTS_ENABLED` still win first.
- Preview `MONGO_URI` with no path uses database `test`. Do not rename (`knowledge/delivery/environments.md`).
- Admin without `NEXT_PUBLIC_API_URL` talks to `/api/mock` and never reaches the customer app (`knowledge/admin/mock-mode.md`). Banner/popup/unpause proof is real-API only.

### The leak (why Phase 0 exists)

```mermaid
flowchart LR
  vnHome["VN home / VN region picker"] --> bannerGet["GET /offer/banner-home"]
  vnHome --> popupGet["GET /app-open-popups"]
  vnHome --> topGet["GET /offer/top-brands?country=VN"]
  bannerGet --> findOne["bannerModel.findOne() no filter"]
  popupGet --> defaultKey["app_open_popup_sets key=default"]
  findOne --> thArt["Thai singleton artwork"]
  defaultKey --> thPop["Thai Songkran-class overlay"]
  topGet --> ladder["exact VN then TH then untagged"]
  ladder --> thBrands["Thai top-brands if VN empty"]
```

Evidence:

- `OfferService.getBannerHome` is `return this.bannerModel.findOne().exec();` (`apps/api/src/offer/offer.service.ts`). Public controller takes no query (`offer.controller.ts` `GET banner-home`). Admin `getBannerHome` is the same singleton (`admin.service.ts`).
- `Banner` schema (`apps/api/src/offer/schemas/banner.schema.ts`) has slots `image_1..5` / `link_1..5` / schedules and **no `market`**.
- `AppOpenPopupSet` is keyed `APP_OPEN_POPUP_SET_KEY = 'default'` with a unique `key`. `getActive` evaluates Asia/Bangkok and returns that one set (`apps/api/src/app-open-popup/`).
- Customer `homeBanner` endpoint is the literal `"/offer/banner-home"` with **no** `appendCountryQueryParam`. `topBrand` and `landingRails` already append `?country=` (`apps/app/src/account/customerAccountResourceEndpoints.ts`).
- Customer popups: `fetchActiveAppOpenPopups` hits `${origin}/app-open-popups` with no query (`apps/app/src/features/appOpenPopup/appOpenPopupApi.ts`).
- Top-brands/landing-rails **intentionally** inherit TH when a market has no authored content (`findMarketContentDocument` and `getDisplayLandingRails` comments: "a market without authored content falls back to the TH curation instead of an empty home"). That is correct merchandising for catalog rails. It is **wrong** for campaign artwork.

`resolveHomeHeroBanners` already maps a backend `null` doc to `[]` (fixtures only when `source !== "backend"`). `HomeHeroBanners` already renders nothing when the feed is empty (`home-hero-banners-empty.render.test.tsx`, #1122). Empty VN is therefore a blank hero, not a fixture-Thai fallback — **if** the API stops returning the Thai singleton.

### Operator pain

HQ currently runs four countries from two sidebar children (**Availability**, **App menu**) plus Fee, Legal, Social Login, Banner, Top brands, and Landing rails. There is no one screen that answers "what is Vietnam right now?" Closing a market and turning Quest off are correctly split (`knowledge/admin/navigation.md`); the cockpit must keep that split while composing the reads.

---

## Goals & Non-Goals

### Goals (Phase 0 — implement)

1. One Markets cockpit at `/markets` + `/markets/[iso2]` that **composes existing GET APIs** for the four compile-time markets. No new Nest aggregate endpoint. No new money writes except the unpause 409.
2. Keep current PATCH/PUT endpoints. The cockpit calls them. Redirect `/market-availability` and `/app-menu` into the cockpit in v1.
3. Market-key home banners and app-open popups: `market` field, public `?country=`. Client appends `?country=` **only** when the region picker code is in `WITHDRAW_MARKETS` (`TH|VN|PH|LA`) — D16. Untagged legacy rows = TH only. Empty VN = no banners / no popups, **not** a TH leak. TW/SG/MY/ID/CN/JP/SEA omit the query and keep today’s Thai public read. Do **not** reuse `findMarketContentDocument`. Do **not** reuse `appendCountryQueryParam` as-is (it would send `?country=TW`).
4. Unpause 409 when `feeRule === 'missing'`. Advisory `MarketReadiness` becomes a write gate on `withdrawalsEnabled: true` only. Catalog-empty gate is out of Phase 0.
5. Preserve every listed existing fact (home market lock, fold-vs-filter, auth overlay semantics, legal-optional, GoLink env ceiling, preview db name, mock-mode trap).

### Goals (later — contract only, do not implement)

6. **Phase 1.** Expand the app-chrome product catalog (`gogopass`, `gototrack`, `referral`, `credit_score`, `missing_order`). `EXPO_PUBLIC_*` remains the binary ceiling.
7. **Phase 2.** Home composer `market_home_layout`: ordered modules from a closed library. Not a page builder.
8. **Phase 3.** `countries` registry, Create country, delete the compile-time `TH | VN | PH | LA` union.
9. **Phase 4.** Locale packs + popup TZ from `country.timezone`. Quest TZ stays `Asia/Bangkok` until a dedicated design.
10. **Phase 5.** New payout rails only after #1900 trigger. No GCash/MoMo in this programme.

### Non-goals (all phases unless a later phase explicitly takes them)

- A page builder, drag-and-drop CMS, or arbitrary href/tab invention.
- Per-country brand colors / theme picker. Theme stays global.
- "Add Indonesia in a form tomorrow" without locale/rail/legal/catalog work. Phase 3 Create country still cannot invent rails or binaries.
- A 6th bottom-nav tab, or moving Home / Wallet / Profile, in Phase 0. Phase 1 still cannot add a 6th tab.
- Building GCash or MoMo payout rails.
- Quest timezone rewrite. Quest stays `Asia/Bangkok` (`apps/api/src/quest-task-engine/quest-task-progress.service.ts` ~L1497).
- GoToTrack `trip-com` enablement (seed remains `enabled: false`).
- Unpausing VN or PH payouts as a product action. The 409 is a safety rail, not a launch of those brakes.
- Closing epic #1889. It stays open through Laos.
- Renaming preview Mongo database `test`.
- Replacing `WITHDRAW_MARKETS` / `SUPPORTED_MARKETS` in Phase 0–2.
- Market-keying **specific-page** banners (`all-brands` / `all-shops` / `product-discovery`) in Phase 0. Known residual leak on those directories; revisit in Phase 1 if still leaking.
- Catalog-empty launch/unpause gate in Phase 0.
- A home-layout card, Create-country button, or `GET /admin/markets` BFF in Phase 0.
- New admin `RESOURCES` permission. Cockpit reuses `adminUsers:manage` (superadmin), same as Availability / App menu.
- Approving native-admin write capabilities. `MARKET_AVAILABILITY_WRITE` / `APP_CHROME_WRITE` stay declared and unapproved. Native banner/popup clients stay TH-only (omit `?market=`).
- A new public money endpoint.
- Customer i18n / empty-state copy. Do not edit `packages/i18n/messages/*` or `apps/app/src/messages/mobile-overlay.*`. Do not reword `appOpenPopupCopy` in `AppOpenPopupModal.tsx`. Do not add a “No promotions in Vietnam” / empty-hero string. Empty VN is the existing empty render (`resolveHomeHeroBanners("backend", null)` → `[]`; `HomeHeroBanners` already renders null). If a string must change, add en+th+vi overlay entries in the same PR and pin `translateCopy(..., "th")` (`gogocash-i18n-thai`).

---

## Key Decisions

| Decision | Choice | Rationale |
| --- | --- | --- |
| D1. Country is a tenant, binary is the ceiling | Admin may only narrow or arrange capabilities the current binary already implements (same class as auth-provider-availability + iOS 4.8) | A toggle that surfaces a product the binary cannot honour is a 2.1 App Completeness rejection. `EXPO_PUBLIC_ENABLE_GOLINK=0` already demonstrates the ceiling. |
| D2. Phase 0 composes existing GETs | Admin client fan-out. No `GET /admin/markets` BFF | A new aggregate would freeze today's shapes and tempt a second resolver. The cockpit is a layout over `getMarketAvailability`, `getAppChrome`, `getAuthProviderAvailability(?market=)`, `getTopBrands(market)`, `getLandingRails(market)`, `getBannerHome(?market=)`, `fetchAdminAppOpenPopups(?market=)`. Fee + legal counts already ride on `MarketAvailabilityView.readiness`. |
| D3. Keep every current PATCH/PUT | Cockpit calls `updateMarketAvailability`, `updateAppChrome`, `patchAuthProviderAvailability`, existing banner POST, popup PUT | Two operators editing VN chrome and PH brake must not clobber each other. Existing DTOs are already one-market-per-request. |
| D4. Redirect old Markets URLs in v1 | `/market-availability` and `/app-menu` → `/markets` (country chrome still reachable at `/markets/[iso2]`) | Operators have bookmarks. Leaving three surfaces guarantees drift. Same pattern as `/policy` → `/brands?tab=policy`. |
| D5. Banners/popups: strict market match, TH-only untagged | **Server** public `?country=`: omit / `undefined` / `""` → TH (named `market:'TH'` if present, else untagged). `VN`/`PH`/`LA` with no rows → empty. Any **non-empty** value that fails `parseMarketListFilter` (`SG`, `TW`, `vietnam`, `VNM`) → empty. **Never** `toMarket` fold, **never** `findMarketContentDocument`. Client query rule is D16, not “send every picker code”. | Top-brands ladder is a merchandising fallback. Campaign artwork leaking across a border is a content incident. Old clients send no query; they must keep seeing Thai home. |
| D6. Do not put banners in `market_app_chrome` | CMS stays on `banners` / `app_open_popup_sets` with a `market` field | `app-chrome.schema.ts` comments that a later v2 slot could be "a home banner". That would mix money-adjacent chrome writes with multipart artwork and the 5-slot schedule. Wrong collection. |
| D7. Unpause 409 only; launch stays advisory | `applyPatch` with `withdrawalsEnabled === true` refuses when `readReadiness()` for that market is `feeRule === 'missing'`. `not-required` (TH) never blocks. Opening `launched` without a fee still warns, does not 409 | The dangerous direction is payout intake. PH was opened with no fee; the comment in `MarketReadiness` exists because of that. Launch-without-fee is still wrong but does not move money until the brake is released. |
| D8. Catalog-empty gate out of Phase 0 | Do not count `ACTIVE_OFFER_FILTER` offers per market on unpause | Cheap-looking and wrong: catalog coverage is geo-tagged (`countries_iso`), Involve-fed, and not the same question as "can we quote a USD fee". Revisit when a dedicated catalog-readiness design exists. |
| D9. Iterate `WITHDRAW_MARKETS`, do not hardcode four names in UI chrome that Phase 3 cannot replace | Panels already fail the build if a market is added without a label (`MARKET_LABEL: Record<WithdrawMarket, string>`) | Cockpit index is `WITHDRAW_MARKETS.map`. Phase 3 swaps the iterator; it must not have to rewrite JSX copies of `'TH','VN','PH','LA'`. |
| D10. Auth overlay in the cockpit is `?market=` on the existing matrix | Absent `?market=` remains the **base** matrix. Country page **always** passes the ISO2 on both GET and PATCH. `/auth-providers` keeps omitting it. Query keys must include `market` (or `"base"`). | `AuthProviderAvailabilityMatrix` today edits the base with `AUTH_PROVIDER_AVAILABILITY_QUERY_KEY = ["admin", "auth-provider-availability"]` and no query. GET `?market=` returns **resolved** base⊕overlay; PATCH without `market` writes the **base** (`requireWriteMarketCode`). A country page that GETs VN and PATCHes omit is the #1909-class rewrite of every market. |
| D11. Specific-page banners out of Phase 0 | Home hero + app-open popups only | User-visible proof is Vietnamese **home**. `specific_page_banners` is unique on `target`, not market. Widening that unique key is a second migration. |
| D12. Client banner/popup country follows the region picker, not session `market` | `regionCode` from `useLocale()` / stored region, not `session.market`. **How** that region becomes a query is D16. | Chrome uses session-over-region so a VN account browsing TH shops keeps VN tabs (`resolveBottomNavMarket`). Banners are merchandising for the home the member is looking at. |
| D13. Popup TZ stays Asia/Bangkok in Phase 0–3 | `APP_OPEN_POPUP_TIMEZONE` unchanged until Phase 4 | Bangkok is UTC+7 year-round, no DST. Manila is UTC+8 year-round, no DST. They differ by one hour. Phase 0–3 keep one evaluator; PH popup windows will be one hour off until Phase 4. Do not fork it per market until `country.timezone` exists. |
| D14. Knowledge vs GitHub | GitHub PR titles must not include Linear ids. GitHub issue numbers (#1889, #1900) are allowed | Linear is internal; GitHub is public. Same as tracking-liveness D14. |
| D15. Real API only for proof | Do not treat `/api/mock` as evidence that VN home is clean or that PH unpause 409s. Still **mirror** the unpause 409 in mock so preview cannot flip PH. | Mock PH readiness stays `'missing'` for the disable-switch demo and disagrees with the founder-stated authored PH fee. A mock that skips a server refusal makes the rule look optional until staging (`mockApiCore.ts` already mirrors `HOME_MARKET_ALWAYS_LAUNCHED_MESSAGE` for that reason). |
| D16. Client sends `?country=` only for `WITHDRAW_MARKETS` | New helper `appendWithdrawMarketCountryQueryParam` (do **not** call `appendCountryQueryParam` for `homeBanner` / popups). Append only when `resolveApiCountryParam(regionCode)` is in `WITHDRAW_MARKETS` (`TH\|VN\|PH\|LA`). `SEA`, `TW`, `SG`, `MY`, `ID`, `CN`, `JP`, and anything else **omit** the query → today’s TH/untagged public read. Server D5 still applies: a **present** unparseable query is empty, not TH. | Picker in `packages/brand-shell/src/navigation.ts` is `TH, TW, CN, JP, SG, MY, ID, PH, VN, LA, SEA`. `resolveApiCountryParam("TW") === "TW"`; only `SEA` omits today. Sending `?country=TW` under D5 blanks Taiwan. Folding `TW` via `toMarket` leaks TH into every unknown code and would re-leak VN if anyone reused that helper on a typo. Client omit for non-launch regions + server strict when a query **is** present is the only pair that keeps Thai browse regions working and VN empty. |

---

## Proposed Design

### Architecture (Phase 0)

```mermaid
flowchart TB
  subgraph adminUI["admin.gogocash.co"]
    idx["/markets index"]
    detail["/markets/VN country workspace"]
    idx --> detail
    redir1["/market-availability"] -->|redirect| idx
    redir2["/app-menu"] -->|redirect| idx
  end

  subgraph existingGets["Existing admin GETs — compose, do not replace"]
    av["GET /admin/market-availability<br/>availability + readiness.feeRule + legalVariants"]
    chrome["GET /admin/app-chrome"]
    auth["GET /admin/auth-provider-availability?market=VN"]
    tb["GET /admin/top-brands?market=VN"]
    lr["GET /admin/landing-rails?market=VN"]
    bh["GET /admin/banner-home?market=VN"]
    pop["GET /admin/app-open-popups?market=VN"]
  end

  subgraph existingWrites["Country-page writes only"]
    pav["PATCH /admin/market-availability<br/>+ new 409 on unpause if fee missing"]
    pchrome["PATCH /admin/app-chrome"]
    pauth["PATCH /admin/auth-provider-availability?market=VN"]
  end

  subgraph cmsWrites["Banner/popup writes — not the country page"]
    bannerPage["/banner?market=VN"]
    popupPage["/banner/modal-popups?market=VN"]
    pbh["POST /admin/banner-home?market=VN"]
    ppop["PUT /admin/app-open-popups?market=VN"]
    bannerPage --> pbh
    popupPage --> ppop
  end

  detail --> existingGets
  detail --> existingWrites
  detail -.->|"counts + deep link"| bannerPage
  detail -.->|"counts + deep link"| popupPage

  subgraph customer["Customer VN home"]
    appBan["GET /offer/banner-home?country=VN"]
    appPop["GET /app-open-popups?country=VN"]
    appChrome["GET /app-chrome?market=VN"]
  end

  appBan --> strict["strict market match<br/>untagged = TH only"]
  appPop --> strict
```

### 1. Markets cockpit (admin)

**Routes**

| Path | Role | What it shows |
| --- | --- | --- |
| `/markets` | `adminUsers:manage` (same exclusive superadmin permission as Availability / App menu) | One row per `WITHDRAW_MARKETS`: flag, name, ISO2, home badge on TH, launched, withdrawals, `feeRule`, `legalVariants`, chrome 4th-tab + density. Click → `/markets/[iso2]`. |
| `/markets/[iso2]` | same | Country workspace. Invalid / unknown ISO2 → `/markets` (do **not** fold to TH). |
| `/market-availability` | keep prefix in `permissions.ts` during v1 | `redirect("/markets")` in the existing page module (same device as `apps/admin/src/app/(admin)/(others-pages)/policy/page.tsx`). |
| `/app-menu` | keep prefix | `redirect("/markets")`. Chrome editing lives on the country page. |

**Sidebar** (`apps/admin/src/layout/AppSidebarContent.tsx`, Markets group): replace the two children with a single **Markets** item at `/markets`. `filterNav` already collapses a one-child group to a plain link; after the change there is one child on purpose so the parent name "Markets" survives. Update `knowledge/admin/navigation.md` and `knowledge/admin/app-menu.md` in the cockpit PR.

**RBAC**

- Add `{ prefix: "/markets", permission: "adminUsers:manage" }` in `apps/admin/src/lib/rbac/permissions.ts` and `/markets` on `adminUsers:manage.routes` in `permissionCatalog.ts`. Keep `/market-availability` and `/app-menu` in v1 so the redirect pages stay gated. Tests in `permissions.test.ts` (edge `proxy.ts` already calls `permissionForRoute`; do not edit `proxy.ts`).
- Do **not** invent `markets:view`. The PATCH is `@Roles('superadmin')` on the API. A viewer-visible cockpit of payout switches they cannot save is the same accident the auth matrix already refuses (`apiRole === "superadmin"` in `AuthProviderAvailabilityMatrix`).
- **Missing prefix is ungated, not `/403`.** `proxy.ts` redirects to `/403` only when `permission && isRole(roleId) && !can(...)`. `permissionForRoute` returns `null` when no prefix matches (`pathname === prefix \|\| pathname.startsWith(prefix + "/")`). If PR3 forgets `/markets`, **every signed-in role including editor renders the cockpit** (writes still 403 on the API). `/markets` does **not** swallow `/market-availability` (no trailing-slash collision). PR3 must prove `permissionForRoute("/markets")` and `permissionForRoute("/markets/VN")` are `adminUsers:manage`; viewer → `/403`.

**Index composition** (`/markets`)

One React Query (or parallel `useQueries`) of:

1. `apiClient.getMarketAvailability()` — already returns every market's `availability` + `readiness`.
2. `apiClient.getAppChrome()` — already returns `chrome` matrix.

No auth/top-brands/banner fan-out on the index (too chatty). Those belong on the country page.

Reuse `FEE_RULE_CELL` / `countryCodeToFlagEmoji` from `MarketAvailabilityPanel`. Export the existing `MARKET_LABEL` from `apps/admin/src/lib/marketFilter.ts` (third copy today) and import it in `MarketAvailabilityPanel`, `AppMenuPanel`, and the cockpit. Do not add a fourth `marketLabels.ts`.

**Country page composition** (`/markets/[iso2]`)

`iso2` parsed with `parseMarketListFilter` semantics (admin client: uppercase, must be in `WITHDRAW_MARKETS`). Unknown → redirect to `/markets`.

Sections, top to bottom (money first, chrome second, CMS third — Availability and App menu stay visually separated):

1. **Placement & payouts.** Reuse the existing row controls from `MarketAvailabilityPanel` (launch switch, home lock badge, withdrawals switch, fee cell, legal count). Save via `apiClient.updateMarketAvailability`. After PR2, unpause is 409 when fee missing; keep the confirm dialog; surface `getApiErrorMessage`. Disable the withdrawals switch in the Running direction when `feeRule === 'missing'` (UX, not a substitute for the API 409).
2. **App menu.** Reuse `AppMenuPanel` with `selected` locked to `iso2` (hide or pin the country list). Save via `apiClient.updateAppChrome`. **Do not fork a second chrome form** that hardcodes four radios — Phase 1 adds slots to this same panel + `parsePublicAppChrome` together.
3. **Social login overlay.** `AuthProviderAvailabilityMatrix` takes `market={iso2}`. Client `getAuthProviderAvailability(market)` / `patchAuthProviderAvailability(changes, market)` **must** pass `?market=VN` on both GET and PATCH from this page. Superadmin only. iOS 4.8 preview + 409 unchanged. Query key: `["admin", "auth-provider-availability", market ?? "base"]`. `/auth-providers` keeps `market` omitted (key `"base"`). Opening `/markets/VN` then `/auth-providers` must still show the **base** matrix, not VN resolved.
4. **Home CMS (strict).** **Counts + deep links only in Phase 0.** Do not embed `FormUpdate` or the modal-popup editor on the country page (two write UIs defaulting `/banner` to TH is how an operator on `/markets/VN` then `/banner` overwrites Thailand).
   - Banners: occupancy from `GET /admin/banner-home?market=VN`. Deep link `/banner?market=VN`. Empty VN is a zero count, not Thai slots. Query key `["getBannerHome", market ?? "TH"]`.
   - Popups: occupancy from `GET /admin/app-open-popups?market=VN`. Deep link `/banner/modal-popups?market=VN`. Query key `["admin", "app-open-popups", market ?? "TH"]`.
   - Top brands: `getTopBrands(iso2)` count + link `/brands?tab=top-brands` (existing market selector). Do not embed the curator.
   - Landing rails: `getLandingRails(iso2)` count + link `/brands?tab=landing-rails`. Note in copy that empty VN **currently inherits TH** (leaky ladder, D5 does not change rails in Phase 0).
   - No home-layout card.
5. **Legal.** `readiness.legalVariants` plus link `/legal`. Copy: "Zero = base documents. Signup still accepts BASE terms."
6. **Fee.** `feeRule` plus link `/fee`. Copy: TH is global/scalar lane (`not-required`). VN/PH/LA need a `withdraw_regions` row whose currency is USD (`NON_HOME_FEE_LANE_CURRENCY`).

Deep links to Fee / Legal / Brands / Banner keep those teams' permissions. A superadmin on `/markets/VN` can operate everything; an editor with `banner:manage` still uses `/banner?market=` (selector reads the query; default TH when omitted).

**Do not** put a Quest campaign switch or a payout "Resume" next to each other without the existing confirm copy. Navigation policy stands.

**Admin geo scope.** Availability and chrome PATCH are HQ/superadmin. Banner/popup writes keep `assertCanMutateGlobal` (HQ or region). Phase 0 does not give a country-scoped operator the payout brake. `clampRequestedMarket` already exists for auth overlay; reuse it if a non-HQ role ever hits `?market=` on banners, but the cockpit itself is superadmin.

**Mock mode.** Cockpit pages must fail visibly when `getMarketAvailability` throws (same `view === null` pattern). Do not seed a fake four-country matrix on the page. Local UI against staging is `NEXT_PUBLIC_API_URL=https://api-staging.gogocash.co`.

### 2. Market-key home banners (strict)

**Schema** (`apps/api/src/offer/schemas/banner.schema.ts`)

Add:

```ts
@Prop({ type: String, required: false })
market?: string;
```

- Uppercase ISO-2, one of `WITHDRAW_MARKETS` when present.
- Absent / null = **legacy TH-only**. No backfill required. Production Thai artwork keeps working as untagged.
- Unique sparse index `{ market: 1 }` named `uniq_banner_home_market`. Untagged docs have no `market` and do not collide. At most one doc per named market.

Do **not** default `market: 'TH'` on the schema. A Mongoose default would stamp TH onto every insert and make "untagged = TH" indistinguishable from "authored TH", and would also stamp TH onto a VN write that forgot the query.

**Read helper** (new, next to `findMarketContentDocument` — do not extend that private method; do not `$or` named-TH with untagged in one `findOne`, which is collection order)

```ts
type StrictCmsRead =
  | { kind: 'th' }      // named TH if present, else untagged
  | { kind: 'market'; code: WithdrawMarket } // exact market only
  | { kind: 'empty' };  // present unparseable

function parsePublicCountryQuery(country: string | undefined): StrictCmsRead {
  if (country === undefined || country.trim() === '') return { kind: 'th' };
  const code = parseMarketListFilter(country);
  if (!code) return { kind: 'empty' };
  if (code === 'TH') return { kind: 'th' };
  return { kind: 'market', code };
}

async function findStrictBanner(country: string | undefined): Promise<Banner | null> {
  const parsed = parsePublicCountryQuery(country);
  if (parsed.kind === 'empty') return null;
  if (parsed.kind === 'market') {
    return this.bannerModel.findOne({ market: parsed.code }).exec();
  }
  const namedTh = await this.bannerModel.findOne({ market: 'TH' }).exec();
  if (namedTh) return namedTh;
  return this.bannerModel.findOne({ market: { $exists: false } }).exec();
}
```

Locked behaviour for **public** `GET /offer/banner-home` (popups use the same parse):

| `?country=` | Result |
| --- | --- |
| omitted, `undefined`, or `""` | TH: named `market:'TH'` if that doc exists, else untagged. **Two-step**, not `$or`. |
| `VN` / `PH` / `LA` | `findOne({ market: code })` only. No TH. No untagged. Miss → `null` / `{ popups: [] }` |
| `TH` | same two-step as omitted |
| `SG` / `TW` / `vietnam` / `VNM` / junk (non-empty, fails `parseMarketListFilter`) | `null` / `{ popups: [] }`. Do **not** call `toMarket`. HTTP 200 empty, not 400. |

`parseMarketListFilter` rejects full country names and unknown ISO-2. Public banners follow it. Top-brands will keep folding via `toMarket` until a later merchandising design; banners must not. D16 means the **client** should never send `TW`; the **server** still empties it if someone does.

**Public controller** (`offer.controller.ts`):

```ts
@Get('banner-home')
getBannerHome(@Query('country') country?: string) {
  return this.offerService.getBannerHome(country);
}
```

**Admin** `GET/POST /admin/banner-home` take `?market=` (admin convention, matches top-brands). `updateBanner` already accepts `filter` and `identity` (specific-page banners use `{ target }`). **Never** pass `filter: {}` after VN docs exist (`updateBanner` defaults `filter` to `{}` today — that is `findOne()` and can hit the wrong document).

Admin banner/popup `?market=` on **write** uses `parseMarketListFilter` / `@IsIn(WITHDRAW_MARKETS)` — the same allowlist as `UpdateMarketAvailabilityDto.market` and admin `parseMarketFilter`. **Do not reuse auth `requireWriteMarketCode`.** That helper only requires `/^[A-Z]{2}$/` (`auth-provider-availability.service.ts`), so `?market=TW` and `?market=SG` parse and would persist a doc the public D5 reader can never return. Absent/empty still means TH (same as omit). Present and not in `WITHDRAW_MARKETS` (including valid picker codes `TW`/`SG`/`MY`/`ID`/`CN`/`JP`, plus `VNM`/`vietnam`) is **400** and zero writes. Admin GET of a present non-launch code is also 400 (do not guess TH). Public GET of those values stays 200 empty (D5).

Admin write / read table:

| Admin `?market=` | GET | POST filter / identity | Must not touch |
| --- | --- | --- | --- |
| omitted / empty / `TH` | two-step named TH then untagged (never bare `findOne()`) | same document GET would return; `$setOnInsert` does **not** stamp `market` | any `market: 'VN'\|'PH'\|'LA'` doc |
| `VN` / `PH` / `LA` | `findOne({ market: code })` | `filter: { market: code }`, `identity: { market: code }` | untagged and other markets |
| present not in `WITHDRAW_MARKETS` (`TW`, `SG`, `VNM`, `vietnam`) | 400, no read of a guessed doc | 400, **zero writes** (`parseMarketListFilter` / `@IsIn(WITHDRAW_MARKETS)`, **not** `requireWriteMarketCode`) | everything |

`assertCanMutateGlobal` unchanged.

**Admin UI**

- `BANNER_ADMIN_SURFACES.home.queryKey` becomes `(market) => ["getBannerHome", market ?? "TH"]`. `fetchPath` includes `?market=` when named. A market-unaware key will paint Thai slots in the VN editor.
- Home banner page (`/banner`) gains a market selector (same four `WITHDRAW_MARKETS` buttons as App menu). **Selector reads `?market=` from the URL; default TH when omitted.** Cockpit deep-links `/banner?market=VN`.
- `FormUpdate` `savePath` includes `?market=` matching the selector.

**Client** (`customerAccountResourceEndpoints.ts`) — D16, not `appendCountryQueryParam`:

```ts
function appendWithdrawMarketCountryQueryParam(
  path: string,
  regionCode: RegionCode,
): string {
  const country = resolveApiCountryParam(regionCode);
  if (
    !country ||
    !(WITHDRAW_MARKETS as readonly string[]).includes(country)
  ) {
    return path; // SEA, TW, SG, MY, ID, CN, JP, …
  }
  const separator = path.includes("?") ? "&" : "?";
  return `${path}${separator}country=${encodeURIComponent(country)}`;
}

if (resourceId === "homeBanner") {
  return appendWithdrawMarketCountryQueryParam("/offer/banner-home", regionCode);
}
```

Tests in `account-resource-request.test.ts`:

- `homeBanner` + `regionCode: "VN"` → `/offer/banner-home?country=VN`
- `homeBanner` + `regionCode: "TH"` → `/offer/banner-home?country=TH`
- `homeBanner` + `regionCode: "TW"` → `/offer/banner-home` (no `country`)
- `homeBanner` + `regionCode: "SEA"` → `/offer/banner-home` (no `country`)

`useCustomerAccountResource` already keys on `regionCode`. Refetch on region change is free. `topBrand` / `landingRails` **keep** `appendCountryQueryParam` (leaky ladder unchanged).

**Empty backend stays empty.** `resolveHomeHeroBanners('backend', null, fixtures)` → `[]`. Do not "fix" empty VN by showing `webHomeHeroBanners`. Do not add empty-state copy.

**Specific-page banners.** Unchanged in Phase 0. `GET /offer/banner-specific-page/:target` stays global. Track as residual leak.

**Native admin.** `apps/admin-native/src/api/bannerSlotApi.ts` and `appOpenPopupApi.ts` keep hitting the unscoped paths. Omit = TH after PR1, so native stays Thailand-only until a later native PR. Do not approve native writes.

### 3. Market-key app-open popups (strict)

**Schema** (`apps/api/src/app-open-popup/schemas/app-open-popup.schema.ts`)

Today: unique `key` default `'default'`, one document.

Change:

- Keep `key` unique. Legacy document stays `key: 'default'`.
- Add `market?: string` (uppercase ISO-2).
- Unique sparse index `{ market: 1 }` named `uniq_app_open_popup_set_market`.
- New market sets: `{ key: 'VN', market: 'VN', popups: [...] }` (key = ISO2). TH authored set may stay `key: 'default'` with market absent, or later `{ key: 'TH', market: 'TH' }`. Untagged `default` = TH only.

`replaceAll` today is `findOneAndUpdate({ key: APP_OPEN_POPUP_SET_KEY }, { $set: { popups } }, { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true })` with schema default `key: 'default'`. A filter of `{ market: 'VN' }` plus `setDefaultsOnInsert: true` will insert `key: 'default'` and collide with the unique `key` index, or update the Thai singleton. **Named-market upserts must not use `setDefaultsOnInsert`.** Always `$set` `key` and `market` explicitly.

Admin popup write table:

| Admin `?market=` | Filter | Identity on insert | Must not touch |
| --- | --- | --- | --- |
| omitted / empty / `TH` | `{ key: 'default' }`, or `{ market: 'TH' }` if that named doc exists (prefer named; do not merge) | do **not** stamp `market`; `setDefaultsOnInsert` only allowed on the `key:'default'` upsert | any `market: 'VN'\|'PH'\|'LA'` doc |
| `VN` / `PH` / `LA` | `{ key: code, market: code }` | `$set: { key: code, market: code, popups }`. **No** `setDefaultsOnInsert`. `$setOnInsert` may repeat `key`/`market` | `{ key: 'default' }` |
| present not in `WITHDRAW_MARKETS` (`TW`, `SG`, `VNM`, `vietnam`) | 400, no write (`parseMarketListFilter`, **not** `requireWriteMarketCode`) | — | everything |

Public GET uses `parsePublicCountryQuery` from §2. Admin GET omit / TH is the same two-step as banners (named TH then `key:'default'`), never unscoped `findOne`.

`readSet` / `getActive` take a parsed market and load that one document. Active-window evaluation stays `selectActiveAppOpenPopups` / `Asia/Bangkok` (D13).

**Public** `GET /app-open-popups?country=` (`apps/api/src/app-open-popup/app-open-popup.controller.ts` gains `@Query('country')`).

Same table as banners. Old clients with no query keep Thai popups. VN with no VN set → `{ popups: [] }` (and the customer already treats that as "no overlay" — `knowledge/content/banners.md`: "An empty public feed means nothing shows after login"). Present unparseable → `{ popups: [] }`, HTTP 200.

**Admin** `GET/PUT /admin/app-open-popups?market=` (`app-open-popup-admin.controller.ts`)

`fetchAdminAppOpenPopups(market?)` / `saveAdminAppOpenPopups(popups, market?)`. Modal popups page (`/banner/modal-popups`) gains the same four-country selector; **selector reads `?market=` from the URL; default TH**. Cockpit deep-links `/banner/modal-popups?market=VN`. Query key `["admin", "app-open-popups", market ?? "TH"]`. `assertCanMutateGlobal` unchanged. `banner:manage` + `@Roles('support')` unchanged.

**Client** (`apps/app/src/features/appOpenPopup/appOpenPopupApi.ts` + `apps/app/src/components/AppOpenPopupModal.tsx`)

`fetchActiveAppOpenPopups(baseUrl, fetchImpl, regionCode?)` uses `appendWithdrawMarketCountryQueryParam` (D16), not raw `resolveApiCountryParam`.

`AppOpenPopupModal` today: `useEffect([])` calls `consumeAppOpenPopupSlot()` **then** `fetchActiveAppOpenPopups(apiUrl)` with no region. `readStoredRegionSync()` is **null on native** (web `localStorage` only); native persistence is async `readStoredRegion()` → SecureStore (`apps/app/src/i18n/regionStorage.ts`). If the first fetch omits `country`, D5 returns the Thai singleton and the session slot is already consumed, so a later refetch never runs.

Locked algorithm:

1. On mount, **do not** consume the slot yet.
2. Await `readStoredRegion()` (not sync). If `useLocale().region` is already a real picker code, prefer it.
3. Do not render an overlay until that region resolution settles; failure / throw → treat as unknown region.
4. Then `consumeAppOpenPopupSlot()` and GET with the D16 country rule (`VN`/`PH`/`LA`/`TH` append; `TW`/`SEA`/… omit).
5. Unknown region (first-run device, no stored region) **omits** the query (TH). Acceptable residual, called out in the PR body. Do not refetch after first consume.
6. Network / empty → `[]` (existing fail-open). Do not reword `appOpenPopupCopy`.

Tests: `app-open-popup-api.test.ts` (URL), `app-open-popup-modal.render.test.tsx` (stored `VN` → fetch URL includes `country=VN`; stored `TW` → no `country`).

### 4. Unpause 409

**API** (`MarketAvailabilityService.applyPatch`)

After the home-market 409 and before `writeRow`:

```ts
if (dto.withdrawalsEnabled === true) {
  const readiness = (await this.readReadiness()).find((row) => row.market === dto.market);
  if (readiness?.feeRule === 'missing') {
    throw new ConflictException(MARKET_FEE_RULE_REQUIRED_TO_UNPAUSE_MESSAGE);
  }
}
```

Put the message in `packages/contracts/src/market-availability.ts` next to `HOME_MARKET_ALWAYS_LAUNCHED_MESSAGE`, so the panel and the API cannot drift:

```ts
export const MARKET_FEE_RULE_REQUIRED_TO_UNPAUSE_MESSAGE =
  `Cannot resume withdrawals: this market has no withdraw_regions fee rule on the USD lane. Author one in Fee Structure first.`;
```

(Exact copy may name `{market}` like the home-market message.)

`readReadiness` already uses `resolveWithdrawFeeRule(..., 'USD', market)` and `source === 'region'`. TH is `not-required` and never hits this branch. A THB-only VN row still reports `missing` (the Fee form defaulting new regions to THB is why readiness asks the resolver, not `countryCode` alone).

**Do not 409** on:

- `withdrawalsEnabled: false` (pulling the brake)
- `launched` changes
- `feeRule: 'ready' | 'not-required'`

**Mongo / readiness read failure:** let the throw **propagate** (HTTP **500**, no audit row). Same fail-closed as `getAvailability()`. Do **not** catch and convert to `MARKET_FEE_RULE_REQUIRED_TO_UNPAUSE_MESSAGE` — that message is a lie when FeeRate cannot be read. Do **not** skip the gate (a successful `readReadiness` of `missing` is 409; an exception is 500; both refuse `writeRow`). The panel toast is then the generic 500 copy, not the fee sentence; operator retries.

**Audit.** A refused unpause must **not** write `market_availability.withdrawals_changed`. Today's code audits after `writeRow`; throwing before the write preserves that.

**Admin panel.** Confirm dialog stays. On 409, existing `toast.error(getApiErrorMessage)` + `load()`. Additionally disable the switch's off→on direction when `feeRule === 'missing'`, with the same red hint already shown for "Open with no withdrawal fee rule".

**Tests** (new `market-availability.service` spec or extend contract tests):

- VN `withdrawalsEnabled: true` + fee missing → 409, no upsert.
- VN `withdrawalsEnabled: true` + region USD rule → write.
- TH `withdrawalsEnabled: true` → write (`not-required`).
- VN `withdrawalsEnabled: false` + fee missing → write (pause always allowed).
- VN `launched: true` + fee missing → write (launch still advisory).

**Do not flip production VN/PH brakes in this work.**

### 5. Later phases (contract so the cockpit is not a dead end)

These are not in the Phase 0 PRs. The cockpit's data model must not assume they never happen.

#### Phase 1 — Product catalog expansion

Today `APP_CHROME_SLOTS` is four cells. `app-chrome.ts` says "GoGoPass / GoGoTrack stay env-gated outside this file." Phase 1 adds slots to that closed list, still resolved by `resolveAppChrome`:

| Slot | Destinations (closed) | Binary ceiling |
| --- | --- | --- |
| `feature.gogopass` | `hidden` / `live` | `EXPO_PUBLIC_ENABLE_GOGOPASS === "0"` hides in every market |
| `feature.gototrack` | `hidden` / `live` | `resolveGoGoTrackMode` (iOS always hidden; production Android catalog-only unless `EXPO_PUBLIC_ENABLE_GOTOTRACK_CATALOG=1`) |
| `feature.referral` | `hidden` / `live` | none — the build-time referral-reward flag gated nothing after the ฿20 reward was retired and was removed 2026-09-29 |
| `feature.credit_score` | `hidden` / `live` | `EXPO_PUBLIC_ENABLE_CREDIT_SCORE` |
| `feature.missing_order` | `hidden` / `live` | `EXPO_PUBLIC_MISSING_ORDER_EVIDENCE === "1"` **and** web (fail-closed) |

Ceiling rule: admin `live` cannot override a binary hide. Client `resolveMarketGoLinkMode` is the pattern (`envHidden` first). Writes 409 if the destination is unknown (`isKnownChromeDestination`). No 6th tab. No new href. Profile menu already gates `/membership`, `/gototrack`, `/credit-score` via `filterHiddenProfileMenuItems`.

Cockpit country page grows extra feature radios **on `AppMenuPanel`** without a new route. Phase 1 **must ship in one PR**: `APP_CHROME_SLOTS` + `AppChromeFeaturesDto` / `UpdateAppChromeDto` + `resolveAppChrome` + `parsePublicAppChrome` (`apps/app/src/navigation/appChrome.ts` currently hardcodes `bottom_nav_4 | feature.golink | feature.quest | mobile.density` and drops the rest) + `AppMenuPanel` `Draft`. Unknown destinations still 409 via `isKnownChromeDestination`. Phase 0 must not fork a second chrome form that hardcodes four radios.

#### Phase 2 — Home composer

**Identity (locked for the later design, not built now):** one document per market with an ordered closed `modules[]` (replace-set, same shape as popup sets). Not one row per `(market, module_id)`.

Closed library (illustrative, finalized in that design):

`hero_banners` · `top_brands` · `landing_rails` · `categories` · `quest_promo`

Admin orders, shows, hides. Cannot invent a module id. Empty layout = today's TH home order. This is why Phase 0 banner/top-brands/rails stay separate CMS collections with a market key rather than being jammed into chrome slots. **Phase 0 cockpit has no home-layout card** — an implementer must not guess this identity in PR3.

`railId` unique key on `landingrailconfigs` is still global (`landing-rail-config.schema.ts`: "per-market rails reusing a slug arrive with the M2 admin market selector, which widens the unique key"). Phase 2 or the M2 selector must widen to `{ railId, market }` before VN can own its own `trending` slug. Cockpit Phase 0 only **displays** counts; it must not PUT rails in a way that deletes HQ rails (admin.service.ts already scopes `deleteMany` by market when `resolved.kind !== 'legacy'`).

#### Phase 3 — Country registry

New `countries` collection. **Keep launch/brake on `market_availability`** (do not duplicate `launched` on the registry). Registry holds `iso2`, `name`, `timezone`, `locale_ids[]`, `payout_rails[]` (still a closed enum), `fee_lane` (`USD` | `THB`) only. Admin **Create country** inserts a row. It does **not** compile a new binary, does **not** add GCash, does **not** ship a locale pack. **No Create-country button in Phase 0.**

Then delete the compile-time union: `WITHDRAW_MARKETS`, `SUPPORTED_MARKETS`, `LAUNCH_COUNTRY_CODES`, `SEA_ADMIN_REGION.countryCodes`, `LEGAL_LOCALES`, `MARKET_PAYOUT_RAILS`, `MARKET_LABEL` records become registry reads with a fail-closed unknown → not launched (never fold to TH on read).

Phase 0 cockpit iterating `WITHDRAW_MARKETS` is the seam. Do not special-case four `if (market === 'VN')` blocks in the new pages.

#### Phase 4 — Locale packs + popup TZ

`SUPPORTED_LOCALES` today: `en`, `th`, `vi` (`apps/app/src/i18n/locales.ts`). PH/LA/ID/MY packs are data. Popup `bangkokCalendarDay` becomes `calendarDayIn(country.timezone)`. Quest task day buckets stay `Asia/Bangkok` until a dedicated Quest TZ design — **out of this OS**.

#### Phase 5 — Payout rails after #1900

`MARKET_PAYOUT_RAILS` today: TH `bank|promptpay|crypto`; VN/PH/LA `crypto` only. GCash/MoMo are new rails, new settlement accounts, new identifier validators. Trigger is #1900, not Create country. `assertPayoutRailAllowedForMarket` stays the server backstop.

### 6. What the cockpit must not freeze

| Temptation | Why it paints a corner | Instead |
| --- | --- | --- |
| Hardcode four country cards | Phase 3 cannot add SG without a UI rewrite | `WITHDRAW_MARKETS.map` |
| New `GET /admin/markets/summary` that inlines chrome+fee+banners | Second resolver; Phase 1 slots require a new payload version | Compose GETs |
| Store banner occupancy inside `market_app_chrome` | Mixes multipart CMS with chrome cells | `banners.market` |
| Copy top-brands TH ladder onto banners "so VN isn't empty" | The bug Phase 0 exists to fix | Empty VN |
| Put Resume withdrawals on the App menu card | `knowledge/admin/navigation.md` | Separate sections |
| Create-country button in Phase 0 | Implies SG is a form | No button until Phase 3 |
| Home-layout card in PR3 | Forces a guess of `market_home_layout` identity | Phase 2 design picks one document per market with `modules[]` first |

---

## API / Interface Changes

No new Nest controllers in Phase 0. Query params and one 409.

### Public

| Endpoint | Today | Phase 0 |
| --- | --- | --- |
| `GET /offer/banner-home` | no query, `findOne()` | `?country=` D5: omit/`""` = TH two-step; present unparseable = empty |
| `GET /app-open-popups` | no query, key `default` | same D5 as banners (`@Query('country')`) |
| `GET /offer/top-brands?country=` | leaky ladder | **unchanged** (not this bug) |
| `GET /offer/landing-rails?country=` | leaky ladder | **unchanged** |
| `GET /app-chrome?market=` | already strict per market | unchanged |
| `GET /auth/provider-availability?market=` | base⊕overlay | unchanged |

### Admin

| Endpoint | Today | Phase 0 |
| --- | --- | --- |
| `GET/PATCH /admin/market-availability` | advisory fee | PATCH 409 on unpause if `feeRule==='missing'` |
| `GET/PATCH /admin/app-chrome` | per-market | unchanged; cockpit calls it |
| `GET/PATCH /admin/auth-provider-availability?market=` | works; admin UI ignores `market` | cockpit GET **and** PATCH pass `?market=VN`; `/auth-providers` still omits |
| `GET/POST /admin/banner-home` | singleton | `?market=` parsed with `parseMarketListFilter` / `@IsIn(WITHDRAW_MARKETS)` (**not** `requireWriteMarketCode`); `TW`/`SG` **400** on write; GET omit = TH two-step, never `findOne()` |
| `GET/PUT /admin/app-open-popups` | singleton | `?market=` same `WITHDRAW_MARKETS` allowlist; write table in §3 |
| `GET/PUT /admin/top-brands?market=` | exists | cockpit read-only + deep link |
| `GET/PUT /admin/landing-rails?market=` | exists | cockpit read-only + deep link |

`api-route-inventory.spec.ts` path count should be unchanged (query params are not new paths). If the inventory asserts handler arity, update those tests.

### Admin client

```ts
// apps/admin/src/lib/api.ts — existing methods, extra query
getBannerHome(market?: string)
updateBannerHome(..., market?: string) // FormUpdate savePath already a string

// apps/admin/src/lib/appOpenPopupApi.ts
fetchAdminAppOpenPopups(market?: string)
saveAdminAppOpenPopups(popups, market?: string)

// apps/admin/src/lib/api/adminModulesApi.ts
getAuthProviderAvailability(market?: string)
patchAuthProviderAvailability(changes, market?: string)
```

### Customer client

```ts
// homeBanner and popups — D16. Do not use appendCountryQueryParam (sends TW).
appendWithdrawMarketCountryQueryParam("/offer/banner-home", regionCode)
appendWithdrawMarketCountryQueryParam("/app-open-popups", regionCode)
```

### Unpause 409 body

Nest `ConflictException` string, same class as home-market close. Client already displays it. HTTP 409. Do not reuse 503 (that is the maintenance pause in `withdraw-gate.ts` and promises a retry that will not help).

---

## Data Model Changes

### `banners`

| Field | Change |
| --- | --- |
| `market` | optional string, uppercase ISO-2 |
| index | sparse unique `{ market: 1 }` `uniq_banner_home_market` |

Migration: **none**. Untagged production doc = TH. Do not `$set: { market: 'TH' }` in Phase 0 (that would make "untagged" disappear and complicate the dual-match TH read). Optional later backfill is Phase 3 cleanup.

`autoIndex`: follow collection convention. If production relies on explicit migrate scripts (auth overlay, legal singleton), add `scripts/migrate-banner-home-market-index.ts` in the same PR as the schema, dry-run first. Prefer schema index with a boot log like `auth_provider_availability_market_index_ready` if that is cheaper and consistent with `market_app_chrome` (which declares the unique index on the schema).

### `app_open_popup_sets`

| Field | Change |
| --- | --- |
| `market` | optional string |
| `key` | still unique. Legacy `'default'`. New markets `'VN'` / `'PH'` / `'LA'` |
| index | sparse unique `{ market: 1 }` |

Migration: **none**. Second document appears on first VN save.

### `market_availability`

No schema change. Behaviour change on PATCH only.

### Not in Phase 0

`market_app_chrome`, `auth_provider_availability`, `topbrandconfigs`, `landingrailconfigs`, `feerates`, legal documents, `countries` registry.

### Preview Mongo

Any index script must read the database name from `MONGO_URI`. Preview is `test`. Do not target a hardcoded `gogocash`.

---

## Alternatives Considered

### A. New `GET /admin/markets/:iso2` aggregate (rejected for Phase 0)

Would return availability + chrome + auth + banner occupancy in one payload.

- **Pros:** one round trip; easier loading spinner.
- **Cons:** second resolver to keep in sync with five services; Phase 1 slot additions version the aggregate; native admin would need a new capability for a read that is already viewer-tier on each piece.
- **Tradeoff:** a few extra GETs on a superadmin page vs a frozen façade.

### B. Copy `findMarketContentDocument` onto banners (rejected)

- **Pros:** VN home never looks "broken" empty.
- **Cons:** this is the leak. Founder lock: empty VN = no banners, NOT TH leak.

### C. Per-slot `market` on the five banner images inside one singleton (rejected)

- **Pros:** no second document.
- **Cons:** a VN save would still load/write the Thai slot row; two operators collide; public filter becomes a projection nightmare; popups are a replace-set of three, not five slots.

### D. 409 on launch-without-fee as well as unpause (deferred)

- **Pros:** would have blocked the original PH-open-with-no-fee mistake.
- **Cons:** launch placement does not move money; TH-style "open now, author fee before unpause" is the current operator workflow (panel copy already says so). Unpause is the gate that matches the blast radius. Revisit if someone opens LA and forgets the fee — the 409 still catches the brake.

### E. Put the cockpit on `/market-availability` and nest chrome as tabs (rejected)

- **Pros:** no new route.
- **Cons:** Availability is a money table. Tabs of Quest placement next to Resume withdrawals violate `knowledge/admin/navigation.md`. New `/markets` is the tenant noun Phase 3 will keep.

### F. Client sends `?country=` for every picker code vs server `toMarket` fold (rejected)

- **Pros:** one helper (`appendCountryQueryParam`) for banners, popups, top-brands, and offers.
- **Cons:** picker includes `TW, CN, JP, SG, MY, ID, SEA` (`packages/brand-shell/src/navigation.ts`). D5 would **blank** those homes. Server `toMarket` would fold them to TH and re-leak VN on typos. **D16** is the chosen pair: client omit unless `WITHDRAW_MARKETS`; server strict when a query is present.

---

## Security & Privacy Considerations

| Threat | Severity | Mitigation |
| --- | --- | --- |
| Operator unpauses VN/PH/LA with no USD fee rule; members file withdrawals the ledger cannot price | **High** | 409 in `applyPatch` before write; panel disable; confirm dialog remains. Global `WITHDRAWALS_ENABLED` still wins. |
| Cockpit exposes payout switches to `editor` | **High** | Same `adminUsers:manage` / API `@Roles('superadmin')` as today. **Must add the `/markets` prefix** — missing prefix is ungated (`permissionForRoute` → `null`), not `/403`. |
| Native admin session PATCHes market availability | **High** | Capability declared, approvals artifact empty (`ADMIN_NATIVE_WRITE_CAPABILITIES.MARKET_AVAILABILITY_WRITE`). Do not approve in this work. |
| Public `?country=VN` used to probe other markets' unpublished banners | **Low** | Banners/popups are marketing artwork, already unauthenticated (same as today's singleton). Disabled/out-of-window slots stay server-filtered. Do not add auth to public banner GET. |
| Admin `?market=TW`/`SG`/`VNM` written as a banner/popup doc (or folded to TH) | **High** | Banner/popup write allowlist is `parseMarketListFilter` / `@IsIn(WITHDRAW_MARKETS)`, **not** auth `requireWriteMarketCode` (that accepts any ISO-2, including `TW`/`SG`). Present non-launch code → **400**, never TH and never a stray `market:'TW'` doc. PR1 tests `TW` / `SG` / `VNM` / `vietnam` → 400 and zero writes. Public **read** of those values stays empty (D5), not 400. |
| Country-page social login Save omits `?market=` | **High** | D10: country page PATCH always includes `?market=`. Query key includes market so `/auth-providers` is not poisoned. PR3 tests the PATCH URL. |
| Country-scoped admin writes HQ banners by omitting `?market=` | **Medium** | Keep `assertCanMutateGlobal`. Omit = TH doc only, still global. |
| iOS 4.8 illegal overlay saved from the country page | **High** | Existing resolved-matrix 409 + client coerce. Country page must evaluate iOS against base⊕overlay, which `applyPatch` already does when `market` is set. |
| Preview index build against empty `gogocash` db | **High** | Never append `/gogocash` to preview `MONGO_URI`. Scripts use the URI's db name. |

Input validation: `UpdateMarketAvailabilityDto.market` already `@IsIn(WITHDRAW_MARKETS)`. Banner/popup admin `?market=` uses that **same** allowlist on write (`parseMarketListFilter` / `@IsIn(WITHDRAW_MARKETS)`). Public read uses `parseMarketListFilter` and returns empty rather than 400. Auth overlay keeps `requireWriteMarketCode` (ISO-2, including TW overlay rows) — do not copy that helper onto banners.

No new PII. Legal markdown is not shown on the cockpit (count only).

---

## Observability

- Reuse `AdminActivityService` rows already written on launch/brake/chrome/auth changes. Unpause 409 is **not** an activity row (no state change). Rely on Nest HTTP logs + existing error reporting.
- Optional structured log on 409: `market_availability.unpause_rejected market=LA reason=fee_missing` (no PII). Add only if `apps/api` already logs similar conflicts (auth 4.8). Do not invent a metrics backend.
- Banner/popup upsert: no new money metric. Media upload stays on `StoredMediaService`.
- Alerting: none new. A spike of 409s on `PATCH /admin/market-availability` is an operator education issue, not an incident.

---

## Rollout Plan

Feature flags: **none** for Phase 0 API behaviour. Strict banner match is correct for old and new clients: old clients omit `country` and keep TH. New clients send `country=VN` and stop leaking. There is no half-open state that needs `EXPO_PUBLIC_*`.

### Order

1. **PR1** API + admin + customer banner/popup market-key. Deploy API **before** or **with** the customer app. If the app ships first, `?country=VN` hits an API that ignores the query and still returns TH — leak continues, no crash. If API ships first, old app omits the query — TH unchanged. Safe either order; leak fix needs **both**.
2. **PR2** unpause 409. Independent. Ship anytime. Does not unpause anyone.
3. **PR3** cockpit + redirects. Depends on PR1 for honest VN banner counts; can ship after PR2 even if PR1 lags, with banner section still showing the singleton (label it TH). Prefer PR1 first so the cockpit never screenshots the leak.

### Staged proof

1. Staging API: create a VN banner doc; `GET /offer/banner-home?country=VN` returns it; `?country=TH` does not; omit returns TH/untagged.
2. Staging app with `NEXT_PUBLIC`/`EXPO` pointing at that API: region VN → no Thai hero if VN empty.
3. Staging admin: `/markets/LA` → Resume withdrawals → 409 (fee missing). `/markets/TH` → pause/unpause still works.
4. Production API then app. Do not author VN banners in the same PR as the schema unless HQ supplies artwork. Empty VN is the success condition.
5. Cockpit on production after the GETs are live.

### Rollback

- PR1 API: revert. Old app + new API without `market` field: two-step TH read still finds untagged. New app + reverted API: `?country=VN` ignored, TH leak returns (pre-Phase-0). Acceptable rollback.
- Dropping the sparse unique index is optional on revert; leftover `market` fields are inert.
- PR2: revert `applyPatch` gate. Panel disable is UX-only.
- PR3: revert redirects; restore sidebar children. Old URLs work.

### Residual until store update / later PRs

- Installed VN clients that never send `?country=` still receive TH banners/popups. Same class as every public query we have added (`top-brands` was the same). Call it in the PR body. Not a Phase 0 blocker.
- First-run native with **no** stored region omits `country` (TH popup) once per session — Issue 6 locked residual.
- Specific-page banners stay global (`unique` on `target` only).
- Native admin (`apps/admin-native/src/api/bannerSlotApi.ts`, `appOpenPopupApi.ts`) remains **TH-only** for banners/popups until a later native PR. Omit = TH. Native `MARKET_AVAILABILITY_WRITE` / `APP_CHROME_WRITE` approvals stay empty.
- Top-brands / landing-rails still inherit TH when VN is empty (accepted merchandising).

---

## Risks

| Risk | Severity | Mitigation |
| --- | --- | --- |
| Two banner docs for TH (untagged + `market:'TH'`) after an operator saves TH explicitly | Medium | **Two-step read** (named TH then untagged), not `$or`. **Locked default:** admin TH writes the document GET would return; `$setOnInsert` does not stamp `market`. VN/PH/LA always stamp `market`. Revisit stamp-TH in Phase 3. |
| `findOne()` order if two untagged banner docs exist (legacy hazard already true) | Medium | Do not introduce a second untagged write path. Unique sparse on `market` does not protect untagged duplicates. Out of scope to unique the collection for `market:null`. |
| Unique `key` on popups vs unique `market` | Low | Filter `{ key: code, market: code }` and `$set` both. Ban `setDefaultsOnInsert` on named-market upserts. Never upsert VN onto `key:'default'`. |
| Landing-rails / top-brands still leak TH into empty VN home | Medium (accepted) | Distinct merchandising choice. Cockpit copy says so. Not Phase 0. |
| Specific-page banners still global | Low | Out of Phase 0 (D11). |
| Native admin banner/popup clients stay singleton | Low | Residual; omit = TH. Later native PR. |
| Mock PH `feeRule:'missing'` vs production PH fee authored | Low | Keep mock PH `missing` for the disable-switch demo. PR2 mock PATCH **must** 409 with `MARKET_FEE_RULE_REQUIRED_TO_UNPAUSE_MESSAGE`. Real-API proof stays mandatory. |
| `filterNav` collapsing Markets to a link named "Markets" | Low | Desired. Tests on `AppSidebarContent` if they snapshot children. |
| Quest tab 409 vs unpause 409 copy confused in toasts | Low | Different messages, already `getApiErrorMessage`. |

---

## Open Questions

Phase 0 is implementable with the locked defaults below. Nothing here blocks PR1–PR3.

1. **Stamp `market:'TH'` on the legacy banner/popup docs?** Locked: **no** in Phase 0 (untagged = TH). Revisit as a backfill in Phase 3 when the registry exists.
2. **Market-key specific-page banners?** Locked: **no** in Phase 0. Revisit Phase 1 if VN `/brand` still shows Thai directory artwork.
3. **409 on launch-without-fee?** Locked: **no** in Phase 0 (D7). Revisit if LA is opened without a USD row.
4. **Catalog-empty unpause gate?** Locked: **out**. Revisit with a dedicated catalog-readiness design.
5. **Should `/app-menu` redirect to `/markets/TH` instead of `/markets`?** Locked: **index**. Operators running PH chrome should not land on Thailand's editor.
6. **Client `?country=` for TW/SG/…?** Locked: **D16** — omit (today’s TH public read). Do not blank those homes. Do not `toMarket` fold.

---

## References

- `packages/contracts/src/market-withdraw.ts` — `WITHDRAW_MARKETS`, rails, `toWithdrawMarket` fold, `resolveWithdrawFeeRule`
- `packages/contracts/src/market-availability.ts` — `HOME_MARKET`, resolve/launch/brake, no fold on unknown
- `packages/contracts/src/app-chrome.ts` — slots, launch seed VN/PH Favorites, Home/Wallet/Profile lock
- `packages/contracts/src/auth-provider-availability.ts` — absent = no opinion, iOS 4.8
- `apps/api/src/utils/market.ts` — `toMarket` vs `parseMarketListFilter`
- `apps/api/src/market-availability/market-availability.service.ts` — advisory `MarketReadiness`
- `apps/api/src/withdraw/withdraw-gate.ts` — fail-closed availability parameter
- `apps/api/src/offer/offer.service.ts` — `getBannerHome` singleton; `findMarketContentDocument` leaky ladder (do not reuse)
- `apps/api/src/offer/schemas/banner.schema.ts` — no market today
- `apps/api/src/offer/schemas/top-brand-config.schema.ts` / `landing-rail-config.schema.ts` — `market` + leaky ladder comments
- `apps/api/src/app-open-popup/*` — singleton `default`, Asia/Bangkok
- `apps/api/src/auth-provider-availability/*` — `(platform, provider, market)` overlay
- `apps/api/src/legal-documents/legal-document.service.ts` — variants optional; signup BASE
- `apps/admin/src/components/market/MarketAvailabilityPanel.tsx` / `AppMenuPanel.tsx`
- `apps/admin/src/layout/AppSidebarContent.tsx` — Markets group
- `apps/admin/src/lib/rbac/geoScope.ts` — `LAUNCH_COUNTRY_CODES`
- `apps/app/src/account/customerAccountResourceEndpoints.ts` — `homeBanner` vs `topBrand`
- `apps/app/src/navigation/appChrome.ts` — GoLink env ceiling; `parsePublicAppChrome` slot union
- `apps/app/src/features/appOpenPopup/appOpenPopupApi.ts`
- `apps/app/src/components/AppOpenPopupModal.tsx` — `consumeAppOpenPopupSlot` then fetch, no region today
- `apps/app/src/i18n/regionStorage.ts` — `readStoredRegionSync` null on native
- `packages/brand-shell/src/navigation.ts` — picker includes TW/SG/MY/ID/CN/JP/SEA
- `apps/admin/src/lib/marketFilter.ts` — third `MARKET_LABEL` copy
- `apps/admin/src/lib/mockApiCore.ts` — home-market 409 mirrored; unpause 409 not yet
- `apps/api/src/quest-task-engine/quest-task-progress.service.ts` — Quest TZ `Asia/Bangkok` ~L1497
- `knowledge/admin/app-menu.md`, `knowledge/admin/navigation.md`, `knowledge/admin/mock-mode.md`
- `knowledge/delivery/kill-switches.md` — retired `LAUNCHED_MARKETS`
- `knowledge/delivery/environments.md` — preview db `test`
- `knowledge/content/banners.md` — empty popup feed = nothing shows
- `docs/superpowers/specs/2026-08-22-tracking-liveness-admin.md` — house spec tone
- GitHub epic #1889 (SEA; stays open through Laos). #1900 (payout-rail trigger, Phase 5). Do not close either here.

---

## PR Plan

Phase 0 is three PRs. Later phases are subsequent PRs and are not started here.

### PR1 — `feat(cms): market-key home banners and app-open popups`

**Depends on:** nothing.

**Files / components**

- `apps/api/src/offer/schemas/banner.schema.ts` — `market` + sparse unique index
- `apps/api/src/offer/offer.service.ts` / `offer.controller.ts` (`@Query('country')`) / `offer.service.spec.ts` / `offer.controller.spec.ts` — `getBannerHome(country)` two-step TH, strict VN
- `apps/api/src/admin/admin.service.ts` / `admin.controller.ts` — `GET/POST /admin/banner-home?market=` through existing `updateBanner` filter/identity; never `filter: {}`
- `apps/api/src/app-open-popup/schemas/app-open-popup.schema.ts`
- `apps/api/src/app-open-popup/app-open-popup.controller.ts` — public `@Query('country')`
- `apps/api/src/app-open-popup/app-open-popup-admin.controller.ts` — admin `@Query('market')`
- `apps/api/src/app-open-popup/app-open-popup.service.ts` + specs — write table in §3; no `setDefaultsOnInsert` on named-market upserts
- `apps/admin/src/lib/bannerAdminSurfaces.ts` — `queryKey`/`fetchPath` include market; `/banner` selector reads `?market=`
- `apps/admin/src/components/banner/FormUpdate.tsx`, home banner page, modal-popups page
- `apps/admin/src/lib/appOpenPopupApi.ts` — `market?` on GET/PUT
- `apps/admin/src/lib/mockApiCore.ts` — mock banner/popup per market **and** tests that untagged is not returned for VN (still not proof)
- `apps/app/src/account/customerAccountResourceEndpoints.ts` — `appendWithdrawMarketCountryQueryParam` + `account-resource-request.test.ts`
- `apps/app/src/features/appOpenPopup/appOpenPopupApi.ts` + `app-open-popup-api.test.ts`
- `apps/app/src/components/AppOpenPopupModal.tsx` + `app-open-popup-modal.render.test.tsx` — await `readStoredRegion()`, D16 query, do not reword `appOpenPopupCopy`
- `apps/app/src/i18n/regionStorage.ts` — used, not rewritten
- `knowledge/content/banners.md` — market-key, empty VN, public `?country=`, D16
- Do **not** touch `packages/i18n/messages/*` or `apps/app/src/messages/mobile-overlay.*`

**Description.** Close the Thai-artwork leak. Untagged = TH. Empty VN = empty. Client omits `country` for TW/SG/MY/ID/CN/JP/SEA. Do not use `findMarketContentDocument`. Do not use `appendCountryQueryParam` for banners/popups.

**Acceptance / proof**

- API test: untagged banner returned for omit / `""` / `TH` (two-step named then untagged); not returned for `VN`.
- API test: VN-tagged banner returned only for `country=VN`.
- API test: public `country=SG` / `TW` / `vietnam` → `null` / `{ popups: [] }` (200, not 400).
- API test: admin POST `?market=VN` does not mutate the untagged doc.
- API test: admin POST without market does not mutate a VN doc.
- API test: admin POST/PUT `?market=TW`, `?market=SG`, `?market=VNM`, and `?market=vietnam` → **400**, zero writes (untagged and VN docs unchanged). Proves the allowlist is `WITHDRAW_MARKETS`, not auth `requireWriteMarketCode`.
- API test: popup PUT `?market=VN` does not mutate `key:'default'`; PUT without market does not mutate VN; named-market upsert does not insert `key:'default'`.
- App test: `homeBanner` + `regionCode:'VN'` → `/offer/banner-home?country=VN`; `'TW'` and `'SEA'` → no `country` param.
- App test: popup fetch D16; modal with stored `VN` includes `country=VN` in the fetch URL.
- Manual on **real** staging API (not `/api/mock`): VN region home shows no Thai hero when VN banners are empty; TW region still shows TH banners.

### PR2 — `fix(markets): 409 unpause when withdraw fee rule is missing`

**Depends on:** nothing (can parallel PR1).

**Files / components**

- `packages/contracts/src/market-availability.ts` — `MARKET_FEE_RULE_REQUIRED_TO_UNPAUSE_MESSAGE`
- `apps/api/src/market-availability/market-availability.service.ts` — gate in `applyPatch` (after home-market 409, before `writeRow`); readiness throw → 500
- `apps/api/src/market-availability/market-availability.contract.spec.ts` (or new service spec) — 409 message **is** the exported constant (same pattern as `HOME_MARKET_ALWAYS_LAUNCHED_MESSAGE`)
- `apps/admin/src/components/market/MarketAvailabilityPanel.tsx` — disable off→on when `feeRule==='missing'`; keep confirm + toast
- `apps/admin/src/lib/mockApiCore.ts` — PATCH `/admin/market-availability`: if `withdrawalsEnabled === true` and mock readiness is `missing`, 409 with `MARKET_FEE_RULE_REQUIRED_TO_UNPAUSE_MESSAGE`. Keep mock PH `feeRule: 'missing'`.
- `apps/admin/src/lib/api.ts` — comment on `MarketReadiness`: unpause is now enforced, launch still advisory
- `knowledge/admin/fee-structure.md` — one line that Availability unpause requires a USD region rule

**Description.** Turn advisory `feeRule==='missing'` into a ConflictException on `withdrawalsEnabled: true`. Do not change production VN/PH brake rows. Do not 409 launch. Mirror the 409 in mock.

**Acceptance / proof**

- Service test matrix in §4.
- Contract test: 409 body equals `MARKET_FEE_RULE_REQUIRED_TO_UNPAUSE_MESSAGE`.
- Mock PATCH unpause PH (fee missing) → 409, mock row unchanged.
- Panel: LA (or any missing) Running switch cannot enable; 409 path still covered if the client sends it.
- Real API: attempt unpause on a market whose `readReadiness` is missing → 409, row unchanged. TH unpause still 200. Do not unpause production VN/PH.

### PR3 — `feat(admin): markets cockpit composing availability, chrome, and CMS`

**Depends on:** PR1 for honest banner/popup occupancy; PR2 for unpause UX on the country page. Can start UI against current GETs.

**Files / components**

- `apps/admin/src/app/(admin)/(others-pages)/markets/page.tsx`
- `apps/admin/src/app/(admin)/(others-pages)/markets/[iso2]/page.tsx`
- `apps/admin/src/components/market/*` — index table, country workspace (counts + deep links for CMS; no embedded banner/popup editor; **no home-layout card**)
- `apps/admin/src/lib/marketFilter.ts` — export `MARKET_LABEL`; replace copies in `MarketAvailabilityPanel.tsx` and `AppMenuPanel.tsx`
- Reuse `MarketAvailabilityPanel` row controls and `AppMenuPanel` editor (parameterize selected market; do not fork a four-radio form)
- `apps/admin/src/components/auth-provider-config/AuthProviderAvailabilityMatrix.tsx` — `market` prop; `queryKey` includes `market ?? "base"`
- `apps/admin/src/lib/api/adminModulesApi.ts` — `getAuthProviderAvailability(market?)` / `patchAuthProviderAvailability(changes, market?)`
- `apps/admin/src/app/(admin)/(others-pages)/market-availability/page.tsx` → `redirect("/markets")`
- `apps/admin/src/app/(admin)/(others-pages)/app-menu/page.tsx` → `redirect("/markets")`
- `apps/admin/src/layout/AppSidebarContent.tsx` — Markets → `/markets`
- `apps/admin/src/lib/rbac/permissions.ts`, `permissionCatalog.ts`, `permissions.test.ts` — `/markets` (keep old paths in v1). Do not edit `proxy.ts`.
- `knowledge/admin/navigation.md`, `knowledge/admin/app-menu.md`

**Description.** One cockpit, four compile-time countries, existing writes. Redirects in v1. No new Nest routes. No Create country. No home-layout card.

**Acceptance / proof**

- Superadmin opens `/markets`, sees four rows from `WITHDRAW_MARKETS` in declaration order, TH home-locked.
- `/markets/VN` shows chrome + availability for VN; Save chrome calls `PATCH /admin/app-chrome` with `market:'VN'` only.
- `/markets/VN` Save social login calls `PATCH /admin/auth-provider-availability?market=VN` with only pending cells; omit `market` never. Unparseable market on PATCH stays 400.
- Opening `/markets/VN` then `/auth-providers` still shows the **base** matrix (query key `"base"`), not VN resolved.
- CMS section deep-links `/banner?market=VN` and `/banner/modal-popups?market=VN`; occupancy query keys include market.
- `/markets/SG` redirects to `/markets` (no TH fold).
- `/market-availability` and `/app-menu` land on `/markets`.
- `permissionForRoute("/markets")` and `permissionForRoute("/markets/VN")` are `adminUsers:manage`; viewer → `/403`; `/market-availability` and `/app-menu` still resolve.
- Sidebar no longer lists Availability + App menu as siblings.
- Real API: cockpit unpause on fee-missing market 409s (PR2). VN banner count empty when PR1 VN doc absent.

### Later PRs (not Phase 0)

| Title | Depends | Note |
| --- | --- | --- |
| `feat(chrome): per-market gogopass/gototrack/referral/credit_score/missing_order slots` | Phase 0 cockpit | Phase 1. `EXPO_PUBLIC_*` ceiling. No 6th tab. |
| `feat(home): market_home_layout closed module composer` | Phase 1 | Phase 2. Widen landing `railId` unique key first if VN reuses slugs. |
| `feat(markets): countries registry and create-country` | Phase 2 | Phase 3. Deletes compile-time enum. Still cannot invent rails. |
| `feat(i18n): country locale packs and popup timezone` | Phase 3 | Phase 4. Quest TZ remains Asia/Bangkok. |
| `feat(withdraw): new payout rails after #1900` | #1900 | Phase 5. Not GCash/MoMo until that trigger. |

---

**Decision needed: none — proceeding with the locked Phase 0 path (strict CMS market-key, unpause 409, compose-only cockpit).**
