import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { randomUUID } from 'node:crypto';
import mongoose, { Model, Types, isValidObjectId } from 'mongoose';

import { PointService } from 'src/point/point.service';

import { bangkokDayKey } from './rewarded-ads-day';
import {
  AD_REWARD_PLACEMENT_DAILY_CHECKIN_BOOST,
  AD_REWARD_PLACEMENT_DOUBLE_REWARD,
  DOUBLE_REWARD_ACTIONS,
  grantRefFromIdentity,
  isDoubleRewardSource,
  isRewardedAdsDoubleEnabled,
  parseDoubleRewardGrantRef,
  parseRewardedAdsDoubleMaxPoints,
  type DoubleRewardGrantRef,
} from './rewarded-ads-double';
import {
  RewardedAdsDoubleService,
  type DoubleRewardOffer,
  type ResolvedDoubleGrant,
} from './rewarded-ads-double.service';
import {
  AD_REWARD_ACTION,
  AD_REWARD_CONVERSION_ID,
  AD_REWARD_PERMIT_TTL_MS,
  AD_REWARD_PLACEMENT_DAILY_BONUS,
  adRewardIdempotencyKey,
  parseRewardedAdUnitAllowlist,
  parseRewardedAdsDailyCap,
  parseRewardedAdsPoints,
} from './rewarded-ads-enabled';
import { RewardedAdsSsvError } from './rewarded-ads-ssv';
import { RewardedAdsSsvVerifier } from './rewarded-ads-ssv-verifier';
import {
  RewardedAdPermit,
  type RewardedAdPermitDocument,
} from './schemas/rewarded-ad-permit.schema';

export type RewardedAdPermitResult = {
  permitId: string;
  remainingToday: number;
  expiresAt: string;
  /** Double reward only: the points this ad will add. */
  rewardPoints?: number;
};

export type RewardedAdSsvResult = {
  ok: true;
  minted: boolean;
  replay?: boolean;
  reason?:
    | 'daily_cap'
    | 'permit_consumed'
    | 'expired'
    | 'disabled'
    | 'misconfigured'
    | 'already_doubled'
    | 'grant_ineligible';
};

/** `GET /ads/rewarded/status` `double`: `null` while the double is off. */
export type RewardedAdsDoubleStatus = {
  maxPoints: number;
  offers: DoubleRewardOffer[];
} | null;

type DoubleRefusalCode =
  'REWARDED_ADS_DOUBLE_UNAVAILABLE' | 'DAILY_CHECKIN_BOOST_UNAVAILABLE';

type PermitRequest =
  | { kind: 'daily_bonus' }
  | {
      kind: 'double';
      ref: DoubleRewardGrantRef;
      refusalCode: DoubleRefusalCode;
    };

type PermitLike = {
  permit_id: string;
  placement_id?: string;
  grant_key?: string;
  expires_at: Date;
};

function invalidGrant(message: string): BadRequestException {
  return new BadRequestException({
    code: 'REWARDED_ADS_GRANT_INVALID',
    message,
  });
}

/**
 * What a permit request asks for. `double_reward` must name an allowlisted
 * grant; the Daily Rewards card's `daily_checkin_boost` means "double today's
 * check-in" and keeps the refusal code the card already handles; the daily
 * bonus names nothing.
 */
function parsePermitRequest(
  placementId: string,
  grant: unknown,
): PermitRequest {
  if (placementId === AD_REWARD_PLACEMENT_DAILY_BONUS) {
    if (grant !== undefined) {
      throw invalidGrant('The daily bonus does not double a reward.');
    }
    return { kind: 'daily_bonus' };
  }
  if (placementId === AD_REWARD_PLACEMENT_DOUBLE_REWARD) {
    const ref = parseDoubleRewardGrantRef(grant);
    if (!ref)
      throw invalidGrant('Name a check-in or quest task reward to double.');
    return {
      kind: 'double',
      ref,
      refusalCode: 'REWARDED_ADS_DOUBLE_UNAVAILABLE',
    };
  }
  if (placementId === AD_REWARD_PLACEMENT_DAILY_CHECKIN_BOOST) {
    const ref =
      grant === undefined
        ? ({ source: 'daily_checkin' } as const)
        : parseDoubleRewardGrantRef(grant);
    if (ref?.source !== 'daily_checkin') {
      throw invalidGrant("The check-in boost doubles today's check-in only.");
    }
    return {
      kind: 'double',
      ref,
      refusalCode: 'DAILY_CHECKIN_BOOST_UNAVAILABLE',
    };
  }
  throw new BadRequestException({
    code: 'REWARDED_ADS_UNKNOWN_PLACEMENT',
    message: 'Unknown rewarded-ad placement.',
  });
}

