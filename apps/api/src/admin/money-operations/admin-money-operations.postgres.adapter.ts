import { randomBytes } from 'node:crypto';

import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { ORDER_NUMBER_KEY_FIELDS } from 'src/admin/rewards/compensation-order';
import { escapeRegexLiteral } from 'src/common/escape-regex';
import { assertSchemaName } from 'src/data-access/postgres/apply-migration';
import {
  DirectPgTransactionAdapter,
  isPgUniqueViolation,
  pgJoin,
  pgRaw,
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgPoolConnection,
  type PgPoolExecutor,
  type PgQueryExecutor,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import { classifyCohortHealth } from 'src/involve/involve-pending-audit.util';
import type {
  QuarantineEvidenceLookups,
  QuarantineLink,
} from 'src/involve/quarantine-evidence';
import {
  claimantPhoneVariants,
  MYCASHBACK_OBJECT_ID,
  type MyCashbackObservation,
} from 'src/user/mycashback-adjudication-observations';
import { assertMyCashbackLinkSubject } from 'src/user/mycashback-link-subject';
import {
  indexSettledMyCashbackWithdraws,
  SETTLED_WITHDRAW_STATUSES,
  type SettledMyCashbackWithdrawRow,
} from 'src/user/mycashback-withdraw-history';
import { cutMoney2 } from 'src/withdraw/cut-money';

import {
  fromUtcIso,
  requireObjectIdHex,
  resolvePgExecutor,
  toIsoParam,
  utcCol,
} from '../admin-b2-pg.helpers';
import {
  AdminMoneyOperationsPort,
  type MoneyOperationClaimRow,
  type MoneyOperationConversionRow,
  type MoneyOperationOutcome,
  type MoneyOperationPage,
  type MoneyOperationPreviewRow,
  type MoneyOperationRunRow,
  type NewMoneyOperationPreview,
  type NewMoneyOperationRun,
} from './admin-money-operations.port';

const QUARANTINED = 'quarantined';
const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;
const DECIMAL_INTEGER = /^-?\d+$/;
const ISO_TS_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

function newHexId(): string {
  return randomBytes(12).toString('hex');
}

function reviveDates<T>(value: T): T {
  if (typeof value === 'string' && ISO_TS_RE.test(value)) {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => reviveDates(item)) as unknown as T;
  }
  if (value !== null && typeof value === 'object' && !(value instanceof Date)) {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [
        k,
        reviveDates(v),
      ]),
    ) as T;
  }
  return value;
}

function castNumberConversionId(conversionId: string): number {
  const trimmed = conversionId.trim();
  if (!DECIMAL_INTEGER.test(trimmed)) {
    const err = new Error(
      `Cast to Number failed for value "${conversionId}" at path "conversion_id"`,
    );
    err.name = 'CastError';
    throw err;
  }
  const num = Number(trimmed);
  if (!Number.isSafeInteger(num)) {
    const err = new Error(
      `Cast to Number failed for value "${conversionId}" at path "conversion_id"`,
    );
    err.name = 'CastError';
    throw err;
  }
  return num;
}

function asNumOrRaw(numVal: unknown, rawVal: unknown): unknown {
  if (rawVal !== null && rawVal !== undefined) return rawVal;
  if (numVal !== null && numVal !== undefined) return Number(numVal);
  return undefined;
}

function mapRunRow(row: Record<string, unknown>): MoneyOperationRunRow {
  const out: Record<string, unknown> = {
    _id: String(row.id),
    idempotency_key: row.idempotency_key,
    operation: row.operation,
    lock_key: row.lock_key,
    status: row.status,
    actor_id: row.actor_id,
    actor_label: row.actor_label,
    reason: row.reason,
    params_key: row.params_key,
    preview_token: row.preview_token,
    started_at: fromUtcIso(row.started_at),
  };
  if (row.before !== null && row.before !== undefined) {
    out.before = reviveDates(row.before);
  }
  if (row.after !== null && row.after !== undefined) {
    out.after = reviveDates(row.after);
  }
  if (row.result !== null && row.result !== undefined) {
    out.result = reviveDates(row.result);
  }
  if (row.progress !== null && row.progress !== undefined) {
    out.progress = reviveDates(row.progress);
  }
  if (row.error !== null && row.error !== undefined) {
    out.error = row.error;
  }
  if (row.late_outcome !== null && row.late_outcome !== undefined) {
    out.late_outcome = reviveDates(row.late_outcome);
  }
  const finishedAt = fromUtcIso(row.finished_at);
  if (finishedAt !== undefined) out.finished_at = finishedAt;
  return out as unknown as MoneyOperationRunRow;
}

function mapPreviewRow(row: Record<string, unknown>): MoneyOperationPreviewRow {
  return {
    _id: String(row.id),
    token: row.token,
    kind: row.kind,
    actor_id: row.actor_id,
    params_key: row.params_key,
    state_hash: row.state_hash,
    summary: reviveDates(row.summary),
    expires_at: fromUtcIso(row.expires_at),
  } as unknown as MoneyOperationPreviewRow;
}

function assignConversionField(
  out: Record<string, unknown>,
  key: string,
  value: unknown,
  storedNulls: ReadonlySet<string>,
  storedAbsents: ReadonlySet<string>,
): void {
  if (storedAbsents.has(key)) return;
  if (value !== null && value !== undefined) {
    out[key] = value;
  } else if (storedNulls.has(key)) {
    out[key] = null;
  }
}

function decodeConversionUserId(
  row: Record<string, unknown>,
  storedNulls: ReadonlySet<string>,
  storedAbsents: ReadonlySet<string>,
): unknown {
  if (row.user_id_kind === 'absent' || storedAbsents.has('user_id')) {
    return undefined;
  }
  if (row.user_id_kind === 'null' || storedNulls.has('user_id')) {
    return null;
  }
  if (row.user_id_kind === 'string') {
    return row.user_id_raw !== null && row.user_id_raw !== undefined
      ? row.user_id_raw
      : row.user_id;
  }
  return row.user_id ?? undefined;
}

function mapHeldConversionRow(
  row: Record<string, unknown>,
): MoneyOperationConversionRow {
  const storedNulls = new Set((row.stored_null_keys as string[] | null) ?? []);
  const storedAbsents = new Set(
    (row.stored_absent_keys as string[] | null) ?? [],
  );
  const out: Record<string, unknown> = {
    _id: String(row.id),
  };
  const assign = (k: string, v: unknown) =>
    assignConversionField(out, k, v, storedNulls, storedAbsents);

  assign('conversion_id', asNumOrRaw(row.conversion_id, row.conversion_id_raw));
  assign('offer_id', asNumOrRaw(row.offer_id, row.offer_id_raw));
  assign('offer_name', row.offer_name);
  const userIdVal = decodeConversionUserId(row, storedNulls, storedAbsents);
  if (userIdVal !== undefined) out.user_id = userIdVal;
  assign('aff_sub1', row.aff_sub1);
  assign('payout', asNumOrRaw(row.payout, row.payout_raw));
  assign('conversion_status', row.conversion_status);
  assign('sale_amount', asNumOrRaw(row.sale_amount, row.sale_amount_raw));
  assign('currency', row.currency);
  assign('market', row.market);
  assign('flag_reason', row.flag_reason);
  assign('ingest_fx_pending', row.ingest_fx_pending);
  assign('createdAt', fromUtcIso(row.created_at) ?? null);
  assign('datetime_conversion', fromUtcIso(row.datetime_conversion) ?? null);
  assign(
    'hold_release',
    row.hold_release !== null ? reviveDates(row.hold_release) : null,
  );
  assign(
    'hold_keep',
    row.hold_keep !== null ? reviveDates(row.hold_keep) : null,
  );
  assign('raw', row.raw !== null ? reviveDates(row.raw) : null);
  assign('merchant_id', asNumOrRaw(row.merchant_id, row.merchant_id_raw));
  assign('source', row.source_kind === 'null' ? null : row.source);
  return out;
}

