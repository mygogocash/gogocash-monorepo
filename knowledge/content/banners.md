---
type: Entity
title: Banners and popups
description: Banners and CMS Modal popups (image) are stored on the API (Mongo); hardcoded post-login text intro retired.
tags: [audience:internal, content]
timestamp: 2026-11-06T00:00:00Z
---

# Banners and popups

## Banners — durable

Home banners live in the Mongo **`banners`** collection, including the `link_*`
fields. They survive a restore from a database dump.

Home hero banners are market-keyed for **CMS tenants** (TH / VN / PH / LA /
ID / MY / MM). Empty Vietnam (and the other tenants except TH) is empty — it
does **not** inherit Thai artwork. ISO-seed picker chrome (US / FR / …) and
SG / TW / CN / JP / SEA keep today's Thai public read so a Mac on `en-US`
cannot blank the home hero.

Public `GET /offer/banner-home?country=` and admin `GET/POST
/admin/banner-home?market=` use registered CMS markets. Untagged legacy rows
are Thailand. The customer app appends `country` only for CMS tenants. The
API does the same Thai fallback when an old client still sends `?country=US`.
Specific-page banners follow the same country query helper.

## Modal popups — server-backed replace-set

Admin **Modal popups** are stored via `PUT /admin/app-open-popups?market=` in
Mongo collection **`app_open_popup_sets`**. The Thai singleton stays
`key: 'default'`. Named markets use `{ key, market }` equal to the ISO-2 (no
`setDefaultsOnInsert` on those upserts). The public feed is
`GET /app-open-popups?country=` and returns only **customer-visible** rows:
enabled, in the Asia/Bangkok schedule window, and with at least one artwork URL.
Same country policy as home banners: empty VN is `{ popups: [] }`; US/FR/SG
keep the Thai public set.

### Platforms (#5117)

Each popup carries a **`platforms`** list of `web`, `ios` and `android`
(`web` is every browser, including the LINE mini-app). Admin Save requires at
least one. A stored row with no `platforms` field reads as every platform; a
lone known string such as `"web"` reads as that one platform; any other value
(`null`, an unknown string) reads as none.

The public feed takes an optional **`platform`** query
(`GET /app-open-popups?country=&platform=ios`) and returns only popups whose
list includes it. Any other value is a 400. The customer app sends its platform
and also drops any popup not marked for it.

**User-Agent fallback** (founder decision, 6 Nov 2026, replacing the issue's
"no platform returns every popup" rule): app builds installed before #5117 send
no `platform`, so when the query is absent the API reads the `User-Agent`
(`appOpenPopupPlatformFromUserAgent` in `apps/api/src/app-open-popup`), first
match wins:

| User-Agent                                                                               | Treated as                    |
| ---------------------------------------------------------------------------------------- | ----------------------------- |
| contains `Mozilla/` (any browser, LINE, in-app)                                          | every active popup, as before |
| contains `CFNetwork` or `Darwin/` (React Native iOS)                                     | `ios`                         |
| exactly `GoGoCash/<version>`, e.g. `GoGoCash/1.0.12` (React Native 0.88 Android default) | `android`                     |
| contains `okhttp` (older Android builds)                                                 | `android`                     |
| anything else, or none                                                                   | every active popup, as before |

The app sets no User-Agent of its own. On Android, React Native 0.88 derives
`<app label>/<versionName>` (`NetworkingModule.kt`, `createDefaultUserAgent`),
so 1.0.11 and 1.0.12 send `GoGoCash/1.0.11` and `GoGoCash/1.0.12`; only that
whole string matches, so `GoGoCash/1.0.12 extra` or `NotGoGoCash/1.0` gets every
popup. An explicit valid `platform` always wins over the User-Agent. Nothing is
logged per request.

There is **no revision history** — each Save replaces the whole set (max 3).
Edit on `/banner/modal-popups`; audit status on `/banner/popup-history`
(labeled **Popup status**).

Enabled without artwork is rejected on Save (admin + API). Draft by leaving
**Enabled** unchecked until images are uploaded.

### Only home promo overlay (#1116)

These image Modal popups are the **only** customer home promo overlay. The old
hardcoded post-login text card ("Every Purchase Pays You Back.") was retired —
it was never CMS-editable. An empty public feed means nothing shows after
login. Saves must hit the real API (`NEXT_PUBLIC_API_URL` set); admin mock mode
never reaches the customer app.

## Home promo rails

`Travel Deals` and `Makeup Must Have` stay **hidden on production customer
hosts** (`gogocash.co`, `www`, `app`, `beta`) via `homePromoVisibility`.
