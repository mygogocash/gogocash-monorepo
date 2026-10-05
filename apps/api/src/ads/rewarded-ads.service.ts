import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { randomUUID } from 'node:crypto';
import { Model, Types, isValidObjectId } from 'mongoose';
import {
  MAINTENANCE_ERROR_CODE,
  MAINTENANCE_HTTP_STATUS,
  type DailyCheckinErrorCode,
} from '@gogocash/contracts';

import { readMaintenanceMode } from 'src/common/maintenance-mode';
import { isDailyCheckinEnabled } from 'src/daily-checkin/daily-checkin-enabled';
import { DailyCheckinService } from 'src/daily-checkin/daily-checkin.service';
import { PointService } from 'src/point/point.service';

import { bangkokDayKey } from './rewarded-ads-day';
import {
  AD_REWARD_ACTION,
  AD_REWARD_CONVERSION_ID,
  AD_REWARD_PERMIT_TTL_MS,
  AD_REWARD_PLACEMENT_DAILY_BONUS,
  AD_REWARD_PLACEMENT_DAILY_CHECKIN_BOOST,
  DAILY_CHECKIN_BOOST_ACTION,
  adRewardIdempotencyKey,
  isRewardedAdsPermitIssuancePaused,
  isValidBoostSnapshot,
  parseRewardedAdsDailyCap,
  parseRewardedAdsPoints,
  type RewardedAdPlacementId,
} from './rewarded-ads-enabled';
import {
  RewardedAdsSsvError,
  type VerifiedRewardedSsv,
} from './rewarded-ads-ssv';
import { RewardedAdsSsvVerifier } from './rewarded-ads-ssv-verifier';
import {
  RewardedAdPermit,
  type RewardedAdPermitDocument,
} from './schemas/rewarded-ad-permit.schema';

export type RewardedAdPermitResult = {
  permitId: string;
  remainingToday: number;
  expiresAt: string;
};

export type RewardedAdSsvResult = {
  ok: true;
  minted: boolean;
  replay?: boolean;
  reason?:
    'daily_cap' | 'permit_consumed' | 'expired' | 'disabled' | 'misconfigured';
};

const BOOST_UNAVAILABLE_CODE: DailyCheckinErrorCode =
  'DAILY_CHECKIN_BOOST_UNAVAILABLE';
const SUPERSEDED_CODE: DailyCheckinErrorCode = 'DAILY_CHECKIN_SUPERSEDED';

/** Daily Rewards' 409 for a request whose Bangkok day is behind the ledger. */
function isSupersededConflict(error: unknown): boolean {
  if (!(error instanceof ConflictException)) return false;
  const body = error.getResponse();
  return (
    typeof body === 'object' &&
    body !== null &&
    (body as { code?: unknown }).code === SUPERSEDED_CODE
  );
}

/**
 * Everything but the boost counts toward the legacy `daily_bonus` cap and
 * status, exactly as before the boost existed: a consumed boost must not eat
 * one of the member's five legacy ads.
 */
const LEGACY_PLACEMENT_FILTER: { $ne: RewardedAdPlacementId } = {
  $ne: AD_REWARD_PLACEMENT_DAILY_CHECKIN_BOOST,
};

/**
 * Permit issuance paused for the cutover (#3011): the adopted maintenance
 * refusal (docs/migration/maintenance-contract.md), 503 with code MAINTENANCE
 * and the maintenance window's `retry_after_seconds`, with the maintenance
 * guard's sentence. The controller sends the matching Retry-After header.
 */
function permitIssuancePaused(): HttpException {
  const { retryAfterSeconds } = readMaintenanceMode();
  return new HttpException(
    {
      code: MAINTENANCE_ERROR_CODE,
      message:
        'GoGoCash is having a short maintenance break. Please try again in a few minutes.',
      retry_after_seconds: retryAfterSeconds,
    },
    MAINTENANCE_HTTP_STATUS,
  );
}