function mapUnclaimedConversionRow(
  row: Record<string, unknown>,
): MoneyOperationConversionRow {
  const storedNulls = new Set((row.stored_null_keys as string[] | null) ?? []);
  const storedAbsents = new Set(
    (row.stored_absent_keys as string[] | null) ?? [],
  );
  const out: Record<string, unknown> = {
    _id: String(row.id),
  };
  const assign = (k: string, v: unknown) =>
    assignConversionField(out, k, v, storedNulls, storedAbsents);

  assign('conversion_id', asNumOrRaw(row.conversion_id, row.conversion_id_raw));
  assign('source', row.source_kind === 'null' ? null : row.source);
  assign('offer_id', asNumOrRaw(row.offer_id, row.offer_id_raw));
  assign('offer_name', row.offer_name);
  assign('market', row.market);
  assign('payout', asNumOrRaw(row.payout, row.payout_raw));
  assign('sale_amount', asNumOrRaw(row.sale_amount, row.sale_amount_raw));
  assign('currency', row.currency);
  assign('datetime_conversion', fromUtcIso(row.datetime_conversion) ?? null);
  assign('ingest_fx_pending', row.ingest_fx_pending);
  assign('createdAt', fromUtcIso(row.created_at) ?? null);
  const rawObj = row.raw as Record<string, unknown> | null;
  if (rawObj && rawObj.original_conversion_status !== undefined) {
    out.raw = {
      original_conversion_status: rawObj.original_conversion_status,
    };
  }
  for (const key of ORDER_NUMBER_KEY_FIELDS) {
    if (key === 'conversion_id') {
      continue;
    } else if (key === 'merchant_id') {
      assign(key, asNumOrRaw(row.merchant_id, row.merchant_id_raw));
    } else {
      assign(key, row[key]);
    }
  }
  return out;
}

function mapOrderKeyRow(
  row: Record<string, unknown>,
): MoneyOperationConversionRow {
  const storedNulls = new Set((row.stored_null_keys as string[] | null) ?? []);
  const storedAbsents = new Set(
    (row.stored_absent_keys as string[] | null) ?? [],
  );
  const out: Record<string, unknown> = {
    _id: String(row.id),
  };
  for (const key of ORDER_NUMBER_KEY_FIELDS) {
    if (key === 'conversion_id') {
      assignConversionField(
        out,
        key,
        asNumOrRaw(row.conversion_id, row.conversion_id_raw),
        storedNulls,
        storedAbsents,
      );
    } else if (key === 'merchant_id') {
      assignConversionField(
        out,
        key,
        asNumOrRaw(row.merchant_id, row.merchant_id_raw),
        storedNulls,
        storedAbsents,
      );
    } else {
      assignConversionField(out, key, row[key], storedNulls, storedAbsents);
    }
  }
  return out;
}

function mapFullConversionRow(
  row: Record<string, unknown>,
): MoneyOperationConversionRow {
  const out = mapHeldConversionRow(row);
  const storedNulls = new Set((row.stored_null_keys as string[] | null) ?? []);
  const storedAbsents = new Set(
    (row.stored_absent_keys as string[] | null) ?? [],
  );
  const assign = (k: string, v: unknown) =>
    assignConversionField(out, k, v, storedNulls, storedAbsents);

  assign('provider_conversion_id', row.provider_conversion_id);
  assign('provider_account', row.provider_account);
  assign(
    'catalog_offer_id',
    row.catalog_offer_id !== null ? Number(row.catalog_offer_id) : null,
  );
  assign('catalog_offer_source', row.catalog_offer_source);
  assign(
    'catalog_max_cap',
    row.catalog_max_cap !== null ? Number(row.catalog_max_cap) : null,
  );
  assign('catalog_currency', row.catalog_currency);
  assign(
    'catalog_policy_version',
    row.catalog_policy_version !== null
      ? Number(row.catalog_policy_version)
      : null,
  );
  assign('network_account', row.network_account);
  assign('aff_sub2', row.aff_sub2);
  assign('aff_sub3', row.aff_sub3);
  assign('aff_sub4', row.aff_sub4);
  assign('aff_sub5', row.aff_sub5);
  assign('tap_id', row.tap_id);
  assign('tap_occurred_at', fromUtcIso(row.tap_occurred_at) ?? null);
  assign('tap_partner', row.tap_partner);
  assign('tap_flow', row.tap_flow);
  assign('tap_client_platform', row.tap_client_platform);
  assign('tap_client_version', row.tap_client_version);
  assign('merged_from_user_id', row.merged_from_user_id);
  assign('attribution_source', row.attribution_source);
  assign('activation_event_id', row.activation_event_id);
  assign('adv_sub1', row.adv_sub1);
  assign('adv_sub2', row.adv_sub2);
  assign('adv_sub3', row.adv_sub3);
  assign('adv_sub4', row.adv_sub4);
  assign('adv_sub5', row.adv_sub5);
  assign('order_number_keys', row.order_number_keys);
  assign('partner_status', row.partner_status);
  assign('partner_paid_at', fromUtcIso(row.partner_paid_at) ?? null);
  assign('partner_approved_at', fromUtcIso(row.partner_approved_at) ?? null);
  assign(
    'partner_reversal_open_at',
    fromUtcIso(row.partner_reversal_open_at) ?? null,
  );
  assign(
    'partner_reversal_count',
    row.partner_reversal_count !== null
      ? Number(row.partner_reversal_count)
      : null,
  );
  assign('affiliate_remarks', row.affiliate_remarks);
  assign('rejection_reason_type', row.rejection_reason_type);
  assign(
    'base_payout',
    row.base_payout !== null ? Number(row.base_payout) : null,
  );
  assign(
    'bonus_payout',
    row.bonus_payout !== null ? Number(row.bonus_payout) : null,
  );
  assign('original_currency', row.original_currency);
  assign(
    'original_sale_amount',
    row.original_sale_amount !== null ? Number(row.original_sale_amount) : null,
  );
  assign(
    'original_payout',
    row.original_payout !== null ? Number(row.original_payout) : null,
  );
  assign(
    'original_base_payout',
    row.original_base_payout !== null ? Number(row.original_base_payout) : null,
  );
  assign(
    'original_bonus_payout',
    row.original_bonus_payout !== null
      ? Number(row.original_bonus_payout)
      : null,
  );
  assign(
    'ingest_fx_rate',
    row.ingest_fx_rate !== null ? Number(row.ingest_fx_rate) : null,
  );
  assign('ingest_fx_at', fromUtcIso(row.ingest_fx_at) ?? null);
  assign('ingest_fx_source', row.ingest_fx_source);
  assign('ingest_fx_bot_day', row.ingest_fx_bot_day);
  assign('ingest_fx_last_good', row.ingest_fx_last_good);
  assign('add_point', row.add_point);
  assign('flagged', row.flagged);
  assign('admin_flag_reason', row.admin_flag_reason);
  assign('flag_source', row.flag_source);
  assign('admin_flag_reason_flagged', row.admin_flag_reason_flagged);
  assign(
    'programme_cashback_held_at',
    fromUtcIso(row.programme_cashback_held_at) ?? null,
  );
  assign('cap_currency_held_at', fromUtcIso(row.cap_currency_held_at) ?? null);
  assign('quest_payout_key', row.quest_payout_key);
  assign('quest_synthetic_reward', row.quest_synthetic_reward);
  assign('updatedAt', fromUtcIso(row.updated_at) ?? null);

  if (row.extra && typeof row.extra === 'object' && !Array.isArray(row.extra)) {
    for (const [k, v] of Object.entries(row.extra as Record<string, unknown>)) {
      if (storedAbsents.has(k)) continue;
      if (out[k] === undefined) {
        out[k] = reviveDates(v);
      }
    }
  }
  return out;
}

