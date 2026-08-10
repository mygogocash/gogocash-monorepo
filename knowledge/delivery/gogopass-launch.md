---
type: Runbook
title: GoGoPass launch and rollback
description: Proof checklist for RevenueCat-backed GoGoPass on iOS, Android, and web.
tags: [audience:internal, delivery, money-path, membership]
timestamp: 2026-08-10T00:00:00+07:00
---

# GoGoPass launch and rollback

**Current posture:** code-ready candidate, customer rollout **off**. This file is
a receipt checklist; a checked code test is not evidence that a RevenueCat,
Apple, Google, Stripe, Railway, or customer flow is configured or accepted.

## Authority and data flow

```text
iOS / Android RevenueCat SDK          RevenueCat Web Billing (Stripe gateway)
                 \                    /
                  RevenueCat entitlement: gogopass
                      | webhook + bounded pull refresh
                      v
          GoGoCash RevenueCat Membership projection
             | withdrawal | Quest | Rating benefits
```

- RevenueCat is the GoGoPass entitlement authority on all three platforms.
- The existing direct Stripe endpoints under `/customer-billing/checkout`,
  `/portal`, and `/subscription` remain a separate legacy contract. Do not
  point the GoGoPass screen at those DTOs.
- GoGoPass customer status is `GET /customer-billing/gogopass`; reconciliation
  is `POST /customer-billing/gogopass/sync`.
- The authenticated client reserves an attempt-scoped pilot permit before
  charging. A different device cannot release or reuse that attempt's permit.
- Only exact server-allowed product IDs with THB 49 monthly or THB 490 annual
  pricing can proceed in the client adapter. The server still treats the signed
  RevenueCat entitlement lifecycle as payment truth.

## 1. Business and legal gate

- [ ] Founder approves THB 49/month, THB 490/year, and automatic renewal.
- [ ] Finance confirms the THB 60,000 reserve and the 100-account / THB 54,000
      projected-liability enrolment boundary.
- [ ] Counsel approves complete bilingual Privacy Notice 3.2 and Terms of Use
      2.3 built from the GoGoPass addenda under
      `docs/legal/thai-alignment/drafts/`.
- [ ] Legal Management publishes complete EN and TH documents with matching
      version/effective metadata, revision request key, SHA-256, and audit log.
- [ ] Product verifies the Terms reacceptance path before purchase. Privacy
      publication alone does not create a Terms acceptance receipt.
- [ ] Support receives the cancellation/deletion script: deleting a GoGoCash
      account does not cancel Apple, Google, or web billing.
- [ ] Privacy owner records the RevenueCat data-erasure procedure and retention
      rule. Local deletion detaches the RevenueCat identity and ends benefits;
      that is not proof of a provider-side erasure request.

## 2. RevenueCat project gate

Capture screenshots or exports with project/environment and timestamp visible.
Never paste keys or webhook secrets into a ticket or this repository.

- [ ] Production project and apps match the released iOS bundle ID, Android
      application ID, and web origin.
- [ ] Entitlement identifier is exactly `gogopass`.
- [ ] The current offering contains only the approved monthly and annual
      GoGoPass packages; record every exact product ID for the API allowlist.
- [ ] Monthly price is THB 49 and annual price is THB 490 on each launch
      platform. Resolve store-localisation/tax differences before enabling.
- [ ] Project restore behaviour is **Keep with original App User ID**. Record
      the dashboard receipt; `REVENUECAT_RESTORE_BEHAVIOR=keep_original` is an
      operator attestation and cannot configure the dashboard.
- [ ] Web Billing is connected to the intended Stripe live account, uses the
      approved products, and returns an HTTPS management URL.
- [ ] Webhook target is
      `POST https://<api-host>/customer-billing/webhooks/revenuecat` with two
      independent credentials: Authorization (32+ bytes of entropy) and the
      RevenueCat 32-byte HMAC secret encoded as exactly 64 hex characters.