function isDuplicateKeyError(error: unknown): boolean {
  return (error as { code?: number })?.code === 11000;
}

/**
 * Rewarded-ad permits and the SSV mint, for two placements:
 *
 * - `daily_bonus` (legacy shell): up to `REWARDED_ADS_DAILY_CAP` ads per
 *   Bangkok day, `REWARDED_ADS_POINTS` each, action `ad_reward`.
 * - `daily_checkin_boost` (Daily Rewards, plan 2026-09-27-v2-engagement D4):
 *   one ad per Bangkok day, only after today's check-in, paying
 *   `min(base, 50 − base)` as action `daily_checkin_boost`, so a day never
 *   pays more than 50. The permit snapshots `day_key` and `boost_points`; the
 *   SSV mints that snapshot. At most one consumed boost per member per day is
 *   a unique partial index, so racing callbacks mint once.
 *
 * The SSV callback is the only mint for both, keyed `ssv:{transaction_id}`
 * through the Point ledger's idempotency. A member holds at most one issued
 * permit at a time across placements (a unique index); a request for the
 * other placement while one is outstanding is refused with 409 rather than
 * handed the wrong permit.
 *
 * While REWARDED_ADS_PERMIT_ISSUANCE_PAUSED=1 (the cutover's T-15 gate,
 * #3011), `issuePermit` refuses both placements with MAINTENANCE and
 * `handleSsv` keeps redeeming the permits already issued.
 */
@Injectable()
export class RewardedAdsService {
  private readonly logger = new Logger(RewardedAdsService.name);

  constructor(
    @InjectModel(RewardedAdPermit.name)
    private readonly permitModel: Model<RewardedAdPermitDocument>,
    private readonly pointService: PointService,
    private readonly ssv: RewardedAdsSsvVerifier,
    private readonly dailyCheckin: DailyCheckinService,
  ) {}

  async issuePermit(
    userId: string,
    placementId: string,
    now: Date = new Date(),
  ): Promise<RewardedAdPermitResult> {
    // Before any read or write: a paused gate hands out no permit, not even
    // an outstanding one. SSV redemption (handleSsv) is not gated.
    if (isRewardedAdsPermitIssuancePaused()) throw permitIssuancePaused();
    const userObjectId = this.requireUserObjectId(userId);
    if (placementId === AD_REWARD_PLACEMENT_DAILY_CHECKIN_BOOST) {
      return this.issueBoostPermit(userId, userObjectId, now);
    }
    if (placementId !== AD_REWARD_PLACEMENT_DAILY_BONUS) {
      throw new BadRequestException({
        code: 'REWARDED_ADS_UNKNOWN_PLACEMENT',
        message: 'Unknown rewarded-ad placement.',
      });
    }
    const { cap } = this.requireMintConfig();
    const dayKey = bangkokDayKey(now);
    await this.expireStaleIssuedPermits(userObjectId, now);
    const consumed = await this.countConsumedLegacy(userObjectId, dayKey);
    const outstanding = await this.findOutstanding(userObjectId, now);
    if (outstanding) {
      this.assertNotBoost(outstanding);
      return {
        permitId: outstanding.permit_id,
        remainingToday: Math.max(0, cap - consumed - 1),
        expiresAt: outstanding.expires_at.toISOString(),
      };
    }
    if (consumed >= cap) {
      throw new ForbiddenException({
        code: 'REWARDED_ADS_DAILY_CAP',
        message: 'Daily rewarded-ad cap reached.',
        remainingToday: 0,
      });
    }

    const permitId = randomUUID();
    const expiresAt = new Date(now.getTime() + AD_REWARD_PERMIT_TTL_MS);
    try {
      await this.permitModel.create(
        [
          {
            permit_id: permitId,
            user_id: userObjectId,
            placement_id: placementId,
            status: 'issued',
            day_key: dayKey,
            expires_at: expiresAt,
          },
        ],
        { ordered: true },
      );
    } catch (error) {
      if (!isDuplicateKeyError(error)) throw error;
      const raced = await this.findOutstanding(userObjectId, now);
      if (raced) {
        this.assertNotBoost(raced);
        return {
          permitId: raced.permit_id,
          remainingToday: Math.max(0, cap - consumed - 1),
          expiresAt: raced.expires_at.toISOString(),
        };
      }
      throw error;
    }
    return {
      permitId,
      remainingToday: cap - consumed - 1,
      expiresAt: expiresAt.toISOString(),
    };
  }