@Injectable()
export class RewardedAdsService {
  private readonly logger = new Logger(RewardedAdsService.name);

  constructor(
    @InjectModel(RewardedAdPermit.name)
    private readonly permitModel: Model<RewardedAdPermitDocument>,
    private readonly pointService: PointService,
    private readonly ssv: RewardedAdsSsvVerifier,
    private readonly double: RewardedAdsDoubleService,
  ) {}

  /**
   * One permit (a nonce the ad carries as SSV `custom_data`). A double permit
   * is refused unless the named grant can be doubled right now (owned,
   * allowlisted, granted today, not reversed, not doubled); the SSV callback
   * checks all of it again before it mints.
   */
  async issuePermit(
    userId: string,
    placementId: string,
    now: Date = new Date(),
    grant?: unknown,
  ): Promise<RewardedAdPermitResult> {
    const userObjectId = this.requireUserObjectId(userId);
    const request = parsePermitRequest(placementId, grant);
    if (request.kind === 'double' && !isRewardedAdsDoubleEnabled()) {
      throw new NotFoundException({
        code: 'REWARDED_ADS_DISABLED',
        message: 'Not found',
      });
    }
    const { cap } = this.requireMintConfig();
    const dayKey = bangkokDayKey(now);

    let double: ResolvedDoubleGrant | null = null;
    if (request.kind === 'double') {
      const resolution = await this.double.resolve(
        userObjectId,
        request.ref,
        dayKey,
        this.requireDoubleMaxPoints(),
      );
      if (!resolution.ok) {
        throw new ForbiddenException({
          code: request.refusalCode,
          message: 'This reward cannot be doubled.',
        });
      }
      double = resolution.grant;
    }
    const placement = double
      ? AD_REWARD_PLACEMENT_DOUBLE_REWARD
      : AD_REWARD_PLACEMENT_DAILY_BONUS;
    const answer = (
      permit: Pick<PermitLike, 'permit_id' | 'expires_at'>,
      remainingToday: number,
    ): RewardedAdPermitResult => ({
      permitId: permit.permit_id,
      remainingToday,
      expiresAt: permit.expires_at.toISOString(),
      ...(double ? { rewardPoints: double.rewardPoints } : {}),
    });
    const sameRequest = (permit: PermitLike) =>
      permit.placement_id === placement &&
      (permit.grant_key ?? null) === (double?.identity ?? null);

    await this.expireStaleIssuedPermits(userObjectId, now);
    const consumed = await this.countConsumed(userObjectId, dayKey);
    const outstanding = await this.findOutstanding(userObjectId, now);
    if (outstanding && sameRequest(outstanding)) {
      return answer(outstanding, Math.max(0, cap - consumed - 1));
    }
    if (consumed >= cap) {
      throw new ForbiddenException({
        code: 'REWARDED_ADS_DAILY_CAP',
        message: 'Daily rewarded-ad cap reached.',
        remainingToday: 0,
      });
    }
    if (outstanding) {
      // A live permit for another placement or grant is replaced, never
      // reused: its ad would otherwise mint the wrong reward.
      await this.expirePermit(outstanding.permit_id);
    }

    const permitId = randomUUID();
    const expiresAt = new Date(now.getTime() + AD_REWARD_PERMIT_TTL_MS);
    try {
      await this.permitModel.create(
        [
          {
            permit_id: permitId,
            user_id: userObjectId,
            placement_id: placement,
            status: 'issued',
            day_key: dayKey,
            expires_at: expiresAt,
            ...(double
              ? {
                  grant_source: double.source,
                  grant_key: double.identity,
                  reward_points: double.rewardPoints,
                }
              : {}),
          },
        ],
        { ordered: true },
      );
    } catch (error) {
      if ((error as { code?: number })?.code !== 11000) throw error;
      const raced = await this.findOutstanding(userObjectId, now);
      if (raced && sameRequest(raced)) {
        return answer(raced, Math.max(0, cap - consumed - 1));
      }
      if (raced) {
        throw new ConflictException({
          code: 'REWARDED_ADS_PERMIT_BUSY',
          message: 'Another rewarded ad is starting. Please try again.',
        });
      }
      throw error;
    }
    return answer(
      { permit_id: permitId, expires_at: expiresAt },
      cap - consumed - 1,
    );
  }

