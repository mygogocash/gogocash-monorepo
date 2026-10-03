import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  requireObjectId,
  mongoCaseInsensitiveRegex,
  mongoFilter,
  requireOneOf,
} from 'src/common/mongo-query';
import { MissionOrder } from 'src/offer/schemas/missing-order.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { User } from 'src/user/schemas/user.schema';
import {
  ADMIN_GEO_OUT_OF_SCOPE,
  HQ_ACCESS,
  assertInScope,
  isHqCountrySet,
  mergeMarketScope,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import {
  toMissingOrderClaim,
  type MissingOrderClaimDto,
} from './dto/missing-order.response.dto';
import { normalizeMissionOrderStatus } from './missing-order-status';
import { MissingOrderPartnerTracer } from './missing-order-partner-tracer.service';
import {
  claimOrderNumbersByUser,
  partnerOutcomeCounts,
  type OutcomeClaim,
  type OutcomeConversion,
} from './missing-order-partner-outcome';
import {
  averageHoursToSubmit,
  type SubmitTimeClaim,
} from './missing-order-submit-time';
import {
  TRACKED_ORDER_FIELDS,
  normalizeClaimOrderNumber,
  trackedOrderFilter,
  trackedOrderFilters,
} from 'src/offer/missing-order-tracked-order';
import { canonicalConversionStatus } from 'src/common/conversion-status';
import type { MissingOrderTrackedConversion } from '@gogocash/contracts';

/** Enough to show admin every item row of one order. */
const TRACKED_CONVERSIONS_LIMIT = 10;
/**
 * Per-member filters OR-ed into one partner-stats conversion query. Each one
 * seeks on `user_id_1`; the cap keeps a wide date range to several queries.
 */
const PARTNER_OUTCOME_FILTERS_PER_QUERY = 100;

/** Of the claims admin submitted: how many the partner approved or rejected. */
type PartnerOutcome = { submitted: number; approved: number; rejected: number };

type SubmittedClaim = OutcomeClaim & SubmitTimeClaim;

/**
 * The claim-list date filter: when the customer filed the claim. Calendar
 * filters use an explicit UTC convention; a date-only upper bound includes
 * that whole day instead of stopping at midnight.
 */
function claimDateRange(
  from?: string,
  to?: string,
): Record<string, Date> | undefined {
  if (!from && !to) return undefined;
  const range: Record<string, Date> = {};
  for (const [operator, value] of [
    ['$gte', from],
    ['$lte', to],
  ] as const) {
    if (!value) continue;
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
    range[operator] = date;
  }
  return range;
}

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
  ) {}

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

  private async assertClaimInScope(
    userId: unknown,
    access: AdminGeoAccess,
  ): Promise<void> {
    if (isHqCountrySet(access.countrySet)) return;
    if (!this.userModel || !userId) {
      throw new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE);
    }
    const user = await this.userModel
      .findById(userId)
      .select('market')
      .lean()
      .exec();
    const market = (user as { market?: string } | null)?.market;
    if (!market) {
      throw new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE);
    }
    assertInScope([market], access.countrySet);
  }

  private emptyStats() {
    return {
      byStatus: {} as Record<string, number>,
      totalOpen: 0,
      pendingReview: 0,
      approvedWeek: 0,
      rejectedWeek: 0,
      avgResolutionHours: null as number | null,
      avgHoursToSubmit: null as number | null,
      partnerOutcome: null as PartnerOutcome | null,
    };
  }

  /** Claims admin sent to the partner, filed inside the page's date range. */
  private async submittedClaims(
    userMatch: Record<string, unknown>,
    filedAt: Record<string, Date> | undefined,
  ): Promise<SubmittedClaim[]> {
    return (await this.missingOrderModel
      .find(
        {
          ...userMatch,
          partner_submitted_at: { $ne: null },
          ...(filedAt ? { createdAt: filedAt } : {}),
        },
        {
          user_id: 1,
          order_id: 1,
          orderId: 1,
          createdAt: 1,
          partner_submitted_at: 1,
        },
      )
      .lean()
      .exec()) as SubmittedClaim[];
  }

  /**
   * What the partner answered for the submitted claims. The answer lands on
   * the partner's own conversion for the order, so each claim is matched to
   * its claimant's conversions by order number (#3094): Mongo prefilters by
   * claimant `user_id` plus the whole-part regex (plain value or
   * `checkout | order`), and the count is made in memory with the shared
   * reading. Another member's conversion for the same order number is never
   * read.
   */
  private async partnerOutcome(
    claims: readonly OutcomeClaim[],
  ): Promise<PartnerOutcome | null> {
    if (!this.conversionModel) return null;
    const filters = trackedOrderFilters(claimOrderNumbersByUser(claims));
    const conversions: OutcomeConversion[] = [];
    for (
      let start = 0;
      start < filters.length;
      start += PARTNER_OUTCOME_FILTERS_PER_QUERY
    ) {
      const rows = (await this.conversionModel
        .find(
          {
            $or: filters.slice(
              start,
              start + PARTNER_OUTCOME_FILTERS_PER_QUERY,
            ),
          } as never,
          {
            user_id: 1,
            conversion_status: 1,
            ...Object.fromEntries(
              TRACKED_ORDER_FIELDS.map((field) => [field, 1]),
            ),
          },
        )
        .lean()
        .exec()) as OutcomeConversion[];
      conversions.push(...rows);
    }
    return partnerOutcomeCounts(claims, conversions);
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

  async getStats(
    access: AdminGeoAccess = HQ_ACCESS,
    range: { from?: string; to?: string } = {},
  ) {
    const filedAt = claimDateRange(range.from, range.to);
    const userIds = await this.userIdsInScope(access);
    if (userIds && userIds.length === 0) {
      return this.emptyStats();
    }
    const userMatch = userIds === null ? {} : { user_id: { $in: userIds } };
    const oneWeekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const [statusCounts, avgResolution, approvedWeek, rejectedWeek, submitted] =
      await Promise.all([
        this.missingOrderModel.aggregate([
          ...(Object.keys(userMatch).length ? [{ $match: userMatch }] : []),
          { $group: { _id: '$status', count: { $sum: 1 } } },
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
        this.submittedClaims(userMatch, filedAt),
      ]);

    const byStatus: Record<string, number> = {};
    for (const entry of statusCounts) {
      const status = normalizeMissionOrderStatus(entry._id);
      byStatus[status] = (byStatus[status] ?? 0) + entry.count;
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
      avgHoursToSubmit: averageHoursToSubmit(submitted),
      partnerOutcome: await this.partnerOutcome(submitted),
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
    },
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
    const skip = (page - 1) * limit;
    const userIds = await this.userIdsInScope(access);
    if (userIds && userIds.length === 0) {
      return {
        data: [],
        meta: { total: 0, page, limit, totalPages: 0 },
      };
    }

    const filter: Record<string, any> = {};
    if (userIds) {
      filter.user_id = { $in: userIds };
    }
    if (query.offerId) {
      filter.offer_id = requireObjectId(query.offerId, 'offerId');
    }
    if (query.status) {
      filter.status = requireOneOf(
        query.status,
        ['pending', 'under_review', 'approved', 'rejected'] as const,
        'status',
      );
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
    const submittedAt = claimDateRange(query.from, query.to);
    if (submittedAt) filter.createdAt = submittedAt;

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
   * #3094 — the claimant's own conversions that already carry the claim's
   * order number. Admin only: the customer mapper never sees this. Scoped to
   * the claim's `user_id`, so another member's conversion for the same order
   * number is never read. Null when there is no conversion store to ask.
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
    const conversions = (await this.conversionModel
      .find(
        trackedOrderFilter(
          new Types.ObjectId(String(userId)),
          orderNumber,
        ) as never,
        {
          conversion_id: 1,
          conversion_status: 1,
          offer_name: 1,
          datetime_conversion: 1,
        },
      )
      .sort({ datetime_conversion: -1 })
      .limit(TRACKED_CONVERSIONS_LIMIT)
      .lean()
      .exec()) as {
      conversion_id?: unknown;
      conversion_status?: unknown;
      offer_name?: unknown;
      datetime_conversion?: unknown;
    }[];
    return conversions.map((conversion) => {
      const convertedAt =
        conversion.datetime_conversion instanceof Date
          ? conversion.datetime_conversion
          : conversion.datetime_conversion
            ? new Date(String(conversion.datetime_conversion))
            : null;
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

  async approve(id: string, note?: string, access: AdminGeoAccess = HQ_ACCESS) {
    const orderId = requireObjectId(id, 'missing order id');
    const existing = await this.missingOrderModel
      .findById(orderId)
      .lean()
      .exec();
    if (!existing) {
      throw new NotFoundException(`Missing order ${id} not found`);
    }
    await this.assertClaimInScope(
      (existing as { user_id?: unknown }).user_id,
      access,
    );

    const update: Record<string, any> = {
      status: 'approved',
      resolved_at: new Date(),
    };
    if (note) {
      update.resolution_note = note;
    }

    const order = await this.missingOrderModel
      .findByIdAndUpdate(orderId, { $set: update }, { returnDocument: 'after' })
      .lean()
      .exec();

    if (!order) {
      throw new NotFoundException(`Missing order ${id} not found`);
    }

    return toMissingOrderClaim(order as unknown as Record<string, unknown>);
  }

  async reject(id: string, note?: string, access: AdminGeoAccess = HQ_ACCESS) {
    const orderId = requireObjectId(id, 'missing order id');
    const existing = await this.missingOrderModel
      .findById(orderId)
      .lean()
      .exec();
    if (!existing) {
      throw new NotFoundException(`Missing order ${id} not found`);
    }
    await this.assertClaimInScope(
      (existing as { user_id?: unknown }).user_id,
      access,
    );

    const update: Record<string, any> = {
      status: 'rejected',
      resolved_at: new Date(),
    };
    if (note) {
      update.resolution_note = note;
      update.rejection_reason = note;
    }

    const order = await this.missingOrderModel
      .findByIdAndUpdate(orderId, { $set: update }, { returnDocument: 'after' })
      .lean()
      .exec();

    if (!order) {
      throw new NotFoundException(`Missing order ${id} not found`);
    }

    return toMissingOrderClaim(order as unknown as Record<string, unknown>);
  }

  async assign(
    id: string,
    adminId: string,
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
    await this.assertClaimInScope(
      (existing as { user_id?: unknown }).user_id,
      access,
    );

    const order = await this.missingOrderModel
      .findByIdAndUpdate(
        orderId,
        // Assigning is ownership only. `under_review` now means "submitted to
        // the partner", which only submit() may set.
        { $set: { assigned_to: adminId } },
        { returnDocument: 'after' },
      )
      .lean()
      .exec();

    if (!order) {
      throw new NotFoundException(`Missing order ${id} not found`);
    }

    return toMissingOrderClaim(order as unknown as Record<string, unknown>);
  }

  /**
   * An admin sent the claim to the partner's own claim tool: New → Submitted.
   * Guarded on the stored status so two admins cannot both submit, and a claim
   * the partner already answered cannot be pulled back into Submitted.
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
    await this.assertClaimInScope(
      (existing as { user_id?: unknown }).user_id,
      access,
    );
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

    const order = await this.missingOrderModel
      .findOneAndUpdate(
        { _id: orderId, status: 'pending' },
        {
          $set: {
            status: 'under_review',
            partner_submitted_at: new Date(),
            partner_submitted_by: admin.adminId,
            partner_submitted_by_name: admin.adminName,
            partner_submitted_to: tracking?.partner ?? null,
          },
        },
        { returnDocument: 'after' },
      )
      .lean()
      .exec();
    if (!order) {
      throw new ConflictException('Only a New claim can be submitted.');
    }
    return toMissingOrderClaim(order as unknown as Record<string, unknown>);
  }

  /** Undo a submit made by mistake: Submitted → New. */
  async unsubmit(
    id: string,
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
    await this.assertClaimInScope(
      (existing as { user_id?: unknown }).user_id,
      access,
    );

    const order = await this.missingOrderModel
      .findOneAndUpdate(
        { _id: orderId, status: 'under_review' },
        {
          $set: {
            status: 'pending',
            partner_submitted_at: null,
            partner_submitted_by: null,
            partner_submitted_by_name: null,
            partner_submitted_to: null,
          },
        },
        { returnDocument: 'after' },
      )
      .lean()
      .exec();
    if (!order) {
      throw new ConflictException('Only a Submitted claim can be undone.');
    }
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
    await this.assertClaimInScope(
      (existing as { user_id?: unknown }).user_id,
      access,
    );

    const order = await this.missingOrderModel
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
        { returnDocument: 'after' },
      )
      .lean()
      .exec();

    if (!order) {
      throw new NotFoundException(`Missing order ${id} not found`);
    }

    return toMissingOrderClaim(order as unknown as Record<string, unknown>);
  }
}
