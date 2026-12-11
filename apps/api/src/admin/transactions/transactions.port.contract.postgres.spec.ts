import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgQueryExecutor,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeTransactionsPortContract,
  type TransactionsCollection,
  type TransactionsContractHarness,
} from './transactions.port.contract';
import {
  decodeTransactionRow,
  PostgresTransactionsAdapter,
} from './transactions.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[transactions postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

type Row = Record<string, unknown>;

const KNOWN_CONV = new Set([
  'conversion_id',
  'offer_id',
  'offer_name',
  'market',
  'merchant_id',
  'source',
  'aff_sub1',
  'user_id',
  'conversion_status',
  'datetime_conversion',
  'currency',
  'sale_amount',
  'payout',
  'flagged',
  'flag_reason',
  'admin_flag_reason',
  'flag_source',
  'admin_flag_reason_flagged',
  'createdAt',
  'updatedAt',
]);

const KNOWN_WD = new Set([
  'user_id',
  'account_name',
  'bank_name',
  'amount_total',
  'amount_net',
  'percent_fee',
  'status',
  'method',
  'conversion_id',
  'currency',
  'market',
  'flagged',
  'flag_reason',
  'admin_flag_reason',
  'flag_source',
  'admin_flag_reason_flagged',
  'rejection_code',
  'createdAt',
  'updatedAt',
]);

function isPlainObject(value: unknown): value is Row {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

function encodeWithMarkers(value: unknown): unknown {
  if (value instanceof Types.ObjectId) {
    return { $oid: value.toHexString().toLowerCase() };
  }
  if (value instanceof Date) {
    return { $date: value.toISOString() };
  }
  if (Array.isArray(value)) return value.map(encodeWithMarkers);
  if (isPlainObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, encodeWithMarkers(v)]),
    );
  }
  return value;
}

function encodeTextField(
  row: Row,
  field: string,
  absent: string[],
  nulls: string[],
  rawFields: Row,
  fallback = '',
): {
  val: string | null;
  kind: string | null;
  raw: string | null;
  present: boolean;
} {
  if (!Object.prototype.hasOwnProperty.call(row, field)) {
    absent.push(field);
    return { val: null, kind: null, raw: null, present: false };
  }
  const v = row[field];
  if (v === null) {
    nulls.push(field);
    return {
      val: null,
      kind: 'null',
      raw: JSON.stringify(null),
      present: true,
    };
  }
  if (typeof v === 'string') {
    return { val: v, kind: 'string', raw: null, present: true };
  }
  rawFields[field] = encodeWithMarkers(v);
  return {
    val: fallback,
    kind: typeof v === 'number' ? 'number' : 'raw',
    raw: JSON.stringify(encodeWithMarkers(v)),
    present: true,
  };
}