  async getStatus(userId: string, now: Date = new Date()) {
    const userObjectId = this.requireUserObjectId(userId);
    const { cap, points } = this.requireMintConfig();
    // Never rejects (a failed read is null), so it runs beside the permit reads.
    const earned = this.earnedPoints(userObjectId);
    const dayKey = bangkokDayKey(now);
    const consumed = await this.countConsumed(userObjectId, dayKey);
    const outstanding = await this.findOutstanding(userObjectId, now);
    const last = await this.permitModel
      .findOne({ user_id: userObjectId, status: 'consumed' })
      .sort({ updatedAt: -1 })
      .exec();
    return {
      remainingToday: Math.max(0, cap - consumed - (outstanding ? 1 : 0)),
      lastGrantAt: last?.updatedAt?.toISOString() ?? null,
      dailyCap: cap,
      pointsPerAd: points,
      earnedPoints: await earned,
      double: await this.doubleStatus(userObjectId, now),
    };
  }

  /**
   * The member's rewarded-ad points so far: `ad_reward` rows only, so a
   * double (`daily_checkin_boost`, `quest_task_ad_double`) is not in it. Null
   * when the ledger read fails, logged, so the status and its Watch ads card
   * still answer.
   */
  private async earnedPoints(
    userObjectId: Types.ObjectId,
  ): Promise<number | null> {
    try {
      return await this.pointService.netPointsForAction(
        String(userObjectId),
        AD_REWARD_ACTION,
      );
    } catch (error) {
      // The error's class and Mongo code only (a maxTimeMS timeout is code
      // 50), never an id or the message.
      const name = error instanceof Error ? error.name : typeof error;
      const code = (error as { code?: unknown } | null)?.code;
      this.logger.warn(
        `rewarded_ads_earned_points_unavailable name=${name}${
          typeof code === 'number' ? ` code=${code}` : ''
        }`,
      );
      return null;
    }
  }

