import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model, Types } from 'mongoose';
import {
  Quest,
  QuestDocument,
  QuestProvisionalScoring,
} from 'src/point/schemas/quest.schema';

import {
  provisionalScoreMode,
  provisionalScoreQuestIds,
  TRACKED_PENDING_POLICY,
} from './quest-provisional-score.policy';
import {
  canonicalQuestScoreProjectionEvidence,
  QuestScoreProjectionEvidenceRow,
} from './quest-provisional-score.evidence';
import {
  QUEST_POINT_GAP_SCAN_LEASE_KEY,
  QUEST_POINT_GAP_SCAN_MAX_AGE_MS,
} from './quest-provisional-score.point-refresh';
import {
  QuestProvisionalScoreJob,
  QuestProvisionalScoreJobDocument,
} from './schemas/quest-provisional-score-job.schema';
import {
  QuestProvisionalScoreLease,
  QuestProvisionalScoreLeaseDocument,
} from './schemas/quest-provisional-score-lease.schema';
import {
  QuestUserScoreProjection,
  QuestUserScoreProjectionDocument,
} from './schemas/quest-user-score-projection.schema';

export type PublicQuestScoringMetadata = {
  policy: 'tracked_pending_v1';
  state: 'shadow' | 'live' | 'frozen';
  projection_version: number;
  window_start_at: string;
  window_end_exclusive_at: string;
  arrival_grace_end_at: string;
  frozen_at: string | null;
};

@Injectable()
export class QuestProvisionalScoreReadService {
  constructor(
    @InjectModel(Quest.name)
    private readonly questModel: Model<QuestDocument>,
    @InjectModel(QuestUserScoreProjection.name)
    private readonly projectionModel: Model<QuestUserScoreProjectionDocument>,
    @InjectModel(QuestProvisionalScoreJob.name)
    private readonly jobModel: Model<QuestProvisionalScoreJobDocument>,
    @InjectModel(QuestProvisionalScoreLease.name)
    private readonly leaseModel: Model<QuestProvisionalScoreLeaseDocument>,
  ) {}

  publicMetadata(
    quest: Partial<Quest> & { _id?: unknown },
  ): PublicQuestScoringMetadata | undefined {
    const metadata = this.configuredMetadata(quest);
    if (!metadata) return undefined;
    const mode = provisionalScoreMode();
    if (
      mode === 'off' ||
      ((metadata.state === 'live' || metadata.state === 'frozen') &&
        mode !== 'live')
    ) {
      return undefined;
    }
    return metadata;
  }

  shouldServeProjection(quest: Partial<Quest> & { _id?: unknown }): boolean {
    const config = quest.provisional_scoring;
    return (
      provisionalScoreMode() === 'live' &&
      Boolean(config) &&
      this.allowlisted(quest._id, config) &&
      (config?.state === 'live' || config?.state === 'frozen')
    );
  }

  async leaderboard(
    quest: Partial<Quest> & { _id?: unknown },
    userId?: string,
  ): Promise<Array<Record<string, unknown>>> {
    if (!this.shouldServeProjection(quest)) {
      throw new Error('Quest provisional score projection is not readable.');
    }
    const config = quest.provisional_scoring!;
    const match: Record<string, unknown> = {
      quest_id: new Types.ObjectId(String(quest._id)),
      projection_version: config.projection_version,
      score: mongoose.trusted({ $gt: 0 }),
    };
    if (userId) {
      if (!Types.ObjectId.isValid(userId)) {
        throw new BadRequestException('Invalid user id');
      }
      match.user_id = new Types.ObjectId(userId);
    }
    return this.projectionModel.aggregate([
      { $match: match },
      { $sort: { score: -1, user_id: 1 } },
      {
        $lookup: {
          from: 'users',
          localField: 'user_id',
          foreignField: '_id',
          as: 'user',
        },
      },
      { $unwind: '$user' },
      {
        $project: {
          _id: '$user_id',
          user_id: '$user_id',
          username: mongoose.trusted({ $ifNull: ['$user.username', ''] }),
          point: '$score',
          extra_point_received: '$merchant_bonus_points',
          extra_point_referral: '$referral_points',
          point_social_reward: '$social_points',
          bonus_over_300_received: '$threshold_bonus_points',
          conversion: mongoose.trusted({ $literal: [] }),
        },
      },
    ]);
  }