function mapClaimRow(row: Record<string, unknown>): MoneyOperationClaimRow {
  const storedNulls = new Set((row.stored_null_keys as string[] | null) ?? []);
  const storedAbsents = new Set(
    (row.stored_absent_keys as string[] | null) ?? [],
  );
  const extra =
    row.extra && typeof row.extra === 'object' && !Array.isArray(row.extra)
      ? (row.extra as Record<string, unknown>)
      : {};
  const out: Record<string, unknown> = {
    _id: String(row.id),
  };
  if (!storedAbsents.has('user_id')) {
    if (storedNulls.has('user_id')) {
      out.user_id = null;
    } else if (row.user_id_kind === 'string') {
      out.user_id =
        row.user_id_raw !== null && row.user_id_raw !== undefined
          ? row.user_id_raw
          : row.user_id;
    } else if (row.user_id !== null && row.user_id !== undefined) {
      out.user_id = String(row.user_id);
    }
  }
  if (!storedAbsents.has('order_id')) {
    if (row.order_id !== null && row.order_id !== undefined) {
      out.order_id = row.order_id;
    } else if (storedNulls.has('order_id')) {
      out.order_id = null;
    }
  }
  if (!storedAbsents.has('orderId')) {
    if (extra.orderId !== undefined) {
      out.orderId = extra.orderId;
    } else if (storedNulls.has('orderId')) {
      out.orderId = null;
    }
  }
  if (!storedAbsents.has('status')) {
    if (row.status !== null && row.status !== undefined) {
      out.status = row.status;
    } else if (storedNulls.has('status')) {
      out.status = null;
    }
  }
  if (!storedAbsents.has('offer_snapshot')) {
    if (extra.offer_snapshot !== undefined) {
      out.offer_snapshot = reviveDates(extra.offer_snapshot);
    } else if (storedNulls.has('offer_snapshot')) {
      out.offer_snapshot = null;
    }
  }
  if (!storedAbsents.has('createdAt')) {
    const createdAt = fromUtcIso(row.created_at);
    if (createdAt !== undefined) out.createdAt = createdAt;
    else if (storedNulls.has('createdAt')) out.createdAt = null;
  }
  return out;
}

const HELD_CONVERSION_COLUMNS_SQL = pgRaw(`
  id, conversion_id, conversion_id_raw, offer_id, offer_id_raw, offer_name,
  user_id, user_id_kind, user_id_raw, aff_sub1, payout, payout_raw,
  conversion_status, sale_amount, sale_amount_raw, currency, market,
  flag_reason, ingest_fx_pending,
  ${utcCol('created_at').sqlText},
  ${utcCol('datetime_conversion').sqlText},
  hold_release, hold_keep, raw, merchant_id, merchant_id_raw,
  source, source_kind, stored_null_keys, stored_absent_keys
`);

const FULL_CONVERSION_COLUMNS_SQL = pgRaw(`
  id, conversion_id, conversion_id_raw, provider_conversion_id, provider_account,
  offer_id, offer_id_raw, catalog_offer_id, catalog_offer_source, catalog_max_cap,
  catalog_currency, catalog_policy_version, offer_name, market, merchant_id, merchant_id_raw,
  source, source_kind, network_account, aff_sub1, aff_sub2, aff_sub3, aff_sub4, aff_sub5,
  tap_id, ${utcCol('tap_occurred_at').sqlText}, tap_partner, tap_flow,
  tap_client_platform, tap_client_version, user_id, user_id_kind, user_id_raw,
  merged_from_user_id, attribution_source, activation_event_id,
  adv_sub1, adv_sub2, adv_sub3, adv_sub4, adv_sub5, order_number_keys,
  conversion_status, partner_status,
  ${utcCol('partner_paid_at').sqlText},
  ${utcCol('partner_approved_at').sqlText},
  ${utcCol('partner_reversal_open_at').sqlText},
  partner_reversal_count,
  ${utcCol('datetime_conversion').sqlText},
  affiliate_remarks, rejection_reason_type, currency,
  sale_amount, sale_amount_raw, payout, payout_raw,
  base_payout, bonus_payout, original_currency, original_sale_amount,
  original_payout, original_base_payout, original_bonus_payout,
  ingest_fx_rate, ${utcCol('ingest_fx_at').sqlText}, ingest_fx_pending,
  ingest_fx_source, ingest_fx_bot_day, ingest_fx_last_good,
  raw, add_point, flagged, flag_reason, admin_flag_reason, flag_source,
  admin_flag_reason_flagged, hold_release, hold_keep,
  ${utcCol('programme_cashback_held_at').sqlText},
  ${utcCol('cap_currency_held_at').sqlText},
  quest_payout_key, quest_synthetic_reward,
  ${utcCol('created_at').sqlText},
  ${utcCol('updated_at').sqlText},
  extra, stored_null_keys, stored_absent_keys
`);

const RUN_SELECT_SQL = pgRaw(`
  id, idempotency_key, operation, lock_key, status, actor_id, actor_label,
  reason, params_key, preview_token, before, after, result, progress, error,
  late_outcome, ${utcCol('started_at').sqlText}, ${utcCol('finished_at').sqlText}
`);

/**
 * Direct-`pg` PostgreSQL implementation of {@link AdminMoneyOperationsPort}.
 */
export class PostgresAdminMoneyOperationsAdapter extends AdminMoneyOperationsPort {
  private readonly db: PgPoolExecutor;
  private readonly runsTable;
  private readonly previewsTable;
  private readonly conversionsTable;
  private readonly claimsTable;
  private readonly usersTable;
  private readonly userMyCashbackLinksTable;
  private readonly myCashbacksTable;
  private readonly myCashbackBalancesTable;
  private readonly deeplinksTable;
  private readonly offersTable;
  private readonly withdrawsTable;