  async handleSsv(input: {
    queryString: string;
    now?: Date;
  }): Promise<RewardedAdSsvResult> {
    const now = input.now ?? new Date();
    const verified = await this.ssv.verify(input.queryString);
    const ourAdUnits = parseRewardedAdUnitAllowlist();
    if (ourAdUnits.size > 0 && !ourAdUnits.has(verified.ad_unit ?? '')) {
      throw new RewardedAdsSsvError(
        'mismatch',
        'SSV callback ad unit is not one of ours.',
      );
    }
    let cap: number;
    let points: number;
    try {
      ({ cap, points } = this.requireMintConfig());
    } catch {
      return { ok: true, minted: false, reason: 'misconfigured' };
    }
    const permit = await this.permitModel
      .findOne({ permit_id: verified.custom_data })
      .exec();
    if (!permit) {
      throw new RewardedAdsSsvError(
        'mismatch',
        'SSV callback permit is unknown.',
      );
    }
    if (String(permit.user_id) !== verified.user_id) {
      throw new RewardedAdsSsvError(
        'mismatch',
        'SSV callback user does not match permit.',
      );
    }
    const isDouble = permit.placement_id === AD_REWARD_PLACEMENT_DOUBLE_REWARD;
    if (isDouble && !isRewardedAdsDoubleEnabled()) {
      // The double's own brake: nothing it would pay is minted, replays included.
      return { ok: true, minted: false, reason: 'disabled' };
    }

    const idempotencyKey = adRewardIdempotencyKey(verified.transaction_id);
    if (
      permit.status === 'consumed' &&
      permit.ssv_transaction_id === verified.transaction_id
    ) {
      if (isDouble) return this.replayDouble(permit, verified.user_id);
      await this.mint(
        verified.user_id,
        points,
        AD_REWARD_ACTION,
        idempotencyKey,
      );
      return { ok: true, minted: true, replay: true };
    }
    if (permit.status === 'consumed') {
      return { ok: true, minted: false, reason: 'permit_consumed' };
    }
    if (
      permit.status === 'expired' ||
      permit.expires_at.getTime() <= now.getTime()
    ) {
      if (permit.status === 'issued') await this.expirePermit(permit.permit_id);
      return { ok: true, minted: false, reason: 'expired' };
    }

    const consumed = await this.countConsumed(permit.user_id, permit.day_key);
    if (consumed >= cap) {
      await this.expirePermit(permit.permit_id);
      return { ok: true, minted: false, reason: 'daily_cap' };
    }
    if (isDouble) return this.consumeDouble(permit, verified, now);

    const claimed = await this.permitModel
      .findOneAndUpdate(
        {
          permit_id: permit.permit_id,
          status: 'issued',
          expires_at: mongoose.trusted({ $gt: now }),
        },
        {
          $set: {
            status: 'consumed',
            ssv_transaction_id: verified.transaction_id,
            point_idempotency_key: idempotencyKey,
          },
        },
        { returnDocument: 'after' },
      )
      .exec();
    if (!claimed) {
      const current = await this.permitModel
        .findOne({ permit_id: permit.permit_id })
        .exec();
      if (
        current?.status === 'consumed' &&
        current.ssv_transaction_id === verified.transaction_id
      ) {
        await this.mint(
          verified.user_id,
          points,
          AD_REWARD_ACTION,
          idempotencyKey,
        );
        return { ok: true, minted: true, replay: true };
      }
      return { ok: true, minted: false, reason: 'permit_consumed' };
    }

    await this.mint(verified.user_id, points, AD_REWARD_ACTION, idempotencyKey);
    return { ok: true, minted: true };
  }

  /**
   * Mint a double: re-resolve the grant on the permit's own Bangkok day (a
   * permit issued at 23:55 still pays after midnight, against that day's cap),
   * consume the permit with the amount fixed, then write one Point row under
   * the grant's double key. Two fences keep a grant to one double whatever
   * races: one consumed permit per `grant_key` (unique index) and one ledger
   * row per idempotency key.
   */
  private async consumeDouble(
    permit: RewardedAdPermitDocument,
    verified: { transaction_id: string; user_id: string },
    now: Date,
  ): Promise<RewardedAdSsvResult> {
    const maxPoints = parseRewardedAdsDoubleMaxPoints();
    if (maxPoints === null) {
      return { ok: true, minted: false, reason: 'misconfigured' };
    }
    const ref = grantRefFromIdentity(
      permit.grant_source,
      permit.grant_key,
      String(permit.user_id),
    );
    const resolution = ref
      ? await this.double.resolve(
          permit.user_id,
          ref,
          permit.day_key,
          maxPoints,
        )
      : null;
    if (!resolution?.ok || resolution.grant.identity !== permit.grant_key) {
      await this.expirePermit(permit.permit_id);
      return {
        ok: true,
        minted: false,
        reason:
          resolution?.ok === false && resolution.reason === 'already_doubled'
            ? 'already_doubled'
            : 'grant_ineligible',
      };
    }
    const grant = resolution.grant;

    let claimed: RewardedAdPermitDocument | null;
    try {
      claimed = await this.permitModel
        .findOneAndUpdate(
          {
            permit_id: permit.permit_id,
            status: 'issued',
            expires_at: mongoose.trusted({ $gt: now }),
          },
          {
            $set: {
              status: 'consumed',
              ssv_transaction_id: verified.transaction_id,
              point_idempotency_key: grant.doubleLedgerKey,
              reward_points: grant.rewardPoints,
            },
          },
          { returnDocument: 'after' },
        )
        .exec();
    } catch (error) {
      if ((error as { code?: number })?.code !== 11000) throw error;
      // Another permit for this grant was consumed first: it is doubled.
      await this.expirePermit(permit.permit_id);
      return { ok: true, minted: false, reason: 'already_doubled' };
    }
    if (!claimed) {
      const current = await this.permitModel
        .findOne({ permit_id: permit.permit_id })
        .exec();
      if (
        current?.status === 'consumed' &&
        current.ssv_transaction_id === verified.transaction_id
      ) {
        return this.replayDouble(current, verified.user_id);
      }
      return { ok: true, minted: false, reason: 'permit_consumed' };
    }

    await this.mint(
      verified.user_id,
      grant.rewardPoints,
      grant.action,
      grant.doubleLedgerKey,
    );
    if (grant.source === 'quest_task') {
      await this.reverseDoubleAfterMint(permit.user_id, grant.identity);
    }
    return { ok: true, minted: true };
  }