  /** Legacy `daily_bonus` status. The boost's state is in Daily Rewards. */
  async getStatus(userId: string, now: Date = new Date()) {
    const userObjectId = this.requireUserObjectId(userId);
    const { cap } = this.requireMintConfig();
    const dayKey = bangkokDayKey(now);
    const consumed = await this.countConsumedLegacy(userObjectId, dayKey);
    const outstanding = await this.permitModel
      .findOne({
        user_id: userObjectId,
        status: 'issued',
        expires_at: { $gt: now },
        placement_id: LEGACY_PLACEMENT_FILTER,
      })
      .exec();
    const last = await this.permitModel
      .findOne({
        user_id: userObjectId,
        status: 'consumed',
        placement_id: LEGACY_PLACEMENT_FILTER,
      })
      .sort({ updatedAt: -1 })
      .exec();
    return {
      remainingToday: Math.max(0, cap - consumed - (outstanding ? 1 : 0)),
      lastGrantAt: last?.updatedAt?.toISOString() ?? null,
      dailyCap: cap,
    };
  }

  async handleSsv(input: {
    queryString: string;
    now?: Date;
  }): Promise<RewardedAdSsvResult> {
    const now = input.now ?? new Date();
    const verified = await this.ssv.verify(input.queryString);
    const permit = await this.permitModel
      .findOne({ permit_id: verified.custom_data })
      .exec();
    if (permit?.placement_id === AD_REWARD_PLACEMENT_DAILY_CHECKIN_BOOST) {
      return this.handleBoostSsv(permit, verified, now);
    }

    let cap: number;
    let points: number;
    try {
      ({ cap, points } = this.requireMintConfig());
    } catch {
      return { ok: true, minted: false, reason: 'misconfigured' };
    }
    if (!permit) {
      throw new RewardedAdsSsvError(
        'mismatch',
        'SSV callback permit is unknown.',
      );
    }
    this.assertPermitOwner(permit, verified);

    const idempotencyKey = adRewardIdempotencyKey(verified.transaction_id);
    if (
      permit.status === 'consumed' &&
      permit.ssv_transaction_id === verified.transaction_id
    ) {
      await this.mint(verified.user_id, points, idempotencyKey);
      return { ok: true, minted: true, replay: true };
    }
    if (permit.status === 'consumed') {
      return { ok: true, minted: false, reason: 'permit_consumed' };
    }
    if (permit.expires_at.getTime() <= now.getTime()) {
      if (permit.status === 'issued') {
        await this.expirePermit(permit.permit_id);
      }
      return { ok: true, minted: false, reason: 'expired' };
    }

    const consumed = await this.countConsumedLegacy(
      permit.user_id,
      permit.day_key,
    );
    if (consumed >= cap) {
      await this.expirePermit(permit.permit_id);
      return { ok: true, minted: false, reason: 'daily_cap' };
    }

    const claimed = await this.consume(permit, verified, now);
    if (!claimed) {
      const current = await this.permitModel
        .findOne({ permit_id: permit.permit_id })
        .exec();
      if (
        current?.status === 'consumed' &&
        current.ssv_transaction_id === verified.transaction_id
      ) {
        await this.mint(verified.user_id, points, idempotencyKey);
        return { ok: true, minted: true, replay: true };
      }
      return { ok: true, minted: false, reason: 'permit_consumed' };
    }

    await this.mint(verified.user_id, points, idempotencyKey);
    return { ok: true, minted: true };
  }

