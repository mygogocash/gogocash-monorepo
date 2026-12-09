import type { PipelineStage } from 'mongoose';

import { adminPaidOnlyFactsProjection } from 'src/common/awaiting-partner-payment';
import { adminPartnerReversalProjection } from 'src/common/partner-reversal';
import { buildConversionOfferLookupVariables } from 'src/withdraw/conversion-offer-identity.util';
import { buildConversionPayoutStages } from 'src/withdraw/conversion-payout-stages';
import { resolveMaxCapEnforceFrom } from 'src/withdraw/withdraw-conversion-cap';

import { CONVERSION_EXPORT_PROJECTION } from '../conversion-export';

/**
 * The aggregate pipelines `AdminService` sends today for the conversion list,
 * its counts and its export (`admin.service.ts` at `e91a2fe4fa`:
 * `getConversionAll`, `conversionListSummary`, `exportConversionList` and
 * `conversionListOfferPayoutStages`), written out key for key and built by
 * the helpers main calls, each read when the pipeline is built, as main reads
 * it. The admin conversion port's contract runs them outside the port for its
 * parity cases, and both contract specs compare the adapter's pipelines with
 * them in key order (#6405 Part 32b). Test-only: Part 33a moves the service
 * onto the adapter, and this copy goes with the service's.
 */

type Fee = { system: number; max_cap: number };

/** `conversionListOfferPayoutStages(fee)`: the offer join and the member cashback. */
function mainOfferPayoutStages(fee: Fee): PipelineStage[] {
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

/** `getConversionAll`'s page. */
export function mainConversionPagePipeline(
  filter: Record<string, unknown>,
  skip: number,
  limit: number,
  fee: Fee,
  paidOnlyFrom: Date | null,
): PipelineStage[] {
  return [
    {
      $match: filter,
    },
    {
      $sort: { datetime_conversion: -1 },
    },
    { $skip: skip },
    { $limit: limit },
    ...mainOfferPayoutStages(fee),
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
  ];
}

/** The list's and the export's total, and each summary frame's: `$match` then `$count`. */
export function mainCountPipeline(
  filter: Record<string, unknown>,
): PipelineStage[] {
  return [{ $match: filter }, { $count: 'total' }];
}

/** `exportConversionList`'s rows; main's `limit` is the export cap plus one. */
export function mainConversionExportPipeline(
  filter: Record<string, unknown>,
  limit: number,
  fee: Fee,
): PipelineStage[] {
  return [
    { $match: filter },
    { $sort: { datetime_conversion: -1 } },
    { $limit: limit },
    ...mainOfferPayoutStages(fee),
    { $project: CONVERSION_EXPORT_PROJECTION },
  ];
}
