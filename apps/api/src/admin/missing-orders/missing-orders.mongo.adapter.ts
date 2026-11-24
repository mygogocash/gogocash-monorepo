import { Injectable, Optional, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { mongoCaseInsensitiveRegex, mongoFilter } from 'src/common/mongo-query';
import { mongoSessionOf } from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { GototrackActivationEvent } from 'src/gototrack/schemas/gototrack-activation-event.schema';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import { missingOrderNoAnswerFilter } from 'src/offer/missing-order-claim-window';
import {
  TRACKED_ORDER_PROJECTION,
  trackedOrderFilter,
} from 'src/offer/missing-order-tracked-order';
import { MissionOrder } from 'src/offer/schemas/missing-order.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import {
  TRACKING_TAP_MEMBER_OFFER_TIME_INDEX,
  TRACKING_TAP_RESULT_TIME_INDEX,
  TrackingTap,
} from 'src/tracking-tap/schemas/tracking-tap.schema';
import { User } from 'src/user/schemas/user.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';

import {
  mergeMarketScope,
  type AdminCountrySet,
} from '../scope/admin-geo-scope';
import {
  MissingOrdersPort,
  type MissingOrderActivationRow,
  type MissingOrderCashbackOfferKey,
  type MissingOrderCashbackOfferRow,
  type MissingOrderClaimCriteria,
  type MissingOrderClaimOrder,
  type MissingOrderClaimRow,
  type MissingOrderConversionRow,
  type MissingOrderFailedTapRow,
  type MissingOrderFeeRateRow,
  type MissingOrderLinkTapRow,
  type MissingOrderMemberMarketRow,
  type MissingOrderNote,
  type MissingOrderOfferNameRow,
  type MissingOrderOpenClaimRow,
  type MissingOrderPartnerRecordFields,
  type MissingOrderResolutionRow,
  type MissingOrderStatusCount,
  type MissingOrderSubmission,
  type MissingOrderTapLogRow,
  type MissingOrderTraceOfferRow,
  type MissingOrderWindow,
} from './missing-orders.port';

/** The conversion fields the claim's settlement reads (moved from the service). */
const SETTLEMENT_PROJECTION = [
  TRACKED_ORDER_PROJECTION,
  'payout',
  'currency',
  'terms_fee_percent',
  'terms_max_cap',
  // #3106: the cashback locked at Confirmed (`lockedCashbackOf`).
  'locked_cashback',
  'createdAt',
  'updatedAt',
  'lifecycle_occurred_at',
  'flagged',
  'ingest_fx_pending',
  'quest_synthetic_reward',
  'catalog_max_cap',
  'catalog_offer_source',
  'catalog_offer_id',
  'attribution_source',
  'upsize_window_matched',
  'upsize_max_cap_snapshot',
  'source',
  // #3107 D3: the facts `isConfirmedConversion` reads. Without them the claim
  // view would wait on a paid order and release an order that waits for payment.
  'partner_status',
  'partner_paid_at',
  'partner_approved_at',
  // #3107 D3-B: an open take-back keeps the order counted, as the gate does.
  'partner_reversal_open_at',
  'raw.status',
  'raw.conversion_status',
  'raw.partner_payment_status',
].join(' ');

/** The programme fields the claim trace reads (moved from the tracer). */
const TRACE_OFFER_FIELDS =
  '_id offer_id source offer_name offer_name_display provider_offer_id affiliate_network_id brand_id tracking_period_mode tracking_mode tracking_days validation_terms';

/** The claim fields the partner-record sync reads (moved from the sync). */
const OPEN_CLAIM_FIELDS =
  '_id user_id order_id orderId status partner_record_status partner_record_conversion_ids partner_record_linked_at';

/**
 * How long a tap-log read may take (moved from the tracer): a slow
 * `tracking_taps` fails the read instead of holding up the claim list.
 */
const TAP_READ_MAX_TIME_MS = 2_000;

/**
 * The error of a method whose model this adapter was built without: it names
 * the model and is thrown, never answered as an empty result. Each method
 * checks its own model and then calls `this.<model>` directly, so the
 * call-site scan still sees the call on an injected model.
 */
function missingModel(name: string): Error {
  return new Error(
    `MongoMissingOrdersAdapter was built without the ${name} model`,
  );
}

/** The stats reads' member clause: none for every claim, else the members' ids. */
function memberMatch(
  memberIds: readonly string[] | null,
): Record<string, unknown> {
  return memberIds === null
    ? {}
    : { user_id: { $in: memberIds.map((id) => new Types.ObjectId(id)) } };
}

