import { Types } from 'mongoose';

import { escapeRegexLiteral } from 'src/common/escape-regex';
import {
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
  CompensationOrderPort,
  type CompensationLineRow,
  type CompensationShopOfferRow,
  type CompensationShopSource,
  type OrderClaimRow,
  type TrackedOrderRow,
} from './compensation-order.port';

const UTC_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';

/**
 * `CompensationOrderPort` on PostgreSQL through direct `pg` (`pg-sql.ts`),
 * reading `offers` (`0033`), `wallet_adjustments` (`0007`), `conversions`
 * (`0006`), and `mission_orders` (`0031`).
 */
export class PostgresCompensationOrderAdapter extends CompensationOrderPort {
  private readonly db: PgQueryExecutor;
  private readonly offersTable: PgRawSql;
  private readonly walletAdjustmentsTable: PgRawSql;
  private readonly conversionsTable: PgRawSql;
  private readonly missionOrdersTable: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.offersTable = pgTable('offers', schema);
    this.walletAdjustmentsTable = pgTable('wallet_adjustments', schema);
    this.conversionsTable = pgTable('conversions', schema);
    this.missionOrdersTable = pgTable('mission_orders', schema);
  }

  private execFor(tx: TransactionToken | null): PgQueryExecutor {
    return tx ? postgresExecutorOf(tx) : this.db;
  }

  async findShopOffer(
    shopOfferId: number,
    source: CompensationShopSource,
  ): Promise<CompensationShopOfferRow | null> {
    const row = await this.db.queryOne<{
      id: string;
      merchant_id: string | number | null;
      offer_name: string | null;
    }>(
      source === 'involve'
        ? pgSql`SELECT id, merchant_id, offer_name
                FROM ${this.offersTable}
                WHERE offer_id = ${shopOfferId}::bigint
                  AND source = 'involve'
                LIMIT 1`
        : pgSql`SELECT id, merchant_id, offer_name
                FROM ${this.offersTable}
                WHERE offer_id = ${shopOfferId}::bigint
                  AND source IS NULL
                LIMIT 1`,
    );
    if (row === null) return null;
    return {
      _id: new Types.ObjectId(row.id),
      ...(row.merchant_id !== null
        ? { merchant_id: Number(row.merchant_id) }
        : {}),
      ...(row.offer_name !== null ? { offer_name: row.offer_name } : {}),
    };
  }

  async findEarliestOrderCompensation(
    tx: TransactionToken | null,
    userId: Types.ObjectId,
    orderNumberKey: string,
  ): Promise<CompensationLineRow | null> {
    const exec = this.execFor(tx);
    const memberHex = userId.toHexString().toLowerCase();
    const row = await exec.queryOne<{
      id: string;
      user_id: string;
      type: string;
      amount: string | number;
      currency: string | null;
      reason: string;
      reward_kind: string | null;
      reference: string | null;
      compensation_order_partner: string | null;
      compensation_order_shop_offer_id: string | number | null;
      compensation_order_shop_merchant_id: string | number | null;
      compensation_order_shop_name: string | null;
      compensation_order_order_number: string | null;
      compensation_order_order_number_key: string | null;
      not_for_order: boolean | null;
      admin_id: string;
      admin_name: string;
      idempotency_key: string;
      idempotency_effect_hash: string;
      scheduled_id: string | null;
      pay_at: string | null;
      late: boolean | null;
      created_at: string | null;
      updated_at: string | null;
    }>(
      pgSql`SELECT id, user_id, type, amount, currency, reason, reward_kind,
                   reference,
                   compensation_order_partner,
                   compensation_order_shop_offer_id,
                   compensation_order_shop_merchant_id,
                   compensation_order_shop_name,
                   compensation_order_order_number,
                   compensation_order_order_number_key,
                   not_for_order, admin_id, admin_name, idempotency_key,
                   idempotency_effect_hash, scheduled_id,
                   to_char(pay_at AT TIME ZONE 'UTC', ${UTC_FORMAT}) AS pay_at,
                   late,
                   to_char(created_at AT TIME ZONE 'UTC', ${UTC_FORMAT}) AS created_at,
                   to_char(updated_at AT TIME ZONE 'UTC', ${UTC_FORMAT}) AS updated_at
            FROM ${this.walletAdjustmentsTable}
            WHERE user_id = ${memberHex}
              AND type = 'credit'
              AND reward_kind = 'compensation'
              AND compensation_order_order_number_key = ${orderNumberKey}
            ORDER BY created_at ASC NULLS FIRST, id ASC
            LIMIT 1`,
    );
    if (row === null) return null;
    const out: Record<string, unknown> = {
      _id: new Types.ObjectId(row.id),
      user_id: new Types.ObjectId(row.user_id),
      type: row.type,
      amount: Number(row.amount),
      reason: row.reason,
      admin_id: row.admin_id,
      admin_name: row.admin_name,
      idempotency_key: row.idempotency_key,
      idempotency_effect_hash: row.idempotency_effect_hash,
    };
    if (row.currency !== null) out.currency = row.currency;
    if (row.reward_kind !== null) out.reward_kind = row.reward_kind;
    if (row.reference !== null) out.reference = row.reference;
    if (row.compensation_order_partner !== null) {
      out.compensation_order = {
        partner: row.compensation_order_partner,
        shop_offer_id: Number(row.compensation_order_shop_offer_id),
        order_number: row.compensation_order_order_number,
        shop_merchant_id: Number(row.compensation_order_shop_merchant_id),
        shop_name: row.compensation_order_shop_name,
        order_number_key: row.compensation_order_order_number_key,
      };
    }
    if (row.not_for_order !== null) out.not_for_order = row.not_for_order;
    if (row.scheduled_id !== null) {
      out.scheduled_id = new Types.ObjectId(row.scheduled_id);
    }
    if (row.pay_at !== null) out.pay_at = new Date(row.pay_at);
    if (row.late !== null) out.late = row.late;
    if (row.created_at !== null) out.createdAt = new Date(row.created_at);
    if (row.updated_at !== null) out.updatedAt = new Date(row.updated_at);
    return out;
  }

  async findTrackedOrderRows(
    tx: TransactionToken | null,
    userId: Types.ObjectId,
    orderNumberKey: string,
  ): Promise<TrackedOrderRow[]> {
    const exec = this.execFor(tx);
    const memberHex = userId.toHexString().toLowerCase();
    const memberTag = `user_id:${memberHex}`;
    const pattern = `(^|\\|)[[:space:]]*${escapeRegexLiteral(orderNumberKey)}[[:space:]]*(\\||$)`;
    const rows = await exec.query<{
      id: string;
      merchant_id: string | number | null;
      offer_name: string | null;
      adv_sub1: string | null;
      adv_sub2: string | null;
      adv_sub3: string | null;
      adv_sub4: string | null;
      adv_sub5: string | null;
      conversion_id: string | number | null;
      provider_conversion_id: string | null;
      quest_synthetic_reward: boolean | null;
      reward_idempotency_key: string | null;
      quest_payout_key: string | null;
      conversion_status: string | null;
      datetime_conversion: string | null;
    }>(
      pgSql`SELECT id, merchant_id, offer_name,
                   adv_sub1, adv_sub2, adv_sub3, adv_sub4, adv_sub5,
                   conversion_id, provider_conversion_id,
                   quest_synthetic_reward, reward_idempotency_key,
                   quest_payout_key, conversion_status,
                   to_char(datetime_conversion AT TIME ZONE 'UTC', ${UTC_FORMAT}) AS datetime_conversion
            FROM ${this.conversionsTable}
            WHERE (user_id = ${memberHex} OR aff_sub1 COLLATE "C" = ${memberTag})
              AND (
                adv_sub1 ~* ${pattern}
                OR adv_sub2 ~* ${pattern}
                OR adv_sub3 ~* ${pattern}
                OR adv_sub4 ~* ${pattern}
                OR adv_sub5 ~* ${pattern}
              )`,
    );
    return rows.map((row) => {
      const out: Record<string, unknown> = {
        _id: new Types.ObjectId(row.id),
      };
      if (row.merchant_id !== null) out.merchant_id = Number(row.merchant_id);
      if (row.offer_name !== null) out.offer_name = row.offer_name;
      if (row.adv_sub1 !== null) out.adv_sub1 = row.adv_sub1;
      if (row.adv_sub2 !== null) out.adv_sub2 = row.adv_sub2;
      if (row.adv_sub3 !== null) out.adv_sub3 = row.adv_sub3;
      if (row.adv_sub4 !== null) out.adv_sub4 = row.adv_sub4;
      if (row.adv_sub5 !== null) out.adv_sub5 = row.adv_sub5;
      if (row.conversion_id !== null) {
        out.conversion_id = Number(row.conversion_id);
      }
      if (row.provider_conversion_id !== null) {
        out.provider_conversion_id = row.provider_conversion_id;
      }
      if (row.quest_synthetic_reward !== null) {
        out.quest_synthetic_reward = row.quest_synthetic_reward;
      }
      if (row.reward_idempotency_key !== null) {
        out.reward_idempotency_key = row.reward_idempotency_key;
      }
      if (row.quest_payout_key !== null) {
        out.quest_payout_key = row.quest_payout_key;
      }
      if (row.conversion_status !== null) {
        out.conversion_status = row.conversion_status;
      }
      if (row.datetime_conversion !== null) {
        out.datetime_conversion = new Date(row.datetime_conversion);
      }
      return out;
    });
  }

  async findOpenOrderClaim(
    tx: TransactionToken | null,
    userId: Types.ObjectId,
    orderNumberKey: string,
  ): Promise<OrderClaimRow | null> {
    const exec = this.execFor(tx);
    const memberHex = userId.toHexString().toLowerCase();
    const pattern = `^[[:space:]]*${escapeRegexLiteral(orderNumberKey)}[[:space:]]*$`;
    const row = await exec.queryOne<{
      id: string;
      user_id: string | null;
      order_id: string | null;
      order_id_legacy: string | null;
      status: string | null;
      offer_id: string | null;
      note: string | null;
      created_at: string | null;
      updated_at: string | null;
    }>(
      pgSql`SELECT id, user_id, order_id, order_id_legacy, status, offer_id, note,
                   to_char(created_at AT TIME ZONE 'UTC', ${UTC_FORMAT}) AS created_at,
                   to_char(updated_at AT TIME ZONE 'UTC', ${UTC_FORMAT}) AS updated_at
            FROM ${this.missionOrdersTable}
            WHERE user_id = ${memberHex}
              AND (user_id_kind IS NULL OR user_id_kind = 'objectid')
              AND status IS DISTINCT FROM 'rejected'
              AND (order_id ~* ${pattern} OR order_id_legacy ~* ${pattern})
            LIMIT 1`,
    );
    if (row === null) return null;
    const out: Record<string, unknown> = {
      _id: new Types.ObjectId(row.id),
    };
    if (row.user_id !== null) out.user_id = new Types.ObjectId(row.user_id);
    if (row.order_id !== null) out.order_id = row.order_id;
    if (row.order_id_legacy !== null) out.orderId = row.order_id_legacy;
    if (row.status !== null) out.status = row.status;
    if (row.offer_id !== null) out.offer_id = row.offer_id;
    if (row.note !== null) out.note = row.note;
    if (row.created_at !== null) out.createdAt = new Date(row.created_at);
    if (row.updated_at !== null) out.updatedAt = new Date(row.updated_at);
    return out;
  }
}
