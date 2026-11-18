import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { type Model, Types } from 'mongoose';

import { buildConversionOfferLookupVariables } from 'src/withdraw/conversion-offer-identity.util';
import { buildConversionPayoutStages } from 'src/withdraw/conversion-payout-stages';
import { buildUserConversionScopeFilter } from 'src/withdraw/conversion-user-id.util';
import {
  memberHoldFactsProjection,
  memberPaidOnlyFactsProjection,
} from 'src/withdraw/member-conversion-status';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';

import { Offer } from '../offer/schemas/offer.schema';
import {
  InvolveReadPort,
  type DuplicateOfferIdRow,
  type FeeRateRow,
  type MemberConversionRead,
  type MemberConversionRow,
  type OfferCategoryRow,
} from './involve-read.port';

/**
 * `InvolveReadPort` on MongoDB (#6465 Part 4). The four methods send the
 * commands `InvolveService` sent before the move: the same filters, the same
 * projection, the same stages in the same order, and the same read as a
 * document or as plain rows. Each returns only what the service reads. A
 * store failure is rethrown unchanged. Nothing here logs, writes or opens a
 * transaction.
 *
 * - `listOfferCategories`: `find({})` selecting `categories`, read as
 *   documents (the schema casts a stored number to text).
 * - `findDuplicateOfferIds`: the three-stage `aggregate` on the offers.
 * - `findFeeRate`: `findOne()` read as a document, no filter.
 * - `listMemberConversions`: the nine-stage `aggregate` on the conversions.
 *   The row's `_id` leaves as hex: it was an `ObjectId`, and the member's
 *   list sent it as the same text.
 */
@Injectable()
export class MongoInvolveReadAdapter extends InvolveReadPort {
  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
    @InjectModel(FeeRate.name) private readonly feeRateModel: Model<FeeRate>,
  ) {
    super();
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
}

/** The read port, on MongoDB, for `InvolveModule`'s providers. */
export const INVOLVE_READ_PORT_PROVIDER: Provider = {
  provide: InvolveReadPort,
  useClass: MongoInvolveReadAdapter,
};
