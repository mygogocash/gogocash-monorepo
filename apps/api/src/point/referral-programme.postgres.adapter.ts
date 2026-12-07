import { Injectable } from '@nestjs/common';
import { Types } from 'mongoose';

import type {
  AdminActivityService,
  AppendActivityInput,
} from 'src/admin/activity/admin-activity.service';
import {
  pgDirectExecutorOf,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';
import { postgresExecutorOf } from 'src/data-access/postgres/transaction.postgres.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import {
  ReferralProgrammePort,
  type ReferralProgrammeStartLineField,
  type ReferralProgrammeUpdateSpec,
} from './referral-programme.port';

type FeeRateSqlRow = {
  referral_bonus_percent: string | number | null;
  referral_bonus_percent_kind: string | null;
};

type ProgrammeSqlRow = {
  id: string;
  cash_tag_en: string | null;
  cash_tag_th: string | null;
  cash_lead_en: string | null;
  cash_lead_th: string | null;
  cash_body_en: string | null;
  cash_body_th: string | null;
  cash_fine_en: string | null;
  cash_fine_th: string | null;
  inviter_reward_percent: string | number | null;
  inviter_max_cap: string | number | null;
  inviter_max_conversions: number | null;
  friend_purchase_window_days: number | null;
  referral_bonus_enabled: boolean | null;
  referral_bonus_paused: boolean | null;
  inviter_bonus_started_at: Date | null;
  referral_v2_started_at: Date | null;
  bonus_period_starts_at: Date | null;
  bonus_period_ends_at: Date | null;
  bonus_period_max_conversions: number | null;
  bonus_period_max_cap: string | number | null;
  singleton_key: string | null;
  updated_by: string | null;
  created_at: Date | null;
  updated_at: Date | null;
};

