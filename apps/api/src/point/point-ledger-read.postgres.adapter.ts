import { Types } from 'mongoose';

import {
  pgSql,
  pgTable,
  toPgExecutor,
  toPgPoolExecutor,
  type PgPoolConnection,
  type PgPoolExecutor,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';
import {
  QUEST_REWARD_OFFER_NAME,
  REFERRAL_BONUS_OFFER_NAME,
} from 'src/withdraw/synthetic-payout-conversion';

import { conversionIdForms } from './conversion-id-forms';
import type { NetLedgerRow } from './net-ledger-points';
import {
  PointLedgerReadPort,
  type PointLedgerInvitedFriend,
  type PointLedgerMember,
  type PointLedgerQuestWindow,
  type PointLedgerReferralBonus,
  type PointLedgerReferralPayout,
  type PointLedgerWindowSum,
} from './point-ledger-read.port';
import { PURCHASE_CREDIT_ACTIONS } from './purchase-balance-only';
import { hexIdOf } from './quest-media-postgres.mapper';
import {
  QUEST_SELECT_COLUMNS,
  rowToQuest,
  type QuestPgRow,
} from './quest-postgres.mapper';

const NET_LEDGER_TIMEOUT = '2000ms';

interface PointCreditPgRow extends Record<string, unknown> {
  id: string;
  user_id: string;
  referral_id: string | null;
  point: number;
  point_kind: string | null;
  point_raw: unknown;
  conversion_id: number | null;
  type: string;
  action: string;
  idempotency_key: string | null;
  created_at: Date | null;
  updated_at: Date | null;
  extra: Record<string, unknown> | null;
  u_id: string | null;
  u_username: string | null;
  r_id: string | null;
  r_username: string | null;
}

interface PointWindowPgRow extends Record<string, unknown> {
  point: number;
  point_kind: string | null;
  point_raw: unknown;
  conversion_id: number | null;
  action: string;
  created_at: Date | null;
  extra: Record<string, unknown> | null;
}

/**
 * Direct-`pg` Postgres adapter for `PointLedgerReadPort` backed by `users`,
 * `points`, `conversions`, `referralpayouts` (`0057`), and `quests`.
 */
export class PointLedgerReadPostgresAdapter extends PointLedgerReadPort {
  private readonly db: PgQueryExecutor;
  private readonly poolExecutor: PgPoolExecutor;
  private readonly users: PgRawSql;
  private readonly points: PgRawSql;
  private readonly conversions: PgRawSql;
  private readonly referralPayoutsTable: PgRawSql;
  private readonly quests: PgRawSql;

  constructor(connection: PgPoolConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.poolExecutor = toPgPoolExecutor(connection);
    this.users = pgTable('users', schema);
    this.points = pgTable('points', schema);
    this.conversions = pgTable('conversions', schema);
    this.referralPayoutsTable = pgTable('referralpayouts', schema);
    this.quests = pgTable('quests', schema);
  }

  async findMember(id: Types.ObjectId): Promise<PointLedgerMember | null> {
    const row = await this.db.queryOne<{ id: string }>(pgSql`
      SELECT id
      FROM ${this.users}
      WHERE id = ${hexIdOf(id, 'id')}
      LIMIT 1
    `);
    return row ? { _id: new Types.ObjectId(row.id) } : null;
  }

  async pointTotal(
    userId: Types.ObjectId,
    type: 'add' | 'remove',
  ): Promise<number> {
    const row = await this.db.queryOne<{ total: number }>(pgSql`
      SELECT COALESCE(SUM(point::numeric), 0)::float8 AS total
      FROM ${this.points}
      WHERE user_id = ${hexIdOf(userId, 'userId')}
        AND user_id_kind = 'objectid'
        AND type = ${type}
        AND (point_kind IS NULL OR point_kind = 'number')
    `);
    return Number(row?.total ?? 0);
  }

  async netLedgerRowsForAction(
    userId: Types.ObjectId,
    action: string,
  ): Promise<NetLedgerRow[]> {
    const hex = hexIdOf(userId, 'userId');
    const rows = await this.poolExecutor.runWithStatementTimeout(
      NET_LEDGER_TIMEOUT,
      (tx) =>
        tx.query<{ point: number; type: string }>(pgSql`
          SELECT point, type
          FROM ${this.points}
          WHERE user_id = ${hex}
            AND user_id_kind = 'objectid'
            AND action = ${action}
            AND type IN ('add', 'remove')
        `),
    );
    return rows.map((row) => ({
      point: Number(row.point),
      type: row.type,
    })) as NetLedgerRow[];
  }

  async hasOtherPurchaseCredit(
    userId: Types.ObjectId,
    conversionId: unknown,
    payoutKey: string,
  ): Promise<boolean> {
    const hex = hexIdOf(userId, 'userId');
    const forms = conversionIdForms(conversionId);
    const numForms = forms.filter(
      (v): v is number => typeof v === 'number' && Number.isFinite(v),
    );
    const textForms = forms.map((v) => String(v));
    if (numForms.length === 0 && textForms.length === 0) return false;
    const convCond =
      numForms.length > 0
        ? pgSql`(conversion_id = ANY(${numForms}::float8[]) OR extra ->> 'conversion_id_text' = ANY(${textForms}::text[]))`
        : pgSql`extra ->> 'conversion_id_text' = ANY(${textForms}::text[])`;
    const row = await this.db.queryOne<{ ok: number }>(pgSql`
      SELECT 1 AS ok
      FROM ${this.points}
      WHERE user_id = ${hex}
        AND user_id_kind = 'objectid'
        AND type = 'add'
        AND action = ANY(${[...PURCHASE_CREDIT_ACTIONS]}::text[])
        AND ${convCond}
        AND idempotency_key IS DISTINCT FROM ${payoutKey}
      LIMIT 1
    `);
    return row !== null;
  }

  async referralCreditRows(
    userId: Types.ObjectId,
  ): Promise<Array<Record<string, unknown>>> {
    const hex = hexIdOf(userId, 'userId');
    const rows = await this.db.query<PointCreditPgRow>(pgSql`
      SELECT
        p.id,
        p.user_id,
        p.referral_id,
        p.point,
        p.point_kind,
        p.point_raw,
        p.conversion_id,
        p.type,
        p.action,
        p.idempotency_key,
        p.created_at,
        p.updated_at,
        p.extra,
        u_user.id AS u_id,
        u_user.username AS u_username,
        u_ref.id AS r_id,
        u_ref.username AS r_username
      FROM ${this.points} p
      LEFT JOIN ${this.users} u_user
        ON u_user.id = p.user_id AND p.user_id_kind = 'objectid'
      LEFT JOIN ${this.users} u_ref
        ON u_ref.id = p.referral_id AND p.referral_id_kind = 'objectid'
      WHERE p.user_id = ${hex}
        AND p.user_id_kind = 'objectid'
        AND p.action = 'referral'
    `);
    return rows.map((row) => {
      const out: Record<string, unknown> = {
        _id: new Types.ObjectId(row.id),
        user_id: row.u_id
          ? {
              _id: new Types.ObjectId(row.u_id),
              ...(row.u_username !== null ? { username: row.u_username } : {}),
            }
          : null,
        point:
          row.point_kind === 'text' && row.point_raw !== null
            ? Number(row.point_raw)
            : Number(row.point),
        type: row.type,
        action: row.action,
      };
      if (row.referral_id !== null) {
        out.referral_id = row.r_id
          ? {
              _id: new Types.ObjectId(row.r_id),
              ...(row.r_username !== null ? { username: row.r_username } : {}),
            }
          : null;
      }
      if (row.conversion_id !== null) {
        out.conversion_id = Number(row.conversion_id);
      }
      if (row.idempotency_key !== null) {
        out.idempotency_key = row.idempotency_key;
      }
      if (row.created_at !== null) out.createdAt = row.created_at;
      if (row.updated_at !== null) out.updatedAt = row.updated_at;
      if (row.extra) {
        for (const [k, v] of Object.entries(row.extra)) {
          if (k === 'conversion_id_text' || k === '__null_keys') continue;
          if (!(k in out)) out[k] = v;
        }
      }
      return out;
    });
  }

  async invitedFriends(
    inviterHex: string,
  ): Promise<PointLedgerInvitedFriend[]> {
    const rows = await this.db.query<{
      id: string;
      username: string | null;
      created_at: Date | null;
    }>(pgSql`
      SELECT id, username, created_at
      FROM ${this.users}
      WHERE referred_by = ${inviterHex}
        AND (referred_by_kind IS NULL OR referred_by_kind = 'string')
    `);
    return rows.map((row) => {
      const out: PointLedgerInvitedFriend = { _id: new Types.ObjectId(row.id) };
      if (row.username !== null) out.username = row.username;
      if (row.created_at !== null) out.createdAt = row.created_at;
      return out;
    });
  }

  async approvedPurchaserIds(
    friendIds: readonly Types.ObjectId[],
  ): Promise<unknown[]> {
    if (friendIds.length === 0) return [];
    const hexIds = friendIds.map((id) => hexIdOf(id, 'friendId'));
    const rows = await this.db.query<{ user_id: string }>(pgSql`
      SELECT DISTINCT user_id
      FROM ${this.conversions}
      WHERE user_id = ANY(${hexIds}::text[])
        AND (user_id_kind IS NULL OR user_id_kind = 'objectid')
        AND LOWER(BTRIM(conversion_status)) IN ('approved', 'paid')
        AND quest_synthetic_reward IS NOT TRUE
        AND (
          offer_name IS NULL
          OR offer_name NOT IN (${QUEST_REWARD_OFFER_NAME}, ${REFERRAL_BONUS_OFFER_NAME})
        )
    `);
    return rows.map((row) => new Types.ObjectId(row.user_id));
  }

  async referralPayouts(
    referrerId: Types.ObjectId,
    friendIds: readonly Types.ObjectId[],
  ): Promise<PointLedgerReferralPayout[]> {
    if (friendIds.length === 0) return [];
    const refHex = hexIdOf(referrerId, 'referrerId');
    const friendHexIds = friendIds.map((id) => hexIdOf(id, 'friendId'));
    const rows = await this.db.query<{
      id: string;
      referee_id: string;
      bonus_amount: string;
      idempotency_key: string;
      voided_at: Date | null;
      created_at: Date | null;
    }>(pgSql`
      SELECT
        id,
        referee_id,
        bonus_amount::text AS bonus_amount,
        idempotency_key,
        voided_at,
        created_at
      FROM ${this.referralPayoutsTable}
      WHERE referrer_id = ${refHex}
        AND referee_id = ANY(${friendHexIds}::text[])
    `);
    return rows.map((row) => {
      const out: PointLedgerReferralPayout = {
        _id: new Types.ObjectId(row.id),
        referee_id: new Types.ObjectId(row.referee_id),
        bonus_amount: Number(row.bonus_amount),
        idempotency_key: row.idempotency_key,
      };
      if (row.voided_at !== null) out.voided_at = row.voided_at;
      if (row.created_at !== null) out.createdAt = row.created_at;
      return out;
    });
  }

  async latestReferralBonusCurrency(
    referrerId: Types.ObjectId,
  ): Promise<{ currency?: unknown } | null> {
    const refHex = hexIdOf(referrerId, 'referrerId');
    const row = await this.db.queryOne<{ id: string; currency: string | null }>(
      pgSql`
        SELECT id, currency
        FROM ${this.conversions}
        WHERE user_id = ${refHex}
          AND (user_id_kind IS NULL OR user_id_kind = 'objectid')
          AND offer_name = ${REFERRAL_BONUS_OFFER_NAME}
        ORDER BY datetime_conversion DESC NULLS LAST, id DESC
        LIMIT 1
      `,
    );
    if (!row) return null;
    return {
      _id: new Types.ObjectId(row.id),
      ...(row.currency !== null ? { currency: row.currency } : {}),
    } as { currency?: unknown };
  }

  async referralBonusRows(
    payoutKeys: readonly string[],
  ): Promise<PointLedgerReferralBonus[]> {
    if (payoutKeys.length === 0) return [];
    const rows = await this.db.query<{
      id: string;
      referral_bonus_payout_key: string;
      conversion_status: string | null;
      referral_bonus_settled_at: Date | null;
      referral_bonus_reversal_open_at: Date | null;
      referral_bonus_reversal_final_at: Date | null;
    }>(pgSql`
      SELECT
        id,
        referral_bonus_payout_key,
        conversion_status,
        referral_bonus_settled_at,
        referral_bonus_reversal_open_at,
        referral_bonus_reversal_final_at
      FROM ${this.conversions}
      WHERE referral_bonus_payout_key = ANY(${[...payoutKeys]}::text[])
        AND (
          referral_bonus_payout_key_kind IS NULL
          OR referral_bonus_payout_key_kind = 'string'
        )
    `);
    return rows.map((row) => {
      const out: PointLedgerReferralBonus = {
        _id: new Types.ObjectId(row.id),
        referral_bonus_payout_key: row.referral_bonus_payout_key,
      };
      if (row.conversion_status !== null) {
        out.conversion_status = row.conversion_status;
      }
      if (row.referral_bonus_settled_at !== null) {
        out.referral_bonus_settled_at = row.referral_bonus_settled_at;
      }
      if (row.referral_bonus_reversal_open_at !== null) {
        out.referral_bonus_reversal_open_at =
          row.referral_bonus_reversal_open_at;
      }
      if (row.referral_bonus_reversal_final_at !== null) {
        out.referral_bonus_reversal_final_at =
          row.referral_bonus_reversal_final_at;
      }
      return out;
    });
  }

  async publishedQuests(): Promise<PointLedgerQuestWindow[]> {
    const rows = await this.db.query<QuestPgRow>(pgSql`
      SELECT ${QUEST_SELECT_COLUMNS}
      FROM ${this.quests}
      WHERE publication_status IS DISTINCT FROM 'draft'
    `);
    return rows.map(
      (row) => rowToQuest(row) as unknown as PointLedgerQuestWindow,
    );
  }

  async pointsInWindow(
    userId: Types.ObjectId,
    start: Date,
    end: Date,
  ): Promise<PointLedgerWindowSum | null> {
    const hex = hexIdOf(userId, 'userId');
    const startIso = start.toISOString();
    const endIso = end.toISOString();
    const rows = await this.db.query<
      PointWindowPgRow & { total_points: number }
    >(pgSql`
      SELECT
        p.point,
        p.point_kind,
        p.point_raw,
        p.conversion_id,
        p.action,
        p.created_at,
        p.extra,
        SUM(p.point::numeric) OVER ()::float8 AS total_points
      FROM ${this.points} p
      LEFT JOIN ${this.conversions} c
        ON p.conversion_id IS NOT NULL
       AND c.conversion_id = p.conversion_id
      WHERE p.user_id = ${hex}
        AND p.user_id_kind = 'objectid'
        AND p.type = 'add'
        AND (p.point_kind IS NULL OR p.point_kind = 'number')
        AND (
          (
            c.id IS NOT NULL
            AND c.datetime_conversion >= ${startIso}::timestamptz
            AND c.datetime_conversion <= ${endIso}::timestamptz
          )
          OR (
            c.id IS NULL
            AND p.created_at >= ${startIso}::timestamptz
            AND p.created_at <= ${endIso}::timestamptz
          )
        )
    `);
    if (rows.length === 0) return null;
    return {
      totalPoints: Number(rows[0].total_points),
      list_of_point: rows.map((row) => {
        const entry: PointLedgerWindowSum['list_of_point'][number] = {
          point:
            row.point_kind === 'text' && row.point_raw !== null
              ? Number(row.point_raw)
              : Number(row.point),
          action: row.action,
        };
        if (row.conversion_id !== null) {
          entry.conversion_id = Number(row.conversion_id);
        } else if (
          row.extra &&
          typeof row.extra.conversion_id_text === 'string'
        ) {
          entry.conversion_id = row.extra.conversion_id_text;
        }
        if (row.created_at !== null) entry.createdAt = row.created_at;
        return entry;
      }),
    };
  }
}
