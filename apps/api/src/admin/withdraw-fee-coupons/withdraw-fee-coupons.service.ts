import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ClientSession, Connection, Model, Types } from 'mongoose';
import {
  WithdrawFeeCoupon,
  WithdrawFeeDiscountMode,
} from 'src/withdraw/schemas/withdraw-fee-coupon.schema';
import { normalizeWithdrawFeeCouponCode } from 'src/withdraw/resolve-withdraw-fee';
import {
  auditableCouponCode,
  DAILY_CHECKIN_COUPON_SOURCE,
} from 'src/withdraw/daily-checkin-coupon-issuer';
import {
  CreateWithdrawFeeCouponDto,
  UpdateWithdrawFeeCouponDto,
} from './dto/withdraw-fee-coupon.dto';
import { AdminActivityService } from '../activity/admin-activity.service';
import { AdminActor } from '../activity/admin-activity.actor';
import { escapeRegexLiteral } from 'src/common/escape-regex';
import { roleHasAccess } from '../user-admin/schemas/user-admin.schema';

/**
 * Admin list views. `admin` (the default) hides system-issued Daily Rewards
 * coupons so the operator list reads exactly as it did before they existed;
 * `daily_checkin` is the opt-in "System-issued (Daily Rewards)" view.
 */
const WITHDRAW_FEE_COUPON_LIST_SOURCES = ['admin', 'daily_checkin'] as const;
type WithdrawFeeCouponListSource =
  (typeof WITHDRAW_FEE_COUPON_LIST_SOURCES)[number];

function parseListSource(raw: unknown): WithdrawFeeCouponListSource {
  if (raw === undefined || raw === null || raw === '') {
    return 'admin';
  }
  if (
    typeof raw === 'string' &&
    (WITHDRAW_FEE_COUPON_LIST_SOURCES as readonly string[]).includes(raw)
  ) {
    return raw as WithdrawFeeCouponListSource;
  }
  throw new BadRequestException(
    `source must be one of: ${WITHDRAW_FEE_COUPON_LIST_SOURCES.join(', ')}`,
  );
}

/**
 * A system-issued coupon's terms are fixed at issue (one use, one member,
 * lane currency, D6 expiry) and back the reconciliation invariant "coupons
 * issued = completed cycles, redemptions <= issued". Operators may only
 * disable or re-enable one — the incident revoke path.
 */
const SYSTEM_COUPON_EDITABLE_FIELDS = new Set(['disabled']);

type CouponPrivilegeShape = {
  discount_mode: WithdrawFeeDiscountMode;
  discount_value: number;
  unlimited_quantity: boolean;
};

@Injectable()
export class WithdrawFeeCouponsService {
  constructor(
    @InjectModel(WithdrawFeeCoupon.name)
    private readonly couponModel: Model<WithdrawFeeCoupon>,
    private readonly adminActivity: AdminActivityService,
    @InjectConnection()
    private readonly connection: Connection,
  ) {}

  async list(params: {
    page?: number;
    limit?: number;
    search?: string;
    source?: string;
  }) {
    const source = parseListSource(params.source);
    const page = Math.max(1, Number(params.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(params.limit) || 20));
    const skip = (page - 1) * limit;
    const filter: Record<string, unknown> = {
      source:
        source === 'daily_checkin'
          ? DAILY_CHECKIN_COUPON_SOURCE
          : { $ne: DAILY_CHECKIN_COUPON_SOURCE },
    };
    if (params.search?.trim()) {
      const q = escapeRegexLiteral(params.search.trim().slice(0, 100));
      filter.$or = [
        { code: { $regex: q, $options: 'i' } },
        { name: { $regex: q, $options: 'i' } },
      ];
    }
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

  async create(dto: CreateWithdrawFeeCouponDto, actor: AdminActor) {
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

  async update(id: string, dto: UpdateWithdrawFeeCouponDto, actor: AdminActor) {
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
        this.assertSystemCouponEdit(existing.source, dto, actor);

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
        this.assertActorMayManagePrivilege(actor, {
          discount_mode: discountMode,
          discount_value:
            discountMode === 'waive' ? 0 : Number(discountValue ?? 0),
          unlimited_quantity: nextUnlimited,
        });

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
        // A system-issued code is a bearer secret the issuer never writes to
        // the activity trail; the row names the coupon by entity_id instead.
        // The Daily Rewards label follows the coupon's own source: an admin
        // may author a code with the system shape, which only hides the code.
        const systemIssued = existing.source === DAILY_CHECKIN_COUPON_SOURCE;
        const auditCode = auditableCouponCode(existing.code, existing.source);
        await this.adminActivity.appendRequired(
          {
            actor_type: 'admin',
            actor_id: actor.id,
            actor_label: actor.label,
            action: 'fee_coupon.updated',
            entity_type: 'withdraw_fee_coupon',
            entity_id: String(existing._id),
            summary: systemIssued
              ? 'Updated a Daily Rewards fee coupon'
              : auditCode !== undefined
                ? `Updated fee coupon ${auditCode}`
                : 'Updated fee coupon',
            metadata: {
              ...(auditCode !== undefined ? { code: auditCode } : {}),
              ...(systemIssued ? { source: DAILY_CHECKIN_COUPON_SOURCE } : {}),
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

  /**
   * Only a superadmin may enable or disable a system-issued Daily Rewards
   * coupon (owner 2026-09-27). The rule follows the coupon's source, so it
   * holds even if a future issuer writes a shape that is not elevated.
   */
  private assertSystemCouponEdit(
    source: string | undefined,
    dto: UpdateWithdrawFeeCouponDto,
    actor: AdminActor,
  ): void {
    if (source !== DAILY_CHECKIN_COUPON_SOURCE) {
      return;
    }
    if (!roleHasAccess(actor.role, 'superadmin')) {
      throw new ForbiddenException(
        'Only a superadmin can enable or disable system-issued Daily Rewards coupons.',
      );
    }
    const changed = Object.entries(dto)
      .filter(([, value]) => value !== undefined)
      .map(([key]) => key);
    if (changed.some((key) => !SYSTEM_COUPON_EDITABLE_FIELDS.has(key))) {
      throw new BadRequestException(
        'System-issued Daily Rewards coupons can only be enabled or disabled.',
      );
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