/**
 * The list's filter, built in the order the service built it before the move
 * (#6402 Part 33): member, programme, network, status, the no-answer frame,
 * the search, the filing dates.
 */
function claimFilter(
  criteria: MissingOrderClaimCriteria,
): Record<string, unknown> {
  const filter: Record<string, unknown> = {};
  if (criteria.member !== undefined) {
    filter.user_id = new Types.ObjectId(criteria.member);
  } else if (criteria.memberIds) {
    filter.user_id = {
      $in: criteria.memberIds.map((id) => new Types.ObjectId(id)),
    };
  }
  if (criteria.offerId !== undefined) {
    filter.offer_id = new Types.ObjectId(criteria.offerId);
  }
  if (criteria.partner !== undefined) {
    filter['offer_snapshot.source'] = criteria.partner;
  }
  if (criteria.statuses) {
    filter.status =
      criteria.statuses.length === 1
        ? criteria.statuses[0]
        : { $in: [...criteria.statuses] };
  }
  if (criteria.unansweredAsOf) {
    const noAnswer = missingOrderNoAnswerFilter(criteria.unansweredAsOf);
    filter.partner_submitted_at = noAnswer.partner_submitted_at;
    filter.partner_record_status = noAnswer.partner_record_status;
  }
  if (criteria.search) {
    const pattern = mongoCaseInsensitiveRegex(criteria.search.text);
    const matches: Record<string, unknown>[] = [
      { order_id: pattern },
      { 'customer_snapshot.name': pattern },
      { 'customer_snapshot.email': pattern },
      { 'offer_snapshot.name': pattern },
    ];
    // A member id is not a name. Match it exactly so "Ann" cannot.
    if (criteria.search.memberId !== undefined) {
      matches.push({ user_id: new Types.ObjectId(criteria.search.memberId) });
    }
    filter.$or = matches;
  }
  if (criteria.filedFrom || criteria.filedTo) {
    const filedAt: Record<string, Date> = {};
    if (criteria.filedFrom) filedAt.$gte = criteria.filedFrom;
    if (criteria.filedTo) filedAt.$lte = criteria.filedTo;
    filter.createdAt = filedAt;
  }
  return filter;
}

/**
 * #6402 Parts 33 and 34: the only file that holds the models
 * `MissingOrdersService`, `MissingOrderPartnerTracer` and
 * `MissingOrderPartnerRecordSync` read and write. Each method sends exactly
 * the query its caller sent before the move: the same filter in the same key
 * order, projection, sort, limit, options, lean read and `exec()`, and inside
 * a run the same session.
 *
 * The User, Conversion and FeeRate models are optional, as they were on the
 * service: built without one (a module that does not register it, as some
 * specs build the service), the adapter answers as the service did without
 * it: no member, no conversions kept (`keepsConversions()` is false) and no
 * fee rate. The Deeplink, activation-event and tracking-tap models are
 * optional only so that older positional constructions still compile: the
 * tracer injected all three as required, so a method that needs one rejects
 * naming it (as does `findPartnerRecordConversions` for the Conversion
 * model, which the sync injected as required). `AdminModule` registers all
 * eight.
 */
@Injectable()
export class MongoMissingOrdersAdapter extends MissingOrdersPort {
  constructor(
    @InjectModel(MissionOrder.name)
    private readonly missingOrderModel: Model<MissionOrder>,
    @InjectModel(Offer.name)
    private readonly offerModel: Model<Offer>,
    @Optional()
    @InjectModel(User.name)
    private readonly userModel?: Model<User>,
    @Optional()
    @InjectModel(Conversion.name)
    private readonly conversionModel?: Model<Conversion>,
    @Optional()
    @InjectModel(FeeRate.name)
    private readonly feeRateModel?: Model<FeeRate>,
    @Optional()
    @InjectModel(Deeplink.name)
    private readonly deeplinkModel?: Model<Deeplink>,
    @Optional()
    @InjectModel(GototrackActivationEvent.name)
    private readonly activationModel?: Model<GototrackActivationEvent>,
    @Optional()
    @InjectModel(TrackingTap.name)
    private readonly trackingTapModel?: Model<TrackingTap>,
  ) {
    super();
  }

  async findClaim(id: string): Promise<MissingOrderClaimRow | null> {
    return (await this.missingOrderModel
      .findById(new Types.ObjectId(id))
      .lean()
      .exec()) as unknown as MissingOrderClaimRow | null;
  }