- [ ] Test events prove valid delivery, duplicate idempotency, invalid
      Authorization rejection, invalid HMAC rejection, environment rejection,
      product rejection, transfer reconciliation, cancellation, expiry, billing
      issue, grace period, and renewal.

## 3. Store and web-build gate

- [ ] Production public keys use the correct platform prefixes: `appl_`,
      `goog_`, and `rcb_`; no production destination contains a `test_` key.
- [ ] A new iOS and Android store binary is built. GoGoPass adds native
      `react-native-purchases` and `expo-crypto`; an OTA update alone cannot add
      those modules to an older runtime.
- [ ] Apple and Google products are approved and attached to the submitted
      app versions, with subscription disclosures and review notes complete.
- [ ] Web build includes the intended RevenueCat Web Billing key and the exact
      production API origin.
- [ ] `EXPO_PUBLIC_ENABLE_GOGOPASS` remains `0` for every binary/build until
      sections 1–5 are signed off; enabling a server flag must not reveal an
      unaccepted native UI.

## 4. API and database gate

- [ ] Railway production identifies itself as production (`NODE_ENV=production`
      or recognised production Railway environment); sandbox entitlement spend
      must fail closed.
- [ ] `REVENUECAT_GOGOPASS_TIER_ID` points to an active, purchase-ready
      `MembershipTier`, not a manual or retired tier.
- [ ] `REVENUECAT_GOGOPASS_PILOT_USER_IDS` contains the reviewed, deduplicated
      Mongo user IDs for the admitted cohort and no more than 100 accounts.
      Accounts outside this server-owned list must fail before reserving a seat.
- [ ] `REVENUECAT_GOGOPASS_PRODUCT_IDS` is the exact comma-separated launch
      allowlist and contains no test or unrelated products.
- [ ] `REVENUECAT_ACCEPTED_ENVIRONMENT=production` and
      `REVENUECAT_RESTORE_BEHAVIOR=keep_original`.
- [ ] The production Mongo indexes are present and healthy, especially unique
      permit `slot`, partial unique `user_id`/`app_user_id`, unique webhook
      event ID, membership ownership, withdrawal-benefit idempotency, and Quest
      bonus ledger keys.
- [ ] The controlled GoGoPass migration reports webhook-inbox privacy `ready`
      after scrubbing every legacy `app_user_ids` field; new inbox writes retain
      only event/type, body hash, processing state, and bounded failure code.
- [ ] Exactly one scheduler owner logs `revenuecat_refresh=on`; every other API
      sharing that database logs it `off`.
- [ ] The hourly refresh selects only eligible provider-managed accounts,
      excludes disabled/deletion-pending/anonymised users, processes bounded
      batches, isolates subscriber failures, and does not overlap itself.
- [ ] Quest publication/purchase readiness rejects legacy-v1 and live/frozen
      provisional scoring paths that cannot rank or reverse the 20% bonus.

## 5. Acceptance gate

Use separate sandbox users first, then bounded real-money production accounts.
Record app version, API revision, provider event ID, local membership ID, UTC
timestamps, and redacted screenshots for each receipt.

- [ ] iOS monthly: purchase -> active entitlement -> benefits -> manage/cancel
      -> access through paid period -> expiry.
- [ ] Android annual: purchase -> active entitlement -> restore on second device
      for the same GoGoCash account -> manage/cancel -> expiry.
- [ ] Web monthly and annual: RevenueCat Web Billing charges the intended Stripe
      account and projects the same entitlement; legacy Stripe billing remains
      unchanged.
- [ ] Two-device simultaneous purchase: one attempt owns the permit; the other
      gets `GOGOPASS_PERMIT_CONFLICT`; cancelling one attempt cannot release the
      other device's permit.
- [ ] Admission: a non-cohort account is blocked before permit mutation or
      charge with `GOGOPASS_PILOT_NOT_INVITED`.