  /**
   * A boost permit is issued only when today's check-in exists, the boost is
   * worth something, and no boost was consumed today. The quote comes from
   * Daily Rewards (the day authority), never from the client.
   */
  private async issueBoostPermit(
    userId: string,
    userObjectId: Types.ObjectId,
    now: Date,
  ): Promise<RewardedAdPermitResult> {
    if (!isDailyCheckinEnabled()) throw this.boostUnavailable();
    const quote = await this.boostQuote(userId, now);
    if (!quote || !isValidBoostSnapshot(quote.boost_points)) {
      throw this.boostUnavailable();
    }
    const dayKey = quote.day_key;
    const boostPoints = quote.boost_points;

    await this.expireStaleIssuedPermits(userObjectId, now);
    if ((await this.countConsumedBoost(userObjectId, dayKey)) > 0) {
      throw this.boostUnavailable();
    }
    const outstanding = await this.findOutstanding(userObjectId, now);
    if (outstanding) {
      return this.reuseBoostPermit(outstanding, dayKey, boostPoints);
    }

    const permitId = randomUUID();
    const expiresAt = new Date(now.getTime() + AD_REWARD_PERMIT_TTL_MS);
    try {
      await this.permitModel.create(
        [
          {
            permit_id: permitId,
            user_id: userObjectId,
            placement_id: AD_REWARD_PLACEMENT_DAILY_CHECKIN_BOOST,
            status: 'issued',
            day_key: dayKey,
            boost_points: boostPoints,
            expires_at: expiresAt,
          },
        ],
        { ordered: true },
      );
    } catch (error) {
      if (!isDuplicateKeyError(error)) throw error;
      const raced = await this.findOutstanding(userObjectId, now);
      if (raced) return this.reuseBoostPermit(raced, dayKey, boostPoints);
      throw error;
    }
    return { permitId, remainingToday: 0, expiresAt: expiresAt.toISOString() };
  }

  /**
   * Today's boost quote. A request for day D that lands after the member's
   * day-D+1 claim gets `DAILY_CHECKIN_SUPERSEDED` from Daily Rewards; day D's
   * boost is simply no longer on offer, so the boost answers with its own
   * existing refusal (403 `DAILY_CHECKIN_BOOST_UNAVAILABLE`) and the app keeps
   * one code to handle. Every other failure passes through unchanged.
   */
  private async boostQuote(userId: string, now: Date) {
    try {
      return await this.dailyCheckin.todayBoostQuote(userId, now);
    } catch (error) {
      if (isSupersededConflict(error)) throw this.boostUnavailable();
      throw error;
    }
  }

  /**
   * Hands back the member's outstanding permit only when it is this exact
   * boost: same placement, same Bangkok day, same snapshot. Anything else (a
   * legacy ad in flight, or yesterday's boost not yet expired) is refused, so
   * the member can never be paid one placement's reward for another's ad.
   */
  private reuseBoostPermit(
    permit: RewardedAdPermitDocument,
    dayKey: string,
    boostPoints: number,
  ): RewardedAdPermitResult {
    if (
      permit.placement_id !== AD_REWARD_PLACEMENT_DAILY_CHECKIN_BOOST ||
      permit.day_key !== dayKey ||
      permit.boost_points !== boostPoints
    ) {
      throw this.permitBusy();
    }
    return {
      permitId: permit.permit_id,
      remainingToday: 0,
      expiresAt: permit.expires_at.toISOString(),
    };
  }

