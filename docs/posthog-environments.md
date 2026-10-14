# PostHog environments and cost guardrails (PH-1.5)

Canonical mapping of PostHog **projects** to GoGoCash **deploy environments**, plus the
cost/usage guardrails that keep a runaway environment from burning shared event quota
or contaminating production dashboards.

## Project matrix

| Environment | PostHog project | `POSTHOG_KEY` | Notes |
|---|---|---|---|
| **Production** | **214303 ("GoGoCash")** | prod key (Railway `gogocash-api` production, `app-web` production) | The only project counted for product decisions, billing dashboards, and experiment results. |
| Preview / staging | Distinct project (ops to create — do not reuse 214303) | staging key (Railway `gogocash-api`/`app-web` staging) | Soaks `SERVER_ANALYTICS_CONSENT_GATE=shadow` per `docs/posthog-phase0-soak-checklist.md`. Safe to replay/reset data freely. |
| Development (local) | Distinct project (ops to create) | dev key, or unset (`POSTHOG_ENABLED=false` / empty `POSTHOG_KEY` disables capture entirely — see `createPostHogClient`) | Most local dev should just leave `POSTHOG_KEY` empty; only set it when actively testing an analytics change. |
| CI | Distinct project (ops to create), **or unset** | CI key if ops wants CI-run telemetry, else leave `POSTHOG_KEY` empty | See CI guardrails below — CI traffic must never land in 214303. |

**Rule:** production 214303 is the only project ever read by a dashboard, alert, or
experiment used for a real decision. Every other project exists purely so that
preview/dev/CI traffic (test users, replayed fixtures, load-test bursts, flaky-retry
storms) cannot pollute production counts or trip production usage alerts.

This repo's `.env.example` files document the per-environment `POSTHOG_KEY` /
`EXPO_PUBLIC_POSTHOG_KEY` slots; `docs/railway-env-matrix.md` has the Railway
`railway variables --set` commands for the API and app-web services. Neither file
hardcodes a non-production project id or key — ops provisions and pastes those in
per the matrix above.

## CI must disable replay + autocapture

If CI is ever given a `POSTHOG_KEY` (e.g. to catch analytics regressions in an E2E
run), the CI project config (or the SDK init used only in CI) MUST have:

- **Session replay disabled** — CI runs produce no real user sessions worth
  replaying, and headless/synthetic DOM churn from a test runner is expensive to
  ingest and record for zero value.
- **Autocapture disabled** — CI click/pageview autocapture is synthetic test-runner
  noise, not product signal; it only inflates event volume against the CI project's
  quota.

Server-side capture (`AnalyticsService`) never enables session replay (that is a
`posthog-js` browser/native feature); this guardrail is specifically about
`apps/app`'s web/native PostHog client config when it is pointed at a CI project —
confirm replay + autocapture are off in whatever `posthog-js`/`posthog-react-native`
init CI uses before wiring a CI project key in.

## Usage notifications: 70/85/95%

Configure PostHog **project usage notifications** (Settings → Billing → Usage
alerts, or org-level billing alerts if the plan is org-pooled) on the **production**
(214303) project at:

- **70%** of the plan's monthly event/replay/data-warehouse allowance — early
  warning, no action required yet beyond awareness.
- **85%** — investigate: check `query-trends` / `apm-*` for a volume spike, confirm
  it isn't a retry storm or a newly-shipped event that fires more often than
  expected.
- **95%** — treat as an incident: page the on-call CTO channel. At this point the
  project is one bad day from a hard stop or overage billing, whichever the plan
  enforces.

Non-production projects (preview/dev/CI) should get the same alerts configured
independently — they are cheaper to fix (usually "someone left a load test
running") but a preview project silently maxing its quota still blocks that
environment's soak checks.

## Hard caps: non-authoritative telemetry only

PostHog project-level **billing limits** (hard caps that drop events once
exceeded) may be configured, but **only on non-money-authoritative telemetry
types** — i.e. it is acceptable to let PostHog silently drop overflow
`$pageview`/`$autocapture`/session-replay/product-analytics events past a cap.

**Never** configure a hard cap that could drop:

- The 6 money-authoritative events routed through the PH-1.4 outbox
  (`conversion_recorded`, `conversion_status_changed`, `withdraw_requested`,
  `cashback_withdraw_success`, `withdraw_failed`, `points_granted`) — these already
  have their own durability story (the `analytics_outbox` collection + retry/backoff
  consumer); a PostHog-side hard cap silently dropping them would defeat that
  durability and desync PostHog from the Mongo ledger with no error surfaced
  anywhere.
- Anything feeding a compliance/audit trail (PDPA consent events, person-deletion
  receipts).

If a hard cap must be set to protect the bill during an incident, scope it to event
**type** (session replay, non-money custom events) in PostHog's billing settings,
not a blanket per-project cap that would also silence money events.

## Dashboards must filter `environment=production`

Every dashboard/insight/experiment used for a real product or business decision
must filter on the production environment marker (the `env` property the API
already stamps on every server-captured event — see `AnalyticsService.capture`,
which sets `env` from `RAILWAY_ENVIRONMENT_NAME`, else `DEPLOY_ENV` on a host that
is not Railway, else `NODE_ENV`, else `'unknown'`; see
`apps/api/src/common/platform-identity.ts`) — i.e.
`env = production` (or the literal Railway environment name used in prod, confirm
against `RAILWAY_ENVIRONMENT_NAME` at deploy time).

This matters even when preview/dev/CI point at their own distinct PostHog
**projects** (recommended above): a dashboard built against project 214303 will
still mix in any pre-cutover or misconfigured traffic that landed there tagged with
a non-production `env` value, so the property filter is a second, cheap safety net
on top of project separation — not a substitute for it.

## Related

- `docs/posthog-phase0-soak-checklist.md` — the preview/production soak gate that
  precedes flipping `SERVER_ANALYTICS_CONSENT_GATE` to `enforce`.
- `docs/railway-env-matrix.md` — Railway variable matrix, including
  `POSTHOG_KEY`/`POSTHOG_HOST`/`SERVER_ANALYTICS_CONSENT_GATE` per service.
- `docs/posthog-person-property-purge.md` — the PDPA/GDPR person-deletion and
  suppression flow (PH-1.3) that must never be affected by a hard cap.