  /**
   * Viewer-safe live-scoring flag for Quest home (#4246 BE-14). Same 400/404
   * words as `adminStatus` / `score-status`, without job counts or leases.
   */
  async liveScoring(questId: string): Promise<{
    quest_id: string;
    configured: boolean;
    mode: ReturnType<typeof provisionalScoreMode>;
    live: boolean;
  }> {
    if (!Types.ObjectId.isValid(questId)) {
      throw new BadRequestException('Invalid quest id');
    }
    const quest = await this.questModel.findById(questId).lean();
    if (!quest) throw new NotFoundException('Quest not found');
    const configured = Boolean(this.configuredMetadata(quest));
    const mode = provisionalScoreMode();
    return {
      quest_id: questId,
      configured,
      mode,
      live: configured && mode === 'live',
    };
  }

  async adminStatus(questId: string): Promise<Record<string, unknown>> {
    if (!Types.ObjectId.isValid(questId)) {
      throw new BadRequestException('Invalid quest id');
    }
    const quest = await this.questModel.findById(questId).lean();
    if (!quest) throw new NotFoundException('Quest not found');
    // The protected status endpoint must remain useful while the master switch
    // is off. Public metadata is intentionally suppressed in that state so a
    // customer can never see a provisional label beside a legacy score.
    const metadata = this.configuredMetadata(quest);
    if (!metadata) {
      return {
        quest_id: questId,
        configured: false,
        mode: provisionalScoreMode(),
      };
    }
    const questObjectId = new Types.ObjectId(questId);
    const [
      jobCounts,
      oldestQueued,
      projections,
      gapScanLease,
      pointGapScanLease,
      reconciliationLease,
      lastCompleted,
    ] = await Promise.all([
      this.jobModel.aggregate([
        { $match: { quest_id: questObjectId } },
        { $group: { _id: '$status', count: mongoose.trusted({ $sum: 1 }) } },
      ]),
      this.jobModel
        .findOne({
          quest_id: questObjectId,
          status: mongoose.trusted({ $in: ['pending', 'leased', 'retryable'] }),
        })
        .sort({ createdAt: 1 })
        .select('createdAt')
        .lean(),
      this.projectionModel.aggregate<
        QuestScoreProjectionEvidenceRow & { projected_at: Date }
      >([
        {
          $match: {
            quest_id: questObjectId,
            projection_version: metadata.projection_version,
            score: mongoose.trusted({ $gt: 0 }),
          },
        },
        {
          $lookup: {
            from: 'users',
            localField: 'user_id',
            foreignField: '_id',
            as: '_admin_user',
          },
        },
        { $match: { '_admin_user.0': mongoose.trusted({ $exists: true }) } },
        { $sort: { score: -1, user_id: 1 } },
        {
          $project: {
            _id: 0,
            user_id: 1,
            conversion_points: 1,
            merchant_bonus_points: 1,
            threshold_bonus_points: 1,
            referral_points: 1,
            social_points: 1,
            score: 1,
            source_high_water: 1,
            projected_at: 1,
          },
        },
      ]),
      this.leaseModel
        .findOne({ lease_key: 'quest-provisional-score:gap-scan:v1' })
        .select('last_completed_at')
        .lean(),
      this.leaseModel
        .findOne({ lease_key: QUEST_POINT_GAP_SCAN_LEASE_KEY })
        .select(
          'expires_at point_scan_completed_at last_completed_at last_completed_id last_error_code',
        )
        .lean(),
      this.leaseModel
        .findOne({
          lease_key: 'quest-provisional-score:authoritative-reconciliation:v1',
        })
        .select(
          'reconciliation_high_water_id last_reconciliation_at backoff_until backoff_attempts last_error_code',
        )
        .lean(),
      this.jobModel
        .findOne({ quest_id: questObjectId, status: 'completed' })
        .sort({ completed_at: -1 })
        .select('completed_at')
        .lean(),
    ]);
    const counts = Object.fromEntries(
      jobCounts.map((row) => [String(row._id), Number(row.count)]),
    );
    const projectionEvidence =
      canonicalQuestScoreProjectionEvidence(projections);
    const projectedAt = projections
      .map((row) => row.projected_at?.getTime() ?? 0)
      .reduce((latest, value) => Math.max(latest, value), 0);
    const createdAt = oldestQueued
      ? new Date(
          (oldestQueued as unknown as { createdAt: Date }).createdAt,
        ).getTime()
      : 0;
    const now = new Date();
    const pointScanCompletedAt =
      pointGapScanLease?.point_scan_completed_at ?? null;
    const pointScanAgeMs =
      pointScanCompletedAt && pointScanCompletedAt <= now
        ? now.getTime() - pointScanCompletedAt.getTime()
        : null;
    return {
      quest_id: questId,
      configured: true,
      mode: provisionalScoreMode(),
      scoring: metadata,
      lag_ms: createdAt > 0 ? Math.max(0, Date.now() - createdAt) : 0,
      job_counts: counts,
      failed_jobs: Number(counts.retryable ?? 0),
      quarantines: Number(counts.quarantined ?? 0),
      projection_rows: projections.length,
      projection_hash: projectionEvidence.projectionHash,
      ranked_leaderboard_hash: projectionEvidence.rankedLeaderboardHash,
      tie_cohorts_hash: projectionEvidence.tieCohortsHash,
      tie_cohorts: projectionEvidence.tieCohorts.length,
      high_water_mark:
        projectedAt > 0 ? new Date(projectedAt).toISOString() : null,
      last_reconciliation_at:
        reconciliationLease?.last_reconciliation_at?.toISOString() ?? null,
      last_gap_scan_at: gapScanLease?.last_completed_at?.toISOString() ?? null,
      point_gap_scan: {
        last_completed_at: pointScanCompletedAt?.toISOString() ?? null,
        checkpoint_at:
          pointGapScanLease?.last_completed_at?.toISOString() ?? null,
        age_ms: pointScanAgeMs,
        fresh:
          pointScanAgeMs !== null &&
          pointScanAgeMs <= QUEST_POINT_GAP_SCAN_MAX_AGE_MS,
        caught_up: !pointGapScanLease?.last_completed_id,
        in_progress: Boolean(
          pointGapScanLease?.expires_at && pointGapScanLease.expires_at > now,
        ),
        last_error_code: pointGapScanLease?.last_error_code ?? null,
      },
      reconciliation: {
        in_progress: Boolean(reconciliationLease?.reconciliation_high_water_id),
        backoff_until:
          reconciliationLease?.backoff_until?.toISOString() ?? null,
        backoff_attempts: Number(reconciliationLease?.backoff_attempts ?? 0),
        last_error_code: reconciliationLease?.last_error_code ?? null,
      },
      last_completed_job_at: lastCompleted?.completed_at?.toISOString() ?? null,
    };
  }

