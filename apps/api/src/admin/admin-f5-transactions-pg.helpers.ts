import { Types } from 'mongoose';
import type { Pool } from 'pg';

import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgQueryExecutor,
} from 'src/data-access/postgres/pg-sql';

import { insertPgAdminUser } from './admin-f5-pg-recording-kit';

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

function encodeUserIdField(
  row: Row,
  absent: string[],
  nulls: string[],
): { hex: string | null; kind: string | null; raw: unknown } {
  if (!Object.prototype.hasOwnProperty.call(row, 'user_id')) {
    absent.push('user_id');
    return { hex: null, kind: null, raw: null };
  }
  const value = row.user_id;
  if (value === null) {
    nulls.push('user_id');
    return { hex: null, kind: 'null', raw: null };
  }
  if (value instanceof Types.ObjectId) {
    return {
      hex: value.toHexString().toLowerCase(),
      kind: 'objectid',
      raw: null,
    };
  }
  if (typeof value === 'string' && /^[0-9a-f]{24}$/i.test(value)) {
    return { hex: value.toLowerCase(), kind: 'string', raw: null };
  }
  return { hex: null, kind: 'raw', raw: encodeWithMarkers(value) };
}

function encodeFlaggedField(
  row: Row,
  absent: string[],
  nulls: string[],
): { val: boolean | null; kind: string | null; raw: string | null } {
  if (!Object.prototype.hasOwnProperty.call(row, 'flagged')) {
    absent.push('flagged');
    return { val: null, kind: null, raw: null };
  }
  if (row.flagged === null) {
    nulls.push('flagged');
    return { val: null, kind: 'null', raw: null };
  }
  if (typeof row.flagged === 'boolean') {
    return { val: row.flagged, kind: null, raw: null };
  }
  return {
    val: null,
    kind: typeof row.flagged === 'number' ? 'number' : 'string',
    raw: JSON.stringify(encodeWithMarkers(row.flagged)),
  };
}

function encodeDateField(
  row: Row,
  field: string,
  absent: string[],
  nulls: string[],
): string | null {
  if (!Object.prototype.hasOwnProperty.call(row, field)) {
    absent.push(field);
    return null;
  }
  if (row[field] === null) {
    nulls.push(field);
    return null;
  }
  return row[field] instanceof Date ? row[field].toISOString() : null;
}

async function insertPgConversion(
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
  const userId = encodeUserIdField(row, absent, nulls);
  const flagged = encodeFlaggedField(row, absent, nulls);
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

  const createdIso = encodeDateField(row, 'createdAt', absent, nulls);
  const updatedIso = encodeDateField(row, 'updatedAt', absent, nulls);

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
      ${userId.hex}, ${userId.kind}, ${userId.raw === null ? null : JSON.stringify(userId.raw)}::jsonb,
      ${convStatus.val ?? ''}, ${convStatus.raw}::jsonb, ${dtIso}::timestamptz,
      ${currency.val ?? ''}, ${saleVal}, ${payoutVal},
      ${flagged.val}, ${flagged.kind}, ${flagged.raw}::jsonb,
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
  `);
}

async function insertPgWithdrawal(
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

  const userId = encodeUserIdField(row, absent, nulls);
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

  const flagged = encodeFlaggedField(row, absent, nulls);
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

  const createdIso = encodeDateField(row, 'createdAt', absent, nulls);
  const updatedIso = encodeDateField(row, 'updatedAt', absent, nulls);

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
      ${idHex}, ${idKind}, ${userId.hex ?? '000000000000000000000000'}, ${userId.kind},
      ${userId.raw === null ? null : JSON.stringify(userId.raw)}::jsonb,
      ${acctName.present && !nulls.includes('account_name') ? acctName.val : null},
      ${bankName.present && !nulls.includes('bank_name') ? bankName.val : null},
      ${amountTotalVal}, ${amountNetVal}, ${percentFeeVal},
      ${status.val ?? 'pending'}, ${status.present ? status.kind : null},
      ${status.present ? status.raw : null}::jsonb,
      ${method.val ?? 'bank_transfer'}, '{}'::bigint[], ${currency.val ?? 'THB'},
      ${market.present && !nulls.includes('market') ? market.val : null},
      ${marketIsNull},
      ${flagged.val}, ${flagged.kind}, ${flagged.raw}::jsonb,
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
  `);
}

async function insertPgMyCashbackAccount(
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

export async function replacePgTransactionSeeds(
  pool: Pool,
  schema: string,
  seeds: {
    conversions: Row[];
    withdrawals: Row[];
    accounts: Row[];
    users: Row[];
  },
): Promise<void> {
  const exec = toPgExecutor(pool);
  await pool.query(
    `TRUNCATE TABLE "${schema}".conversions, "${schema}".withdraws, "${schema}".user_mycashbacks, "${schema}".users, "${schema}".admin_activity_events CASCADE`,
  );
  let seq = 0;
  for (const row of seeds.conversions) {
    seq += 1;
    await insertPgConversion(exec, schema, row, seq);
  }
  for (const row of seeds.withdrawals) {
    await insertPgWithdrawal(exec, schema, row);
  }
  for (const row of seeds.accounts) {
    await insertPgMyCashbackAccount(exec, schema, row);
  }
  for (const row of seeds.users) {
    await insertPgAdminUser(pool, schema, row);
  }
}
