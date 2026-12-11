import { Inject, Injectable, Optional } from '@nestjs/common';

import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';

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
import {
  decodeQuestRow,
  parsePgDate,
  pgQuestSelectColumns,
  pgUtcSelect,
  requireObjectIdHex,
  toObjectId,
  type PgQuestRow,
} from './quest-provisional-score.postgres.helpers';

const GAP_SCAN_KEY = 'quest-provisional-score:gap-scan:v1';
const POINT_GAP_SCAN_KEY = 'quest-provisional-score:point-gap-scan:v1';
const RECONCILIATION_KEY =
  'quest-provisional-score:authoritative-reconciliation:v1';

type PgBoardProjectionRow = {
  user_id: string;
  username: string | null;
  score: string;
  merchant_bonus_points: string | null;
  threshold_bonus_points: string;
  referral_points: string;
  social_points: string;
};

type PgAdminProjectionRow = {
  user_id: string;
  conversion_points: string;
  merchant_bonus_points: string | null;
  threshold_bonus_points: string;
  referral_points: string;
  social_points: string;
  score: string;
  source_high_water: string;
  projected_at: unknown;
};

type PgJobStatusCountRow = {
  _id: string | null;
  count: number;
};

type PgQueuedJobRow = {
  id: string;
  created_at: unknown;
};

type PgCompletedJobRow = {
  id: string;
  completed_at: unknown;
};

type PgLeaseStatusRow = {
  id: string;
  expires_at: unknown;
  last_completed_at: unknown;
  last_completed_at_stored: boolean;
  point_scan_completed_at: unknown;
  last_completed_id: string | null;
  reconciliation_high_water_id: string | null;
  last_reconciliation_at: unknown;
  backoff_until: unknown;
  backoff_attempts: number | null;
  last_error_code: string | null;
};

/**
 * Direct-`pg` PostgreSQL adapter for {@link QuestProvisionalScoreBoardPort}
 * backed by `quests` (`0030_quests.sql`), `users` (`0005_core_users.sql`), and
 * `quest_user_score_projections` / `quest_provisional_score_jobs` /
 * `quest_provisional_score_leases` (`0018_quest_provisional_score.sql`).
 */
@Injectable()
export class PostgresQuestProvisionalScoreBoardAdapter extends QuestProvisionalScoreBoardPort {
  private readonly db: PgQueryExecutor;
  private readonly questsTable: PgRawSql;
  private readonly usersTable: PgRawSql;
  private readonly projectionsTable: PgRawSql;
  private readonly jobsTable: PgRawSql;
  private readonly leasesTable: PgRawSql;

  constructor(
    @Inject(POSTGRES_POOL) pool: PgConnection,
    @Optional() schema?: string,
  ) {
    super();
    this.db = toPgExecutor(pool);
    this.questsTable = pgTable('quests', schema);
    this.usersTable = pgTable('users', schema);
    this.projectionsTable = pgTable('quest_user_score_projections', schema);
    this.jobsTable = pgTable('quest_provisional_score_jobs', schema);
    this.leasesTable = pgTable('quest_provisional_score_leases', schema);
  }

  async findQuestById(questId: string): Promise<BoardQuestRow | null> {
    const idHex = requireObjectIdHex(questId);
    const rows = await this.db.query<PgQuestRow>(pgSql`
      SELECT ${pgQuestSelectColumns()}
      FROM ${this.questsTable}
      WHERE id = ${idHex}
      LIMIT 1
    `);
    const row = rows[0];
    return row ? (decodeQuestRow(row) as unknown as BoardQuestRow) : null;
  }