function toFiniteNumber(
  value: string | number | null | undefined,
): number | null {
  if (value === null || value === undefined) return null;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

function mapProgrammeRow(row: ProgrammeSqlRow): Record<string, unknown> {
  const out: Record<string, unknown> = {
    _id: new Types.ObjectId(row.id),
  };
  if (row.cash_tag_en !== null) out.cash_tag_en = row.cash_tag_en;
  if (row.cash_tag_th !== null) out.cash_tag_th = row.cash_tag_th;
  if (row.cash_lead_en !== null) out.cash_lead_en = row.cash_lead_en;
  if (row.cash_lead_th !== null) out.cash_lead_th = row.cash_lead_th;
  if (row.cash_body_en !== null) out.cash_body_en = row.cash_body_en;
  if (row.cash_body_th !== null) out.cash_body_th = row.cash_body_th;
  if (row.cash_fine_en !== null) out.cash_fine_en = row.cash_fine_en;
  if (row.cash_fine_th !== null) out.cash_fine_th = row.cash_fine_th;
  const pct = toFiniteNumber(row.inviter_reward_percent);
  if (pct !== null) out.inviter_reward_percent = pct;
  const cap = toFiniteNumber(row.inviter_max_cap);
  if (cap !== null) out.inviter_max_cap = cap;
  if (row.inviter_max_conversions !== null) {
    out.inviter_max_conversions = Number(row.inviter_max_conversions);
  }
  if (row.friend_purchase_window_days !== null) {
    out.friend_purchase_window_days = Number(row.friend_purchase_window_days);
  }
  if (row.referral_bonus_enabled !== null) {
    out.referral_bonus_enabled = row.referral_bonus_enabled;
  }
  if (row.referral_bonus_paused !== null) {
    out.referral_bonus_paused = row.referral_bonus_paused;
  }
  if (row.inviter_bonus_started_at !== null) {
    out.inviter_bonus_started_at = row.inviter_bonus_started_at;
  }
  if (row.referral_v2_started_at !== null) {
    out.referral_v2_started_at = row.referral_v2_started_at;
  }
  if (row.bonus_period_starts_at !== null) {
    out.bonus_period_starts_at = row.bonus_period_starts_at;
  }
  if (row.bonus_period_ends_at !== null) {
    out.bonus_period_ends_at = row.bonus_period_ends_at;
  }
  if (row.bonus_period_max_conversions !== null) {
    out.bonus_period_max_conversions = Number(row.bonus_period_max_conversions);
  }
  const periodCap = toFiniteNumber(row.bonus_period_max_cap);
  if (periodCap !== null) out.bonus_period_max_cap = periodCap;
  if (row.singleton_key !== null) out.singleton_key = row.singleton_key;
  if (row.updated_by !== null) out.updated_by = row.updated_by;
  if (row.created_at !== null) out.createdAt = row.created_at;
  if (row.updated_at !== null) out.updatedAt = row.updated_at;
  return out;
}

function resolveExecutor(
  tx: TransactionToken | undefined,
  fallback: PgQueryExecutor,
): PgQueryExecutor {
  if (!tx) return fallback;
  try {
    return pgDirectExecutorOf(tx);
  } catch {
    return postgresExecutorOf(tx);
  }
}

/**
 * `ReferralProgrammePort` on PostgreSQL via direct `pg` (`pg-sql.ts`).
 */
@Injectable()
export class PostgresReferralProgrammeAdapter extends ReferralProgrammePort {
  private readonly db: PgQueryExecutor;
  private readonly feeRates: PgRawSql;
  private readonly programmes: PgRawSql;
  private readonly adminActivityEvents: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.feeRates = pgTable('fee_rates', schema);
    this.programmes = pgTable('referralprogrammes', schema);
    this.adminActivityEvents = pgTable('admin_activity_events', schema);
  }

  async readReferralBonusPercent(): Promise<number | null> {
    const row = await this.db.queryOne<FeeRateSqlRow>(
      pgSql`SELECT referral_bonus_percent, referral_bonus_percent_kind
            FROM ${this.feeRates}
            ORDER BY row_id ASC
            LIMIT 1`,
    );
    if (!row) return null;
    if (
      row.referral_bonus_percent_kind !== null &&
      row.referral_bonus_percent_kind !== 'number'
    ) {
      return null;
    }
    return toFiniteNumber(row.referral_bonus_percent);
  }

  async readProgrammeRow(): Promise<Record<string, unknown> | null> {
    const row = await this.db.queryOne<ProgrammeSqlRow>(
      pgSql`SELECT
              id, cash_tag_en, cash_tag_th, cash_lead_en, cash_lead_th,
              cash_body_en, cash_body_th, cash_fine_en, cash_fine_th,
              inviter_reward_percent, inviter_max_cap, inviter_max_conversions,
              friend_purchase_window_days, referral_bonus_enabled,
              referral_bonus_paused, inviter_bonus_started_at,
              referral_v2_started_at, bonus_period_starts_at,
              bonus_period_ends_at, bonus_period_max_conversions,
              bonus_period_max_cap, singleton_key, updated_by,
              created_at, updated_at
            FROM ${this.programmes}
            ORDER BY id ASC
            LIMIT 1`,
    );
    return row ? mapProgrammeRow(row) : null;
  }

  async ensureSingletonAndSetStartLine(
    singletonKey: string,
    field: ReferralProgrammeStartLineField,
    stamp: Date,
  ): Promise<Date | null> {
    const now = new Date();
    const existing = await this.db.queryOne<{ id: string }>(
      pgSql`SELECT id FROM ${this.programmes} ORDER BY id ASC LIMIT 1`,
    );
    if (existing) {
      await this.db.execute(
        pgSql`UPDATE ${this.programmes}
              SET singleton_key = ${singletonKey},
                  updated_at = ${now}
              WHERE id = ${existing.id}
                AND singleton_key IS DISTINCT FROM ${singletonKey}`,
      );
    } else {
      const id = new Types.ObjectId().toHexString();
      await this.db.execute(
        pgSql`INSERT INTO ${this.programmes} (id, singleton_key, created_at, updated_at)
              VALUES (${id}, ${singletonKey}, ${now}, ${now})
              ON CONFLICT (singleton_key) WHERE singleton_key IS NOT NULL DO NOTHING`,
      );
    }

    if (field === 'inviter_bonus_started_at') {
      await this.db.execute(
        pgSql`UPDATE ${this.programmes}
              SET inviter_bonus_started_at = ${stamp},
                  updated_at = ${now}
              WHERE inviter_bonus_started_at IS NULL`,
      );
      const row = await this.db.queryOne<{
        inviter_bonus_started_at: Date | null;
      }>(
        pgSql`SELECT inviter_bonus_started_at FROM ${this.programmes} ORDER BY id ASC LIMIT 1`,
      );
      return row?.inviter_bonus_started_at ?? null;
    }

    await this.db.execute(
      pgSql`UPDATE ${this.programmes}
            SET referral_v2_started_at = ${stamp},
                updated_at = ${now}
            WHERE referral_v2_started_at IS NULL`,
    );
    const row = await this.db.queryOne<{ referral_v2_started_at: Date | null }>(
      pgSql`SELECT referral_v2_started_at FROM ${this.programmes} ORDER BY id ASC LIMIT 1`,
    );
    return row?.referral_v2_started_at ?? null;
  }

  async updateProgramme(params: {
    filterVersion?: Date;
    update: ReferralProgrammeUpdateSpec;
    tx?: TransactionToken;
  }): Promise<{ matchedCount: number }> {
    const db = resolveExecutor(params.tx, this.db);
    return this.applyUpdate(db, params.filterVersion, params.update);
  }

  async updateProgrammeReturningPauseBefore(params: {
    filterVersion?: Date;
    update: ReferralProgrammeUpdateSpec;
    tx: TransactionToken;
  }): Promise<{ matched: boolean; beforePaused: boolean }> {
    const db = resolveExecutor(params.tx, this.db);
    const before = params.filterVersion
      ? await db.queryOne<{ referral_bonus_paused: boolean | null }>(
          pgSql`SELECT referral_bonus_paused
                FROM ${this.programmes}
                WHERE updated_at = ${params.filterVersion}
                LIMIT 1
                FOR UPDATE`,
        )
      : await db.queryOne<{ referral_bonus_paused: boolean | null }>(
          pgSql`SELECT referral_bonus_paused
                FROM ${this.programmes}
                ORDER BY id ASC
                LIMIT 1
                FOR UPDATE`,
        );

    const res = await this.applyUpdate(db, params.filterVersion, params.update);
    return {
      matched: res.matchedCount > 0,
      beforePaused: before?.referral_bonus_paused === true,
    };
  }

  private async applyUpdate(
    db: PgQueryExecutor,
    filterVersion: Date | undefined,
    update: ReferralProgrammeUpdateSpec,
  ): Promise<{ matchedCount: number }> {
    const now = new Date();
    const sets = update.$set;
    const unsets = update.$unset ?? {};

    if (!filterVersion) {
      const existing = await db.queryOne<{ id: string }>(
        pgSql`SELECT id FROM ${this.programmes} ORDER BY id ASC LIMIT 1`,
      );
      if (!existing) {
        const id = new Types.ObjectId().toHexString();
        await db.execute(
          pgSql`INSERT INTO ${this.programmes} (id, created_at, updated_at)
                VALUES (${id}, ${now}, ${now})`,
        );
      }
    }

    const row = filterVersion
      ? await db.queryOne<ProgrammeSqlRow>(
          pgSql`SELECT
                  id, cash_tag_en, cash_tag_th, cash_lead_en, cash_lead_th,
                  cash_body_en, cash_body_th, cash_fine_en, cash_fine_th,
                  inviter_reward_percent, inviter_max_cap, inviter_max_conversions,
                  friend_purchase_window_days, referral_bonus_enabled,
                  referral_bonus_paused, inviter_bonus_started_at,
                  referral_v2_started_at, bonus_period_starts_at,
                  bonus_period_ends_at, bonus_period_max_conversions,
                  bonus_period_max_cap, singleton_key, updated_by,
                  created_at, updated_at
                FROM ${this.programmes}
                WHERE updated_at = ${filterVersion}
                LIMIT 1`,
        )
      : await db.queryOne<ProgrammeSqlRow>(
          pgSql`SELECT
                  id, cash_tag_en, cash_tag_th, cash_lead_en, cash_lead_th,
                  cash_body_en, cash_body_th, cash_fine_en, cash_fine_th,
                  inviter_reward_percent, inviter_max_cap, inviter_max_conversions,
                  friend_purchase_window_days, referral_bonus_enabled,
                  referral_bonus_paused, inviter_bonus_started_at,
                  referral_v2_started_at, bonus_period_starts_at,
                  bonus_period_ends_at, bonus_period_max_conversions,
                  bonus_period_max_cap, singleton_key, updated_by,
                  created_at, updated_at
                FROM ${this.programmes}
                ORDER BY id ASC
                LIMIT 1`,
        );

    if (!row) {
      return { matchedCount: 0 };
    }

    const pickStr = (key: string, current: string | null): string | null => {
      if (key in unsets) return null;
      if (key in sets) {
        const v = sets[key];
        return v === null || v === undefined ? null : String(v);
      }
      return current;
    };
    const pickNum = (
      key: string,
      current: string | number | null,
    ): string | number | null => {
      if (key in unsets) return null;
      if (key in sets) {
        const v = sets[key];
        return v === null || v === undefined ? null : Number(v);
      }
      return current;
    };
    const pickInt = (key: string, current: number | null): number | null => {
      if (key in unsets) return null;
      if (key in sets) {
        const v = sets[key];
        return v === null || v === undefined ? null : Math.trunc(Number(v));
      }
      return current;
    };
    const pickBool = (key: string, current: boolean | null): boolean | null => {
      if (key in unsets) return null;
      if (key in sets) {
        const v = sets[key];
        return v === null || v === undefined ? null : Boolean(v);
      }
      return current;
    };
    const pickDate = (key: string, current: Date | null): Date | null => {
      if (key in unsets) return null;
      if (key in sets) {
        const v = sets[key];
        return v instanceof Date
          ? v
          : v === null || v === undefined
            ? null
            : new Date(String(v));
      }
      return current;
    };

    const matched = filterVersion
      ? await db.execute(
          pgSql`UPDATE ${this.programmes}
                SET cash_tag_en = ${pickStr('cash_tag_en', row.cash_tag_en)},
                    cash_tag_th = ${pickStr('cash_tag_th', row.cash_tag_th)},
                    cash_lead_en = ${pickStr('cash_lead_en', row.cash_lead_en)},
                    cash_lead_th = ${pickStr('cash_lead_th', row.cash_lead_th)},
                    cash_body_en = ${pickStr('cash_body_en', row.cash_body_en)},
                    cash_body_th = ${pickStr('cash_body_th', row.cash_body_th)},
                    cash_fine_en = ${pickStr('cash_fine_en', row.cash_fine_en)},
                    cash_fine_th = ${pickStr('cash_fine_th', row.cash_fine_th)},
                    inviter_reward_percent = ${pickNum('inviter_reward_percent', row.inviter_reward_percent)},
                    inviter_max_cap = ${pickNum('inviter_max_cap', row.inviter_max_cap)},
                    inviter_max_conversions = ${pickInt('inviter_max_conversions', row.inviter_max_conversions)},
                    friend_purchase_window_days = ${pickInt('friend_purchase_window_days', row.friend_purchase_window_days)},
                    referral_bonus_enabled = ${pickBool('referral_bonus_enabled', row.referral_bonus_enabled)},
                    referral_bonus_paused = ${pickBool('referral_bonus_paused', row.referral_bonus_paused)},
                    bonus_period_starts_at = ${pickDate('bonus_period_starts_at', row.bonus_period_starts_at)},
                    bonus_period_ends_at = ${pickDate('bonus_period_ends_at', row.bonus_period_ends_at)},
                    bonus_period_max_conversions = ${pickInt('bonus_period_max_conversions', row.bonus_period_max_conversions)},
                    bonus_period_max_cap = ${pickNum('bonus_period_max_cap', row.bonus_period_max_cap)},
                    updated_by = ${pickStr('updated_by', row.updated_by)},
                    updated_at = ${now}
                WHERE id = ${row.id}
                  AND updated_at = ${filterVersion}`,
        )
      : await db.execute(
          pgSql`UPDATE ${this.programmes}
                SET cash_tag_en = ${pickStr('cash_tag_en', row.cash_tag_en)},
                    cash_tag_th = ${pickStr('cash_tag_th', row.cash_tag_th)},
                    cash_lead_en = ${pickStr('cash_lead_en', row.cash_lead_en)},
                    cash_lead_th = ${pickStr('cash_lead_th', row.cash_lead_th)},
                    cash_body_en = ${pickStr('cash_body_en', row.cash_body_en)},
                    cash_body_th = ${pickStr('cash_body_th', row.cash_body_th)},
                    cash_fine_en = ${pickStr('cash_fine_en', row.cash_fine_en)},
                    cash_fine_th = ${pickStr('cash_fine_th', row.cash_fine_th)},
                    inviter_reward_percent = ${pickNum('inviter_reward_percent', row.inviter_reward_percent)},
                    inviter_max_cap = ${pickNum('inviter_max_cap', row.inviter_max_cap)},
                    inviter_max_conversions = ${pickInt('inviter_max_conversions', row.inviter_max_conversions)},
                    friend_purchase_window_days = ${pickInt('friend_purchase_window_days', row.friend_purchase_window_days)},
                    referral_bonus_enabled = ${pickBool('referral_bonus_enabled', row.referral_bonus_enabled)},
                    referral_bonus_paused = ${pickBool('referral_bonus_paused', row.referral_bonus_paused)},
                    bonus_period_starts_at = ${pickDate('bonus_period_starts_at', row.bonus_period_starts_at)},
                    bonus_period_ends_at = ${pickDate('bonus_period_ends_at', row.bonus_period_ends_at)},
                    bonus_period_max_conversions = ${pickInt('bonus_period_max_conversions', row.bonus_period_max_conversions)},
                    bonus_period_max_cap = ${pickNum('bonus_period_max_cap', row.bonus_period_max_cap)},
                    updated_by = ${pickStr('updated_by', row.updated_by)},
                    updated_at = ${now}
                WHERE id = ${row.id}`,
        );
    return { matchedCount: matched };
  }

  async recordUpdatedAudit(params: {
    adminActivity: AdminActivityService;
    entry: AppendActivityInput;
    tx: TransactionToken;
  }): Promise<void> {
    const db = resolveExecutor(params.tx, this.db);
    const id = new Types.ObjectId().toHexString();
    const occurredAt = params.entry.occurred_at ?? new Date();
    const metadataJson =
      params.entry.metadata === undefined
        ? null
        : JSON.stringify(params.entry.metadata);
    await db.execute(pgSql`
      INSERT INTO ${this.adminActivityEvents} (
        id,
        occurred_at,
        actor_type,
        actor_id,
        actor_label,
        action,
        entity_type,
        entity_id,
        summary,
        metadata
      ) VALUES (
        ${id},
        ${occurredAt.toISOString()}::timestamptz,
        ${params.entry.actor_type},
        ${params.entry.actor_id ?? null},
        ${params.entry.actor_label ?? null},
        ${params.entry.action},
        ${params.entry.entity_type},
        ${params.entry.entity_id ?? null},
        ${params.entry.summary},
        ${metadataJson}::jsonb
      )
    `);
  }
}
