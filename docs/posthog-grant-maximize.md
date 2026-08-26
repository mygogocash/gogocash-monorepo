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
| Reserved UI-only flags | `home-search-popular-order-v1`, `quest-history-empty-state-v1`, `discover-brand-rail-density-v1` | Created inactive; not wired |
| Post-activation survey | GoGoTrack post-activation feedback (live) | Trigger: `gototrack_activation_completed` on `/gototrack` URLs |
| Activation Detail dashboard | In git (`activation_detail` in `packages/analytics-schema/posthog/manifest.ts`) — apply with founder personal API key | Bangkok hour/weekday, brand_name, Xtra shop_name, GoGoLink product_title, surface mix |

### Live PostHog links

- Experiment: https://us.posthog.com/project/214303/experiments/390325
- Survey: https://us.posthog.com/project/214303/surveys/019fa665-c63f-0000-a955-e012699b581c
- Education flag usage dashboard: https://us.posthog.com/project/214303/dashboard/1914638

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

Apply to production project 214303 with `npm run analytics:posthog:plan` then the protected `analytics:posthog:apply` job. Until apply, the dashboard exists in git only.

## Preview replay soak

- **Owner:** founder / CTO
- **Env:** Railway preview `@gogocash/mobile` only — never production in this pass
- **Rate:** `0.05` (clamped by client to `[0, 0.1]`)
- **Checklist:** follow [`docs/posthog-phase4-replay.md`](./posthog-phase4-replay.md)
- **1-week PII spot-check:** review recordings on allowlisted routes only (`/`, `/discover`, `/brand`, `/quest`, `/golink`, `/gototrack`, …). If anything sensitive leaks, unset the preview env var (or set `0`) and redeploy; `forceReplaySamplingOff()` remains the runtime kill switch.

## Declarative manifest apply (founder key required)

Railway production `gogocash-api` has the ingestion project token used by the
runtime. It must **never** receive `POSTHOG_PERSONAL_API_KEY`: personal keys
are control-plane credentials, not runtime ingestion credentials.

Use `.depot/workflows/posthog-control-plane.yml`: `plan` reads with the
environment-scoped read-only key; `apply` is main-only, requires protected
environment approval, an exact project-id confirmation, and `APPLY`.

For a local break-glass run, export a scoped personal key into the current
shell only (never commit or persist it in Railway):

```bash
export POSTHOG_PERSONAL_API_KEY=...
export POSTHOG_PROJECT_ID=214303
npm run analytics:posthog:plan
# review drift
CONFIRM_POSTHOG_APPLY=1 CONFIRM_POSTHOG_PROJECT_ID=214303 \
  npm run analytics:posthog:apply
# re-run plan — expect idempotent / clean
npm run analytics:posthog:plan
```

Source of truth: [`packages/analytics-schema/posthog/manifest.ts`](../packages/analytics-schema/posthog/manifest.ts).

**Plan receipt (this pass):** without `POSTHOG_PERSONAL_API_KEY`,
`npm run analytics:posthog:plan` exits with
`Missing required environment variable(s): POSTHOG_PERSONAL_API_KEY` — expected
outside an operator shell or protected control-plane job.

## Client wiring

- `getUiFlag("gototrack-education-v1", "control")` in
  `CustomerGoGoTrackScreen` onboarding — `test` shows the expanded
  “Why GoGoTrack needs Usage Access…” education card.
- Money-path modules remain banned from flag imports
  (`analytics-flag-money-path-ban.test.ts`).
- Web heatmaps: `createPostHogClient.web.ts` sets `capture_heatmaps: true`,
  `capture_pageleave: true`, and click-scoped autocapture when
  `product_analytics` consent is granted — see
  [`docs/posthog-heatmaps.md`](./posthog-heatmaps.md).
- Logs: API kill-switch `POSTHOG_LOGS_ENABLED`; web `logs.serviceName` +
  `captureConsoleLogs: false` — see [`docs/posthog-logs.md`](./posthog-logs.md).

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
  src/__tests__/posthog-logs.test.ts
npx vitest run --config vitest.render.config.ts \
  src/__tests__/gototrack-education-flag.render.test.tsx \
  src/__tests__/session-replay-gate.render.test.tsx
```