  constructor(
    private readonly connection: PgPoolConnection,
    schema?: string,
  ) {
    super();
    if (schema !== undefined) assertSchemaName(schema);
    this.db = toPgPoolExecutor(connection);
    this.runsTable = pgTable('admin_money_operations', schema);
    this.previewsTable = pgTable('admin_money_operation_previews', schema);
    this.conversionsTable = pgTable('conversions', schema);
    this.claimsTable = pgTable('missingorders', schema);
    this.usersTable = pgTable('users', schema);
    this.userMyCashbackLinksTable = pgTable('user_mycashback_links', schema);
    this.myCashbacksTable = pgTable('user_mycashbacks', schema);
    this.myCashbackBalancesTable = pgTable('user_mycashback_balances', schema);
    this.deeplinksTable = pgTable('deeplinks', schema);
    this.offersTable = pgTable('offers', schema);
    this.withdrawsTable = pgTable('withdraws', schema);
  }

  async ensureIndexes(): Promise<void> {
    await this.db.execute(pgSql`
      CREATE UNIQUE INDEX IF NOT EXISTS uniq_admin_money_operation_idempotency_key
      ON ${this.runsTable} (idempotency_key)
    `);
    await this.db.execute(pgSql`
      CREATE UNIQUE INDEX IF NOT EXISTS uniq_running_lock_key
      ON ${this.runsTable} (lock_key)
      WHERE status = 'running'
    `);
    await this.db.execute(pgSql`
      CREATE INDEX IF NOT EXISTS idx_admin_money_operation_op_started
      ON ${this.runsTable} (operation, started_at DESC)
    `);
    await this.db.execute(pgSql`
      CREATE UNIQUE INDEX IF NOT EXISTS uniq_admin_money_operation_preview_token
      ON ${this.previewsTable} (token)
    `);
    await this.db.execute(pgSql`
      CREATE INDEX IF NOT EXISTS ttl_expires_at_admin_money_operation_previews
      ON ${this.previewsTable} (expires_at)
    `);
  }

  async insertPreview(row: NewMoneyOperationPreview): Promise<void> {
    const id = newHexId();
    const nowIso = new Date().toISOString();
    const expiresIso =
      row.expires_at instanceof Date &&
      Number.isFinite(row.expires_at.getTime())
        ? row.expires_at.toISOString()
        : null;
    await this.db.execute(pgSql`
      INSERT INTO ${this.previewsTable} (
        id, token, kind, actor_id, params_key, state_hash, summary,
        expires_at, created_at, updated_at, version
      ) VALUES (
        ${id},
        ${row.token},
        ${row.kind},
        ${row.actor_id},
        ${row.params_key},
        ${row.state_hash},
        ${JSON.stringify(row.summary)}::jsonb,
        ${expiresIso}::timestamptz,
        ${nowIso}::timestamptz,
        ${nowIso}::timestamptz,
        0
      )
    `);
  }

  async findPreview(token: string): Promise<MoneyOperationPreviewRow | null> {
    const row = await this.db.queryOne<Record<string, unknown>>(pgSql`
      SELECT
        id, token, kind, actor_id, params_key, state_hash, summary,
        ${utcCol('expires_at')}
      FROM ${this.previewsTable}
      WHERE token = ${token}
      LIMIT 1
    `);
    return row ? mapPreviewRow(row) : null;
  }

  async findRun(idempotencyKey: string): Promise<MoneyOperationRunRow | null> {
    const row = await this.db.queryOne<Record<string, unknown>>(pgSql`
      SELECT ${RUN_SELECT_SQL}
      FROM ${this.runsTable}
      WHERE idempotency_key = ${idempotencyKey}
      LIMIT 1
    `);
    return row ? mapRunRow(row) : null;
  }

  async findRunningRun(lockKey: string): Promise<MoneyOperationRunRow | null> {
    const row = await this.db.queryOne<Record<string, unknown>>(pgSql`
      SELECT ${RUN_SELECT_SQL}
      FROM ${this.runsTable}
      WHERE lock_key = ${lockKey}
        AND status = 'running'
      LIMIT 1
    `);
    return row ? mapRunRow(row) : null;
  }

  async startRun(row: NewMoneyOperationRun): Promise<'started' | 'duplicate'> {
    const id = newHexId();
    const nowIso = new Date().toISOString();
    const startedIso = toIsoParam(row.started_at);
    try {
      await this.db.execute(pgSql`
        INSERT INTO ${this.runsTable} (
          id, idempotency_key, operation, lock_key, status,
          actor_id, actor_label, reason, params_key, preview_token,
          progress, started_at, created_at, updated_at, version
        ) VALUES (
          ${id},
          ${row.idempotency_key},
          ${row.operation},
          ${row.lock_key},
          'running',
          ${row.actor_id},
          ${row.actor_label},
          ${row.reason},
          ${row.params_key},
          ${row.preview_token},
          '[]'::jsonb,
          ${startedIso}::timestamptz,
          ${nowIso}::timestamptz,
          ${nowIso}::timestamptz,
          0
        )
      `);
      return 'started';
    } catch (error) {
      if (isPgUniqueViolation(error)) return 'duplicate';
      throw error;
    }
  }

  async pushRunProgress(
    idempotencyKey: string,
    entry: Record<string, unknown>,
  ): Promise<void> {
    const nowIso = new Date().toISOString();
    await this.db.execute(pgSql`
      UPDATE ${this.runsTable}
      SET
        progress = COALESCE(progress, '[]'::jsonb) || ${JSON.stringify([entry])}::jsonb,
        updated_at = ${nowIso}::timestamptz
      WHERE idempotency_key = ${idempotencyKey}
    `);
  }

  async finishRun(
    idempotencyKey: string,
    outcome: MoneyOperationOutcome,
  ): Promise<'finished' | 'not_running'> {
    const nowIso = new Date().toISOString();
    const sets: PgSqlFragment[] = [
      pgSql`status = ${outcome.status}`,
      pgSql`updated_at = ${nowIso}::timestamptz`,
    ];
    if ('before' in outcome) {
      sets.push(
        pgSql`before = ${outcome.before !== undefined ? JSON.stringify(outcome.before) : null}::jsonb`,
      );
    }
    if ('after' in outcome) {
      sets.push(
        pgSql`after = ${outcome.after !== undefined ? JSON.stringify(outcome.after) : null}::jsonb`,
      );
    }
    if ('result' in outcome) {
      sets.push(
        pgSql`result = ${outcome.result !== undefined ? JSON.stringify(outcome.result) : null}::jsonb`,
      );
    }
    if ('error' in outcome) {
      sets.push(
        pgSql`error = ${typeof outcome.error === 'string' ? outcome.error : null}`,
      );
    }
    if ('finished_at' in outcome) {
      const finishedIso =
        outcome.finished_at instanceof Date
          ? outcome.finished_at.toISOString()
          : typeof outcome.finished_at === 'string'
            ? outcome.finished_at
            : null;
      sets.push(pgSql`finished_at = ${finishedIso}::timestamptz`);
    }

    const updated = await this.db.execute(pgSql`
      UPDATE ${this.runsTable}
      SET ${pgJoin(sets, ', ')}
      WHERE idempotency_key = ${idempotencyKey}
        AND status = 'running'
    `);
    return updated !== 0 ? 'finished' : 'not_running';
  }

