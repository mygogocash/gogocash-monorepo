import { Types } from 'mongoose';

import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';

import {
  WithdrawalDetailPort,
  type WithdrawalCompanionRow,
  type WithdrawalDetailRow,
} from './withdrawal-detail.port';

const HEX_24 = /^[0-9a-f]{24}$/i;

type WithdrawalSqlRow = {
  id: string;
  user_id: string;
  user_id_kind: string | null;
  user_id_raw: unknown;
  parent_withdraw_id: string | null;
  parent_withdraw_id_kind: string | null;
  parent_withdraw_id_raw: unknown;
  market: string | null;
  market_is_null: boolean | null;
  status: string;
  method: string;
  currency: string;
  amount_total: string;
  amount_total_raw: unknown;
  amount_net: string;
  amount_net_kind: string | null;
  amount_net_raw: unknown;
  created_at_iso: string | null;
  created_at_kind: string | null;
  created_at_raw: unknown;
  updated_at_iso: string | null;
  updated_at_kind: string | null;
  updated_at_raw: unknown;
  flagged: boolean | null;
  flagged_kind: string | null;
  flagged_raw: unknown;
  rejection_code: string | null;
  withdraw_mode: string | null;
  payout_correction_fields: string[] | null;
  payout_correction_expires_at_iso: string | null;
  stored_absent_keys: string[] | null;
  stored_null_keys: string[] | null;
  extra: Record<string, unknown> | null;
};

type CompanionSqlRow = {
  amount_total: string;
  amount_total_raw: unknown;
  stored_absent_keys: string[] | null;
  stored_null_keys: string[] | null;
  extra: Record<string, unknown> | null;
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

/**
 * Restores `$oid` / `$date` markers and turns every ObjectId marker inside
 * id fields (`_id`, `id`, `user_id`, `parent_withdraw_id`) into 24-hex text.
 */
function decodeIdsAsText(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(decodeIdsAsText);
  if (isPlainObject(value)) {
    if (typeof value.$oid === 'string' && Object.keys(value).length === 1) {
      return value.$oid.toLowerCase();
    }
    if (typeof value.$date === 'string' && Object.keys(value).length === 1) {
      return new Date(value.$date);
    }
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, decodeIdsAsText(v)]),
    );
  }
  return value;
}

function encodeValueWithMarkers(value: unknown): unknown {
  if (value instanceof Types.ObjectId) {
    return { $oid: value.toHexString().toLowerCase() };
  }
  if (value instanceof Date) {
    return { $date: value.toISOString() };
  }
  if (Array.isArray(value)) {
    return value.map(encodeValueWithMarkers);
  }
  if (isPlainObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, encodeValueWithMarkers(v)]),
    );
  }
  return value;
}

function decodeValueWithMarkers(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(decodeValueWithMarkers);
  if (isPlainObject(value)) {
    if (typeof value.$oid === 'string' && Object.keys(value).length === 1) {
      return new Types.ObjectId(value.$oid);
    }
    if (typeof value.$date === 'string' && Object.keys(value).length === 1) {
      return new Date(value.$date);
    }
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, decodeValueWithMarkers(v)]),
    );
  }
  return value;
}

function readExtra(extra: unknown): Record<string, unknown> {
  return isPlainObject(extra) ? extra : {};
}

function readAbsentAndNullSets(
  storedAbsent: string[] | null,
  storedNull: string[] | null,
  extra: Record<string, unknown>,
): { absents: Set<string>; nulls: Set<string> } {
  const extraAbsents = Array.isArray(extra.__absent_keys)
    ? (extra.__absent_keys as string[])
    : [];
  const extraNulls = Array.isArray(extra.__null_keys)
    ? (extra.__null_keys as string[])
    : [];
  return {
    absents: new Set([...(storedAbsent ?? []), ...extraAbsents]),
    nulls: new Set([...(storedNull ?? []), ...extraNulls]),
  };
}

