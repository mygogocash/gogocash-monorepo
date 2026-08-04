# PostHog operating system (Phase 3)

The single source of truth for what's alive in PostHog is
`packages/analytics-schema/posthog/manifest.ts`. This doc is the runbook for
*using* that manifest day to day — the checklists below, not a copy of the
manifest. See [PH-3.1 how-to run plan/apply](#running-planapply) at the
bottom for the commands.

## Daily checklist

| Check | Where | Stop condition |
|---|---|---|
| [Ingestion / schema warning](#ingestion-schema-warning) | PostHog → Data Management → Ingestion Warnings | Any new warning class |
| [D14 deletion queue SLA](#d14-queue-sla) | Mongo `PosthogPersonDeletion` collection age/depth | Any row older than 14 days |
| [Activation without deeplink](#activation-without-deeplink) | Alert fires in PostHog | Alert triggered |
| Error and Release Quality dashboard | `$exception` volume, `api_request_failed` | Visible spike vs. prior day |
| Data Quality & Compliance dashboard | consent grants, DSAR inflow | DSAR backlog growing |

## Weekly checklist

| Check | Where | Stop condition |
|---|---|---|
| Founder North Star dashboard | Weekly Activated Shoppers / Verified Cashback Earners / Approved Cashback Earners | Any of the 3 down >20% w/w with no known cause |
| [Conversion volume > 3x baseline](#volume-over-3x-baseline) | Alert fires in PostHog | Alert triggered |
| [Conversion drift](#conversion-drift) | Alert fires in PostHog | Alert triggered |
| [Withdraw failure spike](#withdraw-failure-spike) | Alert fires in PostHog | Alert triggered |
| [Error regression by release](#error-regression-by-release) | Alert fires in PostHog | Alert triggered |
| [Consent gate suppressing analytics](#consent-gate-suppressing-analytics) | Alert fires in PostHog | Alert triggered |
| Conversion, Wallet & Withdrawal dashboard | backfill vs. live `source` breakdown | Backfill silently trending into "live" numbers |
| Quest, Referral & Retention dashboard | quest completion, referral attribution | Sustained drop w/w |
| Cashback & GoGoTrack dashboard | GoGoTrack activation volume | Sustained drop w/w |

## Monthly checklist

| Check | Why |
|---|---|
| Re-run `npm run analytics:posthog:plan` and review drift | Catches manual PostHog UI edits that diverged from the manifest |
| Re-read `first_time_earner` / `repeat_earner` cohort sizes | Sanity-check the finance narrative around retention |
| Review `consented_beta` cohort definition | It's a documented assumption (see manifest) — confirm it still matches product reality |
| Confirm all 7 dashboards still have an assigned owner | Ownership rot is a silent failure mode |

## Alert reference

### Ingestion / schema warning
**Owner:** core · **Sync target:** operational (PostHog Ingestion Warnings has no Alerts-API-compatible metric)
PostHog's own warning list under Data Management is the source; any new warning class on a given day is the stop condition. This is checked manually as part of the daily checklist, not via a PostHog Alert.

### Volume > 3x baseline
**Owner:** finance · **Insight:** `conversion_volume_weekly` · **Condition:** +200% week-over-week (relative increase)
Likely cause: fraud burst, duplicate postbacks, or an Involve-Xtra backfill re-run. Check the `source` breakdown on the Conversion, Wallet & Withdrawal dashboard first — a backfill re-run shows as a `source` shift, not organic growth.

### Activation without deeplink
**Owner:** gototrack · **Insight:** `activation_without_deeplink_daily` · **Condition:** `affiliate_link_opened − affiliate_deeplink_generated > 50`/day
Opens are outrunning server-side deeplink generation. Check `apps/api` GoGoTrack activation logs for the same window.

### Conversion drift
**Owner:** finance · **Insight:** `conversion_volume_weekly` · **Condition:** −30% week-over-week (relative decrease)
Check affiliate network status and the postback pipeline (`knowledge/ledger/postback-pipeline.md`) before assuming a demand-side drop.

### Withdraw failure spike
**Owner:** finance · **Insight:** `withdraw_failed_weekly` · **Condition:** +100% week-over-week (relative increase)
Check the withdrawal provider/rail status and recent withdraw-path deploys.

### Error regression by release
**Owner:** core · **Insight:** `exception_weekly_by_release` · **Condition:** +50% week-over-week (relative increase)
The insight is broken down by `app_version` — identify which release regressed before rolling anything back.

### Consent gate suppressing analytics
**Owner:** finance · **Insight:** `consent_suppressed_daily` · **Condition:** >100/day (absolute threshold)
The enforce-mode server consent gate is dropping events. Broken down by `deny_reason`.

Read this BEFORE reading any funnel: a suppressed money-path event leaves a zero that is indistinguishable from "nothing happened", so an elevated count here means the funnels below it are understated by an unknown amount — not that the product went quiet.

`missing_row` dominating usually means server-originated events cannot resolve a consent grant by `userId` alone, rather than that members declined. See #1465.

### D14 queue SLA
**Owner:** pdpa · **Sync target:** operational (queue lives in Mongo, not PostHog)
`PosthogPersonDeletion` queue depth/age (`apps/api/src/analytics/posthog-person-deletion.service.ts`). Any row older than 14 days is a PDPA SLA breach — checked manually as part of the daily checklist.

## Running plan/apply

Both commands live in `packages/analytics-schema/posthog/` and read the manifest at `packages/analytics-schema/posthog/manifest.ts`. Neither command ever prints the raw API key — errors reference variable *names* only.

```bash
# Read-only drift report against the live PostHog project.
# Requires: POSTHOG_PERSONAL_API_KEY, POSTHOG_PROJECT_ID
POSTHOG_PERSONAL_API_KEY=... POSTHOG_PROJECT_ID=... npm run analytics:posthog:plan

# Authenticated, idempotent apply — creates/updates Actions, Cohorts, Insights,
# Dashboards, and PostHog-synced Alerts to match the manifest.
# Requires the above plus the explicit confirmation gate:
POSTHOG_PERSONAL_API_KEY=... POSTHOG_PROJECT_ID=... CONFIRM_POSTHOG_APPLY=1 \
  CONFIRM_POSTHOG_PROJECT_ID=... \
  npm run analytics:posthog:apply
```

Optional: `POSTHOG_HOST` overrides the default `https://us.posthog.com` (accepts either the ingestion host or the API host — both resolve correctly).

`analytics:posthog:apply` refuses to run without
`CONFIRM_POSTHOG_APPLY=1` **and** an exact
`CONFIRM_POSTHOG_PROJECT_ID` match. Prefer the protected manual Depot lane in
`.depot/workflows/posthog-control-plane.yml`; keep personal API keys out of
Railway services. Always run `plan` first and read the diff before `apply`.