  async recordLateOutcome(
    idempotencyKey: string,
    outcome: MoneyOperationOutcome,
  ): Promise<void> {
    const nowIso = new Date().toISOString();
    await this.db.execute(pgSql`
      UPDATE ${this.runsTable}
      SET
        late_outcome = ${JSON.stringify(outcome)}::jsonb,
        updated_at = ${nowIso}::timestamptz
      WHERE idempotency_key = ${idempotencyKey}
        AND status = 'abandoned'
    `);
  }

  async abandonStaleRun(
    idempotencyKey: string,
    startedBefore: Date,
    now: Date,
  ): Promise<void> {
    const startedBeforeIso = toIsoParam(startedBefore);
    const nowIso = toIsoParam(now);
    await this.db.execute(pgSql`
      UPDATE ${this.runsTable}
      SET
        status = 'abandoned',
        finished_at = ${nowIso}::timestamptz,
        error = 'lock expired',
        updated_at = ${nowIso}::timestamptz
      WHERE idempotency_key = ${idempotencyKey}
        AND status = 'running'
        AND started_at < ${startedBeforeIso}::timestamptz
    `);
  }

  async findHeldConversions(
    reasons: readonly string[],
    limit: number,
  ): Promise<MoneyOperationConversionRow[]> {
    const reasonList = [...reasons];
    if (reasonList.length === 0 || limit <= 0) {
      // Still hit the store so brokenPort() rejects as expected.
      await this.db.queryOne(
        pgSql`SELECT id FROM ${this.conversionsTable} LIMIT 1`,
      );
      return [];
    }
    const rows = await this.db.query<Record<string, unknown>>(pgSql`
      SELECT ${HELD_CONVERSION_COLUMNS_SQL}
      FROM ${this.conversionsTable}
      WHERE conversion_status = ${QUARANTINED}
        AND flag_reason = ANY(${reasonList}::text[])
      ORDER BY created_at ASC
      LIMIT ${limit}
    `);
    return rows.map(mapHeldConversionRow);
  }

  async findHeldConversionPage(
    flagReason: string,
    page: MoneyOperationPage,
  ): Promise<{ rows: MoneyOperationConversionRow[]; total: number }> {
    const [rows, countRow] = await Promise.all([
      this.db.query<Record<string, unknown>>(pgSql`
        SELECT
          id, conversion_id, conversion_id_raw, provider_conversion_id,
          merchant_id, merchant_id_raw, source, source_kind,
          offer_id, offer_id_raw, offer_name, market,
          payout, payout_raw, sale_amount, sale_amount_raw, currency,
          ${utcCol('datetime_conversion')},
          ingest_fx_pending,
          ${utcCol('created_at')},
          raw,
          adv_sub1, adv_sub2, adv_sub3, adv_sub4, adv_sub5,
          quest_synthetic_reward, reward_idempotency_key, quest_payout_key,
          stored_null_keys, stored_absent_keys
        FROM ${this.conversionsTable}
        WHERE conversion_status = ${QUARANTINED}
          AND flag_reason = ${flagReason}
        ORDER BY created_at ASC NULLS FIRST, id ASC
        OFFSET ${page.skip}
        LIMIT ${page.limit}
      `),
      this.db.queryOne<{ total: string | number }>(pgSql`
        SELECT COUNT(*)::bigint AS total
        FROM ${this.conversionsTable}
        WHERE conversion_status = ${QUARANTINED}
          AND flag_reason = ${flagReason}
      `),
    ]);
    return {
      rows: rows.map(mapUnclaimedConversionRow),
      total: Number(countRow?.total ?? 0),
    };
  }

  async findOpenClaims(
    limit: number,
    maxTimeMs: number,
  ): Promise<MoneyOperationClaimRow[]> {
    const boundedMs = Math.max(1, Math.trunc(maxTimeMs));
    const rows = await this.db.runWithStatementTimeout(
      `${boundedMs}ms`,
      (tx: PgQueryExecutor) =>
        tx.query<Record<string, unknown>>(pgSql`
          SELECT
            id, user_id, user_id_kind, user_id_raw,
            order_id, status, ${utcCol('created_at')},
            extra, stored_null_keys, stored_absent_keys
          FROM ${this.claimsTable}
          WHERE status IS DISTINCT FROM 'rejected'
          LIMIT ${limit}
        `),
    );
    return rows.map(mapClaimRow);
  }

  async findInvolveConversionOrderKeys(
    conversionId: string,
  ): Promise<MoneyOperationConversionRow | null> {
    const numId = castNumberConversionId(conversionId);
    const row = await this.db.queryOne<Record<string, unknown>>(pgSql`
      SELECT
        id, conversion_id, conversion_id_raw, provider_conversion_id,
        merchant_id, merchant_id_raw, offer_name,
        adv_sub1, adv_sub2, adv_sub3, adv_sub4, adv_sub5,
        quest_synthetic_reward, reward_idempotency_key, quest_payout_key,
        stored_null_keys, stored_absent_keys
      FROM ${this.conversionsTable}
      WHERE conversion_id = ${numId}
        AND (
          source = 'involve'
          OR source IS NULL
        )
      LIMIT 1
    `);
    return row ? mapOrderKeyRow(row) : null;
  }

  async findInvolveConversionStatus(
    conversionId: number,
  ): Promise<{ conversion_status?: unknown } | null> {
    const row = await this.db.queryOne<{ conversion_status: string | null }>(
      pgSql`
        SELECT conversion_status
        FROM ${this.conversionsTable}
        WHERE conversion_id = ${conversionId}
          AND (
            source = 'involve'
            OR source IS NULL
          )
        LIMIT 1
      `,
    );
    return row ? { conversion_status: row.conversion_status } : null;
  }

  async countConversionsMadeBetween(filter: {
    source: string;
    from: Date;
    to: Date;
    offerId?: number;
  }): Promise<number> {
    const fromIso = toIsoParam(filter.from);
    const toIso = toIsoParam(filter.to);
    const offerClause =
      filter.offerId !== undefined
        ? pgSql`AND offer_id = ${filter.offerId}`
        : pgSql``;
    const row = await this.db.queryOne<{ count: string | number }>(pgSql`
      SELECT COUNT(*)::bigint AS count
      FROM ${this.conversionsTable}
      WHERE source = ${filter.source}
        AND datetime_conversion >= ${fromIso}::timestamptz
        AND datetime_conversion <= ${toIso}::timestamptz
        ${offerClause}
    `);
    return Number(row?.count ?? 0);
  }

  async findConversion(
    conversionId: string,
  ): Promise<MoneyOperationConversionRow | null> {
    const numId = castNumberConversionId(conversionId);
    const row = await this.db.queryOne<Record<string, unknown>>(pgSql`
      SELECT ${FULL_CONVERSION_COLUMNS_SQL}
      FROM ${this.conversionsTable}
      WHERE conversion_id = ${numId}
      LIMIT 1
    `);
    return row ? mapFullConversionRow(row) : null;
  }

