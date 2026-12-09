import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import { FavoriteOffer } from 'src/offer/schemas/favorite-offer.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { PURCHASE_CREDIT_ACTIONS } from 'src/point/purchase-balance-only';
import { Point } from 'src/point/schemas/point.schema';
import { Quest } from 'src/point/schemas/quest.schema';
import {
  DashboardEngagementPort,
  type CatalogueHealth,
  type ClickInsights,
  type DashboardEngagementWindow,
  type FavouriteOfferRow,
  type QuestCounts,
  type RewardInsights,
} from './dashboard-engagement.port';
import { numericMongoField } from './dashboard-money.mongo.adapter';
import { BANGKOK_TIMEZONE } from './dashboard-range';
import { PostgresDashboardEngagementAdapter } from './dashboard-engagement.postgres.adapter';

/*
 * The MongoDB side of `DashboardEngagementPort` (#6402 Part 11b). Every
 * pipeline and expression below is the text `DashboardService` held before
 * the move, moved whole; every read sends the aggregate the service sent,
 * call for call, with its key order unchanged and no option.
 */

/**
 * `ACTIVE_OFFER_FILTER` as an aggregation expression (#1835).
 *
 * The sibling accumulators in the offer `health` group gate on `disabled` alone,
 * a looser population than the one that can actually mint. That is fine for
 * media gaps, which are a presentation concern, but the merchant-authority
 * count below is compared against the mint's own behaviour, so it has to be
 * measured over exactly the offers the mint will accept. Keep this in step with
 * `src/offer/active-offer-filter.ts`; the two are the same rule in two dialects
 * and nothing but this comment forces them to agree.
 *
 * Absent fields resolve the same way the query form does: a missing `status`
 * yields `null`, which is not in the excluded list, so a legacy row with no
 * status stays active.
 */
const ACTIVE_OFFER_MATCH_EXPR = {
  $and: [
    { $ne: ['$disabled', true] },
    { $not: [{ $in: ['$status', ['pending_review', 'rejected']] }] },
    { $ne: ['$partner_availability', 'unavailable'] },
    // #2874 `CASHBACK_ALLOWED_CLAUSE`: a missing field is not `false`, so
    // only an explicit `false` drops out.
    { $ne: ['$cashback_allowed', false] },
  ],
};

/**
 * True when an offer has no usable reviewed merchant domain (#1835).
 *
 * "Usable" here is the MINT's rule, not the backfill tool's. `merchant_domains`
 * has two validators in this repo and they answer different questions:
 *
 *   - `reviewedMerchantAuthorities` (affiliate-tracking.service.ts) decides
 *     whether the mint has an authority to route against. Loose: any non-blank
 *     string survives the container check.
 *   - `normalizedHostname` (merchant-domain-authority-backfill.ts) decides what
 *     is safe to WRITE. Stricter: it also rejects IPs and anything `tldts`
 *     cannot resolve to a registrable domain.
 *
 * This count answers the first question, because an operator reading it wants
 * to know how many offers the mint currently treats as unconfigured. An entry
 * that is present but malformed is therefore NOT counted here; it already
 * raises the `discarded` warn on the mint path, which is a different signal
 * with a different fix.
 *
 * `$and` in the aggregation language is not specified to short-circuit, so the
 * length check re-guards the type rather than relying on the clause before it.
 */
const UNREVIEWED_MERCHANT_DOMAINS_EXPR = {
  $eq: [
    {
      $size: {
        $filter: {
          input: {
            $cond: [{ $isArray: '$merchant_domains' }, '$merchant_domains', []],
          },
          as: 'domain',
          cond: {
            $gt: [
              {
                $strLenCP: {
                  $trim: {
                    input: {
                      $cond: [
                        { $eq: [{ $type: '$$domain' }, 'string'] },
                        '$$domain',
                        '',
                      ],
                    },
                  },
                },
              },
              0,
            ],
          },
        },
      },
    },
    0,
  ],
};

/**
 * Build the aggregation that counts quest campaigns by lifecycle. Live/
 * scheduled/ended mirror the admin's `deriveQuestStatus`, which keys purely
 * off the start/end window (start <= now <= end === live). "overlapping"
 * counts campaigns whose window intersects the selected KPI range.
 */
