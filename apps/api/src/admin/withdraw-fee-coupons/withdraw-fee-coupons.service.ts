import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import mongoose, { ClientSession, Connection, Model, Types } from 'mongoose';
import {
  WithdrawFeeCoupon,
  WithdrawFeeDiscountMode,
} from 'src/withdraw/schemas/withdraw-fee-coupon.schema';
import { normalizeWithdrawFeeCouponCode } from 'src/withdraw/resolve-withdraw-fee';
import {
  CreateWithdrawFeeCouponDto,
  UpdateWithdrawFeeCouponDto,
} from './dto/withdraw-fee-coupon.dto';
import { AdminActivityService } from '../activity/admin-activity.service';
import { AdminActor } from '../activity/admin-activity.actor';
import { escapeRegexLiteral } from 'src/common/escape-regex';
import { roleHasAccess } from '../user-admin/schemas/user-admin.schema';
import type {
  AdminV2FeeCouponSummaryItem,
  AdminV2FeeCouponsCounts,
  AdminV2FeeCouponsSummary,
  AdminV2SummaryResponse,
} from '@gogocash/contracts';
import { cutMoneyToMinor } from 'src/withdraw/cut-money';
import { WithdrawFeeCouponRedemption } from 'src/withdraw/schemas/withdraw-fee-coupon-redemption.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';
import { bangkokRewardPeriods } from '../rewards/rewards-summary';
import {
  assertCanMutateGlobal,
  assertInScope,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import {
  ADMIN_V2_SUMMARY_MAX_TIME_MS,
  adminV2SummaryBlock,
  thbSummaryTotal,
} from '../summary/admin-v2-summary';

type CouponPrivilegeShape = {
  discount_mode: WithdrawFeeDiscountMode;
  discount_value: number;
  unlimited_quantity: boolean;
};

type FeeCouponListStatus =
  'Disabled' | 'Scheduled' | 'Expired' | 'Exhausted' | 'Active';

type FeeCouponStatusRow = {
  disabled?: boolean;
  start_at: Date;
  end_at: Date;
  quantity?: number;
  quantity_used: number;
  unlimited_quantity: boolean;
};

type FeeCouponUseRow = {
  coupon_id: Types.ObjectId;
  withdraw_id: Types.ObjectId;
  discount_amount?: unknown;
  createdAt: Date;
};

/**
 * #4361: the status word the admin coupon list shows for a coupon
 * (`getWithdrawFeeCouponStatus` in apps/admin WithdrawFeeCouponTable.tsx),
 * with the same tests in the same order. The page 49 frames count Live as
 * `Active` and Ended as `Expired`, so each frame is the rows that read so.
 */
export function feeCouponListStatus(
  row: FeeCouponStatusRow,
  now: Date,
): FeeCouponListStatus {
  if (row.disabled) return 'Disabled';
  if (now.getTime() < new Date(row.start_at).getTime()) return 'Scheduled';
  if (now.getTime() > new Date(row.end_at).getTime()) return 'Expired';
  if (
    !row.unlimited_quantity &&
    row.quantity !== undefined &&
    row.quantity_used >= row.quantity
  ) {
    return 'Exhausted';
  }
  return 'Active';
}

/**
 * #4361: the one market the coupon list and its frames show. A fee coupon
 * applies to the bank-transfer fee, and today only Thailand has the bank
 * rail (`COMPILED_COUNTRIES` in @gogocash/contracts), so the uses and the
 * THB they waive are Thai. An admin whose markets leave out TH is refused
 * before any read or write, like the referral payout ledger.
 */
const FEE_COUPON_MARKET = 'TH';

/**
 * #4361: the coupon list's filter for its search, shared by the rows
 * (`list`) and the frames (`summary`) so the two cannot drift: trimmed, cut
 * at 100 characters, escaped, any case, in the code or the name.
 */
function couponListFilter(search?: string): Record<string, unknown> {
  const filter: Record<string, unknown> = {};
  if (search?.trim()) {
    const q = escapeRegexLiteral(search.trim().slice(0, 100));
    filter.$or = [
      { code: mongoose.trusted({ $regex: q, $options: 'i' }) },
      { name: mongoose.trusted({ $regex: q, $options: 'i' }) },
    ];
  }
  return filter;
}

@Injectable()
export class WithdrawFeeCouponsService {
  private readonly logger = new Logger(WithdrawFeeCouponsService.name);

  constructor(
    @InjectModel(WithdrawFeeCoupon.name)
    private readonly couponModel: Model<WithdrawFeeCoupon>,
    private readonly adminActivity: AdminActivityService,
    @InjectConnection()
    private readonly connection: Connection,
    /*
     * #4361: the page 49 frames read the coupons' standing uses and their
     * withdrawals' currency. Optional so the existing specs build the
     * service as before; AdminModule registers both, and the summary
     * refuses to answer without them.
     */
    @Optional()
    @InjectModel(WithdrawFeeCouponRedemption.name)
    private readonly redemptionModel?: Model<WithdrawFeeCouponRedemption>,
    @Optional()
    @InjectModel(Withdraw.name)
    private readonly withdrawModel?: Model<Withdraw>,
  ) {}

  async list(
    params: { page?: number; limit?: number; search?: string },
    access: AdminGeoAccess,
  ) {
    assertInScope([FEE_COUPON_MARKET], access.countrySet);
    const page = Math.max(1, Number(params.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(params.limit) || 20));
    const skip = (page - 1) * limit;
    const filter = couponListFilter(params.search);
    const [data, total] = await Promise.all([
      this.couponModel
        .find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      this.couponModel.countDocuments(filter),
    ]);
    return { data, total, page, limit };
  }

  /**
   * #4361 (BE-02, page 49): `GET /admin/withdraw-fee-coupons/summary`, the
   * frames above this list for its own search (paging ignored). Live and
   * Ended count the listed coupons whose status word is Active or Expired.
   * A use is a standing redemption: written with its withdrawal and deleted
   * when that withdrawal is rejected or returned
   * (`releaseWithdrawReservation`), so the uses are what the list's Used
   * column counts. The month is the Bangkok calendar month of `now`. A THB
   * use is cut to whole satang before it is added; a use whose withdrawal
   * is in another currency, or cannot be read, counts but adds nothing to a
   * THB total. The uses whose withdrawal cannot be read are logged as one
   * warning with their count only. Every read is bounded at 5 s, and a
   * timeout fails the call.
   * Thailand only, like the list: an admin whose markets leave out TH is
   * refused before any read.
   */
  async summary(
    search: string | undefined,
    now: Date,
    access: AdminGeoAccess,
  ): Promise<AdminV2SummaryResponse<AdminV2FeeCouponsSummary>> {
    assertInScope([FEE_COUPON_MARKET], access.countrySet);
    const redemptionModel = this.redemptionModel;
    const withdrawModel = this.withdrawModel;
    if (!redemptionModel || !withdrawModel) {
      throw new Error(
        'The fee coupon uses cannot be read: a model is not injected.',
      );
    }
    const coupons = (await this.couponModel
      .find(
        couponListFilter(search),
        'disabled start_at end_at quantity quantity_used unlimited_quantity',
      )
      .lean()
      .maxTimeMS(ADMIN_V2_SUMMARY_MAX_TIME_MS)
      .exec()) as unknown as Array<
      FeeCouponStatusRow & { _id: Types.ObjectId }
    >;
    const counts: AdminV2FeeCouponsCounts = {
      live: 0,
      ended: 0,
      used_this_month: 0,
    };
    const usedThisMonth = new Map<string, number>();
    const waivedSatang = new Map<string, number>();
    for (const coupon of coupons) {
      const status = feeCouponListStatus(coupon, now);
      if (status === 'Active') counts.live += 1;
      if (status === 'Expired') counts.ended += 1;
      usedThisMonth.set(String(coupon._id), 0);
      waivedSatang.set(String(coupon._id), 0);
    }
    const uses =
      coupons.length === 0
        ? []
        : ((await redemptionModel
            .find(
              {
                coupon_id: mongoose.trusted({
                  $in: coupons.map((coupon) => coupon._id),
                }),
              },
              'coupon_id withdraw_id discount_amount createdAt',
            )
            .lean()
            .maxTimeMS(ADMIN_V2_SUMMARY_MAX_TIME_MS)
            .exec()) as unknown as FeeCouponUseRow[]);
    const withdrawals =
      uses.length === 0
        ? []
        : ((await withdrawModel
            .find(
              {
                _id: mongoose.trusted({
                  $in: uses.map((use) => use.withdraw_id),
                }),
              },
              'currency',
            )
            .lean()
            .maxTimeMS(ADMIN_V2_SUMMARY_MAX_TIME_MS)
            .exec()) as unknown as Array<{ _id: unknown; currency?: unknown }>);
    const currencyOf = new Map(
      withdrawals.map((row): [string, unknown] => [
        String(row._id),
        row.currency,
      ]),
    );
    const { monthStart, nextMonthStart } = bangkokRewardPeriods(now);
    let monthSatang = 0;
    // Each use is written in its withdrawal's transaction and no API code
    // path deletes a withdrawal, so a use whose withdrawal the read did not
    // return is a data fault or a read gone wrong (#4744 review LOW-3).
    let unreadUses = 0;
    for (const use of uses) {
      const couponId = String(use.coupon_id);
      if (!currencyOf.has(String(use.withdraw_id))) unreadUses += 1;
      const time = new Date(use.createdAt).getTime();
      const satang =
        currencyOf.get(String(use.withdraw_id)) === 'THB' &&
        typeof use.discount_amount === 'number'
          ? cutMoneyToMinor(use.discount_amount)
          : 0;
      waivedSatang.set(couponId, (waivedSatang.get(couponId) ?? 0) + satang);
      if (time >= monthStart.getTime() && time < nextMonthStart.getTime()) {
        usedThisMonth.set(couponId, (usedThisMonth.get(couponId) ?? 0) + 1);
        counts.used_this_month += 1;
        monthSatang += satang;
      }
    }
    if (unreadUses > 0) {
      // A count only: no coupon, use, withdrawal or member id, and no amount.
      this.logger.warn(
        `${unreadUses} fee coupon use(s) have no readable withdrawal; they count but add nothing to a THB total.`,
      );
    }
    const items: Record<string, AdminV2FeeCouponSummaryItem> = {};
    for (const [couponId, used] of usedThisMonth) {
      items[couponId] = {
        counts: { used_this_month: used },
        totals: {
          waived: thbSummaryTotal((waivedSatang.get(couponId) ?? 0) / 100),
        },
      };
    }
    return adminV2SummaryBlock(
      {
        counts,
        totals: { waived_this_month: thbSummaryTotal(monthSatang / 100) },
        items,
      },
      now,
    );
  }

  /**
   * #4361: create, and `update` below (an edit, or a switch off through
   * `disabled`), refuse by the caller's scope before any read, transaction
   * or activity row. Never a country team, TH included (the global-write
   * rule, as before), and never an admin whose markets leave out Thailand,
   * as on the list. So head office and a region that includes TH write.
   */
  async create(
    dto: CreateWithdrawFeeCouponDto,
    actor: AdminActor,
    access: AdminGeoAccess,
  ) {
    assertCanMutateGlobal(access);
    assertInScope([FEE_COUPON_MARKET], access.countrySet);
    this.assertCanMutateCoupons(actor);
    this.assertDiscountValue(dto.discount_mode, dto.discount_value);
    const unlimited = dto.unlimited_quantity ?? true;
    this.assertQuantity(unlimited, dto.quantity);
    this.assertUsagePerUser(dto.usage_per_user ?? 1);
    const discountValue =
      dto.discount_mode === 'waive' ? 0 : Number(dto.discount_value ?? 0);
    this.assertActorMayManagePrivilege(actor, {
      discount_mode: dto.discount_mode,
      discount_value: discountValue,
      unlimited_quantity: unlimited,
    });

    const code = normalizeWithdrawFeeCouponCode(dto.code);
    const startAt = new Date(dto.start_at);
    const endAt = new Date(dto.end_at);
    if (!(startAt < endAt)) {
      throw new BadRequestException('start_at must be before end_at');
    }

    const payload = {
      code,
      name: dto.name.trim(),
      description: dto.description?.trim() || undefined,
      discount_mode: dto.discount_mode,
      discount_value: discountValue,
      currency: (dto.currency || 'THB').toUpperCase(),
      start_at: startAt,
      end_at: endAt,
      disabled: dto.disabled ?? false,
      quantity: unlimited ? undefined : dto.quantity,
      quantity_used: 0,
      unlimited_quantity: unlimited,
      usage_per_user: dto.usage_per_user ?? 1,
      applies_to: dto.applies_to?.length ? dto.applies_to : ['bank_transfer'],
      min_withdraw_amount: dto.min_withdraw_amount,
    };

    let session: ClientSession | undefined;
    try {
      session = await this.connection.startSession();
      let createdObj: Record<string, unknown> | undefined;
      await session.withTransaction(async () => {
        const created = await this.couponModel.create([payload], { session });
        const doc = Array.isArray(created) ? created[0] : created;
        createdObj = doc.toObject() as unknown as Record<string, unknown>;
        await this.adminActivity.appendRequired(
          {
            actor_type: 'admin',
            actor_id: actor.id,
            actor_label: actor.label,
            action: 'fee_coupon.created',
            entity_type: 'withdraw_fee_coupon',
            entity_id: String(createdObj._id),
            summary: `Created fee coupon ${code}`,
            metadata: {
              code,
              discount_mode: dto.discount_mode,
              currency: createdObj.currency,
            },
          },
          session!,
        );
      });
      return createdObj!;
    } catch (error: unknown) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        (error as { code?: number }).code === 11000
      ) {
        throw new ConflictException(`Coupon code ${code} already exists`);
      }
      throw error;
    } finally {
      await session?.endSession();
    }
  }

  /** #4361: the scope rules of `create`, first. */
  async update(
    id: string,
    dto: UpdateWithdrawFeeCouponDto,
    actor: AdminActor,
    access: AdminGeoAccess,
  ) {
    assertCanMutateGlobal(access);
    assertInScope([FEE_COUPON_MARKET], access.countrySet);
    this.assertCanMutateCoupons(actor);
    if (!Types.ObjectId.isValid(id)) {
      throw new BadRequestException('Invalid coupon id');
    }

    let session: ClientSession | undefined;
    try {
      session = await this.connection.startSession();
      let updated: Record<string, unknown> | undefined;
      await session.withTransaction(async () => {
        const existing = await this.couponModel.findById(id, null, {
          session,
        });
        if (!existing) {
          throw new NotFoundException('Coupon not found');
        }

        const discountMode = dto.discount_mode ?? existing.discount_mode;
        const discountValue =
          dto.discount_value !== undefined
            ? dto.discount_value
            : dto.discount_mode === 'waive'
              ? 0
              : existing.discount_value;
        this.assertDiscountValue(discountMode, discountValue);

        const nextUnlimited =
          dto.unlimited_quantity !== undefined
            ? dto.unlimited_quantity
            : existing.unlimited_quantity;
        const nextQuantity =
          dto.quantity !== undefined ? dto.quantity : existing.quantity;
        this.assertQuantity(nextUnlimited, nextQuantity);
        // #5216: an Admin may switch off any coupon. A write that only
        // switches it off skips the Super Admin rule; switching on, and a
        // write that sends any other key, keep it.
        if (!this.isSwitchOffOnly(dto)) {
          this.assertActorMayManagePrivilege(actor, {
            discount_mode: discountMode,
            discount_value:
              discountMode === 'waive' ? 0 : Number(discountValue ?? 0),
            unlimited_quantity: nextUnlimited,
          });
        }

        if (dto.start_at || dto.end_at) {
          const startAt = new Date(dto.start_at ?? existing.start_at);
          const endAt = new Date(dto.end_at ?? existing.end_at);
          if (!(startAt < endAt)) {
            throw new BadRequestException('start_at must be before end_at');
          }
          existing.start_at = startAt;
          existing.end_at = endAt;
        }

        if (dto.name !== undefined) existing.name = dto.name.trim();
        if (dto.description !== undefined) {
          existing.description = dto.description.trim() || undefined;
        }
        if (dto.discount_mode !== undefined) {
          existing.discount_mode = dto.discount_mode;
        }
        if (dto.discount_value !== undefined) {
          existing.discount_value =
            discountMode === 'waive' ? 0 : Number(dto.discount_value);
        } else if (dto.discount_mode === 'waive') {
          existing.discount_value = 0;
        }
        if (dto.currency !== undefined) {
          existing.currency = dto.currency.toUpperCase();
        }
        if (dto.disabled !== undefined) existing.disabled = dto.disabled;
        if (dto.unlimited_quantity !== undefined) {
          existing.unlimited_quantity = dto.unlimited_quantity;
        }
        if (dto.quantity !== undefined) existing.quantity = dto.quantity;
        if (dto.usage_per_user !== undefined) {
          this.assertUsagePerUser(dto.usage_per_user);
          existing.usage_per_user = dto.usage_per_user;
        }
        if (dto.applies_to !== undefined) existing.applies_to = dto.applies_to;
        if (dto.min_withdraw_amount !== undefined) {
          existing.min_withdraw_amount = dto.min_withdraw_amount;
        }

        await existing.save({ session });
        updated = existing.toObject() as unknown as Record<string, unknown>;
        await this.adminActivity.appendRequired(
          {
            actor_type: 'admin',
            actor_id: actor.id,
            actor_label: actor.label,
            action: 'fee_coupon.updated',
            entity_type: 'withdraw_fee_coupon',
            entity_id: String(existing._id),
            summary: `Updated fee coupon ${existing.code}`,
            metadata: {
              code: existing.code,
              disabled: existing.disabled,
              discount_mode: existing.discount_mode,
            },
          },
          session!,
        );
      });
      return updated!;
    } finally {
      await session?.endSession();
    }
  }

  private assertCanMutateCoupons(actor: AdminActor): void {
    if (!roleHasAccess(actor.role, 'approver')) {
      throw new ForbiddenException(
        "You don't have permission to manage withdraw fee coupons.",
      );
    }
  }

  /**
   * Approvers may manage bounded percent coupons only (< 100%).
   * Unlimited inventory, waive, 100% percent, and any fixed discount require
   * superadmin — fixed values are capped to baseFee at redeem time, so a
   * large fixed coupon is a de-facto full waive.
   *
   * #5216: a write that only switches a coupon off skips this check (see
   * `update`).
   */
  private assertActorMayManagePrivilege(
    actor: AdminActor,
    shape: CouponPrivilegeShape,
  ): void {
    if (roleHasAccess(actor.role, 'superadmin')) {
      return;
    }
    if (this.isElevatedCouponPrivilege(shape)) {
      throw new ForbiddenException(
        'Unlimited, waive, fixed, and 100% fee coupons require a superadmin.',
      );
    }
  }

  private isElevatedCouponPrivilege(shape: CouponPrivilegeShape): boolean {
    if (shape.unlimited_quantity) return true;
    if (shape.discount_mode === 'waive') return true;
    if (shape.discount_mode === 'fixed') return true;
    if (shape.discount_mode === 'percent' && shape.discount_value >= 100) {
      return true;
    }
    return false;
  }

  /**
   * #5216: true when this write only switches the coupon off: `disabled` is
   * true and no other key carries a value. It is judged on the keys the body
   * sent, never on whether a value equals the stored one, so a write that
   * skips the Super Admin rule can change nothing but `disabled`. A key sent
   * as null counts as sent.
   */
  private isSwitchOffOnly(dto: UpdateWithdrawFeeCouponDto): boolean {
    if (dto.disabled !== true) return false;
    return Object.entries(dto).every(
      ([key, value]) => key === 'disabled' || value === undefined,
    );
  }

  private assertDiscountValue(
    mode: WithdrawFeeDiscountMode,
    value: number | undefined,
  ): void {
    if (mode === 'waive') {
      return;
    }
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      throw new BadRequestException(
        'discount_value is required for fixed/percent modes',
      );
    }
    if (mode === 'percent' && value > 100) {
      throw new BadRequestException('percent discount_value cannot exceed 100');
    }
  }

  private assertQuantity(
    unlimited: boolean,
    quantity: number | undefined,
  ): void {
    if (unlimited) {
      return;
    }
    if (
      typeof quantity !== 'number' ||
      !Number.isInteger(quantity) ||
      quantity < 1
    ) {
      throw new BadRequestException(
        'quantity must be a positive integer when unlimited_quantity is false',
      );
    }
  }

  private assertUsagePerUser(value: number): void {
    if (!Number.isInteger(value) || value < 1 || value > 1000) {
      throw new BadRequestException(
        'usage_per_user must be an integer between 1 and 1000',
      );
    }
  }
}
