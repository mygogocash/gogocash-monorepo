import { Injectable, type FactoryProvider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import { type Model, Types } from 'mongoose';
import type { Pool } from 'pg';

import {
  requireObjectId,
  requireStrictFiniteNumber,
  requireValidDate,
} from 'src/common/mongo-query';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { buildConversionOfferLookupVariables } from 'src/withdraw/conversion-offer-identity.util';
import { buildConversionPayoutStages } from 'src/withdraw/conversion-payout-stages';
import { buildUserConversionScopeFilter } from 'src/withdraw/conversion-user-id.util';
import {
  memberHoldFactsProjection,
  memberPaidOnlyFactsProjection,
} from 'src/withdraw/member-conversion-status';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';

import {
  INVOLVE_SHOP_SOURCE,
  InvolveShop,
} from '../involve-xtra/schemas/involve-shop.schema';
import { ACTIVE_OFFER_FILTER } from '../offer/active-offer-filter';
import { CASHBACK_ALLOWED_CLAUSE } from '../offer/cashback-allowed';
import { MongoOfferCashbackAllowedAdapter } from '../offer/offer-cashback-allowed.mongo.adapter';
import type { OfferCashbackAllowedPort } from '../offer/offer-cashback-allowed.port';
import { plainRows } from '../offer/offer-plain-rows';
import { Offer } from '../offer/schemas/offer.schema';
import { mintOfferLookupAvailabilityFilter } from './brand-mint-circuit';
import {
  InvolveReadPort,
  type CachedDestinationRow,
  type DuplicateOfferIdRow,
  type ExactDestinationRead,
  type FeeMaxCapRow,
  type FeeRateRow,
  type LegacyGeneralDestinationRead,
  type LegacyMintOfferRow,
  type ManualOfferRow,
  type MemberConversionRead,
  type MemberConversionRow,
  type MintOfferRow,
  type OfferCategoryRow,
  type XtraOfferRow,
  type XtraShopRead,
  type XtraShopRow,
} from './involve-read.port';
import { PostgresInvolveReadAdapter } from './involve-read.postgres.adapter';
import { Deeplink } from './schemas/deeplink.schema';

/** The `source` of an Involve offer; `InvolveService` calls it `AFFILIATE_SOURCE`. */
const AFFILIATE_SOURCE = 'involve';

/**
 * A link row as the service read it (#6465 Part 5b): the document as
 * `toObject()` gives it, so the schema's defaults are in, every stored field
 * is kept and the keys come in the order `toJSON()` sends them, with each id
 * as hex. A row a unit spec's stand-in answers plain is taken as it is.
 * `MongoInvolveClickWriteAdapter` answers a link it created or touched the
 * same way (Part 6), so a caller cannot tell a written row from a read one.
 */
export function cachedDestinationRow(stored: unknown): CachedDestinationRow {
  const document = stored as { toObject?: () => unknown };
  const row =
    typeof document.toObject === 'function' ? document.toObject() : stored;
  return plainRows([row])[0] as CachedDestinationRow;
}

/**
 * A row of the listed fields only, and only those the stored row holds: a field
 * it lacks is no key, and a stored `null` stays `null`. A plain read gives the
 * service the row as the store holds it, so a caller that tests `undefined`
 * sees the same answer.
 */
export function pick<T extends object, K extends keyof T>(
  stored: T,
  keys: readonly K[],
): Pick<T, K> {
  const row = {} as Pick<T, K>;
  for (const key of keys) {
    if (key in stored) row[key] = stored[key];
  }
  return row;
}

/**
 * `InvolveReadPort` on MongoDB (#6465 Parts 4, 5a and 5b). Every method sends
 * the command `InvolveService` sent before the move: the same filters in the
 * same key order, the same projection, the same stages in the same order, and
 * the same read as a document or as plain rows. Each returns only what the
 * service reads; a link row is read whole, because a caller can send it on
 * whole. A store failure is rethrown unchanged. Nothing here logs, writes or
 * opens a transaction.
 *
 * - `listOfferCategories`: `find({})` selecting `categories`, read as
 *   documents (the schema casts a stored number to text).
 * - `findDuplicateOfferIds`: the three-stage `aggregate` on the offers.
 * - `findFeeRate`: `findOne()` read as a document, no filter.
 * - `listMemberConversions`: the nine-stage `aggregate` on the conversions.
 *   The row's `_id` leaves as hex: it was an `ObjectId`, and the member's
 *   list sent it as the same text.
 *
 * Part 5a, the click preflight. Each is one `findOne`, read as plain rows
 * (`lean`), and awaited as the services awaited it, with no `exec`:
 *
 * - `findLegacyMintOffer`: the legacy `create-affiliate` offer, selected
 *   through `select`. The filter spreads the catalogue's liveness rule.
 * - `findXtraOffer`, `findManualOffer`, `findMintOffer` and
 *   `involveOfferRowExists`: the projection is `findOne`'s second argument.
 * - `findActiveXtraShop`: the shop of an offer, by the offer's `ObjectId`.
 * - `findFeeMaxCap`: `findOne({}, 'max_cap')`, which is not `findFeeRate`'s
 *   `findOne()` read as a document.
 *
 * The shared filters are the ones where they live (`ACTIVE_OFFER_FILTER`,
 * `CASHBACK_ALLOWED_CLAUSE`, `mintOfferLookupAvailabilityFilter`), spread in
 * the key order each service spread them.
 *
 * Part 5b, a member's cached links and the cashback guard's reads:
 *
 * - `findExactDestination` and `findLegacyGeneralDestination`: one `findOne`
 *   each on the links, awaited as the service awaited it, with no projection,
 *   no `lean` and no `exec`, so the schema fills its defaults in as it did.
 *   The document leaves as `toObject()`, with its ids as hex.
 * - `offerCashbackAllowedReads`: the offer module's own adapter for the
 *   cashback guard, on the `Offer` model this adapter injects. It is the one
 *   copy of those three reads, and the guard in `offer/cashback-allowed.ts`
 *   is the one copy of the rule; this adapter only hands the reader over.
 */
@Injectable()
export class MongoInvolveReadAdapter extends InvolveReadPort {
  private readonly cashbackAllowedReads: OfferCashbackAllowedPort;

  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
    @InjectModel(FeeRate.name) private readonly feeRateModel: Model<FeeRate>,
    @InjectModel(InvolveShop.name)
    private readonly involveShopModel: Model<InvolveShop>,
    @InjectModel(Deeplink.name)
    private readonly deeplinkModel: Model<Deeplink>,
  ) {
    super();
    this.cashbackAllowedReads = new MongoOfferCashbackAllowedAdapter(
      offerModel,
    );
  }

  async listOfferCategories(): Promise<OfferCategoryRow[]> {
    const offers = await this.offerModel.find({}).select('categories').exec();
    return offers.map((offer) =>
      offer.categories === undefined ? {} : { categories: offer.categories },
    );
  }

  async findDuplicateOfferIds(): Promise<DuplicateOfferIdRow[]> {
    const duplicateOffers = await this.offerModel.aggregate([
      { $group: { _id: '$offer_id', count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
      { $sort: { count: -1 } },
    ]);
    return duplicateOffers;
  }

  async findFeeRate(): Promise<FeeRateRow | null> {
    const fee = await this.feeRateModel.findOne().exec();
    return fee ? { system: fee.system, max_cap: fee.max_cap } : null;
  }

  async listMemberConversions(
    memberId: string,
    read: MemberConversionRead,
  ): Promise<MemberConversionRow[]> {
    const member = new Types.ObjectId(memberId);
    const allConversions = await this.conversionModel
      .aggregate([
        {
          $match: buildUserConversionScopeFilter(member),
        },
        {
          // #3095, #3107: the stored facts the member's word reads, taken
          // before the next stage rewrites conversion_status (a legacy
          // `paid` row counts as partner-paid only while it still reads
          // `paid`). Removed from every row below, so no fact reaches a
          // response.
          $addFields: {
            member_hold: {
              ...memberHoldFactsProjection(),
              original_conversion_status: '$raw.original_conversion_status',
            },
            ...(read.paidOnlyFacts
              ? { member_paid_only: memberPaidOnlyFactsProjection() }
              : {}),
          },
        },
        {
          // Canonicalise conversion_status ONCE, up front: lowercased, and
          // `paid` folded into `approved`. Every downstream stage and every
          // `=== 'approved'` filter below then sees a single vocabulary.
          //
          // Without this a legacy `paid` row is excluded from the approved
          // totals AND rendered to the member with a "Paid" label while
          // contributing 0 to their balance. Also closes the casing gap.
          $addFields: {
            conversion_status: {
              $let: {
                vars: {
                  // Missing status stays EMPTY, never 'pending'. This is a read
                  // path: defaulting here would push status-less legacy rows
                  // into the `=== 'pending'` filters below and inflate the
                  // pending USD/THB totals with money of unknown state. Empty
                  // matches neither the approved nor the pending filter, which
                  // is the pre-existing behaviour for those rows.
                  // Mirrors canonicalConversionStatus: TRIM then lowercase.
                  // Without $trim a padded legacy value like '  PAID  ' lowers
                  // to '  paid  ', fails the fold below, and drops out of the
                  // approved USD/THB totals this endpoint returns.
                  lowered: {
                    $toLower: {
                      $trim: { input: { $ifNull: ['$conversion_status', ''] } },
                    },
                  },
                },
                in: {
                  $cond: [
                    { $eq: ['$$lowered', 'paid'] },
                    'approved',
                    '$$lowered',
                  ],
                },
              },
            },
          },
        },
        {
          // Source-constrained lookup: offer_id is only unique WITHIN a source
          // (Involve vs Optimise/Accesstrade can share a numeric offer_id). A
          // naive localField/foreignField join would match both and $unwind
          // would double-count the conversion's payout. Pin offer.source to the
          // CONVERSION's own source ($ifNull -> 'involve' for legacy rows that
          // predate the schema field) so each conversion joins only its own
          // network's offer. For Involve-only data $$src === 'involve', i.e.
          // byte-identical to the previous hardcoded literal.
          $lookup: {
            from: 'offers',
            let: buildConversionOfferLookupVariables(),
            pipeline: [
              {
                $match: {
                  $expr: {
                    $and: [
                      { $eq: [{ $ifNull: ['$source', 'involve'] }, '$$src'] },
                      { $eq: ['$offer_id', '$$oid'] },
                    ],
                  },
                },
              },
              { $limit: 1 },
            ],
            as: 'offer',
          },
        },
        { $unwind: { path: '$offer', preserveNullAndEmptyArrays: true } },
        // #2848: the wallet's own payoutNew rule, so a member's purchase list
        // shows what the wallet pays, including referral bonuses and
        // quest-synthetic rewards, which are paid in full. Legacy `paid` rows
        // fold into the approved totals and are pre-cutoff by construction.
        ...buildConversionPayoutStages({
          feeSystemPercent: read.feeSystemPercent,
          feeMaxCap: read.feeMaxCap,
          maxCapEnforceFrom: read.maxCapEnforceFrom,
        }),
        {
          $project: {
            conversion_id: 1,
            adv_sub1: 1,
            adv_sub2: 1,
            adv_sub3: 1,
            adv_sub4: 1,
            adv_sub5: 1,
            aff_sub1: 1,
            aff_sub2: 1,
            aff_sub3: 1,
            aff_sub4: 1,
            aff_sub5: 1,
            affiliate_remarks: 1,
            // #3131: the stored type; the member fields are built below.
            rejection_reason_type: 1,
            base_payout: 1,
            bonus_payout: 1,
            conversion_status: 1,
            currency: 1,
            datetime_conversion: 1,
            merchant_id: 1,
            offer_id: 1,
            offer_name: 1,
            // #3131: the admin display name, for the shop in the notice.
            offer_name_display: {
              $ifNull: [
                '$offer.offer_name_display',
                { $ifNull: ['$offer.offer_name', null] },
              ],
            },
            payout: 1,
            sale_amount: 1,
            add_point: 1,
            payoutNew: 1,
            catalog_policy_resolved: 1,
            _id: 1,
            // #3095, #3107: the facts added above, removed by the caller.
            member_hold: 1,
            ...(read.paidOnlyFacts ? { member_paid_only: 1 } : {}),
          },
        },
        {
          $sort: { datetime_conversion: -1 },
        },
      ])
      .exec();
    // The rows are the store's own answer, so each `_id` is set to its hex in
    // place. A row the store returns always has one; a row without is left
    // as it is, so no row gains a key it did not have.
    for (const conversion of allConversions) {
      if (conversion._id !== undefined) conversion._id = String(conversion._id);
    }
    return allConversions;
  }

  async findLegacyMintOffer(
    offerId: number,
    merchantId: number,
  ): Promise<LegacyMintOfferRow | null> {
    const safeOfferId = requireStrictFiniteNumber(offerId, 'offer id');
    const safeMerchantId = requireStrictFiniteNumber(merchantId, 'merchant id');
    const offer = await this.offerModel
      .findOne({
        $or: [{ source: AFFILIATE_SOURCE }, { source: { $exists: false } }],
        offer_id: safeOfferId,
        merchant_id: safeMerchantId,
        ...ACTIVE_OFFER_FILTER,
      })
      .select(
        'source offer_id merchant_id preview_url tracking_link merchant_domains',
      )
      .lean<(LegacyMintOfferRow & { source?: string }) | null>();
    return offer
      ? pick(offer, [
          'offer_id',
          'merchant_id',
          'preview_url',
          'tracking_link',
          'merchant_domains',
        ])
      : null;
  }

  async findXtraOffer(offerId: number): Promise<XtraOfferRow | null> {
    const safeOfferId = requireStrictFiniteNumber(offerId, 'offer id');
    const offer = await this.offerModel
      .findOne(
        {
          offer_id: safeOfferId,
          source: AFFILIATE_SOURCE,
          disabled: { $ne: true },
          status: { $nin: ['pending_review', 'rejected'] },
          partner_availability: { $ne: 'unavailable' },
          // #2874: never register a cashback click the partner forbids.
          ...CASHBACK_ALLOWED_CLAUSE,
        },
        '_id offer_id merchant_id offer_name offer_name_display',
      )
      .lean<
        | (Omit<XtraOfferRow, '_id'> & {
            _id: Types.ObjectId;
            offer_id?: number;
          })
        | null
      >();
    return offer
      ? {
          _id: String(offer._id),
          ...pick(offer, ['merchant_id', 'offer_name', 'offer_name_display']),
        }
      : null;
  }

  async findActiveXtraShop(read: XtraShopRead): Promise<XtraShopRow | null> {
    const safeShopId = requireStrictFiniteNumber(read.shopId, 'shop id');
    const safeOfferId = requireObjectId(read.offerId, 'offer id');
    const safeNow = requireValidDate(read.now, 'now');
    const shop = await this.involveShopModel
      .findOne(
        {
          source: INVOLVE_SHOP_SOURCE,
          shopId: safeShopId,
          offerId: safeOfferId,
          active: true,
          $or: [
            { periodEnd: null },
            { periodEnd: { $exists: false } },
            { periodEnd: { $gte: safeNow } },
          ],
        },
        'trackingLink shopName',
      )
      .lean<XtraShopRow | null>();
    return shop ? pick(shop, ['trackingLink', 'shopName']) : null;
  }

  async findManualOffer(offerId: number): Promise<ManualOfferRow | null> {
    const safeOfferId = requireStrictFiniteNumber(offerId, 'offer id');
    const offer = await this.offerModel
      .findOne(
        {
          offer_id: safeOfferId,
          source: 'manual',
          status: 'approved',
          disabled: { $ne: true },
          // #2874: a manual link flagged as not allowed for cashback.
          ...CASHBACK_ALLOWED_CLAUSE,
        },
        'offer_id merchant_id tracking_link provider_offer_id provider_merchant_id tracking_period_mode tracking_days confirm_days validation_terms flow_type max_cap currency updatedAt',
      )
      .lean<(ManualOfferRow & { offer_id?: number }) | null>();
    return offer
      ? pick(offer, [
          'merchant_id',
          'tracking_link',
          'provider_offer_id',
          'provider_merchant_id',
          'tracking_period_mode',
          'tracking_days',
          'confirm_days',
          'validation_terms',
          'flow_type',
          'max_cap',
          'currency',
          'updatedAt',
        ])
      : null;
  }

  async findFeeMaxCap(): Promise<FeeMaxCapRow | null> {
    const fee = await this.feeRateModel
      .findOne({}, 'max_cap')
      .lean<FeeMaxCapRow | null>();
    return fee ? pick(fee, ['max_cap']) : null;
  }

  async findMintOffer(offerId: number): Promise<MintOfferRow | null> {
    const offer = await this.offerModel
      .findOne(
        {
          offer_id: offerId,
          source: { $in: [AFFILIATE_SOURCE, null] },
          disabled: { $ne: true },
          status: { $nin: ['pending_review', 'rejected'] },
          // #2874: a programme the partner forbids cashback on falls through
          // to the "not available" refusal, like a disabled row.
          ...CASHBACK_ALLOWED_CLAUSE,
          // A mint_failures hide loads once the circuit has tripped, so a
          // half-open trial can run. Any other hide stays unloadable.
          ...mintOfferLookupAvailabilityFilter(),
        },
        'offer_id merchant_id offer_name preview_url tracking_link provider_offer_id provider_merchant_id consecutive_mint_failures mint_circuit_last_failure_at',
      )
      .lean<(Omit<MintOfferRow, '_id'> & { _id: Types.ObjectId }) | null>();
    return offer
      ? {
          _id: String(offer._id),
          ...pick(offer, [
            'offer_id',
            'merchant_id',
            'offer_name',
            'preview_url',
            'tracking_link',
            'provider_offer_id',
            'provider_merchant_id',
            'consecutive_mint_failures',
            'mint_circuit_last_failure_at',
          ]),
        }
      : null;
  }

  async involveOfferRowExists(offerId: number): Promise<boolean> {
    const row = await this.offerModel
      .findOne(
        {
          offer_id: offerId,
          source: { $in: [AFFILIATE_SOURCE, null] },
        },
        '_id',
      )
      .lean();
    return Boolean(row);
  }

  async findExactDestination(
    read: ExactDestinationRead,
  ): Promise<CachedDestinationRow | null> {
    const cached = await this.deeplinkModel.findOne({
      source: read.source,
      user_id: new Types.ObjectId(read.userId),
      offer_id: read.offerId,
      merchant_id: read.merchantId,
      destination_hash: read.destinationHash,
    });
    return cached ? cachedDestinationRow(cached) : null;
  }

  async findLegacyGeneralDestination(
    read: LegacyGeneralDestinationRead,
  ): Promise<CachedDestinationRow | null> {
    const legacy = await this.deeplinkModel.findOne({
      user_id: new Types.ObjectId(read.userId),
      offer_id: read.offerId,
      merchant_id: read.merchantId,
      destination_hash: { $exists: false },
      $and: [
        {
          $or: [{ source: AFFILIATE_SOURCE }, { source: { $exists: false } }],
        },
        {
          $or: [
            { destination_url: '' },
            { destination_url: { $exists: false } },
          ],
        },
      ],
    });
    return legacy ? cachedDestinationRow(legacy) : null;
  }

  offerCashbackAllowedReads(): OfferCashbackAllowedPort {
    return this.cashbackAllowedReads;
  }
}

/** The read port, selecting MongoDB or PostgreSQL from `DATA_STORE`. */
export const INVOLVE_READ_PORT_PROVIDER: FactoryProvider = {
  provide: InvolveReadPort,
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(Offer.name), optional: true },
    { token: getModelToken(Conversion.name), optional: true },
    { token: getModelToken(FeeRate.name), optional: true },
    { token: getModelToken(InvolveShop.name), optional: true },
    { token: getModelToken(Deeplink.name), optional: true },
  ],
  useFactory: (
    pool: Pool | null | undefined,
    offerModel: Model<Offer> | undefined,
    conversionModel: Model<Conversion> | undefined,
    feeRateModel: Model<FeeRate> | undefined,
    involveShopModel: Model<InvolveShop> | undefined,
    deeplinkModel: Model<Deeplink> | undefined,
  ): InvolveReadPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresInvolveReadAdapter(pool);
    }
    if (
      !offerModel ||
      !conversionModel ||
      !feeRateModel ||
      !involveShopModel ||
      !deeplinkModel
    ) {
      throw new Error(
        'Mongo models Offer, Conversion, FeeRate, InvolveShop, and Deeplink are required for MongoInvolveReadAdapter',
      );
    }
    return new MongoInvolveReadAdapter(
      offerModel,
      conversionModel,
      feeRateModel,
      involveShopModel,
      deeplinkModel,
    );
  },
};
