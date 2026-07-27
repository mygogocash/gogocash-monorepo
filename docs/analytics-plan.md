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
| Affiliate click-out | `shop_click` → `cashback_activation_started` → `affiliate_deeplink_generated` → `affiliate_link_opened` → (`conversion_recorded`) |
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

PDPA Mongo purge does not yet delete the PostHog person (D14) — needs personal
API key + admin API call as a dedicated ticket.
