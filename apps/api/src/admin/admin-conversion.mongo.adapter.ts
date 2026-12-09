import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import type { Model, PipelineStage, Types } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';

import { adminPaidOnlyFactsProjection } from 'src/common/awaiting-partner-payment';
import { adminPartnerReversalProjection } from 'src/common/partner-reversal';
import { Offer } from 'src/offer/schemas/offer.schema';
import { User } from 'src/user/schemas/user.schema';
import { buildConversionOfferLookupVariables } from 'src/withdraw/conversion-offer-identity.util';
import { buildConversionPayoutStages } from 'src/withdraw/conversion-payout-stages';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { resolveMaxCapEnforceFrom } from 'src/withdraw/withdraw-conversion-cap';

import {
  AdminConversionPort,
  type ConversionExportRow,
  type ConversionFilter,
  type ConversionListFee,
  type ConversionPaging,
  type ConversionRow,
  type InvolveConversionMember,
  type ManualConversionOffer,
  type MerchantOrderConversion,
  type StoredConversionMarket,
  type StoredMemberRow,
} from './admin-conversion.port';
import { PostgresAdminConversionAdapter } from './admin-conversion.postgres.adapter';
import { CONVERSION_EXPORT_PROJECTION } from './conversion-export';

/** The first row of a `$count` aggregate, or none when nothing matched. */
type Counted = { total: number };

/** The offer fields `addManualConversion` selects, in both of its offer reads. */
const MANUAL_CONVERSION_OFFER_FIELDS = 'offer_name merchant_id currency';

/**
 * `AdminConversionPort` on MongoDB (#6405 Part 32b, the list and export
 * reads; Part 32c, the single-record reads): the reads `AdminService`
 * sends (`admin.service.ts` at `e91a2fe4fa`), each the call main sends,
 * call for call:
 * - `conversionPage`: `aggregate([$match, $sort, $skip, $limit, offer join
 *   and payout stages, $project]).exec()` (`getConversionAll`);
 * - `countConversions`: `aggregate([$match, $count]).exec()`
 *   (`getConversionAll` and `exportConversionList`);
 * - `countConversionsInFrame`: the same with `{ maxTimeMS }`
 *   (`conversionListSummary`);
 * - `conversionExportRows`: `aggregate([$match, $sort, $limit, offer join
 *   and payout stages, $project: CONVERSION_EXPORT_PROJECTION]).exec()`
 *   (`exportConversionList`);
 * - `findConversionsByIds`: `find(filter).sort().lean()`, awaited
 *   (`getConversionInWithdraw`);
 * - `createdConversionPage`: `find(query).select('-raw').sort().skip()
 *   .limit().lean()`, awaited, and `countCreatedConversions`:
 *   `countDocuments(query)`, awaited (`getCreatedConversions`);
 * - `storedInvolveMarket`: `findOne(filter, { market: 1, _id: 0 }).lean()
 *   .exec()` (`storedInvolveMarket`).
 *
 * Part 32c, the single-record reads (`admin.service.ts` at `0e7fedbee0`),
 * on the Conversion, User and Offer models:
 * - `findConversionByConversionId`: `conversionModel.findOne({
 *   conversion_id }).lean().exec()` (`releaseQuarantinedConversion`);
 * - `findInvolveConversionMember`: `userModel.findById(id)`, awaited and
 *   hydrated, then cut to `_id`, `username` and `email`
 *   (`getConversionInvolveAll`);
 * - `findMemberForManualConversion`: `userModel.findById(id).lean()`,
 *   awaited (`addManualConversion`);
 * - `findInvolveOffer` and `findLegacyOffer`: `offerModel.findOne({ source:
 *   'involve' | { $exists: false }, offer_id }).select('offer_name
 *   merchant_id currency').lean()`, awaited (`addManualConversion`);
 * - `findConversionByMerchantOrder`: `conversionModel.findOne({
 *   merchant_id, adv_sub2 }).select('_id conversion_id conversion_status')
 *   .lean()`, awaited (`addManualConversion`).
 *
 * The offer join and the member cashback are main's
 * `conversionListOfferPayoutStages`, built fresh on every call (Mongoose
 * mutates a pipeline), with the Max cap start, the upsize cap start and the
 * cashback lock read from the environment when the call is built, as main
 * reads them. Each method is `async`, so a call that cannot even be built
 * rejects. Nothing is caught: a store failure leaves as the store threw it.
 */
