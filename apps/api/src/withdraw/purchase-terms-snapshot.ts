import mongoose from 'mongoose';
import { canonicalConversionAddress } from 'src/quest-task-engine/conversion-provider-identity';

import {
  loadTermsReplacedAfter,
  resolveBrandTermsHistoryFrom,
  type BrandTermsVersionReader,
  type FeeStructureTerms,
  type OfferTerms,
} from './brand-terms-versions';
import {
  CONVERSION_CAP_IDENTITY_FIELDS,
  conversionConfiguredMaxCap,
  conversionOfferJoin,
  isManualCatalogConversion,
  loadOfferMaxCapIndex,
  type ConversionCapIdentity,
  type OfferMaxCapIndex,
  type OfferMaxCapReader,
} from './conversion-offer-identity.util';
import { isFeeExemptConversion } from './synthetic-payout-conversion';
import {
  effectiveMaxCap,
  resolveMaxCapEnforceFrom,
  type PurchaseTerms,
} from './withdraw-conversion-cap';

/**
 * #3106 — save the brand terms in force on a NEW purchase, once.
 *
 * Owner decision (2 Oct 2026): the terms that apply to an order are the ones
 * in force at the purchase time — the Fee Structure %, the Max cap and the
 * member rate. Until now the wallet read today's Fee Structure and today's
 * Max cap on every read, so one admin edit re-priced every past order. This
 * writes what applied when the purchase was first stored onto the purchase
 * (`terms_*`), and the wallet, the withdrawal gate and the referral bonus pay
 * a purchase that has them on those terms (`storedPurchaseTerms`).
 *
 * Only purchases first stored by the ingest that calls this are stamped
 * (`firstStoredFrom`). A purchase that already existed keeps the live terms,
 * exactly as before: stamping it here would quietly re-price it with the cut
 * rule. `scripts/backfill-purchase-terms-snapshot.ts` reports what a stamp of
 * those would change, and writes nothing unless told to.
 *
 * The values are the ones the wallet would use for the purchase at that
 * moment, chosen by the wallet's own rules: `conversionConfiguredMaxCap`
 * (manual click snapshot, upsize cap, live offer cap) and `effectiveMaxCap`
 * (disclosure cutoff, SEC-9 undated rows). A cap of 0 or below is Off (#2837 /
 * D1): it is saved as the global safety limit, or as 0 when that limit is not
 * readable. Nothing is saved when any of them is
 * unknown — no Fee Structure, no offer row, an unresolved manual policy — so
 * a guess is never locked in; such a purchase keeps the live terms.
 *
 * The write is guarded by `terms_fee_percent: { $exists: false }`, so a
 * re-ingest, a provider retry or a racing writer can never replace terms
 * already saved.
 *
 * The terms are the ones in force at the PURCHASE time (`datetime_conversion`)
 * while BRAND_TERMS_HISTORY_FROM is set and the purchase is at or after it:
 * when an admin save recorded in `brand_terms_versions` took effect after the
 * purchase, the values the first such save replaced are saved; otherwise the
 * live terms, which were then in force. Off, or for an older purchase, the
 * terms in force at ingest are saved exactly as before. A history read that
 * fails keeps the terms in force at ingest.
 */
export const PURCHASE_TERMS_SNAPSHOT_FIELDS = [
  'terms_fee_percent',
  'terms_max_cap',
  'terms_member_rate',
  'terms_snapshot_at',
] as const;

export type PurchaseTermsSnapshot = {
  terms_fee_percent: number;
  /** Absent when the purchase has no cap (bought before the cap was shown). */
  terms_max_cap?: number;
  /** Absent when the offer shows no readable rate. */
  terms_member_rate?: number;
  terms_snapshot_at: Date;
};

export type PurchaseTermsOutcome =
  | 'missing'
  | 'already_decided'
  | 'not_new'
  | 'fee_exempt'
  | 'fee_missing'
  | 'offer_missing'
  | 'cap_unresolved'
  | 'stamped';

/** The conversion read and write the stamp makes; a Mongoose model fits. */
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

