import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Types, type Model } from 'mongoose';
import { Quest, type QuestDocument } from 'src/point/schemas/quest.schema';

import {
  QuestProvisionalScoreBoardPort,
  type AdminProjectionRow,
  type BoardQuery,
  type BoardQuestRow,
  type CompletedJobRow,
  type GapScanLeaseStatus,
  type JobStatusCount,
  type PointGapScanLeaseStatus,
  type QueuedJobRow,
  type ReconciliationLeaseStatus,
} from './quest-provisional-score.board.port';
import { QUEST_POINT_GAP_SCAN_LEASE_KEY } from './quest-provisional-score.point-refresh';
import {
  QuestProvisionalScoreJob,
  type QuestProvisionalScoreJobDocument,
} from './schemas/quest-provisional-score-job.schema';
import {
  QuestProvisionalScoreLease,
  type QuestProvisionalScoreLeaseDocument,
} from './schemas/quest-provisional-score-lease.schema';
import {
  QuestUserScoreProjection,
  type QuestUserScoreProjectionDocument,
} from './schemas/quest-user-score-projection.schema';

const GAP_SCAN_LEASE_KEY = 'quest-provisional-score:gap-scan:v1';
const RECONCILIATION_LEASE_KEY =
  'quest-provisional-score:authoritative-reconciliation:v1';

/** The models a hand-built adapter takes (the read service's positional arguments). */
export type BoardModels = {
  quest: unknown;
  projection: unknown;
  job: unknown;
  lease: unknown;
};

/**
 * `QuestProvisionalScoreBoardPort` on MongoDB: the read service's ten
 * queries as main sent them, call for call (the same filters, pipelines,
 * projections, sorts and lean reads).
 */
@Injectable()
export class MongoQuestProvisionalScoreBoardAdapter extends QuestProvisionalScoreBoardPort {
  constructor(
    @InjectModel(Quest.name)
    readonly questModel: Model<QuestDocument>,
    @InjectModel(QuestUserScoreProjection.name)
    readonly projectionModel: Model<QuestUserScoreProjectionDocument>,
    @InjectModel(QuestProvisionalScoreJob.name)
    readonly jobModel: Model<QuestProvisionalScoreJobDocument>,
    @InjectModel(QuestProvisionalScoreLease.name)
    readonly leaseModel: Model<QuestProvisionalScoreLeaseDocument>,
  ) {
    super();
  }

  /** For a hand-built read service. Every model must be given. */
  static fromModels(
    models: BoardModels,
  ): MongoQuestProvisionalScoreBoardAdapter {
    for (const name of ['quest', 'projection', 'job', 'lease'] as const) {
      if (!models[name]) {
        throw new Error(`The provisional-score board has no ${name} model.`);
      }
    }
    return new MongoQuestProvisionalScoreBoardAdapter(
      models.quest as never,
      models.projection as never,
      models.job as never,
      models.lease as never,
    );
  }

  async findQuestById(questId: string): Promise<BoardQuestRow | null> {
    return (await this.questModel
      .findById(questId)
      .lean()) as unknown as BoardQuestRow | null;
  }

  async boardRows(query: BoardQuery): Promise<Array<Record<string, unknown>>> {
    const match: Record<string, unknown> = {
      quest_id: new Types.ObjectId(query.questId),
      projection_version: query.projectionVersion,
      score: { $gt: 0 },
    };
    if (query.userId !== undefined) {
      match.user_id = new Types.ObjectId(query.userId);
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
          username: { $ifNull: ['$user.username', ''] },
          point: '$score',
          extra_point_received: '$merchant_bonus_points',
          extra_point_referral: '$referral_points',
          point_social_reward: '$social_points',
          bonus_over_300_received: '$threshold_bonus_points',
          conversion: { $literal: [] },
        },
      },
    ]);
  }

  async countJobsByStatus(questId: string): Promise<JobStatusCount[]> {
    return this.jobModel.aggregate<JobStatusCount>([
      { $match: { quest_id: new Types.ObjectId(questId) } },
      { $group: { _id: '$status', count: { $sum: 1 } } },
    ]);
  }

  async findOldestQueuedJob(questId: string): Promise<QueuedJobRow | null> {
    return (await this.jobModel
      .findOne({
        quest_id: new Types.ObjectId(questId),
        status: { $in: ['pending', 'leased', 'retryable'] },
      })
      .sort({ createdAt: 1 })
      .select('createdAt')
      .lean()) as unknown as QueuedJobRow | null;
  }

  async adminProjectionRows(
    questId: string,
    projectionVersion: number,
  ): Promise<AdminProjectionRow[]> {
    return this.projectionModel.aggregate<AdminProjectionRow>([
      {
        $match: {
          quest_id: new Types.ObjectId(questId),
          projection_version: projectionVersion,
          score: { $gt: 0 },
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
      { $match: { '_admin_user.0': { $exists: true } } },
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
    ]);
  }

  async findGapScanLeaseStatus(): Promise<GapScanLeaseStatus | null> {
    return (await this.leaseModel
      .findOne({ lease_key: GAP_SCAN_LEASE_KEY })
      .select('last_completed_at')
      .lean()) as unknown as GapScanLeaseStatus | null;
  }

  async findPointGapScanLeaseStatus(): Promise<PointGapScanLeaseStatus | null> {
    return (await this.leaseModel
      .findOne({ lease_key: QUEST_POINT_GAP_SCAN_LEASE_KEY })
      .select(
        'expires_at point_scan_completed_at last_completed_at last_completed_id last_error_code',
      )
      .lean()) as unknown as PointGapScanLeaseStatus | null;
  }

  async findReconciliationLeaseStatus(): Promise<ReconciliationLeaseStatus | null> {
    return (await this.leaseModel
      .findOne({ lease_key: RECONCILIATION_LEASE_KEY })
      .select(
        'reconciliation_high_water_id last_reconciliation_at backoff_until backoff_attempts last_error_code',
      )
      .lean()) as unknown as ReconciliationLeaseStatus | null;
  }

  async findLastCompletedJob(questId: string): Promise<CompletedJobRow | null> {
    return (await this.jobModel
      .findOne({ quest_id: new Types.ObjectId(questId), status: 'completed' })
      .sort({ completed_at: -1 })
      .select('completed_at')
      .lean()) as unknown as CompletedJobRow | null;
  }
}

export const QUEST_PROVISIONAL_SCORE_BOARD_PROVIDER: Provider = {
  provide: QuestProvisionalScoreBoardPort,
  useClass: MongoQuestProvisionalScoreBoardAdapter,
};