  /**
   * SSV for a boost permit. Mints the permit's snapshot for the permit's
   * `day_key`, never a fresh quote: a callback that lands after Bangkok
   * midnight still pays the day the ad was earned on. The legacy
   * `REWARDED_ADS_POINTS` / `REWARDED_ADS_DAILY_CAP` settings play no part.
   */
  private async handleBoostSsv(
    permit: RewardedAdPermitDocument,
    verified: VerifiedRewardedSsv,
    now: Date,
  ): Promise<RewardedAdSsvResult> {
    this.assertPermitOwner(permit, verified);
    // The Daily Rewards kill switch stops boost mints too, read per request.
    // The permit is left as it is; it expires on its own.
    if (!isDailyCheckinEnabled()) {
      return { ok: true, minted: false, reason: 'disabled' };
    }
    const points = permit.boost_points;
    if (!isValidBoostSnapshot(points)) {
      this.logger.error('rewarded_ads_boost_snapshot_invalid');
      if (permit.status === 'issued') await this.expirePermit(permit.permit_id);
      return { ok: true, minted: false, reason: 'misconfigured' };
    }

    const idempotencyKey = adRewardIdempotencyKey(verified.transaction_id);
    if (permit.status === 'consumed') {
      if (permit.ssv_transaction_id !== verified.transaction_id) {
        return { ok: true, minted: false, reason: 'permit_consumed' };
      }
      await this.mintBoost(verified.user_id, points, idempotencyKey);
      return { ok: true, minted: true, replay: true };
    }
    if (permit.expires_at.getTime() <= now.getTime()) {
      if (permit.status === 'issued') await this.expirePermit(permit.permit_id);
      return { ok: true, minted: false, reason: 'expired' };
    }
    if ((await this.countConsumedBoost(permit.user_id, permit.day_key)) > 0) {
      // The consumed boost may be THIS permit, taken a moment ago by a
      // concurrent delivery of the same transaction: that is a replay.
      const current = await this.permitModel
        .findOne({ permit_id: permit.permit_id })
        .exec();
      if (
        current?.status === 'consumed' &&
        current.ssv_transaction_id === verified.transaction_id
      ) {
        await this.mintBoost(verified.user_id, points, idempotencyKey);
        return { ok: true, minted: true, replay: true };
      }
      await this.expirePermit(permit.permit_id);
      return { ok: true, minted: false, reason: 'daily_cap' };
    }

    let claimed: RewardedAdPermitDocument | null;
    try {
      claimed = await this.consume(permit, verified, now);
    } catch (error) {
      // `uniq_rewarded_ad_boost_consumed_per_user_day`: another boost for this
      // member and day was consumed between the check above and this write.
      if (
        !isDuplicateKeyError(error) ||
        (await this.countConsumedBoost(permit.user_id, permit.day_key)) === 0
      ) {
        throw error;
      }
      await this.expirePermit(permit.permit_id);
      return { ok: true, minted: false, reason: 'daily_cap' };
    }
    if (!claimed) {
      const current = await this.permitModel
        .findOne({ permit_id: permit.permit_id })
        .exec();
      if (
        current?.status === 'consumed' &&
        current.ssv_transaction_id === verified.transaction_id
      ) {
        await this.mintBoost(verified.user_id, points, idempotencyKey);
        return { ok: true, minted: true, replay: true };
      }
      return { ok: true, minted: false, reason: 'permit_consumed' };
    }

    await this.mintBoost(verified.user_id, points, idempotencyKey);
    return { ok: true, minted: true };
  }

  /** Compare-and-set `issued → consumed`; null when another callback won. */
  private consume(
    permit: RewardedAdPermitDocument,
    verified: VerifiedRewardedSsv,
    now: Date,
  ) {
    return this.permitModel
      .findOneAndUpdate(
        {
          permit_id: permit.permit_id,
          status: 'issued',
          expires_at: { $gt: now },
        },
        {
          $set: {
            status: 'consumed',
            ssv_transaction_id: verified.transaction_id,
            point_idempotency_key: adRewardIdempotencyKey(
              verified.transaction_id,
            ),
          },
        },
        { returnDocument: 'after' },
      )
      .exec();
  }

