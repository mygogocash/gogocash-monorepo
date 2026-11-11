import mongoose from 'mongoose';
import {
  buildUpsizeMaxCapExpression,
  resolveConversionUpsizeMaxCap,
  UPSIZE_MAX_CAP_FIELDS,
  upsizeMaxCapEnforceFromEnv,
  type UpsizeMaxCapFields,
} from './upsize-max-cap';
import { offCapOf } from './withdraw-conversion-cap';

/**
 * Resolve the GoGoCash catalogue row whose customer-facing rules apply to a
 * conversion.
 *
 * Provider IDs remain the immutable network identity on `source + offer_id`.
 * A verified manual activation additionally carries the manual catalogue
 * identity, which owns display copy and financial policy such as `max_cap`.
 */
export function buildConversionOfferLookupVariables() {
  return {
    oid: mongoose.trusted({ $ifNull: ['$catalog_offer_id', '$offer_id'] }),
    src: mongoose.trusted({
      $ifNull: ['$catalog_offer_source', { $ifNull: ['$source', 'involve'] }],
    }),
  };
}

/**
 * Manual conversions use the cap snapshotted at click time. A snapshot at or
 * below 0 is Off (#2837 / D1) and pays `offCapOf` (the global limit, or 0 when
 * it is not readable); a missing snapshot is fail-closed (null). Only non-manual
 * rows keep the legacy offer/global fallback, where a shop cap at or below 0 is
 * Off as well.
 *
 * #2845: when the upsize cap is enforced (`upsizeEnforceFrom` set), a
 * non-manual purchase's saved upsize snapshot, or for a purchase with no
 * snapshot a live upsize window it falls in, replaces the base cap
 * (`buildUpsizeMaxCapExpression`). Not enforced: exactly the pre-#2845 rule.
 */
export function buildConversionMaxCapExpression(
  globalMaxCap: number,
  upsizeEnforceFrom: Date | null = upsizeMaxCapEnforceFromEnv(),
) {
  // #2837 / D1: a numeric shop cap at or below 0 is Off and pays offCap; a
  // missing cap uses the global limit, exactly as before.
  const offCap = offCapOf(globalMaxCap);
  const baseCap = mongoose.trusted({
    $cond: [
      { $isNumber: '$offer.max_cap' },
      { $cond: [{ $gt: ['$offer.max_cap', 0] }, '$offer.max_cap', offCap] },
      globalMaxCap,
    ],
  });
  return mongoose.trusted({
    $cond: [
      {
        $or: [
          { $eq: ['$catalog_offer_source', 'manual'] },
          { $eq: ['$attribution_source', 'shop_detail_manual'] },
        ],
      },
      // #2837 / D1: a numeric snapshot at or below 0 is Off (offCap); a missing
      // one is null (fail-closed).
      {
        $cond: [
          { $isNumber: '$catalog_max_cap' },
          {
            $cond: [
              { $gt: ['$catalog_max_cap', 0] },
              '$catalog_max_cap',
              offCap,
            ],
          },
          null,
        ],
      },
      upsizeEnforceFrom
        ? { $ifNull: [buildUpsizeMaxCapExpression(upsizeEnforceFrom), baseCap] }
        : baseCap,
    ],
  });
}

export function buildConversionPolicyResolvedExpression() {
  return mongoose.trusted({
    $cond: [
      {
        $or: [
          { $eq: ['$catalog_offer_source', 'manual'] },
          { $eq: ['$attribution_source', 'shop_detail_manual'] },
        ],
      },
      {
        $and: [
          { $isNumber: '$catalog_max_cap' },
          { $gte: ['$catalog_max_cap', 0] },
          { $gt: ['$catalog_policy_version', 0] },
          // Compare against the currency the row was CLAIMED in, not the one it
          // is stored in. FX ingest rewrites `currency` to USD and preserves
          // the pre-conversion value in `original_currency`, while
          // `catalog_currency` is a write-once snapshot taken at click time.
          // Comparing the snapshot to the rewritten `currency` makes the gate
          // fail for every FX-normalised manual row, and because this
          // expression feeds `checkWithdraw`, an unresolved policy 503s the
          // member's ENTIRE balance — permanently, with no self-healing path.
          // Unreachable while the manual catalog is THB-only, but it arms the
          // moment a non-THB manual offer exists, which the Laos plan requires
          // (#1912 item 1).
          {
            $eq: [
              '$catalog_currency',
              {
                $toUpper: {
                  $ifNull: [
                    '$original_currency',
                    { $ifNull: ['$currency', 'THB'] },
                  ],
                },
              },
            ],
          },
        ],
      },
      true,
    ],
  });
}

