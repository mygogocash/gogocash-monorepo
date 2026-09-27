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
  PARTNER_ORDER_FIELDS,
  orderNumberLookupValues,
  partnerOutcomeCounts,
  type OutcomeClaim,
  type OutcomeConversion,
} from './missing-order-partner-outcome';
import {
  averageHoursToSubmit,
  type SubmitTimeClaim,
} from './missing-order-submit-time';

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
        { order_id: 1, orderId: 1, createdAt: 1, partner_submitted_at: 1 },
      )
      .lean()
      .exec()) as SubmittedClaim[];
  }

  /**
   * What the partner answered for the submitted claims. The answer lands on
   * the partner's own conversion for the order, so claims are matched to
   * conversions by order number.
   */
  private async partnerOutcome(
    claims: readonly OutcomeClaim[],
  ): Promise<PartnerOutcome | null> {
    if (!this.conversionModel) return null;
    const lookupValues = orderNumberLookupValues(claims);
    if (lookupValues.length === 0) return partnerOutcomeCounts(claims, []);
    const conversions = (await this.conversionModel
      .find(
        {
          $or: PARTNER_ORDER_FIELDS.map((field) => ({
            [field]: { $in: lookupValues },
          })),
        },
        {
          conversion_status: 1,
          ...Object.fromEntries(
            PARTNER_ORDER_FIELDS.map((field) => [field, 1]),
          ),
        },
      )
      .lean()
      .exec()) as OutcomeConversion[];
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
    return claim;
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
