import {
  ADMIN_V2_REWARD_KEY_OTHER_MEMBER_MESSAGE,
  ADMIN_V2_REWARD_KEY_RELEASED_MESSAGE,
} from '@gogocash/contracts';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Types } from 'mongoose';

import {
  canonicalConversionStatus,
  isRejectedConversionStatus,
} from 'src/common/conversion-status';
import { escapeRegexLiteral } from 'src/common/escape-regex';
import {
  pgJoin,
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import { postgresExecutorOf } from 'src/data-access/postgres/transaction.postgres.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { mergedAccountRefusal } from 'src/user/merged-account-lock';
import {
  affSub1ForUserId,
  parseUserIdFromAffSub1,
} from 'src/withdraw/conversion-user-id.util';
import { normalizeClaimOrderNumber } from 'src/offer/missing-order-tracked-order';
import { PAYOUT_RECORD_INDEXES } from 'src/withdraw/payout-record';
import {
  recordPayoutAfterWrite,
  recordPayoutSource,
  resolvePayoutRecordDualWrite,
  type PayoutDualWriteDb,
} from 'src/withdraw/payout-record-dual-write';

import {
  PG_NOT_MERGED_USER_SQL,
  insertPgAdminActivity,
  pgMergedKeyOwners,
  pgNum,
  pgRefuseIfMerged,
  pgRunTransaction,
  pgStripRowMarkersSql,
  pgStripUsersMarkersSql,
} from '../admin-3e2c-pg.helpers';
import {
  fromUtcIso,
  newObjectIdHex,
  requireObjectIdHex,
  resolvePgExecutor,
  toIsoParam,
  utcCol,
} from '../admin-b2-pg.helpers';
import { orderNumberKeysOf } from '../rewards/compensation-order';
import {
  REWARD_KEY_HELD_FOR_ANOTHER_MEMBER,
  REWARD_KEY_RELEASED,
} from '../rewards/reward-key-release';
import {
  activityGeoMetadata,
  assertInScope,
  marketCodesOf,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import { assertNotOwnMemberCredit } from '../two-person-approval';
import { EXTRA_CASHBACK_OFFER_NAME } from './cashback-request-scope';
import {
  closedAccountCreditRefusal,
  disabledAccountCreditRefusal,
  frozenWalletCreditRefusal,
  isAccountClosed,
  isAccountDisabled,
  isWalletFrozen,
} from './frozen-wallet-refusal';
import {
  WALLET_ADJUSTMENT_KEY_CONFLICT_MESSAGE,
  walletAdjustmentEffectHash,
} from './wallet-adjustment-command';
import {
  type WalletAdjustCommitInput,
  type WalletFindAllUserRow,
  WalletsPort,
} from './wallets.port';

const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;
const COMPENSATION_SHOP_NAME_MAX = 200;

type PgWalletAdjustmentRow = {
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
  partner_reversal_kind: string | null;
  partner_reversal_conversion_object_id: string | null;
  partner_reversal_conversion_id: string | null;
  partner_reversal_source: string | null;
  partner_reversal_episode: number | null;
  partner_reversal_partner_status: string | null;
  partner_reversal_reason_type: string | null;
  partner_reversal_brand: string | null;
  partner_reversal_subject: string | null;
  partner_reversal_bonus_conversion_object_id: string | null;
  partner_reversal_final: boolean | null;
  admin_id: string;
  admin_name: string;
  idempotency_key: string;
  idempotency_effect_hash: string;
  scheduled_id: string | null;
  pay_at: string | null;
  late: boolean | null;
  created_at: string | null;
  updated_at: string | null;
};

const WALLET_ADJUSTMENT_COLUMNS = pgSql`
  id,
  user_id,
  type,
  amount,
  currency,
  reason,
  reward_kind,
  reference,
  compensation_order_partner,
  compensation_order_shop_offer_id,
  compensation_order_shop_merchant_id,
  compensation_order_shop_name,
  compensation_order_order_number,
  compensation_order_order_number_key,
  not_for_order,
  partner_reversal_kind,
  partner_reversal_conversion_object_id,
  partner_reversal_conversion_id,
  partner_reversal_source,
  partner_reversal_episode,
  partner_reversal_partner_status,
  partner_reversal_reason_type,
  partner_reversal_brand,
  partner_reversal_subject,
  partner_reversal_bonus_conversion_object_id,
  partner_reversal_final,
  admin_id,
  admin_name,
  idempotency_key,
  idempotency_effect_hash,
  scheduled_id,
  ${utcCol('pay_at')},
  late,
  ${utcCol('created_at')},
  ${utcCol('updated_at')}
`;

function decodeWalletAdjustment(
  row: PgWalletAdjustmentRow,
): Record<string, unknown> {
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
      shop_merchant_id: Number(row.compensation_order_shop_merchant_id),
      shop_name: row.compensation_order_shop_name,
      order_number: row.compensation_order_order_number,
      order_number_key: row.compensation_order_order_number_key,
    };
  }
  if (row.not_for_order !== null) out.not_for_order = row.not_for_order;
  if (row.partner_reversal_kind !== null) {
    out.partner_reversal = {
      kind: row.partner_reversal_kind,
      conversion_object_id: new Types.ObjectId(
        row.partner_reversal_conversion_object_id!,
      ),
      conversion_id: row.partner_reversal_conversion_id,
      source: row.partner_reversal_source,
      episode: Number(row.partner_reversal_episode),
      partner_status: row.partner_reversal_partner_status,
      ...(row.partner_reversal_reason_type !== null
        ? { reason_type: row.partner_reversal_reason_type }
        : {}),
      brand: row.partner_reversal_brand,
      ...(row.partner_reversal_subject !== null
        ? { subject: row.partner_reversal_subject }
        : {}),
      ...(row.partner_reversal_bonus_conversion_object_id !== null
        ? {
            bonus_conversion_object_id: new Types.ObjectId(
              row.partner_reversal_bonus_conversion_object_id,
            ),
          }
        : {}),
      ...(row.partner_reversal_final !== null
        ? { final: row.partner_reversal_final }
        : {}),
    };
  }
  if (row.scheduled_id !== null) {
    out.scheduled_id = new Types.ObjectId(row.scheduled_id);
  }
  if (row.pay_at !== null) out.pay_at = fromUtcIso(row.pay_at);
  if (row.late !== null) out.late = row.late;
  if (row.created_at !== null) out.createdAt = fromUtcIso(row.created_at);
  if (row.updated_at !== null) out.updatedAt = fromUtcIso(row.updated_at);
  return out;
}

type CashbackScopeRow = {
  id: string;
  user_id: string | null;
  aff_sub1: string | null;
  market: string | null;
};

function cashbackRequestOwnerConflict(): ConflictException {
  return new ConflictException({
    code: 'CASHBACK_REQUEST_OWNER_CONFLICT',
    message:
      'This cashback request names two different members (its user_id and its aff_sub1), so approving it would credit both. Nothing was credited. Reject it, or correct the member on the conversion first.',
  });
}

