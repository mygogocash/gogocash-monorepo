import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { Types } from 'mongoose';

import { MongoQuestProvisionalScoreEngineAdapter } from './quest-provisional-score.engine.mongo.adapter';
import {
  isEnginePort,
  QuestProvisionalScoreEnginePort,
} from './quest-provisional-score.engine.port';
import {
  provisionalScoreConsumerEnabled,
  provisionalScoreMode,
} from './quest-provisional-score.policy';
import {
  QUEST_PROVISIONAL_SCORE_LEGACY_ARG,
  QuestProvisionalScoreService,
} from './quest-provisional-score.service';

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
  private readonly engine: QuestProvisionalScoreEnginePort;
  private readonly scoreService: QuestProvisionalScoreService;

  /**
   * Nest injects the engine and the score service. `new Scanner(point,
   * lease, service)` still passes the two models; they are wrapped here.
   */
  constructor(
    @Optional()
    @Inject(QuestProvisionalScoreEnginePort)
    engineOrPoint?: unknown,
    @Optional()
    @Inject(QuestProvisionalScoreService)
    serviceOrLease?: unknown,
    @Optional()
    @Inject(QUEST_PROVISIONAL_SCORE_LEGACY_ARG)
    legacyService?: unknown,
  ) {
    if (!isEnginePort(engineOrPoint)) {
      this.engine = MongoQuestProvisionalScoreEngineAdapter.fromModels({
        point: engineOrPoint as never,
        lease: serviceOrLease as never,
      });
      this.scoreService = legacyService as QuestProvisionalScoreService;
      return;
    }
    this.engine = engineOrPoint as QuestProvisionalScoreEnginePort;
    this.scoreService = serviceOrLease as QuestProvisionalScoreService;
  }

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
    const lease = await this.engine.acquirePointGapLease(
      QUEST_POINT_GAP_SCAN_LEASE_KEY,
      now,
      ownerToken,
      new Date(now.getTime() + POINT_GAP_SCAN_LEASE_MS),
    );
    if (!lease || lease.owner_token !== ownerToken) return;

    let heartbeatError: Error | null = null;
    let heartbeatPromise = Promise.resolve();
    const heartbeat = setInterval(() => {
      if (heartbeatError) return;
      heartbeatPromise = heartbeatPromise
        .then(async () => {
          const heartbeatAt = new Date();
          const renewed = await this.engine.renewPointGapLease(
            QUEST_POINT_GAP_SCAN_LEASE_KEY,
            ownerToken,
            new Date(heartbeatAt.getTime() + POINT_GAP_SCAN_LEASE_MS),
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
        (lease.last_completed_at as Date | undefined) ??
        new Date(now.getTime() - POINT_GAP_SCAN_OVERLAP_MS);
      const cursorId = lease.last_completed_id as Types.ObjectId | undefined;
      const cursorFilter = cursorId
        ? {
            $or: [
              { updatedAt: { $gt: from, $lte: now } },
              { updatedAt: from, _id: { $gt: cursorId } },
            ],
          }
        : { updatedAt: { $gt: from, $lte: now } };
      const points = (await this.engine.scanPointGap(
        {
          $and: [
            {
              $or: [
                { action: 'referral', type: 'add' },
                {
                  action: { $regex: '^reward_quest_social' },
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
                  type: { $in: ['add', 'remove'] },
                  idempotency_key: { $regex: ':referrer:' },
                },
              ],
            },
            cursorFilter,
          ],
        },
        POINT_GAP_SCAN_LIMIT,
      )) as Array<{ _id?: unknown; updatedAt?: unknown }>;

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
      await this.engine.updatePointGapLease(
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
      await this.engine.updatePointGapLease(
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
