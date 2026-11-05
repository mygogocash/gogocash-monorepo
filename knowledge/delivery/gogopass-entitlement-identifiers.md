---
type: Policy
title: GoGoPass entitlement identifiers are frozen
description: The entitlement stays `gogopass`; RevenueCat dashboard values must match exactly because eligibility fails closed.
tags: [audience:internal, delivery, money-path, membership]
timestamp: 2026-08-10T00:00:00+07:00
---

# GoGoPass entitlement identifiers are frozen

The GoGoPass entitlement identifier is **`gogopass`**. It is not renamed to
"GoGoCash Pro" or anything else. Founder decision, 2026-08-10, recorded on
issue #1665.

## Why this is a policy and not a preference

`exactProviderIdentity()` in
`apps/api/src/customer-billing/revenuecat-benefit-eligibility.ts` compares the
provider identity fields **exactly** and **fails closed**. A mismatch between the
RevenueCat dashboard and this repo does not raise an error, log a warning, or
degrade visibly — it simply returns `false`, so the customer pays and receives no
entitlement.

That failure mode is why the identifiers are frozen rather than tidied. Renaming
is not a config edit; it is a coordinated change across the dashboard, the
environment variables below, and every existing membership row.

## The values that must match

| Field | Required value | Source of truth |
| --- | --- | --- |
| entitlement identifier | `gogopass` | `REVENUECAT_ENTITLEMENT_ID` |
| product id (annual) | `gogopass_annual_thb_v2` | `REVENUECAT_GOGOPASS_PRODUCT_IDS` |
| product id (monthly) | `gogopass_monthly_thb_v2` | `REVENUECAT_GOGOPASS_PRODUCT_IDS` |
| product id (annual, legacy ฿390) | `gogopass_annual_thb` | keep in allowlist until no active rows |
| product id (monthly, legacy ฿39) | `gogopass_monthly_thb` | keep in allowlist until no active rows |
| environment | must equal `REVENUECAT_ACCEPTED_ENVIRONMENT` | env (`sandbox` until acceptance) |
| tier id | must equal `REVENUECAT_GOGOPASS_TIER_ID` | env |
| source | `revenuecat` | written by the provider |

## Display names are not identifiers

"GoGoPass", "GoGoCash Pro" or any other customer-facing wording may be used
freely in the paywall, store listings and marketing. Display strings are never
compared. Only the identifiers in the table above participate in eligibility, so
branding can change without touching the money path.

## Web Billing price changes

RevenueCat Web Billing cannot edit an existing product’s currency amounts.
Raising monthly/annual THB (for example 39 → 49) requires **new** store
identifiers, entitlement attach, offering package swap, and an allowlist update
to `REVENUECAT_GOGOPASS_PRODUCT_IDS` in the same cut. Keep old products attached
only until the new IDs are live in production env; then detach/archive.

## What this constrains

- Adding a new GoGoPass product means adding its id to
  `REVENUECAT_GOGOPASS_PRODUCT_IDS` **and** creating it in the dashboard with the
  matching identifier. Either alone grants nothing.
- Promoting from sandbox to production requires
  `REVENUECAT_ACCEPTED_ENVIRONMENT` and the membership rows' recorded
  environment to agree; `resolveGoGoPassBenefitEnvironment()` fails closed to
  production on an unsafe sandbox value.
- A paywall or Customer Center surface (issue #1665) reads the existing
  `gogopass` offering. It must not introduce a second entitlement identifier.
- The tier `REVENUECAT_GOGOPASS_TIER_ID` names can be neither deleted nor
  turned Off from the admin, even with no member on it.
  `DELETE /admin/membership/tiers/:id` answers 409
  `MEMBERSHIP_TIER_REVENUECAT_MAPPED` (#4367 OD1, founder decision 3 Nov
  2026), and so does a `PUT /admin/membership/tiers/:id` that sets
  `is_active` false (#5535, founder decision 4 Nov 2026), before anything is
  written. While that tier is Off, every purchase and renewal sync answers
  503 "Membership tier is not configured for enrollment.": the app's sync,
  the RevenueCat webhook and the hourly refresh. Benefits need a check within
  24 hours, so every GoGoPass member would lose them within about a day.
- Retiring that tier is an identifier change under this policy, not a
  variable edit. It needs an owner decision, and goes in this order:
  1. Create the new tier and keep it On. The refusal guards only the tier
     mapped now: a tier that is Off when it is mapped gives every member the
     same 503 at once.
  2. Stop new sales in the app. Set `REVENUECAT_GOGOPASS_PURCHASE_OPENS_AT`
     on `gogocash-api` to an instant far in the future: new enrolment and
     purchase in the app then answer 503 `GOGOPASS_PURCHASE_NOT_OPEN`, while
     members already on GoGoPass keep syncing and renewing (see
     [GoGoPass rollout controls](kill-switches.md#gogopass-rollout-controls)).
     It does not stop the stores: a former member who resubscribes in a
     store is still synced, so the move in step 3 covers rows written after
     this step too.
  3. In one cut, move every RevenueCat membership row to the new tier
     (`tier_id` and each `provider_entitlement_periods[].tier_id`), and point
     `REVENUECAT_GOGOPASS_TIER_ID` at it on every service that reads it:
     `gogocash-api`, and every scheduler owner that
     [GoGoPass launch and rollback](gogopass-launch.md) names.
  4. Reopen sales: unset `REVENUECAT_GOGOPASS_PURCHASE_OPENS_AT`, or restore
     its earlier value. While it is set, the app tells everyone that
     enrolment opens later.
  5. Only then turn the old tier Off or delete it from the admin.

  Never point `REVENUECAT_GOGOPASS_TIER_ID` at another tier on its
  own. `exactProviderIdentity()`, `revenueCatBenefitMembershipFilter()` and
  the hourly refresh (`RevenueCatEntitlementRefreshService`) accept only rows
  on the configured tier, so every current GoGoPass member would lose the
  withdraw fee waiver and the credit-score and quest boosts at once. The
  refresh would skip their rows too, so each member would move only when
  their own app sync or a RevenueCat webhook runs. Anything else that names
  the tier id, such as a quest audience (`audience.tier_ids`), moves in the
  same cut.

See [GoGoPass launch and rollback](gogopass-launch.md) for the ordered launch
receipts.
