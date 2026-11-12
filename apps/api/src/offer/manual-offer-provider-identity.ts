export const MANUAL_OFFER_PROVIDER_IDENTITY_INDEX =
  'manual_offer_provider_identity_unique_v1';

export const MANUAL_OFFER_PROVIDER_IDENTITY_INDEX_KEYS = {
  source: 1,
  provider_offer_id: 1,
  provider_merchant_id: 1,
} as const;

// An index partialFilterExpression, never a query filter: it stays plain
// (sanitizeFilter does not read it, and listIndexes returns it unmarked).
export const MANUAL_OFFER_PROVIDER_IDENTITY_PARTIAL_FILTER = {
  source: 'manual',
  provider_offer_id: { $type: 'number' },
  provider_merchant_id: { $type: 'number' },
} as const;
