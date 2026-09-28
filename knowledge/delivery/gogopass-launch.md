---
type: Runbook
title: GoGoPass launch and rollback
description: Proof checklist for RevenueCat-backed GoGoPass on iOS, Android, and web.
tags: [audience:internal, delivery, money-path, membership]
timestamp: 2026-08-10T00:00:00+07:00
---

# GoGoPass launch and rollback

**Current posture:** production-ready **code/catalog candidate**; customer
rollout **off** until enablement order (§6) and post–quest sandbox gate (§7)
are signed off. This file is a receipt checklist; a checked code test is not
evidence that a RevenueCat, Apple, Google, Stripe, Railway, or customer flow is
configured or accepted.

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
- [x] Monthly price is THB 49 and annual price is THB 490 on each launch
      platform. Resolve store-localisation/tax differences before enabling.
      Web Billing prices are immutable after create — wrong THB means new
      products, offering package swap, and `REVENUECAT_GOGOPASS_PRODUCT_IDS`
      update together. **Receipt:** RC v2 `gogopass_*_thb_v2` + offering swap
      (issue #1867, 2026-08-24).
- [x] New-member free trial is exactly 3 months (`P3M`, eligibility
      `never_subscribed`) on both monthly and annual Web Billing products.
      **Receipt:** RC v2 products (issue #1867, 2026-08-24).
- [x] Customer paywall/checkout discloses trial length and post-trial THB
      price before purchase (branded checkout hero + plan cards + CTA; i18n
      EN/TH/VI). **Receipt:** PR #2056 + hero alignment PR.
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
- [ ] Billing ledger expand migration: run
      `npm run migrate:gogopass-billing-ledger -w gogocash-api` (dry-run, the
      default), review it, then re-run with
      `-- --apply --confirm-audit-reviewed --confirm-target=<hosts>/<database>`
      until it reports `ready: true`: every `gogopass_billing_events` index plus
      the `memberships.provider_app_user_id` and webhook-inbox
      `{status, updatedAt}` support indexes exist, and every convertible waiver
      redemption carries integer satang. `satang.needsReview` counts legacy
      rows whose float amounts are not exact satang or disagree with stored
      satang; they are quarantined (never rounded, never overwritten), listed
      for finance review, and do not block `ready`. Exit code 1 means apply
      still has work, an index needs a reviewed repair, or the run failed.
- [ ] `GOGOPASS_PAYOUT_FINGERPRINT_SECRET` (at least 32 characters, generated
      per environment, never copied between environments) is set before trial
      waivers are expected; without it no trial waiver can be claimed.
- [ ] Every GoGoPass launch flag is set explicitly at its fail-closed value
      before sales open (`docs/railway-env-matrix.md`, `apps/api/.env.example`):
      `GOGOPASS_PUBLIC_ADMISSION_ENABLED=false`, `GOGOPASS_SALES_OPEN=false`,
      `GOGOPASS_TRIAL_BENEFIT_POLICY=limited`,
      `GOGOPASS_TRIAL_REMINDER_ENABLED=false`,
      `GOGOPASS_BILLING_LEDGER_ENABLED=false`,
      `GOGOPASS_RECONCILIATION_ENABLED=false`, and an empty
      `REVENUECAT_REVIEW_SANDBOX_USER_IDS` until the App Review accounts exist.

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
3. Run the billing ledger migration (section 4) until it reports
   `ready: true`. The ledger writer refuses to write until its indexes exist.
4. Enable `REVENUECAT_ENTITLEMENTS_ENABLED=true` on the single intended runtime,
   then repeat signed webhook and refresh smoke tests.
5. Set `GOGOPASS_BILLING_LEDGER_ENABLED=true` on the stack that serves the
   RevenueCat webhook and confirm one signed test event writes exactly one
   `gogopass_billing_events` row. Then set
   `GOGOPASS_RECONCILIATION_ENABLED=true` on the single `CRON_ENABLED` owner.
   The 04:20 Bangkok run logs `gogopass_reconciliation ...` counts; a
   `budget_exhausted=true` warning means candidates were deferred to a later
   run. Route the P1 `ops.gogopass.paid_not_member` alert (target 0) and the
   `ops.gogopass.member_not_paid` alert to the named on-call owner.
6. Complete the real-money acceptance accounts and reconcile RevenueCat, Stripe
   (web), stores, Mongo projections, benefits, and finance reserve. Monthly
   finance sums of `price_minor` count `environment: production` rows only;
   events that move no money record 0.
7. Publish/reaccept legal documents.
8. Open sales with `GOGOPASS_SALES_OPEN=true` (pilot rules still apply). Set
   `GOGOPASS_PUBLIC_ADMISSION_ENABLED=true` only after the pilot is signed off.
   Trial fee waivers additionally need the ledger on and
   `GOGOPASS_PAYOUT_FINGERPRINT_SECRET` set.
9. Release store/web builds with `EXPO_PUBLIC_ENABLE_GOGOPASS=1` only after the
   named business, legal, finance, security, and release owners sign off.
10. Observe webhook failures, refresh age, pilot permits, benefit redemptions,
    Quest bonus/reversal rows, cancellations, reconciliation alerts, and
    support contacts during the bounded rollout.

## 7. Post–quest-window sandbox gate (#1867)

Queued after the live August quest window closes (**2026-08-31 23:59
Asia/Bangkok**). Do not enable sandbox purchase or flip customer visibility
until then — `canPurchase` stays blocked with `quest_incompatible` while the
quest is live and `QUEST_TASK_V2_ENABLED=false`.

**Scheduled purchase open (recommended):** set
`REVENUECAT_GOGOPASS_PURCHASE_OPENS_AT=2026-09-01T00:00:00+07:00` on the API
before enabling entitlements. Enrollment/permit/purchase stay fail-closed with
`purchase_not_open` until that instant even if RC is already on. Unset means no
schedule gate (staging/dev). This does **not** flip
`EXPO_PUBLIC_ENABLE_GOGOPASS` or auto-enable `REVENUECAT_ENTITLEMENTS_ENABLED`.

### Preconditions (day-of)

- [ ] `REVENUECAT_GOGOPASS_PURCHASE_OPENS_AT=2026-09-01T00:00:00+07:00` set on
      the intended API runtime (or cleared only for intentional unscheduled
      staging). Confirm status returns `purchase_not_open` before T0 and clears
      at/after T0.
- [ ] Quest window ended; no overlapping live quest blocks GoGoPass purchase.
- [ ] `QUEST_TASK_V2_ENABLED=true` on the intended API runtime (preview first,
      then production only after acceptance).
- [ ] Pilot user on `REVENUECAT_GOGOPASS_PILOT_USER_IDS`; cohort not full.
- [ ] RC v2 products (`gogopass_*_thb_v2`) on offering `default`; API allowlist
      includes v2 + legacy ids.

### Build and surface

- [ ] EAS profile **`staging-gogopass`** (`EXPO_PUBLIC_ENABLE_GOGOPASS=1`,
      staging API). Native store binaries still required for iOS/Android RC SDK.
- [ ] Authed test account opens `/membership` (or membership entry from profile).

### Sandbox proof (device — never fake)

Record app build id, API revision, RC sandbox transaction id, local membership
projection id, UTC timestamps, and redacted EN + TH screenshots.

- [ ] Hero shows **3 months free** + post-trial **฿49 / ฿490** pricing.
- [ ] Branded checkout plan cards + CTA match hero (trial disclosure AC #6).
- [ ] **Monthly** sandbox purchase → active `gogopass` entitlement → benefits
      surface as active (or explicit stale/verify state if webhook delayed).
- [ ] **Restore purchases** from the paywall succeeds for the same GoGoCash
      account after reinstall or second session.
- [ ] Optional for broader launch: **annual** purchase + second-device restore
      (Android); web monthly/annual via RC Web Billing sandbox.

### Close #1867

- [ ] Attach receipts to issue #1867 (screenshots + sandbox transaction ids).
- [ ] Mark `docs/releases/v0.7.0.md` sandbox-purchase row done when proof exists.
- [ ] Keep production `EXPO_PUBLIC_ENABLE_GOGOPASS=0` until section 6
      enablement owners sign off — sandbox proof ≠ production rollout.

## Rollback

1. Stop new sales first: `GOGOPASS_SALES_OPEN=false` on the API. It takes
   effect without a build, refuses every new purchase with `sales_closed` in
   pilot and public mode, and keeps honouring members who already paid.
2. Stop new visibility: set the app-chrome `feature.gogopass` gate to `hidden`
   for the market (runtime, no build), set hosted web builds to
   `EXPO_PUBLIC_ENABLE_GOGOPASS=0`, and halt or supersede native rollout through
   the store/update channel appropriate to the shipped runtime.
3. Only if provider projection itself is unsafe, stop new provider
   reconciliation/enrolment: `REVENUECAT_ENTITLEMENTS_ENABLED=false`. Confirm
   webhook 503, customer status disabled, and `revenuecat_refresh=off` on every
   scheduler owner.
4. Do not delete membership, benefit, payment, permit, webhook, billing ledger,
   trial-claim, or audit rows. Preserve evidence for refunds, reconciliation,
   and legal claims. `GOGOPASS_BILLING_LEDGER_ENABLED=false` and
   `GOGOPASS_RECONCILIATION_ENABLED=false` stop new ledger rows and the daily
   job; neither needs undoing.
5. Remember that the API switch is not an instant benefit clawback: an active
   projection can remain spendable until expiry or the 24-hour freshness limit.
   Use the existing money/Quest surface brakes only if incident severity justifies
   their broader customer impact.
6. Reconcile subscriptions that may still renew at Apple, Google, or web billing;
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
