# PostHog Startup Grant — Maximize Pass

What the PostHog startup grant unlocked in this pass, how to finish the
declarative apply once a personal API key exists, and what stays held.

Project: **214303** (GoGoCash production). Held surfaces remain in
[`docs/posthog-held-surfaces.md`](./posthog-held-surfaces.md).

## Unlocked in this pass

| Surface | Status | Receipt |
| --- | --- | --- |
| Preview web session replay | `EXPO_PUBLIC_SESSION_REPLAY_SAMPLE_RATE=0.05` on Railway **preview** `@gogocash/mobile` | Prod stays `0` until soak + founder sign-off |
| Web heatmaps | `capture_heatmaps` + `capture_pageleave` + click autocapture on web SDK | [`docs/posthog-heatmaps.md`](./posthog-heatmaps.md); native off |
| API + web logs | API OTLP Nest dual-write (kill-switched); web `logs` identity without console capture | [`docs/posthog-logs.md`](./posthog-logs.md) |
| UI flag + experiment | `gototrack-education-v1` running (control/test 50/50) | Wired via `getUiFlag` in GoGoTrack onboarding |
| UI flag + experiment | `home-search-popular-order-v1` active (control/test 50/50) | Wired via `useUiFlag` on home search popover + `/search`; `test` reverses popular order |
| UI flag + experiment | `quest-history-empty-state-v1` (boolean) | Wired on `/quest/history` empty monthly + bonuses; `true` nudges with Open Quest CTA |
| UI flag + experiment | `discover-brand-rail-density-v1` (control/test) | Wired on home Top Brands / Trending; `test` adds one row (2→3) above the fold |
| Reserved UI-only flags | — | None remaining from the initial four |
| Post-activation survey | GoGoTrack post-activation feedback (live) | Trigger: `gototrack_activation_completed` on `/gototrack` URLs |
| Activation Detail dashboard | **Live** in project 214303 (`activation_detail`, dashboard id `2063621`) | Bangkok hour/weekday, brand_name, Xtra shop_name, GoGoLink product_title, surface mix |
| API friction hygiene | Client skips `api_request_failed` for 401/403 (`error_class=auth`) | Mirrors `$exception` expected-auth policy; frees session budget for 5xx/network |
| Control-plane key | `POSTHOG_PERSONAL_API_KEY` must **not** live on Railway | Removed from `gogocash-api` and `@gogocash/mobile` (2026-09-04); use Depot protected env or local operator shell only. **Rotate** any key that was previously on Railway. |

### Live PostHog links

- Experiment: https://us.posthog.com/project/214303/experiments/390325
- Survey: https://us.posthog.com/project/214303/surveys/019fa665-c63f-0000-a955-e012699b581c
- Education flag usage dashboard: https://us.posthog.com/project/214303/dashboard/1914638
- Activation Detail: https://us.posthog.com/project/214303/dashboard/2063621

## Activation Detail (Shop Now / Activate)

When a member taps Activate / Shop Now, events now carry:

| Property | Meaning |
| --- | --- |
| `occurred_local_date` | Calendar day in **Asia/Bangkok** (`YYYY-MM-DD`) |
| `occurred_local_hour` | 0–23, Asia/Bangkok. Manifest insights cannot interval by hour, so this property is the clock. |
| `occurred_local_dow` | 0 = Sunday … 6 = Saturday, Asia/Bangkok |
| `brand_name` | Public catalog display name (`offer_name_display` \|\| `offer_name`) |
| `inventory_kind` | `offer` \| `xtra_shop` \| `golink` \| `gototrack` |
| `shop_id` / `shop_name` | Involve Xtra shop only |
| `destination_host` / `destination_kind` | Parsed from the merchant URL. **Never the URL itself.** |
| `product_title` | GoGoLink OG title only — not an Involve SKU catalog |

Applied to production project 214303 via `npm run analytics:posthog:plan` then
`analytics:posthog:apply` (2026-09-04). Dashboard:
https://us.posthog.com/project/214303/dashboard/2063621

## Preview replay soak

- **Owner:** founder / CTO
- **Env:** Railway preview `@gogocash/mobile` only — never production in this pass
- **Rate:** `0.05` (clamped by client to `[0, 0.1]`)
- **Blocked (2026-09-04 audit):** preview `@gogocash/mobile` and preview
  `gogocash-api` currently have **no** `EXPO_PUBLIC_POSTHOG_*` /
  `POSTHOG_*` vars. Arming soak requires a **distinct preview PostHog
  project/key** (never production 214303), then set
  `EXPO_PUBLIC_SESSION_REPLAY_SAMPLE_RATE=0.05` and redeploy.
- **Checklist:** follow [`docs/posthog-phase4-replay.md`](./posthog-phase4-replay.md)
- **1-week PII spot-check:** review recordings on allowlisted routes only (`/`, `/discover`, `/brand`, `/quest`, `/golink`, `/gototrack`, …). If anything sensitive leaks, unset the preview env var (or set `0`) and redeploy; `forceReplaySamplingOff()` remains the runtime kill switch.

