import { canonicalConversionAddress } from 'src/quest-task-engine/conversion-provider-identity';

import {
  CONVERSION_CAP_IDENTITY_FIELDS,
  conversionOfferJoin,
  isManualCatalogConversion,
  type ConversionCapIdentity,
  type OfferMaxCapReader,
} from './conversion-offer-identity.util';
import {
  DEFAULT_MAX_CAP_ENFORCE_FROM,
  effectiveMaxCap,
  resolveMaxCapEnforceFrom,
} from './withdraw-conversion-cap';

/**
 * #3106 — write-once brand terms on a conversion at first ingest.
 *
 * Admin Fee Structure / offer Max cap edits must not re-price old orders. The
 * dated brand-terms history + admin UI is a follow-up (screens blocked under
 * #3127); this snapshot is the runtime lock for new rows.
 */
export const PURCHASE_TERMS_FIELDS = [
  'terms_fee_percent',
  'terms_max_cap',
  'terms_member_rate',
  'terms_snapshot_at',
] as const;

export type PurchaseTermsSnapshot = {
  terms_fee_percent: number;
  /** Omitted when the purchase is fee-only (pre-disclosure / uncapped). */
  terms_max_cap?: number;
  /** Member-facing rate (%) at purchase when known; omitted when unknown. */
  terms_member_rate?: number;
  terms_snapshot_at: Date;
};

export type PurchaseTermsOutcome =
  | 'missing'
  | 'already_decided'
  | 'stamped';

export type PurchaseTermsConversionStore = {
  findOne: (
    filter: Record<string, unknown>,
    projection: Record<string, 1>,
  ) => { lean: () => PromiseLike<unknown> };
  updateOne: (
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
  ) => PromiseLike<unknown>;
};

export type FeeRateReader = {
  findOne: () => {
    lean: () => PromiseLike<{ system?: unknown; max_cap?: unknown } | null>;
  };
};

function storedRowFilter(
  conversion: Record<string, unknown>,
): Record<string, unknown> {
  const address = canonicalConversionAddress(conversion);
  return address.source === 'involve' &&
    conversion.conversion_id !== undefined &&
    conversion.conversion_id !== null
    ? { conversion_id: conversion.conversion_id }
    : { ...address };
}

function parseMemberRate(raw: unknown): number | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return raw;
  if (typeof raw !== 'string') return undefined;
  const n = Number(raw.trim().replace(/%/g, ''));
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

/** Pure builder — used by the stamp and by unit tests. */
export function buildPurchaseTermsSnapshot(args: {
  feeSystemPercent: number;
  feeMaxCap: number;
  offerMaxCap?: number | null;
  catalogMaxCap?: number | null;
  datetimeConversion: Date | string | number | null | undefined;
  memberRate?: number | null;
  cutoff?: Date;
  now?: Date;
}): PurchaseTermsSnapshot {
  const cutoff = args.cutoff ?? DEFAULT_MAX_CAP_ENFORCE_FROM;
  const configuredCap =
    typeof args.catalogMaxCap === 'number' && Number.isFinite(args.catalogMaxCap)
      ? args.catalogMaxCap
      : args.offerMaxCap;
  const maxCap = effectiveMaxCap({
    datetimeConversion: args.datetimeConversion,
    cutoff,
    offerMaxCap: configuredCap,
    feeMaxCap: args.feeMaxCap,
  });
  const snapshot: PurchaseTermsSnapshot = {
    terms_fee_percent: Number.isFinite(args.feeSystemPercent)
      ? args.feeSystemPercent
      : 0,
    terms_snapshot_at: args.now ?? new Date(),
  };
  if (Number.isFinite(maxCap) && maxCap > 0) {
    snapshot.terms_max_cap = maxCap;
  }
  if (
    typeof args.memberRate === 'number' &&
    Number.isFinite(args.memberRate) &&
    args.memberRate > 0
  ) {
    snapshot.terms_member_rate = args.memberRate;
  }
  return snapshot;
}

