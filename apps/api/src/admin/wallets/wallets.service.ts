import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Types } from 'mongoose';

import { CANONICAL_APPROVED_CONVERSION_STATUS } from 'src/common/conversion-status';
import { escapeRegexLiteral } from 'src/common/escape-regex';
import { requireTrimmedString } from 'src/common/mongo-query';
import { cutMoney2 } from 'src/withdraw/cut-money';
import { WithdrawService } from 'src/withdraw/withdraw.service';

import { AdminActor } from '../activity/admin-activity.actor';
import { AdminActivityService } from '../activity/admin-activity.service';
import {
  readCompensationNotForOrder,
  readCompensationOrderInput,
  sendsNotForOrderMark,
  type CompensationOrderRecord,
} from '../rewards/compensation-order';
import {
  normalizeRewardFields,
  requireRewardAmount,
} from '../rewards/reward-record';
import {
  HQ_ACCESS,
  assertInScope,
  isEmptyCountryAssignment,
  marketCodesOf,
  mergeMarketScope,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import {
  CASHBACK_REQUEST_PENDING_STATUS,
  EXTRA_CASHBACK_OFFER_NAME,
  cashbackRequestResolvedStatus,
  normalizeCashbackRequestReason,
  requireCashbackRequestAction,
  requireCashbackRequestConversionId,
} from './cashback-request-scope';
import {
  ResolveCashbackRequestDto,
  WALLET_FREEZE_REASON_MAX,
  WALLET_FREEZE_REASON_MIN,
  WalletAdjustDto,
  WalletFreezeDto,
} from './dto/wallet.dto';
import { type WalletAdjustmentEffect } from './wallet-adjustment-command';
import {
  mongoWalletsAdapterFromLegacyArgs,
  mongoWalletsAdapterFromLegacyFields,
} from './wallets.mongo.adapter';
import { isWalletsPort, WalletsPort } from './wallets.port';

const WALLET_FREEZE_ACTIONS = ['wallet.frozen', 'wallet.unfrozen'] as const;

function requireWalletFreezeReason(raw: unknown): string {
  const reason = typeof raw === 'string' ? raw.trim() : '';
  if (
    reason.length < WALLET_FREEZE_REASON_MIN ||
    reason.length > WALLET_FREEZE_REASON_MAX
  ) {
    throw new BadRequestException(
      `reason must be between ${WALLET_FREEZE_REASON_MIN} and ${WALLET_FREEZE_REASON_MAX} characters`,
    );
  }
  return reason;
}

@Injectable()
export class WalletsService {
  private readonly wallets?: WalletsPort;
  private readonly adminActivity: AdminActivityService;
  private readonly withdrawService: WithdrawService;

  constructor(
    port: WalletsPort,
    adminActivity: AdminActivityService,
    withdrawService: WithdrawService,
  );
  constructor(
    userModel: unknown,
    conversionModel: unknown,
    withdrawModel: unknown,
    walletAdjustmentModel: unknown,
    adminActivity: AdminActivityService,
    withdrawService: WithdrawService,
    connection: unknown,
    offerModel?: unknown,
    missionOrderModel?: unknown,
    rewardKeyRefusalModel?: unknown,
    rewardKeyReleaseModel?: unknown,
  );
  constructor(
    @Inject(WalletsPort) portOrUserModel: WalletsPort | unknown,
    @Optional()
    @Inject(AdminActivityService)
    adminActivityOrConversion?: AdminActivityService | unknown,
    @Optional()
    @Inject(WithdrawService)
    withdrawServiceOrWithdraw?: WithdrawService | unknown,
    ...legacyArgs: unknown[]
  ) {
    if (isWalletsPort(portOrUserModel)) {
      this.wallets = portOrUserModel;
      this.adminActivity = adminActivityOrConversion as AdminActivityService;
      this.withdrawService = withdrawServiceOrWithdraw as WithdrawService;
    } else {
      const legacy = mongoWalletsAdapterFromLegacyArgs([
        portOrUserModel,
        adminActivityOrConversion,
        withdrawServiceOrWithdraw,
        ...legacyArgs,
      ]);
      this.wallets = legacy.adapter;
      this.adminActivity = legacy.adminActivity;
      this.withdrawService = legacy.withdrawService as WithdrawService;
    }
  }

  private port(): WalletsPort {
    if (this.wallets) return this.wallets;
    return mongoWalletsAdapterFromLegacyFields(
      this as unknown as Record<string, unknown>,
    );
  }

  async findAll(
    query: { page?: string; limit?: string; search?: string },
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
    const skip = (page - 1) * limit;
    if (isEmptyCountryAssignment(access.countrySet)) {
      return {
        data: [],
        meta: { total: 0, page, limit, totalPages: 0 },
      };
    }

    const filter: Record<string, any> = {};
    const search = String(query.search ?? '').trim();
    if (search.length > 100) {
      throw new BadRequestException('search must not exceed 100 characters');
    }
    if (search) {
      const escapedSearch = escapeRegexLiteral(search);
      filter.$or = [
        { email: { $regex: escapedSearch, $options: 'i' } },
        { username: { $regex: escapedSearch, $options: 'i' } },
      ];
    }

    const scopedFilter = mergeMarketScope(filter, access.countrySet);
    const { users, total } = await this.port().findUsersPage({
      filter: scopedFilter,
      skip,
      limit,
    });

    const data = users.map((u) => ({
      _id: u._id?.toString(),
      email: u.email ?? '',
      username: u.username ?? '',
      country: u.country ?? '',
      wallet_frozen: u.wallet_frozen ?? false,
      createdAt: u.createdAt,
    }));

    return {
      data,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  async findOne(userId: string, access: AdminGeoAccess = HQ_ACCESS) {
    if (!Types.ObjectId.isValid(userId)) {
      throw new NotFoundException(`User ${userId} not found`);
    }

    const wallets: WalletsPort = this.port();
    const user = await wallets.findUserById(userId);
    if (!user) {
      throw new NotFoundException(`User ${userId} not found`);
    }
    assertInScope(marketCodesOf(user), access.countrySet);

    const objectId = new Types.ObjectId(userId);
    const [{ conversions, withdrawals }, balance] = await Promise.all([
      wallets.findUserActivityRecords(objectId),
      this.withdrawService.checkWithdraw(userId),
    ]);

    return {
      wallet: {
        userId: user._id?.toString(),
        userName: (user.username as string) ?? '',
        email: (user.email as string) ?? '',
        ggcBalance: 0,
        cashbackBalance: Number(balance.netAmountTHB ?? 0),
        pointsBalance: 0,
        status: user.wallet_frozen ? 'frozen' : 'active',
        lastActivity: user.updatedAt ?? user.createdAt ?? '',
      },
      recentTransactions: withdrawals,
      user: {
        _id: user._id?.toString(),
        email: user.email,
        username: user.username,
        country: user.country,
        wallet_frozen: user.wallet_frozen ?? false,
        wallet_frozen_at: user.wallet_frozen_at,
        wallet_frozen_by: user.wallet_frozen_by,
        createdAt: user.createdAt,
      },
      conversions,
      withdrawals,
    };
  }

  async getAdjustments(userId: string, access: AdminGeoAccess = HQ_ACCESS) {
    if (!Types.ObjectId.isValid(userId)) {
      throw new NotFoundException(`User ${userId} not found`);
    }

    const wallets: WalletsPort = this.port();
    const user = await wallets.findUserById(userId);
    if (!user) {
      throw new NotFoundException(`User ${userId} not found`);
    }
    assertInScope(marketCodesOf(user), access.countrySet);

    const data = await wallets.findWalletAdjustments(
      new Types.ObjectId(userId),
    );
    return { data };
  }

  async freeze(
    userId: string,
    dto: WalletFreezeDto,
    actor: AdminActor,
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    return this.changeFreezeState(userId, dto, actor, access, true);
  }

  async unfreeze(
    userId: string,
    dto: WalletFreezeDto,
    actor: AdminActor,
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    return this.changeFreezeState(userId, dto, actor, access, false);
  }

  private async changeFreezeState(
    userId: string,
    dto: WalletFreezeDto | undefined,
    actor: AdminActor,
    access: AdminGeoAccess,
    freeze: boolean,
  ) {
    const reason = requireWalletFreezeReason(dto?.reason);
    if (!Types.ObjectId.isValid(userId)) {
      throw new NotFoundException(`User ${userId} not found`);
    }

    const wallets: WalletsPort = this.port();
    const existing = await wallets.findUserById(userId);
    if (!existing) {
      throw new NotFoundException(`User ${userId} not found`);
    }
    assertInScope(marketCodesOf(existing), access.countrySet);

    const user = await wallets.changeFreezeState({
      userId,
      freeze,
      reason,
      now: new Date(),
      actor,
      access,
    });
    if (!user) {
      throw new ConflictException('The wallet change was not committed.');
    }
    return freeze
      ? {
          _id: String(user._id),
          wallet_frozen: user.wallet_frozen,
          wallet_frozen_at: user.wallet_frozen_at,
          wallet_frozen_by: user.wallet_frozen_by,
        }
      : {
          _id: String(user._id),
          wallet_frozen: user.wallet_frozen,
        };
  }

  async getFreezeLog(
    userId: string,
    query: { page?: string | number; limit?: string | number },
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    if (!Types.ObjectId.isValid(userId)) {
      throw new NotFoundException(`User ${userId} not found`);
    }
    const user = await this.port().findUserById(userId);
    if (!user) {
      throw new NotFoundException(`User ${userId} not found`);
    }
    assertInScope(marketCodesOf(user), access.countrySet);

    const history = await this.adminActivity.listEntityHistory({
      entity_type: 'user',
      entity_id: userId,
      actions: WALLET_FREEZE_ACTIONS,
      page: query?.page,
      limit: query?.limit,
    });

    const textOrNull = (value: unknown) =>
      typeof value === 'string' && value.trim() ? value : null;
    return {
      data: history.rows.map((row) => {
        const metadata = (row.metadata ?? {}) as Record<string, unknown>;
        return {
          occurred_at: row.occurred_at,
          action: row.action,
          reason: textOrNull(metadata.reason),
          actor_label: row.actor_label ?? null,
          actor_role: textOrNull(metadata.actor_role),
        };
      }),
      meta: {
        total: history.total,
        page: history.page,
        limit: history.limit,
        totalPages: Math.ceil(history.total / history.limit),
      },
    };
  }

  async adjust(
    userId: string,
    dto: WalletAdjustDto,
    actor: AdminActor,
    idempotencyKeyRaw?: string,
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    if (!Types.ObjectId.isValid(userId)) {
      throw new NotFoundException(`User ${userId} not found`);
    }

    const type = String(dto.type ?? '')
      .trim()
      .toLowerCase();
    if (type !== 'credit' && type !== 'debit') {
      throw new BadRequestException('type must be credit or debit');
    }
    const amount = Number(dto.amount);
    if (!Number.isFinite(amount) || amount <= 0 || amount > 100_000_000) {
      throw new BadRequestException(
        'amount must be positive and no greater than 100000000',
      );
    }
    const currency = String(dto.currency ?? 'USD')
      .trim()
      .toUpperCase();
    if (currency !== 'USD' && currency !== 'THB') {
      throw new BadRequestException('currency must be THB or USD');
    }
    const hasOrderFields = [
      dto.order_partner,
      dto.order_shop_offer_id,
      dto.order_number,
    ].some((value) => value !== undefined && value !== null);
    const wantsReward =
      dto.reward_kind !== undefined ||
      dto.reference !== undefined ||
      hasOrderFields ||
      sendsNotForOrderMark(dto.not_for_order);
    if (wantsReward && type !== 'credit') {
      throw new BadRequestException(
        'reward_kind and reference apply to credits only',
      );
    }
    const reward = wantsReward
      ? normalizeRewardFields({
          reward_kind: dto.reward_kind,
          reason: dto.reason,
          reference: dto.reference,
        })
      : undefined;
    if (reward) requireRewardAmount(amount);
    if (hasOrderFields && reward?.reward_kind !== 'compensation') {
      throw new BadRequestException({
        code: 'COMPENSATION_ORDER_FIELDS_UNEXPECTED',
        message: 'Only a compensation names an order. Nothing was credited.',
      });
    }
    const notForOrder = readCompensationNotForOrder({
      reward_kind: reward?.reward_kind,
      not_for_order: dto.not_for_order,
      reference: reward?.reference,
      order_partner: dto.order_partner,
      order_shop_offer_id: dto.order_shop_offer_id,
      order_number: dto.order_number,
    });
    const isCompensation = reward?.reward_kind === 'compensation';
    const needsOrder = isCompensation && !notForOrder;
    const wallets: WalletsPort = this.port();
    let compensationOrder: CompensationOrderRecord | null = null;
    if (needsOrder) {
      if (!wallets.hasCompensationDeps()) {
        throw new ServiceUnavailableException({
          code: 'COMPENSATION_CHECKS_UNAVAILABLE',
          message:
            'Compensation checks are unavailable right now. Nothing was credited.',
        });
      }
      const orderInput = readCompensationOrderInput(dto);
      if (orderInput) {
        compensationOrder = await wallets.resolveCompensationShop(orderInput);
      }
    }
    const reason = reward ? reward.reason : String(dto.reason ?? '').trim();
    if (!reason || reason.length > 500) {
      throw new BadRequestException(
        'reason must be between 1 and 500 characters',
      );
    }
    const idempotencyKey = requireTrimmedString(
      idempotencyKeyRaw,
      128,
      'Idempotency-Key header',
    );
    if (!/^[A-Za-z0-9._:-]+$/.test(idempotencyKey)) {
      throw new BadRequestException(
        'The Idempotency-Key header you provided is not valid.',
      );
    }
    const effect: WalletAdjustmentEffect = {
      type,
      amount,
      currency,
      reason,
      ...(reward ? { reward_kind: reward.reward_kind } : {}),
      ...(reward?.reference ? { reference: reward.reference } : {}),
      ...(compensationOrder ? { compensation_order: compensationOrder } : {}),
      ...(notForOrder ? { not_for_order: true as const } : {}),
    };

    const existing = await wallets.findUserById(userId);
    if (!existing) {
      throw new NotFoundException(`User ${userId} not found`);
    }
    assertInScope(marketCodesOf(existing), access.countrySet);

    return wallets.commitAdjustment({
      userId,
      effect,
      actor,
      idempotencyKey,
      refuseClosedAccount: true,
      refuseDisabledAccount: true,
      beforeWrite:
        type === 'debit'
          ? async () => {
              const balance = await this.withdrawService.checkWithdraw(userId);
              const available = Number(
                currency === 'THB' ? balance.netAmountTHB : balance.netAmount,
              );
              if (!Number.isFinite(available) || amount > available + 1e-6) {
                throw new ConflictException(
                  `Debit exceeds available balance (${cutMoney2(Math.max(0, available || 0)).toFixed(2)} ${currency})`,
                );
              }
            }
          : async (session) => {
              await wallets.assertRewardKeyAndCompensation({
                idempotencyKey,
                userId,
                needsOrder,
                compensationOrder,
                session,
              });
            },
      activity: (adjustmentId) => ({
        actor_type: 'admin',
        actor_id: actor.id,
        actor_label: actor.label,
        action: 'wallet.adjusted',
        entity_type: 'user',
        entity_id: userId,
        summary: `Wallet ${type} ${amount} ${currency}`,
        metadata: {
          adjustment_id: adjustmentId,
          type,
          amount,
          currency,
          reason,
          ...(reward
            ? {
                reward_kind: reward.reward_kind,
                reference: reward.reference ?? null,
              }
            : {}),
          ...(notForOrder ? { not_for_order: true } : {}),
          ...(compensationOrder
            ? {
                compensation_order: {
                  partner: compensationOrder.partner,
                  shop_offer_id: compensationOrder.shop_offer_id,
                  shop_name: compensationOrder.shop_name,
                  order_number: compensationOrder.order_number,
                },
              }
            : {}),
        },
      }),
    });
  }

  async resolveCashbackRequest(
    conversionIdRaw: unknown,
    dto: ResolveCashbackRequestDto,
    actor: AdminActor,
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    const conversionId = requireCashbackRequestConversionId(conversionIdRaw);
    const action = requireCashbackRequestAction(dto?.action);
    const reason = normalizeCashbackRequestReason(dto?.reason);
    const nextStatus = cashbackRequestResolvedStatus(
      action,
      CANONICAL_APPROVED_CONVERSION_STATUS,
    );
    const pendingRequestFilter = {
      conversion_id: conversionId,
      offer_name: EXTRA_CASHBACK_OFFER_NAME,
      conversion_status: CASHBACK_REQUEST_PENDING_STATUS,
    };
    const decision = {
      action,
      reason,
      admin_actor_id: actor.id,
      admin_actor_label: actor.label,
      resolved_at: new Date(),
    };

    const resolved = await this.port().resolveCashbackRequest({
      conversionId,
      action,
      nextStatus,
      decision,
      pendingRequestFilter,
      actor,
      access,
    });

    if (!resolved) {
      throw new ConflictException('The cashback decision was not committed.');
    }

    return {
      conversion_id: conversionId,
      conversion_status: String(resolved.conversion_status ?? nextStatus),
      offer_name: String(resolved.offer_name ?? EXTRA_CASHBACK_OFFER_NAME),
      payout: resolved.payout,
      currency: resolved.currency,
      user_id: resolved.user_id ? String(resolved.user_id) : undefined,
      resolved_at: decision.resolved_at,
    };
  }
}
