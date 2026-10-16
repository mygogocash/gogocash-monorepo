# PostHog heatmaps (customer web)

Web-only heatmap capture for the Expo customer app (`apps/app`), gated by
existing `product_analytics` consent. Native stays off.

## What ships

| Signal | SDK config | Notes |
| --- | --- | --- |
| Heatmap (clicks / moves / rage / dead clicks) | `capture_heatmaps: true` | Geometric map; no bill impact per PostHog |
| Scrollmap | `capture_pageleave: true` | Needs pageleave; typed `page_view` stays on our bus (`capture_pageview: false`) and reaches PostHog as `$pageview` on web |
| Clickmap (named elements) | click-scoped `autocapture` | `dom_event_allowlist: ["click"]`, `capture_copied_text: false` |

Source: `apps/app/src/analytics/createPostHogClient.web.ts`.

## Privacy / consent

- Init still requires `analyticsConsentGranted === true` (`product_analytics`).
- Session replay stays separately gated (`SessionReplayGate` + sample rate).
- Money fields keep `data-ph-block="true"` for replay masking; heatmaps are
  aggregate geometry and do not record DOM snapshots.

## In-app viewer CSP

PostHog's in-app Heatmaps beta embeds the site in an iframe. Customer nginx
allows:

`frame-ancestors … https://us.posthog.com`

(Telegram / LINE Mini App ancestors unchanged.) See `apps/app/nginx.conf.template`.

## How to view

1. Confirm analytics consent on a web session (prod or preview with PostHog key).
2. PostHog → **Heatmaps** (enable In-App Heatmaps feature preview if needed),
   or open the toolbar heatmap on the live site.
3. Display URL examples:
   - Home: `https://app.gogocash.co/`
   - Wildcard: `https://app.gogocash.co/brand/*`
4. Prefer `unique_visitors` aggregation when a few heavy clickers skew totals.
5. Segment mobile vs desktop with viewport filters — folds differ.

## Project settings

SDK `capture_heatmaps: true` forces client capture even if the project remote
config is unset. Still enable **Heatmaps** under Project settings → Heatmaps
so the product UI treats the project as opted in.

## Explicitly not in this pass

- Native heatmaps / native autocapture
- Full autocapture (change / submit / copy) — click-only to limit RNW noise
- Production session replay above `0` (unchanged)

## Verify

```bash
cd apps/app
npx vitest run --config vitest.config.ts src/__tests__/posthog-heatmaps.test.ts
npx vitest run --config vitest.config.ts src/__tests__/pdpa-granular-consent.test.ts
npx vitest run --config vitest.render.config.ts src/__tests__/create-posthog-client.render.test.tsx
```
