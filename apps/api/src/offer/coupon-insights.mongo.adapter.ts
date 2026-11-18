import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { type Model, Types } from 'mongoose';

import {
  CouponInsightsPort,
  type CouponActivityKind,
  type CouponInsightsRow,
  type CouponOfferScopeRow,
  type EngagementFact,
  type RecordedAnswer,
  type RedemptionFact,
  type RedemptionPage,
  type RedemptionRow,
} from './coupon-insights.port';
import { plainRows } from './offer-plain-rows';
import { idsNamedBy, joined } from './offer-populate-join';
import { CouponActivity } from './schemas/coupon-activity.schema';
import { Coupon } from './schemas/coupon.schema';
import { Offer } from './schemas/offer.schema';

type Row = Record<string, unknown>;

/** What the insights page reads of a coupon, and of the offer beside it. */
const INSIGHTS_COUPON_FIELDS = 'name code discount quantity_used offer_id';
const INSIGHTS_OFFER_FIELDS =
  'offer_name offer_name_display countries_iso countries';
/** What the country scope reads of a coupon, and of the offer beside it. */
const SCOPE_COUPON_FIELDS = 'offer_id';
const SCOPE_OFFER_FIELDS = 'countries_iso countries';

/** A write the store refused as a duplicate key (code 11000). */
function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 11000
  );
}

/**
 * The update that keeps a coupon's `quantity_used` at least `atLeast` (#5604).
 * `$max` preserves a legacy count that predates `coupon_activities` instead of
 * silently reducing it, and it is what lets a call whose count went stale while
 * another call raised the count leave the higher one in place.
 */
function quantityFloorPipeline(atLeast: number) {
  return [
    {
      $set: {
        quantity_used: {
          $max: [
            // `$max` compares by BSON type and a string sorts above every
            // number, so a count stored as "3" would win forever while the
            // readers parse it as 3. Read it as a number first, as they do; a
            // missing, null or unreadable count is 0.
            {
              $convert: {
                input: '$quantity_used',
                to: 'double',
                onError: 0,
                onNull: 0,
              },
            },
            atLeast,
          ],
        },
      },
    },
  ];
}

/**
 * `CouponInsightsPort` on MongoDB (#6463 Part 14). Each method sends the
 * commands `CouponInsightsService` sent before the move, and nothing else:
 *
 * - `couponExists`: `Coupon.exists({ _id })`;
 * - the two coupon reads: a LEAN `findById(id).select(fields)`, then, only when
 *   the coupon names an offer, one lean `find({ _id: { $in } }).select(fields)`.
 *   This is what `findById().select().populate('offer_id', fields).lean()` sent.
 *   The lean parent hands populate the stored value as it is, so `idsNamedBy`
 *   and `joined` follow populate's rules for a value read without a cast (a
 *   stored `null` adds `null`, text for an id is sent as text, an id and the
 *   same id as text are two entries, an array adds its elements). The one
 *   family that joins differently, a stored array whose first element is an
 *   array or an object holding an `_id`, is named in `offer-populate-join.ts`
 *   and measured by `coupon-insights.populate-fuzz.mongo.spec.ts`;
 * - `recordEngagementOnce` and `recordRedemptionOnce`: ONE `CouponActivity.
 *   updateOne({ dedupe_key }, { $setOnInsert }, { upsert: true })` each, as the
 *   service had two, with the fields in the order it wrote them. A refusal with the code 11000, and
 *   only that code as a number, answers `{ recorded: false }`; every other
 *   error is rethrown;
 * - `countActivities`: `countDocuments({ coupon_id, event_type })`;
 * - `listRedemptions`: a lean `find({ coupon_id, event_type })` sorted
 *   `{ occurred_at: -1, _id: -1 }`, then `skip` and `limit`, with no projection;
 * - `raiseQuantityUsed`: `Coupon.updateOne({ _id }, <pipeline>, { updatePipeline:
 *   true })`, the one write that sends an aggregation pipeline.
 *
 * An id is built here with `new Types.ObjectId`, before any command, so an id
 * that is not an id throws and sends nothing. A store error is rethrown, and
 * rows leave through `plainRows`: ids are hex strings.
 */
@Injectable()
export class MongoCouponInsightsAdapter extends CouponInsightsPort {
  constructor(
    @InjectModel(Coupon.name) private readonly couponModel: Model<Coupon>,
    @InjectModel(CouponActivity.name)
    private readonly activityModel: Model<CouponActivity>,
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
  ) {
    super();
  }

  async couponExists(couponId: string): Promise<boolean> {
    const found = await this.couponModel.exists({
      _id: new Types.ObjectId(couponId),
    });
    return Boolean(found);
  }

