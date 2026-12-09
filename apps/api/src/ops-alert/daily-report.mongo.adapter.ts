import { Injectable, type FactoryProvider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import type { Pool } from 'pg';

import { MULTI_LINK_PARTNER_SOURCES } from 'src/affiliate/multi-link-brands';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { ACTIVE_OFFER_FILTER } from 'src/offer/active-offer-filter';
import { missingOrderNoAnswerFilter } from 'src/offer/missing-order-claim-window';
import { MISSION_ORDER_COLLECTION } from 'src/offer/schemas/missing-order.schema';
import { Offer, type OfferDocument } from 'src/offer/schemas/offer.schema';
import {
  memberPurchasePointsOwedFilter,
  purchaseAwardWindow,
} from 'src/point/purchase-payout-repair';

import {
  DailyReportPort,
  type ClaimDueGroup,
  type ClaimGroup,
  type ClaimGroupNames,
  type ClaimNoAnswerGroup,
  type OrderConfirmationRow,
  type PartnerRefreshOffer,
} from './daily-report.port';
import { PostgresDailyReportAdapter } from './daily-report.postgres.adapter';

type StoredRow = Record<string, unknown>;

/** #3100: a slow owed-points count degrades to "Could not be read" instead of stalling the report. */
const POINTS_OWED_MAX_TIME_MS = 20_000;
/** #3107 D36: a slow order read degrades to "Could not be read" instead of stalling the report. */
const AWAITING_PULL_MAX_TIME_MS = 20_000;
/**
 * #3107 D36: what the confirmed check reads on each order a waiting postback
 * names. The status and the partner stamps only, never a member field.
 */
const AWAITING_PULL_FIELDS = {
  _id: 0,
  conversion_id: 1,
  source: 1,
  conversion_status: 1,
  partner_status: 1,
  partner_paid_at: 1,
  partner_approved_at: 1,
};

/**
 * What the brand page's country and liveness rules read (`multiLinkBrands`),
 * plus what the 05:00 refresh writes on each link. The same field set as the
 * post-release partner sync check, which reads the same links.
 */
const REFRESH_FIELDS = [
  '_id',
  'brand_id',
  'source',
  'offer_id',
  'offer_name',
  'offer_name_display',
  'countries',
  'countries_iso',
  'is_global',
  'disabled',
  'status',
  'partner_availability',
  'cashback_allowed',
  'partner_last_synced_at',
  'partner_last_sync_state',
  'partner_last_sync_error',
  'updatedAt',
].join(' ');

/**
 * The pipeline of the three claim reads: the claims `match` selects, grouped
 * on each claim's own `offer_id`, the first claim's snapshot kept, the group
 * joined to its offer by that id (a left join: a group whose offer is gone
 * stays), and sorted. `date` names the group's date key and the claim field
 * it is the earliest of.
 */
function claimGroupPipeline(
  offersCollection: string,
  match: Record<string, unknown>,
  date: { key: string; field: string },
  sort: Record<string, 1 | -1>,
): Record<string, unknown>[] {
  return [
    { $match: match },
    {
      $group: {
        _id: '$offer_id',
        count: { $sum: 1 },
        [date.key]: { $min: `$${date.field}` },
        snapshotName: { $first: '$offer_snapshot.name' },
        snapshotSource: { $first: '$offer_snapshot.source' },
      },
    },
    {
      $lookup: {
        from: offersCollection,
        localField: '_id',
        foreignField: '_id',
        as: 'offer',
      },
    },
    {
      $project: {
        count: 1,
        [date.key]: 1,
        snapshotName: 1,
        snapshotSource: 1,
        offerName: {
          $ifNull: [
            { $arrayElemAt: ['$offer.offer_name_display', 0] },
            { $arrayElemAt: ['$offer.offer_name', 0] },
          ],
        },
        offerSource: { $arrayElemAt: ['$offer.source', 0] },
      },
    },
    { $sort: sort },
  ];
}

/** The four shop-name fields of a group, a field the aggregation left out as `null`. */
function groupNames(row: StoredRow): ClaimGroupNames {
  return {
    snapshotName: (row.snapshotName ?? null) as string | null,
    snapshotSource: (row.snapshotSource ?? null) as string | null,
    offerName: (row.offerName ?? null) as string | null,
    offerSource: (row.offerSource ?? null) as string | null,
  };
}

/**
 * `DailyReportPort` on MongoDB (#6401 Part 8). The commands are the ones the
 * daily report sent before the move, call for call: the same filters,
 * pipelines, selections and sorts, and the same 20-second `maxTimeMS` on the
 * owed-points count and on the order read, and none on the other four. The
 * claims and the conversions have no model of their own here: they are read
 * by collection name through the Offer model's connection, as the report
 * always did, and the offer join names the Offer model's collection. An offer
 * id and a brand id cross the port as text, and a claim group drops the id it
 * was grouped on, which no caller reads. A store error reaches the caller as
 * it came.
 */
@Injectable()
export class MongoDailyReportAdapter extends DailyReportPort {
  constructor(
    @InjectModel(Offer.name)
    private readonly offerModel: Model<OfferDocument>,
  ) {
    super();
  }

  private async claimGroupRows(
    match: Record<string, unknown>,
    date: { key: string; field: string },
    sort: Record<string, 1 | -1>,
  ): Promise<StoredRow[]> {
    return (await this.offerModel.db
      .collection(MISSION_ORDER_COLLECTION)
      .aggregate(
        claimGroupPipeline(this.offerModel.collection.name, match, date, sort),
      )
      .toArray()) as unknown as StoredRow[];
  }

  async unsentClaimGroups(): Promise<ClaimGroup[]> {
    const rows = await this.claimGroupRows(
      { status: 'pending' },
      { key: 'oldest', field: 'createdAt' },
      { count: -1, oldest: 1 },
    );
    return rows.map((row) => ({
      count: row.count as number,
      oldest: (row.oldest ?? null) as Date | null,
      ...groupNames(row),
    }));
  }

  async dueClaimGroups(
    purchasedFrom: Date,
    purchasedBefore: Date,
  ): Promise<ClaimDueGroup[]> {
    const rows = await this.claimGroupRows(
      {
        status: 'pending',
        purchase_date: { $gte: purchasedFrom, $lt: purchasedBefore },
        partner_record_status: null,
      },
      { key: 'firstPurchase', field: 'purchase_date' },
      { firstPurchase: 1, count: -1 },
    );
    return rows.map((row) => ({
      count: row.count as number,
      firstPurchase: (row.firstPurchase ?? null) as Date | null,
      ...groupNames(row),
    }));
  }

  async unansweredClaimGroups(now: Date): Promise<ClaimNoAnswerGroup[]> {
    const rows = await this.claimGroupRows(
      missingOrderNoAnswerFilter(now),
      { key: 'oldestSent', field: 'partner_submitted_at' },
      { oldestSent: 1, count: -1 },
    );
    return rows.map((row) => ({
      count: row.count as number,
      oldestSent: (row.oldestSent ?? null) as Date | null,
      ...groupNames(row),
    }));
  }

  async partnerRefreshOffers(): Promise<PartnerRefreshOffer[]> {
    const offers = (await this.offerModel
      .find({
        ...ACTIVE_OFFER_FILTER,
        source: { $in: [...MULTI_LINK_PARTNER_SOURCES] },
        brand_id: { $ne: null },
      })
      .select(REFRESH_FIELDS)
      .lean()
      .exec()) as unknown as StoredRow[];
    return offers.map(
      (row) =>
        ({
          ...row,
          _id: String(row._id),
          ...(row.brand_id != null ? { brand_id: String(row.brand_id) } : {}),
        }) as PartnerRefreshOffer,
    );
  }

  async countOwedPurchasesOutsideWindow(
    now: Date,
    windowDays: number,
  ): Promise<number> {
    return this.offerModel.db.collection('conversions').countDocuments(
      {
        $and: [
          memberPurchasePointsOwedFilter(),
          { $nor: [purchaseAwardWindow({ now, windowDays })] },
        ],
      },
      { maxTimeMS: POINTS_OWED_MAX_TIME_MS },
    );
  }

  async orderConfirmationRows(
    conversionIds: readonly number[],
  ): Promise<OrderConfirmationRow[]> {
    return (await this.offerModel.db
      .collection('conversions')
      .find(
        {
          conversion_id: { $in: [...conversionIds] },
          source: { $in: ['involve', null] },
        },
        {
          projection: AWAITING_PULL_FIELDS,
          maxTimeMS: AWAITING_PULL_MAX_TIME_MS,
        },
      )
      .toArray()) as unknown as OrderConfirmationRow[];
  }
}

/** The daily report's port, selecting MongoDB or PostgreSQL from `DATA_STORE`. */
export const DAILY_REPORT_PORT_PROVIDER: FactoryProvider = {
  provide: DailyReportPort,
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(Offer.name), optional: true },
  ],
  useFactory: (
    pool: Pool | null | undefined,
    offerModel: Model<OfferDocument> | undefined,
  ): DailyReportPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresDailyReportAdapter(pool);
    }
    if (!offerModel) {
      throw new Error('Offer model is required for MongoDailyReportAdapter');
    }
    return new MongoDailyReportAdapter(offerModel);
  },
};