async function upsertConversion(
  db: PgQueryExecutor,
  schema: string,
  row: Row,
  seq: number,
): Promise<void> {
  const has = (k: string) => Object.prototype.hasOwnProperty.call(row, k);
  const idRaw = row._id;
  const idHex =
    idRaw instanceof Types.ObjectId
      ? idRaw.toHexString().toLowerCase()
      : String(idRaw).toLowerCase();
  const idKind = idRaw instanceof Types.ObjectId ? 'objectid' : 'string';

  const absent: string[] = [];
  const nulls: string[] = [];
  const rawFields: Row = {};
  const extraProps: Row = {};

  for (const [k, v] of Object.entries(row)) {
    if (k === '_id' || KNOWN_CONV.has(k)) continue;
    extraProps[k] = encodeWithMarkers(v);
  }

  const convIdVal =
    has('conversion_id') && typeof row.conversion_id === 'number'
      ? row.conversion_id
      : -1000 - seq;
  if (!has('conversion_id')) absent.push('conversion_id');
  else if (row.conversion_id === null) nulls.push('conversion_id');

  const offerIdVal =
    has('offer_id') && typeof row.offer_id === 'number' ? row.offer_id : 0;
  if (!has('offer_id')) absent.push('offer_id');
  else if (row.offer_id === null) nulls.push('offer_id');

  const merchantIdVal =
    has('merchant_id') && typeof row.merchant_id === 'number'
      ? row.merchant_id
      : 0;
  if (!has('merchant_id')) absent.push('merchant_id');
  else if (row.merchant_id === null) nulls.push('merchant_id');

  const saleVal =
    has('sale_amount') && typeof row.sale_amount === 'number'
      ? row.sale_amount
      : 0;
  if (!has('sale_amount')) absent.push('sale_amount');
  else if (row.sale_amount === null) nulls.push('sale_amount');

  const payoutVal =
    has('payout') && typeof row.payout === 'number' ? row.payout : 0;
  if (!has('payout')) absent.push('payout');
  else if (row.payout === null) nulls.push('payout');

  const offerName = encodeTextField(
    row,
    'offer_name',
    absent,
    nulls,
    rawFields,
    '',
  );
  const market = encodeTextField(row, 'market', absent, nulls, rawFields, '');
  const source = encodeTextField(row, 'source', absent, nulls, rawFields, '');
  const affSub1 = encodeTextField(
    row,
    'aff_sub1',
    absent,
    nulls,
    rawFields,
    '',
  );
  const convStatus = encodeTextField(
    row,
    'conversion_status',
    absent,
    nulls,
    rawFields,
    '',
  );
  const currency = encodeTextField(
    row,
    'currency',
    absent,
    nulls,
    rawFields,
    '',
  );
  const adminNote = encodeTextField(
    row,
    'admin_flag_reason',
    absent,
    nulls,
    rawFields,
    '',
  );

  let userIdHex: string | null = null;
  let userIdKind: string | null = null;
  let userIdRaw: unknown = null;
  if (!has('user_id')) absent.push('user_id');
  else if (row.user_id === null) {
    nulls.push('user_id');
    userIdKind = 'null';
  } else if (row.user_id instanceof Types.ObjectId) {
    userIdHex = row.user_id.toHexString().toLowerCase();
    userIdKind = 'objectid';
  } else if (
    typeof row.user_id === 'string' &&
    /^[0-9a-f]{24}$/i.test(row.user_id)
  ) {
    userIdHex = row.user_id.toLowerCase();
    userIdKind = 'string';
  } else {
    userIdKind = 'raw';
    userIdRaw = encodeWithMarkers(row.user_id);
  }

  let flaggedVal: boolean | null = null;
  let flaggedKind: string | null = null;
  let flaggedRaw: string | null = null;
  if (!has('flagged')) absent.push('flagged');
  else if (row.flagged === null) {
    nulls.push('flagged');
    flaggedKind = 'null';
  } else if (typeof row.flagged === 'boolean') {
    flaggedVal = row.flagged;
  } else {
    flaggedKind = typeof row.flagged === 'number' ? 'number' : 'string';
    flaggedRaw = JSON.stringify(encodeWithMarkers(row.flagged));
  }

  const flagReason = encodeTextField(
    row,
    'flag_reason',
    absent,
    nulls,
    rawFields,
  );
  const flagSource = encodeTextField(
    row,
    'flag_source',
    absent,
    nulls,
    rawFields,
  );

  let adminFlaggedVal: boolean | null = null;
  if (!has('admin_flag_reason_flagged'))
    absent.push('admin_flag_reason_flagged');
  else if (row.admin_flag_reason_flagged === null)
    nulls.push('admin_flag_reason_flagged');
  else if (typeof row.admin_flag_reason_flagged === 'boolean')
    adminFlaggedVal = row.admin_flag_reason_flagged;

  const dtIso =
    has('datetime_conversion') && row.datetime_conversion instanceof Date
      ? row.datetime_conversion.toISOString()
      : '1970-01-01T00:00:00.000Z';
  if (!has('datetime_conversion')) absent.push('datetime_conversion');

  const createdIso =
    has('createdAt') && row.createdAt instanceof Date
      ? row.createdAt.toISOString()
      : null;
  if (!has('createdAt')) absent.push('createdAt');
  else if (row.createdAt === null) nulls.push('createdAt');

  const updatedIso =
    has('updatedAt') && row.updatedAt instanceof Date
      ? row.updatedAt.toISOString()
      : null;
  if (!has('updatedAt')) absent.push('updatedAt');
  else if (row.updatedAt === null) nulls.push('updatedAt');

  const extra: Row = {
    ...(Object.keys(rawFields).length > 0 ? { __raw_fields: rawFields } : {}),
    ...(Object.keys(extraProps).length > 0
      ? { __extra_props: extraProps }
      : {}),
  };

  const table = pgTable('conversions', schema);
  await db.execute(pgSql`
    INSERT INTO ${table} (
      id, id_kind, conversion_id, offer_id, offer_name, market, merchant_id,
      source, source_kind, aff_sub1, user_id, user_id_kind, user_id_raw,
      conversion_status, conversion_status_raw, datetime_conversion,
      currency, sale_amount, payout,
      flagged, flagged_kind, flagged_raw,
      flag_reason, flag_reason_kind, flag_reason_raw,
      admin_flag_reason, flag_source, flag_source_kind, flag_source_raw,
      admin_flag_reason_flagged, created_at, updated_at,
      stored_absent_keys, stored_null_keys, extra
    ) VALUES (
      ${idHex}, ${idKind}, ${convIdVal}, ${offerIdVal}, ${offerName.val ?? ''},
      ${market.present && !nulls.includes('market') ? market.val : null},
      ${merchantIdVal},
      ${source.present && !nulls.includes('source') ? source.val : null},
      ${source.present ? source.kind : null},
      ${affSub1.present && !nulls.includes('aff_sub1') ? affSub1.val : null},
      ${userIdHex}, ${userIdKind}, ${userIdRaw === null ? null : JSON.stringify(userIdRaw)}::jsonb,
      ${convStatus.val ?? ''}, ${convStatus.raw}::jsonb, ${dtIso}::timestamptz,
      ${currency.val ?? ''}, ${saleVal}, ${payoutVal},
      ${flaggedVal}, ${flaggedKind}, ${flaggedRaw}::jsonb,
      ${flagReason.present && flagReason.kind === 'string' ? flagReason.val : null},
      ${flagReason.present ? flagReason.kind : null},
      ${flagReason.present ? flagReason.raw : null}::jsonb,
      ${adminNote.present && !nulls.includes('admin_flag_reason') ? adminNote.val : null},
      ${flagSource.present && flagSource.kind === 'string' ? flagSource.val : null},
      ${flagSource.present ? flagSource.kind : null},
      ${flagSource.present ? flagSource.raw : null}::jsonb,
      ${adminFlaggedVal}, ${createdIso}::timestamptz, ${updatedIso}::timestamptz,
      ${absent}, ${nulls}, ${JSON.stringify(extra)}::jsonb
    )
    ON CONFLICT (id) DO UPDATE SET
      flagged = EXCLUDED.flagged,
      flagged_kind = EXCLUDED.flagged_kind,
      flagged_raw = EXCLUDED.flagged_raw,
      flag_reason = EXCLUDED.flag_reason,
      flag_reason_kind = EXCLUDED.flag_reason_kind,
      flag_reason_raw = EXCLUDED.flag_reason_raw,
      admin_flag_reason = EXCLUDED.admin_flag_reason,
      flag_source = EXCLUDED.flag_source,
      flag_source_kind = EXCLUDED.flag_source_kind,
      flag_source_raw = EXCLUDED.flag_source_raw,
      admin_flag_reason_flagged = EXCLUDED.admin_flag_reason_flagged,
      market = EXCLUDED.market,
      updated_at = EXCLUDED.updated_at,
      stored_absent_keys = EXCLUDED.stored_absent_keys,
      stored_null_keys = EXCLUDED.stored_null_keys,
      extra = EXCLUDED.extra
  `);
}

