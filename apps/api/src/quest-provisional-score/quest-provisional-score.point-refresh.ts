import { randomUUID } from 'node:crypto';

import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Interval } from '@nestjs/schedule';
import mongoose, { Model, Types } from 'mongoose';
import { Point } from 'src/point/schemas/point.schema';

import {
  provisionalScoreConsumerEnabled,
  provisionalScoreMode,
} from './quest-provisional-score.policy';
import { QuestProvisionalScoreService } from './quest-provisional-score.service';
import {
  QuestProvisionalScoreLease,
  QuestProvisionalScoreLeaseDocument,
} from './schemas/quest-provisional-score-lease.schema';

export const QUEST_POINT_GAP_SCAN_LEASE_KEY =
  'quest-provisional-score:point-gap-scan:v1';
const POINT_GAP_SCAN_LEASE_MS = 25_000;
const POINT_GAP_SCAN_LEASE_HEARTBEAT_MS = 8_000;
const POINT_GAP_SCAN_LIMIT = 500;
const POINT_GAP_SCAN_OVERLAP_MS = 2 * 60_000;
export const QUEST_POINT_GAP_SCAN_MAX_AGE_MS = 60_000;

@Injectable()
export class QuestProvisionalScorePointRefresh {
  private readonly logger = new Logger(QuestProvisionalScorePointRefresh.name);

  constructor(
    @InjectModel(Point.name)
    private readonly pointModel: Model<Point>,
    @InjectModel(QuestProvisionalScoreLease.name)
    private readonly leaseModel: Model<QuestProvisionalScoreLeaseDocument>,
    private readonly scoreService: QuestProvisionalScoreService,
  ) {}