  private allowlisted(
    questId: unknown,
    config: QuestProvisionalScoring,
  ): boolean {
    return (
      config.policy === TRACKED_PENDING_POLICY &&
      provisionalScoreQuestIds().has(String(questId ?? '').toLowerCase()) &&
      config.projection_version >= 1 &&
      config.window_start_at instanceof Date &&
      config.window_end_exclusive_at instanceof Date &&
      config.arrival_grace_end_at instanceof Date &&
      config.window_start_at < config.window_end_exclusive_at &&
      config.window_end_exclusive_at < config.arrival_grace_end_at &&
      (config.state === 'frozen') === config.frozen_at instanceof Date
    );
  }

  private configuredMetadata(
    quest: Partial<Quest> & { _id?: unknown },
  ): PublicQuestScoringMetadata | undefined {
    const config = quest.provisional_scoring;
    if (!config || !this.allowlisted(quest._id, config)) return undefined;
    return {
      policy: TRACKED_PENDING_POLICY,
      state: config.state,
      projection_version: config.projection_version,
      window_start_at: config.window_start_at.toISOString(),
      window_end_exclusive_at: config.window_end_exclusive_at.toISOString(),
      arrival_grace_end_at: config.arrival_grace_end_at.toISOString(),
      frozen_at: config.frozen_at?.toISOString() ?? null,
    };
  }
}
