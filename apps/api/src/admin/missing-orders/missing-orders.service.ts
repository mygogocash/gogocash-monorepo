import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { ClientSession, Model, Types } from 'mongoose';
import {
  requireObjectId,
  mongoCaseInsensitiveRegex,
  mongoFilter,
  requireOneOf,
  trustMongoOperators,
} from 'src/common/mongo-query';
import type { MissingOrderTrackedConversion } from '@gogocash/contracts';
import { canonicalConversionStatus } from 'src/common/conversion-status';
import {
  isPartnerPaid,
  settleConversions,
  type CashbackOffer,
  type SettlementPricing,
} from './missing-order-partner-settlement';
import {
  TRACKED_ORDER_PROJECTION,
  normalizeClaimOrderNumber,
  trackedOrderFilter,
  trackedOrderIdentity,
} from 'src/offer/missing-order-tracked-order';
import { missingOrderNoAnswerFilter } from 'src/offer/missing-order-claim-window';
import {
  MISSION_ORDER_STATUSES,
  MissionOrder,
  type MissionOrderStatus,
} from 'src/offer/schemas/missing-order.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { User } from 'src/user/schemas/user.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';
import { resolveMaxCapEnforceFrom } from 'src/withdraw/withdraw-conversion-cap';
import { upsizeMaxCapEnforceFromEnv } from 'src/withdraw/upsize-max-cap';
import {
  ADMIN_GEO_OUT_OF_SCOPE,
  HQ_ACCESS,
  assertInScope,
  isEmptyCountryAssignment,
  isHqCountrySet,
  mergeMarketScope,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import {
  AdminActivityService,
  type AppendActivityInput,
} from '../activity/admin-activity.service';
import {
  toMissingOrderClaim,
  type MissingOrderClaimDto,
} from './dto/missing-order.response.dto';
import { normalizeMissionOrderStatus } from './missing-order-status';
import { MissingOrderPartnerTracer } from './missing-order-partner-tracer.service';

/** Rows the narrowing read may return before the identity keeps the order's own. */
const TRACKED_CONVERSIONS_READ_LIMIT = 20;
/** Enough to show admin every order line of one order. */
const TRACKED_CONVERSIONS_LIMIT = 10;
/**
 * #3502 — approved claims read to split Paid from Approved. Claim volume is
 * small; past this the counts say they are incomplete instead of scanning
 * the collection.
 */
const PARTNER_PAID_SCAN_CAP = 200;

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

/** Networks stored on `offer_snapshot.source`. */
const CLAIM_PARTNERS = [
  'involve',
  'optimise',
  'manual',
  'accesstrade',
  'impact',
] as const;

const CLAIM_STAGES = [
  'to_send',
  'submitted',
  'approved',
  'paid',
  'rejected',
  // #3115 (D27): sent to the partner 30 or more days ago, no partner record yet.
  'no_answer',
] as const;

type ClaimStage = (typeof CLAIM_STAGES)[number];

const STAGE_STORED_STATUS = {
  to_send: 'pending',
  submitted: 'under_review',
  approved: 'approved',
  paid: 'approved',
  rejected: 'rejected',
  no_answer: 'under_review',
} as const satisfies Record<ClaimStage, MissionOrderStatus>;

@Injectable()
export class MissingOrdersService {
  constructor(
    @InjectModel(MissionOrder.name)
    private readonly missingOrderModel: Model<MissionOrder>,
    @InjectModel(Offer.name)
    private readonly offerModel: Model<Offer>,
    @Optional()
    @InjectModel(User.name)
    private readonly userModel?: Model<User>,
    @Optional()
    private readonly partnerTracer?: MissingOrderPartnerTracer,
    @Optional()
    @InjectModel(Conversion.name)
    private readonly conversionModel?: Model<Conversion>,
    // Optional only because the parameters before it are. Every write that
    // must be recorded refuses without it (#3503), so a wiring gap fails
    // closed instead of writing an unrecorded hand-off.
    @Optional()
    private readonly adminActivity?: AdminActivityService,
    @Optional()
    @InjectModel(FeeRate.name)
    private readonly feeRateModel?: Model<FeeRate>,
  ) {}

  /**
   * #3503 — run a claim write and its admin activity row in one transaction,
   * so a hand-off is never saved without its record, or the record without
   * the hand-off. Refuses before any write when there is nowhere to record.
   */
  private async writeWithActivity<T>(
    write: (session: ClientSession) => Promise<T>,
    activity: AppendActivityInput,
  ): Promise<T> {
    const recorder = this.adminActivity;
    if (!recorder) {
      throw new ServiceUnavailableException(
        'Admin activity is unavailable, so this change cannot be recorded. Nothing was saved.',
      );
    }
    const session = await this.missingOrderModel.db.startSession();
    try {
      let result!: T;
      await session.withTransaction(async () => {
        result = await write(session);
        await recorder.appendRequired(activity, session);
      });
      return result;
    } finally {
      await session.endSession();
    }
  }

  /** The claimant's market, or null when it is not known. */
  private async claimMarket(userId: unknown): Promise<string | null> {
    if (!this.userModel || !userId) return null;
    const user = await this.userModel
      .findById(userId)
      .select('market')
      .lean()
      .exec();
    const market = (user as { market?: unknown } | null)?.market;
    return typeof market === 'string' && market.trim() ? market : null;
  }

  /** Whether a country admin's markets include this member (HQ: always). */
  private async memberInScope(
    memberId: Types.ObjectId,
    access: AdminGeoAccess,
  ): Promise<boolean> {
    if (isHqCountrySet(access.countrySet)) return true;
    // No markets assigned sees no member, never every member.
    if (isEmptyCountryAssignment(access.countrySet) || !this.userModel) {
      return false;
    }
    const member = await this.userModel
      .findOne(mergeMarketScope({ _id: memberId }, access.countrySet))
      .select('_id')
      .lean()
      .exec();
    return Boolean(member);
  }

  private async userIdsInScope(
    access: AdminGeoAccess,
  ): Promise<Types.ObjectId[] | null> {
    if (isHqCountrySet(access.countrySet)) return null;
    if (!this.userModel) return [];
    const users = await this.userModel
      .find(mergeMarketScope({}, access.countrySet))
      .select('_id')
      .lean()
      .exec();
    return users.map((user) => user._id as Types.ObjectId);
  }

  /**
   * Refuses a claim outside a country admin's markets. Returns the claimant's
   * market when it had to read it (country admin), null for HQ, which reads
   * nothing.
   */
  private async assertClaimInScope(
    userId: unknown,
    access: AdminGeoAccess,
  ): Promise<string | null> {
    if (isHqCountrySet(access.countrySet)) return null;
    if (!this.userModel || !userId) {
      throw new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE);
    }
    const market = await this.claimMarket(userId);
    if (!market) {
      throw new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE);
    }
    assertInScope([market], access.countrySet);
    return market;
  }

  /** The scope check, plus the claimant's market for the activity row. */
  private async claimMarketInScope(
    userId: unknown,
    access: AdminGeoAccess,
  ): Promise<string | null> {
    return (
      (await this.assertClaimInScope(userId, access)) ??
      (await this.claimMarket(userId))
    );
  }

  private emptyStats() {
    return {
      byStatus: {} as Record<string, number>,
      totalOpen: 0,
      pendingReview: 0,
      approvedWeek: 0,
      rejectedWeek: 0,
      avgResolutionHours: null as number | null,
      oldestPendingAt: null as string | null,
      byStage: {
        toSend: 0,
        submitted: 0,
        approved: 0,
        paid: 0,
        rejected: 0,
        noAnswer: 0,
      },
      stageCountCapped: false,
    };
  }

  /**
   * #474 — when `offer_snapshot.name` is blank (legacy/migrated rows), fill
   * `merchantName` from the live offer display name.
   */
  private async enrichMerchantNames(
    claims: MissingOrderClaimDto[],
  ): Promise<MissingOrderClaimDto[]> {
    const missingIds = [
      ...new Set(
        claims
          .filter((claim) => !claim.merchantName.trim() && claim.merchantId)
          .map((claim) => claim.merchantId)
          .filter((id) => Types.ObjectId.isValid(id)),
      ),
    ];
    if (missingIds.length === 0) return claims;

    const offers = await this.offerModel
      .find({
        _id: mongoose.trusted({
          $in: missingIds.map((id) => new Types.ObjectId(id)),
        }),
      })
      .select('offer_name offer_name_display')
      .lean()
      .exec();
    const nameById = new Map(
      offers.map((offer) => {
        const row = offer as {
          _id?: unknown;
          offer_name?: string;
          offer_name_display?: string;
        };
        const name =
          row.offer_name_display?.trim() || row.offer_name?.trim() || '';
        return [String(row._id), name] as const;
      }),
    );

    return claims.map((claim) => {
      if (claim.merchantName.trim()) return claim;
      const live = nameById.get(claim.merchantId);
      return live ? { ...claim, merchantName: live } : claim;
    });
  }

  async getStats(access: AdminGeoAccess = HQ_ACCESS) {
    const userIds = await this.userIdsInScope(access);
    if (userIds && userIds.length === 0) {
      return this.emptyStats();
    }
    const userMatch =
      userIds === null ? {} : { user_id: mongoose.trusted({ $in: userIds }) };
    const oneWeekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    // #3115 (D27): the same claims the list's no_answer frame shows.
    const noAnswerFilter: Record<string, any> = {
      ...userMatch,
      ...missingOrderNoAnswerFilter(new Date()),
    };
    const [statusCounts, avgResolution, approvedWeek, rejectedWeek, noAnswer] =
      await Promise.all([
        this.missingOrderModel.aggregate([
          ...(Object.keys(userMatch).length ? [{ $match: userMatch }] : []),
          {
            $group: {
              _id: '$status',
              count: mongoose.trusted({ $sum: 1 }),
              oldestCreatedAt: mongoose.trusted({ $min: '$createdAt' }),
            },
          },
        ]),
        this.missingOrderModel.aggregate([
          {
            $match: {
              ...userMatch,
              resolved_at: mongoose.trusted({ $ne: null }),
            },
          },
          {
            $project: {
              resolutionHours: mongoose.trusted({
                $divide: [
                  { $subtract: ['$resolved_at', '$createdAt'] },
                  1000 * 60 * 60,
                ],
              }),
            },
          },
          {
            $group: {
              _id: null,
              avgHours: mongoose.trusted({ $avg: '$resolutionHours' }),
            },
          },
        ]),
        this.missingOrderModel
          .countDocuments({
            ...userMatch,
            status: 'approved',
            resolved_at: mongoose.trusted({ $gte: oneWeekAgo }),
          })
          .exec(),
        this.missingOrderModel
          .countDocuments({
            ...userMatch,
            status: 'rejected',
            resolved_at: mongoose.trusted({ $gte: oneWeekAgo }),
          })
          .exec(),
        this.missingOrderModel
          .countDocuments(mongoFilter(noAnswerFilter))
          .exec(),
      ]);

    const byStatus: Record<string, number> = {};
    // #3676: when the oldest claim still to send was filed. Folded per stored
    // status in the same pass as the counts, so it covers exactly the claims
    // `byStatus.pending` counts, legacy statuses that read as New included.
    let oldestPending: Date | null = null;
    for (const entry of statusCounts) {
      const status = normalizeMissionOrderStatus(entry._id);
      byStatus[status] = (byStatus[status] ?? 0) + entry.count;
      const filedAt = entry.oldestCreatedAt;
      if (
        status === 'pending' &&
        filedAt instanceof Date &&
        !Number.isNaN(filedAt.getTime()) &&
        (!oldestPending || filedAt < oldestPending)
      ) {
        oldestPending = filedAt;
      }
    }

    const totalOpen =
      (byStatus['pending'] ?? 0) + (byStatus['under_review'] ?? 0);
    const paidScan = await this.countPartnerPaid(userMatch);
    const approved = byStatus['approved'] ?? 0;
    const paid = Math.min(paidScan.paid, approved);

    return {
      byStatus,
      totalOpen,
      pendingReview: totalOpen,
      approvedWeek,
      rejectedWeek,
      avgResolutionHours: avgResolution[0]?.avgHours ?? null,
      oldestPendingAt: oldestPending?.toISOString() ?? null,
      byStage: {
        toSend: byStatus['pending'] ?? 0,
        submitted: byStatus['under_review'] ?? 0,
        approved: approved - paid,
        paid,
        rejected: byStatus['rejected'] ?? 0,
        noAnswer,
      },
      stageCountCapped: paidScan.capped,
    };
  }

  async findAll(
    query: {
      page?: string;
      limit?: string;
      status?: string;
      search?: string;
      from?: string;
      to?: string;
      offerId?: string;
      userId?: string;
      /** Network key: involve, optimise, manual, accesstrade, impact (#3502). */
      partner?: string;
      /** Frame: to_send, submitted, approved, paid, rejected (#3502), or no_answer (#3115). */
      stage?: string;
    },
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
    const skip = (page - 1) * limit;
    const emptyPage = {
      data: [],
      meta: { total: 0, page, limit, totalPages: 0 },
    };
    // #3481: one member's claims. Validated before any scope read, so a bad id
    // is a 400 for every admin.
    const memberId = query.userId
      ? requireObjectId(query.userId, 'userId')
      : null;

    const filter: Record<string, any> = {};
    if (memberId) {
      // A member outside a country admin's markets reads as an empty page,
      // the same as the unfiltered list, which never shows their claims.
      if (!(await this.memberInScope(memberId, access))) return emptyPage;
      filter.user_id = memberId;
    } else {
      const userIds = await this.userIdsInScope(access);
      if (userIds && userIds.length === 0) return emptyPage;
      if (userIds) {
        filter.user_id = mongoose.trusted({ $in: userIds });
      }
    }
    if (query.offerId) {
      filter.offer_id = requireObjectId(query.offerId, 'offerId');
    }
    if (query.partner) {
      filter['offer_snapshot.source'] = requireOneOf(
        query.partner,
        CLAIM_PARTNERS,
        'partner',
      );
    }
    const stage = query.stage ? parseClaimStage(query.stage) : null;
    const statusValues = intersectStatus(query.status, stage);
    if (statusValues === 'empty') return emptyPage;
    if (statusValues) {
      filter.status =
        statusValues.length === 1
          ? statusValues[0]
          : mongoose.trusted({ $in: statusValues });
    }
    // #3115 (D27): the frame's status comes from STAGE_STORED_STATUS above;
    // the rest is the shared no-answer filter, so this list, its count in
    // getStats and the 06:00 report read the same claims.
    if (stage === 'no_answer') {
      const noAnswer = missingOrderNoAnswerFilter(new Date());
      filter.partner_submitted_at = noAnswer.partner_submitted_at;
      filter.partner_record_status = noAnswer.partner_record_status;
    }
    if (query.search?.trim()) {
      const term = query.search.trim();
      if (term.length > 120) {
        throw new BadRequestException('The search you provided is not valid.');
      }
      const pattern = mongoCaseInsensitiveRegex(term);
      const matches: Record<string, unknown>[] = [
        { order_id: pattern },
        { 'customer_snapshot.name': pattern },
        { 'customer_snapshot.email': pattern },
        { 'offer_snapshot.name': pattern },
      ];
      // A member id is not a name. Match it exactly so "Ann" cannot.
      if (/^[0-9a-f]{24}$/i.test(term)) {
        matches.push({ user_id: new Types.ObjectId(term) });
      }
      filter.$or = matches;
    }
    if (query.from || query.to) {
      const submittedAt: Record<string, Date> = {};
      for (const [operator, value] of [
        ['$gte', query.from],
        ['$lte', query.to],
      ] as const) {
        if (!value) continue;
        // Calendar filters use an explicit UTC convention. A date-only upper
        // bound includes that whole day instead of stopping at midnight.
        const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value);
        const date = new Date(
          dateOnly
            ? `${value}T${operator === '$gte' ? '00:00:00.000' : '23:59:59.999'}Z`
            : value,
        );
        if (Number.isNaN(date.getTime())) {
          throw new BadRequestException(
            `The ${operator === '$gte' ? 'from' : 'to'} date is not valid.`,
          );
        }
        submittedAt[operator] = date;
      }
      // #6198: the range is built from validated dates, and the connection
      // sanitizes filters, so it must be trusted or the query fails.
      filter.createdAt = trustMongoOperators(submittedAt);
    }

    const classifying = stage === 'paid' || stage === 'approved';
    if (classifying) {
      return this.findClassifiedStage(filter, stage, page, limit, skip);
    }

    const [data, total] = await Promise.all([
      this.missingOrderModel
        .find(mongoFilter(filter))
        .sort(
          stage === 'no_answer'
            ? { partner_submitted_at: 1, _id: 1 }
            : { createdAt: -1 },
        )
        .skip(skip)
        .limit(limit)
        .lean()
        .exec(),
      this.missingOrderModel.countDocuments(mongoFilter(filter)).exec(),
    ]);

    return {
      data: await this.presentClaims(data),
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  /**
   * Paid and Approved share the stored status `approved`. Read a bounded set,
   * newest first, and keep the rows whose partner conversion matches the frame.
   */
  private async findClassifiedStage(
    filter: Record<string, unknown>,
    stage: 'paid' | 'approved',
    page: number,
    limit: number,
    skip: number,
  ) {
    const totalApproved = await this.missingOrderModel
      .countDocuments(mongoFilter(filter))
      .exec();
    const candidates = await this.missingOrderModel
      .find(mongoFilter(filter))
      .sort({ createdAt: -1 })
      .limit(PARTNER_PAID_SCAN_CAP)
      .lean()
      .exec();
    const presented = await this.presentClaims(candidates);
    const wantPaid = stage === 'paid';
    const matched = presented.filter(
      (claim) => isPartnerPaid(claim.partnerSettlement) === wantPaid,
    );
    const pageRows = matched.slice(skip, skip + limit);
    return {
      data: pageRows,
      meta: {
        total: matched.length,
        page,
        limit,
        totalPages: Math.ceil(matched.length / limit),
        ...(totalApproved > PARTNER_PAID_SCAN_CAP ? { stageCapped: true } : {}),
      },
    };
  }

  async findOne(id: string, access: AdminGeoAccess = HQ_ACCESS) {
    const orderId = requireObjectId(id, 'missing order id');

    const order = await this.missingOrderModel.findById(orderId).lean().exec();
    if (!order) {
      throw new NotFoundException(`Missing order ${id} not found`);
    }
    await this.assertClaimInScope(
      (order as { user_id?: unknown }).user_id,
      access,
    );

    const [claim] = await this.presentClaims([order]);
    if (!claim) {
      throw new NotFoundException(`Missing order ${id} not found`);
    }
    return claim;
  }

  /**
   * #3094 — the claimant's own conversions that already are the claim's
   * order, read through the merchant-order identity (#3093) exactly as the
   * customer claim guard reads them. Admin only: the customer mapper never
   * sees this. Scoped to the claim's `user_id`, so another member's
   * conversion for the same order number is never read. Null when there is
   * no conversion store to ask.
   */
  private async trackedConversionsFor(
    row: unknown,
  ): Promise<MissingOrderTrackedConversion[] | null> {
    const rows = await this.trackedConversionRows(row);
    return rows === null ? null : rows.map(toTrackedConversion);
  }

  /** The order's own conversion rows, or null when there is no store. */
  private async trackedConversionRows(
    row: unknown,
  ): Promise<Record<string, unknown>[] | null> {
    if (!this.conversionModel) return null;
    const claim = row as {
      user_id?: unknown;
      order_id?: unknown;
      orderId?: unknown;
    };
    const orderNumber = normalizeClaimOrderNumber(
      claim.order_id ?? claim.orderId,
    );
    const userId = claim.user_id;
    if (!orderNumber || !userId || !Types.ObjectId.isValid(String(userId))) {
      return [];
    }
    const candidates = (await this.conversionModel
      .find(
        trackedOrderFilter(
          new Types.ObjectId(String(userId)),
          orderNumber,
        ) as never,
      )
      .select(SETTLEMENT_PROJECTION)
      .sort({ datetime_conversion: -1 })
      .limit(TRACKED_CONVERSIONS_READ_LIMIT)
      .lean()
      .exec()) as unknown as Record<string, unknown>[];
    return candidates
      .filter((conversion) => trackedOrderIdentity(conversion, orderNumber))
      .slice(0, TRACKED_CONVERSIONS_LIMIT);
  }

  /**
   * List rows and the detail both carry `trackedConversions` (#3502), so the
   * list can show Tracking (`AdminV2MissingOrderClaim` in the redesign
   * contract). They are the rows the settlement already reads, each read with
   * its own claimant's id, so a row never shows another member's conversion
   * and the list makes no extra read.
   */
  private async presentClaims(
    rows: readonly unknown[],
  ): Promise<MissingOrderClaimDto[]> {
    const claims = rows.map((row) =>
      toMissingOrderClaim(row as Record<string, unknown>),
    );
    const named = await this.enrichMerchantNames(claims);
    const tracked = await this.attachPartnerTracking(named, rows);
    if (!this.conversionModel) return tracked;
    const raws = await Promise.all(
      rows.map((row) => this.trackedConversionRows(row)),
    );
    const pricing = await this.settlementPricing(
      raws.flatMap((raw) => raw ?? []),
    );
    return tracked.map((claim, index) => {
      const raw = raws[index] ?? [];
      const settlement = settleConversions(raw, pricing);
      return {
        ...claim,
        trackedConversions: raw.map(toTrackedConversion),
        partnerSettlement: settlement,
        expectedCashback: settlement?.cashback ?? null,
      };
    });
  }

  private async countPartnerPaid(
    userMatch: Record<string, unknown>,
  ): Promise<{ paid: number; capped: boolean }> {
    if (!this.conversionModel) return { paid: 0, capped: false };
    const approved: Record<string, any> = { ...userMatch, status: 'approved' };
    const total = await this.missingOrderModel
      .countDocuments(mongoFilter(approved))
      .exec();
    const claims = await this.missingOrderModel
      .find(mongoFilter(approved))
      .sort({ createdAt: -1 })
      .limit(PARTNER_PAID_SCAN_CAP)
      .lean()
      .exec();
    const raws = await Promise.all(
      claims.map((claim) => this.trackedConversionRows(claim)),
    );
    const pricing = await this.settlementPricing(
      raws.flatMap((raw) => raw ?? []),
    );
    let paid = 0;
    for (const raw of raws) {
      if (isPartnerPaid(settleConversions(raw ?? [], pricing))) paid += 1;
    }
    return { paid, capped: total > PARTNER_PAID_SCAN_CAP };
  }

  private async settlementPricing(
    rows: readonly Record<string, unknown>[],
  ): Promise<SettlementPricing> {
    const offers = await this.cashbackOffers(rows);
    const fee = await this.liveFee();
    return {
      live: fee
        ? {
            feeSystemPercent: fee.system,
            feeMaxCap: fee.max_cap,
            cutoff: resolveMaxCapEnforceFrom(process.env.MAX_CAP_ENFORCE_FROM),
            upsizeEnforceFrom: upsizeMaxCapEnforceFromEnv(),
          }
        : null,
      offerFor: (row) => offers.get(offerKey(row)) ?? null,
    };
  }

  private async liveFee(): Promise<{ system: number; max_cap: number } | null> {
    if (!this.feeRateModel) return null;
    const fee = (await this.feeRateModel
      .findOne()
      .select('system max_cap')
      .lean()
      .exec()) as { system?: unknown; max_cap?: unknown } | null;
    if (
      typeof fee?.system !== 'number' ||
      typeof fee.max_cap !== 'number' ||
      !Number.isFinite(fee.system) ||
      !Number.isFinite(fee.max_cap)
    ) {
      return null;
    }
    return { system: fee.system, max_cap: fee.max_cap };
  }

  private async cashbackOffers(
    rows: readonly Record<string, unknown>[],
  ): Promise<Map<string, CashbackOffer>> {
    const pairs = new Map<string, { source: string; offer_id: number }>();
    for (const row of rows) {
      const key = offerKey(row);
      const offerId = Number(row.catalog_offer_id ?? row.offer_id);
      if (!key || !Number.isFinite(offerId)) continue;
      pairs.set(key, {
        source: key.slice(0, key.lastIndexOf(':')),
        offer_id: offerId,
      });
    }
    const found = new Map<string, CashbackOffer>();
    if (pairs.size === 0) return found;
    const offers = (await this.offerModel
      .find({
        $or: [...pairs.values()].map((pair) => ({
          source: pair.source,
          offer_id: pair.offer_id,
        })),
      } as Record<string, unknown>)
      .select(
        'source offer_id max_cap upsize_max_cap upsize_start_date upsize_end_date upsize_start_time upsize_end_time',
      )
      .lean()
      .exec()) as unknown as Array<
      CashbackOffer & { source?: unknown; offer_id?: unknown }
    >;
    for (const offer of offers) {
      const source = String(offer.source ?? '');
      const offerId = Number(offer.offer_id);
      if (!source || !Number.isFinite(offerId)) continue;
      found.set(`${source}:${offerId}`, offer);
    }
    return found;
  }

  /** Rows are the raw claims `claims` were mapped from, in the same order. */
  private async attachPartnerTracking(
    claims: MissingOrderClaimDto[],
    rows: readonly unknown[],
  ): Promise<MissingOrderClaimDto[]> {
    const tracer = this.partnerTracer;
    if (!tracer) return claims;
    const tracking = await Promise.all(
      rows.map((row) => tracer.traceClaim(row)),
    );
    return claims.map((claim, index) => ({
      ...claim,
      partnerTracking: tracking[index] ?? null,
    }));
  }

  /**
   * An admin sent the claim to the partner's own claim tool: New → Submitted.
   * Guarded on the stored status so two admins cannot both submit, and a claim
   * the partner already answered cannot be pulled back into Submitted.
   *
   * #3503 (owner decision 15 Oct 2026): one-way. Nothing moves a submitted
   * claim back to New, so who sent it and when stay on the claim, and the
   * same transaction writes a `missing_order.submitted` admin activity row.
   */
  async submit(
    id: string,
    admin: { adminId: string; adminName: string },
    access: AdminGeoAccess = HQ_ACCESS,
  ): Promise<MissingOrderClaimDto> {
    const orderId = requireObjectId(id, 'missing order id');
    const existing = await this.missingOrderModel
      .findById(orderId)
      .lean()
      .exec();
    if (!existing) {
      throw new NotFoundException(`Missing order ${id} not found`);
    }
    const userId = (existing as { user_id?: unknown }).user_id;
    const market = await this.claimMarketInScope(userId, access);
    // #3094 — the partner rejects a claim for an order it already reported.
    const [tracked] = (await this.trackedConversionsFor(existing)) ?? [];
    if (tracked) {
      throw new ConflictException(
        `This order is already tracked as conversion ${tracked.conversionId} (${tracked.status}). Do not send it to the partner again.`,
      );
    }
    const tracking = this.partnerTracer
      ? await this.partnerTracer.traceClaim(existing)
      : null;
    const partner = tracking?.partner ?? null;
    // Never a blank name on the permanent record (#3503).
    const adminName = admin.adminName.trim() || admin.adminId;

    const order = await this.writeWithActivity(
      async (session) => {
        const updated = await this.missingOrderModel
          .findOneAndUpdate(
            { _id: orderId, status: 'pending' },
            {
              $set: {
                status: 'under_review',
                partner_submitted_at: new Date(),
                partner_submitted_by: admin.adminId,
                partner_submitted_by_name: adminName,
                partner_submitted_to: partner,
              },
            },
            { returnDocument: 'after', session },
          )
          .lean()
          .exec();
        if (!updated) {
          throw new ConflictException('Only a New claim can be submitted.');
        }
        return updated;
      },
      {
        actor_type: 'admin',
        actor_id: admin.adminId,
        actor_label: adminName,
        action: 'missing_order.submitted',
        entity_type: 'missing_order',
        entity_id: orderId.toHexString(),
        summary: `Submitted missing-order claim ${orderId.toHexString()} to ${partner ?? 'the partner'}`,
        // Ids only: no member name, email, phone or proof (never log PII).
        metadata: {
          order_id: claimOrderId(existing),
          partner,
          ...(market ? { market } : {}),
          subject_ids: userId ? [String(userId)] : [],
        },
      },
    );
    return toMissingOrderClaim(order as unknown as Record<string, unknown>);
  }

  async addNote(
    id: string,
    adminId: string,
    adminName: string,
    text: string,
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    const orderId = requireObjectId(id, 'missing order id');
    const existing = await this.missingOrderModel
      .findById(orderId)
      .lean()
      .exec();
    if (!existing) {
      throw new NotFoundException(`Missing order ${id} not found`);
    }
    const userId = (existing as { user_id?: unknown }).user_id;
    const market = await this.claimMarketInScope(userId, access);

    const order = await this.writeWithActivity(
      async (session) => {
        const updated = await this.missingOrderModel
          .findByIdAndUpdate(
            orderId,
            {
              $push: {
                notes: {
                  admin_id: adminId,
                  admin_name: adminName,
                  text,
                  created_at: new Date(),
                },
              },
            },
            { returnDocument: 'after', session },
          )
          .lean()
          .exec();
        if (!updated) {
          throw new NotFoundException(`Missing order ${id} not found`);
        }
        return updated;
      },
      {
        actor_type: 'admin',
        actor_id: adminId,
        actor_label: adminName,
        action: 'missing_order.note_added',
        entity_type: 'missing_order',
        entity_id: orderId.toHexString(),
        summary: `Added a note to missing-order claim ${orderId.toHexString()}`,
        // The note text can carry member details, so it stays on the claim.
        metadata: {
          ...(market ? { market } : {}),
          subject_ids: userId ? [String(userId)] : [],
        },
      },
    );

    return toMissingOrderClaim(order as unknown as Record<string, unknown>);
  }
}