export function buildQuestCountsPipeline(now: Date, from: Date, to: Date) {
  const bucket = (match: Record<string, unknown>) => [
    { $match: match },
    { $count: 'n' },
  ];
  return [
    {
      $facet: {
        total: [{ $count: 'n' }],
        live: bucket({ start_date: { $lte: now }, end_date: { $gte: now } }),
        scheduled: bucket({ start_date: { $gt: now } }),
        ended: bucket({ end_date: { $lt: now } }),
        overlapping: bucket({
          start_date: { $lte: to },
          end_date: { $gte: from },
        }),
      },
    },
  ];
}

/** A favourite row as the store answers it: the offer id as stored. */
type StoredFavouriteRow = Omit<FavouriteOfferRow, 'offerId'> & {
  offerId: unknown;
};

/** A stored offer id as the port answers it: a store id as its hex text. */
function offerIdText(value: unknown): unknown {
  return value instanceof Types.ObjectId ? value.toHexString() : value;
}

/**
 * A read built now and sent when it is awaited, as the model's own aggregate
 * is, whose rows are mapped once they arrive: sent once, however often it is
 * awaited. A read that could not be built has already thrown.
 */
function mappedWhenAwaited<T, R>(
  read: PromiseLike<T>,
  map: (rows: T) => R,
): Promise<R> {
  let mapped: Promise<R> | undefined;
  const answer = () => (mapped ??= Promise.resolve(read.then(map)));
  return {
    then: (onFulfilled, onRejected) => answer().then(onFulfilled, onRejected),
    catch: (onRejected) => answer().catch(onRejected),
    finally: (onFinally) => answer().finally(onFinally),
    [Symbol.toStringTag]: 'Promise',
  } as Promise<R>;
}

/**
 * The catalogue and engagement reads the dashboard sent before #6402 Part
 * 11b. Each returns the model's own aggregate unsent, as the service held it
 * in its insights list (the favourites read maps its rows only once it is
 * awaited): nothing is sent until it is awaited, and a model that throws
 * while building it throws here at once.
 */
@Injectable()
export class MongoDashboardEngagementAdapter extends DashboardEngagementPort {
  constructor(
    @InjectModel(Quest.name) private readonly questModel: Model<Quest>,
    @InjectModel(Deeplink.name)
    private readonly deeplinkModel: Model<Deeplink>,
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    @InjectModel(FavoriteOffer.name)
    private readonly favoriteOfferModel: Model<FavoriteOffer>,
    @InjectModel(Point.name) private readonly pointModel: Model<Point>,
  ) {
    super();
  }

  questCounts(
    now: Date,
    window: DashboardEngagementWindow,
  ): Promise<QuestCounts[]> {
    return this.questModel.aggregate<QuestCounts>(
      buildQuestCountsPipeline(now, window.from, window.to),
    );
  }

  clickInsights(window: DashboardEngagementWindow): Promise<ClickInsights[]> {
    // First-party clicks: one click_date entry per affiliate deeplink
    // click-through. Narrow to deeplinks with an in-window click BEFORE the
    // $unwind so we never explode every historical click of every link, then
    // bucket by Asia/Bangkok calendar day to align with the conversion series.
    return this.deeplinkModel.aggregate<ClickInsights>([
      {
        $match: {
          click_date: {
            $elemMatch: {
              $gte: window.from,
              $lte: window.to,
            },
          },
        },
      },
      {
        $project: {
          click_date: 1,
          offer_id: 1,
          merchant_id: 1,
          source: 1,
          user_id: 1,
        },
      },
      { $unwind: '$click_date' },
      {
        $match: {
          click_date: { $gte: window.from, $lte: window.to },
        },
      },
      {
        $facet: {
          timeSeries: [
            {
              $group: {
                _id: {
                  $dateToString: {
                    format: '%Y-%m-%d',
                    date: '$click_date',
                    timezone: BANGKOK_TIMEZONE,
                  },
                },
                clicks: { $sum: 1 },
              },
            },
            { $sort: { _id: 1 } },
          ],
          summary: [
            {
              $group: {
                _id: null,
                clicks: { $sum: 1 },
                uniqueUsers: { $addToSet: '$user_id' },
                latestClickAt: { $max: '$click_date' },
              },
            },
            {
              $project: {
                _id: 0,
                clicks: 1,
                uniqueUsers: { $size: '$uniqueUsers' },
                latestClickAt: 1,
              },
            },
          ],
          topOffers: [
            {
              $group: {
                _id: {
                  source: {
                    $toLower: { $ifNull: ['$source', 'involve'] },
                  },
                  offerId: '$offer_id',
                  merchantId: '$merchant_id',
                },
                clicks: { $sum: 1 },
              },
            },
            { $sort: { clicks: -1, '_id.offerId': 1 } },
            { $limit: 8 },
            {
              $lookup: {
                from: 'offers',
                let: {
                  source: '$_id.source',
                  offerId: '$_id.offerId',
                },
                pipeline: [
                  {
                    $match: {
                      $expr: {
                        $and: [
                          {
                            $eq: [
                              {
                                $toLower: {
                                  $ifNull: ['$source', 'involve'],
                                },
                              },
                              '$$source',
                            ],
                          },
                          { $eq: ['$offer_id', '$$offerId'] },
                        ],
                      },
                    },
                  },
                  {
                    $project: {
                      _id: 0,
                      offerName: {
                        $ifNull: ['$offer_name_display', '$offer_name'],
                      },
                    },
                  },
                  { $limit: 1 },
                ],
                as: 'offer',
              },
            },
            {
              $project: {
                _id: 1,
                clicks: 1,
                offerName: {
                  $ifNull: [
                    { $arrayElemAt: ['$offer.offerName', 0] },
                    'Unknown offer',
                  ],
                },
              },
            },
          ],
        },
      },
    ]);
  }