  async boardRows(query: BoardQuery): Promise<Array<Record<string, unknown>>> {
    const questIdHex = requireObjectIdHex(query.questId);
    const userFilter =
      query.userId !== undefined
        ? pgSql`AND p.user_id = ${requireObjectIdHex(query.userId)}`
        : pgSql``;
    const rows = await this.db.query<PgBoardProjectionRow>(pgSql`
      SELECT
        p.user_id AS user_id,
        u.username AS username,
        p.score AS score,
        p.merchant_bonus_points AS merchant_bonus_points,
        p.threshold_bonus_points AS threshold_bonus_points,
        p.referral_points AS referral_points,
        p.social_points AS social_points
      FROM ${this.projectionsTable} p
      INNER JOIN ${this.usersTable} u ON u.id = p.user_id
      WHERE p.quest_id = ${questIdHex}
        AND p.projection_version = ${query.projectionVersion}
        AND p.score > 0
        ${userFilter}
      ORDER BY p.score DESC, p.user_id ASC
    `);
    return rows.map((row) => {
      const userId = toObjectId(row.user_id);
      const out: Record<string, unknown> = {
        _id: userId,
        user_id: userId,
        username: row.username ?? '',
        point: Number(row.score),
      };
      if (row.merchant_bonus_points !== null) {
        out.extra_point_received = Number(row.merchant_bonus_points);
      }
      out.extra_point_referral = Number(row.referral_points);
      out.point_social_reward = Number(row.social_points);
      out.bonus_over_300_received = Number(row.threshold_bonus_points);
      out.conversion = [];
      return out;
    });
  }

  async countJobsByStatus(questId: string): Promise<JobStatusCount[]> {
    const questIdHex = requireObjectIdHex(questId);
    const rows = await this.db.query<PgJobStatusCountRow>(pgSql`
      SELECT
        status AS _id,
        count(*)::int AS count
      FROM ${this.jobsTable}
      WHERE quest_id = ${questIdHex}
      GROUP BY status
    `);
    return rows.map((row) => ({
      _id: row._id,
      count: Number(row.count),
    }));
  }

  async findOldestQueuedJob(questId: string): Promise<QueuedJobRow | null> {
    const questIdHex = requireObjectIdHex(questId);
    const rows = await this.db.query<PgQueuedJobRow>(pgSql`
      SELECT
        id,
        ${pgUtcSelect('created_at', 'created_at')}
      FROM ${this.jobsTable}
      WHERE quest_id = ${questIdHex}
        AND status IN ('pending', 'leased', 'retryable')
      ORDER BY created_at ASC NULLS FIRST, id ASC
      LIMIT 1
    `);
    const row = rows[0];
    if (!row) return null;
    const out: QueuedJobRow = { _id: toObjectId(row.id) };
    const createdAt = parsePgDate(row.created_at);
    if (createdAt !== undefined) {
      out.createdAt = createdAt;
    }
    return out;
  }

  async adminProjectionRows(
    questId: string,
    projectionVersion: number,
  ): Promise<AdminProjectionRow[]> {
    const questIdHex = requireObjectIdHex(questId);
    const rows = await this.db.query<PgAdminProjectionRow>(pgSql`
      SELECT
        p.user_id AS user_id,
        p.conversion_points AS conversion_points,
        p.merchant_bonus_points AS merchant_bonus_points,
        p.threshold_bonus_points AS threshold_bonus_points,
        p.referral_points AS referral_points,
        p.social_points AS social_points,
        p.score AS score,
        p.source_high_water AS source_high_water,
        ${pgUtcSelect('p.projected_at', 'projected_at')}
      FROM ${this.projectionsTable} p
      INNER JOIN ${this.usersTable} u ON u.id = p.user_id
      WHERE p.quest_id = ${questIdHex}
        AND p.projection_version = ${projectionVersion}
        AND p.score > 0
      ORDER BY p.score DESC, p.user_id ASC
    `);
    return rows.map((row) => {
      const out: Record<string, unknown> = {
        user_id: toObjectId(row.user_id),
        conversion_points: Number(row.conversion_points),
        threshold_bonus_points: Number(row.threshold_bonus_points),
        referral_points: Number(row.referral_points),
        social_points: Number(row.social_points),
        score: Number(row.score),
        source_high_water: row.source_high_water,
      };
      if (row.merchant_bonus_points !== null) {
        out.merchant_bonus_points = Number(row.merchant_bonus_points);
      }
      const projectedAt = parsePgDate(row.projected_at);
      if (projectedAt !== undefined) {
        out.projected_at = projectedAt;
      }
      return out as unknown as AdminProjectionRow;
    });
  }