  @Interval('quest-provisional-score-point-gap-scan', 30_000)
  async scheduledPointGapScan(): Promise<void> {
    if (
      provisionalScoreMode() === 'off' ||
      !provisionalScoreConsumerEnabled()
    ) {
      return;
    }
    const now = new Date();
    const ownerToken = randomUUID();
    let lease: QuestProvisionalScoreLeaseDocument | null;
    try {
      lease = await this.leaseModel.findOneAndUpdate(
        {
          lease_key: QUEST_POINT_GAP_SCAN_LEASE_KEY,
          $or: [
            { expires_at: mongoose.trusted({ $lte: now }) },
            { owner_token: ownerToken },
            { expires_at: mongoose.trusted({ $exists: false }) },
          ],
        },
        {
          $setOnInsert: {
            lease_key: QUEST_POINT_GAP_SCAN_LEASE_KEY,
          },
          $set: {
            owner_token: ownerToken,
            expires_at: new Date(now.getTime() + POINT_GAP_SCAN_LEASE_MS),
          },
        },
        { upsert: true, returnDocument: 'after' },
      );
    } catch (error) {
      if ((error as { code?: number })?.code === 11000) return;
      throw error;
    }
    if (!lease || lease.owner_token !== ownerToken) return;

    let heartbeatError: Error | null = null;
    let heartbeatPromise = Promise.resolve();
    const heartbeat = setInterval(() => {
      if (heartbeatError) return;
      heartbeatPromise = heartbeatPromise
        .then(async () => {
          const heartbeatAt = new Date();
          const renewed = await this.leaseModel.updateOne(
            {
              lease_key: QUEST_POINT_GAP_SCAN_LEASE_KEY,
              owner_token: ownerToken,
            },
            {
              $set: {
                expires_at: new Date(
                  heartbeatAt.getTime() + POINT_GAP_SCAN_LEASE_MS,
                ),
              },
            },
          );
          if (renewed.matchedCount !== 1) {
            throw new Error('Quest Point gap-scan lease was lost.');
          }
        })
        .catch((error: unknown) => {
          heartbeatError =
            error instanceof Error
              ? error
              : new Error('Quest Point gap-scan lease renewal failed.');
        });
    }, POINT_GAP_SCAN_LEASE_HEARTBEAT_MS);
    heartbeat.unref?.();

    try {
      const from =
        lease.last_completed_at ??
        new Date(now.getTime() - POINT_GAP_SCAN_OVERLAP_MS);
      const cursorId = lease.last_completed_id;
      const cursorFilter = cursorId
        ? {
            $or: [
              { updatedAt: mongoose.trusted({ $gt: from, $lte: now }) },
              { updatedAt: from, _id: mongoose.trusted({ $gt: cursorId }) },
            ],
          }
        : { updatedAt: mongoose.trusted({ $gt: from, $lte: now }) };
      const points = await this.pointModel
        .find({
          $and: [
            {
              $or: [
                { action: 'referral', type: 'add' },
                {
                  action: mongoose.trusted({ $regex: '^reward_quest_social' }),
                  type: 'add',
                },
                // Quest task referral awards feed the board's referral column
                // now that the flat signup bonus is gone. Without this the
                // sweep would never notice a half that paid late.
                //
                // `remove` is swept too, unlike the add-only sources above: a
                // refunded half writes a compensating row, and the board has to
                // be rebuilt to give the points back.
                {
                  action: 'quest_task_v2',
                  type: mongoose.trusted({ $in: ['add', 'remove'] }),
                  idempotency_key: mongoose.trusted({ $regex: ':referrer:' }),
                },
              ],
            },
            cursorFilter,
          ],
        })
        .sort({ updatedAt: 1, _id: 1 })
        .limit(POINT_GAP_SCAN_LIMIT)
        .lean();

      let highWaterAt = now;
      let highWaterId: Types.ObjectId | undefined;
      for (const point of points) {
        if (heartbeatError) throw heartbeatError;
        const updatedAt = validDate(
          (point as unknown as Record<string, unknown>).updatedAt,
        );
        await this.scoreService.refreshPointDerivedProjection(
          point._id,
          updatedAt ?? now,
        );
        if (updatedAt) {
          highWaterAt = updatedAt;
          highWaterId = new Types.ObjectId(String(point._id));
        }
      }
      await heartbeatPromise;
      if (heartbeatError) throw heartbeatError;
      const hasMore = points.length === POINT_GAP_SCAN_LIMIT;
      if (!hasMore) {
        // Re-scan a bounded recent overlap on the next tick. Refreshes are
        // idempotent, and this closes the query/checkpoint race for a Point
        // inserted after the query with an already-assigned timestamp.
        highWaterAt = new Date(now.getTime() - POINT_GAP_SCAN_OVERLAP_MS);
        highWaterId = undefined;
      }
      await this.leaseModel.updateOne(
        {
          lease_key: QUEST_POINT_GAP_SCAN_LEASE_KEY,
          owner_token: ownerToken,
        },
        {
          $set: {
            last_completed_at: highWaterAt,
            ...(hasMore && highWaterId
              ? { last_completed_id: highWaterId }
              : {}),
            ...(!hasMore ? { point_scan_completed_at: now } : {}),
            expires_at: now,
          },
          $unset: {
            last_error_code: 1,
            ...(hasMore ? { point_scan_completed_at: 1 } : {}),
            ...(!hasMore ? { last_completed_id: 1 } : {}),
          },
        },
      );
      if (points.length > 0) {
        this.logger.log(
          `quest_provisional_score_point_gap_scan points=${points.length}`,
        );
      }
    } catch (error) {
      clearInterval(heartbeat);
      await heartbeatPromise;
      await this.leaseModel.updateOne(
        {
          lease_key: QUEST_POINT_GAP_SCAN_LEASE_KEY,
          owner_token: ownerToken,
        },
        {
          $set: {
            expires_at: now,
            last_error_code: 'point_gap_scan_failed',
          },
        },
      );
      throw error;
    } finally {
      clearInterval(heartbeat);
      await heartbeatPromise;
    }
  }
}

function validDate(value: unknown): Date | null {
  const parsed = value instanceof Date ? value : new Date(String(value ?? ''));
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}
