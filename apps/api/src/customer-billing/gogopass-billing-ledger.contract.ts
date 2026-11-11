import mongoose from 'mongoose';
import type { Types } from 'mongoose';
import type { GoGoPassRequiredIndex } from './gogopass-index.contract';

/**
 * #4069 (D21): one immutable row per store billing event reported by the
 * verified RevenueCat webhook. Rows are reported facts for billing history
 * and finance; entitlement still comes only from the signed RevenueCat pull.
 * Ported from 6ca004ca9 (lost in the 16 Oct reset), keyed on RevenueCat's
 * event id as the idempotency key.
 */
export const GOGOPASS_BILLING_LEDGER_COLLECTION = 'gogopass_billing_events';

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
 * Events that move money and so carry `price_minor` as reported: a charge
 * (initial, renewal), a refund (stored negative) or a reversed refund (stored
 * positive). Every other event records 0 even though RevenueCat repeats the
 * latest price on it, so a sum of `price_minor` counts each charge once.
 * `product_change` is not a money event: RevenueCat reports that charge on the
 * accompanying RENEWAL or INITIAL_PURCHASE.
 * The store transaction fence (uniq_gogopass_billing_store_transaction_event)
 * keeps its own frozen copy of these four types. Changing this list does not
 * change that index. Changing the index needs a reviewed drop and rebuild.
 * A type added here is not fenced by store transaction until then, and a
 * schema spec fails while the two lists differ.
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

/** The persisted shape, minus the member link the writer resolves. */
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
  /** Signed integer minor units (satang for THB); see the money event list. */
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
  /** Store transaction id, or `event:<event id>` when there is none (TRANSFER). */
  store_transaction_id: string;
  verification: 'reported';
};

/**
 * Indexes the writer requires before any write. Created only by
 * `npm run migrate:gogopass-billing-ledger`; kept out of
 * GOGOPASS_REQUIRED_INDEXES so a missing ledger index never closes the other
 * GoGoPass paths. The store transaction fence covers money events only: a
 * repeated cancellation or plan change in one period shares its store
 * transaction, and its event id index alone keeps it.
 */
export const GOGOPASS_BILLING_LEDGER_REQUIRED_INDEXES: readonly GoGoPassRequiredIndex[] =
  [
    {
      collection: GOGOPASS_BILLING_LEDGER_COLLECTION,
      key: { event_id: 1 },
      name: 'uniq_gogopass_billing_event_id',
      unique: true,
    },
    {
      collection: GOGOPASS_BILLING_LEDGER_COLLECTION,
      key: { store: 1, store_transaction_id: 1, event_type: 1 },
      name: 'uniq_gogopass_billing_store_transaction_event',
      // A frozen literal, deliberately not read from the money list above.
      // Its filter must never change once the migration has built the index.
      // A changed index is reported as a conflict and never rewritten, so a
      // change needs a reviewed manual drop and rebuild.
      partialFilterExpression: {
        event_type: {
          $in: ['initial', 'renewal', 'refund', 'refund_reversed'],
        },
      },
      unique: true,
    },
    {
      collection: GOGOPASS_BILLING_LEDGER_COLLECTION,
      key: { user_id: 1, event_type: 1, observed_at: 1 },
      name: 'gogopass_billing_user_events',
      partialFilterExpression: {
        user_id: { $type: 'objectId' },
      },
    },
    {
      collection: GOGOPASS_BILLING_LEDGER_COLLECTION,
      key: { app_user_id: 1 },
      name: 'gogopass_billing_app_user',
      partialFilterExpression: {
        app_user_id: { $type: 'string' },
      },
    },
  ];

/**
 * #4069: the ledger rows of one member. A row is theirs when it carries the
 * member link, or when it carries the account's own RevenueCat id: the writer
 * leaves the link off while the account is pending deletion, so a member who
 * cancels the deletion keeps those rows through the second clause. The
 * erasure unlinks exactly these rows (GoGoPassAccountLifecycleService).
 * A member read needs two more rules, because a cancel that lands while the
 * purge is erasing the account lets a webhook link a row after the unlink,
 * and this filter alone would still select that row by its member link: it
 * returns nothing for an account with anonymized_at set, and it drops any
 * row whose member link names another account. gogopassBillingMemberReadFilter
 * and GoGoPassBillingMemberDataService apply them. A missing or blank id adds
 * no clause: a query for a missing id would select every row that has none.
 */
export function gogopassBillingMemberRowsFilter(
  userId: Types.ObjectId,
  revenueCatAppUserId?: unknown,
): { $or: Array<{ user_id: Types.ObjectId } | { app_user_id: string }> } {
  const appUserId =
    typeof revenueCatAppUserId === 'string' ? revenueCatAppUserId.trim() : '';
  return appUserId
    ? { $or: [{ user_id: userId }, { app_user_id: appUserId }] }
    : { $or: [{ user_id: userId }] };
}

/**
 * #4069: what a member read selects: the member's rows
 * (gogopassBillingMemberRowsFilter) minus any row whose member link names
 * another account. `$in: [null, userId]` keeps a row with no link (null
 * matches a missing field) and a row linked to this member. The caller must
 * also return nothing for an anonymized account
 * (GoGoPassBillingMemberDataService).
 */
export function gogopassBillingMemberReadFilter(
  userId: Types.ObjectId,
  revenueCatAppUserId?: unknown,
): {
  $and: [
    ReturnType<typeof gogopassBillingMemberRowsFilter>,
    { user_id: { $in: Array<Types.ObjectId | null> } },
  ];
} {
  return {
    $and: [
      gogopassBillingMemberRowsFilter(userId, revenueCatAppUserId),
      { user_id: mongoose.trusted({ $in: [null, userId] }) },
    ],
  };
}
