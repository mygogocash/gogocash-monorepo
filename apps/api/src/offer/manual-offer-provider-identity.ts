import mongoose from 'mongoose';
export const MANUAL_OFFER_PROVIDER_IDENTITY_INDEX =
  'manual_offer_provider_identity_unique_v1';

export const MANUAL_OFFER_PROVIDER_IDENTITY_INDEX_KEYS = {
  source: 1,
  provider_offer_id: 1,
  provider_merchant_id: 1,
} as const;

export const MANUAL_OFFER_PROVIDER_IDENTITY_PARTIAL_FILTER = {
  source: 'manual',
  provider_offer_id: mongoose.trusted({ $type: 'number' }),
  provider_merchant_id: mongoose.trusted({ $type: 'number' }),
} as const;