## Declarative manifest apply (founder key required)

Railway production `gogocash-api` and `@gogocash/mobile` have the ingestion
project token used by the runtime. They must **never** receive
`POSTHOG_PERSONAL_API_KEY`: personal keys are control-plane credentials, not
runtime ingestion credentials.

Use `.depot/workflows/posthog-control-plane.yml`: `plan` reads with the
environment-scoped read-only key; `apply` is main-only and requires an exact
project-id confirmation, `APPLY`, and `confirm_plan_digest` — the digest a
plan run printed, which apply recomputes against live state and refuses to
write without. There is no reviewer approval on that lane and none is
available: Depot CI does not support deployment environments, and GitHub
protection rules need a paid plan for a private repo (#2718).

For a local break-glass run, export a scoped personal key into the current
shell only (never commit or persist it in Railway):

```bash
export POSTHOG_PERSONAL_API_KEY=...
export POSTHOG_PROJECT_ID=214303
npm run analytics:posthog:plan
# review drift, then carry the CONFIRM_POSTHOG_PLAN_DIGEST it printed
CONFIRM_POSTHOG_APPLY=1 CONFIRM_POSTHOG_PROJECT_ID=214303 \
  CONFIRM_POSTHOG_PLAN_DIGEST=<digest from that plan> \
  npm run analytics:posthog:apply
# re-run plan — expect idempotent / clean
npm run analytics:posthog:plan
```

Source of truth: [`packages/analytics-schema/posthog/manifest.ts`](../packages/analytics-schema/posthog/manifest.ts).

**Apply receipt (2026-09-04):** with an operator-shell personal key +
`POSTHOG_ALERT_SUBSCRIBER_IDS=founder=<id>`, `analytics:posthog:apply` created
`activation_detail` (dashboard `2063621`) and the activation/referral insights;
re-plan was all `noop`. Railway runtime must not hold that personal key.

## Client wiring

- `getUiFlag("gototrack-education-v1", "control")` in
  `CustomerGoGoTrackScreen` onboarding — `test` shows the expanded
  “Why GoGoTrack needs Usage Access…” education card.
- `useUiFlag("home-search-popular-order-v1", "control", …)` in
  `HomeSearchPopularPopover` and `CustomerSearchScreen` — `test` reverses
  popular suggestion order via `orderPopularSearchTerms`.
- `useUiFlag("quest-history-empty-state-v1", false, …)` in
  `QuestHistoryView` — `true` swaps empty monthly/rewards copy and adds an
  Open Quest CTA.
- `useUiFlag("discover-brand-rail-density-v1", "control", …)` in
  `CustomerHomeScreen` — `test` applies `withBrandRailDensity` (one extra
  Top Brands / Trending row; Travel/Makeup stay one-row).
- Money-path modules remain banned from flag imports
  (`analytics-flag-money-path-ban.test.ts`).
- Web heatmaps: `createPostHogClient.web.ts` sets `capture_heatmaps: true`,
  `capture_pageleave: true`, and click-scoped autocapture when
  `product_analytics` consent is granted — see
  [`docs/posthog-heatmaps.md`](./posthog-heatmaps.md).
- Logs: API kill-switch `POSTHOG_LOGS_ENABLED`; web `logs.serviceName` +
  `captureConsoleLogs: false` — see [`docs/posthog-logs.md`](./posthog-logs.md).
- Web vitals: `createPostHogClient.web.ts` sets
  `capture_performance: { web_vitals: true }` when `product_analytics` consent is
  granted, so `$web_vitals` (LCP, INP, CLS, FCP) arrives without the PostHog
  project's remote switch. It names no `network_timing`: that stays with the
  project, and only session replay reads it. The URLs inside a vitals event are
  masked by posthog-js and scrubbed again in `before_send`;
  `posthog-web-vitals.test.ts` runs the real posthog-js.

## Explicitly still held

- Native session replay
- Mongo → PostHog warehouse connector
- LLM / Prompts / AI observability product surfaces
- Production web replay above `0`
- Autonomous MCP mutations beyond the approved creates in this pass

## Verify locally

```bash
cd apps/app
npx vitest run --config vitest.config.ts \
  src/__tests__/sessionReplayPolicy.test.ts \
  src/__tests__/analytics-flag-money-path-ban.test.ts \
  src/__tests__/posthog-heatmaps.test.ts \
  src/__tests__/posthog-logs.test.ts \
  src/__tests__/posthog-web-vitals.test.ts \
  src/__tests__/posthog-url-masking.test.ts \
  src/__tests__/posthog-returning-visitor-landing.test.ts
npx vitest run --config vitest.render.config.ts \
  src/__tests__/gototrack-education-flag.render.test.tsx \
  src/__tests__/quest-history-empty-flag.render.test.tsx \
  src/__tests__/session-replay-gate.render.test.tsx
```