@Injectable()
export class MongoAdminConversionAdapter extends AdminConversionPort {
  constructor(
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
  ) {
    super();
  }

  async conversionPage(
    filter: ConversionFilter,
    paging: ConversionPaging,
    fee: ConversionListFee,
    paidOnlyFrom: Date | null,
  ): Promise<ConversionRow[]> {
    return this.conversionModel
      .aggregate<ConversionRow>([
        {
          $match: filter,
        },
        {
          $sort: { datetime_conversion: -1 },
        },
        { $skip: paging.skip },
        { $limit: paging.limit },
        ...this.offerPayoutStages(fee),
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
            base_payout: 1,
            bonus_payout: 1,
            conversion_status: 1,
            flag_reason: 1,
            original_conversion_status: '$raw.original_conversion_status',
            release_refused_reason: '$raw.release_refused_reason',
            currency: 1,
            datetime_conversion: 1,
            merchant_id: 1,
            offer_id: 1,
            offer_name: 1,
            payout: 1,
            sale_amount: 1,
            market: 1,
            original_currency: 1,
            original_sale_amount: 1,
            original_payout: 1,
            original_base_payout: 1,
            original_bonus_payout: 1,
            ingest_fx_rate: 1,
            ingest_fx_at: 1,
            ingest_fx_source: 1,
            ingest_fx_bot_day: 1,
            ingest_fx_last_good: 1,
            add_point: 1,
            payoutNew: 1,
            catalog_policy_resolved: 1,
            _id: 1,
            ...(paidOnlyFrom ? adminPaidOnlyFactsProjection() : {}),
            ...adminPartnerReversalProjection(),
          },
        },
      ])
      .exec();
  }

  async countConversions(filter: ConversionFilter): Promise<number> {
    const counted = await this.conversionModel
      .aggregate<Counted>([{ $match: filter }, { $count: 'total' }])
      .exec();
    return counted[0]?.total ?? 0;
  }

  async countConversionsInFrame(
    filter: ConversionFilter,
    maxTimeMs: number,
  ): Promise<number> {
    const [counted] = await this.conversionModel
      .aggregate<Counted>([{ $match: filter }, { $count: 'total' }], {
        maxTimeMS: maxTimeMs,
      })
      .exec();
    return counted?.total ?? 0;
  }

  async conversionExportRows(
    filter: ConversionFilter,
    limit: number,
    fee: ConversionListFee,
  ): Promise<ConversionExportRow[]> {
    return this.conversionModel
      .aggregate<ConversionExportRow>([
        { $match: filter },
        { $sort: { datetime_conversion: -1 } },
        { $limit: limit },
        ...this.offerPayoutStages(fee),
        { $project: CONVERSION_EXPORT_PROJECTION },
      ])
      .exec();
  }

  async findConversionsByIds(
    filter: ConversionFilter,
  ): Promise<ConversionRow[]> {
    return (await this.conversionModel
      .find(filter)
      .sort({ datetime_conversion: -1 })
      .lean()) as unknown as ConversionRow[];
  }

  async createdConversionPage(
    query: ConversionFilter,
    paging: ConversionPaging,
  ): Promise<ConversionRow[]> {
    return (await this.conversionModel
      .find(query)
      .select('-raw')
      .sort({ datetime_conversion: -1 })
      .skip(paging.skip)
      .limit(paging.limit)
      .lean()) as unknown as ConversionRow[];
  }

  async countCreatedConversions(query: ConversionFilter): Promise<number> {
    return await this.conversionModel.countDocuments(query);
  }

  async storedInvolveMarket(
    numericId: number,
  ): Promise<StoredConversionMarket | null> {
    return (await this.conversionModel
      .findOne(
        {
          conversion_id: numericId,
          // Involve rows only, as the re-read stores them; legacy Involve
          // rows have no `source`.
          source: { $in: ['involve', null] },
        } as never,
        { market: 1, _id: 0 },
      )
      .lean()
      .exec()) as StoredConversionMarket | null;
  }

  async findConversionByConversionId(
    conversionId: string,
  ): Promise<ConversionRow | null> {
    return (await this.conversionModel
      .findOne({ conversion_id: conversionId } as never)
      .lean()
      .exec()) as unknown as ConversionRow | null;
  }

  async findInvolveConversionMember(
    memberId: Types.ObjectId,
  ): Promise<InvolveConversionMember | null> {
    // Hydrated, as main reads it: the member schema casts each field.
    const member = await this.userModel.findById(memberId);
    if (!member) return null;
    const answer: Record<string, unknown> = { _id: member._id };
    if (member.username !== undefined) answer.username = member.username;
    if (member.email !== undefined) answer.email = member.email;
    return answer as InvolveConversionMember;
  }

  async findMemberForManualConversion(
    memberId: string,
  ): Promise<StoredMemberRow | null> {
    return (await this.userModel
      .findById(memberId)
      .lean()) as unknown as StoredMemberRow | null;
  }

  async findInvolveOffer(
    offerId: number,
  ): Promise<ManualConversionOffer | null> {
    return (await this.offerModel
      .findOne({ source: 'involve', offer_id: offerId })
      .select(MANUAL_CONVERSION_OFFER_FIELDS)
      .lean()) as ManualConversionOffer | null;
  }

  async findLegacyOffer(
    offerId: number,
  ): Promise<ManualConversionOffer | null> {
    return (await this.offerModel
      .findOne({
        source: { $exists: false },
        offer_id: offerId,
      })
      .select(MANUAL_CONVERSION_OFFER_FIELDS)
      .lean()) as ManualConversionOffer | null;
  }

  async findConversionByMerchantOrder(
    merchantId: number,
    orderId: string,
  ): Promise<MerchantOrderConversion | null> {
    return (await this.conversionModel
      .findOne({ merchant_id: merchantId, adv_sub2: orderId })
      .select('_id conversion_id conversion_status')
      .lean()) as MerchantOrderConversion | null;
  }

  /**
   * Main's `conversionListOfferPayoutStages(fee)`: the offer of the
   * conversion's own source and id (`offer_id` is unique only within a
   * source), then the wallet's `payoutNew` rule. Every stage is 1:1 per
   * conversion, so it runs after the rows are cut to a page or the cap.
   */
  private offerPayoutStages(fee: ConversionListFee): PipelineStage[] {
    return [
      {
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
      ...buildConversionPayoutStages({
        feeSystemPercent: fee.system,
        feeMaxCap: fee.max_cap,
        maxCapEnforceFrom: resolveMaxCapEnforceFrom(
          process.env.MAX_CAP_ENFORCE_FROM,
        ),
      }),
    ];
  }
}

export const ADMIN_CONVERSION_PORT_PROVIDER: Provider = {
  provide: AdminConversionPort,
  useFactory: (
    pool?: Pool | null,
    conversionModel?: Model<Conversion>,
    userModel?: Model<User>,
    offerModel?: Model<Offer>,
  ): AdminConversionPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresAdminConversionAdapter(pool);
    }
    if (!conversionModel || !userModel || !offerModel) {
      throw new Error(
        'Conversion, User, and Offer Mongoose models are required when DATA_STORE is not postgres',
      );
    }
    return new MongoAdminConversionAdapter(
      conversionModel,
      userModel,
      offerModel,
    );
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(Conversion.name), optional: true },
    { token: getModelToken(User.name), optional: true },
    { token: getModelToken(Offer.name), optional: true },
  ],
};
