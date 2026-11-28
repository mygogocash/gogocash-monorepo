import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Types } from 'mongoose';
import { Quest, QuestProvisionalScoring } from 'src/point/schemas/quest.schema';

import { MongoQuestProvisionalScoreBoardAdapter } from './quest-provisional-score.board.mongo.adapter';
import {
  isBoardPort,
  QuestProvisionalScoreBoardPort,
  type BoardQuery,
} from './quest-provisional-score.board.port';
import {
  provisionalScoreMode,
  provisionalScoreQuestIds,
  TRACKED_PENDING_POLICY,
} from './quest-provisional-score.policy';
import { canonicalQuestScoreProjectionEvidence } from './quest-provisional-score.evidence';
import { QUEST_POINT_GAP_SCAN_MAX_AGE_MS } from './quest-provisional-score.point-refresh';
import { QUEST_PROVISIONAL_SCORE_LEGACY_ARG } from './quest-provisional-score.service';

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
  private readonly board: QuestProvisionalScoreBoardPort;

  /**
   * Nest injects the board port (#6403 Part 5). It is not optional: a
   * context that does not provide it fails at boot, so Nest never reaches
   * the hand-built branch. A hand-built `new QuestProvisionalScoreReadService(quest, projection, job, lease)`
   * (the founder-locked `point/quest-referral-leaderboard.mongo.spec.ts`)
   * passes its four models, which the MongoDB adapter wraps; a missing one
   * refuses to build.
   */
  constructor(
    @Inject(QuestProvisionalScoreBoardPort)
    board?: unknown,
    @Optional()
    @Inject(QUEST_PROVISIONAL_SCORE_LEGACY_ARG)
    projection?: unknown,
    @Optional()
    @Inject(QUEST_PROVISIONAL_SCORE_LEGACY_ARG)
    job?: unknown,
    @Optional()
    @Inject(QUEST_PROVISIONAL_SCORE_LEGACY_ARG)
    lease?: unknown,
  ) {
    this.board = isBoardPort(board)
      ? board
      : MongoQuestProvisionalScoreBoardAdapter.fromModels({
          quest: board,
          projection,
          job,
          lease,
        });
  }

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
    const query: BoardQuery = {
      questId: String(quest._id),
      projectionVersion: config.projection_version,
    };
    if (userId) {
      if (!Types.ObjectId.isValid(userId)) {
        throw new BadRequestException('Invalid user id');
      }
      query.userId = userId;
    }
    return this.board.boardRows(query);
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
    const quest = await this.board.findQuestById(questId);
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
    const quest = await this.board.findQuestById(questId);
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
    const [
      jobCounts,
      oldestQueued,
      projections,
      gapScanLease,
      pointGapScanLease,
      reconciliationLease,
      lastCompleted,
    ] = await Promise.all([
      this.board.countJobsByStatus(questId),
      this.board.findOldestQueuedJob(questId),
      this.board.adminProjectionRows(questId, metadata.projection_version),
      this.board.findGapScanLeaseStatus(),
      this.board.findPointGapScanLeaseStatus(),
      this.board.findReconciliationLeaseStatus(),
      this.board.findLastCompletedJob(questId),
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