function decodeDetailRow(row: WithdrawalSqlRow): WithdrawalDetailRow {
  const extra = readExtra(row.extra);
  const { absents, nulls } = readAbsentAndNullSets(
    row.stored_absent_keys,
    row.stored_null_keys,
    extra,
  );
  const rawFields = isPlainObject(extra.__raw_fields) ? extra.__raw_fields : {};

  const out: Record<string, unknown> = {
    _id: row.id.toLowerCase(),
  };

  if (Object.prototype.hasOwnProperty.call(extra, '__doc_id')) {
    out.id = decodeIdsAsText(extra.__doc_id);
  }

  if (!absents.has('user_id')) {
    if (nulls.has('user_id') || row.user_id_kind === 'null') {
      out.user_id = null;
    } else if (row.user_id_kind === 'raw' && row.user_id_raw !== null) {
      out.user_id = decodeIdsAsText(row.user_id_raw);
    } else if (row.user_id_kind === 'string' && row.user_id_raw !== null) {
      out.user_id = decodeIdsAsText(row.user_id_raw);
    } else {
      out.user_id = row.user_id.toLowerCase();
    }
  }

  if (!absents.has('parent_withdraw_id')) {
    if (
      nulls.has('parent_withdraw_id') ||
      row.parent_withdraw_id_kind === 'null'
    ) {
      out.parent_withdraw_id = null;
    } else if (
      (row.parent_withdraw_id_kind === 'raw' ||
        row.parent_withdraw_id_kind === 'string') &&
      row.parent_withdraw_id_raw !== null
    ) {
      out.parent_withdraw_id = decodeIdsAsText(row.parent_withdraw_id_raw);
    } else if (row.parent_withdraw_id !== null) {
      out.parent_withdraw_id = row.parent_withdraw_id.toLowerCase();
    }
  }

  if (!absents.has('market')) {
    if (nulls.has('market') || row.market_is_null === true) {
      out.market = null;
    } else if (Object.prototype.hasOwnProperty.call(rawFields, 'market')) {
      out.market = decodeValueWithMarkers(rawFields.market);
    } else if (row.market !== null) {
      out.market = row.market;
    }
  }

  if (!absents.has('status')) {
    if (nulls.has('status')) {
      out.status = null;
    } else if (Object.prototype.hasOwnProperty.call(rawFields, 'status')) {
      out.status = decodeValueWithMarkers(rawFields.status);
    } else {
      out.status = row.status;
    }
  }

  if (!absents.has('method')) {
    if (nulls.has('method')) {
      out.method = null;
    } else if (Object.prototype.hasOwnProperty.call(rawFields, 'method')) {
      out.method = decodeValueWithMarkers(rawFields.method);
    } else {
      out.method = row.method;
    }
  }

  if (!absents.has('currency')) {
    if (nulls.has('currency')) {
      out.currency = null;
    } else if (Object.prototype.hasOwnProperty.call(rawFields, 'currency')) {
      out.currency = decodeValueWithMarkers(rawFields.currency);
    } else {
      out.currency = row.currency;
    }
  }

  if (!absents.has('amount_total')) {
    if (nulls.has('amount_total')) {
      out.amount_total = null;
    } else if (row.amount_total_raw !== null) {
      out.amount_total = decodeValueWithMarkers(row.amount_total_raw);
    } else {
      out.amount_total = Number(row.amount_total);
    }
  }

  if (!absents.has('amount_net')) {
    if (nulls.has('amount_net')) {
      out.amount_net = null;
    } else if (row.amount_net_kind === 'raw' && row.amount_net_raw !== null) {
      out.amount_net = decodeValueWithMarkers(row.amount_net_raw);
    } else {
      out.amount_net = Number(row.amount_net);
    }
  }

  if (!absents.has('createdAt')) {
    if (nulls.has('createdAt') || row.created_at_kind === 'null') {
      out.createdAt = null;
    } else if (row.created_at_kind === 'raw' && row.created_at_raw !== null) {
      out.createdAt = decodeValueWithMarkers(row.created_at_raw);
    } else if (row.created_at_iso !== null) {
      out.createdAt = new Date(row.created_at_iso);
    }
  }

  if (Object.prototype.hasOwnProperty.call(extra, '__snake_created_at')) {
    out.created_at = decodeValueWithMarkers(extra.__snake_created_at);
  }

  if (!absents.has('updatedAt')) {
    if (nulls.has('updatedAt') || row.updated_at_kind === 'null') {
      out.updatedAt = null;
    } else if (row.updated_at_kind === 'raw' && row.updated_at_raw !== null) {
      out.updatedAt = decodeValueWithMarkers(row.updated_at_raw);
    } else if (row.updated_at_iso !== null) {
      out.updatedAt = new Date(row.updated_at_iso);
    }
  }

  if (Object.prototype.hasOwnProperty.call(extra, '__snake_updated_at')) {
    out.updated_at = decodeValueWithMarkers(extra.__snake_updated_at);
  }

  if (!absents.has('flagged')) {
    if (nulls.has('flagged') || row.flagged_kind === 'null') {
      out.flagged = null;
    } else if (row.flagged_kind === 'raw' && row.flagged_raw !== null) {
      out.flagged = decodeValueWithMarkers(row.flagged_raw);
    } else if (row.flagged !== null) {
      out.flagged = row.flagged;
    }
  }

  if (!absents.has('rejection_code')) {
    if (nulls.has('rejection_code')) {
      out.rejection_code = null;
    } else if (
      Object.prototype.hasOwnProperty.call(rawFields, 'rejection_code')
    ) {
      out.rejection_code = decodeValueWithMarkers(rawFields.rejection_code);
    } else if (row.rejection_code !== null) {
      out.rejection_code = row.rejection_code;
    }
  }

  if (!absents.has('withdraw_mode')) {
    if (nulls.has('withdraw_mode')) {
      out.withdraw_mode = null;
    } else if (
      Object.prototype.hasOwnProperty.call(rawFields, 'withdraw_mode')
    ) {
      out.withdraw_mode = decodeValueWithMarkers(rawFields.withdraw_mode);
    } else if (row.withdraw_mode !== null) {
      out.withdraw_mode = row.withdraw_mode;
    }
  }

  if (!absents.has('payout_correction_fields')) {
    if (nulls.has('payout_correction_fields')) {
      out.payout_correction_fields = null;
    } else if (
      Object.prototype.hasOwnProperty.call(
        rawFields,
        'payout_correction_fields',
      )
    ) {
      out.payout_correction_fields = decodeValueWithMarkers(
        rawFields.payout_correction_fields,
      );
    } else if (row.payout_correction_fields !== null) {
      out.payout_correction_fields = row.payout_correction_fields;
    }
  }

  if (!absents.has('payout_correction_expires_at')) {
    if (nulls.has('payout_correction_expires_at')) {
      out.payout_correction_expires_at = null;
    } else if (
      Object.prototype.hasOwnProperty.call(
        rawFields,
        'payout_correction_expires_at',
      )
    ) {
      out.payout_correction_expires_at = decodeValueWithMarkers(
        rawFields.payout_correction_expires_at,
      );
    } else if (row.payout_correction_expires_at_iso !== null) {
      out.payout_correction_expires_at = new Date(
        row.payout_correction_expires_at_iso,
      );
    }
  }

  return out as WithdrawalDetailRow;
}