  async aggregateCohortStats(
    cohort: string,
  ): Promise<Record<string, unknown>[]> {
    const rows = await this.db.query<{
      cohort: string;
      total_count: string | number;
      pending_count: string | number;
      approved_count: string | number;
      paid_count: string | number;
      rejected_count: string | number;
      quarantined_count: string | number;
      pending_payout_thb: string | number;
      newest_updated_at_iso: string | null;
    }>(pgSql`
      SELECT
        to_char(datetime_conversion AT TIME ZONE 'UTC', 'YYYY-MM') AS cohort,
        COUNT(*)::bigint AS total_count,
        COUNT(*) FILTER (WHERE conversion_status = 'pending')::bigint AS pending_count,
        COUNT(*) FILTER (WHERE conversion_status = 'approved')::bigint AS approved_count,
        COUNT(*) FILTER (WHERE conversion_status = 'paid')::bigint AS paid_count,
        COUNT(*) FILTER (WHERE conversion_status = 'rejected')::bigint AS rejected_count,
        COUNT(*) FILTER (WHERE conversion_status = 'quarantined')::bigint AS quarantined_count,
        COALESCE(
          SUM(
            CASE
              WHEN conversion_status = 'pending' AND payout IS NOT NULL AND payout_raw IS NULL
              THEN trunc(payout * 100) / 100
              ELSE 0
            END
          ),
          0
        ) AS pending_payout_thb,
        to_char(
          MAX(updated_at) FILTER (WHERE conversion_status = 'pending') AT TIME ZONE 'UTC',
          'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'
        ) AS newest_updated_at_iso
      FROM ${this.conversionsTable}
      WHERE (source = 'involve' OR source IS NULL)
        AND datetime_conversion IS NOT NULL
        AND conversion_id > 0
        AND to_char(datetime_conversion AT TIME ZONE 'UTC', 'YYYY-MM') = ${cohort}
      GROUP BY to_char(datetime_conversion AT TIME ZONE 'UTC', 'YYYY-MM')
      ORDER BY cohort ASC
    `);

    const now = new Date();
    return rows.map((row) => {
      const stats = {
        cohort: row.cohort,
        totalCount: Number(row.total_count),
        pendingCount: Number(row.pending_count),
        approvedCount: Number(row.approved_count),
        paidCount: Number(row.paid_count),
        rejectedCount: Number(row.rejected_count),
        quarantinedCount: Number(row.quarantined_count),
        pendingPayoutThb: Number(row.pending_payout_thb),
        newestUpdatedAt: row.newest_updated_at_iso
          ? new Date(row.newest_updated_at_iso)
          : null,
      };
      return {
        _id: row.cohort,
        ...stats,
        ...classifyCohortHealth(stats, now),
      };
    });
  }

  async listStrandedMyCashbackAccounts(): Promise<Record<string, unknown>[]> {
    const accounts = await this.db.query<{
      id: string;
      buyer_id: string | null;
      phone_number: string | null;
      email: string | null;
    }>(pgSql`
      SELECT m.id, m.buyer_id, m.phone_number, m.email
      FROM ${this.myCashbacksTable} AS m
      WHERE m.balance_stored IS TRUE
        AND EXISTS (
          SELECT 1 FROM ${this.myCashbackBalancesTable} AS b
          WHERE b.user_mycashback_id = m.id
        )
        AND NOT EXISTS (
          SELECT 1 FROM ${this.userMyCashbackLinksTable} AS l
          WHERE l.mycashback_id = m.id
        )
      ORDER BY m.id ASC
    `);
    if (accounts.length === 0) return [];

    const accountIds = accounts.map((a) => a.id);
    const balances = await this.db.query<{
      user_mycashback_id: string;
      array_index: number;
      entry_id: string | null;
      currency: string | null;
      amount: string | number | null;
      last_updated: string | null;
    }>(pgSql`
      SELECT
        user_mycashback_id, array_index, entry_id, currency, amount,
        ${utcCol('last_updated')}
      FROM ${this.myCashbackBalancesTable}
      WHERE user_mycashback_id = ANY(${accountIds}::text[])
      ORDER BY user_mycashback_id ASC, array_index ASC
    `);

    const byAccount = new Map<string, Record<string, unknown>[]>();
    for (const b of balances) {
      const list = byAccount.get(b.user_mycashback_id) ?? [];
      const lastUpdated = fromUtcIso(b.last_updated);
      list.push({
        ...(b.entry_id !== null ? { _id: new Types.ObjectId(b.entry_id) } : {}),
        ...(b.currency !== null ? { currency: b.currency } : {}),
        ...(b.amount !== null ? { amount: Number(b.amount) } : {}),
        ...(lastUpdated !== undefined ? { lastUpdated } : {}),
      });
      byAccount.set(b.user_mycashback_id, list);
    }

    return accounts.map((a) => ({
      _id: new Types.ObjectId(a.id),
      ...(a.buyer_id !== null ? { buyerId: a.buyer_id } : {}),
      ...(a.phone_number !== null ? { phoneNumber: a.phone_number } : {}),
      ...(a.email !== null ? { email: a.email } : {}),
      balance: byAccount.get(a.id) ?? [],
    }));
  }

  async findMemberUsernamesByIds(
    ids: readonly unknown[],
  ): Promise<Array<{ _id: unknown; username?: unknown }>> {
    const hexes = ids
      .map((id) =>
        id instanceof Types.ObjectId
          ? id.toHexString().toLowerCase()
          : typeof id === 'string' && OBJECT_ID_HEX.test(id)
            ? id.toLowerCase()
            : null,
      )
      .filter((x): x is string => x !== null);
    if (hexes.length === 0) return [];
    const rows = await this.db.query<{ id: string; username: string | null }>(
      pgSql`
        SELECT id, username
        FROM ${this.usersTable}
        WHERE id = ANY(${hexes}::text[])
      `,
    );
    return rows.map((row) => ({
      _id: new Types.ObjectId(row.id),
      ...(row.username !== null ? { username: row.username } : {}),
    }));
  }

  async findContestUsersByIds(
    ids: readonly string[],
  ): Promise<Record<string, unknown>[]> {
    const hexes = ids.map((id) => requireObjectIdHex(id, 'user_id'));
    if (hexes.length === 0) return [];

    const [users, links] = await Promise.all([
      this.db.query<{
        id: string;
        mobile: string | null;
        email: string | null;
        verified_phone_e164: string | null;
        created_at: string | null;
        disabled: boolean | null;
        anonymized_at: string | null;
        deletion_requested_at: string | null;
      }>(pgSql`
        SELECT
          id, mobile, email, verified_phone_e164,
          ${utcCol('created_at')}, disabled,
          ${utcCol('anonymized_at')},
          ${utcCol('deletion_requested_at')}
        FROM ${this.usersTable}
        WHERE id = ANY(${hexes}::text[])
      `),
      this.db.query<{
        user_id: string;
        mycashback_id: string;
      }>(pgSql`
        SELECT user_id, mycashback_id
        FROM ${this.userMyCashbackLinksTable}
        WHERE user_id = ANY(${hexes}::text[])
        ORDER BY user_id ASC, array_index ASC
      `),
    ]);

    const linkedByUser = new Map<string, Types.ObjectId[]>();
    for (const link of links) {
      const list = linkedByUser.get(link.user_id) ?? [];
      list.push(new Types.ObjectId(link.mycashback_id));
      linkedByUser.set(link.user_id, list);
    }

    return users.map((u) => {
      const out: Record<string, unknown> = {
        _id: new Types.ObjectId(u.id),
        mycashback_linked_ids: linkedByUser.get(u.id) ?? [],
      };
      if (u.mobile !== null) out.mobile = u.mobile;
      if (u.email !== null) out.email = u.email;
      if (u.verified_phone_e164 !== null) {
        out.verified_phone_e164 = u.verified_phone_e164;
      }
      const createdAt = fromUtcIso(u.created_at);
      if (createdAt !== undefined) out.createdAt = createdAt;
      if (u.disabled !== null) out.disabled = u.disabled;
      const anonymizedAt = fromUtcIso(u.anonymized_at);
      if (anonymizedAt !== undefined) out.anonymized_at = anonymizedAt;
      const deletionRequestedAt = fromUtcIso(u.deletion_requested_at);
      if (deletionRequestedAt !== undefined) {
        out.deletion_requested_at = deletionRequestedAt;
      }
      return out;
    });
  }