async function upsertWithdrawal(
  db: PgQueryExecutor,
  schema: string,
  row: Row,
): Promise<void> {
  const has = (k: string) => Object.prototype.hasOwnProperty.call(row, k);
  const idRaw = row._id;
  const idHex =
    idRaw instanceof Types.ObjectId
      ? idRaw.toHexString().toLowerCase()
      : String(idRaw).toLowerCase();
  const idKind = idRaw instanceof Types.ObjectId ? 'objectid' : 'string';

  const absent: string[] = [];
  const nulls: string[] = [];
  const rawFields: Row = {};
  const extraProps: Row = {};

  for (const [k, v] of Object.entries(row)) {
    if (k === '_id' || KNOWN_WD.has(k)) continue;
    extraProps[k] = encodeWithMarkers(v);
  }

  let userIdHex = '000000000000000000000000';
  let userIdKind: string | null = null;
  let userIdRaw: unknown = null;
  if (!has('user_id')) absent.push('user_id');
  else if (row.user_id === null) {
    nulls.push('user_id');
    userIdKind = 'null';
  } else if (row.user_id instanceof Types.ObjectId) {
    userIdHex = row.user_id.toHexString().toLowerCase();
    userIdKind = 'objectid';
  } else {
    userIdKind = 'raw';
    userIdRaw = encodeWithMarkers(row.user_id);
  }

  const acctName = encodeTextField(
    row,
    'account_name',
    absent,
    nulls,
    rawFields,
  );
  const bankName = encodeTextField(row, 'bank_name', absent, nulls, rawFields);
  const status = encodeTextField(
    row,
    'status',
    absent,
    nulls,
    rawFields,
    'pending',
  );
  const method = encodeTextField(
    row,
    'method',
    absent,
    nulls,
    rawFields,
    'bank_transfer',
  );
  const currency = encodeTextField(
    row,
    'currency',
    absent,
    nulls,
    rawFields,
    'THB',
  );
  const market = encodeTextField(row, 'market', absent, nulls, rawFields);
  const marketIsNull = has('market') && row.market === null ? true : null;

  const amountTotalVal =
    has('amount_total') && typeof row.amount_total === 'number'
      ? row.amount_total
      : 0;
  if (!has('amount_total')) absent.push('amount_total');
  const amountNetVal =
    has('amount_net') && typeof row.amount_net === 'number'
      ? row.amount_net
      : 0;
  if (!has('amount_net')) absent.push('amount_net');
  const percentFeeVal =
    has('percent_fee') && typeof row.percent_fee === 'number'
      ? row.percent_fee
      : 0;
  if (!has('percent_fee')) absent.push('percent_fee');
  if (!has('conversion_id')) absent.push('conversion_id');

  let flaggedVal: boolean | null = null;
  let flaggedKind: string | null = null;
  let flaggedRaw: string | null = null;
  if (!has('flagged')) absent.push('flagged');
  else if (row.flagged === null) {
    nulls.push('flagged');
    flaggedKind = 'null';
  } else if (typeof row.flagged === 'boolean') {
    flaggedVal = row.flagged;
  } else {
    flaggedKind = typeof row.flagged === 'number' ? 'number' : 'string';
    flaggedRaw = JSON.stringify(encodeWithMarkers(row.flagged));
  }

  const flagReason = encodeTextField(
    row,
    'flag_reason',
    absent,
    nulls,
    rawFields,
  );
  const flagSource = encodeTextField(
    row,
    'flag_source',
    absent,
    nulls,
    rawFields,
  );
  const adminNote = encodeTextField(
    row,
    'admin_flag_reason',
    absent,
    nulls,
    rawFields,
  );
  const rejCode = encodeTextField(
    row,
    'rejection_code',
    absent,
    nulls,
    rawFields,
  );

  let adminFlaggedVal: boolean | null = null;
  if (!has('admin_flag_reason_flagged'))
    absent.push('admin_flag_reason_flagged');
  else if (row.admin_flag_reason_flagged === null)
    nulls.push('admin_flag_reason_flagged');
  else if (typeof row.admin_flag_reason_flagged === 'boolean')
    adminFlaggedVal = row.admin_flag_reason_flagged;

  const createdIso =
    has('createdAt') && row.createdAt instanceof Date
      ? row.createdAt.toISOString()
      : null;
  if (!has('createdAt')) absent.push('createdAt');
  else if (row.createdAt === null) nulls.push('createdAt');

  const updatedIso =
    has('updatedAt') && row.updatedAt instanceof Date
      ? row.updatedAt.toISOString()
      : null;
  if (!has('updatedAt')) absent.push('updatedAt');
  else if (row.updatedAt === null) nulls.push('updatedAt');

  const extra: Row = {
    ...(Object.keys(rawFields).length > 0 ? { __raw_fields: rawFields } : {}),
    ...(Object.keys(extraProps).length > 0
      ? { __extra_props: extraProps }
      : {}),
  };

  const table = pgTable('withdraws', schema);
  await db.execute(pgSql`
    INSERT INTO ${table} (
      id, id_kind, user_id, user_id_kind, user_id_raw,
      account_name, bank_name, amount_total, amount_net, percent_fee,
      status, status_kind, status_raw, method, conversion_id, currency,
      market, market_is_null,
      flagged, flagged_kind, flagged_raw,
      flag_reason, flag_reason_kind, flag_reason_raw,
      admin_flag_reason, flag_source, flag_source_kind, flag_source_raw,
      admin_flag_reason_flagged, rejection_code,
      created_at, updated_at, stored_absent_keys, stored_null_keys, extra
    ) VALUES (
      ${idHex}, ${idKind}, ${userIdHex}, ${userIdKind},
      ${userIdRaw === null ? null : JSON.stringify(userIdRaw)}::jsonb,
      ${acctName.present && !nulls.includes('account_name') ? acctName.val : null},
      ${bankName.present && !nulls.includes('bank_name') ? bankName.val : null},
      ${amountTotalVal}, ${amountNetVal}, ${percentFeeVal},
      ${status.val ?? 'pending'}, ${status.present ? status.kind : null},
      ${status.present ? status.raw : null}::jsonb,
      ${method.val ?? 'bank_transfer'}, '{}'::bigint[], ${currency.val ?? 'THB'},
      ${market.present && !nulls.includes('market') ? market.val : null},
      ${marketIsNull},
      ${flaggedVal}, ${flaggedKind}, ${flaggedRaw}::jsonb,
      ${flagReason.present && flagReason.kind === 'string' ? flagReason.val : null},
      ${flagReason.present ? flagReason.kind : null},
      ${flagReason.present ? flagReason.raw : null}::jsonb,
      ${adminNote.present && !nulls.includes('admin_flag_reason') ? adminNote.val : null},
      ${flagSource.present && flagSource.kind === 'string' ? flagSource.val : null},
      ${flagSource.present ? flagSource.kind : null},
      ${flagSource.present ? flagSource.raw : null}::jsonb,
      ${adminFlaggedVal},
      ${rejCode.present && !nulls.includes('rejection_code') ? rejCode.val : null},
      ${createdIso}::timestamptz, ${updatedIso}::timestamptz,
      ${absent}, ${nulls}, ${JSON.stringify(extra)}::jsonb
    )
    ON CONFLICT (id) DO UPDATE SET
      flagged = EXCLUDED.flagged,
      flagged_kind = EXCLUDED.flagged_kind,
      flagged_raw = EXCLUDED.flagged_raw,
      flag_reason = EXCLUDED.flag_reason,
      flag_reason_kind = EXCLUDED.flag_reason_kind,
      flag_reason_raw = EXCLUDED.flag_reason_raw,
      admin_flag_reason = EXCLUDED.admin_flag_reason,
      flag_source = EXCLUDED.flag_source,
      flag_source_kind = EXCLUDED.flag_source_kind,
      flag_source_raw = EXCLUDED.flag_source_raw,
      admin_flag_reason_flagged = EXCLUDED.admin_flag_reason_flagged,
      market = EXCLUDED.market,
      market_is_null = EXCLUDED.market_is_null,
      updated_at = EXCLUDED.updated_at,
      stored_absent_keys = EXCLUDED.stored_absent_keys,
      stored_null_keys = EXCLUDED.stored_null_keys,
      extra = EXCLUDED.extra
  `);
}