/*
 * JS twins of the expressions above, for code that reads conversions with
 * `find()` rather than through the wallet's aggregation — the referral bonus
 * engine and its reports (#2847). They pick WHICH cap applies exactly as
 * `buildConversionMaxCapExpression` does; whether that cap is a cap at all
 * (the "only a positive cap is a cap" rule and the disclosure cutoff) stays
 * with `effectiveMaxCap`, so that rule keeps one home.
 */

/** The conversion fields that decide which catalogue row owns its cap. */
export type ConversionCapIdentity = {
  offer_id?: unknown;
  source?: unknown;
  catalog_offer_id?: unknown;
  catalog_offer_source?: unknown;
  attribution_source?: unknown;
  catalog_max_cap?: unknown;
  /** Purchase time: decides whether the offer's upsize cap applies (#2845). */
  datetime_conversion?: unknown;
  /** The upsize decision saved at first ingest (#2845). */
  upsize_window_matched?: unknown;
  upsize_max_cap_snapshot?: unknown;
};

/** Projection that carries every `ConversionCapIdentity` field. */
export const CONVERSION_CAP_IDENTITY_FIELDS = [
  'offer_id',
  'source',
  'catalog_offer_id',
  'catalog_offer_source',
  'attribution_source',
  'catalog_max_cap',
  'datetime_conversion',
  'upsize_window_matched',
  'upsize_max_cap_snapshot',
] as const;

/** The manual-row test both expressions above open with. */
export function isManualCatalogConversion(
  conversion: ConversionCapIdentity,
): boolean {
  return (
    conversion.catalog_offer_source === 'manual' ||
    conversion.attribution_source === 'shop_detail_manual'
  );
}

/**
 * The offer a conversion joins, keyed the way the wallet's `$lookup` matches
 * it: `$$src`/`$$oid` from `buildConversionOfferLookupVariables` against the
 * offer's `$ifNull: ['$source', 'involve']` and its `offer_id`. `$eq` inside
 * `$expr` is type-strict, so only a numeric offer id can ever join (the offer
 * schema stores numbers).
 */
function offerJoinKey(source: unknown, offerId: unknown): string | null {
  if (typeof offerId !== 'number' || !Number.isFinite(offerId)) return null;
  return `${String(source)}\u0000${offerId}`;
}

export function conversionOfferJoin(
  conversion: ConversionCapIdentity,
): { offerId: number; key: string } | null {
  const offerId = conversion.catalog_offer_id ?? conversion.offer_id;
  const key = offerJoinKey(
    conversion.catalog_offer_source ?? conversion.source ?? 'involve',
    offerId,
  );
  return key === null ? null : { offerId: offerId as number, key };
}

/**
 * The live cap fields of one joined offer, as stored (not yet interpreted):
 * `max_cap` and, since #2845, the upsize cap and its window.
 */
export type OfferCapFields = UpsizeMaxCapFields & { max_cap?: unknown };

/** Live cap fields per joined offer. */
export type OfferMaxCapIndex = ReadonlyMap<string, OfferCapFields>;

/** The one read `loadOfferMaxCapIndex` makes; a Mongoose Offer model fits. */
export type OfferMaxCapReader = {
  find: (
    filter: Record<string, unknown>,
    projection: Record<string, 1>,
  ) => { lean: () => PromiseLike<unknown[]> };
};

/**
 * The live Max cap of every partner offer a batch of conversions joins, in ONE
 * query. Manual rows are skipped: their cap is the click-time snapshot.
 */