  async countClaims(criteria: MissingOrderClaimCriteria): Promise<number> {
    return this.missingOrderModel
      .countDocuments(mongoFilter(claimFilter(criteria)))
      .exec();
  }

  async listClaimsPage(
    criteria: MissingOrderClaimCriteria,
    order: MissingOrderClaimOrder,
    page: Readonly<{ skip: number; limit: number }>,
  ): Promise<MissingOrderClaimRow[]> {
    return (await this.missingOrderModel
      .find(mongoFilter(claimFilter(criteria)))
      .sort(
        order === 'longest-unanswered'
          ? { partner_submitted_at: 1, _id: 1 }
          : { createdAt: -1 },
      )
      .skip(page.skip)
      .limit(page.limit)
      .lean()
      .exec()) as unknown as MissingOrderClaimRow[];
  }

  async listNewestClaims(
    criteria: MissingOrderClaimCriteria,
    limit: number,
  ): Promise<MissingOrderClaimRow[]> {
    return (await this.missingOrderModel
      .find(mongoFilter(claimFilter(criteria)))
      .sort({ createdAt: -1 })
      .limit(limit)
      .lean()
      .exec()) as unknown as MissingOrderClaimRow[];
  }

  // Not async: the aggregation is answered as it is, a thenable that starts
  // when the stats' Promise.all awaits it, so the five stats reads keep the
  // order they went out in before the move (the three counts first).
  countClaimsByStatus(
    memberIds: readonly string[] | null,
  ): PromiseLike<MissingOrderStatusCount[]> {
    const userMatch = memberMatch(memberIds);
    return this.missingOrderModel.aggregate<MissingOrderStatusCount>([
      ...(Object.keys(userMatch).length ? [{ $match: userMatch }] : []),
      {
        $group: {
          _id: '$status',
          count: { $sum: 1 },
          oldestCreatedAt: { $min: '$createdAt' },
        },
      },
    ]);
  }

  // Not async, for the same reason as countClaimsByStatus.
  averageResolutionHours(
    memberIds: readonly string[] | null,
  ): PromiseLike<MissingOrderResolutionRow[]> {
    const userMatch = memberMatch(memberIds);
    return this.missingOrderModel.aggregate<MissingOrderResolutionRow>([
      { $match: { ...userMatch, resolved_at: { $ne: null } } },
      {
        $project: {
          resolutionHours: {
            $divide: [
              { $subtract: ['$resolved_at', '$createdAt'] },
              1000 * 60 * 60,
            ],
          },
        },
      },
      {
        $group: {
          _id: null,
          avgHours: { $avg: '$resolutionHours' },
        },
      },
    ]);
  }

  async countResolvedSince(
    memberIds: readonly string[] | null,
    status: 'approved' | 'rejected',
    since: Date,
  ): Promise<number> {
    return this.missingOrderModel
      .countDocuments({
        ...memberMatch(memberIds),
        status,
        resolved_at: { $gte: since },
      })
      .exec();
  }

  async countUnanswered(
    memberIds: readonly string[] | null,
    now: Date,
  ): Promise<number> {
    // #3115 (D27): the same claims the list's no_answer frame shows.
    const noAnswerFilter: Record<string, any> = {
      ...memberMatch(memberIds),
      ...missingOrderNoAnswerFilter(now),
    };
    return this.missingOrderModel
      .countDocuments(mongoFilter(noAnswerFilter))
      .exec();
  }

  async markSubmitted(
    id: string,
    submission: MissingOrderSubmission,
    tx: TransactionToken,
  ): Promise<MissingOrderClaimRow | null> {
    return (await this.missingOrderModel
      .findOneAndUpdate(
        { _id: new Types.ObjectId(id), status: 'pending' },
        {
          $set: {
            status: 'under_review',
            partner_submitted_at: submission.at,
            partner_submitted_by: submission.by,
            partner_submitted_by_name: submission.byName,
            partner_submitted_to: submission.to,
          },
        },
        { returnDocument: 'after', session: mongoSessionOf(tx) },
      )
      .lean()
      .exec()) as unknown as MissingOrderClaimRow | null;
  }

