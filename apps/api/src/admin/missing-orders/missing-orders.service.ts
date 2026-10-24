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
import { ClientSession, Model, Types } from 'mongoose';
import {
  requireObjectId,
  mongoCaseInsensitiveRegex,
  mongoFilter,
  requireOneOf,
} from 'src/common/mongo-query';
import type { MissingOrderTrackedConversion } from '@gogocash/contracts';
import { canonicalConversionStatus } from 'src/common/conversion-status';
import {
  TRACKED_ORDER_PROJECTION,
  normalizeClaimOrderNumber,
  trackedOrderFilter,
  trackedOrderIdentity,
} from 'src/offer/missing-order-tracked-order';
import {
  MISSION_ORDER_STATUSES,
  MissionOrder,
  type MissionOrderStatus,
} from 'src/offer/schemas/missing-order.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { User } from 'src/user/schemas/user.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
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
        _id: { $in: missingIds.map((id) => new Types.ObjectId(id)) },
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
    const userMatch = userIds === null ? {} : { user_id: { $in: userIds } };
    const oneWeekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const [statusCounts, avgResolution, approvedWeek, rejectedWeek] =
      await Promise.all([
        this.missingOrderModel.aggregate([
          ...(Object.keys(userMatch).length ? [{ $match: userMatch }] : []),
          {
            $group: {
              _id: '$status',
              count: { $sum: 1 },
              oldestCreatedAt: { $min: '$createdAt' },
            },
          },
        ]),
        this.missingOrderModel.aggregate([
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
        ]),
        this.missingOrderModel
          .countDocuments({
            ...userMatch,
            status: 'approved',
            resolved_at: { $gte: oneWeekAgo },
          })
          .exec(),
        this.missingOrderModel
          .countDocuments({
            ...userMatch,
            status: 'rejected',
            resolved_at: { $gte: oneWeekAgo },
          })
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

    return {
      byStatus,
      totalOpen,
      pendingReview: totalOpen,
      approvedWeek,
      rejectedWeek,
      avgResolutionHours: avgResolution[0]?.avgHours ?? null,
      oldestPendingAt: oldestPending?.toISOString() ?? null,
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
        filter.user_id = { $in: userIds };
      }
    }
    if (query.offerId) {
      filter.offer_id = requireObjectId(query.offerId, 'offerId');
    }
    if (query.status) {
      filter.status = storedStatusFilter(query.status);
    }
    if (query.search?.trim()) {
      if (query.search.trim().length > 120) {
        throw new BadRequestException('The search you provided is not valid.');
      }
      const pattern = mongoCaseInsensitiveRegex(query.search);
      filter.$or = [
        { order_id: pattern },
        { 'customer_snapshot.name': pattern },
        { 'customer_snapshot.email': pattern },
        { 'offer_snapshot.name': pattern },
      ];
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
      filter.createdAt = submittedAt;
    }

    const [data, total] = await Promise.all([
      this.missingOrderModel
        .find(mongoFilter(filter))
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean()
        .exec(),
      this.missingOrderModel.countDocuments(mongoFilter(filter)).exec(),
    ]);

    const claims = data.map((row) =>
      toMissingOrderClaim(row as unknown as Record<string, unknown>),
    );
    const named = await this.enrichMerchantNames(claims);
    return {
      data: await this.attachPartnerTracking(named, data),
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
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

    const named = await this.enrichMerchantNames([
      toMissingOrderClaim(order as unknown as Record<string, unknown>),
    ]);
    const [claim] = await this.attachPartnerTracking(named, [order]);
    const trackedConversions = await this.trackedConversionsFor(order);
    return trackedConversions === null
      ? claim
      : { ...claim, trackedConversions };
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
      .select(TRACKED_ORDER_PROJECTION)
      .sort({ datetime_conversion: -1 })
      .limit(TRACKED_CONVERSIONS_READ_LIMIT)
      .lean()
      .exec()) as unknown as Record<string, unknown>[];
    return candidates
      .filter((conversion) => trackedOrderIdentity(conversion, orderNumber))
      .slice(0, TRACKED_CONVERSIONS_LIMIT)
      .map((conversion) => {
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
      });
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
  return values.length === 1 ? values[0] : { $in: values };
}

/** The merchant order number as the claim shows it (canonical or legacy). */
function claimOrderId(row: unknown): string {
  const claim = row as { order_id?: unknown; orderId?: unknown };
  return String(claim.order_id ?? claim.orderId ?? '');
}
