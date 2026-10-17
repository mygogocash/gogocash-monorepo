import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { randomUUID } from 'node:crypto';
import { Model, Types, isValidObjectId } from 'mongoose';

import { PointService } from 'src/point/point.service';

import { bangkokDayKey } from './rewarded-ads-day';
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
};

export type RewardedAdSsvResult = {
  ok: true;
  minted: boolean;
  replay?: boolean;
  reason?:
    'daily_cap' | 'permit_consumed' | 'expired' | 'disabled' | 'misconfigured';
};

@Injectable()
export class RewardedAdsService {
  constructor(
    @InjectModel(RewardedAdPermit.name)
    private readonly permitModel: Model<RewardedAdPermitDocument>,
    private readonly pointService: PointService,
    private readonly ssv: RewardedAdsSsvVerifier,
  ) {}

  async issuePermit(
    userId: string,
    placementId: string,
    now: Date = new Date(),
  ): Promise<RewardedAdPermitResult> {
    const userObjectId = this.requireUserObjectId(userId);
    if (placementId !== AD_REWARD_PLACEMENT_DAILY_BONUS) {
      throw new BadRequestException({
        code: 'REWARDED_ADS_UNKNOWN_PLACEMENT',
        message: 'Unknown rewarded-ad placement.',
      });
    }
    const { cap } = this.requireMintConfig();
    const dayKey = bangkokDayKey(now);
    await this.expireStaleIssuedPermits(userObjectId, now);
    const consumed = await this.countConsumed(userObjectId, dayKey);
    const outstanding = await this.permitModel
      .findOne({
        user_id: userObjectId,
        status: 'issued',
        expires_at: { $gt: now },
      })
      .exec();
    if (outstanding) {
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
      if ((error as { code?: number })?.code !== 11000) throw error;
      const raced = await this.permitModel
        .findOne({
          user_id: userObjectId,
          status: 'issued',
          expires_at: { $gt: now },
        })
        .exec();
      if (raced) {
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

  async getStatus(userId: string, now: Date = new Date()) {
    const userObjectId = this.requireUserObjectId(userId);
    const { cap } = this.requireMintConfig();
    const dayKey = bangkokDayKey(now);
    const consumed = await this.countConsumed(userObjectId, dayKey);
    const outstanding = await this.permitModel
      .findOne({
        user_id: userObjectId,
        status: 'issued',
        expires_at: { $gt: now },
      })
      .exec();
    const last = await this.permitModel
      .findOne({ user_id: userObjectId, status: 'consumed' })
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
        await this.permitModel.updateMany(
          { permit_id: permit.permit_id, status: 'issued' },
          { $set: { status: 'expired' } },
        );
      }
      return { ok: true, minted: false, reason: 'expired' };
    }

    const consumed = await this.countConsumed(permit.user_id, permit.day_key);
    if (consumed >= cap) {
      await this.permitModel.updateMany(
        { permit_id: permit.permit_id, status: 'issued' },
        { $set: { status: 'expired' } },
      );
      return { ok: true, minted: false, reason: 'daily_cap' };
    }

    const claimed = await this.permitModel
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
        await this.mint(verified.user_id, points, idempotencyKey);
        return { ok: true, minted: true, replay: true };
      }
      return { ok: true, minted: false, reason: 'permit_consumed' };
    }

    await this.mint(verified.user_id, points, idempotencyKey);
    return { ok: true, minted: true };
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
    );
  }

  private expireStaleIssuedPermits(userId: Types.ObjectId, now: Date) {
    return this.permitModel.updateMany(
      { user_id: userId, status: 'issued', expires_at: { $lte: now } },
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
}