/**
 * #3481 — the stored statuses an admin status filter matches. A legacy stored
 * `investigating` claim reads as Submitted (`normalizeMissionOrderStatus`), so
 * the Submitted filter finds it too.
 */
const STORED_STATUSES_BY_FILTER = {
  pending: ['pending'],
  under_review: ['under_review', 'investigating'],
  approved: ['approved'],
  rejected: ['rejected'],
} as const satisfies Record<MissionOrderStatus, readonly string[]>;

/**
 * One status or a comma list (`pending,under_review`). Every value must be a
 * known status, or the whole filter is a 400; nothing is silently dropped.
 */
function storedStatusFilter(raw: string): string | { $in: string[] } {
  const stored = new Set<string>();
  for (const part of raw.split(',')) {
    const status = requireOneOf(part, MISSION_ORDER_STATUSES, 'status');
    for (const value of STORED_STATUSES_BY_FILTER[status]) stored.add(value);
  }
  const values = [...stored];
  return values.length === 1 ? values[0] : mongoose.trusted({ $in: values });
}

/** The merchant order number as the claim shows it (canonical or legacy). */
function claimOrderId(row: unknown): string {
  const claim = row as { order_id?: unknown; orderId?: unknown };
  return String(claim.order_id ?? claim.orderId ?? '');
}