function cashbackRequestNamedMembers(row: {
  user_id?: unknown;
  aff_sub1?: unknown;
}): { direct: string; tagged: string } {
  const userId =
    row.user_id == null ? '' : String(row.user_id).trim().toLowerCase();
  return {
    direct: OBJECT_ID_HEX.test(userId) ? userId : '',
    tagged:
      typeof row.aff_sub1 === 'string'
        ? (parseUserIdFromAffSub1(row.aff_sub1)?.toLowerCase() ?? '')
        : '',
  };
}

function cashbackRequestOwnerId(row: {
  user_id?: unknown;
  aff_sub1?: unknown;
}): Types.ObjectId | null {
  const { direct, tagged } = cashbackRequestNamedMembers(row);
  if (direct && tagged && direct !== tagged) {
    throw cashbackRequestOwnerConflict();
  }
  const owner = direct || tagged;
  return owner ? new Types.ObjectId(owner) : null;
}

function dayOfBangkok(value: unknown): string {
  const at =
    value instanceof Date
      ? value
      : typeof value === 'string' || typeof value === 'number'
        ? new Date(value)
        : null;
  return at && Number.isFinite(at.getTime())
    ? new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' }).format(at)
    : 'an earlier date';
}

function compileUserSearchFilter(
  filter: Record<string, unknown>,
): PgSqlFragment {
  const clauses: PgSqlFragment[] = [pgSql`TRUE`];
  for (const [key, value] of Object.entries(filter)) {
    if (value === undefined) continue;
    if (key === '$or') {
      const branches = Array.isArray(value) ? value : [];
      if (branches.length === 0) clauses.push(pgSql`FALSE`);
      else {
        clauses.push(
          pgSql`(${pgJoin(
            branches.map((b) =>
              compileUserSearchFilter(b as Record<string, unknown>),
            ),
            ' OR ',
          )})`,
        );
      }
      continue;
    }
    if (key === '$and') {
      const items = Array.isArray(value) ? value : [];
      for (const item of items) {
        clauses.push(compileUserSearchFilter(item as Record<string, unknown>));
      }
      continue;
    }
    if (key === 'market') {
      if (value === null) clauses.push(pgSql`market IS NULL`);
      else if (typeof value === 'string')
        clauses.push(pgSql`market = ${value}`);
      else if (typeof value === 'object' && value !== null && '$in' in value) {
        const list = (value as { $in: (string | null)[] }).$in;
        const strings = list.filter((v): v is string => typeof v === 'string');
        const allowNull = list.includes(null);
        if (strings.length === 0 && !allowNull) clauses.push(pgSql`FALSE`);
        else if (strings.length === 0 && allowNull) {
          clauses.push(pgSql`market IS NULL`);
        } else if (allowNull) {
          clauses.push(
            pgSql`(market = ANY(${strings}::text[]) OR market IS NULL)`,
          );
        } else {
          clauses.push(pgSql`market = ANY(${strings}::text[])`);
        }
      }
      continue;
    }
    if (key === 'email' || key === 'username') {
      const col = pgRaw(key);
      if (typeof value === 'string') {
        clauses.push(pgSql`${col} = ${value}`);
      } else if (
        typeof value === 'object' &&
        value !== null &&
        '$regex' in value
      ) {
        const ops = value as { $regex: string | RegExp; $options?: string };
        const pattern =
          ops.$regex instanceof RegExp ? ops.$regex.source : String(ops.$regex);
        const ignoreCase =
          (ops.$regex instanceof RegExp && ops.$regex.ignoreCase) ||
          (typeof ops.$options === 'string' && ops.$options.includes('i'));
        const op = ignoreCase ? '~*' : '~';
        clauses.push(pgSql`${col} ${pgRaw(op)} ${pattern}`);
      }
      continue;
    }
    throw new Error(`Unsupported wallet user filter field: ${key}`);
  }
  return pgJoin(clauses, ' AND ');
}

