---
type: Policy
title: GA4 web telemetry
description: Consent-gated GA4 gtag wiring on customer web — measurement id, Consent Mode, Admin Tasks posture, and the initial page_view race.
tags: [audience:internal, platform, analytics]
timestamp: 2026-09-04T15:45:00Z
---

# GA4 web telemetry

Customer-app **web** can emit product measurement to Google Analytics 4.
PostHog remains the primary product-analytics store — see
[posthog-telemetry](./posthog-telemetry.md). GA4 is a separate marketing
destination and must never be treated as money-path truth.

## Production status (verified 2026-09-04)

| Check | Result |
| --- | --- |
| Railway `@gogocash/mobile` / production `EXPO_PUBLIC_GA4_MEASUREMENT_ID` | Set (`G-…`, length 12) — matches web stream **gogocash-web** on property **gogocash-7518f** (`516488620`), account GoGoCash `363654959` |
| Live streams on `516488620` | `gogocash-web` (receiving), `gogocash-android`, `GoGoCash iOS` — orphan Firebase web stream `15716183648` deleted |
| Live `app.gogocash.co` web export bundle | Same measurement id inlined; gtag loader present |
| Consent gate | Before Accept: no gtag. After Accept: gtag.js + `google-analytics.com/g/s/collect` |
| Realtime | Green (consented web traffic: page_view / scroll / engagement) |
| Enhanced measurement | **ON** (all 7 web events) on gogocash-web |
| Key events | `affiliate_link_opened`, `complete_registration` marked key (plus existing auto detections) |
| Data retention | Event + user data **14 months**; reset on new activity ON |
| Reporting identity | Blended (User-ID first) — already on; left unchanged |
| Google signals | **OFF** — leave off |
| Search Console | `sc-domain:gogocash.co` linked to live **gogocash-web** on `516488620` (moved from dormant `499367236` on 2026-09-04) |
| Google Ads link | Live property linked to Ads customer `…9862` (Personalized Advertising Enabled at product-link level; client still denies ad_storage / `allow_ad_personalization_signals`) |
| API Measurement Protocol | Off (`GA4_MEASUREMENT_PROTOCOL_*` unset) — keep off unless a conversion backfill is approved |
| Native Firebase Analytics SDK | Not wired — checklist app-stream tasks do not apply |

### Account hygiene (2026-09-04)

Audit rule: do **not** trash on a 7-day zero alone — widen to year-to-date before delete.

| Property | ID | Action |
| --- | --- | --- |
| gogocash-7518f | `516488620` | **LIVE** — keep; SC + Ads `…9862` intact; Google signals OFF |
| GoGoCash | `499367236` | Ads unlink done; **keep** — YTD ~5.1K users / 599K events (legacy web) |
| landing-page-4ae23 | `530146057` | Ads unlink done; **keep** — YTD data + Firebase link to `landing-page-4ae23` |
| gogocash-app-staging | `530325945` | Left — staging-named streams |
| abdull-b03b4 | `518271839` | Inventoried — YTD 1 user / 20 events (single test); no SC/Ads; **keep** unless founder re-trashes |
| gogocash-acp | `517635730` | Trash (final delete ~2026-10-09) — re-check YTD before purge |
| landing-page-4ae23 | `528949745` | Trash (final delete ~2026-10-09) — re-check YTD before purge |

Only the live property should feed Google Ads now (stale Ads links removed from `499367236` and `530146057`).

The GA Admin **Tasks** wizard can stay at ~9/13 even with live Realtime —
the board often stays gated on "Set up data collection". Prefer Realtime and
Admin settings over the checklist score.

Client `gtag("config", …)` always re-asserts `GTAG_PRIVACY_CONFIG`
(`allow_google_signals: false`, `allow_ad_personalization_signals: false`,
`send_page_view: false`) from `gtagLoader.ts` — including identify/reset.

## When it loads