function decodeCompanionRow(row: CompanionSqlRow): WithdrawalCompanionRow {
  const extra = readExtra(row.extra);
  const { absents, nulls } = readAbsentAndNullSets(
    row.stored_absent_keys,
    row.stored_null_keys,
    extra,
  );
  if (absents.has('amount_total')) {
    return {};
  }
  if (nulls.has('amount_total')) {
    return { amount_total: null };
  }
  if (row.amount_total_raw !== null) {
    return { amount_total: decodeValueWithMarkers(row.amount_total_raw) };
  }
  return { amount_total: Number(row.amount_total) };
}

/**
 * Inserts a synthetic withdrawal row into `withdraws` preserving exact
 * field presence, ObjectId vs string id distinction, and snake/camel dates
 * for PG contract suites.
 */
export async function insertWithdrawalDetailRow(
  db: PgQueryExecutor,
  schema: string,
  row: Record<string, unknown>,
): Promise<void> {
  const has = (k: string) => Object.prototype.hasOwnProperty.call(row, k);
  const idRaw = row._id;
  const idHex =
    idRaw instanceof Types.ObjectId
      ? idRaw.toHexString().toLowerCase()
      : String(idRaw).toLowerCase();
  const idKind = idRaw instanceof Types.ObjectId ? 'objectid' : 'string';

  const absentKeys: string[] = [];
  const nullKeys: string[] = [];
  const extra: Record<string, unknown> = {};
  const rawFields: Record<string, unknown> = {};

  if (has('id')) {
    extra.__doc_id = encodeValueWithMarkers(row.id);
  }
  if (has('created_at')) {
    extra.__snake_created_at = encodeValueWithMarkers(row.created_at);
  }
  if (has('updated_at')) {
    extra.__snake_updated_at = encodeValueWithMarkers(row.updated_at);
  }

  let userIdHex = '000000000000000000000000';
  let userIdKind: string | null = null;
  let userIdRaw: unknown = null;
  if (!has('user_id')) {
    absentKeys.push('user_id');
  } else if (row.user_id === null) {
    nullKeys.push('user_id');
    userIdKind = 'null';
  } else if (row.user_id instanceof Types.ObjectId) {
    userIdHex = row.user_id.toHexString().toLowerCase();
    userIdKind = 'objectid';
  } else {
    userIdKind = typeof row.user_id === 'string' ? 'string' : 'raw';
    userIdRaw = encodeValueWithMarkers(row.user_id);
  }

  let parentHex: string | null = null;
  let parentKind: string | null = null;
  let parentRaw: unknown = null;
  if (!has('parent_withdraw_id')) {
    absentKeys.push('parent_withdraw_id');
  } else if (row.parent_withdraw_id === null) {
    nullKeys.push('parent_withdraw_id');
    parentKind = 'null';
  } else if (row.parent_withdraw_id instanceof Types.ObjectId) {
    parentHex = row.parent_withdraw_id.toHexString().toLowerCase();
    parentKind = 'objectid';
  } else {
    parentKind = typeof row.parent_withdraw_id === 'string' ? 'string' : 'raw';
    parentRaw = encodeValueWithMarkers(row.parent_withdraw_id);
  }

  let marketVal: string | null = null;
  let marketIsNull: boolean | null = null;
  if (!has('market')) {
    absentKeys.push('market');
  } else if (row.market === null) {
    nullKeys.push('market');
    marketIsNull = true;
  } else if (typeof row.market === 'string') {
    marketVal = row.market;
  } else {
    rawFields.market = encodeValueWithMarkers(row.market);
  }

  const readRequiredText = (field: string, fallback: string): string => {
    if (!has(field)) {
      absentKeys.push(field);
      return fallback;
    }
    if (row[field] === null) {
      nullKeys.push(field);
      return fallback;
    }
    if (typeof row[field] === 'string') {
      return row[field] as string;
    }
    rawFields[field] = encodeValueWithMarkers(row[field]);
    return fallback;
  };

  const statusVal = readRequiredText('status', 'pending');
  const methodVal = readRequiredText('method', 'bank_transfer');
  const currencyVal = readRequiredText('currency', 'THB');

  let amountTotalVal = 0;
  let amountTotalRaw: unknown = null;
  if (!has('amount_total')) {
    absentKeys.push('amount_total');
  } else if (row.amount_total === null) {
    nullKeys.push('amount_total');
  } else if (
    typeof row.amount_total === 'number' &&
    Number.isFinite(row.amount_total)
  ) {
    amountTotalVal = row.amount_total;
  } else {
    amountTotalRaw = encodeValueWithMarkers(row.amount_total);
  }

  let amountNetVal = 0;
  let amountNetKind: string | null = null;
  let amountNetRaw: unknown = null;
  if (!has('amount_net')) {
    absentKeys.push('amount_net');
  } else if (row.amount_net === null) {
    nullKeys.push('amount_net');
  } else if (
    typeof row.amount_net === 'number' &&
    Number.isFinite(row.amount_net)
  ) {
    amountNetVal = row.amount_net;
  } else {
    amountNetKind = 'raw';
    amountNetRaw = encodeValueWithMarkers(row.amount_net);
  }

  let createdAtIso: string | null = null;
  let createdAtKind: string | null = null;
  let createdAtRaw: unknown = null;
  if (!has('createdAt')) {
    absentKeys.push('createdAt');
  } else if (row.createdAt === null) {
    nullKeys.push('createdAt');
    createdAtKind = 'null';
  } else if (row.createdAt instanceof Date) {
    createdAtIso = row.createdAt.toISOString();
  } else {
    createdAtKind = 'raw';
    createdAtRaw = encodeValueWithMarkers(row.createdAt);
  }

  let updatedAtIso: string | null = null;
  let updatedAtKind: string | null = null;
  let updatedAtRaw: unknown = null;
  if (!has('updatedAt')) {
    absentKeys.push('updatedAt');
  } else if (row.updatedAt === null) {
    nullKeys.push('updatedAt');
    updatedAtKind = 'null';
  } else if (row.updatedAt instanceof Date) {
    updatedAtIso = row.updatedAt.toISOString();
  } else {
    updatedAtKind = 'raw';
    updatedAtRaw = encodeValueWithMarkers(row.updatedAt);
  }

  let flaggedVal: boolean | null = null;
  let flaggedKind: string | null = null;
  let flaggedRaw: unknown = null;
  if (!has('flagged')) {
    absentKeys.push('flagged');
  } else if (row.flagged === null) {
    nullKeys.push('flagged');
    flaggedKind = 'null';
  } else if (typeof row.flagged === 'boolean') {
    flaggedVal = row.flagged;
  } else {
    flaggedKind = 'raw';
    flaggedRaw = encodeValueWithMarkers(row.flagged);
  }

  const readOptionalText = (field: string): string | null => {
    if (!has(field)) {
      absentKeys.push(field);
      return null;
    }
    if (row[field] === null) {
      nullKeys.push(field);
      return null;
    }
    if (typeof row[field] === 'string') {
      return row[field] as string;
    }
    rawFields[field] = encodeValueWithMarkers(row[field]);
    return null;
  };

  const rejectionCodeVal = readOptionalText('rejection_code');
  const withdrawModeVal = readOptionalText('withdraw_mode');

  let correctionFieldsVal: string[] | null = null;
  if (!has('payout_correction_fields')) {
    absentKeys.push('payout_correction_fields');
  } else if (row.payout_correction_fields === null) {
    nullKeys.push('payout_correction_fields');
  } else if (
    Array.isArray(row.payout_correction_fields) &&
    row.payout_correction_fields.every((v) => typeof v === 'string')
  ) {
    correctionFieldsVal = row.payout_correction_fields as string[];
  } else {
    rawFields.payout_correction_fields = encodeValueWithMarkers(
      row.payout_correction_fields,
    );
  }

  let correctionExpiresIso: string | null = null;
  if (!has('payout_correction_expires_at')) {
    absentKeys.push('payout_correction_expires_at');
  } else if (row.payout_correction_expires_at === null) {
    nullKeys.push('payout_correction_expires_at');
  } else if (row.payout_correction_expires_at instanceof Date) {
    correctionExpiresIso = row.payout_correction_expires_at.toISOString();
  } else {
    rawFields.payout_correction_expires_at = encodeValueWithMarkers(
      row.payout_correction_expires_at,
    );
  }

  const voidedIso =
    row.mycashback_voided_at instanceof Date
      ? row.mycashback_voided_at.toISOString()
      : null;

  if (Object.keys(rawFields).length > 0) {
    extra.__raw_fields = rawFields;
  }

  const table = pgTable('withdraws', schema);
  await db.execute(pgSql`
    INSERT INTO ${table} (
      id, id_kind, user_id, user_id_kind, user_id_raw,
      parent_withdraw_id, parent_withdraw_id_kind, parent_withdraw_id_raw,
      market, market_is_null, status, method, currency,
      amount_total, amount_total_raw, amount_net, amount_net_kind, amount_net_raw,
      percent_fee, conversion_id,
      created_at, created_at_kind, created_at_raw,
      updated_at, updated_at_kind, updated_at_raw,
      flagged, flagged_kind, flagged_raw,
      rejection_code, withdraw_mode,
      payout_correction_fields, payout_correction_expires_at,
      mycashback_voided_at,
      stored_absent_keys, stored_null_keys, extra
    ) VALUES (
      ${idHex}, ${idKind},
      ${userIdHex}, ${userIdKind}, ${userIdRaw === null ? null : JSON.stringify(userIdRaw)}::jsonb,
      ${parentHex}, ${parentKind}, ${parentRaw === null ? null : JSON.stringify(parentRaw)}::jsonb,
      ${marketVal}, ${marketIsNull}, ${statusVal}, ${methodVal}, ${currencyVal},
      ${amountTotalVal}, ${amountTotalRaw === null ? null : JSON.stringify(amountTotalRaw)}::jsonb,
      ${amountNetVal}, ${amountNetKind}, ${amountNetRaw === null ? null : JSON.stringify(amountNetRaw)}::jsonb,
      0, '{}'::bigint[],
      ${createdAtIso}::timestamptz, ${createdAtKind}, ${createdAtRaw === null ? null : JSON.stringify(createdAtRaw)}::jsonb,
      ${updatedAtIso}::timestamptz, ${updatedAtKind}, ${updatedAtRaw === null ? null : JSON.stringify(updatedAtRaw)}::jsonb,
      ${flaggedVal}, ${flaggedKind}, ${flaggedRaw === null ? null : JSON.stringify(flaggedRaw)}::jsonb,
      ${rejectionCodeVal}, ${withdrawModeVal},
      ${correctionFieldsVal}, ${correctionExpiresIso}::timestamptz,
      ${voidedIso}::timestamptz,
      ${absentKeys}, ${nullKeys}, ${JSON.stringify(extra)}::jsonb
    )
  `);
}

