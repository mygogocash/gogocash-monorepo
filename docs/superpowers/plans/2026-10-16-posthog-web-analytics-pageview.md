# Plan — graduate PostHog Web Analytics (`$pageview` on web)

Date: 2026-10-16. Trigger: PostHog Health issues `no_live_events` (no `$pageview`
or `$screen` in 30 days) and `scroll_depth` (pageleave without scroll depth).
Founder chose to enable Web Analytics rather than dismiss the issues.

## Evidence (project 214303, measured 2026-10-16)

- 7-day volume: `page_view` web 1,078 · `page_view` RN 1,623 · `$pageleave` web 553 ·
  `$pageview` 0.
- Saved insights referencing typed `page_view`: **none**.
- Saved insights keyed on `$pageview` (all empty today): `LN0PO6SJ` Beta DAU,
  `VXCyNRly` Landing pageviews, `8p8SpEAD` Pageview → CTA funnel, plus six
  PostHog defaults (DAU, WAU, growth accounting, retention, referring domain,
  pageview funnel by browser).
- `packages/analytics-schema/posthog/manifest.ts` has no `page_view` reference.
- posthog-js 1.438.4 runs `pageViewManager.doPageView` for any captured event
  named `$pageview`, so manual capture yields `$prev_pageview_*` scroll depth on
  the following `$pageview` / `$pageleave` without `capture_pageview`.

## Decision: rename on the web destination, one pageview event per platform

The held-surface rule is "one canonical pageview event; do not flip the
constructor option and leave both taxonomies live". Keep `capture_pageview: false`
and keep the bus emitting typed `page_view`. On **web only**, the PostHog
destination sends that bus event to PostHog as `$pageview` (same projected
properties). Native keeps `page_view`. GA4 keeps `page_view`.

Rejected: `capture_pageview: "history_change"` — two pageview taxonomies on web,
different dedupe semantics from `RouteAnalyticsTracker`, and vendor-driven
cadence.

## Slices

1. **Adapter rename (web).** `createPostHogAdapter` takes an optional event-name
   map; the web PostHog root passes `{ page_view: "$pageview" }`. RED test: a
   bus `page_view` on web reaches `client.capture` as `$pageview` with the
   projected props; native still sends `page_view`; no other event renamed.
2. **Guards.** Keep `posthog-heatmaps.test.ts` asserting `capture_pageview: false`
   (vendor auto-capture stays off). Add a test pinning the web rename map so a
   regression to dual taxonomy fails CI.
3. **Cross-platform action.** Manifest: add action `page_viewed_any`
   (`page_view` OR `$pageview`) for funnels spanning web + native. Apply via the
   founder-key plan/apply path (no MCP mutation).
4. **Docs.** `docs/posthog-held-surfaces.md` section moves to "graduated" with
   the web-only rename contract; `docs/posthog-heatmaps.md` scrollmap row updated.
5. **Scroll root check.** RN-web scrolls inside a container, not `window`.
   After deploy, confirm `$prev_pageview_max_scroll_percentage` is non-zero on
   preview; if it is always 0, set `scroll_root_selector` to the app scroll
   container in a follow-up.

## Verification

- `apps/app`: targeted vitest, full `npm test`, render suite, `npm run typecheck`.
- Preview (distinct PostHog project): `$pageview` appears with `$lib=web`,
  typed `page_view` stops for `$lib=web`, Web Analytics tab populates.
- Production 24h after promote: Health `no_live_events` resolves; web `page_view`
  count ~0; `$pageview` ≈ prior web `page_view` volume (no doubling).

## Rollback

Remove the web rename map (one-line revert) and redeploy web. Historical events
are unaffected. No native/OTA dependency.