async function insertAccount(
  db: PgQueryExecutor,
  schema: string,
  row: Row,
): Promise<void> {
  const id =
    row._id instanceof Types.ObjectId
      ? row._id.toHexString().toLowerCase()
      : String(row._id).toLowerCase();
  const absent: string[] = [];
  if (!Object.prototype.hasOwnProperty.call(row, 'buyerId')) {
    absent.push('buyerId');
  }
  const table = pgTable('user_mycashbacks', schema);
  await db.execute(pgSql`
    INSERT INTO ${table} (
      id, buyer_id, balance_stored, banned_stored, created_at, extra
    ) VALUES (
      ${id},
      ${typeof row.buyerId === 'string' ? row.buyerId : null},
      false,
      false,
      ${row.createdAt instanceof Date ? row.createdAt.toISOString() : null}::timestamptz,
      ${JSON.stringify({ __absent_keys: absent })}::jsonb
    )
  `);
}

async function insertEvent(
  db: PgQueryExecutor,
  schema: string,
  row: Row,
): Promise<void> {
  const id =
    row._id instanceof Types.ObjectId
      ? row._id.toHexString().toLowerCase()
      : String(row._id).toLowerCase();
  const hasMeta = Object.prototype.hasOwnProperty.call(row, 'metadata');
  const metaJson =
    hasMeta && row.metadata !== undefined ? JSON.stringify(row.metadata) : null;
  const table = pgTable('admin_activity_events', schema);
  await db.execute(pgSql`
    INSERT INTO ${table} (
      id, occurred_at, actor_type, actor_id, action, entity_type, entity_id,
      summary, metadata
    ) VALUES (
      ${id},
      ${row.occurred_at instanceof Date ? row.occurred_at.toISOString() : new Date().toISOString()}::timestamptz,
      ${String(row.actor_type ?? 'admin')},
      ${row.actor_id === undefined ? null : String(row.actor_id)},
      ${String(row.action ?? 'transaction.flag')},
      ${String(row.entity_type ?? 'conversion')},
      ${row.entity_id === undefined ? null : String(row.entity_id)},
      ${String(row.summary ?? '')},
      ${metaJson}::jsonb
    )
  `);
}