  /** Google retried a callback this permit already consumed: same row, same amount. */
  private async replayDouble(
    permit: RewardedAdPermitDocument,
    userId: string,
  ): Promise<RewardedAdSsvResult> {
    const points = permit.reward_points;
    const key = permit.point_idempotency_key;
    const source = permit.grant_source;
    if (
      !Number.isSafeInteger(points) ||
      (points as number) < 1 ||
      !key ||
      !isDoubleRewardSource(source)
    ) {
      this.logger.error('rewarded_ads_double_replay_incomplete');
      return { ok: true, minted: false, reason: 'permit_consumed' };
    }
    await this.mint(
      userId,
      points as number,
      DOUBLE_REWARD_ACTIONS[source],
      key,
    );
    if (source === 'quest_task' && permit.grant_key) {
      await this.reverseDoubleAfterMint(permit.user_id, permit.grant_key);
    }
    return { ok: true, minted: true, replay: true };
  }

  /** Offers for the app; never able to fail the daily-bonus status. */
  private async doubleStatus(
    userObjectId: Types.ObjectId,
    now: Date,
  ): Promise<RewardedAdsDoubleStatus> {
    if (!isRewardedAdsDoubleEnabled()) return null;
    const maxPoints = parseRewardedAdsDoubleMaxPoints();
    if (maxPoints === null) return null;
    try {
      return {
        maxPoints,
        offers: await this.double.listOffers(userObjectId, now, maxPoints),
      };
    } catch {
      this.logger.warn('rewarded_ads_double_offers_unavailable');
      return null;
    }
  }

  private async mint(
    userId: string,
    points: number,
    action: string,
    idempotencyKey: string,
  ): Promise<void> {
    await this.pointService.addPointsToUser(
      userId,
      points,
      AD_REWARD_CONVERSION_ID,
      action,
      idempotencyKey,
    );
  }

  /**
   * #4012: a double minted after its quest task reward was reversed is reversed
   * at once. Only the call that wrote the reversal row logs, and only the event
   * is logged, never an id.
   */
  private async reverseDoubleAfterMint(
    member: Types.ObjectId,
    identity: string,
  ): Promise<void> {
    const { created } = await this.double.reverseDoubleIfAwardReversed(
      member,
      identity,
    );
    if (created) this.logger.warn('rewarded_ads_double_reversed_after_mint');
  }

  private findOutstanding(userId: Types.ObjectId, now: Date) {
    return this.permitModel
      .findOne({
        user_id: userId,
        status: 'issued',
        expires_at: mongoose.trusted({ $gt: now }),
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
      {
        user_id: userId,
        status: 'issued',
        expires_at: mongoose.trusted({ $lte: now }),
      },
      { $set: { status: 'expired' } },
    );
  }

  private countConsumed(userId: Types.ObjectId, dayKey: string) {
    return this.permitModel.countDocuments({
      user_id: userId,
      status: 'consumed',
      day_key: dayKey,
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

  private requireDoubleMaxPoints(): number {
    const maxPoints = parseRewardedAdsDoubleMaxPoints();
    if (maxPoints === null) {
      throw new ServiceUnavailableException({
        code: 'REWARDED_ADS_MISCONFIGURED',
        message: 'Rewarded ads are temporarily unavailable.',
      });
    }
    return maxPoints;
  }
}