export async function loadOfferMaxCapIndex(
  offerModel: OfferMaxCapReader,
  conversions: readonly ConversionCapIdentity[],
): Promise<OfferMaxCapIndex> {
  const offerIds = new Set<number>();
  for (const conversion of conversions) {
    if (isManualCatalogConversion(conversion)) continue;
    const join = conversionOfferJoin(conversion);
    if (join) offerIds.add(join.offerId);
  }
  const index = new Map<string, OfferCapFields>();
  if (offerIds.size === 0) return index;
  const offers = (await offerModel
    .find(
      { offer_id: mongoose.trusted({ $in: [...offerIds] }) },
      {
        offer_id: 1,
        source: 1,
        max_cap: 1,
        ...Object.fromEntries(
          UPSIZE_MAX_CAP_FIELDS.map((field) => [field, 1 as const]),
        ),
      },
    )
    .lean()) as ({
    offer_id?: unknown;
    source?: unknown;
  } & OfferCapFields)[];
  for (const offer of offers ?? []) {
    const key = offerJoinKey(offer.source ?? 'involve', offer.offer_id);
    // First match wins, like the wallet's `{ $limit: 1 }`.
    if (key !== null && !index.has(key)) {
      const fields: OfferCapFields = { max_cap: offer.max_cap };
      for (const field of UPSIZE_MAX_CAP_FIELDS) fields[field] = offer[field];
      index.set(key, fields);
    }
  }
  return index;
}

/**
 * `loadOfferMaxCapIndex` for a payout batch, where the member's OWN cashback
 * must still complete if the offers read fails. Never throws: without a model
 * or on a failed read it returns undefined, and each partner purchase's
 * inviter bonus then fails closed (`OfferMaxCapIndexMissingError`) and is
 * retried by the nightly sweep instead of being paid on a guessed cap.
 */
export async function tryLoadOfferMaxCapIndex(
  offerModel: OfferMaxCapReader | undefined,
  conversions: readonly ConversionCapIdentity[],
  warn: (message: string) => void,
): Promise<OfferMaxCapIndex | undefined> {
  if (!offerModel) return undefined;
  try {
    return await loadOfferMaxCapIndex(offerModel, conversions);
  } catch (error) {
    warn(
      `Offer Max cap lookup failed; partner referral bonuses wait for the sweep: ${
        error instanceof Error ? error.name : 'UnknownError'
      }`,
    );
    return undefined;
  }
}

/**
 * Thrown when a partner conversion's cap is asked for without the offer index.
 * Failing closed is the point: guessing the global safety limit here is the
 * exact overpayment #2847 fixed.
 */
export class OfferMaxCapIndexMissingError extends Error {
  constructor() {
    super('The live offer Max cap index was not loaded for this batch.');
    this.name = 'OfferMaxCapIndexMissingError';
  }
}

/**
 * The cap configured for this conversion, chosen as the wallet chooses it:
 * a manual row's click-time snapshot, otherwise the joined offer's live
 * `max_cap` — or its positive `upsize_max_cap` when the purchase falls in the
 * upsize window (#2845, as `buildConversionMaxCapExpression`). Returns null
 * when there is no numeric cap to offer. Feed the result to `effectiveMaxCap`,
 * which decides whether it is a cap at all.
 */
export function conversionConfiguredMaxCap(
  conversion: ConversionCapIdentity,
  offerMaxCaps: OfferMaxCapIndex | undefined,
  options: { upsizeEnforceFrom?: Date | null } = {},
): number | null {
  if (isManualCatalogConversion(conversion)) {
    return typeof conversion.catalog_max_cap === 'number'
      ? conversion.catalog_max_cap
      : null;
  }
  if (!offerMaxCaps) throw new OfferMaxCapIndexMissingError();
  const join = conversionOfferJoin(conversion);
  const offer = join === null ? undefined : offerMaxCaps.get(join.key);
  const upsizeCap = resolveConversionUpsizeMaxCap({
    conversion,
    offer,
    enforceFrom:
      'upsizeEnforceFrom' in options
        ? (options.upsizeEnforceFrom ?? null)
        : upsizeMaxCapEnforceFromEnv(),
  });
  if (upsizeCap !== null) return upsizeCap;
  const raw = offer?.max_cap;
  return typeof raw === 'number' ? raw : null;
}
