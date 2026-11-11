import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import mongoose, { ClientSession, Connection, Model, Types } from 'mongoose';
import { User } from 'src/user/schemas/user.schema';
import { NOT_MERGED, refuseIfMerged } from 'src/user/merged-account-lock';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { MissionOrder } from 'src/offer/schemas/missing-order.schema';
import { WalletAdjustment } from './schemas/wallet-adjustment.schema';
import {
  ResolveCashbackRequestDto,
  WALLET_FREEZE_REASON_MAX,
  WALLET_FREEZE_REASON_MIN,
  WalletAdjustDto,
  WalletFreezeDto,
} from './dto/wallet.dto';
import {
  CASHBACK_REQUEST_PENDING_STATUS,
  EXTRA_CASHBACK_OFFER_NAME,
  cashbackRequestResolvedStatus,
  normalizeCashbackRequestReason,
  requireCashbackRequestAction,
  requireCashbackRequestConversionId,
} from './cashback-request-scope';
import { CANONICAL_APPROVED_CONVERSION_STATUS } from 'src/common/conversion-status';
import { AdminActivityService } from '../activity/admin-activity.service';
import { AdminActor } from '../activity/admin-activity.actor';
import { assertNotOwnMemberCredit } from '../two-person-approval';
import { escapeRegexLiteral } from 'src/common/escape-regex';
import { WithdrawService } from 'src/withdraw/withdraw.service';
import { cutMoney2 } from 'src/withdraw/cut-money';
import { requireTrimmedString } from 'src/common/mongo-query';
import {
  normalizeRewardFields,
  requireRewardAmount,
} from '../rewards/reward-record';
import {
  assertCompensationAllowed,
  readCompensationNotForOrder,
  readCompensationOrderInput,
  sendsNotForOrderMark,
  resolveCompensationShop,
  type CompensationOrderRecord,
} from '../rewards/compensation-order';
import { assertRewardKeyOpen } from '../rewards/reward-key-release';
import {
  RewardKeyRefusal,
  RewardKeyRelease,
} from '../rewards/schemas/reward-key.schema';
import {
  commitWalletAdjustment,
  type WalletAdjustmentEffect,
} from './wallet-adjustment-command';
import {
  MEMBER_CREDIT_STATE_PROJECTION,
  closedAccountCreditRefusal,
  disabledAccountCreditRefusal,
  frozenWalletCreditRefusal,
  isAccountClosed,
  isAccountDisabled,
  isWalletFrozen,
} from './frozen-wallet-refusal';
import { parseUserIdFromAffSub1 } from 'src/withdraw/conversion-user-id.util';
import {
  HQ_ACCESS,
  activityGeoMetadata,
  assertInScope,
  isEmptyCountryAssignment,
  marketCodesOf,
  mergeMarketScope,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';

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

const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

/**
 * #5559 review Low 2: a row whose `user_id` and `aff_sub1` name different
 * members counts toward both balances (`buildApprovedUserConversionsFilter`),
 * so approving it would let both withdraw the same payout. The purchase
 * writer refuses the same row (`resolveConversionUserId`).
 */
function cashbackRequestOwnerConflict(): ConflictException {
  return new ConflictException({
    code: 'CASHBACK_REQUEST_OWNER_CONFLICT',
    message:
      'This cashback request names two different members (its user_id and its aff_sub1), so approving it would credit both. Nothing was credited. Reject it, or correct the member on the conversion first.',
  });
}

/** The fields of a cashback row the market check reads. */
type CashbackRequestScopeRow = {
  _id?: unknown;
  user_id?: unknown;
  aff_sub1?: unknown;
  market?: unknown;
};

/**
 * #5602: the members a cashback row names, as lowercase ids, as the
 * filter's ObjectId compares them: `direct` from its `user_id`, `tagged`
 * from its legacy `aff_sub1`, each '' when absent. Never throws, so the
 * market check can run before `cashbackRequestOwnerId` refuses two members.
 */
function cashbackRequestNamedMembers(row: {
  user_id?: unknown;
  aff_sub1?: unknown;
}): { direct: string; tagged: string } {
  const userId =
    row.user_id == null ? '' : String(row.user_id).trim().toLowerCase();
  return {
    direct: OBJECT_ID_HEX.test(userId) ? userId : '',
    tagged:
      typeof row.aff_sub1 === 'string'
        ? (parseUserIdFromAffSub1(row.aff_sub1)?.toLowerCase() ?? '')
        : '',
  };
}

/**
 * #5559: the member an approved cashback row counts toward
 * (`buildApprovedUserConversionsFilter`): its `user_id`, or the member its
 * legacy `aff_sub1` names. Two different members throw
 * `cashbackRequestOwnerConflict`; null when the row names no member.
 */
function cashbackRequestOwnerId(row: {
  user_id?: unknown;
  aff_sub1?: unknown;
}): Types.ObjectId | null {
  const { direct, tagged } = cashbackRequestNamedMembers(row);
  if (direct && tagged && direct !== tagged) {
    throw cashbackRequestOwnerConflict();
  }
  const owner = direct || tagged;
  return owner ? new Types.ObjectId(owner) : null;
}

@Injectable()
export class WalletsService {
  constructor(
    @InjectModel(User.name)
    private readonly userModel: Model<User>,
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
    @InjectModel(Withdraw.name)
    private readonly withdrawModel: Model<Withdraw>,
    @InjectModel(WalletAdjustment.name)
    private readonly walletAdjustmentModel: Model<WalletAdjustment>,
    private readonly adminActivity: AdminActivityService,
    private readonly withdrawService: WithdrawService,
    @InjectConnection() private readonly connection: Connection,
    // #3114: the partner catalogue (a compensation's shop offer ID) and the
    // missing-order claims (an open claim on the order). Optional so hand-built
    // specs keep compiling. A compensation without them fails closed with 503:
    // it never credits an order it could not check.
    @Optional()
    @InjectModel(Offer.name)
    private readonly offerModel?: Model<Offer>,
    @Optional()
    @InjectModel(MissionOrder.name)
    private readonly missionOrderModel?: Model<MissionOrder>,
    // #5484 review L1: the reward key store, read by every credit. Last and
    // TS-optional so hand-built specs still compile, but not @Optional(): a
    // module that does not register the schemas fails at boot. When either
    // model is missing anyway, every credit is refused (fail closed).
    @InjectModel(RewardKeyRefusal.name)
    private readonly rewardKeyRefusalModel?: Model<RewardKeyRefusal>,
    @InjectModel(RewardKeyRelease.name)
    private readonly rewardKeyReleaseModel?: Model<RewardKeyRelease>,
  ) {}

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
        { email: mongoose.trusted({ $regex: escapedSearch, $options: 'i' }) },
        {
          username: mongoose.trusted({ $regex: escapedSearch, $options: 'i' }),
        },
      ];
    }

    const scopedFilter = mergeMarketScope(filter, access.countrySet);

    const [users, total] = await Promise.all([
      this.userModel
        .find(scopedFilter)
        .select('email username country wallet_frozen createdAt')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean()
        .exec(),
      this.userModel.countDocuments(scopedFilter).exec(),
    ]);

    const data = users.map((u) => ({
      _id: u._id?.toString(),
      email: u.email ?? '',
      username: u.username ?? '',
      country: u.country ?? '',
      wallet_frozen: u.wallet_frozen ?? false,
      createdAt: (u as any).createdAt,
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

    const user = await this.userModel.findById(userId).lean().exec();
    if (!user) {
      throw new NotFoundException(`User ${userId} not found`);
    }
    assertInScope(marketCodesOf(user), access.countrySet);

    const objectId = new Types.ObjectId(userId);

    const [conversions, withdrawals, balance] = await Promise.all([
      this.conversionModel
        .find({ user_id: objectId })
        .sort({ datetime_conversion: -1 })
        .limit(20)
        .lean()
        .exec(),
      this.withdrawModel
        .find({ user_id: objectId })
        .sort({ createdAt: -1 })
        .limit(20)
        .lean()
        .exec(),
      this.withdrawService.checkWithdraw(userId),
    ]);

    return {
      wallet: {
        userId: user._id?.toString(),
        userName: user.username ?? '',
        email: user.email ?? '',
        ggcBalance: 0,
        cashbackBalance: Number(balance.netAmountTHB ?? 0),
        pointsBalance: 0,
        status: user.wallet_frozen ? 'frozen' : 'active',
        lastActivity: (user as any).updatedAt ?? (user as any).createdAt ?? '',
      },
      recentTransactions: withdrawals,
      user: {
        _id: user._id?.toString(),
        email: user.email,
        username: user.username,
        country: user.country,
        wallet_frozen: user.wallet_frozen ?? false,
        wallet_frozen_at: (user as any).wallet_frozen_at,
        // #3479: the admin id of the latest freeze. The reason is not here; it
        // lives in the freeze log (`GET :userId/freeze-log`).
        wallet_frozen_by: (user as any).wallet_frozen_by,
        createdAt: (user as any).createdAt,
      },
      conversions,
      withdrawals,
    };
  }

  async getAdjustments(userId: string, access: AdminGeoAccess = HQ_ACCESS) {
    if (!Types.ObjectId.isValid(userId)) {
      throw new NotFoundException(`User ${userId} not found`);
    }

    const user = await this.userModel.findById(userId).lean().exec();
    if (!user) {
      throw new NotFoundException(`User ${userId} not found`);
    }
    assertInScope(marketCodesOf(user), access.countrySet);

    const data = await this.walletAdjustmentModel
      .find({ user_id: new Types.ObjectId(userId) })
      .sort({ createdAt: -1 })
      .lean()
      .exec();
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

  /**
   * #3479: freeze or unfreeze with a required reason, as one conditional
   * transition plus its audit row, in one transaction.
   *
   *  - The reason is re-validated here (5-500 characters after trimming), so a
   *    bypassed validation pipe still writes nothing.
   *  - The update predicate names the current state (`wallet_frozen != true`
   *    to freeze, `== true` to unfreeze). Freezing a frozen wallet therefore
   *    matches nothing: 409, no re-stamp of `wallet_frozen_at`, no second log
   *    row. Two admins racing on one wallet get exactly one transition.
   *  - The activity row is written with `appendRequired` on the same session,
   *    so a lost audit write aborts the freeze instead of committing a silent
   *    compliance action.
   *  - The reason lives only in the activity row (`metadata.reason`), next to
   *    the admin's role and the member's market, which makes the row visible
   *    to market-scoped admins in Platform Activity. No new user column.
   */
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

    const existing = await this.userModel.findById(userId).lean().exec();
    if (!existing) {
      throw new NotFoundException(`User ${userId} not found`);
    }
    assertInScope(marketCodesOf(existing), access.countrySet);

    const now = new Date();
    const session = await this.connection.startSession();
    let committed: Record<string, unknown> | null = null;
    try {
      await session.withTransaction(async () => {
        // A retried transaction body starts clean.
        committed = null;
        // #4336 (#5199 review M2): a merged account's wallet is neither
        // frozen nor unfrozen; its money is on the kept account.
        const memberId = new Types.ObjectId(userId);
        const updated = (await this.userModel
          .findOneAndUpdate(
            freeze
              ? {
                  _id: memberId,
                  wallet_frozen: mongoose.trusted({ $ne: true }),
                  ...NOT_MERGED,
                }
              : { _id: memberId, wallet_frozen: true, ...NOT_MERGED },
            freeze
              ? {
                  $set: {
                    wallet_frozen: true,
                    wallet_frozen_at: now,
                    wallet_frozen_by: actor.id,
                  },
                }
              : { $set: { wallet_frozen: false } },
            { returnDocument: 'after', session },
          )
          .lean()
          .exec()) as unknown as Record<string, unknown> | null;
        if (!updated) {
          await refuseIfMerged(this.userModel, memberId, session);
          throw new ConflictException(
            freeze
              ? 'This wallet is already frozen. Nothing was changed.'
              : 'This wallet is not frozen. Nothing was changed.',
          );
        }

        await this.adminActivity.appendRequired(
          {
            actor_type: 'admin',
            actor_id: actor.id,
            actor_label: actor.label,
            action: freeze ? 'wallet.frozen' : 'wallet.unfrozen',
            entity_type: 'user',
            entity_id: userId,
            summary: freeze
              ? 'Froze customer wallet'
              : 'Unfroze customer wallet',
            metadata: {
              reason,
              actor_role: actor.role ?? null,
              ...activityGeoMetadata(
                marketCodesOf(updated as { market?: unknown }),
                access,
              ),
            },
          },
          session,
        );
        committed = updated;
      });
    } finally {
      await session.endSession();
    }

    const user = committed as Record<string, unknown> | null;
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

  /**
   * #3479: one member's freeze and unfreeze history, newest first.
   * Rows written before the reason was recorded return `reason: null` and
   * `actor_role: null`; the admin shows them as "Not recorded".
   */
  async getFreezeLog(
    userId: string,
    query: { page?: string | number; limit?: string | number },
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    if (!Types.ObjectId.isValid(userId)) {
      throw new NotFoundException(`User ${userId} not found`);
    }
    const user = await this.userModel.findById(userId).lean().exec();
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
    // #3483: a credit that names a reward_kind is the one reward record:
    // type, free-text reason, optional reference, at most 2 decimals. Debits
    // never carry reward fields. #3114: a compensation also names its order
    // through the three order fields, which count as reward fields here.
    const hasOrderFields = [
      dto.order_partner,
      dto.order_shop_offer_id,
      dto.order_number,
    ].some((value) => value !== undefined && value !== null);
    // #4179: the not-for-an-order mark is a reward field too; false is no mark.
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
    // #4179: a compensation marked not for an order names its support ticket
    // in `reference` and no order field, so it skips the order checks below.
    const notForOrder = readCompensationNotForOrder({
      reward_kind: reward?.reward_kind,
      not_for_order: dto.not_for_order,
      reference: reward?.reference,
      order_partner: dto.order_partner,
      order_shop_offer_id: dto.order_shop_offer_id,
      order_number: dto.order_number,
    });
    // #3114: a compensation's order is read and its shop resolved before the
    // write. The "needs an order" check runs inside the write, after the
    // replay check, so a command an older build wrote still replays.
    const isCompensation = reward?.reward_kind === 'compensation';
    const needsOrder = isCompensation && !notForOrder;
    const offerModel = this.offerModel;
    const missionOrderModel = this.missionOrderModel;
    let compensationOrder: CompensationOrderRecord | null = null;
    if (needsOrder) {
      if (!offerModel || !missionOrderModel) {
        throw new ServiceUnavailableException({
          code: 'COMPENSATION_CHECKS_UNAVAILABLE',
          message:
            'Compensation checks are unavailable right now. Nothing was credited.',
        });
      }
      const orderInput = readCompensationOrderInput(dto);
      if (orderInput) {
        compensationOrder = await resolveCompensationShop(
          offerModel,
          orderInput,
        );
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

    const existing = await this.userModel.findById(userId).lean().exec();
    if (!existing) {
      throw new NotFoundException(`User ${userId} not found`);
    }
    assertInScope(marketCodesOf(existing), access.countrySet);

    return commitWalletAdjustment(
      {
        userModel: this.userModel,
        walletAdjustmentModel: this.walletAdjustmentModel,
        connection: this.connection,
        adminActivity: this.adminActivity,
      },
      {
        userId,
        effect,
        actor,
        idempotencyKey,
        // #5376 (founder, 3 Nov 2026): every admin credit refuses a closed, a
        // disabled and a frozen account (frozen is the writer's own check).
        refuseClosedAccount: true,
        refuseDisabledAccount: true,
        beforeWrite:
          type === 'debit'
            ? async () => {
                const balance =
                  await this.withdrawService.checkWithdraw(userId);
                const available = Number(
                  currency === 'THB' ? balance.netAmountTHB : balance.netAmount,
                );
                if (!Number.isFinite(available) || amount > available + 1e-6) {
                  throw new ConflictException(
                    // #3106: the text prints the balance cut; the check is unchanged.
                    `Debit exceeds available balance (${cutMoney2(Math.max(0, available || 0)).toFixed(2)} ${currency})`,
                  );
                }
              }
            : async (session) => {
                // #5484 review L1: a released reward key never pays, on this
                // route too, nor a key recorded as refused for another
                // member. beforeWrite runs after the writer's member lock
                // (the row a release also locks) and its replay check, so a
                // key that already paid still replays its first answer.
                await assertRewardKeyOpen(
                  {
                    releases: this.rewardKeyReleaseModel,
                    refusals: this.rewardKeyRefusalModel,
                  },
                  idempotencyKey,
                  userId,
                  session,
                );
                if (!needsOrder) return;
                if (!compensationOrder || !offerModel || !missionOrderModel) {
                  throw new BadRequestException({
                    code: 'COMPENSATION_ORDER_REQUIRED',
                    message:
                      'A compensation must name its order: partner, shop offer ID and order number. Nothing was credited.',
                  });
                }
                await assertCompensationAllowed(
                  {
                    conversionModel: this.conversionModel,
                    walletAdjustmentModel: this.walletAdjustmentModel,
                    missionOrderModel,
                  },
                  {
                    userId: new Types.ObjectId(userId),
                    orderNumberKey: compensationOrder.order_number_key,
                  },
                  session,
                );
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
            // #4179: the reference above is then the support ticket.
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
      },
    );
  }

  /**
   * Resolve one pending "Extra cashback" request — approve credits the wallet.
   *
   * Replaces a Next.js mock that reported success and wrote nothing. Four
   * safety decisions, each pinned by a test in cashback-request-resolve.spec:
   *
   *  1. SCOPE. The update predicate requires
   *     `offer_name === EXTRA_CASHBACK_OFFER_NAME`. Authentication and even the
   *     superadmin tier are not enough authority to approve an arbitrary
   *     provider conversion by numeric id, because approving IS crediting.
   *  2. NO ARITHMETIC. `checkWithdraw` computes balance as an aggregation over
   *     approved conversions, so the credit is the status transition. The
   *     stored payout, currency and recipient are never read into a
   *     calculation and never written, which is why no float rounding or minor
   *     unit conversion appears here.
   *  3. IDEMPOTENCY. The predicate also requires `pending`, so it is its own
   *     retry fence: a replayed approve matches nothing and is reported as an
   *     already-resolved conflict carrying the current status, never as a
   *     second credit. This is why the route needs no Idempotency-Key header —
   *     neither client sends one.
   *  4. AMBIGUITY. `conversion_id` is NOT unique after the provider-identity
   *     migration, so several pending cashback rows can share one id. Which
   *     amount got approved would then be undefined behaviour; refuse instead.
   *  5. MEMBER STATE (#5559, founder decision A, 6 Nov 2026). Approving is an
   *     admin credit, so it follows #5376's rule for every admin credit: see
   *     `assertCashbackRequestOwnerOpen`. Reject is not a credit and is
   *     unaffected.
   *
   * The transition itself matches what an Involve postback and
   * `/admin/update-conversion` already perform, so no downstream pipeline sees
   * a state it does not already handle.
   */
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
    // Stamped on the row so a reviewer reading a credited conversion sees who
    // approved it without joining the activity log. The activity log remains
    // the append-only forensic record; this field is the row's own provenance.
    const decision = {
      action,
      reason,
      admin_actor_id: actor.id,
      admin_actor_label: actor.label,
      resolved_at: new Date(),
    };

    const session = await this.connection.startSession();
    let resolved: Record<string, unknown> | undefined;
    try {
      await session.withTransaction(async () => {
        // #5602: `conversion_id` is not unique, so the market is judged on the
        // pending row this decision changes, read with the update's filter.
        // With no pending row nothing is written, and the first cashback row
        // with that id decides, so a replay outside the admin's markets is
        // still refused instead of told that row's status.
        const pendingRequest = (await this.conversionModel
          .findOne(pendingRequestFilter)
          .session(session)
          .lean()
          .exec()) as unknown as CashbackRequestScopeRow | null;
        const scopedRequest =
          pendingRequest ??
          ((await this.conversionModel
            .findOne({
              conversion_id: conversionId,
              offer_name: EXTRA_CASHBACK_OFFER_NAME,
            })
            .session(session)
            .lean()
            .exec()) as unknown as CashbackRequestScopeRow | null);
        if (scopedRequest) {
          await this.assertCashbackRequestInScope(
            scopedRequest,
            access,
            session,
          );
        }

        const pendingMatches = await this.conversionModel
          .countDocuments(pendingRequestFilter)
          .session(session)
          .exec();
        if (pendingMatches > 1) {
          // #5602: every pending row passes the market check first, so an
          // admin outside any of them gets the 403 and never learns that a
          // second pending row shares the id.
          const pendingRequests = (await this.conversionModel
            .find(pendingRequestFilter)
            .session(session)
            .lean()
            .exec()) as unknown as CashbackRequestScopeRow[];
          for (const row of pendingRequests) {
            await this.assertCashbackRequestInScope(row, access, session);
          }
          throw new ConflictException({
            message:
              'Several pending cashback requests share that conversion id. ' +
              'Resolve them from the conversion records so the credited ' +
              'amount is unambiguous.',
            conversion_id: conversionId,
            pending_matches: pendingMatches,
          });
        }

        // #5602: the member read and the write are bound to the row the
        // market check read, so neither can reach another pending row.
        const decidedRequestFilter = pendingRequest
          ? { ...pendingRequestFilter, _id: pendingRequest._id }
          : pendingRequestFilter;

        if (action === 'approve') {
          await this.assertCashbackRequestOwnerOpen(
            decidedRequestFilter,
            session,
            actor,
          );
        }

        const updated = (await this.conversionModel
          .findOneAndUpdate(
            decidedRequestFilter,
            {
              $set: {
                conversion_status: nextStatus,
                'raw.cashback_request_decision': decision,
              },
            },
            { returnDocument: 'after', session },
          )
          .lean()
          .exec()) as unknown as Record<string, unknown> | null;
        if (!updated) {
          await this.refusePendingCashbackRequest(conversionId, session);
        }

        resolved = updated as Record<string, unknown>;
        await this.adminActivity.appendRequired(
          {
            actor_type: 'admin',
            actor_id: actor.id,
            actor_label: actor.label,
            action:
              action === 'approve'
                ? 'wallet.cashback_request_approved'
                : 'wallet.cashback_request_rejected',
            entity_type: 'conversion',
            entity_id: String(resolved._id ?? conversionId),
            summary:
              action === 'approve'
                ? `Approved a ${String(resolved.currency ?? '')} ${String(
                    resolved.payout ?? '',
                  )} cashback request and credited the wallet`.replace(
                    /\s+/g,
                    ' ',
                  )
                : `Rejected a ${String(resolved.currency ?? '')} ${String(
                    resolved.payout ?? '',
                  )} cashback request`.replace(/\s+/g, ' '),
            metadata: {
              conversion_id: conversionId,
              conversion_status: nextStatus,
              payout: resolved.payout,
              currency: resolved.currency,
              user_id: resolved.user_id ? String(resolved.user_id) : undefined,
              reason,
            },
          },
          session,
        );
      });
    } finally {
      await session.endSession();
    }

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

  /**
   * #5602: a cashback row is in the admin's markets only when every member it
   * names is: its `user_id` member and the member its legacy `aff_sub1`
   * names, since an approved row counts toward both balances
   * (`buildApprovedUserConversionsFilter`). The row's own `market` decides
   * only when it names no member, or for a named member whose row is
   * missing. Two different members are checked here, before
   * `cashbackRequestOwnerId` refuses them with a 409, so an admin outside
   * either one gets the 403 and learns nothing more about the row.
   */
  private async assertCashbackRequestInScope(
    row: CashbackRequestScopeRow,
    access: AdminGeoAccess,
    session: ClientSession,
  ): Promise<void> {
    const { direct, tagged } = cashbackRequestNamedMembers(row);
    const memberIds = [...new Set([direct, tagged].filter(Boolean))];
    if (memberIds.length === 0) {
      assertInScope(marketCodesOf(row), access.countrySet);
      return;
    }
    for (const memberId of memberIds) {
      const member = (await this.userModel
        .findById(memberId)
        .session(session)
        .lean()
        .exec()) as { market?: unknown } | null;
      assertInScope(marketCodesOf(member ?? row), access.countrySet);
    }
  }

  /**
   * #5559 (founder decision A, 6 Nov 2026): approving a pending "Extra
   * cashback" request credits the member, so it follows #5376's rule for
   * every admin credit. The member the approved row would count for is
   * locked inside the approve's own transaction, with the lock every other
   * admin credit takes (`$inc withdraw_lock_seq`; a merged account is not
   * locked and is refused), and a closed, a disabled or a frozen account is
   * refused, in that order, from the locked row. Anonymizing also sets
   * `disabled`, so an anonymized account reads as closed. It throws before
   * the status change, so a refusal writes nothing, and a disable, freeze or
   * closure that races the approve either waits for it or is seen here.
   *
   * The member is the one `buildApprovedUserConversionsFilter` counts an
   * approved row for: its `user_id`, or the member a legacy `aff_sub1`
   * names. A row whose two fields name different members would count for
   * both, so it gets 409 `CASHBACK_REQUEST_OWNER_CONFLICT` before any member
   * is read. A row that names no member, or a member row that does not exist,
   * gets the 404 a wallet adjustment gives a missing member
   * (`commitWalletAdjustment`). A row that is no longer pending is left to
   * the update, so a replayed approve still answers "already resolved".
   */
  private async assertCashbackRequestOwnerOpen(
    pendingRequestFilter: Record<string, unknown>,
    session: ClientSession,
    actor: AdminActor,
  ): Promise<void> {
    const pending = (await this.conversionModel
      .findOne(pendingRequestFilter, { user_id: 1, aff_sub1: 1 })
      .session(session)
      .lean()
      .exec()) as unknown as { user_id?: unknown; aff_sub1?: unknown } | null;
    if (!pending) return;

    const memberId = cashbackRequestOwnerId(pending);
    if (!memberId) throw new NotFoundException('User not found');
    const member = await this.userModel
      .findOneAndUpdate(
        { _id: memberId, ...NOT_MERGED },
        { $inc: { withdraw_lock_seq: 1 } },
        {
          returnDocument: 'after',
          session,
          // #5862 R-M1: the email too, for the own-account refusal below.
          projection: { ...MEMBER_CREDIT_STATE_PROJECTION, email: 1 },
        },
      )
      .lean()
      .exec();
    if (!member) {
      await refuseIfMerged(this.userModel, memberId, session);
      throw new NotFoundException(`User ${memberId.toHexString()} not found`);
    }
    // #5862 R-M1: never a credit to the approving admin's own member account.
    assertNotOwnMemberCredit({
      adminEmail: actor.email,
      memberEmail: (member as { email?: unknown }).email,
    });
    if (isAccountClosed(member)) throw closedAccountCreditRefusal();
    if (isAccountDisabled(member)) throw disabledAccountCreditRefusal();
    if (isWalletFrozen(member)) throw frozenWalletCreditRefusal();
  }

  /**
   * Explain why the scoped pending update matched nothing, and always throw.
   *
   * Split out so the caller's happy path stays readable, and so each refusal
   * is a distinct status the client can act on: 404 for an id that does not
   * exist, 409 naming the current status for a replay, and 409 for a
   * conversion outside this route's cashback-request scope.
   */
  private async refusePendingCashbackRequest(
    conversionId: number,
    session: ClientSession,
  ): Promise<never> {
    const existing = (await this.conversionModel
      .findOne({ conversion_id: conversionId })
      .select('_id conversion_id conversion_status offer_name')
      .session(session)
      .lean()
      .exec()) as unknown as Record<string, unknown> | null;

    if (!existing) {
      throw new NotFoundException(`Cashback request ${conversionId} not found`);
    }
    if (existing.offer_name !== EXTRA_CASHBACK_OFFER_NAME) {
      throw new ConflictException({
        message:
          'That conversion is not a cashback request. This route resolves ' +
          'operator-filed cashback requests only.',
        conversion_id: conversionId,
      });
    }
    throw new ConflictException({
      message:
        'That cashback request was already resolved. Nothing was credited ' +
        'a second time.',
      conversion_id: conversionId,
      conversion_status: existing.conversion_status,
    });
  }
}
