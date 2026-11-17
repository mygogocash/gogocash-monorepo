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
| [D14 deletion queue SLA](#d14-queue-sla) | Daily ops report, "privacy deletions" section (where `OPS_DAILY_REPORT_ENABLED=1`); the numbers on request | Any row older than 14 days |
| [Activation without deeplink](#activation-without-deeplink) | Review backing insight daily | Difference exceeds 50/day |
| Error and Release Quality dashboard | `$exception` volume, `api_request_failed` | Visible spike vs. prior day |
| Data Quality & Compliance dashboard | consent paging/residual signals, consent grants, DSAR inflow | Paging signal elevated or DSAR backlog growing |

## Weekly checklist

| Check | Where | Stop condition |
|---|---|---|
| Founder North Star dashboard | Weekly Activated Shoppers / Verified Cashback Earners / Approved Cashback Earners | Any of the 3 down >20% w/w with no known cause |
| [Engagement & Retention dashboard](#engagement--retention) | DAU/WAU/MAU (Engaged), stickiness ratio, power users, lifecycle | Stickiness ratio below 10%, or dormant exceeding new in lifecycle |
| [Conversion volume > 3x baseline](#volume-over-3x-baseline) | Alert fires in PostHog | Alert triggered |
| [Conversion drift](#conversion-drift) | Review backing insight weekly | Volume drops at least 30% week-over-week |
| [Withdraw failure spike](#withdraw-failure-spike) | Alert fires in PostHog | Alert triggered |
| [Error regression by release](#error-regression-by-release) | Review backing insight weekly | Any release rises at least 50% week-over-week |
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
**Owner:** finance · **Insight:** `conversion_volume_weekly` · **Condition:** +200% week-over-week (relative increase) · **Subscribers:** `founder` (email + in-app)
Likely cause: fraud burst, duplicate postbacks, or an Involve-Xtra backfill re-run. Check the `source` breakdown on the Conversion, Wallet & Withdrawal dashboard first — a backfill re-run shows as a `source` shift, not organic growth.

### Activation without deeplink
**Owner:** gototrack | **Sync target:** operational (free-tier allocation) | **Insight:** `activation_without_deeplink_daily` | **Condition:** >50/day

Review the backing insight daily. If affiliate link opens outrun server-side deeplink generation by more than 50, inspect generation failures and the affected merchant/provider path. The insight remains on the Cashback & GoGoTrack dashboard; only automatic PostHog notification is demoted.
### Conversion drift
**Owner:** finance | **Sync target:** operational (free-tier allocation) | **Insight:** `conversion_volume_weekly` | **Condition:** at least 30% week-over-week decrease

Review the backing insight weekly. Confirm the consent gate, affiliate postbacks, and recent conversion-path deployments before treating the drop as demand. The chart remains on the Conversion, Wallet & Withdrawal dashboard; only automatic PostHog notification is demoted.
### Withdraw failure spike
**Owner:** finance · **Insight:** `withdraw_failed_weekly` · **Condition:** +100% week-over-week (relative increase) · **Subscribers:** `founder` (email + in-app)
Check the withdrawal provider/rail status and recent withdraw-path deploys.

### Error regression by release
**Owner:** core | **Sync target:** operational (free-tier allocation) | **Insight:** `exception_weekly_by_release` | **Condition:** at least 50% week-over-week increase

Review the backing insight weekly and identify the regressing `app_version` before rolling anything back. The two #1397 blast-radius alerts hold the automatic error-notification slots; this broader release trend remains visible on the Error and Release Quality dashboard.

Note: `$exception` events only carry `env`/`app_version` from app builds that include the #1397 capture fix (`apps/app/src/observability/client.ts`). Before that fix this insight had never matched a single event.
### Error blast radius
**Owner:** core · **Insights:** `error_issue_affected_users_daily`, `error_issue_occurrences_daily` · **Condition:** ≥3 affected users OR ≥10 occurrences per issue per day (`$exception_issue_id` breakdown; encoded as absolute thresholds 2 and 9 because PostHog upper bounds breach strictly above the value — same convention as ">100/day" on the consent alert) · **Subscribers:** `founder` (email + in-app)

Founder decision 2026-08-12 (#1397): an error-tracking issue deserves a GitHub
ticket only once it clears a minimum blast radius — **≥3 affected users** or
**≥10 occurrences**, whichever comes first. Two branches because they catch
different failure shapes: user count is breadth (and only ever a floor — PostHog
is consent-gated), occurrence count is intensity (single-session retry loops,
e.g. 12 failures in 24 seconds, that user count misses). PostHog fires a
breakdown insight's alert when any breakdown value breaches, which is what makes
these per-issue. Daily calendar-day buckets are the closest PostHog alerts can
get to a rolling 24h window, and the daily check evaluates the last *completed*
day — worst-case notice lag is ~48h after first occurrence. Both insights
exclude `env` = staging/development via `is_not` (not an exact
`env=production` filter) so pre-fix events that carry no `env` at all stay
countable while post-fix non-production retry loops never page.

**Free-tier allocation (#1581, founder decision 2026-08-13):** the five
PostHog insight-alert slots are reserved for
`consent_gate_suppressing_analytics`, `volume_over_3x_baseline`,
`withdraw_failure_spike`, `error_blast_radius_users`, and
`error_blast_radius_occurrences`. Activation without deeplink, conversion
drift, and release regression remain dashboard-backed operational checks. The
manifest contract test enforces this exact allocation, so apply can create both
blast-radius alerts without crossing the free-tier cap.

**Why this is not configured on the error-tracking alert itself:** PostHog's
error-tracking alerts (the hog functions that can auto-file GitHub issues) offer
exactly three triggers — `$error_tracking_issue_created`,
`$error_tracking_issue_reopened`, `$error_tracking_issue_spiking`. The
`issue_created` trigger fires the first time a fingerprint appears, when an
issue has definitionally 1 occurrence and 1 user, so no blast-radius threshold
can be expressed there. The floor is therefore evaluated on the two insights
above instead.

**One-time PostHog-side step (not manifest-appliable):** in PostHog → Error
tracking → Alerts, **disable the GitHub auto-file alert triggered on
`$error_tracking_issue_created`** (it is what filed the 1-user/1-occurrence
transients this decision exists to stop). Keep any `issue_reopened` alert — a
resolved issue re-emitting is a regression and stays worth a ticket.

**Response when this fires:** open the Error and Release Quality dashboard,
identify the breaching `$exception_issue_id`, and file the GitHub issue from the
PostHog issue page (Create external issue) so the link back to PostHog is
preserved. Known-gap fingerprints (e.g. `Native phone sign-in is unavailable in
this build`) are excluded by resolving/suppressing them in PostHog error
tracking, not by tuning these thresholds down.

**Deploy caveat:** for 48h after any mint-path deploy, check
`affiliate_mint_fallback` fingerprints below the floor by hand — a higher floor
can mask exactly the regression that ticket #1397 was opened about.

### Consent gate suppressing analytics
**Owner:** finance · **Paging insight:** `consent_paging_signal_daily` · **Residual insight:** `consent_suppressed_daily` · **Condition:** >100/day (absolute threshold) · **Subscribers:** `founder` (email + in-app)

The paging insight is filtered to `missing_link_row` and `lookup_error`; only
those defect/infrastructure reasons page. The separate residual insight is an
unpaged, full `deny_reason` breakdown on the Data Quality & Compliance dashboard
for diagnosis, including expected consent enforcement.

Keep the >100/day threshold unchanged until #1496 is deployed and stable
production evidence provides a post-fix baseline. The filter makes the signal
honest now; threshold tuning without that evidence would still be guesswork.

Read this BEFORE reading any funnel: a suppressed money-path event leaves a zero that is indistinguishable from "nothing happened", so an elevated count here means the funnels below it are understated by an unknown amount — not that the product went quiet.

**Read `deny_reason` before concluding anything.** The two "no row" reasons need
opposite responses (#1495):

| `deny_reason` | Means | Response |
|---|---|---|
| `missing_link_row` | No `ACCOUNT_LINK` row for the userId — the account never linked an install | **Page. Bug.** An auth route skipped `linkPdpaConsentIfPresent`, or its client never sent `X-PDPA-Consent-ID`. See #1496 |
| `missing_decision_row` | Identifiers resolved, but no banner / privacy-centre decision exists under any of them | **Expected.** The member was genuinely never asked |
| `missing_consent_id` | Neither a consentId nor a valid userId reached the gate | Investigate from the unpaged residual; caller supplied no usable identity |
| `lookup_error` | Mongo unavailable | **Page.** Infrastructure failed closed by design |
| `purpose_denied` | The linked consent decision does not grant a destination's required purpose | **Expected.** Consent enforcement is working as intended; do not page |

`purpose_denied` is emitted once per denied analytics destination. One event can
therefore create up to three destination suppressions (PostHog, GA, and Ads), so
the residual count is not a count of unique product events or people.

Before #1495 these first two were one `missing_row`, which made a broken auth
route and a legitimate residual indistinguishable — and therefore made "did the
#1465 fix work?" unanswerable. Historical events carry the old value.

**#1465 root cause and residual (measured 2026-08-05).** The consent decision row
is written pre-login and carries no `userId`; the only row that reliably carries
one is the `ACCOUNT_LINK` row, which decision lookups exclude. Server callers
(webhooks, cron, the analytics outbox) pass only `userId`, so the gate denied
**100%** of attributed money events — 6,693 dropped in a single 51-second burst,
and `conversion_recorded` at zero for nine days. The account-link bridge in
`PdpaConsentService.getGrantedPurposes` resolves `userId` → linked `consentId`s →
latest decision across them.

Expect the count to fall sharply but **not to zero**. Two cohorts still deny, by
design rather than by defect:

1. **Auth routes that never link a consent id** — Telegram, Telegram MiniApp,
   MiniPay-SIWE, mobile handoff callback. These never call
   `linkPdpaConsentIfPresent`, so no `ACCOUNT_LINK` row exists to bridge through.
2. **Members with no decision row on any linked install** — genuinely never asked.

Only (1) is a bug. Fixing it means calling `linkPdpaConsentIfPresent` on every
session-minting route *and* sending `X-PDPA-Consent-ID` from those clients. Until
then, break `consent_suppressed_daily` down by auth provider so the residual is
measured rather than assumed to be (2).

### Engagement & Retention
**Owner:** founder · **Sync target:** dashboard (no PostHog Alert — these are read weekly, not paged on)

The only dashboard that answers *"is the product being used?"* — every other
dashboard here measures money, which moves later and lags the affiliate approval
window by 30–90 days. Engagement moves first.

Three tiers are tracked separately because they fail differently:

| Tier | Built on | Reading |
|---|---|---|
| Reach | `app_reach` action | Opened the app at all, including launch-and-bounce |
| **Engaged** | `engaged_user` action | **The project activity event** — a deliberate product action |
| Intent | `cashback_activation_started` | Started a cashback activation; smallest and spikiest |

Reach growing while Engaged stays flat is an onboarding problem, not growth.

**`app_reach` deliberately ORs two lifecycle taxonomies.** Builds on
posthog-react-native 4.55–4.60 emit the SDK's automatic `Application Opened` /
`Application Became Active`; only 4.61+ (`app_version` 0.3.1+) emits our typed
`app_opened`. Measured on `app_opened` alone, Reach counts ~6 people instead of
~116 and reads as a collapse. Drop the legacy steps from the action once those
builds are out of the field — check the `$lib_version` split before doing so.

### D14 queue SLA
**Owner:** pdpa · **Sync target:** operational (queue lives in Mongo, collection `posthog_person_deletions`, not PostHog)
The queue of erased members whose person and events are to be deleted at PostHog (`apps/api/src/analytics/posthog-person-deletion.service.ts`). Any row older than 14 days is a PDPA SLA breach.

It is not a manual daily check. The daily ops report carries a "privacy deletions" section (rows waiting, the oldest, how many are past 14 days, errors, rows never asked of the provider, and how the closed rows were closed), and it is sent only where `OPS_DAILY_REPORT_ENABLED=1`; where that switch is off there is no report. The same numbers are available on request from the drain command's `status` mode and from `scripts/ops/posthog-deletion-queue-state.mjs` (run by a person with a read-only user, see `docs/runbooks/posthog-deletion-queue-state.md`).

Nothing drains the queue by itself in production: the provider's key is never stored on the hosting platform, so an operator runs the drain by hand with the key typed for that run (`docs/runbooks/posthog-deletion-drain.md`). A report that shows waiting rows is the signal to run it. The drain has not yet been run against the live provider.

## Running plan/apply

Both commands live in `packages/analytics-schema/posthog/` and read the manifest at `packages/analytics-schema/posthog/manifest.ts`. Neither command ever prints the raw API key — errors reference variable *names* only.

```bash
# Read-only drift report against the live PostHog project.
# Requires: POSTHOG_PERSONAL_API_KEY, POSTHOG_PROJECT_ID
POSTHOG_PERSONAL_API_KEY=... POSTHOG_PROJECT_ID=... npm run analytics:posthog:plan

# Authenticated, idempotent apply — creates/updates Actions, Cohorts, Insights,
# Dashboards, and PostHog-synced Alerts to match the manifest.
# Requires the above plus the explicit confirmation gate. The digest comes
# from the plan above; apply recomputes it and refuses if live state moved.
POSTHOG_PERSONAL_API_KEY=... POSTHOG_PROJECT_ID=... CONFIRM_POSTHOG_APPLY=1 \
  CONFIRM_POSTHOG_PROJECT_ID=... CONFIRM_POSTHOG_PLAN_DIGEST=... \
  npm run analytics:posthog:apply
```

Optional: `POSTHOG_HOST` overrides the default `https://us.posthog.com` (accepts either the ingestion host or the API host — both resolve correctly).

`analytics:posthog:apply` refuses to run without
`CONFIRM_POSTHOG_APPLY=1`, an exact `CONFIRM_POSTHOG_PROJECT_ID` match, **and**
a `CONFIRM_POSTHOG_PLAN_DIGEST` that still matches the live plan. Prefer the manual Depot lane in
`.depot/workflows/posthog-control-plane.yml`; keep personal API keys out of
Railway services. That lane has no reviewer approval (Depot CI cannot enforce
one — #2718); its gate is `confirm_plan_digest`, so run `plan` there first and
carry its digest into the apply dispatch. Always run `plan` first and read the diff before `apply`.

### Alert recipients — `POSTHOG_ALERT_SUBSCRIBER_IDS`

A PostHog alert with an empty subscriber set still evaluates and still records
an `AlertCheck`. It just notifies nobody, and nothing in the product shows that
it is happening (#1501).

The manifest therefore carries recipient **labels**, never ids or people:

```ts
subscribers: ["founder"],   // manifest.ts, on every syncTarget: "posthog" alert
```

They resolve at plan/apply time from one variable, formatted `label=id`:

```bash
POSTHOG_ALERT_SUBSCRIBER_IDS="founder=12345"
```

Labels keep `manifest.ts` reviewable and free of personal data, and mean a
change of recipient is an env edit rather than a code change. A missing or
non-integer id throws **before** any network call, so a misconfiguration can
never half-apply. `validate.ts` rejects a synced alert with no subscribers, so
this is a failing test rather than a silent production gap.

Find the numeric id without adding an API scope — `created_by` on any dashboard
you made is already a full user object:

```bash
curl -s -H "Authorization: Bearer $POSTHOG_PERSONAL_API_KEY" \
  "https://us.posthog.com/api/projects/$POSTHOG_PROJECT_ID/dashboards/" \
  | jq '.results[].created_by | {id, email}' | head
```

In CI it is a repo **variable**, not a secret (`vars.POSTHOG_ALERT_SUBSCRIBER_IDS`
in `.depot/workflows/posthog-control-plane.yml`) — a user id is not a credential.

## First apply — one-time founder sequence

As of 2026-08-05 **nothing in this manifest had ever been applied**: the live
project reported 0 Actions and 0 Cohorts, and none of the dashboards below
existed. Expect a large first diff (~46 assets). Read it; do not skim.

Existing hand-made dashboards (`GoGoCash Production — Beta Overview`,
`Landing — Conversion & Engagement`) and the auto-generated feature-flag
dashboards are **not** manifest-managed and are left untouched.

1. **Apply the manifest** (needs a personal API key; see above). Re-run `plan`
   afterwards — a clean, idempotent diff is the receipt.
2. **Bind Customer Analytics.** Project settings → Customer analytics. All five
   slots ship as `event: null` placeholders, which is why the product shows
   "Configure activity event" and a nonsense WAU. Not manifest-managed today —
   `ManagedKind` covers action/cohort/insight/dashboard/alert only.

   | Slot | Bind to | Note |
   |---|---|---|
   | `activity_event` | action **Engaged User** | The project's definition of "active" |
   | `signup_event` | `complete_registration` | |
   | `signup_pageview_event` | `signup_started` | |
   | `subscription_event` | `subscription_started` | GoGoPass |
   | `payment_event` | `conversion_recorded` | ⚠️ **Only after the consent gate is fixed** — see below |

3. **Fix the currency mismatch.** Project `base_currency` is THB but
   `revenue_analytics_config.base_currency` is USD.

> **Do not bind `payment_event` while `conversion_recorded` is suppressed.**
> Measured 2026-08-05: `conversion_recorded` last fired 2026-07-28, the day
> before `SERVER_ANALYTICS_CONSENT_GATE` went to `enforce`, while
> `conversion_orphaned` climbed to ~90/day on the single system distinct_id
> that bypasses the gate. Clickouts stayed healthy at 78-121/day, so this is
> suppression, not a demand drop — see
> [Consent gate suppressing analytics](#consent-gate-suppressing-analytics)
> and #1465. Binding revenue to a suppressed event wires the founder's revenue
> tile to a permanent zero.

## Reading the engagement numbers for the first time

The first week of `dau_engaged` will look low relative to `dau_reach`. That is
the measurement working, not a problem: Reach counts anyone who opened the app,
Engaged only counts a deliberate action. The gap between the two is the
onboarding funnel, and it is the point of tracking both.
