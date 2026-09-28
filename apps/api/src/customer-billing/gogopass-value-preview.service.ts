import { Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { GoGoPassValuePreviewResponse } from '@gogocash/contracts';
import { isValidObjectId, Model, Types } from 'mongoose';
import { Point } from 'src/point/schemas/point.schema';
import { User } from 'src/user/schemas/user.schema';
import { toMarket } from 'src/utils/market';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';
import {
  computeGoGoPassValuePreview,
  GOGOPASS_BOOSTABLE_QUEST_AWARD_ACTION,
  resolveGoGoPassValuePreviewWindow,
  type GoGoPassValuePreviewQuestLedgerRow,
  type GoGoPassValuePreviewWithdrawal,
} from './gogopass-value-preview';
import { REVENUECAT_OPTIONS, type RevenueCatOptions } from './revenuecat.types';

/** The preview is history, not live state: one computation per member a day. */
const VALUE_PREVIEW_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
/** Hard cap with insertion-order pruning (not LRU), like the PDPA cache. */
const VALUE_PREVIEW_CACHE_MAX_ENTRIES = 10_000;
/**
 * Read bounds. Both are far above a real member's 90 days, and both can only
 * make the figure smaller if ever reached (see the sort orders below).
 */
const WITHDRAWAL_READ_LIMIT = 500;
const QUEST_LEDGER_READ_LIMIT = 2_000;
const GOGOPASS_MARKET = 'TH';

// Only the fields the calculation needs; never payout identifiers.
const WITHDRAWAL_PROJECTION =
  'createdAt currency status withdraw_fee_base withdraw_fee_discount gogopass_fee_waiver coupon_id coupon_code parent_withdraw_id';
const QUEST_LEDGER_PROJECTION = 'action createdAt idempotency_key point type';

type PreviewUser = {
  _id?: Types.ObjectId;
  anonymized_at?: unknown;
  createdAt?: unknown;
  deletion_requested_at?: unknown;
  disabled?: unknown;
  market?: unknown;
};

type CacheEntry = {
  expiresAt: number;
  value: GoGoPassValuePreviewResponse;
};

const NO_CARD: GoGoPassValuePreviewResponse = { preview: null };

/**
 * `GET /customer-billing/gogopass/value-preview`: what GoGoPass would have
 * saved the caller over the trailing 90 days, from their own withdrawal fees
 * and Quest awards. Read-only; the figures are computed in
 * `gogopass-value-preview.ts`.
 *
 * The account is re-checked on every request (one indexed read by id), so a
 * disabled or deleted account is refused at once and the market is current.
 * Only the history reads are cached, in process, for 24h per member. The
 * cache holds aggregates only and nothing here is logged.
 */
@Injectable()
export class GoGoPassValuePreviewService {
  private readonly cache = new Map<string, CacheEntry>();
  private readonly inflight = new Map<
    string,
    Promise<GoGoPassValuePreviewResponse>
  >();

  constructor(
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectModel(Withdraw.name) private readonly withdrawModel: Model<Withdraw>,
    @InjectModel(Point.name) private readonly pointModel: Model<Point>,
    @Inject(REVENUECAT_OPTIONS) private readonly options: RevenueCatOptions,
  ) {}

  async getValuePreview(
    userId: string,
    now = new Date(),
  ): Promise<GoGoPassValuePreviewResponse> {
    // Fail closed: no card unless GoGoPass itself is switched on.
    if (!this.options.enabled) return NO_CARD;

    const user = await this.findEligibleUser(userId);
    if (toMarket(user.market) !== GOGOPASS_MARKET) return NO_CARD;

    const cacheKey = userId.toLowerCase();
    const hit = this.cache.get(cacheKey);
    if (hit && hit.expiresAt > now.getTime()) return hit.value;
    if (hit) this.cache.delete(cacheKey);

    const pending = this.inflight.get(cacheKey);
    if (pending) return pending;

    const flight = this.compute(user, now)
      .then((value) => {
        this.write(cacheKey, value, now);
        return value;
      })
      .finally(() => {
        if (this.inflight.get(cacheKey) === flight) {
          this.inflight.delete(cacheKey);
        }
      });
    this.inflight.set(cacheKey, flight);
    return flight;
  }

  private async findEligibleUser(
    userId: string,
  ): Promise<PreviewUser & { _id: Types.ObjectId }> {
    if (!isValidObjectId(userId)) {
      throw new UnauthorizedException('User not found');
    }
    const user = (await this.userModel
      .findById(new Types.ObjectId(userId))
      .select(
        '_id market createdAt disabled deletion_requested_at anonymized_at',
      )
      .lean()
      .exec()) as PreviewUser | null;
    if (
      !user?._id ||
      user.disabled === true ||
      user.deletion_requested_at ||
      user.anonymized_at
    ) {
      throw new UnauthorizedException('User not found');
    }
    return user as PreviewUser & { _id: Types.ObjectId };
  }

  private async compute(
    user: PreviewUser & { _id: Types.ObjectId },
    now: Date,
  ): Promise<GoGoPassValuePreviewResponse> {
    const window = resolveGoGoPassValuePreviewWindow(now);
    const createdAt = { $gte: window.startsAt, $lte: window.endsAt };
    const [withdrawals, questLedger] = await Promise.all([
      // Oldest first: if the bound is ever hit, only the newest requests are
      // dropped, so waiver slots are still allocated over every earlier one.
      this.withdrawModel
        .find({ createdAt, user_id: user._id })
        .select(WITHDRAWAL_PROJECTION)
        .sort({ createdAt: 1, _id: 1 })
        .limit(WITHDRAWAL_READ_LIMIT)
        .lean()
        .exec() as Promise<GoGoPassValuePreviewWithdrawal[]>,
      // Newest first: a reversal is always newer than its award, so a cut can
      // never keep an award while dropping the row that reversed it.
      this.pointModel
        .find({
          action: GOGOPASS_BOOSTABLE_QUEST_AWARD_ACTION,
          createdAt,
          user_id: user._id,
        })
        .select(QUEST_LEDGER_PROJECTION)
        .sort({ createdAt: -1, _id: -1 })
        .limit(QUEST_LEDGER_READ_LIMIT)
        .lean()
        .exec() as Promise<GoGoPassValuePreviewQuestLedgerRow[]>,
    ]);

    return {
      preview: computeGoGoPassValuePreview({
        accountCreatedAt: accountCreatedAt(user),
        now,
        questLedger,
        withdrawals,
      }),
    };
  }

  private write(
    cacheKey: string,
    value: GoGoPassValuePreviewResponse,
    now: Date,
  ): void {
    if (!this.cache.has(cacheKey)) {
      while (this.cache.size >= VALUE_PREVIEW_CACHE_MAX_ENTRIES) {
        const oldest = this.cache.keys().next().value;
        if (oldest === undefined) break;
        this.cache.delete(oldest);
      }
    }
    this.cache.set(cacheKey, {
      expiresAt: now.getTime() + VALUE_PREVIEW_CACHE_TTL_MS,
      value,
    });
  }
}

/** `createdAt`, or the ObjectId creation time for rows older than timestamps. */
function accountCreatedAt(user: { _id: Types.ObjectId; createdAt?: unknown }) {
  return user.createdAt instanceof Date &&
    Number.isFinite(user.createdAt.getTime())
    ? user.createdAt
    : user._id.getTimestamp();
}