export function createPgPayoutDualWriteDb(
  exec: PgQueryExecutor,
  walletAdjustmentsTable: PgRawSql,
  payoutRecordsTable: PgRawSql,
  schema?: string,
): PayoutDualWriteDb {
  return {
    collection(name: string) {
      if (name === 'payout_records') {
        return {
          listIndexes: () => ({
            toArray: async () => {
              const row = schema
                ? await exec.queryOne<{ indexname: string }>(pgSql`
                    SELECT indexname
                    FROM pg_indexes
                    WHERE schemaname = ${schema}
                      AND tablename = 'payout_records'
                      AND indexname = 'uniq_payout_record_origin'
                    LIMIT 1
                  `)
                : await exec.queryOne<{ indexname: string }>(pgSql`
                    SELECT indexname
                    FROM pg_indexes
                    WHERE schemaname = current_schema()
                      AND tablename = 'payout_records'
                      AND indexname = 'uniq_payout_record_origin'
                    LIMIT 1
                  `);
              const wanted = PAYOUT_RECORD_INDEXES.find((i) => i.unique)!;
              return row
                ? [{ name: wanted.name, unique: true, key: wanted.key }]
                : [];
            },
          }),
          find: (filter) => ({
            toArray: async () => {
              const originCol = String(filter.origin_collection ?? '');
              const originId = String(filter.origin_id ?? '').toLowerCase();
              const rows = await exec.query<{
                id: string;
                record_type: string;
                kind: string;
                user_id: string;
                amount: string | number;
                currency: string;
                status: string;
                occurred_at: string;
                origin_collection: string;
                origin_id: string;
                origin_key: string | null;
                source_conversion_id: string | number | null;
                first_synced_at: string;
                last_synced_at: string;
              }>(pgSql`
                SELECT id, record_type, kind, user_id, amount, currency, status,
                       ${utcCol('occurred_at')}, origin_collection, origin_id,
                       origin_key, source_conversion_id,
                       ${utcCol('first_synced_at')}, ${utcCol('last_synced_at')}
                FROM ${payoutRecordsTable}
                WHERE origin_collection = ${originCol}
                  AND origin_id = ${originId}
                LIMIT 1
              `);
              return rows.map((r) => ({
                _id: new Types.ObjectId(r.id),
                record_type: r.record_type,
                kind: r.kind,
                user_id: new Types.ObjectId(r.user_id),
                amount: Number(r.amount),
                currency: r.currency,
                status: r.status,
                occurred_at: fromUtcIso(r.occurred_at),
                origin_collection: r.origin_collection,
                origin_id: new Types.ObjectId(r.origin_id),
                ...(r.origin_key !== null ? { origin_key: r.origin_key } : {}),
                ...(r.source_conversion_id !== null
                  ? { source_conversion_id: Number(r.source_conversion_id) }
                  : {}),
                first_synced_at: fromUtcIso(r.first_synced_at),
                last_synced_at: fromUtcIso(r.last_synced_at),
              }));
            },
          }),
          updateOne: async (filter, update, options) => {
            if (options?.upsert && update.$setOnInsert) {
              const doc = update.$setOnInsert as Record<string, unknown>;
              const id = newObjectIdHex();
              const inserted = await exec.queryOne<{ id: string }>(pgSql`
                INSERT INTO ${payoutRecordsTable} (
                  id, record_type, kind, user_id, amount, currency, status,
                  occurred_at, origin_collection, origin_id, origin_key,
                  source_conversion_id, first_synced_at, last_synced_at
                ) VALUES (
                  ${id},
                  ${String(doc.record_type)},
                  ${String(doc.kind)},
                  ${String(doc.user_id).toLowerCase()},
                  ${String(doc.amount)}::numeric,
                  ${String(doc.currency)},
                  ${String(doc.status)},
                  ${toIsoParam(doc.occurred_at as Date)}::timestamptz,
                  ${String(doc.origin_collection)},
                  ${String(doc.origin_id).toLowerCase()},
                  ${doc.origin_key !== undefined && doc.origin_key !== null ? String(doc.origin_key) : null},
                  ${doc.source_conversion_id !== undefined && doc.source_conversion_id !== null ? Number(doc.source_conversion_id) : null},
                  ${toIsoParam(doc.first_synced_at as Date)}::timestamptz,
                  ${toIsoParam(doc.last_synced_at as Date)}::timestamptz
                )
                ON CONFLICT (origin_collection, origin_id) DO NOTHING
                RETURNING id
              `);
              return { upsertedCount: inserted ? 1 : 0, modifiedCount: 0 };
            }
            const set = (update.$set ?? {}) as Record<string, unknown>;
            const originCol = String(filter.origin_collection ?? '');
            const originId = String(filter.origin_id ?? '').toLowerCase();
            if ('status' in set) {
              const count = await exec.execute(pgSql`
                UPDATE ${payoutRecordsTable}
                SET status = ${String(set.status)},
                    last_synced_at = ${toIsoParam(set.last_synced_at as Date)}::timestamptz
                WHERE origin_collection = ${originCol}
                  AND origin_id = ${originId}
                  AND status = ${String(filter.status)}
              `);
              return { modifiedCount: count };
            }
            if ('kind' in set) {
              const count = await exec.execute(pgSql`
                UPDATE ${payoutRecordsTable}
                SET kind = ${String(set.kind)},
                    last_synced_at = ${toIsoParam(set.last_synced_at as Date)}::timestamptz
                WHERE origin_collection = ${originCol}
                  AND origin_id = ${originId}
                  AND kind = ${String(filter.kind)}
              `);
              return { modifiedCount: count };
            }
            return { modifiedCount: 0 };
          },
        };
      }

      if (name === 'walletadjustments') {
        return {
          listIndexes: () => ({ toArray: async () => [] }),
          find: (filter) => ({
            toArray: async () => {
              const idHex = String(filter._id ?? '').toLowerCase();
              if (!idHex) return [];
              const row = await exec.queryOne<PgWalletAdjustmentRow>(pgSql`
                SELECT ${WALLET_ADJUSTMENT_COLUMNS}
                FROM ${walletAdjustmentsTable}
                WHERE id = ${idHex}
                LIMIT 1
              `);
              return row ? [decodeWalletAdjustment(row)] : [];
            },
          }),
          updateOne: async () => ({ modifiedCount: 0 }),
        };
      }

      throw new Error(`Unsupported dual-write collection: ${name}`);
    },
  };
}

/**
 * Direct-`pg` PostgreSQL adapter for {@link WalletsPort}, backed by `users`
 * (`0005`), `conversions` (`0006`), `withdraws` (`0007`), `wallet_adjustments`
 * (`0007`), `payout_records` (`0007`), `reward_key_refusals` (`0007`),
 * `reward_key_releases` (`0007`), `offers` (`0033`), `mission_orders` (`0031`),
 * and `admin_activity_events` (`0052`).
 */