/**
 * Direct-`pg` Postgres adapter for {@link WithdrawalDetailPort} (`#6402 Part 6`),
 * backed by `withdraws` (`0007` + `0055` + `0059`). Never selects payout details.
 */
export class PostgresWithdrawalDetailAdapter extends WithdrawalDetailPort {
  private readonly db: PgQueryExecutor;
  private readonly withdraws: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.withdraws = pgTable('withdraws', schema);
  }

  async findWithdrawal(id: string): Promise<WithdrawalDetailRow | null> {
    if (!HEX_24.test(id)) {
      return null;
    }
    const hex = id.toLowerCase();
    const row = await this.db.queryOne<WithdrawalSqlRow>(pgSql`
      SELECT
        id,
        user_id, user_id_kind, user_id_raw,
        parent_withdraw_id, parent_withdraw_id_kind, parent_withdraw_id_raw,
        market, market_is_null,
        status, method, currency,
        amount_total, amount_total_raw,
        amount_net, amount_net_kind, amount_net_raw,
        to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at_iso,
        created_at_kind, created_at_raw,
        to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at_iso,
        updated_at_kind, updated_at_raw,
        flagged, flagged_kind, flagged_raw,
        rejection_code, withdraw_mode,
        payout_correction_fields,
        to_char(payout_correction_expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS payout_correction_expires_at_iso,
        stored_absent_keys, stored_null_keys, extra
      FROM ${this.withdraws}
      WHERE id = ${hex}
        AND (id_kind IS NULL OR id_kind = 'objectid')
      LIMIT 1
    `);
    return row ? decodeDetailRow(row) : null;
  }

  async findLiveCompanion(
    parentId: string,
  ): Promise<WithdrawalCompanionRow | null> {
    if (!HEX_24.test(parentId)) {
      return null;
    }
    const hex = parentId.toLowerCase();
    const row = await this.db.queryOne<CompanionSqlRow>(pgSql`
      SELECT
        amount_total, amount_total_raw,
        stored_absent_keys, stored_null_keys, extra
      FROM ${this.withdraws}
      WHERE parent_withdraw_id = ${hex}
        AND (parent_withdraw_id_kind IS NULL OR parent_withdraw_id_kind = 'objectid')
        AND mycashback_voided_at IS NULL
      LIMIT 1
    `);
    return row ? decodeCompanionRow(row) : null;
  }
}
