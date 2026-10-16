# PostHog Phase 5 — Held Immature Surfaces (PH-5.3)

Capabilities PostHog offers that this project deliberately does **not**
enable yet. Each entry states why it's held and what would need to be true
before it graduates out of this list. Nothing here is wired into production
code; several are actively asserted **off** by tests.

## OTLP (OpenTelemetry ingestion)

- **Status: graduated (API-only, kill-switched).** See
  [`docs/posthog-tracing.md`](./posthog-tracing.md) and
  [`docs/posthog-logs.md`](./posthog-logs.md).
- **Default:** off. Enable tracing with `POSTHOG_TRACING_ENABLED=true` +
  `POSTHOG_KEY`; enable logs with `POSTHOG_LOGS_ENABLED=true` + `POSTHOG_KEY`.
- **Still held:** admin / native OTLP exporters, customer-app OTLP *trace*
  export, web `captureConsoleLogs`, and PostHog AI Observability
  (`/i/v0/ai/otel`) until there is production LLM traffic.
- **Web logs identity:** customer web sets `logs.serviceName` /
  `captureConsoleLogs: false` under analytics consent so `posthog.logger`
  works without scraping console output.
- **Why gated:** cost + span/log PII risk. Sampled HTTP traces and Nest log
  dual-write on the API answer latency/debug questions that events + Sentry
  alone do not; full-stack OTLP is still out of scope.

## Native session replay

- **Status: disabled, forever in this phase — enforced by test.**
  `apps/app/src/analytics/createPostHogClient.native.ts` never sets any
  session-replay-enabling option on the `posthog-react-native` constructor.
- **Why held:** Session replay is inherently higher-risk on native (harder
  to guarantee masking coverage across native UI toolkits than DOM
  `maskAllInputs`/`blockSelector`), and the web-only rollout in PH-4.1 is
  itself still paused at sample rate 0. Native replay is not scheduled for
  any future phase referenced by this plan.
- **Enforced by:**
  `apps/app/src/__tests__/posthog-native-config.test.ts` (
  `not.toMatch(/enableSessionReplay/)`) and
  `apps/app/src/__tests__/posthog-held-surfaces.test.ts` (broader native
  session-replay source assertions, plus confirms
  `SessionReplayGate.native.tsx` stays a null component with no PostHog
  session-recording import).
- **Graduation condition:** none planned. If this changes, it needs its own
  phase with its own privacy review — do not flip this by editing a
  constructor option without updating the tests above.

## Prompts (PostHog's LLM prompt-management product)

- **Status: disabled.** Not integrated with any LLM-facing feature in this
  repo.
- **Why held:** No in-repo feature currently calls an LLM in a way that
  would benefit from PostHog-managed prompt versioning/testing. Standing
  this up ahead of an actual LLM feature is speculative infrastructure.
- **Graduation condition:** an actual LLM-backed feature ships that needs
  prompt iteration/testing, at which point evaluate Prompts against
  simpler alternatives (e.g. prompts as versioned code) first — see
  `knowledge/practice/alternative-mining.md`.

## AI observability (LLM traces / `llma-*` MCP surface)

- **Status: disabled.** No LLM calls in `apps/api`/`apps/app`/`apps/admin`
  are instrumented with PostHog's LLM trace capture today, and no
  evaluation/clustering/review-queue configuration exists.
- **Why held:** Same reasoning as Prompts — there is no LLM feature in
  production yet to observe. Read-only inspection of PostHog's `llma-*` and
  `query-llm-traces-list` tools is allowed under the PH-5.1 read-only MCP
  policy if/when needed for research, but nothing writes to this surface.
- **Graduation condition:** a production LLM feature ships and needs
  trace-level observability beyond what Sentry + structured logs provide.

## Autonomous MCP mutations

- **Status: disabled.** Per `docs/posthog-mcp-readonly.md`, every MCP tool
  that mutates PostHog state (creates/updates/deletes any entity, launches
  or ships an experiment, adds a webhook, etc.) is out of scope for
  agent-initiated use.
- **Why held:** An agent (or any automation) mutating production analytics
  configuration without a human in the loop is an R0-adjacent action —
  it can silently change what real users see (a shipped experiment
  variant) or corrupt the decision-making dashboards the founder relies on.
- **Graduation condition:** never planned as "autonomous." Mutations always
  require an explicit, human-initiated action, even after this pilot
  matures — see `docs/posthog-mcp-readonly.md`.

## Web Analytics / `$pageview` (and native `$screen`)

- **Status: graduated 2026-10-16 (web only) — enforced by test.**
  Founder chose to enable Web Analytics after PostHog Health flagged
  `no_live_events` and `scroll_depth`. The bus still emits one typed
  `page_view` (`RouteAnalyticsTracker` / `analytics/pageTracking.ts`); on
  web the PostHog adapter sends it as `$pageview`
  (`WEB_POSTHOG_EVENT_NAMES` in `analytics/destinations/posthog.ts`).
  `capture_pageview` stays `false`, so web still has exactly one pageview
  event and the same dedupe. GA4 and native keep `page_view`; native never
  emits `$screen`.
- **Funnel impact:** none to migrate. On 2026-10-16 no saved insight
  referenced `page_view`; nine `$pageview` insights (PostHog defaults plus
  `LN0PO6SJ`, `VXCyNRly`, `8p8SpEAD`) were empty and now populate. For
  funnels spanning web and app use the `page_viewed_any` action
  (`$pageview` OR `page_view`).
- **Scroll depth:** posthog-js runs its pageview manager for any captured
  `$pageview`, so `$prev_pageview_*` lands on the next `$pageview` /
  `$pageleave`. If it reads 0 because RN-web scrolls inside a container,
  set `scroll_root_selector` to that container.
- **Enforced by:** `apps/app/src/__tests__/posthog-heatmaps.test.ts`
  (`capture_pageview:\s*false` plus the web rename wiring) and
  `analytics/destinations/posthog.test.ts`.
- **Rollback:** drop `{ eventNames: WEB_POSTHOG_EVENT_NAMES }` from the web
  client and redeploy web.

## Quarterly review checklist

Review this list every quarter (align with the existing operational cadence
in `docs/posthog-phase0-soak-checklist.md`) and update statuses:

1. [ ] Re-confirm native session replay is still off — rerun
       `posthog-native-config.test.ts` and `posthog-held-surfaces.test.ts`;
       both must stay green with no changes needed to keep them passing.
2. [ ] Re-confirm web session replay sample rate is still within the
       reviewed range (`docs/posthog-phase4-replay.md` enablement
       checklist) — check the actual env var value in each environment,
       not just the code default.
3. [ ] For each held surface above, ask: "has a concrete need emerged that
       changes the graduation condition?" If not, leave it held — do not
       enable speculatively.
4. [ ] Confirm no repo-level MCP config for PostHog has been added without
       going through `docs/posthog-mcp-readonly.md`'s checklist.
5. [ ] Confirm no warehouse connector has been added without going through
       `docs/posthog-warehouse-pilot.md`'s checklist.
6. [ ] Record the review date and outcome (even "no changes") somewhere
       durable — a stale "quarterly" checklist that's never actually run is
       worse than no checklist, because it creates false confidence.