async function installBrokenViews(
  pool: Pool,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`
    CREATE OR REPLACE VIEW "${brokenSchema}".conversions AS
    SELECT
      ''::text COLLATE "C" AS id, ''::text COLLATE "C" AS id_kind,
      0::bigint AS conversion_id, 0::bigint AS offer_id, ''::text AS offer_name,
      ''::text AS market, 0::bigint AS merchant_id, ''::text COLLATE "C" AS source,
      ''::text COLLATE "C" AS source_kind, ''::text AS aff_sub1,
      ''::text COLLATE "C" AS user_id, ''::text COLLATE "C" AS user_id_kind, NULL::jsonb AS user_id_raw,
      ''::text AS conversion_status, NULL::jsonb AS conversion_status_raw,
      NULL::timestamptz AS datetime_conversion, ''::text COLLATE "C" AS datetime_conversion_kind, NULL::jsonb AS datetime_conversion_raw,
      ''::text AS currency, 0::numeric AS sale_amount, 0::numeric AS payout,
      false::boolean AS flagged, ''::text COLLATE "C" AS flagged_kind, NULL::jsonb AS flagged_raw,
      ''::text AS flag_reason, ''::text COLLATE "C" AS flag_reason_kind, NULL::jsonb AS flag_reason_raw,
      ''::text AS admin_flag_reason, ''::text AS flag_source, ''::text COLLATE "C" AS flag_source_kind, NULL::jsonb AS flag_source_raw,
      false::boolean AS admin_flag_reason_flagged,
      NULL::timestamptz AS created_at, ''::text COLLATE "C" AS created_at_kind, NULL::jsonb AS created_at_raw,
      NULL::timestamptz AS updated_at, ''::text COLLATE "C" AS updated_at_kind, NULL::jsonb AS updated_at_raw,
      '{}'::text[] COLLATE "C" AS stored_absent_keys, '{}'::text[] COLLATE "C" AS stored_null_keys, NULL::jsonb AS extra
    FROM (VALUES (1)) AS v(n) WHERE v.n / (v.n - 1) = 1;

    CREATE OR REPLACE VIEW "${brokenSchema}".withdraws AS
    SELECT
      ''::text COLLATE "C" AS id, ''::text COLLATE "C" AS id_kind,
      ''::text COLLATE "C" AS user_id, ''::text COLLATE "C" AS user_id_kind, NULL::jsonb AS user_id_raw,
      ''::text AS account_name, ''::text AS bank_name,
      0::numeric AS amount_total, 0::numeric AS amount_net, 0::numeric AS percent_fee,
      ''::text COLLATE "C" AS status, ''::text COLLATE "C" AS status_kind, NULL::jsonb AS status_raw,
      ''::text AS method, '{}'::bigint[] AS conversion_id, ''::text AS currency,
      ''::text AS market, false::boolean AS market_is_null,
      false::boolean AS flagged, ''::text COLLATE "C" AS flagged_kind, NULL::jsonb AS flagged_raw,
      ''::text AS flag_reason, ''::text COLLATE "C" AS flag_reason_kind, NULL::jsonb AS flag_reason_raw,
      ''::text AS admin_flag_reason, ''::text AS flag_source, ''::text COLLATE "C" AS flag_source_kind, NULL::jsonb AS flag_source_raw,
      false::boolean AS admin_flag_reason_flagged, ''::text AS rejection_code,
      NULL::timestamptz AS created_at, ''::text COLLATE "C" AS created_at_kind, NULL::jsonb AS created_at_raw,
      NULL::timestamptz AS updated_at, ''::text COLLATE "C" AS updated_at_kind, NULL::jsonb AS updated_at_raw,
      '{}'::text[] COLLATE "C" AS stored_absent_keys, '{}'::text[] COLLATE "C" AS stored_null_keys, NULL::jsonb AS extra
    FROM (VALUES (1)) AS v(n) WHERE v.n / (v.n - 1) = 1;

    CREATE OR REPLACE VIEW "${brokenSchema}".user_mycashbacks AS
    SELECT ''::text COLLATE "C" AS id, ''::text COLLATE "C" AS buyer_id, NULL::jsonb AS extra
    FROM (VALUES (1)) AS v(n) WHERE v.n / (v.n - 1) = 1;

    CREATE OR REPLACE VIEW "${brokenSchema}".admin_activity_events AS
    SELECT
      ''::text COLLATE "C" AS id, ''::text COLLATE "C" AS action,
      ''::text COLLATE "C" AS entity_type, ''::text COLLATE "C" AS entity_id,
      NULL::jsonb AS metadata
    FROM (VALUES (1)) AS v(n) WHERE v.n / (v.n - 1) = 1;
  `);
}