  catalogueHealth(): Promise<CatalogueHealth[]> {
    return this.offerModel.aggregate<CatalogueHealth>([
      {
        $facet: {
          health: [
            {
              $group: {
                _id: null,
                total: { $sum: 1 },
                live: {
                  $sum: { $cond: [{ $ne: ['$disabled', true] }, 1, 0] },
                },
                disabled: {
                  $sum: { $cond: [{ $eq: ['$disabled', true] }, 1, 0] },
                },
                missingBanner: {
                  $sum: {
                    $cond: [
                      {
                        $and: [
                          { $ne: ['$disabled', true] },
                          {
                            $eq: [
                              { $strLenCP: { $ifNull: ['$banner', ''] } },
                              0,
                            ],
                          },
                        ],
                      },
                      1,
                      0,
                    ],
                  },
                },
                missingTrackingLink: {
                  $sum: {
                    $cond: [
                      {
                        $and: [
                          { $ne: ['$disabled', true] },
                          {
                            $eq: [
                              {
                                $strLenCP: {
                                  $ifNull: ['$tracking_link', ''],
                                },
                              },
                              0,
                            ],
                          },
                        ],
                      },
                      1,
                      0,
                    ],
                  },
                },
                missingCommission: {
                  $sum: {
                    $cond: [
                      {
                        $and: [
                          { $ne: ['$disabled', true] },
                          {
                            $not: [
                              {
                                $in: [
                                  { $type: '$commission_store' },
                                  ['double', 'int', 'long', 'decimal'],
                                ],
                              },
                            ],
                          },
                        ],
                      },
                      1,
                      0,
                    ],
                  },
                },
                // #1835 numerator and denominator, deliberately adjacent and
                // deliberately sharing one predicate. Reported as a pair so
                // the surface can print "187 of 187" from two measured
                // numbers rather than one number beside a hardcoded total,
                // which is how the same tile would keep claiming 187 after
                // the catalogue grew.
                mintableOffers: {
                  $sum: { $cond: [ACTIVE_OFFER_MATCH_EXPR, 1, 0] },
                },
                missingMerchantDomains: {
                  $sum: {
                    $cond: [
                      {
                        $and: [
                          ACTIVE_OFFER_MATCH_EXPR,
                          UNREVIEWED_MERCHANT_DOMAINS_EXPR,
                        ],
                      },
                      1,
                      0,
                    ],
                  },
                },
              },
            },
          ],
          sources: [
            {
              $group: {
                _id: { $toLower: { $ifNull: ['$source', 'involve'] } },
                total: { $sum: 1 },
                live: {
                  $sum: { $cond: [{ $ne: ['$disabled', true] }, 1, 0] },
                },
              },
            },
            { $sort: { live: -1, _id: 1 } },
          ],
          categories: [
            {
              $group: {
                _id: { $ifNull: ['$categories', 'Uncategorized'] },
                total: { $sum: 1 },
                live: {
                  $sum: { $cond: [{ $ne: ['$disabled', true] }, 1, 0] },
                },
              },
            },
            { $sort: { live: -1, _id: 1 } },
            { $limit: 8 },
          ],
          media: [
            { $match: { disabled: { $ne: true } } },
            {
              $project: {
                _id: 0,
                logo_desktop: 1,
                logo_mobile: 1,
                logo_circle: 1,
                logo: 1,
                banner: 1,
                banner_mobile: 1,
              },
            },
          ],
        },
      },
    ]);
  }