/** The Fee Structure singleton read; a Mongoose FeeRate model fits. */
export type PurchaseTermsFeeReader = {
  findOne: () => { lean: () => PromiseLike<unknown> };
};

export type StoredPurchase = ConversionCapIdentity & {
  _id?: unknown;
  createdAt?: unknown;
  offer_name?: unknown;
  quest_synthetic_reward?: unknown;
  catalog_currency?: unknown;
  catalog_policy_version?: unknown;
  original_currency?: unknown;
  currency?: unknown;
  terms_fee_percent?: unknown;
};

/**
 * The stored row a conversion payload was written to, addressed the way the
 * lifecycle writer addresses it (the same filter the upsize stamp uses).
 */
export function storedRowFilter(
  conversion: Record<string, unknown>,
): Record<string, unknown> {
  const address = canonicalConversionAddress(conversion);
  return address.source === 'involve' &&
    conversion.conversion_id !== undefined &&
    conversion.conversion_id !== null
    ? { conversion_id: conversion.conversion_id }
    : { ...address };
}

function storedTimeMs(value: unknown): number {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'string' && value.trim() !== '') {
    return new Date(value).getTime();
  }
  return Number.NaN;
}

/**
 * The JS reading of `buildConversionPolicyResolvedExpression` for a manual
 * row: a click-time cap, a policy version and the claimed currency. The wallet
 * refuses the whole balance while it is false, so terms are never saved for
 * such a row.
 */
function manualPolicyResolved(row: StoredPurchase): boolean {
  const claimedCurrency = String(
    row.original_currency ?? row.currency ?? 'THB',
  ).toUpperCase();
  return (
    typeof row.catalog_max_cap === 'number' &&
    row.catalog_max_cap >= 0 &&
    Number(row.catalog_policy_version) > 0 &&
    row.catalog_currency === claimedCurrency
  );
}

