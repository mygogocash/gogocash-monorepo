---
type: Policy
title: GA4 web telemetry
description: Consent-gated GA4 gtag wiring on customer web — measurement id, Consent Mode, and the initial page_view race.
tags: [audience:internal, platform, analytics]
timestamp: 2026-07-28T00:00:00Z
---

# GA4 web telemetry

Customer-app **web** can emit product measurement to Google Analytics 4.
PostHog remains the primary product-analytics store — see
[posthog-telemetry](./posthog-telemetry.md). GA4 is a separate marketing
destination and must never be treated as money-path truth.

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
| Consent sync | `updateGtagAnalyticsConsent` sets `ga-disable-<id>` + Consent Mode update; advertising storage stays denied |
| Config | `configureGtagMeasurement` calls `gtag("config", id, { send_page_view: false, … })` then **one** `gtag("event", "page_view")` |
| Identity | Adapter `identify` / `reset` re-config with `user_id` and `send_page_view: false` |

`window.gtag` must push the array-like `arguments` object into `dataLayer`.
A normal rest-params `Array` is silently ignored by gtag.js — do not "simplify"
the stub.

## Initial page_view race

`RouteAnalyticsTracker` can fire the typed landing event **before** the GA
adapter is registered (parent effect order). That is why
`configureGtagMeasurement` emits exactly one vendor `page_view` after config.
Later route changes continue through the bus → adapter `track` path.

## Constraints

- Web only (`Platform.OS === "web"`). Native does not load gtag.
- Measurement id is build-time (`EXPO_PUBLIC_*`). Changing it requires a web
  rebuild / OTA-incapable env change — see [ota-vs-native](../delivery/ota-vs-native.md).
- Accepting the cookie banner grants both `product_analytics` and
  `marketing_analytics` today (`CustomerCookieConsentBanner`).

## Source

- `apps/app/src/providers/AppProviders.tsx`
- `apps/app/src/analytics/destinations/gtagLoader.ts`
- `apps/app/src/analytics/destinations/ga4.ts`
- `apps/app/src/analytics/bus.ts`

## Related

[posthog-telemetry](./posthog-telemetry.md),
[pdpa-consent](../compliance/pdpa-consent.md)
