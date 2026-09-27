import { isDeepStrictEqual } from 'node:util';

export type GoGoPassRequiredIndex = {
  acceptedLegacyNames?: readonly string[];
  collection: string;
  key: Readonly<Record<string, 1 | -1>>;
  name: string;
  partialFilterExpression?: Readonly<Record<string, unknown>>;
  unique?: true;
};

export type GoGoPassIndexInfo = {
  collation?: { locale?: unknown };
  expireAfterSeconds?: unknown;
  hidden?: boolean;
  key?: Record<string, unknown>;
  name?: string;
  partialFilterExpression?: Record<string, unknown>;
  sparse?: boolean;
  unique?: boolean;
};

/**
 * One contract is shared by the out-of-band migration and every runtime
 * mutation preflight. Canonical names (plus explicitly pinned legacy aliases)
 * make rollout receipts auditable; exact options prevent a sparse or
 * non-unique lookalike from being accepted.
 */
export const GOGOPASS_REQUIRED_INDEXES: readonly GoGoPassRequiredIndex[] = [
  {
    collection: 'users',
    key: { revenuecat_app_user_id: 1 },
    name: 'uniq_user_revenuecat_app_user_id',
    partialFilterExpression: {
      revenuecat_app_user_id: { $type: 'string', $gt: '' },
    },
    unique: true,
  },
  {
    acceptedLegacyNames: ['user_id_1'],
    collection: 'memberships',
    key: { user_id: 1 },
    name: 'uniq_membership_user_id',
    unique: true,
  },
  {
    collection: 'memberships',
    key: {
      source: 1,
      provider_environment: 1,
      provider_entitlement_id: 1,
      provider_product_id: 1,
      last_verified_at: 1,
      _id: 1,
    },
    name: 'gogopass_revenuecat_refresh',
    partialFilterExpression: {
      source: 'revenuecat',
      provider_app_user_id: { $type: 'string' },
    },
  },
  {
    collection: 'gogopass_enrollment_permits',
    key: { slot: 1 },
    name: 'uniq_gogopass_permit_slot',
    unique: true,
  },
  {
    collection: 'gogopass_enrollment_permits',
    key: { user_id: 1 },
    name: 'uniq_gogopass_permit_user',
    partialFilterExpression: { user_id: { $type: 'objectId' } },
    unique: true,
  },
  {
    collection: 'gogopass_enrollment_permits',
    key: { app_user_id: 1 },
    name: 'uniq_gogopass_permit_app_user',
    partialFilterExpression: { app_user_id: { $type: 'string', $gt: '' } },
    unique: true,
  },
  {
    collection: 'gogopass_enrollment_permits',
    key: { status: 1, reserved_until: 1 },
    name: 'gogopass_permit_status_expiry',
  },
  {
    collection: 'gogopass_enrollment_permits',
    key: { status: 1, purchase_started_at: 1, _id: 1 },
    name: 'gogopass_purchase_started_reconciliation',
  },
  {
    collection: 'revenuecat_webhook_inbox',
    key: { event_id: 1 },
    name: 'uniq_revenuecat_webhook_event_id',
    unique: true,
  },
  {
    collection: 'gogopass_benefit_redemptions',
    key: { withdraw_id: 1, benefit_key: 1 },
    name: 'uniq_gogopass_withdraw_benefit',
    unique: true,
  },
  {
    collection: 'gogopass_benefit_redemptions',
    key: { user_id: 1, benefit_key: 1, period_start: 1, slot: 1 },
    name: 'uniq_gogopass_monthly_benefit_slot',
    unique: true,
  },
  {
    collection: 'gogopass_benefit_redemptions',
    key: { user_id: 1, benefit_key: 1, period_start: 1 },
    name: 'gogopass_monthly_benefit_usage',
  },
];

/**
 * A `revenuecat_app_user_id` lookup that `uniq_user_revenuecat_app_user_id`
 * can serve. MongoDB plans a partial index only when the query itself
 * restates the index's filter (`$type` is never inferred from an equality),
 * so a bare `{ $in: ids }` scans the whole users collection on every
 * webhook. The ids are non-empty strings already, so the result is the same.
 */
export function revenueCatAppUserIdLookup(appUserIds: readonly string[]): {
  $gt: '';
  $in: string[];
  $type: 'string';
} {
  return { $gt: '', $in: [...appUserIds], $type: 'string' };
}

export function gogopassIndexMatches(
  index: GoGoPassIndexInfo,
  required: GoGoPassRequiredIndex,
): boolean {
  const simpleCollation =
    index.collation === undefined || index.collation?.locale === 'simple';
  return (
    (index.name === required.name ||
      required.acceptedLegacyNames?.includes(index.name ?? '') === true) &&
    isDeepStrictEqual(index.key, required.key) &&
    (required.unique ? index.unique === true : index.unique !== true) &&
    isDeepStrictEqual(
      index.partialFilterExpression,
      required.partialFilterExpression,
    ) &&
    index.sparse !== true &&
    index.hidden !== true &&
    index.expireAfterSeconds === undefined &&
    simpleCollation
  );
}