async function loadOfferTerms(
  offerModel: OfferMaxCapReader,
  conversion: ConversionCapIdentity,
): Promise<{ max_cap?: unknown; commission_store?: unknown } | null> {
  if (isManualCatalogConversion(conversion)) return null;
  const join = conversionOfferJoin(conversion);
  if (!join) return null;
  const offers = (await offerModel
    .find(
      { offer_id: join.offerId },
      { offer_id: 1, source: 1, max_cap: 1, commission_store: 1 },
    )
    .lean()) as {
    offer_id?: unknown;
    source?: unknown;
    max_cap?: unknown;
    commission_store?: unknown;
  }[];
  const wantSource = String(
    conversion.catalog_offer_source ?? conversion.source ?? 'involve',
  );
  for (const offer of offers ?? []) {
    const src = String(offer.source ?? 'involve');
    if (src === wantSource) return offer;
  }
  return offers?.[0] ?? null;
}

/**
 * Save purchase-time fee % / Max cap / member rate on the stored row, once.
 * Guarded by `terms_fee_percent: { $exists: false }` so re-ingest never
 * overwrites. Failure to stamp leaves the row on the live fee path (legacy).
 */
export async function stampPurchaseTermsSnapshot(
  deps: {
    conversionModel: PurchaseTermsConversionStore;
    offerModel: OfferMaxCapReader;
    feeRateModel?: FeeRateReader | null;
    cutoff?: Date;
    now?: () => Date;
  },
  conversion: Record<string, unknown>,
): Promise<PurchaseTermsOutcome> {
  const row = (await deps.conversionModel
    .findOne(storedRowFilter(conversion), {
      _id: 1,
      ...Object.fromEntries(
        [
          ...CONVERSION_CAP_IDENTITY_FIELDS,
          ...PURCHASE_TERMS_FIELDS,
          'catalog_max_cap',
        ].map((field) => [field, 1 as const]),
      ),
    })
    .lean()) as
    | (ConversionCapIdentity & {
        _id?: unknown;
        terms_fee_percent?: unknown;
        catalog_max_cap?: unknown;
      })
    | null;
  if (!row || row._id === undefined) return 'missing';
  if (row.terms_fee_percent !== undefined) return 'already_decided';

  const fee = deps.feeRateModel
    ? ((await deps.feeRateModel.findOne().lean()) as {
        system?: unknown;
        max_cap?: unknown;
      } | null)
    : null;
  const feeSystemPercent = Number.isFinite(Number(fee?.system))
    ? Number(fee?.system)
    : 30;
  const feeMaxCap = Number.isFinite(Number(fee?.max_cap))
    ? Number(fee?.max_cap)
    : 100_000;

  const offer = await loadOfferTerms(deps.offerModel, row);
  const catalogMaxCap =
    typeof row.catalog_max_cap === 'number' ? row.catalog_max_cap : null;

  const snapshot = buildPurchaseTermsSnapshot({
    feeSystemPercent,
    feeMaxCap,
    offerMaxCap:
      typeof offer?.max_cap === 'number' ? offer.max_cap : null,
    catalogMaxCap,
    datetimeConversion: row.datetime_conversion as
      | Date
      | string
      | number
      | null
      | undefined,
    memberRate: parseMemberRate(offer?.commission_store) ?? null,
    cutoff:
      deps.cutoff ??
      resolveMaxCapEnforceFrom(process.env.MAX_CAP_ENFORCE_FROM),
    now: deps.now ? deps.now() : new Date(),
  });

  const result = (await deps.conversionModel.updateOne(
    { _id: row._id, terms_fee_percent: { $exists: false } },
    { $set: snapshot },
  )) as { modifiedCount?: number } | null;
  return (result?.modifiedCount ?? 0) > 0 ? 'stamped' : 'already_decided';
}
