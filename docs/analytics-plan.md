# Analytics measurement plan (north star)

Companion to the execution plan:
[`docs/superpowers/plans/2026-07-27-posthog-instrumentation.md`](./superpowers/plans/2026-07-27-posthog-instrumentation.md).

## North-star metric

**Activated cashback shoppers per week** — distinct users who complete
`affiliate_link_opened` after `cashback_activation_started` in the same session,
with a subsequent `conversion_recorded` within 14 days.

## Four funnels

| Funnel | Steps (schema events) |
|---|---|
| Affiliate click-out | `brand_detail_opened` → `cashback_activation_started` → `affiliate_deeplink_generated` → `affiliate_link_opened` → (`conversion_recorded`) |
| Withdraw | `withdraw_started` → `withdraw_method_selected` → `withdraw_requested` → `cashback_withdraw_success` \| `withdraw_failed` |
| Auth | `signup_started` → `complete_registration` / server `user_login` |
| Retention | quest + referral + favorites (secondary) |

## Consent matrix

| Purpose | Destinations |
|---|---|
| `essential` | Contract necessity (cashback click tracking) |
| `product_analytics` | PostHog product analytics + person properties |
| `session_replay` | Web session replay only |
| `marketing_analytics` | GA/Ads — offered in Privacy Center + cookie banner Accept; client GA4 loads gtag when `EXPO_PUBLIC_GA4_MEASUREMENT_ID` is set |

Server gate: `SERVER_ANALYTICS_CONSENT_GATE=shadow|enforce|off` (default shadow).

## Person-property contract

Allowlisted `$set` / nightly RFM bands only. Never email, phone, full name, or
username. Nightly job: `PERSON_PROFILE_SYNC_ENABLED` + legacy cron gate, 05:00.

## Residual exposure

**D14 — PostHog person deletion is built, but unproven in production.**

What the code does now. `UserService.purgeDueAccountDeletions` enqueues a row in
`posthog_person_deletions` right after the Mongo anonymize commits (one row per
member, keyed by the analytics `distinct_id`, kept for ever).
`PosthogPersonDeletionService`
(`apps/api/src/analytics/posthog-person-deletion.service.ts`) moves each row
along: it looks the person up, asks PostHog's `persons/bulk_delete/` to delete
the person and its events, then reads `persons/deletion_status/` until the
provider's own status rows say the event deletion completed. Only that outcome
(`provider_completed`) is a proof. A row can also be closed without a proof
(`no_person_found`, `person_absent_events_unverified`), and the drain never
gives a row up: a failing request is retried with a doubling wait. Do not
re-implement it.

A member who asked to be erased is also kept out of analytics from then on
(`ErasedMemberRegistry`, #6645 step 5). The outbox consumer and the nightly
profile sync read the database (one point read) for any id the registry's
in-memory set does not hold, so a queued event or a sync for an erased member is
stopped even when the member was erased on another instance a moment ago: the
consumer discards the row, the sync skips the member. The direct `capture` and
`identify` read memory only and drop an id the set holds. Three gaps remain on
the direct path: before the registry's first successful load on an instance, for
an erasure on another instance within 5 minutes (the refresh interval), and for
an id past the registry's limit of 50,000 erased members. And if the erasure's
own `enqueueDeletion` call fails, no row exists and nothing is guarded: that is
the existing manual-backfill case.

Nothing runs the drain by itself in production. The provider's personal API key
(`POSTHOG_PERSONAL_API_KEY`) must never be stored on the hosting platform: not in
a variable, not in a file. The scheduled drain in the API process only works
when that key and `POSTHOG_PROJECT_ID` are set in its environment, so in
production it stays idle. An operator runs the drain by hand, inside the
worker's container, with the key typed for that one run:
[`docs/runbooks/posthog-deletion-drain.md`](./runbooks/posthog-deletion-drain.md)
(modes `status`, `rearm` and `run`, each production step on the owner's go).
The queue's numbers are in the daily ops report's "privacy deletions" section
(only where `OPS_DAILY_REPORT_ENABLED=1`) and on request from the drain
command's `status` mode and `scripts/ops/posthog-deletion-queue-state.mjs`.

What is still open, and it is the whole exposure:

1. The drain has not been run against the live provider. No live receipt
   exists yet: the code is tested against recorded and local answers only. Run
   it by hand as the runbook says, then query PostHog for a purged
   `distinct_id` **after** a real erasure and confirm it is gone.
2. Nothing runs the drain on a schedule, so erased members wait until an
   operator runs it. The daily ops report says when rows wait, and a row older
   than 14 days is a PDPA SLA breach
   ([`docs/posthog-operating-system.md`](./posthog-operating-system.md)).

Delete this section only once (1) has been produced and the drain has a
schedule an operator keeps. Historical person-property cleanup is a separate,
unrelated task: `docs/posthog-person-property-purge.md`.