  async appendNote(
    id: string,
    note: MissingOrderNote,
    tx: TransactionToken,
  ): Promise<MissingOrderClaimRow | null> {
    return (await this.missingOrderModel
      .findByIdAndUpdate(
        new Types.ObjectId(id),
        {
          $push: {
            notes: {
              admin_id: note.adminId,
              admin_name: note.adminName,
              text: note.text,
              created_at: note.at,
            },
          },
        },
        { returnDocument: 'after', session: mongoSessionOf(tx) },
      )
      .lean()
      .exec()) as unknown as MissingOrderClaimRow | null;
  }

  async findMemberMarket(
    memberId: unknown,
  ): Promise<MissingOrderMemberMarketRow | null> {
    if (!this.userModel) return null;
    // The id exactly as the claim holds it: the schema casts it as it did
    // before the move (an ObjectId, its text, or an object with an _id).
    return (await this.userModel
      .findById(memberId)
      .select('market')
      .lean()
      .exec()) as MissingOrderMemberMarketRow | null;
  }

  async memberInScope(
    memberId: string,
    countrySet: AdminCountrySet,
  ): Promise<boolean> {
    if (!this.userModel) return false;
    const member = await this.userModel
      .findOne(
        mergeMarketScope({ _id: new Types.ObjectId(memberId) }, countrySet),
      )
      .select('_id')
      .lean()
      .exec();
    return Boolean(member);
  }

  async listMemberIdsInScope(countrySet: AdminCountrySet): Promise<string[]> {
    if (!this.userModel) return [];
    const users = await this.userModel
      .find(mergeMarketScope({}, countrySet))
      .select('_id')
      .lean()
      .exec();
    return users.map((user) => String(user._id));
  }

  async findOfferNames(
    offerIds: readonly string[],
  ): Promise<MissingOrderOfferNameRow[]> {
    return (await this.offerModel
      .find({
        _id: { $in: offerIds.map((id) => new Types.ObjectId(id)) },
      })
      .select('offer_name offer_name_display')
      .lean()
      .exec()) as unknown as MissingOrderOfferNameRow[];
  }

  async findCashbackOffers(
    keys: readonly MissingOrderCashbackOfferKey[],
  ): Promise<MissingOrderCashbackOfferRow[]> {
    return (await this.offerModel
      .find({
        $or: keys.map((key) => ({
          source: key.source,
          offer_id: key.offer_id,
        })),
      } as Record<string, unknown>)
      .select(
        'source offer_id max_cap upsize_max_cap upsize_start_date upsize_end_date upsize_start_time upsize_end_time',
      )
      .lean()
      .exec()) as unknown as MissingOrderCashbackOfferRow[];
  }

  keepsConversions(): boolean {
    return Boolean(this.conversionModel);
  }

  async findTrackedConversions(
    memberId: string,
    orderNumber: string,
    limit: number,
  ): Promise<MissingOrderConversionRow[]> {
    if (!this.conversionModel) return [];
    return (await this.conversionModel
      .find(
        trackedOrderFilter(new Types.ObjectId(memberId), orderNumber) as never,
      )
      .select(SETTLEMENT_PROJECTION)
      .sort({ datetime_conversion: -1 })
      .limit(limit)
      .lean()
      .exec()) as unknown as MissingOrderConversionRow[];
  }

  async findLiveFee(): Promise<MissingOrderFeeRateRow | null> {
    if (!this.feeRateModel) return null;
    return (await this.feeRateModel
      .findOne()
      .select('system max_cap')
      .lean()
      .exec()) as MissingOrderFeeRateRow | null;
  }

  // ---- the partner tracer's reads (#6402 Part 34) ---------------------------
  //
  // Each method sends the query the tracer sent before the move, and starts it
  // before it awaits anything: the tracer's four concurrent reads keep the
  // order they went out in. A method whose model was not given rejects naming
  // it, never answers empty: the tracer injected all four models as required,
  // so a missing one stopped the boot.

  async findOfferForTrace(
    offerId: unknown,
  ): Promise<MissingOrderTraceOfferRow | null> {
    // The id exactly as the claim holds it, read as the schema casts it.
    return (await this.offerModel
      .findById(offerId)
      .select(TRACE_OFFER_FIELDS)
      .lean()
      .exec()) as unknown as MissingOrderTraceOfferRow | null;
  }

  async findMemberLinkTaps(
    memberId: string,
    window: MissingOrderWindow,
  ): Promise<MissingOrderLinkTapRow[]> {
    if (!this.deeplinkModel) throw missingModel(Deeplink.name);
    return (await this.deeplinkModel
      .find({
        user_id: new Types.ObjectId(memberId),
        $or: [
          {
            click_date: { $elemMatch: { $gte: window.from, $lt: window.to } },
          },
          { createdAt: { $gte: window.from, $lt: window.to } },
        ],
      })
      .select('source offer_id click_date createdAt')
      .lean()
      .exec()) as unknown as MissingOrderLinkTapRow[];
  }