  private async mint(
    userId: string,
    points: number,
    idempotencyKey: string,
  ): Promise<void> {
    await this.pointService.addPointsToUser(
      userId,
      points,
      AD_REWARD_CONVERSION_ID,
      AD_REWARD_ACTION,
      idempotencyKey,
      'ad_reward',
    );
  }

  /**
   * `conversion_id: 0` and a non-quest action keep boost points out of every
   * GoGoQuest prize-rank path (D5), like the check-in itself.
   */
  private async mintBoost(
    userId: string,
    points: number,
    idempotencyKey: string,
  ): Promise<void> {
    await this.pointService.addPointsToUser(
      userId,
      points,
      AD_REWARD_CONVERSION_ID,
      DAILY_CHECKIN_BOOST_ACTION,
      idempotencyKey,
      'daily_checkin',
    );
  }

  private assertPermitOwner(
    permit: RewardedAdPermitDocument,
    verified: VerifiedRewardedSsv,
  ): void {
    if (String(permit.user_id) !== verified.user_id) {
      throw new RewardedAdsSsvError(
        'mismatch',
        'SSV callback user does not match permit.',
      );
    }
  }

  /** A legacy request must not be handed an outstanding boost permit. */
  private assertNotBoost(permit: RewardedAdPermitDocument): void {
    if (permit.placement_id === AD_REWARD_PLACEMENT_DAILY_CHECKIN_BOOST) {
      throw this.permitBusy();
    }
  }

  private findOutstanding(userId: Types.ObjectId, now: Date) {
    return this.permitModel
      .findOne({
        user_id: userId,
        status: 'issued',
        expires_at: { $gt: now },
      })
      .exec();
  }

  private expirePermit(permitId: string) {
    return this.permitModel.updateMany(
      { permit_id: permitId, status: 'issued' },
      { $set: { status: 'expired' } },
    );
  }

  private expireStaleIssuedPermits(userId: Types.ObjectId, now: Date) {
    return this.permitModel.updateMany(
      { user_id: userId, status: 'issued', expires_at: { $lte: now } },
      { $set: { status: 'expired' } },
    );
  }

  private countConsumedLegacy(userId: Types.ObjectId, dayKey: string) {
    return this.permitModel.countDocuments({
      user_id: userId,
      status: 'consumed',
      day_key: dayKey,
      placement_id: LEGACY_PLACEMENT_FILTER,
    });
  }

  private countConsumedBoost(userId: Types.ObjectId, dayKey: string) {
    return this.permitModel.countDocuments({
      user_id: userId,
      status: 'consumed',
      day_key: dayKey,
      placement_id: AD_REWARD_PLACEMENT_DAILY_CHECKIN_BOOST,
    });
  }

  private boostUnavailable(): ForbiddenException {
    return new ForbiddenException({
      code: BOOST_UNAVAILABLE_CODE,
      message: 'The Daily Rewards bonus is not available right now.',
    });
  }

  private permitBusy(): ConflictException {
    return new ConflictException({
      code: 'REWARDED_ADS_PERMIT_BUSY',
      message: 'Another rewarded ad is still in progress. Try again shortly.',
    });
  }

  private requireUserObjectId(userId: string): Types.ObjectId {
    if (!userId || !isValidObjectId(userId)) {
      throw new UnauthorizedException('Missing authenticated user');
    }
    return new Types.ObjectId(userId);
  }

  private requireMintConfig(): { points: number; cap: number } {
    const points = parseRewardedAdsPoints();
    const cap = parseRewardedAdsDailyCap();
    if (points == null || cap == null) {
      throw new ServiceUnavailableException({
        code: 'REWARDED_ADS_MISCONFIGURED',
        message: 'Rewarded ads are temporarily unavailable.',
      });
    }
    return { points, cap };
  }
}
