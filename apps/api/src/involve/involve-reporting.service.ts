import { HttpException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model, Types } from 'mongoose';

import { RequestGetConversion } from './dto/create-involve.dto';
import { Offer } from '../offer/schemas/offer.schema';
import { User } from 'src/user/schemas/user.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';
import { convertToTHB, convertToUSD } from 'src/utils/helper';
import { buildUserConversionScopeFilter } from 'src/withdraw/conversion-user-id.util';
import { buildConversionOfferLookupVariables } from 'src/withdraw/conversion-offer-identity.util';
import { buildConversionPayoutStages } from 'src/withdraw/conversion-payout-stages';
import { resolveMaxCapEnforceFrom } from 'src/withdraw/withdraw-conversion-cap';
import { resolveMemberRejectionFields } from 'src/common/conversion-rejection-reason';

/**
 * Read-only Mongo reports served under `/involve`: the member's purchase list
 * with wallet-equivalent payout totals, and two offer-catalogue utilities.
 * No provider calls and no writes. Moved verbatim from `InvolveService`.
 */
@Injectable()
export class InvolveReportingService {
  constructor(
    @InjectModel(Offer.name) private offerModel: Model<Offer>,
    @InjectModel(User.name) private userModel: Model<User>,
    @InjectModel(Conversion.name) private conversionModel: Model<Conversion>,
    @InjectModel(FeeRate.name) private feeRateModel: Model<FeeRate>,
  ) {}

  async getCategoryList() {
    // Only the one field, as plain objects: no document hydration per offer.
    // Not `distinct`, which would change the first-seen order of the list.
    const categoriesAll = await this.offerModel
      .find({}, { categories: 1, _id: 0 })
      .lean<Array<Pick<Offer, 'categories'>>>();
    const uniqueCategories = new Set();
    categoriesAll.forEach((offer) => {
      if (offer.categories) {
        const categoriesArray = offer.categories;
        uniqueCategories.add(categoriesArray);
      }
    });
    return Array.from(uniqueCategories);
  }