function parseClaimStage(raw: string): ClaimStage {
  return requireOneOf(raw, CLAIM_STAGES, 'stage');
}

function statusList(filter: string | { $in: string[] }): string[] {
  return typeof filter === 'string' ? [filter] : [...filter.$in];
}

/**
 * The stored statuses a list may return. A frame and a status query both
 * apply; no overlap is an empty page, not a wider one.
 */
function intersectStatus(
  status: string | undefined,
  stage: ClaimStage | null,
): string[] | null | 'empty' {
  const requested = status ? statusList(storedStatusFilter(status)) : null;
  const framed = stage
    ? statusList(storedStatusFilter(STAGE_STORED_STATUS[stage]))
    : null;
  if (!requested && !framed) return null;
  const values =
    requested && framed
      ? requested.filter((value) => framed.includes(value))
      : (requested ?? framed ?? []);
  return values.length === 0 ? 'empty' : values;
}

function toTrackedConversion(
  conversion: Record<string, unknown>,
): MissingOrderTrackedConversion {
  const raw = conversion.datetime_conversion;
  const convertedAt =
    raw instanceof Date ? raw : raw ? new Date(String(raw)) : null;
  return {
    conversionId: String(conversion.conversion_id ?? ''),
    status: canonicalConversionStatus(conversion.conversion_status),
    offerName: String(conversion.offer_name ?? ''),
    convertedAt:
      convertedAt && !Number.isNaN(convertedAt.getTime())
        ? convertedAt.toISOString()
        : null,
  };
}

function offerKey(row: Record<string, unknown>): string {
  const offerId = Number(row.catalog_offer_id ?? row.offer_id);
  if (!Number.isFinite(offerId)) return '';
  const source = String(row.catalog_offer_source ?? row.source ?? 'involve');
  return `${source}:${offerId}`;
}