  async findCouponOfferScope(
    couponId: string,
  ): Promise<CouponOfferScopeRow | null> {
    return (await this.couponWithOffer(
      couponId,
      SCOPE_COUPON_FIELDS,
      SCOPE_OFFER_FIELDS,
    )) as CouponOfferScopeRow | null;
  }

  async findCouponForInsights(
    couponId: string,
  ): Promise<CouponInsightsRow | null> {
    return (await this.couponWithOffer(
      couponId,
      INSIGHTS_COUPON_FIELDS,
      INSIGHTS_OFFER_FIELDS,
    )) as CouponInsightsRow | null;
  }

  async recordEngagementOnce(fact: EngagementFact): Promise<RecordedAnswer> {
    try {
      const result = await this.activityModel.updateOne(
        { dedupe_key: fact.dedupeKey },
        {
          $setOnInsert: {
            coupon_id: new Types.ObjectId(fact.couponId),
            dedupe_key: fact.dedupeKey,
            event_type: fact.eventType,
            occurred_at: fact.occurredAt,
          },
        },
        { upsert: true },
      );
      return { recorded: result.upsertedCount === 1 };
    } catch (error) {
      if (isDuplicateKeyError(error)) return { recorded: false };
      throw error;
    }
  }

  async recordRedemptionOnce(fact: RedemptionFact): Promise<RecordedAnswer> {
    try {
      const result = await this.activityModel.updateOne(
        { dedupe_key: fact.dedupeKey },
        {
          $setOnInsert: {
            coupon_id: new Types.ObjectId(fact.couponId),
            dedupe_key: fact.dedupeKey,
            event_type: 'redemption',
            occurred_at: fact.occurredAt,
            reference_id: fact.referenceId,
            recorded_by_admin_email: fact.recordedByAdminEmail,
            recorded_by_admin_id: fact.recordedByAdminId,
            user_email: fact.userEmail,
            user_id: fact.userId,
          },
        },
        { upsert: true },
      );
      return { recorded: result.upsertedCount === 1 };
    } catch (error) {
      if (isDuplicateKeyError(error)) return { recorded: false };
      throw error;
    }
  }

  async countActivities(
    couponId: string,
    kind: CouponActivityKind,
  ): Promise<number> {
    return this.activityModel.countDocuments({
      coupon_id: new Types.ObjectId(couponId),
      event_type: kind,
    } as never);
  }

  async listRedemptions(
    couponId: string,
    page: RedemptionPage,
  ): Promise<RedemptionRow[]> {
    const rows = await this.activityModel
      .find({
        coupon_id: new Types.ObjectId(couponId),
        event_type: 'redemption',
      } as never)
      .sort({ occurred_at: -1, _id: -1 })
      .skip(page.skip)
      .limit(page.limit)
      .lean();
    return plainRows(rows) as RedemptionRow[];
  }

  async raiseQuantityUsed(couponId: string, atLeast: number): Promise<void> {
    await this.couponModel.updateOne(
      { _id: new Types.ObjectId(couponId) },
      quantityFloorPipeline(atLeast) as never,
      // Mongoose 9 refuses an array update unless updatePipeline is set (#5604).
      { updatePipeline: true },
    );
  }

  /**
   * The coupon (lean, `couponFields`) with its offer (lean, `offerFields`) in
   * `offer_id`, the way `populate` joined it: the offer goes where the id was,
   * so each key keeps its place. A coupon that stores no id stays without one,
   * and a stored null stays null. The offer is not read when no id is named.
   */
  private async couponWithOffer(
    couponId: string,
    couponFields: string,
    offerFields: string,
  ): Promise<Row | null> {
    const coupon = (await this.couponModel
      .findById(new Types.ObjectId(couponId))
      .select(couponFields)
      .lean()) as unknown as Row | null;
    if (!coupon) return null;

    const ids = idsNamedBy([coupon], 'offer_id');
    const offers =
      ids.length === 0
        ? []
        : ((await this.offerModel
            .find({ _id: { $in: ids } } as never)
            .select(offerFields)
            .lean()) as unknown as Row[]);
    const offerById = new Map(
      offers.map((offer) => [String(offer._id), offer] as const),
    );
    return plainRows([
      { ...coupon, ...joined('offer_id', coupon.offer_id, offerById) },
    ])[0];
  }
}

/** The coupon insights port, on MongoDB, for OfferModule's providers. */
export const COUPON_INSIGHTS_PORT_PROVIDER: Provider = {
  provide: CouponInsightsPort,
  useClass: MongoCouponInsightsAdapter,
};
