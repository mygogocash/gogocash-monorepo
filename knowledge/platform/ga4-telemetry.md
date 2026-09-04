---
type: Policy
title: GA4 web telemetry
description: Consent-gated GA4 gtag wiring on customer web — measurement id, Consent Mode, Admin Tasks posture, and the initial page_view race.
tags: [audience:internal, platform, analytics]
timestamp: 2026-09-04T00:00:00Z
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
| Live `app.gogocash.co` web export bundle | Same measurement id inlined; gtag loader present |
| Consent gate | Before Accept: no gtag. After Accept: gtag.js + `google-analytics.com/g/s/collect` |
| Realtime | Green (consented web traffic: page_view / scroll / engagement) |
| Enhanced measurement | **ON** (all 7 web events) on gogocash-web |
| Key events | `affiliate_link_opened`, `complete_registration` marked key (plus existing auto detections) |
| Data retention | Event + user data **14 months**; reset on new activity ON |
| Reporting identity | Blended (User-ID first) — already on; left unchanged |
| Google signals | **OFF** — leave off |
| Search Console | `sc-domain:gogocash.co` linked to dormant property **GoGoCash `499367236`** (stream `gogocash site`) — not moved without explicit go |
| API Measurement Protocol | Off (`GA4_MEASUREMENT_PROTOCOL_*` unset) — keep off unless a conversion backfill is approved |
| Native Firebase Analytics SDK | Not wired — checklist app-stream tasks do not apply |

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
| Connect Search Console | Blocked on live property | Linked to dormant `GoGoCash 499367236` — move only with explicit founder go |
| Connect Google Ads / Optimize advertising | Gate 1 — founder only | Links measurement into ad targeting |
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