  topFavourites(
    window: DashboardEngagementWindow,
  ): Promise<FavouriteOfferRow[]> {
    const read = this.favoriteOfferModel.aggregate<StoredFavouriteRow>([
      {
        $match: {
          createdAt: { $gte: window.from, $lte: window.to },
        },
      },
      { $group: { _id: '$offer_id', favorites: { $sum: 1 } } },
      { $sort: { favorites: -1, _id: 1 } },
      { $limit: 8 },
      {
        $lookup: {
          from: 'offers',
          localField: '_id',
          foreignField: '_id',
          as: 'offer',
        },
      },
      {
        $project: {
          _id: 0,
          offerId: '$_id',
          favorites: 1,
          offerName: {
            $ifNull: [
              { $arrayElemAt: ['$offer.offer_name_display', 0] },
              {
                $ifNull: [
                  { $arrayElemAt: ['$offer.offer_name', 0] },
                  'Unknown offer',
                ],
              },
            ],
          },
        },
      },
    ]);
    return mappedWhenAwaited(read, (rows) =>
      rows.map((row) => ({ ...row, offerId: offerIdText(row.offerId) })),
    );
  }

  rewardInsights(window: DashboardEngagementWindow): Promise<RewardInsights[]> {
    return this.pointModel.aggregate<RewardInsights>([
      {
        $match: {
          createdAt: { $gte: window.from, $lte: window.to },
        },
      },
      {
        $project: {
          createdAt: 1,
          action: 1,
          point: 1,
          type: 1,
          user_id: 1,
          category: {
            $switch: {
              branches: [
                {
                  // #3100 slice 3: a balance-only purchase credit is still a purchase.
                  case: { $in: ['$action', [...PURCHASE_CREDIT_ACTIONS]] },
                  then: 'purchase',
                },
                {
                  case: {
                    $regexMatch: {
                      input: { $ifNull: ['$action', ''] },
                      regex: '^reward_quest_social:',
                    },
                  },
                  then: 'social',
                },
              ],
              default: 'other',
            },
          },
        },
      },
      {
        $facet: {
          summary: [
            { $match: { type: 'add' } },
            {
              $group: {
                _id: null,
                events: { $sum: 1 },
                pointsIssued: { $sum: numericMongoField('$point') },
                uniqueEarners: { $addToSet: '$user_id' },
              },
            },
            {
              $project: {
                _id: 0,
                events: 1,
                pointsIssued: 1,
                uniqueEarners: { $size: '$uniqueEarners' },
              },
            },
          ],
          byCategory: [
            { $match: { type: 'add' } },
            {
              $group: {
                _id: '$category',
                events: { $sum: 1 },
                pointsIssued: { $sum: numericMongoField('$point') },
              },
            },
            { $sort: { events: -1, _id: 1 } },
          ],
          revoked: [
            { $match: { type: 'remove' } },
            {
              $group: {
                _id: null,
                events: { $sum: 1 },
                points: { $sum: numericMongoField('$point') },
              },
            },
          ],
        },
      },
    ]);
  }
}

/** The provider for `DashboardEngagementPort`, listed by `AdminModule`. */
export const DASHBOARD_ENGAGEMENT_PORT_PROVIDER: Provider = {
  provide: DashboardEngagementPort,
  useFactory: (
    pool?: Pool | null,
    questModel?: Model<Quest>,
    deeplinkModel?: Model<Deeplink>,
    offerModel?: Model<Offer>,
    favoriteOfferModel?: Model<FavoriteOffer>,
    pointModel?: Model<Point>,
  ): DashboardEngagementPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresDashboardEngagementAdapter(pool);
    }
    if (
      !questModel ||
      !deeplinkModel ||
      !offerModel ||
      !favoriteOfferModel ||
      !pointModel
    ) {
      throw new Error(
        'Quest, Deeplink, Offer, FavoriteOffer, and Point Mongoose models are required when DATA_STORE is not postgres',
      );
    }
    return new MongoDashboardEngagementAdapter(
      questModel,
      deeplinkModel,
      offerModel,
      favoriteOfferModel,
      pointModel,
    );
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(Quest.name), optional: true },
    { token: getModelToken(Deeplink.name), optional: true },
    { token: getModelToken(Offer.name), optional: true },
    { token: getModelToken(FavoriteOffer.name), optional: true },
    { token: getModelToken(Point.name), optional: true },
  ],
};