`AppProviders` registers the `"GA"` analytics-bus adapter only when **all** of
these are true:

1. `EXPO_PUBLIC_GA4_MEASUREMENT_ID` resolves to a non-empty
   `gaMeasurementId` (`apps/app/src/config/env.ts`, inlined at Expo export /
   Railway web build)
2. Cookie consent grants `marketing_analytics`
3. The app shell is ready (`appReady`)

Otherwise the adapter is unregistered and Consent Mode stays denied.

The analytics bus also gates destination `"GA"` through
`DESTINATION_CONSENT_PURPOSE → marketing_analytics` — denying marketing stops
bus events even if gtag.js is already injected.

## Loader contract (`gtagLoader.ts`)

| Step | Behavior |
| --- | --- |
| Bootstrap | `ensureGtagLoaded` injects gtag.js once, queues Consent Mode **default denied** before config |
| Consent sync | `updateGtagAnalyticsConsent` sets `ga-disable-<id>` + Consent Mode update; advertising storage stays denied; re-asserts `GTAG_PRIVACY_CONFIG` |
| Config / identity | `configureGtagMeasurement`, adapter `identify` / `reset`, and consent sync all spread `GTAG_PRIVACY_CONFIG` then optional `user_id`; config also emits one vendor `page_view` |

`window.gtag` must push the array-like `arguments` object into `dataLayer`.
A normal rest-params `Array` is silently ignored by gtag.js — do not "simplify"
the stub.

## Initial page_view race

`RouteAnalyticsTracker` can fire the typed landing event **before** the GA
adapter is registered (parent effect order). That is why
`configureGtagMeasurement` emits exactly one vendor `page_view` after config.
Later route changes continue through the bus → adapter `track` path.

## GA Admin Tasks posture

Do not clear the Tasks checklist by flipping toggles that fight the client
contract. PostHog owns product funnels; GA4 is marketing measurement only.

| Admin task | Decision | Why |
| --- | --- | --- |
| Set up data collection | Done in product — prove via Realtime after Accept | Railway id + consent-gated gtag already ship |
| Turn on Google signals | **Skip / leave off** | Client sets `allow_google_signals: false`; ad_storage stays denied |
| Create audiences | Defer | Prefer PostHog cohorts for product; GA audiences only if Ads needs them |
| Enable enhanced measurement | **Done** on gogocash-web (all 7) | Scroll / outbound / site-search; no Ads linkage required |
| Connect Search Console | **Done** on live `gogocash-web` | Moved from dormant `499367236` → `516488620` on 2026-09-04 |
| Connect Google Ads / Optimize advertising | Linked on live property (`…9862`) | Product link exists; client still denies ad_storage / ad personalization signals |
| Add first-party data / User-ID | Done (Blended + live `user_id`) | Client already sends `user_id` on identify |
| Key events | Done for money+signup | `affiliate_link_opened`, `complete_registration` |
| Data retention | Done — 14 months | Event data raised from 2 months |
| Fix data issues | None detected | Ignore checklist score while Realtime is green |

## Constraints

- Web only (`Platform.OS === "web"`). Native does not load gtag.
- Measurement id is build-time (`EXPO_PUBLIC_*`). Changing it requires a web
  rebuild / OTA-incapable env change — see [ota-vs-native](../delivery/ota-vs-native.md).
- Accepting the cookie banner grants both `product_analytics` and
  `marketing_analytics` today (`CustomerCookieConsentBanner`).
- Preview (`gogocash-app-preview`) does not set a GA4 measurement id — do not
  point preview at the production property without an explicit decision.

## Source

- `apps/app/src/providers/AppProviders.tsx`
- `apps/app/src/analytics/destinations/gtagLoader.ts`
- `apps/app/src/analytics/destinations/ga4.ts`
- `apps/app/src/analytics/bus.ts`

## Related

[posthog-telemetry](./posthog-telemetry.md),
[pdpa-consent](../compliance/pdpa-consent.md)
