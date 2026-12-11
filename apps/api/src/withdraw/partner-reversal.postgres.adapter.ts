import { Injectable, Optional } from '@nestjs/common';
import { Types } from 'mongoose';

import { CONVERSION_REJECTION_REASON_TYPES } from 'src/common/conversion-rejection-reason';
import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import {
  isPgUniqueViolation as isPgDirectUniqueViolation,
  pgDirectDuplicateIn,
  pgDirectExecutorOf,
  pgJoin,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import {
  isPostgresUniqueViolation as isPgAdapterUniqueViolation,
  postgresDuplicateIn,
  postgresExecutorOf,
} from 'src/data-access/postgres/transaction.postgres.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import type { FeeSingleton } from 'src/point/referral-bonus-hook';
import type { MergeLinkLoader, MergeLinkRow } from 'src/user/merged-account';

import {
  loadOfferMaxCapIndex,
  type ConversionCapIdentity,
  type OfferMaxCapIndex,
  type OfferMaxCapReader,
} from './conversion-offer-identity.util';
import {
  PARTNER_REVERSAL_LINE_IDENTITY_MISMATCH,
  PARTNER_REVERSAL_LINE_STORE_MISSING,
  PartnerReversalPort,
  type LineWriteOutcome,
  type MarkerWriteOutcome,
  type PartnerReversalRow,
} from './partner-reversal.port';
import { storedRowFilter } from './purchase-terms-snapshot';
import { UPSIZE_MAX_CAP_FIELDS } from './upsize-max-cap';

export interface PostgresPartnerReversalOptions {
  readonly hasWalletAdjustments?: boolean;
  readonly hasFeeRates?: boolean;
  readonly hasUsers?: boolean;
  readonly schemaName?: string;
}

export interface PostgresPartnerReversalHooks {
  readonly onBeforeLineInsert?: (
    exec: PgQueryExecutor,
    tx: TransactionToken | null,
  ) => Promise<void> | void;
}

class WalletAdjustmentValidationError extends Error {
  override readonly name = 'ValidationError';
}

const ADAPTER_POISONED = new WeakMap<TransactionToken, DuplicateKeyError>();

function executorForTx(tx: TransactionToken): PgQueryExecutor {
  const poisoned = ADAPTER_POISONED.get(tx);
  if (poisoned) throw poisoned;
  return postgresExecutorOf(tx);
}

function isUniqueViolation(error: unknown): boolean {
  return isPgAdapterUniqueViolation(error) || isPgDirectUniqueViolation(error);
}

function duplicateInTx(
  tx: TransactionToken,
  cause: unknown,
): DuplicateKeyError {
  const existing = ADAPTER_POISONED.get(tx);
  if (existing) return existing;

  let isDirect = false;
  try {
    pgDirectExecutorOf(tx);
    isDirect = true;
  } catch (err) {
    if (err instanceof DuplicateKeyError) isDirect = true;
  }

  const err = isDirect
    ? pgDirectDuplicateIn(tx, cause)
    : postgresDuplicateIn(tx, cause);
  ADAPTER_POISONED.set(tx, err);
  return err;
}

function asObjectIdHex(value: unknown): string | null {
  if (value instanceof Types.ObjectId) return value.toHexString();
  if (
    value &&
    typeof value === 'object' &&
    (value as { _bsontype?: unknown })._bsontype === 'ObjectId' &&
    typeof (value as { toHexString?: unknown }).toHexString === 'function'
  ) {
    return (value as { toHexString: () => string }).toHexString();
  }
  if (typeof value === 'string' && /^[0-9a-f]{24}$/.test(value)) {
    return value;
  }
  return null;
}

/**
 * `_id: rowId` as MongoDB matches it: an ObjectId matches only an
 * ObjectId-kind row, a hex string only a row whose id is stored as text.
 */
function rowIdMatch(rowId: unknown, idHex: string): PgSqlFragment {
  return typeof rowId === 'string'
    ? pgSql`id = ${idHex} AND id_kind = 'text'`
    : pgSql`id = ${idHex} AND (id_kind IS NULL OR id_kind = 'objectid')`;
}

function isLineOf(
  doc: PartnerReversalRow,
  userId: Types.ObjectId,
  key: string,
): boolean {
  const owner = doc.user_id as { _bsontype?: unknown } | null | undefined;
  return (
    doc._id === undefined &&
    owner?._bsontype === 'ObjectId' &&
    userId.equals(owner as unknown as Types.ObjectId) &&
    doc.idempotency_key === key
  );
}

type OrderSqlRow = {
  id: string;
  id_kind: string | null;
  conversion_id: string;
  source: string | null;
  source_kind: string | null;
  provider_account: string | null;
  provider_conversion_id: string | null;
  offer_id: string;
  user_id: string | null;
  payout: string;
  sale_amount: string;
  currency: string;
  conversion_status: string;
  datetime_conversion_utc: string | null;
  partner_status: string | null;
  partner_approved_at_utc: string | null;
  partner_paid_at_utc: string | null;
  partner_reversal_open_at_utc: string | null;
  partner_reversal_count: number | null;
  stored_absent_keys: string[] | null;
  stored_null_keys: string[] | null;
  extra: Record<string, unknown> | null;
};

type FeeSqlRow = {
  id: string;
  system: string | null;
  system_stored: boolean | null;
  system_kind: string | null;
  system_raw: string | null;
  max_cap: string | null;
  max_cap_stored: boolean | null;
  max_cap_kind: string | null;
  max_cap_raw: string | null;
  withdraw_regions: unknown;
  global_max_cap_mode: string | null;
  extra: Record<string, unknown> | null;
};

type OfferSqlRow = {
  id: string;
  offer_id: string | null;
  source: string | null;
  max_cap: string | null;
  upsize_max_cap: string | null;
  upsize_start_date: string | null;
  upsize_end_date: string | null;
  upsize_start_time: string | null;
  upsize_end_time: string | null;
  stored_null_keys: string[] | null;
  extra: Record<string, unknown> | null;
};

type MergeUserSqlRow = {
  id: string;
  merged_into_user_id: string | null;
  merged_into_user_id_raw: unknown;
  stored_null_keys: string[] | null;
};

type LineSqlRow = {
  id: string;
  user_id: string;
  type: string;
  amount: string;
  currency: string | null;
  reason: string;
  reward_kind: string | null;
  reference: string | null;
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
  created_at_utc: string | null;
  updated_at_utc: string | null;
  stored_absent_keys: string[] | null;
  stored_null_keys: string[] | null;
  extra: Record<string, unknown> | null;
};

function mapOrderRow(row: OrderSqlRow): PartnerReversalRow {
  const absent = new Set(row.stored_absent_keys ?? []);
  const nulls = new Set(row.stored_null_keys ?? []);
  const extra = row.extra ?? {};
  const out: PartnerReversalRow = {
    _id: row.id_kind === 'text' ? row.id : new Types.ObjectId(row.id),
  };

  for (const [k, v] of Object.entries(extra)) {
    if (k === '__raw') continue;
    out[k] = v;
  }

  if (!absent.has('conversion_id')) {
    out.conversion_id = Number(row.conversion_id);
  }
  if (!absent.has('source')) {
    if (row.source_kind === 'null' || nulls.has('source')) out.source = null;
    else if (row.source !== null) out.source = row.source;
  }
  if (!absent.has('provider_account')) {
    if (row.provider_account !== null) {
      out.provider_account = row.provider_account;
    } else if (nulls.has('provider_account')) {
      out.provider_account = null;
    }
  }
  if (!absent.has('provider_conversion_id')) {
    if (row.provider_conversion_id !== null) {
      out.provider_conversion_id = row.provider_conversion_id;
    } else if (nulls.has('provider_conversion_id')) {
      out.provider_conversion_id = null;
    }
  }
  if (!absent.has('offer_id')) {
    out.offer_id = Number(row.offer_id);
  }
  if (!absent.has('user_id')) {
    if (row.user_id !== null) out.user_id = new Types.ObjectId(row.user_id);
    else if (nulls.has('user_id')) out.user_id = null;
  }
  if (!absent.has('payout')) out.payout = Number(row.payout);
  if (!absent.has('sale_amount')) out.sale_amount = Number(row.sale_amount);
  if (!absent.has('currency')) out.currency = row.currency;
  if (!absent.has('conversion_status')) {
    out.conversion_status = row.conversion_status;
  }
  if (
    !absent.has('datetime_conversion') &&
    row.datetime_conversion_utc !== null
  ) {
    out.datetime_conversion = new Date(row.datetime_conversion_utc);
  }
  if (!absent.has('partner_status')) {
    if (row.partner_status !== null) out.partner_status = row.partner_status;
    else if (nulls.has('partner_status')) out.partner_status = null;
  }
  if (!absent.has('partner_approved_at')) {
    if (row.partner_approved_at_utc !== null) {
      out.partner_approved_at = new Date(row.partner_approved_at_utc);
    } else if (nulls.has('partner_approved_at')) {
      out.partner_approved_at = null;
    }
  }
  if (!absent.has('partner_paid_at')) {
    if (row.partner_paid_at_utc !== null) {
      out.partner_paid_at = new Date(row.partner_paid_at_utc);
    } else if (nulls.has('partner_paid_at')) {
      out.partner_paid_at = null;
    }
  }
  if (!absent.has('partner_reversal_open_at')) {
    if (row.partner_reversal_open_at_utc !== null) {
      out.partner_reversal_open_at = new Date(row.partner_reversal_open_at_utc);
    } else if (nulls.has('partner_reversal_open_at')) {
      out.partner_reversal_open_at = null;
    }
  }
  if (!absent.has('partner_reversal_count')) {
    if (row.partner_reversal_count !== null) {
      out.partner_reversal_count = row.partner_reversal_count;
    } else if (nulls.has('partner_reversal_count')) {
      out.partner_reversal_count = null;
    }
  }

  return out;
}

function mapFeeRow(row: FeeSqlRow): FeeSingleton {
  const extra = row.extra ?? {};
  const out: Record<string, unknown> = {
    _id: new Types.ObjectId(row.id),
  };
  for (const [k, v] of Object.entries(extra)) {
    if (k === '__raw' || k === '__absent_keys') continue;
    out[k] = v;
  }
  if (row.system_stored !== false) {
    if (row.system !== null) out.system = Number(row.system);
    else if (row.system_kind === 'null') out.system = null;
    else if (row.system_raw !== null) out.system = row.system_raw;
  }
  if (row.max_cap_stored !== false) {
    if (row.max_cap !== null) out.max_cap = Number(row.max_cap);
    else if (row.max_cap_kind === 'null') out.max_cap = null;
    else if (row.max_cap_raw !== null) out.max_cap = row.max_cap_raw;
  }
  if (row.withdraw_regions !== null)
    out.withdraw_regions = row.withdraw_regions;
  if (row.global_max_cap_mode !== null) {
    out.global_max_cap_mode = row.global_max_cap_mode;
  }
  return out as FeeSingleton;
}

function mapLineRow(row: LineSqlRow): PartnerReversalRow {
  const absent = new Set(row.stored_absent_keys ?? []);
  const nulls = new Set(row.stored_null_keys ?? []);
  const extra = row.extra ?? {};
  const out: PartnerReversalRow = {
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

  for (const [k, v] of Object.entries(extra)) {
    if (k === '__raw' || k === '__v') continue;
    out[k] = v;
  }
  if ('__v' in extra) {
    out.__v = extra.__v;
  } else if (!absent.has('__v')) {
    out.__v = 0;
  }

  if (!absent.has('currency')) {
    if (row.currency !== null) out.currency = row.currency;
    else if (nulls.has('currency')) out.currency = null;
  }
  if (!absent.has('reward_kind')) {
    if (row.reward_kind !== null) out.reward_kind = row.reward_kind;
    else if (nulls.has('reward_kind')) out.reward_kind = null;
  }
  if (!absent.has('reference')) {
    if (row.reference !== null) out.reference = row.reference;
    else if (nulls.has('reference')) out.reference = null;
  }
  if (row.partner_reversal_kind !== null) {
    const pr: Record<string, unknown> = {
      kind: row.partner_reversal_kind,
      conversion_object_id: new Types.ObjectId(
        row.partner_reversal_conversion_object_id!,
      ),
      conversion_id: row.partner_reversal_conversion_id,
      source: row.partner_reversal_source,
      episode: row.partner_reversal_episode,
      partner_status: row.partner_reversal_partner_status,
      brand: row.partner_reversal_brand,
    };
    if (row.partner_reversal_reason_type !== null) {
      pr.reason_type = row.partner_reversal_reason_type;
    }
    if (row.partner_reversal_subject !== null) {
      pr.subject = row.partner_reversal_subject;
    }
    if (row.partner_reversal_bonus_conversion_object_id !== null) {
      pr.bonus_conversion_object_id = new Types.ObjectId(
        row.partner_reversal_bonus_conversion_object_id,
      );
    }
    if (row.partner_reversal_final !== null) {
      pr.final = row.partner_reversal_final;
    }
    out.partner_reversal = pr;
  }
  if (!absent.has('createdAt') && row.created_at_utc !== null) {
    out.createdAt = new Date(row.created_at_utc);
  }
  if (!absent.has('updatedAt') && row.updated_at_utc !== null) {
    out.updatedAt = new Date(row.updated_at_utc);
  }
  return out;
}

type NormalizedLineInsert = {
  type: 'credit' | 'debit';
  amount: number;
  currency: 'THB' | 'USD';
  reason: string;
  admin_id: string;
  admin_name: string;
  idempotency_key: string;
  idempotency_effect_hash: string;
  partner_reversal: {
    kind: 'take_back' | 'restore';
    conversion_object_id: string;
    conversion_id: string;
    source: string;
    episode: number;
    partner_status: string;
    reason_type: string | null;
    brand: string;
    subject: string | null;
    bonus_conversion_object_id: string | null;
    final: boolean | null;
  } | null;
  extra: Record<string, unknown>;
};

const KNOWN_LINE_KEYS = new Set([
  '_id',
  'user_id',
  'type',
  'amount',
  'currency',
  'reason',
  'partner_reversal',
  'admin_id',
  'admin_name',
  'idempotency_key',
  'idempotency_effect_hash',
]);

function validateAndNormalizeLineDoc(
  doc: PartnerReversalRow,
): NormalizedLineInsert {
  if (doc.type !== 'credit' && doc.type !== 'debit') {
    throw new WalletAdjustmentValidationError(
      'WalletAdjustment.type must be credit or debit',
    );
  }
  if (
    typeof doc.amount !== 'number' ||
    !Number.isFinite(doc.amount) ||
    doc.amount < 0.000001 ||
    doc.amount > 100_000_000
  ) {
    throw new WalletAdjustmentValidationError(
      'WalletAdjustment.amount must be between 0.000001 and 100000000',
    );
  }
  const rawCurrency =
    doc.currency === undefined
      ? 'USD'
      : typeof doc.currency === 'string'
        ? doc.currency.trim().toUpperCase()
        : '';
  if (rawCurrency !== 'THB' && rawCurrency !== 'USD') {
    throw new WalletAdjustmentValidationError(
      'WalletAdjustment.currency must be THB or USD',
    );
  }
  if (typeof doc.reason !== 'string') {
    throw new WalletAdjustmentValidationError(
      'WalletAdjustment.reason is required',
    );
  }
  const reason = doc.reason.trim();
  if (!reason || reason.length > 500) {
    throw new WalletAdjustmentValidationError(
      'WalletAdjustment.reason is required (<= 500 chars)',
    );
  }
  if (typeof doc.admin_id !== 'string' || doc.admin_id.length === 0) {
    throw new WalletAdjustmentValidationError(
      'WalletAdjustment.admin_id is required',
    );
  }
  if (typeof doc.admin_name !== 'string' || doc.admin_name.length === 0) {
    throw new WalletAdjustmentValidationError(
      'WalletAdjustment.admin_name is required',
    );
  }
  if (typeof doc.idempotency_key !== 'string') {
    throw new WalletAdjustmentValidationError(
      'WalletAdjustment.idempotency_key is required',
    );
  }
  const idempotency_key = doc.idempotency_key.trim();
  if (!idempotency_key || idempotency_key.length > 128) {
    throw new WalletAdjustmentValidationError(
      'WalletAdjustment.idempotency_key is required (<= 128 chars)',
    );
  }
  if (typeof doc.idempotency_effect_hash !== 'string') {
    throw new WalletAdjustmentValidationError(
      'WalletAdjustment.idempotency_effect_hash is required',
    );
  }
  const idempotency_effect_hash = doc.idempotency_effect_hash
    .trim()
    .toLowerCase();
  if (!idempotency_effect_hash || idempotency_effect_hash.length > 64) {
    throw new WalletAdjustmentValidationError(
      'WalletAdjustment.idempotency_effect_hash is required (<= 64 chars)',
    );
  }

  let prNormalized: NormalizedLineInsert['partner_reversal'] = null;
  if (doc.partner_reversal !== undefined) {
    const pr = doc.partner_reversal as Record<string, unknown> | null;
    if (!pr || typeof pr !== 'object') {
      throw new WalletAdjustmentValidationError(
        'WalletAdjustment.partner_reversal must be an object',
      );
    }
    if (pr.kind !== 'take_back' && pr.kind !== 'restore') {
      throw new WalletAdjustmentValidationError(
        'partner_reversal.kind invalid',
      );
    }
    const convObjHex = asObjectIdHex(pr.conversion_object_id);
    if (!convObjHex) {
      throw new WalletAdjustmentValidationError(
        'partner_reversal.conversion_object_id must be ObjectId',
      );
    }
    if (typeof pr.conversion_id !== 'string') {
      throw new WalletAdjustmentValidationError(
        'partner_reversal.conversion_id required',
      );
    }
    const convId = pr.conversion_id.trim();
    if (!convId || convId.length > 64) {
      throw new WalletAdjustmentValidationError(
        'partner_reversal.conversion_id invalid',
      );
    }
    if (typeof pr.source !== 'string') {
      throw new WalletAdjustmentValidationError(
        'partner_reversal.source required',
      );
    }
    const source = pr.source.trim().toLowerCase();
    if (!source || source.length > 32) {
      throw new WalletAdjustmentValidationError(
        'partner_reversal.source invalid',
      );
    }
    if (
      typeof pr.episode !== 'number' ||
      !Number.isFinite(pr.episode) ||
      pr.episode < 1
    ) {
      throw new WalletAdjustmentValidationError(
        'partner_reversal.episode must be >= 1',
      );
    }
    if (typeof pr.partner_status !== 'string') {
      throw new WalletAdjustmentValidationError(
        'partner_reversal.partner_status required',
      );
    }
    const partnerStatus = pr.partner_status.trim().toLowerCase();
    if (!partnerStatus || partnerStatus.length > 32) {
      throw new WalletAdjustmentValidationError(
        'partner_reversal.partner_status invalid',
      );
    }
    let reasonType: string | null = null;
    if (pr.reason_type !== undefined) {
      if (
        typeof pr.reason_type !== 'string' ||
        !(CONVERSION_REJECTION_REASON_TYPES as readonly string[]).includes(
          pr.reason_type,
        )
      ) {
        throw new WalletAdjustmentValidationError(
          'partner_reversal.reason_type invalid',
        );
      }
      reasonType = pr.reason_type;
    }
    if (typeof pr.brand !== 'string') {
      throw new WalletAdjustmentValidationError(
        'partner_reversal.brand required',
      );
    }
    const brand = pr.brand.trim();
    if (!brand || brand.length > 200) {
      throw new WalletAdjustmentValidationError(
        'partner_reversal.brand invalid',
      );
    }
    let subject: string | null = null;
    if (pr.subject !== undefined) {
      if (pr.subject !== 'referral_bonus') {
        throw new WalletAdjustmentValidationError(
          'partner_reversal.subject invalid',
        );
      }
      subject = pr.subject;
    }
    let bonusConvObjHex: string | null = null;
    if (pr.bonus_conversion_object_id !== undefined) {
      bonusConvObjHex = asObjectIdHex(pr.bonus_conversion_object_id);
      if (!bonusConvObjHex) {
        throw new WalletAdjustmentValidationError(
          'partner_reversal.bonus_conversion_object_id invalid',
        );
      }
    }
    let finalFlag: boolean | null = null;
    if (pr.final !== undefined) {
      if (typeof pr.final !== 'boolean') {
        throw new WalletAdjustmentValidationError(
          'partner_reversal.final must be boolean',
        );
      }
      finalFlag = pr.final;
    }

    prNormalized = {
      kind: pr.kind,
      conversion_object_id: convObjHex,
      conversion_id: convId,
      source,
      episode: pr.episode,
      partner_status: partnerStatus,
      reason_type: reasonType,
      brand,
      subject,
      bonus_conversion_object_id: bonusConvObjHex,
      final: finalFlag,
    };
  }

  const extra: Record<string, unknown> = { __v: 0 };
  for (const [k, v] of Object.entries(doc)) {
    if (!KNOWN_LINE_KEYS.has(k) && v !== undefined) {
      extra[k] = v;
    }
  }

  return {
    type: doc.type,
    amount: doc.amount,
    currency: rawCurrency,
    reason,
    admin_id: doc.admin_id,
    admin_name: doc.admin_name,
    idempotency_key,
    idempotency_effect_hash,
    partner_reversal: prNormalized,
    extra,
  };
}

/** PostgreSQL adapter for {@link PartnerReversalPort} via direct `pg` SQL. */
@Injectable()
export class PostgresPartnerReversalAdapter extends PartnerReversalPort {
  private readonly db: PgQueryExecutor;
  private readonly conversionsTable: PgRawSql;
  private readonly offersTable: PgRawSql;
  private readonly feeRatesTable: PgRawSql;
  private readonly usersTable: PgRawSql;
  private readonly walletAdjustmentsTable: PgRawSql;
  private readonly hasWalletAdjustments: boolean;
  private readonly hasFeeRates: boolean;
  private readonly hasUsers: boolean;

  constructor(
    connection: PgConnection,
    @Optional() options: PostgresPartnerReversalOptions = {},
    @Optional() private readonly hooks?: PostgresPartnerReversalHooks,
  ) {
    super();
    this.db = toPgExecutor(connection);
    const schema = options.schemaName;
    this.conversionsTable = pgTable('conversions', schema);
    this.offersTable = pgTable('offers', schema);
    this.feeRatesTable = pgTable('fee_rates', schema);
    this.usersTable = pgTable('users', schema);
    this.walletAdjustmentsTable = pgTable('wallet_adjustments', schema);
    this.hasWalletAdjustments = options.hasWalletAdjustments ?? true;
    this.hasFeeRates = options.hasFeeRates ?? true;
    this.hasUsers = options.hasUsers ?? true;
  }

  private exec(tx: TransactionToken | null): PgQueryExecutor {
    return tx ? executorForTx(tx) : this.db;
  }

  async findOrderRow(
    tx: TransactionToken | null,
    conversion: PartnerReversalRow,
  ): Promise<PartnerReversalRow | null> {
    const db = this.exec(tx);
    const filter = storedRowFilter(conversion);
    const clauses: PgSqlFragment[] = [];

    if ('conversion_id' in filter) {
      if (typeof filter.conversion_id === 'number') {
        clauses.push(
          pgSql`conversion_id = ${filter.conversion_id} AND NOT ('conversion_id' = ANY(COALESCE(stored_absent_keys, '{}'::text[])))`,
        );
      } else {
        clauses.push(pgSql`FALSE`);
      }
    } else {
      for (const [k, v] of Object.entries(filter)) {
        if (k === 'source' && typeof v === 'string') {
          clauses.push(pgSql`source = ${v}`);
        } else if (k === 'provider_account' && typeof v === 'string') {
          clauses.push(pgSql`provider_account = ${v}`);
        } else if (k === 'provider_conversion_id' && typeof v === 'string') {
          clauses.push(pgSql`provider_conversion_id = ${v}`);
        } else {
          clauses.push(pgSql`FALSE`);
        }
      }
    }

    const where = clauses.length > 0 ? pgJoin(clauses, ' AND ') : pgSql`FALSE`;
    const row = await db.queryOne<OrderSqlRow>(
      pgSql`SELECT
              id, id_kind, conversion_id::text, source, source_kind,
              provider_account, provider_conversion_id, offer_id::text,
              user_id, payout::text, sale_amount::text, currency, conversion_status,
              to_char(datetime_conversion AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS datetime_conversion_utc,
              partner_status,
              to_char(partner_approved_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS partner_approved_at_utc,
              to_char(partner_paid_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS partner_paid_at_utc,
              to_char(partner_reversal_open_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS partner_reversal_open_at_utc,
              partner_reversal_count,
              stored_absent_keys, stored_null_keys, extra
            FROM ${this.conversionsTable}
            WHERE ${where}
            ORDER BY seq ASC NULLS LAST, id COLLATE "C" ASC
            LIMIT 1`,
    );
    return row ? mapOrderRow(row) : null;
  }

  async openMarker(
    tx: TransactionToken | null,
    rowId: unknown,
    episode: number,
    openAt: Date,
  ): Promise<MarkerWriteOutcome> {
    const db = this.exec(tx);
    const idHex = asObjectIdHex(rowId);
    if (!idHex) return 'unchanged';

    const countCondition =
      episode === 1
        ? pgSql`partner_reversal_count IS NULL AND NOT ('partner_reversal_count' = ANY(COALESCE(stored_null_keys, '{}'::text[])))`
        : pgSql`partner_reversal_count = ${episode - 1}`;

    // Mongoose `timestamps: true` sets `updatedAt` on every `updateOne`.
    const nowIso = new Date().toISOString();
    const rowCount = await db.execute(
      pgSql`UPDATE ${this.conversionsTable}
            SET partner_reversal_open_at = ${openAt.toISOString()}::timestamptz,
                partner_reversal_count = ${episode},
                updated_at = ${nowIso}::timestamptz,
                updated_at_kind = NULL,
                updated_at_raw = NULL,
                stored_absent_keys = array_remove(
                  array_remove(
                    array_remove(COALESCE(stored_absent_keys, '{}'::text[]), 'partner_reversal_open_at'),
                    'partner_reversal_count'
                  ),
                  'updatedAt'
                ),
                stored_null_keys = array_remove(
                  array_remove(
                    array_remove(COALESCE(stored_null_keys, '{}'::text[]), 'partner_reversal_open_at'),
                    'partner_reversal_count'
                  ),
                  'updatedAt'
                )
            WHERE ${rowIdMatch(rowId, idHex)}
              AND partner_reversal_open_at IS NULL
              AND NOT ('partner_reversal_open_at' = ANY(COALESCE(stored_null_keys, '{}'::text[])))
              AND ${countCondition}`,
    );
    return rowCount > 0 ? 'changed' : 'unchanged';
  }

  async closeMarker(
    tx: TransactionToken | null,
    rowId: unknown,
    episode: number,
  ): Promise<MarkerWriteOutcome> {
    const db = this.exec(tx);
    const idHex = asObjectIdHex(rowId);
    if (!idHex) return 'unchanged';

    // Mongo's `{ $exists: true }` also matches an open time stored as null;
    // `$unset` then removes it. Mongoose `timestamps: true` sets `updatedAt`.
    const nowIso = new Date().toISOString();
    const rowCount = await db.execute(
      pgSql`UPDATE ${this.conversionsTable}
            SET partner_reversal_open_at = NULL,
                updated_at = ${nowIso}::timestamptz,
                updated_at_kind = NULL,
                updated_at_raw = NULL,
                stored_absent_keys = CASE
                  WHEN 'partner_reversal_open_at' = ANY(COALESCE(stored_absent_keys, '{}'::text[]))
                    THEN array_remove(stored_absent_keys, 'updatedAt')
                  ELSE array_append(
                    array_remove(COALESCE(stored_absent_keys, '{}'::text[]), 'updatedAt'),
                    'partner_reversal_open_at'
                  )
                END,
                stored_null_keys = array_remove(
                  array_remove(COALESCE(stored_null_keys, '{}'::text[]), 'partner_reversal_open_at'),
                  'updatedAt'
                )
            WHERE ${rowIdMatch(rowId, idHex)}
              AND (
                partner_reversal_open_at IS NOT NULL
                OR 'partner_reversal_open_at' = ANY(COALESCE(stored_null_keys, '{}'::text[]))
              )
              AND partner_reversal_count = ${episode}`,
    );
    return rowCount > 0 ? 'changed' : 'unchanged';
  }

  async readFeeSingleton(tx: TransactionToken | null): Promise<FeeSingleton> {
    const db = this.exec(tx);
    if (!this.hasFeeRates) return null;
    const row = await db.queryOne<FeeSqlRow>(
      pgSql`SELECT
              id, system::text, system_stored, system_kind, system_raw,
              max_cap::text, max_cap_stored, max_cap_kind, max_cap_raw,
              withdraw_regions, global_max_cap_mode, extra
            FROM ${this.feeRatesTable}
            ORDER BY row_id ASC
            LIMIT 1`,
    );
    return row ? mapFeeRow(row) : null;
  }

  async readOfferMaxCaps(
    tx: TransactionToken | null,
    identities: readonly ConversionCapIdentity[],
  ): Promise<OfferMaxCapIndex> {
    const db = this.exec(tx);
    const reader: OfferMaxCapReader = {
      find: (filter) => ({
        lean: async () => {
          const offerIds = (filter.offer_id as { $in?: unknown[] } | undefined)
            ?.$in;
          const numericIds = Array.isArray(offerIds)
            ? offerIds.filter((v): v is number => typeof v === 'number')
            : [];
          if (numericIds.length === 0) return [];
          const rows = await db.query<OfferSqlRow>(
            pgSql`SELECT
                    id, offer_id::text, source, max_cap::text,
                    upsize_max_cap::text, upsize_start_date, upsize_end_date,
                    upsize_start_time, upsize_end_time,
                    stored_null_keys, extra
                  FROM ${this.offersTable}
                  WHERE offer_id = ANY(${numericIds}::bigint[])
                    AND (extra IS NULL OR extra->>'__offer_id_kind' IS NULL)
                    AND (extra IS NULL OR NOT COALESCE((extra->'__absent_keys') ? 'offer_id', FALSE))
                  ORDER BY seq ASC NULLS LAST, id COLLATE "C" ASC`,
          );
          return rows.map((r) => {
            const extra = r.extra ?? {};
            const nulls = new Set(r.stored_null_keys ?? []);
            const obj: Record<string, unknown> = {
              _id: new Types.ObjectId(r.id),
            };
            if (r.offer_id !== null) obj.offer_id = Number(r.offer_id);
            if (r.source !== null) obj.source = r.source;
            else if (nulls.has('source')) obj.source = null;
            if (r.max_cap !== null) obj.max_cap = Number(r.max_cap);
            else if (nulls.has('max_cap')) obj.max_cap = null;
            const upsizeNum = (col: string | null, name: string) => {
              if (col !== null) obj[name] = Number(col);
              else if (nulls.has(name)) obj[name] = null;
            };
            upsizeNum(r.upsize_max_cap, 'upsize_max_cap');
            for (const f of UPSIZE_MAX_CAP_FIELDS) {
              if (f === 'upsize_max_cap') continue;
              const colVal = (r as Record<string, unknown>)[f];
              if (colVal !== null && colVal !== undefined) obj[f] = colVal;
              else if (nulls.has(f)) obj[f] = null;
            }
            if (extra.__absent_keys && Array.isArray(extra.__absent_keys)) {
              for (const k of extra.__absent_keys) delete obj[String(k)];
            }
            return obj;
          });
        },
      }),
    };
    return loadOfferMaxCapIndex(reader, identities);
  }

  mergeLinkLoader(
    tx: TransactionToken | null,
  ): MergeLinkLoader<MergeLinkRow> | null {
    if (tx) executorForTx(tx);
    if (!this.hasUsers) return null;

    return async (id: Types.ObjectId): Promise<MergeLinkRow | null> => {
      const db = this.exec(tx);
      const idHex = asObjectIdHex(id);
      if (!idHex) return null;
      const row = await db.queryOne<MergeUserSqlRow>(
        pgSql`SELECT id, merged_into_user_id, merged_into_user_id_raw, stored_null_keys
              FROM ${this.usersTable}
              WHERE id = ${idHex}
              LIMIT 1`,
      );
      if (!row) return null;
      const out: MergeLinkRow = { _id: new Types.ObjectId(row.id) };
      if (row.merged_into_user_id !== null) {
        out.merged_into_user_id = new Types.ObjectId(row.merged_into_user_id);
      } else if (row.merged_into_user_id_raw !== null) {
        out.merged_into_user_id = row.merged_into_user_id_raw;
      } else if ((row.stored_null_keys ?? []).includes('merged_into_user_id')) {
        out.merged_into_user_id = null;
      }
      return out;
    };
  }

  async findLine(
    tx: TransactionToken | null,
    ownerIds: readonly Types.ObjectId[],
    key: string,
  ): Promise<PartnerReversalRow | null> {
    const db = this.exec(tx);
    if (!this.hasWalletAdjustments) {
      throw new Error(PARTNER_REVERSAL_LINE_STORE_MISSING);
    }
    const ownerHexes = ownerIds.map((id) => id.toHexString());
    if (ownerHexes.length === 0) return null;

    const row = await db.queryOne<LineSqlRow>(
      pgSql`SELECT
              id, user_id, type, amount::text, currency, reason,
              reward_kind, reference,
              partner_reversal_kind, partner_reversal_conversion_object_id,
              partner_reversal_conversion_id, partner_reversal_source,
              partner_reversal_episode, partner_reversal_partner_status,
              partner_reversal_reason_type, partner_reversal_brand,
              partner_reversal_subject, partner_reversal_bonus_conversion_object_id,
              partner_reversal_final,
              admin_id, admin_name, idempotency_key, idempotency_effect_hash,
              to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at_utc,
              to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at_utc,
              stored_absent_keys, stored_null_keys, extra
            FROM ${this.walletAdjustmentsTable}
            WHERE user_id = ANY(${ownerHexes}::text[])
              AND idempotency_key = ${key}
            LIMIT 1`,
    );
    return row ? mapLineRow(row) : null;
  }

  async createLineOnce(
    tx: TransactionToken | null,
    userId: Types.ObjectId,
    key: string,
    doc: PartnerReversalRow,
  ): Promise<LineWriteOutcome> {
    const db = this.exec(tx);
    if (!this.hasWalletAdjustments) {
      throw new Error(PARTNER_REVERSAL_LINE_STORE_MISSING);
    }
    if (!isLineOf(doc, userId, key)) {
      throw new Error(PARTNER_REVERSAL_LINE_IDENTITY_MISMATCH);
    }

    const userHex = userId.toHexString();
    const existing = await db.queryOne<{ id: string }>(
      pgSql`SELECT id
            FROM ${this.walletAdjustmentsTable}
            WHERE user_id = ${userHex}
              AND idempotency_key = ${key}
            LIMIT 1`,
    );
    if (existing) return 'existed';

    const norm = validateAndNormalizeLineDoc(doc);
    await this.hooks?.onBeforeLineInsert?.(db, tx);

    const newId = new Types.ObjectId().toHexString();
    const nowIso = new Date().toISOString();
    const pr = norm.partner_reversal;

    try {
      await db.execute(
        pgSql`INSERT INTO ${this.walletAdjustmentsTable} (
                id, user_id, type, amount, currency, reason,
                partner_reversal_kind, partner_reversal_conversion_object_id,
                partner_reversal_conversion_id, partner_reversal_source,
                partner_reversal_episode, partner_reversal_partner_status,
                partner_reversal_reason_type, partner_reversal_brand,
                partner_reversal_subject, partner_reversal_bonus_conversion_object_id,
                partner_reversal_final,
                admin_id, admin_name, idempotency_key, idempotency_effect_hash,
                created_at, updated_at, extra
              ) VALUES (
                ${newId}, ${userHex}, ${norm.type}, ${String(norm.amount)}::numeric,
                ${norm.currency}, ${norm.reason},
                ${pr?.kind ?? null}, ${pr?.conversion_object_id ?? null},
                ${pr?.conversion_id ?? null}, ${pr?.source ?? null},
                ${pr?.episode ?? null}, ${pr?.partner_status ?? null},
                ${pr?.reason_type ?? null}, ${pr?.brand ?? null},
                ${pr?.subject ?? null}, ${pr?.bonus_conversion_object_id ?? null},
                ${pr?.final ?? null},
                ${norm.admin_id}, ${norm.admin_name},
                ${norm.idempotency_key}, ${norm.idempotency_effect_hash},
                ${nowIso}::timestamptz, ${nowIso}::timestamptz,
                ${JSON.stringify(norm.extra)}::jsonb
              )`,
      );
      return 'created';
    } catch (error) {
      if (isUniqueViolation(error)) {
        if (tx) throw duplicateInTx(tx, error);
        return 'existed';
      }
      throw error;
    }
  }
}