  async findGapScanLeaseStatus(): Promise<GapScanLeaseStatus | null> {
    const row = await this.findLeaseStatusRow(GAP_SCAN_KEY);
    if (!row) return null;
    const out: GapScanLeaseStatus = { _id: toObjectId(row.id) };
    const lastCompletedAt = parsePgDate(row.last_completed_at);
    if (lastCompletedAt !== undefined) {
      out.last_completed_at = lastCompletedAt;
    }
    return out;
  }

  async findPointGapScanLeaseStatus(): Promise<PointGapScanLeaseStatus | null> {
    const row = await this.findLeaseStatusRow(POINT_GAP_SCAN_KEY);
    if (!row) return null;
    const out: PointGapScanLeaseStatus = { _id: toObjectId(row.id) };
    const expiresAt = parsePgDate(row.expires_at);
    if (expiresAt !== undefined) out.expires_at = expiresAt;
    const pointScanCompletedAt = parsePgDate(row.point_scan_completed_at);
    if (pointScanCompletedAt !== undefined) {
      out.point_scan_completed_at = pointScanCompletedAt;
    }
    const lastCompletedAt = parsePgDate(row.last_completed_at);
    if (lastCompletedAt !== undefined) out.last_completed_at = lastCompletedAt;
    if (row.last_completed_id !== null) {
      out.last_completed_id = toObjectId(row.last_completed_id);
    }
    if (row.last_error_code !== null) {
      out.last_error_code = row.last_error_code;
    }
    return out;
  }

  async findReconciliationLeaseStatus(): Promise<ReconciliationLeaseStatus | null> {
    const row = await this.findLeaseStatusRow(RECONCILIATION_KEY);
    if (!row) return null;
    const out: ReconciliationLeaseStatus = { _id: toObjectId(row.id) };
    if (row.reconciliation_high_water_id !== null) {
      out.reconciliation_high_water_id = toObjectId(
        row.reconciliation_high_water_id,
      );
    }
    const lastReconciliationAt = parsePgDate(row.last_reconciliation_at);
    if (lastReconciliationAt !== undefined) {
      out.last_reconciliation_at = lastReconciliationAt;
    }
    const backoffUntil = parsePgDate(row.backoff_until);
    if (backoffUntil !== undefined) out.backoff_until = backoffUntil;
    if (row.backoff_attempts !== null) {
      out.backoff_attempts = Number(row.backoff_attempts);
    }
    if (row.last_error_code !== null) {
      out.last_error_code = row.last_error_code;
    }
    return out;
  }

  async findLastCompletedJob(questId: string): Promise<CompletedJobRow | null> {
    const questIdHex = requireObjectIdHex(questId);
    const rows = await this.db.query<PgCompletedJobRow>(pgSql`
      SELECT
        id,
        ${pgUtcSelect('completed_at', 'completed_at')}
      FROM ${this.jobsTable}
      WHERE quest_id = ${questIdHex}
        AND status = 'completed'
      ORDER BY completed_at DESC NULLS LAST, id ASC
      LIMIT 1
    `);
    const row = rows[0];
    if (!row) return null;
    const out: CompletedJobRow = { _id: toObjectId(row.id) };
    const completedAt = parsePgDate(row.completed_at);
    if (completedAt !== undefined) {
      out.completed_at = completedAt;
    }
    return out;
  }

  private async findLeaseStatusRow(
    leaseKey: string,
  ): Promise<PgLeaseStatusRow | null> {
    const rows = await this.db.query<PgLeaseStatusRow>(pgSql`
      SELECT
        id,
        ${pgUtcSelect('expires_at', 'expires_at')},
        ${pgUtcSelect('last_completed_at', 'last_completed_at')},
        last_completed_at_stored,
        ${pgUtcSelect('point_scan_completed_at', 'point_scan_completed_at')},
        last_completed_id,
        reconciliation_high_water_id,
        ${pgUtcSelect('last_reconciliation_at', 'last_reconciliation_at')},
        ${pgUtcSelect('backoff_until', 'backoff_until')},
        backoff_attempts,
        last_error_code
      FROM ${this.leasesTable}
      WHERE lease_key = ${leaseKey}
      LIMIT 1
    `);
    return rows[0] ?? null;
  }
}