function createRacingExecutor(
  real: PgQueryExecutor,
  hook: () => Promise<void>,
): PgQueryExecutor {
  let fired = false;
  const maybeHook = async (stmt: PgSqlFragment) => {
    if (fired) return;
    const text = stmt.compile().text;
    if (/^\s*UPDATE\b/i.test(text)) {
      fired = true;
      await hook();
    }
  };
  return {
    query: async <T extends Record<string, unknown>>(stmt: PgSqlFragment) => {
      await maybeHook(stmt);
      return real.query<T>(stmt);
    },
    queryOne: async <T extends Record<string, unknown>>(
      stmt: PgSqlFragment,
    ) => {
      await maybeHook(stmt);
      return real.queryOne<T>(stmt);
    },
    execute: async (stmt: PgSqlFragment) => {
      await maybeHook(stmt);
      return real.execute(stmt);
    },
  };
}

describePostgres(
  'TransactionsPort contract on PostgreSQL (#6405 Part 2)',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let pool: Pool;
    let schema: string;
    let brokenSchema: string;
    let db: PgQueryExecutor;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('txportmain');
      brokenSchema = await server.createSchema('txportbroken');
      pool = server.newPool(4);
      await applyAllMigrations(pool, schema);
      await installBrokenViews(pool, brokenSchema);
      db = toPgExecutor(pool);
    });

    afterAll(async () => {
      await server?.stop();
    });

    const makeHarness = (
      getPool: () => Pool,
      getDb: () => PgQueryExecutor,
    ): (() => TransactionsContractHarness) => {
      let convSeq = 0;
      const h: TransactionsContractHarness = {
        port: () => new PostgresTransactionsAdapter(getPool(), schema),
        portRacing: (hook) =>
          new PostgresTransactionsAdapter(
            createRacingExecutor(getDb(), hook),
            schema,
          ),
        brokenPort: () =>
          new PostgresTransactionsAdapter(getPool(), brokenSchema),
        isStoreDownError: (error) => error instanceof Error,
        idOf: (hex) => new Types.ObjectId(hex),
        hexOf: (id) =>
          id instanceof Types.ObjectId ? id.toHexString() : String(id),
        reset: async () => {
          convSeq = 0;
          await getPool().query(
            `TRUNCATE TABLE "${schema}".conversions, "${schema}".withdraws, "${schema}".user_mycashbacks, "${schema}".admin_activity_events CASCADE`,
          );
        },
        insert: async (rows) => {
          for (const row of rows.conversions ?? []) {
            await upsertConversion(getDb(), schema, row, ++convSeq);
          }
          for (const row of rows.withdrawals ?? []) {
            await upsertWithdrawal(getDb(), schema, row);
          }
          for (const row of rows.accounts ?? []) {
            await insertAccount(getDb(), schema, row);
          }
          for (const row of rows.events ?? []) {
            await insertEvent(getDb(), schema, row);
          }
        },
        stored: async (collection: TransactionsCollection) => {
          if (collection === 'conversions') {
            const rows = await getDb().query<Row>(pgSql`
              SELECT
                id, id_kind, conversion_id, offer_id, offer_name, market, merchant_id,
                source, source_kind, aff_sub1, user_id, user_id_kind, user_id_raw,
                conversion_status, conversion_status_raw,
                to_char(datetime_conversion AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS datetime_conversion_iso,
                datetime_conversion_kind, datetime_conversion_raw,
                currency, sale_amount, payout,
                flagged, flagged_kind, flagged_raw,
                flag_reason, flag_reason_kind, flag_reason_raw,
                admin_flag_reason, flag_source, flag_source_kind, flag_source_raw,
                admin_flag_reason_flagged,
                to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at_iso,
                created_at_kind, created_at_raw,
                to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at_iso,
                updated_at_kind, updated_at_raw,
                stored_absent_keys, stored_null_keys, extra
              FROM ${pgTable('conversions', schema)}
              ORDER BY seq ASC NULLS LAST, id ASC
            `);
            return rows.map((row) => decodeTransactionRow('conversion', row));
          }
          if (collection === 'withdrawals') {
            const rows = await getDb().query<Row>(pgSql`
              SELECT
                id, id_kind, user_id, user_id_kind, user_id_raw,
                account_name, bank_name, amount_total, amount_net, percent_fee,
                status, status_kind, status_raw, method, conversion_id, currency,
                market, market_is_null,
                flagged, flagged_kind, flagged_raw,
                flag_reason, flag_reason_kind, flag_reason_raw,
                admin_flag_reason, flag_source, flag_source_kind, flag_source_raw,
                admin_flag_reason_flagged, rejection_code,
                to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at_iso,
                created_at_kind, created_at_raw,
                to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at_iso,
                updated_at_kind, updated_at_raw,
                stored_absent_keys, stored_null_keys, extra
              FROM ${pgTable('withdraws', schema)}
              ORDER BY seq ASC NULLS LAST, id ASC
            `);
            return rows.map((row) => decodeTransactionRow('withdrawal', row));
          }
          if (collection === 'accounts') {
            const rows = await getDb().query<{
              id: string;
              buyer_id: string | null;
            }>(pgSql`
              SELECT id, buyer_id FROM ${pgTable('user_mycashbacks', schema)} ORDER BY id ASC
            `);
            return rows.map((r) => ({
              _id: new Types.ObjectId(r.id),
              ...(r.buyer_id === null ? {} : { buyerId: r.buyer_id }),
            }));
          }
          const rows = await getDb().query<{
            id: string;
            occurred_at_iso: string;
            actor_type: string;
            actor_id: string | null;
            action: string;
            entity_type: string;
            entity_id: string | null;
            summary: string;
            metadata: Row | null;
          }>(pgSql`
            SELECT
              id,
              to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS occurred_at_iso,
              actor_type, actor_id, action, entity_type, entity_id, summary, metadata
            FROM ${pgTable('admin_activity_events', schema)}
            ORDER BY id ASC
          `);
          return rows.map((r) => ({
            _id: new Types.ObjectId(r.id),
            occurred_at: new Date(r.occurred_at_iso),
            actor_type: r.actor_type,
            ...(r.actor_id === null ? {} : { actor_id: r.actor_id }),
            action: r.action,
            entity_type: r.entity_type,
            ...(r.entity_id === null ? {} : { entity_id: r.entity_id }),
            summary: r.summary,
            ...(r.metadata === null ? {} : { metadata: r.metadata }),
          }));
        },
        set: async (collection, id, fields) => {
          const hex =
            id instanceof Types.ObjectId
              ? id.toHexString().toLowerCase()
              : String(id).toLowerCase();
          if (collection === 'events') {
            if (
              Object.prototype.hasOwnProperty.call(fields, 'metadata.market')
            ) {
              await getDb().execute(pgSql`
                UPDATE ${pgTable('admin_activity_events', schema)}
                SET metadata = jsonb_set(
                  COALESCE(metadata, '{}'::jsonb),
                  '{market}',
                  ${JSON.stringify(fields['metadata.market'])}::jsonb,
                  true
                )
                WHERE id = ${hex}
              `);
            }
            return;
          }
          const existing = await new PostgresTransactionsAdapter(
            getPool(),
            schema,
          ).findTransaction(
            collection === 'conversions' ? 'conversion' : 'withdrawal',
            hex,
          );
          if (!existing) return;
          const merged = { ...existing, ...fields };
          if (collection === 'conversions') {
            await upsertConversion(getDb(), schema, merged, ++convSeq);
          } else {
            await upsertWithdrawal(getDb(), schema, merged);
          }
        },
      };
      return () => h;
    };

    describe('default database TimeZone', () => {
      describeTransactionsPortContract(
        'PostgreSQL',
        makeHarness(
          () => pool,
          () => db,
        ),
      );
    });

    describeZones(`with database TimeZone ${ZONE}`, () => {
      let zonedPool: Pool;
      let zonedDb: PgQueryExecutor;
      let database: string;
      const previousTz = process.env.TZ;

      beforeAll(async () => {
        const res = await pool.query(
          'SELECT quote_ident(current_database()) AS name',
        );
        database = (res.rows[0] as { name: string }).name;
        await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
        process.env.TZ = ZONE;
        zonedPool = server.newPool(4);
        zonedDb = toPgExecutor(zonedPool);
      });

      afterAll(async () => {
        if (previousTz === undefined) delete process.env.TZ;
        else process.env.TZ = previousTz;
        if (database) {
          await server
            .newPool(1)
            .query(`ALTER DATABASE ${database} RESET TimeZone`);
        }
      });

      describeTransactionsPortContract(
        `PostgreSQL (${ZONE})`,
        makeHarness(
          () => zonedPool,
          () => zonedDb,
        ),
      );
    });
  },
);
