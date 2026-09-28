# Analytics measurement plan (north star)

Companion to the execution plan:
[`docs/superpowers/plans/2026-07-27-posthog-instrumentation.md`](./superpowers/plans/2026-07-27-posthog-instrumentation.md).

## North-star metric

**Activated cashback shoppers per week** — distinct users who complete
`affiliate_link_opened` after `cashback_activation_started` in the same session,
with a subsequent `conversion_recorded` within 14 days.

## Funnels

| Funnel | Steps (schema events) |
|---|---|
| Affiliate click-out | `brand_detail_opened` → `cashback_activation_started` → `affiliate_deeplink_generated` → `affiliate_link_opened` → (`conversion_recorded`) |
| Withdraw | `withdraw_started` → `withdraw_method_selected` → `withdraw_requested` → `cashback_withdraw_success` \| `withdraw_failed` |
| Auth | `signup_started` → `complete_registration` / server `user_login` |
| Retention | quest + referral + favorites (secondary) |
| GoGoPass (flag-off until launch) | `gogopass_entry_viewed` → `gogopass_entry_tapped{surface}` → `gogopass_paywall_viewed{surface}` → `gogopass_purchase_started` → `gogopass_purchase_result{outcome, error_code}`; server `gogopass_state_changed` (planned) is the revenue and churn truth |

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

The code half is done, not pending: `PosthogPersonDeletionService`
(`apps/api/src/analytics/posthog-person-deletion.service.ts`) is a durable
Mongo-backed queue, and `UserService.purgeDueAccountDeletions` enqueues a row
right after the Mongo anonymize commits. The drain calls PostHog's
`persons/bulk_delete/`, polls `deletion_status/`, then writes a suppression
tombstone. Do not re-implement it.

What is still open is **operational**, and it is the whole exposure:

1. `POSTHOG_PERSONAL_API_KEY` must be bound on the API service. Without it (or
   `POSTHOG_PROJECT_ID`) `processDue` returns before leasing, so erasure rows
   queue indefinitely and the PostHog person survives. Rows are preserved and
   drain retroactively once the key is bound — nothing is lost, but nothing is
   deleted either. The service now logs a one-shot warning naming the pending
   count so this state is visible instead of silent.
2. No live receipt exists yet: query PostHog for a purged `distinct_id`
   **after** a real erasure and confirm it is gone.

Delete this section only once (2) has been produced — a bound key is not proof
that the vendor call succeeded. Historical person-property cleanup is a
separate, unrelated task: `docs/posthog-person-property-purge.md`.