function readMemberRate(raw: unknown): number | undefined {
  const n =
    typeof raw === 'number'
      ? raw
      : typeof raw === 'string'
        ? Number(raw.trim().replace(/%$/, ''))
        : Number.NaN;
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

/** The headline member rate (`commission_store`) of the offer a row joins. */
async function loadMemberRate(
  offerModel: OfferMaxCapReader,
  row: StoredPurchase,
): Promise<number | undefined> {
  const join = conversionOfferJoin(row);
  if (!join) return undefined;
  const offers = (await offerModel
    .find(
      { offer_id: join.offerId },
      { offer_id: 1, source: 1, commission_store: 1 },
    )
    .lean()) as {
    offer_id?: unknown;
    source?: unknown;
    commission_store?: unknown;
  }[];
  const wantSource = String(
    row.catalog_offer_source ?? row.source ?? 'involve',
  );
  const offer = (offers ?? []).find(
    (candidate) => String(candidate.source ?? 'involve') === wantSource,
  );
  return readMemberRate(offer?.commission_store);
}

export type FeeSingletonLike = { system?: unknown; max_cap?: unknown } | null;

export type PurchaseTermsSkipReason =
  'fee_exempt' | 'fee_missing' | 'offer_missing' | 'cap_unresolved';

/** Exactly one of the two is set. */
export type PurchaseTermsResolution =
  | { terms: PurchaseTerms; reason: null }
  | { terms: null; reason: PurchaseTermsSkipReason };

/**
 * The terms the wallet would pay a stored purchase on right now, chosen by
 * the wallet's own rules, or why there are none to save. Pure: the caller
 * reads the Fee Structure singleton and the offers index (one read for a
 * batch). Shared by the ingest stamp and the backfill report, so the report
 * values exactly what a stamp would save.
 */
export function resolvePurchaseTerms(
  row: StoredPurchase,
  context: {
    fee: FeeSingletonLike;
    offerMaxCaps: OfferMaxCapIndex;
    cutoff: Date;
  },
): PurchaseTermsResolution {
  // Paid in full, never on brand terms.
  if (isFeeExemptConversion(row)) return { terms: null, reason: 'fee_exempt' };
  const system = context.fee?.system;
  if (typeof system !== 'number' || !Number.isFinite(system)) {
    return { terms: null, reason: 'fee_missing' };
  }
  const feeMaxCap = Number(context.fee?.max_cap);

  let configuredCap: number | null;
  if (isManualCatalogConversion(row)) {
    if (!manualPolicyResolved(row)) {
      return { terms: null, reason: 'cap_unresolved' };
    }
    configuredCap = conversionConfiguredMaxCap(row, undefined);
  } else {
    const join = conversionOfferJoin(row);
    // Offers can be deleted and restored; "no offer" is not a decision.
    if (!join || !context.offerMaxCaps.has(join.key)) {
      return { terms: null, reason: 'offer_missing' };
    }
    configuredCap = conversionConfiguredMaxCap(row, context.offerMaxCaps);
  }
  // The withdrawal gate's own reading: the configured cap, else the global.
  const maxCap = effectiveMaxCap({
    datetimeConversion: row.datetime_conversion as
      Date | string | number | null | undefined,
    firstStoredAt: row.createdAt as Date | string | null | undefined,
    cutoff: context.cutoff,
    offerMaxCap: configuredCap ?? feeMaxCap,
    feeMaxCap,
  });
  if (!Number.isFinite(maxCap) && maxCap !== Number.POSITIVE_INFINITY) {
    return { terms: null, reason: 'cap_unresolved' };
  }
  return { terms: { feeSystemPercent: system, maxCap }, reason: null };
}

/** The terms to save, from values the caller has already resolved. */
export function buildPurchaseTermsSnapshot(args: {
  feeSystemPercent: number;
  /** `effectiveMaxCap` for the purchase: a number, or Infinity for no cap. */
  maxCap: number;
  memberRate?: number;
  now: Date;
}): PurchaseTermsSnapshot {
  const snapshot: PurchaseTermsSnapshot = {
    terms_fee_percent: args.feeSystemPercent,
    terms_snapshot_at: args.now,
  };
  if (Number.isFinite(args.maxCap)) snapshot.terms_max_cap = args.maxCap;
  if (args.memberRate !== undefined) {
    snapshot.terms_member_rate = args.memberRate;
  }
  return snapshot;
}

type TermsReplacedAfterPurchase = {
  feeStructure: FeeStructureTerms | null;
  offer: OfferTerms | null;
};

/**
 * The terms a later save replaced, for a purchase the history covers; null
 * when the history is off, does not cover the purchase, or cannot be read.
 */
async function termsReplacedAfterPurchase(
  deps: {
    termsVersionModel?: BrandTermsVersionReader | null;
    historyFrom?: Date | null;
    warn?: (message: string) => void;
  },
  row: StoredPurchase,
): Promise<TermsReplacedAfterPurchase | null> {
  const historyFrom =
    deps.historyFrom !== undefined
      ? deps.historyFrom
      : resolveBrandTermsHistoryFrom();
  if (!historyFrom || !deps.termsVersionModel) return null;
  const purchasedMs = storedTimeMs(row.datetime_conversion);
  if (!Number.isFinite(purchasedMs) || purchasedMs < historyFrom.getTime()) {
    return null;
  }
  const join = conversionOfferJoin(row);
  try {
    return await loadTermsReplacedAfter(deps.termsVersionModel, {
      purchasedAt: new Date(purchasedMs),
      offer: join
        ? {
            source: String(row.catalog_offer_source ?? row.source ?? 'involve'),
            offerId: join.offerId,
          }
        : null,
    });
  } catch (error) {
    deps.warn?.(
      `purchase_terms_history_read_failed row=${String(row._id)} reason=${
        error instanceof Error ? error.name : 'UnknownError'
      }`,
    );
    return null;
  }
}

/** The Fee Structure as it stood at the purchase. */
function feeInForce(
  live: FeeSingletonLike,
  terms: FeeStructureTerms,
): FeeSingletonLike {
  return {
    ...(live ?? {}),
    system: terms.fee_percent ?? undefined,
    max_cap: terms.global_max_cap ?? undefined,
  };
}

/**
 * The brand's Max cap as it stood at the purchase. Only an offer the live
 * index still has is replaced: a missing offer stays `offer_missing`. The
 * upsize fields stay live (#2845 decides them).
 */
function offerCapsInForce(
  live: OfferMaxCapIndex,
  row: StoredPurchase,
  terms: OfferTerms,
): OfferMaxCapIndex {
  const join = conversionOfferJoin(row);
  if (!join || !live.has(join.key)) return live;
  const next = new Map(live);
  next.set(join.key, {
    ...live.get(join.key),
    max_cap: terms.max_cap ?? undefined,
  });
  return next;
}

export async function stampPurchaseTermsSnapshot(
  deps: {
    conversionModel: PurchaseTermsConversionStore;
    offerModel: OfferMaxCapReader;
    feeRateModel?: PurchaseTermsFeeReader | null;
    /** Disclosure cutoff; omitted reads MAX_CAP_ENFORCE_FROM. */
    cutoff?: Date;
    now?: () => Date;
    /** #3106: the brand-terms history; absent or null saves the terms in force at ingest. */
    termsVersionModel?: BrandTermsVersionReader | null;
    /** BRAND_TERMS_HISTORY_FROM; omitted reads the env, null is off. */
    historyFrom?: Date | null;
    /** Reports a history read that failed (the stamp then saves the terms in force at ingest). */
    warn?: (message: string) => void;
  },
  conversion: Record<string, unknown>,
  options: {
    /**
     * When the calling ingest started. Only a row first stored at or after
     * this (`createdAt`) is a new purchase.
     */
    firstStoredFrom: Date;
  },
): Promise<PurchaseTermsOutcome> {
  const row = (await deps.conversionModel
    .findOne(storedRowFilter(conversion), {
      _id: 1,
      createdAt: 1,
      offer_name: 1,
      quest_synthetic_reward: 1,
      catalog_currency: 1,
      catalog_policy_version: 1,
      original_currency: 1,
      currency: 1,
      ...Object.fromEntries(
        [
          ...CONVERSION_CAP_IDENTITY_FIELDS,
          ...PURCHASE_TERMS_SNAPSHOT_FIELDS,
        ].map((field) => [field, 1 as const]),
      ),
    })
    .lean()) as StoredPurchase | null;
  if (!row || row._id === undefined) return 'missing';
  if (row.terms_fee_percent !== undefined) return 'already_decided';
  const firstStoredMs = storedTimeMs(row.createdAt);
  if (
    !Number.isFinite(firstStoredMs) ||
    firstStoredMs < options.firstStoredFrom.getTime()
  ) {
    return 'not_new';
  }
  if (isFeeExemptConversion(row)) return 'fee_exempt';
  const fee = (await deps.feeRateModel?.findOne().lean()) as FeeSingletonLike;
  const offerMaxCaps: OfferMaxCapIndex = isManualCatalogConversion(row)
    ? new Map()
    : await loadOfferMaxCapIndex(deps.offerModel, [row]);
  const earlier = await termsReplacedAfterPurchase(deps, row);
  const resolved = resolvePurchaseTerms(row, {
    fee: earlier?.feeStructure ? feeInForce(fee, earlier.feeStructure) : fee,
    offerMaxCaps: earlier?.offer
      ? offerCapsInForce(offerMaxCaps, row, earlier.offer)
      : offerMaxCaps,
    cutoff:
      deps.cutoff ?? resolveMaxCapEnforceFrom(process.env.MAX_CAP_ENFORCE_FROM),
  });
  if (resolved.reason !== null) return resolved.reason;

  const snapshot = buildPurchaseTermsSnapshot({
    feeSystemPercent: resolved.terms.feeSystemPercent,
    maxCap: resolved.terms.maxCap,
    memberRate: earlier?.offer
      ? readMemberRate(earlier.offer.member_rate)
      : await loadMemberRate(deps.offerModel, row),
    now: deps.now ? deps.now() : new Date(),
  });
  const result = (await deps.conversionModel.updateOne(
    { _id: row._id, terms_fee_percent: mongoose.trusted({ $exists: false }) },
    { $set: snapshot },
  )) as { modifiedCount?: number } | null;
  return (result?.modifiedCount ?? 0) > 0 ? 'stamped' : 'already_decided';
}