- [ ] Capacity: the 100th admitted account can activate; an admitted replacement
      account facing 100 already committed slots (for example after a controlled
      cohort rotation) is blocked before charge with `GOGOPASS_PILOT_FULL`;
      internal reserve/liability figures are absent from customer JSON.
- [ ] Withdrawal: first two eligible THB withdrawals in a membership month each
      receive at most THB 20; third receives none; retry is idempotent; coupon
      precedence and reversal/audit receipts match policy.
- [ ] Quest: eligible task-v2 award writes a distinct 20% bonus at the immutable
      conversion selection time; leaderboard includes it; reversal removes the
      same frozen bonus; incompatible quest models are blocked.
- [ ] Rating: active verified entitlement adds 20%, rounds down, caps at the
      normal maximum, and disappears after expiry/staleness.
- [ ] Freshness: provider outage does not create entitlement, and a projection
      older than 24 hours cannot spend new benefits.
- [ ] Account deletion: active/unknown billing warning is shown; deletion clears
      local tier/RevenueCat identity and benefit eligibility without claiming to
      cancel the provider subscription; deleted identity cannot be rehydrated by
      webhook or refresh.
- [ ] PDPA export contains curated membership/enrolment facts and excludes
      internal reserve, slot, security hash, and purchase-attempt token.

## 6. Enablement order

1. Keep customer visibility off.
2. Deploy the reviewed API revision with RevenueCat configured but disabled;
   verify boot, indexes, route inventory, and ownership receipts.
3. Enable `REVENUECAT_ENTITLEMENTS_ENABLED=true` on the single intended runtime,
   then repeat signed webhook and refresh smoke tests.
4. Complete the real-money acceptance accounts and reconcile RevenueCat, Stripe
   (web), stores, Mongo projections, benefits, and finance reserve.
5. Publish/reaccept legal documents.
6. Release store/web builds with `EXPO_PUBLIC_ENABLE_GOGOPASS=1` only after the
   named business, legal, finance, security, and release owners sign off.
7. Observe webhook failures, refresh age, pilot permits, benefit redemptions,
   Quest bonus/reversal rows, cancellations, and support contacts during the
   bounded rollout.

## Rollback

1. Stop new visibility: set hosted web builds to
   `EXPO_PUBLIC_ENABLE_GOGOPASS=0`; halt or supersede native rollout through the
   store/update channel appropriate to the shipped runtime.
2. Stop new provider reconciliation/enrolment:
   `REVENUECAT_ENTITLEMENTS_ENABLED=false`. Confirm webhook 503, customer status
   disabled, and `revenuecat_refresh=off` on every scheduler owner.
3. Do not delete membership, benefit, payment, permit, webhook, or audit rows.
   Preserve evidence for refunds, reconciliation, and legal claims.
4. Remember that the API switch is not an instant benefit clawback: an active
   projection can remain spendable until expiry or the 24-hour freshness limit.
   Use the existing money/Quest surface brakes only if incident severity justifies
   their broader customer impact.
5. Reconcile subscriptions that may still renew at Apple, Google, or web billing;
   disabling GoGoCash does not cancel provider billing. Contact affected members
   with counsel-approved instructions and record refund/cancellation receipts.

## Evidence boundary

| Evidence                               | Proves                           | Does not prove                                  |
| -------------------------------------- | -------------------------------- | ----------------------------------------------- |
| Unit/type/lint/build green             | Local code contract              | Dashboard or store configuration                |
| RevenueCat dashboard receipt           | Project setting at captured time | Deployed API accepts it                         |
| Railway boot/ownership receipt         | Effective runtime config         | Customer purchase works                         |
| Store build uploaded                   | Binary exists                    | Product approval or customer install            |
| Sandbox purchase                       | Test lifecycle                   | Real-money production settlement                |
| Production purchase + benefit receipts | Bounded end-to-end acceptance    | Every renewal, refund, transfer, or outage path |