  async findMemberActivations(
    memberId: string,
    window: MissingOrderWindow,
  ): Promise<MissingOrderActivationRow[]> {
    if (!this.activationModel) {
      throw missingModel(GototrackActivationEvent.name);
    }
    // The receipt keeps its member as text, so the member crosses as text.
    return (await this.activationModel
      .find({
        user_id: memberId,
        createdAt: { $gte: window.from, $lt: window.to },
      })
      .select('offer_id catalog_offer_id catalog_offer_source createdAt')
      .lean()
      .exec()) as unknown as MissingOrderActivationRow[];
  }

  async findOffersByProviderIds(
    offerIds: readonly number[],
  ): Promise<MissingOrderTraceOfferRow[]> {
    return (await this.offerModel
      .find({ offer_id: { $in: [...new Set(offerIds)] } })
      .select(TRACE_OFFER_FIELDS)
      .lean()
      .exec()) as unknown as MissingOrderTraceOfferRow[];
  }

  async findMemberFailedTaps(
    memberId: string,
    window: MissingOrderWindow,
    limit: number,
  ): Promise<MissingOrderFailedTapRow[]> {
    if (!this.trackingTapModel) throw missingModel(TrackingTap.name);
    return (await this.trackingTapModel
      .find({
        user_id: new Types.ObjectId(memberId),
        result: 'failure',
        occurred_at: { $gte: window.from, $lt: window.to },
      })
      .select('partner offer_id failure_code occurred_at')
      .sort({ occurred_at: -1 })
      .limit(limit)
      .maxTimeMS(TAP_READ_MAX_TIME_MS)
      .hint(TRACKING_TAP_MEMBER_OFFER_TIME_INDEX)
      .lean()
      .exec()) as unknown as MissingOrderFailedTapRow[];
  }

  async findOldestTap(): Promise<MissingOrderTapLogRow | null> {
    if (!this.trackingTapModel) throw missingModel(TrackingTap.name);
    return (await this.trackingTapModel
      .findOne({ result: { $in: ['success', 'failure'] } })
      .sort({ occurred_at: 1 })
      .select('occurred_at')
      .maxTimeMS(TAP_READ_MAX_TIME_MS)
      .hint(TRACKING_TAP_RESULT_TIME_INDEX)
      .lean()
      .exec()) as unknown as MissingOrderTapLogRow | null;
  }

  // ---- the partner-record sync (#6402 Part 34) ------------------------------

  async listOpenClaims(
    statuses: readonly string[],
    limit: number,
  ): Promise<MissingOrderOpenClaimRow[]> {
    return (
      (await this.missingOrderModel
        // Legacy `investigating` is outside the schema enum, hence the cast.
        .find({ status: { $in: [...statuses] } } as never)
        .select(OPEN_CLAIM_FIELDS)
        .sort({ createdAt: 1 })
        .limit(limit)
        .lean()
        .exec()) as unknown as MissingOrderOpenClaimRow[]
    );
  }

  async applyPartnerRecord(
    claimId: string,
    expectedStatus: string,
    fields: MissingOrderPartnerRecordFields,
  ): Promise<boolean> {
    const write = await this.missingOrderModel
      .updateOne(
        { _id: new Types.ObjectId(claimId), status: expectedStatus } as never,
        { $set: fields },
      )
      .exec();
    return write.matchedCount !== 0;
  }

  async findPartnerRecordConversions(
    memberId: string,
    orderNumber: string,
    limit: number,
  ): Promise<MissingOrderConversionRow[]> {
    if (!this.conversionModel) throw missingModel(Conversion.name);
    return (
      (await this.conversionModel
        .find(
          trackedOrderFilter(
            new Types.ObjectId(memberId),
            orderNumber,
          ) as never,
        )
        // The rejected line's sorted reason travels to the claim (owner, 13 Nov 2026).
        .select(`${TRACKED_ORDER_PROJECTION} rejection_reason_type`)
        .sort({ datetime_conversion: -1 })
        .limit(limit)
        .lean()
        .exec()) as unknown as MissingOrderConversionRow[]
    );
  }
}

export const MISSING_ORDERS_PORT_PROVIDER: Provider = {
  provide: MissingOrdersPort,
  useClass: MongoMissingOrdersAdapter,
};