  async checkOfferDuplicate() {
    const duplicateOffers = await this.offerModel.aggregate([
      { $group: { _id: '$offer_id', count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
      { $sort: { count: -1 } },
    ]);
    return duplicateOffers;
  }

  async getConversationAllPage(payload: RequestGetConversion, id: string) {
    // const conversions = await this.getConversionAll({
    //   page: payload.page || '1',
    //   limit: payload.limit || '10',
    // });

    // let allConversions = conversions.data.data;
    // let currentPage = 1;

    // while (conversions.data.nextPage) {
    //   currentPage++;
    //   const nextConversions = await this.getConversionAll({
    //     page: currentPage.toString(),
    //     limit: payload.limit || '10',
    //   });
    //   allConversions = allConversions.concat(nextConversions.data.data);
    //   conversions.data.nextPage = nextConversions.data.nextPage;
    // }
    // old version
    if (payload && 'data' in payload && payload.data) {
      payload = payload.data as RequestGetConversion;
    }
    if (!isValidObjectId(id)) {
      throw new NotFoundException('User not found');
    }
    const user = await this.userModel.findOne({ _id: new Types.ObjectId(id) });
    if (!user) {
      throw new NotFoundException('User not found');
    }
    const fee = await this.feeRateModel.findOne().exec();
    if (!fee) {
      throw new HttpException({ message: 'Fee rate not found' }, 400);
    }
    // #998: same disclosure cutoff as checkWithdraw / listCheckWithdrawNew
    // (F7 lockstep) — pre-cutoff conversions are fee-only, no Max cap.
    const maxCapEnforceFrom = resolveMaxCapEnforceFrom(
      process.env.MAX_CAP_ENFORCE_FROM,
    );
    // const allConversions = await this.conversionModel
    //   .find({
    //     aff_sub1: { $regex: `user_id:${id}` },
    //   })
    //   .sort({ datetime_conversion: -1 })
    //   .lean();
    const allConversions = await this.conversionModel
      .aggregate([
        {
          $match: buildUserConversionScopeFilter(user._id),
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
        // shows what the wallet pays — including referral bonuses and
        // quest-synthetic rewards, which are paid in full. Legacy `paid` rows
        // fold into the approved totals and are pre-cutoff by construction.
        ...buildConversionPayoutStages({
          feeSystemPercent: fee.system,
          feeMaxCap: fee.max_cap,
          maxCapEnforceFrom,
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
            rejection_reason_type: 1,
            base_payout: 1,
            bonus_payout: 1,
            conversion_status: 1,
            currency: 1,
            datetime_conversion: 1,
            merchant_id: 1,
            offer_id: 1,
            offer_name: 1,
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
          },
        },
        // {
        //   $group: {
        //     _id: {
        //       merchant_id: '$merchant_id',
        //       offer_name: '$offer.offer_name',
        //     },
        //     count: { $sum: 1 },
        //     totalPayout: { $sum: '$payoutNew' },
        //   },
        // },
        {
          $sort: { datetime_conversion: -1 },
        },
      ])
      .exec();
    // #3131 — same member rejection fields as list-check.
    const memberLocale = (user as { locale?: string }).locale;
    for (const item of allConversions) {
      const fields = resolveMemberRejectionFields({
        status: item.conversion_status,
        note: item.affiliate_remarks,
        brand: item.offer_name_display ?? item.offer_name,
        locale: memberLocale,
        storedType: item.rejection_reason_type,
      });
      item.rejection_reason_type = fields.rejection_reason_type;
      item.rejection_notice = fields.rejection_notice;
    }
    // const fee = await this.feeRateModel.findOne().exec();

    // const conversationByUser = [];
    // for (const conversion of allConversions) {
    //   // const payout =
    //   //   conversion.offer_name === 'reward_conversion_quest'
    //   //     ? conversion.payout
    //   //     : conversion.payout >= fee.max_cap
    //   //       ? fee.max_cap
    //   //       : conversion.payout;
    //   // @TODO ลบ feePercent ออก 30%

    //   const payout = conversion.payoutNew || 0;
    //   conversationByUser.push({ ...conversion, payout: payout });
    // }
    const totalUSDApproved = await allConversions
      ?.filter((ele) => ele.conversion_status === 'approved')
      ?.reduce(async (accPromise, item) => {
        const acc = await accPromise;
        // const payout =
        //   Number(item.payout || 0) >= fee.max_cap
        //     ? Number(fee.max_cap)
        //     : Number(item.payout || 0);
        const payout = item.payoutNew || 0;
        if (item.currency === 'USD') {
          return acc + payout;
        } else {
          // For non-USD currencies, you'll need to handle conversion separately
          // This assumes you have the USD equivalent stored or calculated elsewhere
          const { usdAmount } = await convertToUSD(item.currency, payout);
          if (usdAmount) {
            return acc + usdAmount;
          } else {
            return acc;
          }
          // return acc + Number(item.payout_amount);
        }
      }, 0);

    const totalUSDPending = await allConversions
      ?.filter((ele) => ele.conversion_status === 'pending')
      .reduce(async (accPromise, item) => {
        const acc = await accPromise;
        // const payout =
        //   Number(item.payout || 0) >= fee.max_cap
        //     ? Number(fee.max_cap)
        //     : Number(item.payout || 0);
        const payout = item.payoutNew || 0;
        if (item.currency === 'USD') {
          return acc + payout;
        } else {
          // For non-USD currencies, you'll need to handle conversion separately
          // This assumes you have the USD equivalent stored or calculated elsewhere
          const { usdAmount } = await convertToUSD(item.currency, payout);
          if (usdAmount) {
            return acc + usdAmount;
          } else {
            return acc;
          }
          // return acc + Number(item.payout_amount);
        }
      }, 0);

    const totalTHBPending = await allConversions
      ?.filter((ele) => ele.conversion_status === 'pending')
      .reduce(async (accPromise, item) => {
        const acc = await accPromise;
        // const payout =
        //   Number(item.payout || 0) >= fee.max_cap
        //     ? Number(fee.max_cap)
        //     : Number(item.payout || 0);
        const payout = item.payoutNew || 0;
        if (item.currency === 'THB') {
          return acc + payout;
        } else {
          // For non-USD currencies, you'll need to handle conversion separately
          // This assumes you have the USD equivalent stored or calculated elsewhere
          const { amount } = await convertToTHB(item.currency, payout);
          if (amount) {
            return acc + amount;
          } else {
            return acc;
          }
          // return acc + Number(item.payout_amount);
        }
      }, 0);

    const totalTHBApproved = await allConversions
      ?.filter((ele) => ele.conversion_status === 'approved')
      .reduce(async (accPromise, item) => {
        const acc = await accPromise;
        const payout = item.payoutNew || 0;
        if (item.currency === 'THB') {
          return acc + payout;
        } else {
          // For non-USD currencies, you'll need to handle conversion separately
          // This assumes you have the USD equivalent stored or calculated elsewhere
          const { amount } = await convertToTHB(item.currency, payout);
          if (amount) {
            return acc + amount;
          } else {
            return acc;
          }
          // return acc + Number(item.payout_amount);
        }
      }, 0);

    return {
      data: allConversions,
      totalUSD: { pending: totalUSDPending, approved: totalUSDApproved },
      totalTHB: { pending: totalTHBPending, approved: totalTHBApproved },
      pagination: {
        total: allConversions.length,
        limit: payload?.limit || 10,
        page: payload?.page || 1,
        totalPages: Math.ceil(
          allConversions.length / Number(payload?.limit || 10),
        ),
      },
    };
  }
}
