import type { GoGoPassRequiredIndex } from './gogopass-index.contract';

/**
 * GoGoPass billing ledger contract (brief §5.3): one immutable row per store
 * billing event reported by the HMAC-verified RevenueCat webhook. Rows are
 * `reported` facts for reconciliation and finance; entitlement still comes
 * only from the signed RevenueCat pull.
 */
export const GOGOPASS_BILLING_LEDGER_COLLECTION = 'gogopass_billing_events';

/**
 * Free-trial waiver claims. The rules live in gogopass-trial-benefit.policy
 * (which re-exports this); the name is declared here so this migration's
 * index contract can reference it without an import cycle.
 */
export const GOGOPASS_TRIAL_WAIVER_CLAIMS_COLLECTION =
  'gogopass_trial_waiver_claims';

export const GOGOPASS_BILLING_EVENT_TYPES = [
  'initial',
  'renewal',
  'product_change',
  'cancel',
  'uncancel',
  'billing_issue',
  'expiration',
  'refund',
  'refund_reversed',
  'transfer',
] as const;

export type GoGoPassBillingEventType =
  (typeof GOGOPASS_BILLING_EVENT_TYPES)[number];

/**
 * Events whose reported period means the member should be entitled until
 * `expires_at`. The reconciliation job looks for these without an active
 * Membership (`paid_not_member`).
 */
export const GOGOPASS_BILLING_ENTITLING_EVENT_TYPES: readonly GoGoPassBillingEventType[] =
  ['initial', 'renewal', 'product_change', 'uncancel'];

/**
 * A refund and its reversal, both keyed to the refunded store transaction.
 * A transaction with more `refund` than `refund_reversed` rows is refunded:
 * its paid period no longer entitles, so reconciliation never checks it.
 */
export const GOGOPASS_BILLING_REFUND_EVENT_TYPES: readonly GoGoPassBillingEventType[] =
  ['refund', 'refund_reversed'];

/**
 * Events that move money, and so carry `price_minor` as reported: a charge
 * (`initial`, `renewal`), a refund (always stored negative) or a reversed
 * refund (always stored positive). Every other event records `price_minor: 0`
 * even though RevenueCat repeats the latest transaction's price on it; that
 * way any sum of `price_minor` (the monthly RC Charts / store comparison, the
 * admin ledger view) counts each charge exactly once.
 *
 * `product_change` is deliberately NOT a money event: RevenueCat reports the
 * charge for an upgrade, downgrade or crossgrade on the accompanying RENEWAL
 * (App Store) or INITIAL_PURCHASE (Google Play) event, immediately or at the
 * next renewal (RevenueCat webhook event flows, product changes).
 */
export const GOGOPASS_BILLING_MONEY_EVENT_TYPES: readonly GoGoPassBillingEventType[] =
  ['initial', 'renewal', 'refund', 'refund_reversed'];

export const GOGOPASS_BILLING_PERIOD_TYPES = [
  'trial',
  'intro',
  'normal',
  'promotional',
  'prepaid',
] as const;

export type GoGoPassBillingPeriodType =
  (typeof GOGOPASS_BILLING_PERIOD_TYPES)[number];

/** The persisted shape, minus the user link the service resolves. */
export type GoGoPassBillingEventRow = {
  app_user_id?: string;
  currency?: string;
  environment?: 'production' | 'sandbox';
  event_id: string;
  event_type: GoGoPassBillingEventType;
  expires_at?: Date;
  is_family_share?: boolean;
  new_product_id?: string;
  observed_at: Date;
  original_transaction_id?: string;
  period_type?: GoGoPassBillingPeriodType;
  /**
   * Signed integer minor units of `currency` (satang for THB): the reported
   * amount for a money event (refunds negative, reversals positive), 0 for
   * every other event (see GOGOPASS_BILLING_MONEY_EVENT_TYPES). Absent only
   * when a money event's amount was missing or not exact in the currency.
   */
  price_minor?: number;
  product_id?: string;
  provider: 'revenuecat';
  /** Raw RevenueCat event type, kept for audit (for example CANCELLATION). */
  provider_event_type: string;
  purchased_at?: Date;
  /** Lower-cased RevenueCat cancel or expiration reason. */
  reason?: string;
  received_at: Date;
  store: string;
  /** Store transaction id, or `event:<event id>` for events that carry none (TRANSFER). */
  store_transaction_id: string;
  verification: 'reported';
};

/**
 * Indexes the ledger requires before any write. Kept out of
 * GOGOPASS_REQUIRED_INDEXES on purpose: adding them there would fail every
 * existing GoGoPass path closed until this migration runs, while the ledger
 * itself is off by default.
 */
export const GOGOPASS_BILLING_LEDGER_REQUIRED_INDEXES: readonly GoGoPassRequiredIndex[] =
  [
    {
      collection: GOGOPASS_BILLING_LEDGER_COLLECTION,
      key: { store: 1, store_transaction_id: 1, event_type: 1 },
      name: 'uniq_gogopass_billing_store_transaction_event',
      unique: true,
    },
    {
      collection: GOGOPASS_BILLING_LEDGER_COLLECTION,
      key: { event_type: 1, expires_at: 1, _id: 1 },
      name: 'gogopass_billing_reconciliation',
    },
    {
      collection: GOGOPASS_BILLING_LEDGER_COLLECTION,
      key: { user_id: 1, event_type: 1, observed_at: 1 },
      name: 'gogopass_billing_user_events',
      partialFilterExpression: { user_id: { $type: 'objectId' } },
    },
    {
      collection: GOGOPASS_BILLING_LEDGER_COLLECTION,
      key: { app_user_id: 1 },
      name: 'gogopass_billing_app_user',
      partialFilterExpression: { app_user_id: { $type: 'string' } },
    },
  ];

/**
 * Read-path indexes created by the same migration but NOT required by the
 * ledger writer: without them every query stays correct, only slower.
 *
 * - memberships.provider_app_user_id serves the paid_not_member exclusion
 *   (`$lookup` per candidate account) and the per-account membership check.
 *   It is deliberately not partial: a `$lookup` matches through `$expr` with
 *   a variable, which the planner can never prove satisfies a partial filter,
 *   so a partial index would be ignored and every candidate would scan the
 *   collection (quadratic in the number of subscribers).
 * - revenuecat_webhook_inbox {status, updatedAt} serves the admin console's
 *   webhook-failure list and counts, which otherwise scan the inbox.
 * - gogopass_trial_waiver_claims {withdraw_id} serves the trial-claim lookup
 *   when a member corrects a trial-waived withdrawal's payout details and
 *   the claim release when the waiver is freed, which otherwise scan every
 *   claim. Claims always carry `withdraw_id`, so the index is not partial.
 */
export const GOGOPASS_BILLING_LEDGER_SUPPORT_INDEXES: readonly GoGoPassRequiredIndex[] =
  [
    {
      acceptedLegacyNames: ['provider_app_user_id_1'],
      collection: 'memberships',
      key: { provider_app_user_id: 1 },
      name: 'gogopass_membership_provider_app_user',
    },
    {
      acceptedLegacyNames: ['status_1_updatedAt_-1'],
      collection: 'revenuecat_webhook_inbox',
      key: { status: 1, updatedAt: -1 },
      name: 'gogopass_webhook_inbox_status_updated',
    },
    {
      collection: GOGOPASS_TRIAL_WAIVER_CLAIMS_COLLECTION,
      key: { withdraw_id: 1 },
      name: 'gogopass_trial_waiver_claims_withdraw',
    },
  ];