  quarantineEvidenceLookups(clicks: boolean): QuarantineEvidenceLookups {
    const db = this.db;
    const deeplinksTable = this.deeplinksTable;
    const offersTable = this.offersTable;
    return {
      async linkedOffers(candidateUserIds): Promise<QuarantineLink[]> {
        const hexes = candidateUserIds
          .map((id) =>
            id instanceof Types.ObjectId
              ? id.toHexString().toLowerCase()
              : typeof id === 'string' && OBJECT_ID_HEX.test(id)
                ? id.toLowerCase()
                : String(id),
          )
          .filter((x) => x.length > 0);
        if (hexes.length === 0) return [];
        const rows = await db.query<{
          id: string;
          offer_id: string | number | null;
          offer_id_text: string | null;
          click_dates_iso: string[] | null;
          click_date_kind: string | null;
          click_date_scalar: string | null;
          created_at: string | null;
        }>(pgSql`
          SELECT
            id, offer_id, offer_id_text,
            ARRAY(
              SELECT to_char(ts AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
              FROM unnest(COALESCE(click_date, ARRAY[]::timestamptz[])) AS ts
            ) AS click_dates_iso,
            click_date_kind,
            click_date_scalar,
            ${utcCol('created_at')}
          FROM ${deeplinksTable}
          WHERE user_id = ANY(${hexes}::text[])
             OR (extra IS NOT NULL AND extra->>'owner_id' = ANY(${hexes}::text[]))
        `);
        return rows.map((row) => {
          const offerId =
            row.offer_id !== null
              ? Number(row.offer_id)
              : row.offer_id_text !== null
                ? row.offer_id_text
                : undefined;
          let clickTimes: Date[] = [];
          if (clicks) {
            const rawTimes =
              row.click_dates_iso && row.click_dates_iso.length > 0
                ? row.click_dates_iso
                : row.created_at
                  ? [row.created_at]
                  : [];
            clickTimes = rawTimes
              .map((iso) => new Date(iso))
              .filter((d) => Number.isFinite(d.getTime()));
          }
          return { id: row.id, offer_id: offerId, clickTimes };
        });
      },
      async offerBrands(
        offerIds: unknown[],
      ): Promise<Array<{ offer_id: unknown; brand_id: unknown }>> {
        const numericIds = offerIds
          .map((id) => Number(id))
          .filter((n) => Number.isFinite(n));
        if (numericIds.length === 0) return [];
        const rows = await db.query<{
          offer_id: string | number | null;
          brand_id: string | null;
        }>(pgSql`
          SELECT offer_id, brand_id
          FROM ${offersTable}
          WHERE offer_id = ANY(${numericIds}::bigint[])
        `);
        return rows.map((r) => ({
          offer_id: r.offer_id !== null ? Number(r.offer_id) : undefined,
          brand_id: r.brand_id ? new Types.ObjectId(r.brand_id) : undefined,
        }));
      },
    };
  }

  async observeMyCashbackAccount(
    accountId: string,
  ): Promise<MyCashbackObservation> {
    const accountHex = requireObjectIdHex(accountId, 'accountId');
    const accountRow = await this.db.queryOne<{
      id: string;
      buyer_id: string | null;
      phone_number: string | null;
      email: string | null;
      binded: boolean | null;
      balance_stored: boolean;
    }>(pgSql`
      SELECT id, buyer_id, phone_number, email, binded, balance_stored
      FROM ${this.myCashbacksTable}
      WHERE id = ${accountHex}
      LIMIT 1
    `);
    if (!accountRow) {
      return {
        account: null,
        ownerUserId: null,
        contactClaimantUserIds: [],
        settledOwnerUserIds: [],
        settledGroups: [],
        erasedUserIds: [],
      };
    }

    const balances = accountRow.balance_stored
      ? await this.db.query<{
          entry_id: string | null;
          currency: string | null;
          amount: string | number | null;
          last_updated: string | null;
        }>(pgSql`
          SELECT entry_id, currency, amount, ${utcCol('last_updated')}
          FROM ${this.myCashbackBalancesTable}
          WHERE user_mycashback_id = ${accountHex}
          ORDER BY array_index ASC
        `)
      : [];

    const account: Record<string, unknown> = {
      _id: new Types.ObjectId(accountRow.id),
      ...(accountRow.buyer_id !== null ? { buyerId: accountRow.buyer_id } : {}),
      ...(accountRow.phone_number !== null
        ? { phoneNumber: accountRow.phone_number }
        : {}),
      ...(accountRow.email !== null ? { email: accountRow.email } : {}),
      ...(accountRow.binded !== null ? { binded: accountRow.binded } : {}),
      ...(accountRow.balance_stored
        ? {
            balance: balances.map((b) => {
              const lastUpdated = fromUtcIso(b.last_updated);
              return {
                ...(b.entry_id !== null
                  ? { _id: new Types.ObjectId(b.entry_id) }
                  : {}),
                ...(b.currency !== null ? { currency: b.currency } : {}),
                ...(b.amount !== null ? { amount: Number(b.amount) } : {}),
                ...(lastUpdated !== undefined ? { lastUpdated } : {}),
              };
            }),
          }
        : {}),
    };

    const ownerRow = await this.db.queryOne<{ user_id: string }>(pgSql`
      SELECT user_id
      FROM ${this.userMyCashbackLinksTable}
      WHERE mycashback_id = ${accountHex}
      LIMIT 1
    `);

    const phoneVariants = claimantPhoneVariants(accountRow.phone_number);
    const trimmedEmail = accountRow.email?.trim() ?? '';
    const contactConds: PgSqlFragment[] = [];
    if (phoneVariants.length > 0) {
      contactConds.push(pgSql`mobile = ANY(${phoneVariants}::text[])`);
      contactConds.push(
        pgSql`verified_phone_e164 = ANY(${phoneVariants}::text[])`,
      );
    }
    if (trimmedEmail.length > 0) {
      const pattern = `^${escapeRegexLiteral(trimmedEmail)}$`;
      contactConds.push(pgSql`email ~* ${pattern}`);
    }
    const claimants =
      contactConds.length > 0
        ? await this.db.query<{ id: string }>(pgSql`
            SELECT id
            FROM ${this.usersTable}
            WHERE ${contactConds.reduce((acc, c, i) => (i === 0 ? c : pgSql`${acc} OR ${c}`))}
          `)
        : [];

    const settledRawRows = await this.db.query<{
      user_id: string;
      status: string | null;
      currency: string | null;
      amount_net: string | number | null;
      mycashback_id: string[];
    }>(pgSql`
      SELECT user_id, status, currency, amount_net, mycashback_id
      FROM ${this.withdrawsTable}
      WHERE mycashback_id @> ARRAY[${accountHex}]::text[]
        AND status = ANY(${[...SETTLED_WITHDRAW_STATUSES]}::text[])
    `);

    const grouped = new Map<
      string,
      {
        userId: string;
        mycashbackId: string;
        currency: string;
        statuses: Set<string>;
        withdrawCount: number;
        amountNet: number;
      }
    >();
    for (const w of settledRawRows) {
      const cur = w.currency ?? 'THB';
      const amt = cutMoney2(Number(w.amount_net ?? 0));
      for (const mcId of w.mycashback_id ?? []) {
        const key = `${w.user_id}|${mcId}|${cur}`;
        const existing = grouped.get(key) ?? {
          userId: w.user_id,
          mycashbackId: mcId,
          currency: cur,
          statuses: new Set<string>(),
          withdrawCount: 0,
          amountNet: 0,
        };
        if (w.status) existing.statuses.add(w.status);
        existing.withdrawCount += 1;
        existing.amountNet += amt;
        grouped.set(key, existing);
      }
    }
    const settledRows: SettledMyCashbackWithdrawRow[] = [
      ...grouped.values(),
    ].map((g) => ({
      userId: g.userId,
      mycashbackId: g.mycashbackId,
      currency: g.currency,
      statuses: [...g.statuses],
      withdrawCount: g.withdrawCount,
      amountNet: g.amountNet,
    }));
    const settled = indexSettledMyCashbackWithdraws(settledRows);
    const settledOwnerUserIds = [
      ...(settled.usersByAccount.get(accountHex) ?? new Set<string>()),
    ].sort();

    const validSettledIds = settledOwnerUserIds.filter((id) =>
      MYCASHBACK_OBJECT_ID.test(id),
    );
    const erasedRows =
      validSettledIds.length > 0
        ? await this.db.query<{ id: string }>(pgSql`
            SELECT id
            FROM ${this.usersTable}
            WHERE id = ANY(${validSettledIds}::text[])
              AND anonymized_at IS NOT NULL
          `)
        : [];

    return {
      account,
      ownerUserId: ownerRow ? ownerRow.user_id : null,
      contactClaimantUserIds: [...new Set(claimants.map((r) => r.id))].sort(),
      settledOwnerUserIds,
      settledGroups: settled.groups.filter(
        (group) => group.mycashbackId === accountHex,
      ),
      erasedUserIds: [...new Set(erasedRows.map((r) => r.id))].sort(),
    };
  }

