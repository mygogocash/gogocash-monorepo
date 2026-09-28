# PostHog Phase 4 — Admin Telemetry & Marketing/Learn Web Analytics (PH-4.3)

## Admin telemetry — deferred, documented here

**Decision: do not add a PostHog client or event-emitting analytics module to
`apps/admin` in this PR.** Per the plan's own conditional ("if a thin
analytics module can be added without PostHog replay; otherwise document
deferred admin telemetry"), the "thin module" condition is not met today.

### Why this isn't thin

`apps/admin/src` has **zero** existing analytics scaffolding to extend:

- No PostHog client (web or otherwise) — `createPostHogClient.web.ts` / the
  contract in `apps/app/src/analytics/posthogContract.ts` are customer-app
  only.
- No consent store or PDPA banner — admin is an internal-tools surface used
  by employees, not a PDPA-consented customer touchpoint, so none of the
  existing `apps/app/src/pdpa/*` machinery applies as-is.
- No event bus (`apps/app/src/analytics/bus.ts` equivalent) — the two
  existing files that match "analytics" in `apps/admin/src`
  (`DashboardInsightsAnalytics.tsx`, `DashboardQuestAnalyticsSection.tsx`)
  are **dashboard display components** that render metrics the API already
  computed — they emit nothing.

Standing up navigation/validation/API-reliability event capture correctly
therefore means building a consent-free-but-still-governed capture pipeline,
choosing a transport, and deciding where "internal employee telemetry" fits
in PDPA scope — real architecture work, not a drop-in module. That is out of
scope for a Phase 4 PR that must not introduce untested/unreviewed
architecture on a new surface.

### What Phase 4 does instead

- Admin session replay stays **disabled** — no change requested there, and
  none made. There was never a PostHog client wired into admin to disable.
- This document records the deferred scope so a future PR has a starting
  point instead of rediscovering the gap.

### Deferred admin telemetry — future scope (not built)

| Signal | Why it's useful | Notes for whoever picks this up |
| --- | --- | --- |
| Navigation events (which admin pages/sections are used) | Prioritize admin UX investment | Needs its own event vocabulary — do not reuse `packages/analytics-schema` customer event names |
| Form validation failures | Surface confusing forms/fields to fix | Must never log the invalid *value*, only the field + failure reason (PII/secret risk) |
| API reliability (4xx/5xx rates per admin action) | Catch admin-facing API regressions independent of customer-app dashboards | Could reuse the API's own error logging instead of a new client-side pipeline — evaluate that first, it may fully replace the need for a PostHog client in admin |

Recommended next step when this is picked up: evaluate whether the API's
structured error logging plus a lightweight server-side log aggregation
covers navigation/validation/reliability needs before introducing a vendor SDK
into the admin bundle. Customer-app error capture is described in
`knowledge/practice/scale-baseline.md`.

## Marketing / Learn Web Analytics — document-only

Per `knowledge/content/learn-cms.md`, the Payload Learn hub was **retired**
and public docs now live on GitBook — there is no in-repo marketing/Learn
web app or route group to instrument. `apps/app` and `apps/admin` are the
only two app surfaces in this repo; neither is a marketing site.

**Decision: no new app or analytics surface is created for this.** If a
marketing site or Learn hub returns to this repo in the future, instrument
it using the same PostHog Web Analytics pattern already proven in
`apps/app` (dedicated, consent-gated client init — see
`createPostHogClient.web.ts` — never the full product analytics client with
replay/flags enabled by default for an anonymous marketing audience).

## Test receipts

No new production code was added for either admin telemetry or marketing
analytics in this PR (both are documentation-only per the plan's
conditional), so there is nothing to test here beyond confirming admin
session replay remains disabled — see
`docs/posthog-held-surfaces.md` and
`apps/app/src/__tests__/posthog-native-config.test.ts` for the related
native-replay assertion (admin has no PostHog client at all, so there is no
equivalent admin config file to assert against).