export class PostgresWalletsAdapter extends WalletsPort {
  private readonly connection: PgConnection;
  private readonly db: PgQueryExecutor;
  private readonly schema?: string;
  private readonly usersTable: PgRawSql;
  private readonly conversionsTable: PgRawSql;
  private readonly withdrawsTable: PgRawSql;
  private readonly walletAdjustmentsTable: PgRawSql;
  private readonly offersTable: PgRawSql;
  private readonly missionOrdersTable: PgRawSql;
  private readonly refusalsTable: PgRawSql;
  private readonly releasesTable: PgRawSql;
  private readonly payoutRecordsTable: PgRawSql;
  private readonly activityTable: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.connection = connection;
    this.db = toPgExecutor(connection);
    this.schema = schema;
    this.usersTable = pgTable('users', schema);
    this.conversionsTable = pgTable('conversions', schema);
    this.withdrawsTable = pgTable('withdraws', schema);
    this.walletAdjustmentsTable = pgTable('wallet_adjustments', schema);
    this.offersTable = pgTable('offers', schema);
    this.missionOrdersTable = pgTable('mission_orders', schema);
    this.refusalsTable = pgTable('reward_key_refusals', schema);
    this.releasesTable = pgTable('reward_key_releases', schema);
    this.payoutRecordsTable = pgTable('payout_records', schema);
    this.activityTable = pgTable('admin_activity_events', schema);
  }

  async findUsersPage(input: {
    filter: Record<string, unknown>;
    skip: number;
    limit: number;
  }): Promise<{ users: WalletFindAllUserRow[]; total: number }> {
    const where = compileUserSearchFilter(input.filter);
    const [rows, countRow] = await Promise.all([
      this.db.query<{
        id: string;
        email: string | null;
        username: string | null;
        country: string | null;
        wallet_frozen: boolean | null;
        created_at: string | null;
      }>(pgSql`
        SELECT id, email, username, country, wallet_frozen, ${utcCol('created_at')}
        FROM ${this.usersTable}
        WHERE ${where}
        ORDER BY created_at DESC NULLS LAST, id DESC
        LIMIT ${input.limit}
        OFFSET ${input.skip}
      `),
      this.db.queryOne<{ total: number }>(pgSql`
        SELECT COUNT(*)::int AS total
        FROM ${this.usersTable}
        WHERE ${where}
      `),
    ]);

    return {
      users: rows.map((r) => ({
        _id: new Types.ObjectId(r.id),
        ...(r.email !== null ? { email: r.email } : {}),
        ...(r.username !== null ? { username: r.username } : {}),
        ...(r.country !== null ? { country: r.country } : {}),
        ...(r.wallet_frozen !== null ? { wallet_frozen: r.wallet_frozen } : {}),
        ...(r.created_at !== null
          ? { createdAt: fromUtcIso(r.created_at) }
          : {}),
      })),
      total: Number(countRow?.total ?? 0),
    };
  }

  async findUserById(userId: string): Promise<Record<string, unknown> | null> {
    const idHex = requireObjectIdHex(userId, 'user id');
    const row = await this.db.queryOne<{
      id: string;
      email: string | null;
      username: string | null;
      country: string | null;
      market: string | null;
      wallet_frozen: boolean | null;
      wallet_frozen_at: string | null;
      wallet_frozen_by: string | null;
      created_at: string | null;
      updated_at: string | null;
    }>(pgSql`
      SELECT id, email, username, country, market, wallet_frozen,
             ${utcCol('wallet_frozen_at')}, wallet_frozen_by,
             ${utcCol('created_at')}, ${utcCol('updated_at')}
      FROM ${this.usersTable}
      WHERE id = ${idHex}
      LIMIT 1
    `);
    if (!row) return null;
    return {
      _id: new Types.ObjectId(row.id),
      ...(row.email !== null ? { email: row.email } : {}),
      ...(row.username !== null ? { username: row.username } : {}),
      ...(row.country !== null ? { country: row.country } : {}),
      ...(row.market !== null ? { market: row.market } : {}),
      ...(row.wallet_frozen !== null
        ? { wallet_frozen: row.wallet_frozen }
        : {}),
      ...(row.wallet_frozen_at !== null
        ? { wallet_frozen_at: fromUtcIso(row.wallet_frozen_at) }
        : {}),
      ...(row.wallet_frozen_by !== null
        ? { wallet_frozen_by: row.wallet_frozen_by }
        : {}),
      ...(row.created_at !== null
        ? { createdAt: fromUtcIso(row.created_at) }
        : {}),
      ...(row.updated_at !== null
        ? { updatedAt: fromUtcIso(row.updated_at) }
        : {}),
    };
  }

  async findUserActivityRecords(userId: Types.ObjectId): Promise<{
    conversions: Record<string, unknown>[];
    withdrawals: Record<string, unknown>[];
  }> {
    const idHex = requireObjectIdHex(userId, 'user id');
    const [convRows, wdRows] = await Promise.all([
      this.db.query<{
        id: string;
        conversion_id: string | number;
        offer_id: string | number;
        offer_name: string;
        market: string | null;
        merchant_id: string | number;
        source: string | null;
        user_id: string | null;
        conversion_status: string;
        partner_status: string | null;
        datetime_conversion: string;
        currency: string;
        sale_amount: string | number;
        payout: string | number;
        locked_cashback: string | number | null;
        created_at: string | null;
        updated_at: string | null;
      }>(pgSql`
        SELECT id, conversion_id, offer_id, offer_name, market, merchant_id,
               source, user_id, conversion_status, partner_status,
               ${utcCol('datetime_conversion')}, currency, sale_amount, payout,
               locked_cashback, ${utcCol('created_at')}, ${utcCol('updated_at')}
        FROM ${this.conversionsTable}
        WHERE user_id = ${idHex}
        ORDER BY datetime_conversion DESC, id DESC
        LIMIT 20
      `),
      this.db.query<{
        id: string;
        user_id: string;
        amount_total: string | number;
        amount_net: string | number;
        percent_fee: string | number;
        status: string;
        method: string;
        currency: string;
        address: string | null;
        account_number: string | null;
        account_name: string | null;
        bank_name: string | null;
        tx_hash: string | null;
        conversion_id: string[] | number[];
        market: string | null;
        created_at: string | null;
        updated_at: string | null;
      }>(pgSql`
        SELECT id, user_id, amount_total, amount_net, percent_fee, status,
               method, currency, address, account_number, account_name,
               bank_name, tx_hash, conversion_id, market,
               ${utcCol('created_at')}, ${utcCol('updated_at')}
        FROM ${this.withdrawsTable}
        WHERE user_id = ${idHex}
        ORDER BY created_at DESC NULLS LAST, id DESC
        LIMIT 20
      `),
    ]);

    return {
      conversions: convRows.map((r) => ({
        _id: new Types.ObjectId(r.id),
        conversion_id: Number(r.conversion_id),
        offer_id: Number(r.offer_id),
        offer_name: r.offer_name,
        ...(r.market !== null ? { market: r.market } : {}),
        merchant_id: Number(r.merchant_id),
        ...(r.source !== null ? { source: r.source } : {}),
        ...(r.user_id !== null
          ? { user_id: new Types.ObjectId(r.user_id) }
          : {}),
        conversion_status: r.conversion_status,
        ...(r.partner_status !== null
          ? { partner_status: r.partner_status }
          : {}),
        datetime_conversion: fromUtcIso(r.datetime_conversion),
        currency: r.currency,
        sale_amount: Number(r.sale_amount),
        payout: Number(r.payout),
        ...(pgNum(r.locked_cashback) !== undefined
          ? { locked_cashback: pgNum(r.locked_cashback) }
          : {}),
        ...(r.created_at !== null
          ? { createdAt: fromUtcIso(r.created_at) }
          : {}),
        ...(r.updated_at !== null
          ? { updatedAt: fromUtcIso(r.updated_at) }
          : {}),
      })),
      withdrawals: wdRows.map((r) => ({
        _id: new Types.ObjectId(r.id),
        user_id: new Types.ObjectId(r.user_id),
        amount_total: Number(r.amount_total),
        amount_net: Number(r.amount_net),
        percent_fee: Number(r.percent_fee),
        status: r.status,
        method: r.method,
        currency: r.currency,
        ...(r.address !== null ? { address: r.address } : {}),
        ...(r.account_number !== null
          ? { account_number: r.account_number }
          : {}),
        ...(r.account_name !== null ? { account_name: r.account_name } : {}),
        ...(r.bank_name !== null ? { bank_name: r.bank_name } : {}),
        ...(r.tx_hash !== null ? { tx_hash: r.tx_hash } : {}),
        conversion_id: (r.conversion_id ?? []).map(Number),
        ...(r.market !== null ? { market: r.market } : {}),
        ...(r.created_at !== null
          ? { createdAt: fromUtcIso(r.created_at) }
          : {}),
        ...(r.updated_at !== null
          ? { updatedAt: fromUtcIso(r.updated_at) }
          : {}),
      })),
    };
  }

  async findWalletAdjustments(
    userId: Types.ObjectId,
  ): Promise<Record<string, unknown>[]> {
    const idHex = requireObjectIdHex(userId, 'user id');
    const rows = await this.db.query<PgWalletAdjustmentRow>(pgSql`
      SELECT ${WALLET_ADJUSTMENT_COLUMNS}
      FROM ${this.walletAdjustmentsTable}
      WHERE user_id = ${idHex}
      ORDER BY created_at DESC NULLS LAST, id DESC
    `);
    return rows.map(decodeWalletAdjustment);
  }

  async changeFreezeState(input: {
    userId: string;
    freeze: boolean;
    reason: string;
    now: Date;
    actor: import('../activity/admin-activity.actor').AdminActor;
    access: AdminGeoAccess;
  }): Promise<Record<string, unknown> | null> {
    const memberId = new Types.ObjectId(
      requireObjectIdHex(input.userId, 'user id'),
    );
    const memberHex = memberId.toHexString().toLowerCase();
    return pgRunTransaction(this.connection, async (tx) => {
      const exec = postgresExecutorOf(tx);
      const updated = await exec.queryOne<{
        id: string;
        market: string | null;
        wallet_frozen: boolean;
        wallet_frozen_at: string | null;
        wallet_frozen_by: string | null;
      }>(
        input.freeze
          ? pgSql`
              UPDATE ${this.usersTable}
              SET wallet_frozen = TRUE,
                  wallet_frozen_at = ${toIsoParam(input.now)}::timestamptz,
                  wallet_frozen_by = ${input.actor.id},
                  updated_at = now(),
                  ${pgStripUsersMarkersSql(['wallet_frozen', 'wallet_frozen_at', 'wallet_frozen_by', 'updatedAt', 'updated_at'])}
              WHERE id = ${memberHex}
                AND wallet_frozen IS DISTINCT FROM TRUE
                AND ${PG_NOT_MERGED_USER_SQL}
              RETURNING id, market, wallet_frozen,
                        ${utcCol('wallet_frozen_at')}, wallet_frozen_by
            `
          : pgSql`
              UPDATE ${this.usersTable}
              SET wallet_frozen = FALSE,
                  updated_at = now(),
                  ${pgStripUsersMarkersSql(['wallet_frozen', 'updatedAt', 'updated_at'])}
              WHERE id = ${memberHex}
                AND wallet_frozen = TRUE
                AND ${PG_NOT_MERGED_USER_SQL}
              RETURNING id, market, wallet_frozen,
                        ${utcCol('wallet_frozen_at')}, wallet_frozen_by
            `,
      );
      if (!updated) {
        await pgRefuseIfMerged(exec, this.usersTable, memberId);
        throw new ConflictException(
          input.freeze
            ? 'This wallet is already frozen. Nothing was changed.'
            : 'This wallet is not frozen. Nothing was changed.',
        );
      }

      await insertPgAdminActivity(exec, this.activityTable, {
        actor_type: 'admin',
        actor_id: input.actor.id,
        actor_label: input.actor.label,
        action: input.freeze ? 'wallet.frozen' : 'wallet.unfrozen',
        entity_type: 'user',
        entity_id: input.userId,
        summary: input.freeze
          ? 'Froze customer wallet'
          : 'Unfroze customer wallet',
        metadata: {
          reason: input.reason,
          actor_role: input.actor.role ?? null,
          ...activityGeoMetadata(
            marketCodesOf({ market: updated.market }),
            input.access,
          ),
        },
      });

      return {
        _id: new Types.ObjectId(updated.id),
        ...(updated.market !== null ? { market: updated.market } : {}),
        wallet_frozen: updated.wallet_frozen,
        ...(updated.wallet_frozen_at !== null
          ? { wallet_frozen_at: fromUtcIso(updated.wallet_frozen_at) }
          : {}),
        ...(updated.wallet_frozen_by !== null
          ? { wallet_frozen_by: updated.wallet_frozen_by }
          : {}),
      };
    });
  }

  hasCompensationDeps(): boolean {
    return true;
  }

  async resolveCompensationShop(
    orderInput: import('../rewards/compensation-order').CompensationOrderInput,
  ): Promise<import('../rewards/compensation-order').CompensationOrderRecord> {
    let offer = await this.db.queryOne<{
      merchant_id: string | number | null;
      offer_name: string | null;
    }>(pgSql`
      SELECT merchant_id, offer_name
      FROM ${this.offersTable}
      WHERE offer_id = ${orderInput.shop_offer_id}::bigint
        AND source = 'involve'
      LIMIT 1
    `);
    if (!offer) {
      offer = await this.db.queryOne<{
        merchant_id: string | number | null;
        offer_name: string | null;
      }>(pgSql`
        SELECT merchant_id, offer_name
        FROM ${this.offersTable}
        WHERE offer_id = ${orderInput.shop_offer_id}::bigint
          AND source IS NULL
        LIMIT 1
      `);
    }
    const merchantId = Number(offer?.merchant_id);
    const shopName =
      typeof offer?.offer_name === 'string'
        ? offer.offer_name.trim().slice(0, COMPENSATION_SHOP_NAME_MAX)
        : '';
    if (
      !offer ||
      !Number.isSafeInteger(merchantId) ||
      merchantId <= 0 ||
      !shopName
    ) {
      throw new BadRequestException({
        code: 'COMPENSATION_SHOP_NOT_FOUND',
        message:
          'That shop offer ID is not in the partner catalogue. Check the offer ID and try again. Nothing was credited.',
      });
    }
    const orderNumberKey = normalizeClaimOrderNumber(orderInput.order_number);
    if (orderNumberKey === null) {
      throw new BadRequestException({
        code: 'COMPENSATION_ORDER_NUMBER_INVALID',
        message:
          'The order number must be 4 to 64 letters, digits, dots, slashes or hyphens, with at least one digit, and not a date. Nothing was credited.',
      });
    }
    return {
      ...orderInput,
      shop_merchant_id: merchantId,
      shop_name: shopName,
      order_number_key: orderNumberKey,
    };
  }

  async assertRewardKeyAndCompensation(input: {
    idempotencyKey: string;
    userId: string;
    needsOrder: boolean;
    compensationOrder:
      import('../rewards/compensation-order').CompensationOrderRecord | null;
    session: unknown;
  }): Promise<void> {
    const exec = resolvePgExecutor(
      this.connection,
      (input.session as TransactionToken | null | undefined) ?? null,
    );
    const released = await exec.queryOne<{ present: number }>(pgSql`
      SELECT 1 AS present
      FROM ${this.releasesTable}
      WHERE idempotency_key = ${input.idempotencyKey}
      LIMIT 1
    `);
    if (released !== null) {
      throw new ConflictException({
        code: REWARD_KEY_RELEASED,
        message: ADMIN_V2_REWARD_KEY_RELEASED_MESSAGE,
      });
    }

    const refusal = await exec.queryOne<{ user_id: string }>(pgSql`
      SELECT user_id
      FROM ${this.refusalsTable}
      WHERE idempotency_key = ${input.idempotencyKey}
      LIMIT 1
    `);
    if (
      refusal &&
      refusal.user_id.toLowerCase() !== input.userId.toLowerCase()
    ) {
      throw new ConflictException({
        code: REWARD_KEY_HELD_FOR_ANOTHER_MEMBER,
        message: ADMIN_V2_REWARD_KEY_OTHER_MEMBER_MESSAGE,
      });
    }

    if (!input.needsOrder) return;
    if (!input.compensationOrder) {
      throw new BadRequestException({
        code: 'COMPENSATION_ORDER_REQUIRED',
        message:
          'A compensation must name its order: partner, shop offer ID and order number. Nothing was credited.',
      });
    }

    const memberHex = requireObjectIdHex(input.userId, 'user id');
    const orderKey = input.compensationOrder.order_number_key;

    const earlier = await exec.queryOne<{ created_at: string | null }>(pgSql`
      SELECT ${utcCol('created_at')}
      FROM ${this.walletAdjustmentsTable}
      WHERE user_id = ${memberHex}
        AND type = 'credit'
        AND reward_kind = 'compensation'
        AND compensation_order_order_number_key = ${orderKey}
      ORDER BY created_at ASC NULLS FIRST, id ASC
      LIMIT 1
    `);
    if (earlier) {
      throw new ConflictException({
        code: 'ORDER_ALREADY_COMPENSATED',
        message: `This member was already compensated for this order on ${dayOfBangkok(earlier.created_at ? fromUtcIso(earlier.created_at) : undefined)}. Nothing was credited.`,
      });
    }

    const convRows = await exec.query<{
      merchant_id: string | number;
      offer_name: string;
      adv_sub1: string | null;
      adv_sub2: string | null;
      adv_sub3: string | null;
      adv_sub4: string | null;
      adv_sub5: string | null;
      conversion_id: string | number;
      provider_conversion_id: string | null;
      quest_synthetic_reward: boolean | null;
      reward_idempotency_key: string | null;
      quest_payout_key: string | null;
      conversion_status: string;
    }>(pgSql`
      SELECT merchant_id, offer_name, adv_sub1, adv_sub2, adv_sub3, adv_sub4,
             adv_sub5, conversion_id, provider_conversion_id,
             quest_synthetic_reward, reward_idempotency_key, quest_payout_key,
             conversion_status
      FROM ${this.conversionsTable}
      WHERE user_id = ${memberHex}
         OR aff_sub1 = ${affSub1ForUserId(memberHex)}
    `);
    const open = convRows.find(
      (row) =>
        orderNumberKeysOf({
          merchant_id: Number(row.merchant_id),
          offer_name: row.offer_name,
          adv_sub1: row.adv_sub1 ?? undefined,
          adv_sub2: row.adv_sub2 ?? undefined,
          adv_sub3: row.adv_sub3 ?? undefined,
          adv_sub4: row.adv_sub4 ?? undefined,
          adv_sub5: row.adv_sub5 ?? undefined,
          conversion_id: Number(row.conversion_id),
          provider_conversion_id: row.provider_conversion_id ?? undefined,
          quest_synthetic_reward: row.quest_synthetic_reward ?? undefined,
          reward_idempotency_key: row.reward_idempotency_key ?? undefined,
          quest_payout_key: row.quest_payout_key ?? undefined,
        }).includes(orderKey) &&
        !isRejectedConversionStatus(row.conversion_status),
    );
    if (open) {
      const status =
        canonicalConversionStatus(open.conversion_status) || 'no status';
      throw new ConflictException({
        code: 'ORDER_ALREADY_TRACKED',
        message: `The partner already sent this order for this member (status: ${status}). Compensation is for a missing order. Nothing was credited.`,
      });
    }

    const claimPattern = `^\\s*${escapeRegexLiteral(orderKey)}\\s*$`;
    const claim = await exec.queryOne<{ status: string | null }>(pgSql`
      SELECT status
      FROM ${this.missionOrdersTable}
      WHERE user_id = ${memberHex}
        AND status IS DISTINCT FROM 'rejected'
        AND (order_id ~* ${claimPattern} OR order_id_legacy ~* ${claimPattern})
      LIMIT 1
    `);
    if (claim) {
      throw new ConflictException({
        code: 'ORDER_CLAIM_OPEN',
        message: `This member has a claim on this order that is not rejected (status: ${String(claim.status ?? 'open')}). Finish the claim first. Nothing was credited.`,
      });
    }
  }

  async commitAdjustment(
    input: WalletAdjustCommitInput,
  ): Promise<Record<string, unknown>> {
    const memberId = new Types.ObjectId(
      requireObjectIdHex(input.userId, 'user id'),
    );
    const memberHex = memberId.toHexString().toLowerCase();
    const { effect, actor, idempotencyKey } = input;
    const effectHash = walletAdjustmentEffectHash(effect);

    const poolDualWriteDb = createPgPayoutDualWriteDb(
      this.db,
      this.walletAdjustmentsTable,
      this.payoutRecordsTable,
      this.schema,
    );
    const payoutRecordMode =
      await resolvePayoutRecordDualWrite(poolDualWriteDb);

    let createdId: string | undefined;
    let adjustment: Record<string, unknown> | undefined;

    await pgRunTransaction(this.connection, async (tx) => {
      createdId = undefined;
      adjustment = undefined;
      const exec = postgresExecutorOf(tx);

      const user = await exec.queryOne<{
        id: string;
        email: string | null;
        wallet_frozen: boolean | null;
        anonymized_at: string | null;
        deletion_scheduled_for: string | null;
        disabled: boolean | null;
      }>(pgSql`
        UPDATE ${this.usersTable}
        SET withdraw_lock_seq = coalesce(withdraw_lock_seq, 0) + 1
        WHERE id = ${memberHex}
          AND ${PG_NOT_MERGED_USER_SQL}
        RETURNING id, email, wallet_frozen,
                  ${utcCol('anonymized_at')},
                  ${utcCol('deletion_scheduled_for')},
                  disabled
      `);

      if (!user) {
        const owners = await pgMergedKeyOwners(exec, this.usersTable, memberId);
        if (!owners)
          throw new NotFoundException(`User ${input.userId} not found`);
        const spent = await exec.queryOne<PgWalletAdjustmentRow>(pgSql`
          SELECT ${WALLET_ADJUSTMENT_COLUMNS}
          FROM ${this.walletAdjustmentsTable}
          WHERE user_id = ANY(${owners}::text[])
            AND idempotency_key = ${idempotencyKey}
          LIMIT 1
        `);
        if (spent?.idempotency_effect_hash !== effectHash) {
          throw mergedAccountRefusal();
        }
        adjustment = decodeWalletAdjustment(spent);
        return;
      }

      const existing = await exec.queryOne<PgWalletAdjustmentRow>(pgSql`
        SELECT ${WALLET_ADJUSTMENT_COLUMNS}
        FROM ${this.walletAdjustmentsTable}
        WHERE user_id = ${memberHex}
          AND idempotency_key = ${idempotencyKey}
        LIMIT 1
      `);
      if (existing) {
        if (existing.idempotency_effect_hash !== effectHash) {
          throw new ConflictException(WALLET_ADJUSTMENT_KEY_CONFLICT_MESSAGE);
        }
        adjustment = decodeWalletAdjustment(existing);
        return;
      }

      await input.beforeWrite?.(tx as unknown);

      const memberState = {
        wallet_frozen: user.wallet_frozen,
        anonymized_at: user.anonymized_at
          ? fromUtcIso(user.anonymized_at)
          : null,
        deletion_scheduled_for: user.deletion_scheduled_for
          ? fromUtcIso(user.deletion_scheduled_for)
          : null,
        disabled: user.disabled,
      };
      if (effect.type === 'credit') {
        assertNotOwnMemberCredit({
          adminEmail: actor.email,
          memberEmail: user.email,
        });
        if (
          (input.refuseClosedAccount || input.refuseDisabledAccount) &&
          isAccountClosed(memberState)
        ) {
          throw closedAccountCreditRefusal();
        }
        if (input.refuseDisabledAccount && isAccountDisabled(memberState)) {
          throw disabledAccountCreditRefusal();
        }
        if (isWalletFrozen(memberState)) {
          throw frozenWalletCreditRefusal();
        }
      }

      const id = newObjectIdHex();
      const comp = effect.compensation_order;
      const inserted = await exec.queryOne<PgWalletAdjustmentRow>(pgSql`
        INSERT INTO ${this.walletAdjustmentsTable} (
          id,
          user_id,
          type,
          amount,
          currency,
          reason,
          reward_kind,
          reference,
          compensation_order_partner,
          compensation_order_shop_offer_id,
          compensation_order_shop_merchant_id,
          compensation_order_shop_name,
          compensation_order_order_number,
          compensation_order_order_number_key,
          not_for_order,
          admin_id,
          admin_name,
          idempotency_key,
          idempotency_effect_hash,
          created_at,
          updated_at
        ) VALUES (
          ${id},
          ${memberHex},
          ${effect.type},
          ${String(effect.amount)}::numeric,
          ${effect.currency},
          ${effect.reason},
          ${effect.reward_kind ?? null},
          ${effect.reference ?? null},
          ${comp?.partner ?? null},
          ${comp ? comp.shop_offer_id : null},
          ${comp ? comp.shop_merchant_id : null},
          ${comp?.shop_name ?? null},
          ${comp?.order_number ?? null},
          ${comp?.order_number_key ?? null},
          ${effect.not_for_order === true ? true : null},
          ${actor.id},
          ${actor.label},
          ${idempotencyKey},
          ${effectHash},
          now(),
          now()
        )
        RETURNING ${WALLET_ADJUSTMENT_COLUMNS}
      `);
      if (!inserted) {
        throw new ConflictException('Wallet adjustment was not committed');
      }

      const activity = input.activity(id);
      await insertPgAdminActivity(exec, this.activityTable, {
        actor_type: activity.actor_type,
        actor_id: activity.actor_id,
        actor_label: activity.actor_label,
        action: activity.action,
        entity_type: activity.entity_type,
        entity_id: activity.entity_id,
        summary: activity.summary,
        metadata: activity.metadata,
        occurred_at: activity.occurred_at,
      });

      createdId = id;
      adjustment = decodeWalletAdjustment(inserted);

      if (payoutRecordMode === 'apply') {
        const txDualWriteDb = createPgPayoutDualWriteDb(
          exec,
          this.walletAdjustmentsTable,
          this.payoutRecordsTable,
          this.schema,
        );
        await recordPayoutSource(
          txDualWriteDb,
          {
            origin: 'walletadjustments',
            match: { _id: new Types.ObjectId(id) },
          },
          { mode: 'apply', now: new Date() },
        );
      }
    });

    if (!adjustment) {
      throw new ConflictException('Wallet adjustment was not committed');
    }
    if (createdId && payoutRecordMode === 'dry-run') {
      await recordPayoutAfterWrite(
        poolDualWriteDb,
        {
          origin: 'walletadjustments',
          match: { _id: new Types.ObjectId(createdId) },
        },
        'dry-run',
      );
    }
    return adjustment;
  }

  async resolveCashbackRequest(input: {
    conversionId: number;
    action: 'approve' | 'reject';
    nextStatus: string;
    decision: {
      action: 'approve' | 'reject';
      reason: string | null;
      admin_actor_id: string;
      admin_actor_label: string;
      resolved_at: Date;
    };
    pendingRequestFilter: Record<string, unknown>;
    actor: import('../activity/admin-activity.actor').AdminActor;
    access: AdminGeoAccess;
  }): Promise<Record<string, unknown> | undefined> {
    const filterOfferName = String(
      input.pendingRequestFilter.offer_name ?? EXTRA_CASHBACK_OFFER_NAME,
    );
    const filterStatus = String(
      input.pendingRequestFilter.conversion_status ?? '',
    );
    const filterConversionId = Number(
      input.pendingRequestFilter.conversion_id ?? input.conversionId,
    );

    return pgRunTransaction(this.connection, async (tx) => {
      const exec = postgresExecutorOf(tx);
      const pendingRows = await exec.query<CashbackScopeRow>(pgSql`
        SELECT id, user_id, aff_sub1, market
        FROM ${this.conversionsTable}
        WHERE conversion_id = ${filterConversionId}::bigint
          AND offer_name = ${filterOfferName}
          AND conversion_status = ${filterStatus}
        ORDER BY id ASC
      `);
      const pendingRequest = pendingRows[0] ?? null;
      const scopedRequest =
        pendingRequest ??
        (await exec.queryOne<CashbackScopeRow>(pgSql`
          SELECT id, user_id, aff_sub1, market
          FROM ${this.conversionsTable}
          WHERE conversion_id = ${input.conversionId}::bigint
            AND offer_name = ${EXTRA_CASHBACK_OFFER_NAME}
          LIMIT 1
        `));
      if (scopedRequest) {
        await this.assertCashbackRequestInScope(
          exec,
          scopedRequest,
          input.access,
        );
      }

      if (pendingRows.length > 1) {
        for (const row of pendingRows) {
          await this.assertCashbackRequestInScope(exec, row, input.access);
        }
        throw new ConflictException({
          message:
            'Several pending cashback requests share that conversion id. ' +
            'Resolve them from the conversion records so the credited ' +
            'amount is unambiguous.',
          conversion_id: input.conversionId,
          pending_matches: pendingRows.length,
        });
      }

      if (input.action === 'approve' && pendingRequest) {
        await this.assertCashbackRequestOwnerOpen(
          exec,
          pendingRequest,
          input.actor,
        );
      }

      const updated = await exec.queryOne<{
        id: string;
        conversion_id: string | number;
        conversion_status: string;
        offer_name: string;
        payout: string | number;
        currency: string;
        user_id: string | null;
        aff_sub1: string | null;
        market: string | null;
        raw: Record<string, unknown> | null;
      }>(
        pendingRequest
          ? pgSql`
              UPDATE ${this.conversionsTable}
              SET conversion_status = ${input.nextStatus},
                  conversion_status_raw = NULL,
                  raw = jsonb_set(
                    coalesce(raw, '{}'::jsonb),
                    '{cashback_request_decision}',
                    ${JSON.stringify(input.decision)}::jsonb,
                    true
                  ),
                  updated_at = now(),
                  updated_at_kind = NULL,
                  updated_at_raw = NULL,
                  ${pgStripRowMarkersSql(['conversion_status', 'raw', 'updatedAt', 'updated_at'])}
              WHERE id = ${pendingRequest.id}
                AND conversion_id = ${filterConversionId}::bigint
                AND offer_name = ${filterOfferName}
                AND conversion_status = ${filterStatus}
              RETURNING id, conversion_id, conversion_status, offer_name,
                        payout, currency, user_id, aff_sub1, market, raw
            `
          : pgSql`
              UPDATE ${this.conversionsTable}
              SET conversion_status = ${input.nextStatus},
                  conversion_status_raw = NULL,
                  raw = jsonb_set(
                    coalesce(raw, '{}'::jsonb),
                    '{cashback_request_decision}',
                    ${JSON.stringify(input.decision)}::jsonb,
                    true
                  ),
                  updated_at = now(),
                  updated_at_kind = NULL,
                  updated_at_raw = NULL,
                  ${pgStripRowMarkersSql(['conversion_status', 'raw', 'updatedAt', 'updated_at'])}
              WHERE conversion_id = ${filterConversionId}::bigint
                AND offer_name = ${filterOfferName}
                AND conversion_status = ${filterStatus}
              RETURNING id, conversion_id, conversion_status, offer_name,
                        payout, currency, user_id, aff_sub1, market, raw
            `,
      );

      if (!updated) {
        await this.refusePendingCashbackRequest(exec, input.conversionId);
      }

      const resolved: Record<string, unknown> = {
        _id: new Types.ObjectId(updated.id),
        conversion_id: Number(updated.conversion_id),
        conversion_status: updated.conversion_status,
        offer_name: updated.offer_name,
        payout: Number(updated.payout),
        currency: updated.currency,
        ...(updated.user_id !== null
          ? { user_id: new Types.ObjectId(updated.user_id) }
          : {}),
        ...(updated.aff_sub1 !== null ? { aff_sub1: updated.aff_sub1 } : {}),
        ...(updated.market !== null ? { market: updated.market } : {}),
        ...(updated.raw !== null ? { raw: updated.raw } : {}),
      };

      await insertPgAdminActivity(exec, this.activityTable, {
        actor_type: 'admin',
        actor_id: input.actor.id,
        actor_label: input.actor.label,
        action:
          input.action === 'approve'
            ? 'wallet.cashback_request_approved'
            : 'wallet.cashback_request_rejected',
        entity_type: 'conversion',
        entity_id: updated.id,
        summary:
          input.action === 'approve'
            ? `Approved a ${String(resolved.currency ?? '')} ${String(resolved.payout ?? '')} cashback request and credited the wallet`.replace(
                /\s+/g,
                ' ',
              )
            : `Rejected a ${String(resolved.currency ?? '')} ${String(resolved.payout ?? '')} cashback request`.replace(
                /\s+/g,
                ' ',
              ),
        metadata: {
          conversion_id: input.conversionId,
          conversion_status: input.nextStatus,
          payout: resolved.payout,
          currency: resolved.currency,
          user_id: resolved.user_id ? String(resolved.user_id) : undefined,
          reason: input.decision.reason,
        },
      });

      return resolved;
    });
  }

  private async assertCashbackRequestInScope(
    exec: PgQueryExecutor,
    row: CashbackScopeRow,
    access: AdminGeoAccess,
  ): Promise<void> {
    const { direct, tagged } = cashbackRequestNamedMembers(row);
    const memberIds = [...new Set([direct, tagged].filter(Boolean))];
    if (memberIds.length === 0) {
      assertInScope(marketCodesOf({ market: row.market }), access.countrySet);
      return;
    }
    for (const memberId of memberIds) {
      const member = await exec.queryOne<{ market: string | null }>(pgSql`
        SELECT market
        FROM ${this.usersTable}
        WHERE id = ${memberId}
        LIMIT 1
      `);
      assertInScope(
        marketCodesOf({ market: member ? member.market : row.market }),
        access.countrySet,
      );
    }
  }

  private async assertCashbackRequestOwnerOpen(
    exec: PgQueryExecutor,
    pending: CashbackScopeRow,
    actor: import('../activity/admin-activity.actor').AdminActor,
  ): Promise<void> {
    const memberId = cashbackRequestOwnerId(pending);
    if (!memberId) throw new NotFoundException('User not found');
    const memberHex = memberId.toHexString().toLowerCase();
    const member = await exec.queryOne<{
      id: string;
      email: string | null;
      wallet_frozen: boolean | null;
      anonymized_at: string | null;
      deletion_scheduled_for: string | null;
      disabled: boolean | null;
    }>(pgSql`
      UPDATE ${this.usersTable}
      SET withdraw_lock_seq = coalesce(withdraw_lock_seq, 0) + 1
      WHERE id = ${memberHex}
        AND ${PG_NOT_MERGED_USER_SQL}
      RETURNING id, email, wallet_frozen,
                ${utcCol('anonymized_at')},
                ${utcCol('deletion_scheduled_for')},
                disabled
    `);
    if (!member) {
      await pgRefuseIfMerged(exec, this.usersTable, memberId);
      throw new NotFoundException(`User ${memberHex} not found`);
    }
    assertNotOwnMemberCredit({
      adminEmail: actor.email,
      memberEmail: member.email,
    });
    const state = {
      wallet_frozen: member.wallet_frozen,
      anonymized_at: member.anonymized_at
        ? fromUtcIso(member.anonymized_at)
        : null,
      deletion_scheduled_for: member.deletion_scheduled_for
        ? fromUtcIso(member.deletion_scheduled_for)
        : null,
      disabled: member.disabled,
    };
    if (isAccountClosed(state)) throw closedAccountCreditRefusal();
    if (isAccountDisabled(state)) throw disabledAccountCreditRefusal();
    if (isWalletFrozen(state)) throw frozenWalletCreditRefusal();
  }

  private async refusePendingCashbackRequest(
    exec: PgQueryExecutor,
    conversionId: number,
  ): Promise<never> {
    const existing = await exec.queryOne<{
      id: string;
      conversion_id: string | number;
      conversion_status: string;
      offer_name: string;
    }>(pgSql`
      SELECT id, conversion_id, conversion_status, offer_name
      FROM ${this.conversionsTable}
      WHERE conversion_id = ${conversionId}::bigint
      LIMIT 1
    `);
    if (!existing) {
      throw new NotFoundException(`Cashback request ${conversionId} not found`);
    }
    if (existing.offer_name !== EXTRA_CASHBACK_OFFER_NAME) {
      throw new ConflictException({
        message:
          'That conversion is not a cashback request. This route resolves ' +
          'operator-filed cashback requests only.',
        conversion_id: conversionId,
      });
    }
    throw new ConflictException({
      message:
        'That cashback request was already resolved. Nothing was credited ' +
        'a second time.',
      conversion_id: conversionId,
      conversion_status: existing.conversion_status,
    });
  }
}