  runInTransaction<T>(work: (txSession: unknown) => Promise<T>): Promise<T> {
    return this.executePgTransaction(work);
  }

  private async executePgTransaction<T>(
    work: (txSession: unknown) => Promise<T>,
  ): Promise<T> {
    if (
      typeof this.connection === 'object' &&
      this.connection !== null &&
      'connect' in this.connection &&
      typeof this.connection.connect === 'function'
    ) {
      const txAdapter = new DirectPgTransactionAdapter(this.connection as Pool);
      return txAdapter.run((tx) => work(tx));
    }
    throw new Error(
      'PostgresAdminMoneyOperationsAdapter requires a pg Pool for transactions',
    );
  }

  async adjudicateMyCashbackLink(input: {
    userId: string;
    accountId: string;
    linkedBy: string;
    afterLink?: (txSession: unknown) => Promise<void>;
  }): Promise<'linked' | 'user_gained_link' | 'account_already_owned'> {
    const userHex = requireObjectIdHex(input.userId, 'userId');
    const accountHex = requireObjectIdHex(input.accountId, 'accountId');
    try {
      return await this.executePgTransaction(async (txSession) => {
        const txExec = resolvePgExecutor(this.connection, txSession as never);
        const nowIso = new Date().toISOString();

        const strippedKeys = [
          'mycashback_linked_ids',
          'mycashback_linked_at',
          'mycashback_linked_by',
          'updatedAt',
          'updated_at',
        ];
        const claimed = await txExec.queryOne<{ id: string }>(pgSql`
          UPDATE ${this.usersTable} AS u
          SET
            mycashback_linked_at = ${nowIso}::timestamptz,
            mycashback_linked_by = ${input.linkedBy},
            mycashback_linked_ids_kind = 'array',
            mycashback_linked_ids_raw = NULL,
            stored_null_keys = (
              SELECT NULLIF(ARRAY(
                SELECT elem
                FROM unnest(COALESCE(u.stored_null_keys, '{}'::text[])) AS elem
                WHERE NOT (elem = ANY(${strippedKeys}::text[]))
              ), '{}'::text[])
            ),
            extra = CASE
              WHEN u.extra IS NULL THEN NULL
              ELSE NULLIF(
                (
                  CASE
                    WHEN u.extra ? '__pg_raw' AND ((u.extra->'__pg_raw') - ${strippedKeys}::text[]) = '{}'::jsonb
                      THEN u.extra - '__pg_raw'
                    WHEN u.extra ? '__pg_raw'
                      THEN jsonb_set(u.extra, '{__pg_raw}', (u.extra->'__pg_raw') - ${strippedKeys}::text[], true)
                    ELSE u.extra
                  END
                ),
                '{}'::jsonb
              )
            END,
            updated_at = ${nowIso}::timestamptz
          WHERE u.id = ${userHex}
            AND u.anonymized_at IS NULL
            AND u.deletion_requested_at IS NULL
            AND NOT EXISTS (
              SELECT 1
              FROM ${this.userMyCashbackLinksTable} AS l
              WHERE l.user_id = u.id
            )
          RETURNING u.id
        `);

        if (!claimed) {
          const current = await txExec.queryOne<{
            anonymized_at: string | null;
            deletion_requested_at: string | null;
          }>(pgSql`
            SELECT
              ${utcCol('anonymized_at')},
              ${utcCol('deletion_requested_at')}
            FROM ${this.usersTable}
            WHERE id = ${userHex}
            LIMIT 1
          `);
          if (current) {
            assertMyCashbackLinkSubject({
              anonymized_at: fromUtcIso(current.anonymized_at) ?? null,
              deletion_requested_at:
                fromUtcIso(current.deletion_requested_at) ?? null,
            });
          }
          return 'user_gained_link' as const;
        }

        await txExec.execute(pgSql`
          INSERT INTO ${this.userMyCashbackLinksTable} (
            user_id, array_index, mycashback_id
          ) VALUES (
            ${userHex}, 0, ${accountHex}
          )
        `);

        await input.afterLink?.(txSession);
        return 'linked' as const;
      });
    } catch (error: unknown) {
      if (
        isPgUniqueViolation(error) ||
        (error instanceof Error && error.name === 'DuplicateKeyError')
      ) {
        return 'account_already_owned' as const;
      }
      throw error;
    }
  }
}
