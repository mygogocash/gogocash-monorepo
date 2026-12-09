import { Types } from 'mongoose';
import type { Pool } from 'pg';

import {
  pgJoin,
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgQueryExecutor,
  type PgRawSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import {
  isPostgresUniqueViolation,
  postgresDuplicateIn,
  postgresExecutorOf,
} from 'src/data-access/postgres/transaction.postgres.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { BRAND_TERMS_SCOPES } from 'src/withdraw/brand-terms-versions';

import {
  AdminMoneyPort,
  type FeeRateFields,
  type FeeRateRow,
  type FeeTermsVersionRecord,
} from './admin-money.port';

const OBJECT_ID_HEX = /^[0-9a-fA-F]{24}$/;
const NUMERIC_STRING = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const TERMS_SCOPES = new Set<string>(BRAND_TERMS_SCOPES);

const FEE_RATES_SELECT = pgRaw(
  `id,
   system::text AS system, system_stored, system_kind, system_raw,
   store::text AS store, store_kind, store_raw,
   minimum_withdraw::text AS minimum_withdraw, minimum_withdraw_kind, minimum_withdraw_raw,
   minimum_withdraw_thb::text AS minimum_withdraw_thb, minimum_withdraw_thb_kind, minimum_withdraw_thb_raw,
   minimum_withdraw_usd::text AS minimum_withdraw_usd, minimum_withdraw_usd_kind, minimum_withdraw_usd_raw,
   fee_withdraw_thb::text AS fee_withdraw_thb, fee_withdraw_thb_kind, fee_withdraw_thb_raw,
   fee_withdraw_usd::text AS fee_withdraw_usd, fee_withdraw_usd_kind, fee_withdraw_usd_raw,
   max_cap::text AS max_cap, max_cap_stored, max_cap_kind, max_cap_raw,
   withdraw_regions,
   global_max_cap_mode,
   global_max_cap_percent::text AS global_max_cap_percent, global_max_cap_percent_kind, global_max_cap_percent_raw,
   global_max_cap_amount::text AS global_max_cap_amount, global_max_cap_amount_kind, global_max_cap_amount_raw,
   global_max_cap_currency,
   global_withdraw_fee::text AS global_withdraw_fee, global_withdraw_fee_kind, global_withdraw_fee_raw,
   global_minimum_withdraw::text AS global_minimum_withdraw, global_minimum_withdraw_kind, global_minimum_withdraw_raw,
   global_withdraw_currency,
   withdraw_processing_days_min,
   withdraw_processing_days_max,
   referral_bonus_percent::text AS referral_bonus_percent, referral_bonus_percent_stored, referral_bonus_percent_kind, referral_bonus_percent_raw,
   extra,
   to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at_utc,
   to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at_utc`,
);

type FeeRateSqlRow = {
  id: string;
  system: string | null;
  system_stored: boolean | null;
  system_kind: string | null;
  system_raw: string | null;
  store: string | null;
  store_kind: string | null;
  store_raw: string | null;
  minimum_withdraw: string | null;
  minimum_withdraw_kind: string | null;
  minimum_withdraw_raw: string | null;
  minimum_withdraw_thb: string | null;
  minimum_withdraw_thb_kind: string | null;
  minimum_withdraw_thb_raw: string | null;
  minimum_withdraw_usd: string | null;
  minimum_withdraw_usd_kind: string | null;
  minimum_withdraw_usd_raw: string | null;
  fee_withdraw_thb: string | null;
  fee_withdraw_thb_kind: string | null;
  fee_withdraw_thb_raw: string | null;
  fee_withdraw_usd: string | null;
  fee_withdraw_usd_kind: string | null;
  fee_withdraw_usd_raw: string | null;
  max_cap: string | null;
  max_cap_stored: boolean | null;
  max_cap_kind: string | null;
  max_cap_raw: string | null;
  withdraw_regions: unknown;
  global_max_cap_mode: string | null;
  global_max_cap_percent: string | null;
  global_max_cap_percent_kind: string | null;
  global_max_cap_percent_raw: string | null;
  global_max_cap_amount: string | null;
  global_max_cap_amount_kind: string | null;
  global_max_cap_amount_raw: string | null;
  global_max_cap_currency: string | null;
  global_withdraw_fee: string | null;
  global_withdraw_fee_kind: string | null;
  global_withdraw_fee_raw: string | null;
  global_minimum_withdraw: string | null;
  global_minimum_withdraw_kind: string | null;
  global_minimum_withdraw_raw: string | null;
  global_withdraw_currency: string | null;
  withdraw_processing_days_min: number | null;
  withdraw_processing_days_max: number | null;
  referral_bonus_percent: string | null;
  referral_bonus_percent_stored: boolean | null;
  referral_bonus_percent_kind: string | null;
  referral_bonus_percent_raw: string | null;
  extra: unknown;
  created_at_utc: string | null;
  updated_at_utc: string | null;
};

const STORED_DECIMAL_FIELDS = [
  'system',
  'max_cap',
  'referral_bonus_percent',
] as const;

const UNSTORED_DECIMAL_FIELDS = [
  'store',
  'minimum_withdraw',
  'minimum_withdraw_thb',
  'minimum_withdraw_usd',
  'fee_withdraw_thb',
  'fee_withdraw_usd',
  'global_max_cap_percent',
  'global_max_cap_amount',
  'global_withdraw_fee',
  'global_minimum_withdraw',
] as const;

const DECLARED_FEE_RATE_KEYS = new Set<string>([
  '_id',
  ...STORED_DECIMAL_FIELDS,
  ...UNSTORED_DECIMAL_FIELDS,
  'withdraw_regions',
  'global_max_cap_mode',
  'global_max_cap_currency',
  'global_withdraw_currency',
  'withdraw_processing_days_min',
  'withdraw_processing_days_max',
  'createdAt',
  'updatedAt',
]);

const BRAND_TERMS_DECLARED_KEYS = new Set<string>([
  '_id',
  '__v',
  'scope',
  'effective_from',
  'before',
  'after',
  'actor_id',
  'actor_label',
  'actor_role',
  'fee_rate_id',
  'offer_ref',
  'offer_source',
  'offer_id',
  'recorded_at',
]);

function castError(path: string, value: unknown, kind = 'ObjectId'): Error {
  return Object.assign(
    new Error(
      `Cast to ${kind} failed for value "${String(value)}" at path "${path}"`,
    ),
    { name: 'CastError', path, value },
  );
}

function validationError(message: string): Error {
  return Object.assign(new Error(message), { name: 'ValidationError' });
}

function requireObjectIdHex(value: unknown, path = '_id'): string {
  if (value instanceof Types.ObjectId) return value.toHexString();
  if (typeof value === 'string' && OBJECT_ID_HEX.test(value)) {
    return value.toLowerCase();
  }
  throw castError(path, value);
}

function toFiniteNumber(value: unknown, path: string): number {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw validationError(`Invalid number at path "${path}"`);
    }
    return value;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.length > 0 && NUMERIC_STRING.test(trimmed)) {
      const parsed = Number(trimmed);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  throw validationError(`Cast to Number failed at path "${path}"`);
}

function castNumberOrNull(value: unknown, path: string): number | null {
  if (value === null) return null;
  return toFiniteNumber(value, path);
}

function castStringOrNull(
  value: unknown,
  path: string,
  uppercase = false,
): string | null {
  if (value === null) return null;
  if (typeof value === 'object') {
    throw validationError(`Cast to String failed at path "${path}"`);
  }
  const str = String(value);
  return uppercase ? str.toUpperCase() : str;
}

function castDate(value: unknown, path: string): Date {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      throw validationError(`Cast to Date failed at path "${path}"`);
    }
    return value;
  }
  if (typeof value === 'string' || typeof value === 'number') {
    const d = new Date(value);
    if (!Number.isNaN(d.getTime())) return d;
  }
  throw validationError(`Cast to Date failed at path "${path}"`);
}

function decodeDecimalColumn(
  rawVal: string | null,
  kind: string | null,
  rawText: string | null,
  stored: boolean | null | undefined,
  hasStoredMarker: boolean,
): { present: boolean; value: unknown } {
  if (hasStoredMarker) {
    if (stored !== true) return { present: false, value: undefined };
    if (kind === 'text') return { present: true, value: rawText };
    if (kind === 'null') return { present: true, value: null };
    if (rawVal !== null) return { present: true, value: Number(rawVal) };
    return { present: true, value: null };
  }
  if (kind === 'text') return { present: true, value: rawText };
  if (kind === 'null') return { present: true, value: null };
  if (kind === 'number' || rawVal !== null) {
    return { present: true, value: Number(rawVal) };
  }
  return { present: false, value: undefined };
}

function decodeLeanFeeRate(row: FeeRateSqlRow): FeeRateRow {
  const out: Record<string, unknown> = {
    _id: new Types.ObjectId(row.id),
  };
  for (const key of STORED_DECIMAL_FIELDS) {
    const decoded = decodeDecimalColumn(
      row[key],
      row[`${key}_kind`],
      row[`${key}_raw`],
      row[`${key}_stored`],
      true,
    );
    if (decoded.present) out[key] = decoded.value;
  }
  for (const key of UNSTORED_DECIMAL_FIELDS) {
    const decoded = decodeDecimalColumn(
      row[key],
      row[`${key}_kind`],
      row[`${key}_raw`],
      undefined,
      false,
    );
    if (decoded.present) out[key] = decoded.value;
  }
  if (row.withdraw_regions !== null) {
    out.withdraw_regions = row.withdraw_regions;
  }
  if (row.global_max_cap_mode !== null) {
    out.global_max_cap_mode = row.global_max_cap_mode;
  }
  if (row.global_max_cap_currency !== null) {
    out.global_max_cap_currency = row.global_max_cap_currency;
  }
  if (row.global_withdraw_currency !== null) {
    out.global_withdraw_currency = row.global_withdraw_currency;
  }
  if (row.withdraw_processing_days_min !== null) {
    out.withdraw_processing_days_min = Number(row.withdraw_processing_days_min);
  }
  if (row.withdraw_processing_days_max !== null) {
    out.withdraw_processing_days_max = Number(row.withdraw_processing_days_max);
  }
  if (row.extra && typeof row.extra === 'object' && !Array.isArray(row.extra)) {
    for (const [k, v] of Object.entries(row.extra as Record<string, unknown>)) {
      out[k] = v;
    }
  }
  if (row.created_at_utc !== null) {
    out.createdAt = new Date(row.created_at_utc);
  }
  if (row.updated_at_utc !== null) {
    out.updatedAt = new Date(row.updated_at_utc);
  }
  return out as FeeRateRow;
}

function hydrateDecimalValue(value: unknown): unknown {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.length > 0 && NUMERIC_STRING.test(trimmed)) {
      return Number(trimmed);
    }
  }
  return value;
}

function hydrateRegionRule(entry: unknown): unknown {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry;
  const src = entry as Record<string, unknown>;
  const out: Record<string, unknown> = { ...src };
  if (typeof out.countryCode === 'string') {
    out.countryCode = out.countryCode.toUpperCase();
  }
  if (typeof out.currency === 'string') {
    out.currency = out.currency.toUpperCase();
  }
  if (out.feeWithdraw !== undefined && out.feeWithdraw !== null) {
    out.feeWithdraw = hydrateDecimalValue(out.feeWithdraw);
  }
  if (out.minimumWithdraw !== undefined && out.minimumWithdraw !== null) {
    out.minimumWithdraw = hydrateDecimalValue(out.minimumWithdraw);
  }
  if (out.max_cap_mode === undefined) out.max_cap_mode = 'percent';
  if (out.max_cap_percent === undefined) out.max_cap_percent = 0;
  else if (out.max_cap_percent !== null) {
    out.max_cap_percent = hydrateDecimalValue(out.max_cap_percent);
  }
  if (out.max_cap_amount === undefined) out.max_cap_amount = 0;
  else if (out.max_cap_amount !== null) {
    out.max_cap_amount = hydrateDecimalValue(out.max_cap_amount);
  }
  if (typeof out.max_cap_currency === 'string') {
    out.max_cap_currency = out.max_cap_currency.toUpperCase();
  }
  return out;
}

function decodeHydratedFeeRate(row: FeeRateSqlRow): FeeRateRow {
  const out: Record<string, unknown> = decodeLeanFeeRate(row);
  for (const key of STORED_DECIMAL_FIELDS) {
    if (key in out) out[key] = hydrateDecimalValue(out[key]);
  }
  for (const key of UNSTORED_DECIMAL_FIELDS) {
    if (key in out) out[key] = hydrateDecimalValue(out[key]);
  }
  if (!('withdraw_regions' in out)) {
    out.withdraw_regions = [];
  } else if (Array.isArray(out.withdraw_regions)) {
    out.withdraw_regions = out.withdraw_regions.map(hydrateRegionRule);
  }
  if (!('global_max_cap_mode' in out)) out.global_max_cap_mode = 'percent';
  if (!('global_max_cap_percent' in out)) out.global_max_cap_percent = 0;
  if (!('global_max_cap_amount' in out)) out.global_max_cap_amount = 0;
  if (!('global_max_cap_currency' in out)) {
    out.global_max_cap_currency = 'THB';
  } else if (typeof out.global_max_cap_currency === 'string') {
    out.global_max_cap_currency = out.global_max_cap_currency.toUpperCase();
  }
  if (typeof out.global_withdraw_currency === 'string') {
    out.global_withdraw_currency = out.global_withdraw_currency.toUpperCase();
  }
  if (!('withdraw_processing_days_min' in out)) {
    out.withdraw_processing_days_min = 3;
  }
  if (!('withdraw_processing_days_max' in out)) {
    out.withdraw_processing_days_max = 5;
  }
  if (!('referral_bonus_percent' in out)) {
    out.referral_bonus_percent = 10;
  }
  return out as FeeRateRow;
}

function validateRegionRule(
  entry: unknown,
  idx: number,
): Record<string, unknown> {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    throw validationError(`withdraw_regions.${idx} must be an object`);
  }
  const src = entry as Record<string, unknown>;
  if (src.id === undefined || src.id === null) {
    throw validationError(`withdraw_regions.${idx}.id is required`);
  }
  const id = String(src.id);
  if (src.countryCode === undefined || src.countryCode === null) {
    throw validationError(`withdraw_regions.${idx}.countryCode is required`);
  }
  const countryCode = String(src.countryCode).toUpperCase();
  if (countryCode.length !== 2) {
    throw validationError(
      `withdraw_regions.${idx}.countryCode length must be 2`,
    );
  }
  if (src.currency === undefined || src.currency === null) {
    throw validationError(`withdraw_regions.${idx}.currency is required`);
  }
  const currency = String(src.currency).toUpperCase();
  if (currency.length < 3 || currency.length > 8) {
    throw validationError(
      `withdraw_regions.${idx}.currency length must be 3..8`,
    );
  }
  if (src.feeWithdraw === undefined || src.feeWithdraw === null) {
    throw validationError(`withdraw_regions.${idx}.feeWithdraw is required`);
  }
  const feeWithdraw = toFiniteNumber(
    src.feeWithdraw,
    `withdraw_regions.${idx}.feeWithdraw`,
  );
  if (feeWithdraw < 0) {
    throw validationError(`withdraw_regions.${idx}.feeWithdraw min is 0`);
  }
  if (src.minimumWithdraw === undefined || src.minimumWithdraw === null) {
    throw validationError(
      `withdraw_regions.${idx}.minimumWithdraw is required`,
    );
  }
  const minimumWithdraw = toFiniteNumber(
    src.minimumWithdraw,
    `withdraw_regions.${idx}.minimumWithdraw`,
  );
  if (minimumWithdraw < 0) {
    throw validationError(`withdraw_regions.${idx}.minimumWithdraw min is 0`);
  }
  const mode =
    src.max_cap_mode === undefined ? 'percent' : String(src.max_cap_mode);
  if (mode !== 'percent' && mode !== 'fixed') {
    throw validationError(`withdraw_regions.${idx}.max_cap_mode invalid enum`);
  }
  const maxCapPercent =
    src.max_cap_percent === undefined
      ? 0
      : toFiniteNumber(
          src.max_cap_percent,
          `withdraw_regions.${idx}.max_cap_percent`,
        );
  if (maxCapPercent < 0 || maxCapPercent > 100) {
    throw validationError(
      `withdraw_regions.${idx}.max_cap_percent must be 0..100`,
    );
  }
  const maxCapAmount =
    src.max_cap_amount === undefined
      ? 0
      : toFiniteNumber(
          src.max_cap_amount,
          `withdraw_regions.${idx}.max_cap_amount`,
        );
  if (maxCapAmount < 0) {
    throw validationError(`withdraw_regions.${idx}.max_cap_amount min is 0`);
  }
  const out: Record<string, unknown> = {
    ...src,
    id,
    countryCode,
    currency,
    feeWithdraw,
    minimumWithdraw,
    max_cap_mode: mode,
    max_cap_percent: maxCapPercent,
    max_cap_amount: maxCapAmount,
  };
  if (src.max_cap_currency !== undefined && src.max_cap_currency !== null) {
    const capCur = String(src.max_cap_currency).toUpperCase();
    if (capCur.length < 3 || capCur.length > 8) {
      throw validationError(
        `withdraw_regions.${idx}.max_cap_currency length must be 3..8`,
      );
    }
    out.max_cap_currency = capCur;
  }
  return out;
}

function buildValidatedNewFeeRate(
  fields: FeeRateFields,
  now: Date,
): Record<string, unknown> {
  const idHex =
    fields._id !== undefined
      ? requireObjectIdHex(fields._id)
      : new Types.ObjectId().toHexString();
  const out: Record<string, unknown> = {
    _id: idHex,
    createdAt:
      fields.createdAt !== undefined
        ? castDate(fields.createdAt, 'createdAt')
        : now,
    updatedAt:
      fields.updatedAt !== undefined
        ? castDate(fields.updatedAt, 'updatedAt')
        : now,
    __v: typeof fields.__v === 'number' ? fields.__v : 0,
  };

  for (const key of [
    'system',
    'store',
    'minimum_withdraw',
    'minimum_withdraw_thb',
    'minimum_withdraw_usd',
    'fee_withdraw_thb',
    'fee_withdraw_usd',
    'max_cap',
  ] as const) {
    if (key in fields && fields[key] !== undefined) {
      out[key] = castNumberOrNull(fields[key], key);
    }
  }

  const regionsRaw =
    fields.withdraw_regions === undefined ? [] : fields.withdraw_regions;
  if (!Array.isArray(regionsRaw)) {
    throw validationError('withdraw_regions must be an array');
  }
  out.withdraw_regions = regionsRaw.map((entry, idx) =>
    validateRegionRule(entry, idx),
  );

  const globalMode =
    fields.global_max_cap_mode === undefined
      ? 'percent'
      : String(fields.global_max_cap_mode);
  if (globalMode !== 'percent' && globalMode !== 'fixed') {
    throw validationError('global_max_cap_mode must be percent or fixed');
  }
  out.global_max_cap_mode = globalMode;

  const globalCapPct =
    fields.global_max_cap_percent === undefined
      ? 0
      : toFiniteNumber(fields.global_max_cap_percent, 'global_max_cap_percent');
  if (globalCapPct < 0 || globalCapPct > 100) {
    throw validationError('global_max_cap_percent must be 0..100');
  }
  out.global_max_cap_percent = globalCapPct;

  const globalCapAmt =
    fields.global_max_cap_amount === undefined
      ? 0
      : toFiniteNumber(fields.global_max_cap_amount, 'global_max_cap_amount');
  if (globalCapAmt < 0) {
    throw validationError('global_max_cap_amount must be >= 0');
  }
  out.global_max_cap_amount = globalCapAmt;

  const globalCapCur =
    fields.global_max_cap_currency === undefined
      ? 'THB'
      : String(fields.global_max_cap_currency).toUpperCase();
  if (globalCapCur.length < 3 || globalCapCur.length > 8) {
    throw validationError('global_max_cap_currency length must be 3..8');
  }
  out.global_max_cap_currency = globalCapCur;

  if (
    fields.global_withdraw_fee !== undefined &&
    fields.global_withdraw_fee !== null
  ) {
    const v = toFiniteNumber(fields.global_withdraw_fee, 'global_withdraw_fee');
    if (v < 0) throw validationError('global_withdraw_fee must be >= 0');
    out.global_withdraw_fee = v;
  } else if (fields.global_withdraw_fee === null) {
    out.global_withdraw_fee = null;
  }

  if (
    fields.global_minimum_withdraw !== undefined &&
    fields.global_minimum_withdraw !== null
  ) {
    const v = toFiniteNumber(
      fields.global_minimum_withdraw,
      'global_minimum_withdraw',
    );
    if (v < 0) {
      throw validationError('global_minimum_withdraw must be >= 0');
    }
    out.global_minimum_withdraw = v;
  } else if (fields.global_minimum_withdraw === null) {
    out.global_minimum_withdraw = null;
  }

  if (
    fields.global_withdraw_currency !== undefined &&
    fields.global_withdraw_currency !== null
  ) {
    const cur = String(fields.global_withdraw_currency).toUpperCase();
    if (cur.length < 3 || cur.length > 8) {
      throw validationError('global_withdraw_currency length must be 3..8');
    }
    out.global_withdraw_currency = cur;
  } else if (fields.global_withdraw_currency === null) {
    out.global_withdraw_currency = null;
  }

  const daysMin =
    fields.withdraw_processing_days_min === undefined
      ? 3
      : Math.trunc(
          toFiniteNumber(
            fields.withdraw_processing_days_min,
            'withdraw_processing_days_min',
          ),
        );
  if (daysMin < 1 || daysMin > 30) {
    throw validationError('withdraw_processing_days_min must be 1..30');
  }
  out.withdraw_processing_days_min = daysMin;

  const daysMax =
    fields.withdraw_processing_days_max === undefined
      ? 5
      : Math.trunc(
          toFiniteNumber(
            fields.withdraw_processing_days_max,
            'withdraw_processing_days_max',
          ),
        );
  if (daysMax < 2 || daysMax > 30) {
    throw validationError('withdraw_processing_days_max must be 2..30');
  }
  out.withdraw_processing_days_max = daysMax;

  const refPct =
    fields.referral_bonus_percent === undefined
      ? 10
      : toFiniteNumber(fields.referral_bonus_percent, 'referral_bonus_percent');
  if (refPct < 0 || refPct > 100) {
    throw validationError('referral_bonus_percent must be 0..100');
  }
  out.referral_bonus_percent = refPct;

  for (const [k, v] of Object.entries(fields)) {
    if (!DECLARED_FEE_RATE_KEYS.has(k) && k !== '__v' && v !== undefined) {
      out[k] = v;
    }
  }
  return out;
}

function buildFeeRateInsertColumns(
  doc: Record<string, unknown>,
  idHex: string,
): {
  columns: string[];
  values: PgSqlFragment[];
} {
  const columns: string[] = [];
  const values: PgSqlFragment[] = [];

  const pushCol = (col: string, frag: PgSqlFragment) => {
    columns.push(col);
    values.push(frag);
  };

  pushCol('id', pgSql`${idHex}`);

  for (const key of STORED_DECIMAL_FIELDS) {
    if (!(key in doc) || doc[key] === undefined) continue;
    const val = doc[key];
    if (val === null) {
      pushCol(key, pgSql`NULL`);
      pushCol(`${key}_stored`, pgSql`${true}`);
      pushCol(`${key}_kind`, pgSql`${'null'}`);
      pushCol(`${key}_raw`, pgSql`NULL`);
    } else if (typeof val === 'number') {
      pushCol(key, pgSql`${String(val)}::numeric`);
      pushCol(`${key}_stored`, pgSql`${true}`);
      pushCol(`${key}_kind`, pgSql`${'number'}`);
      pushCol(`${key}_raw`, pgSql`NULL`);
    } else {
      pushCol(key, pgSql`NULL`);
      pushCol(`${key}_stored`, pgSql`${true}`);
      pushCol(`${key}_kind`, pgSql`${'text'}`);
      pushCol(`${key}_raw`, pgSql`${String(val)}`);
    }
  }

  for (const key of UNSTORED_DECIMAL_FIELDS) {
    if (!(key in doc) || doc[key] === undefined) continue;
    const val = doc[key];
    if (val === null) {
      pushCol(key, pgSql`NULL`);
      pushCol(`${key}_kind`, pgSql`${'null'}`);
      pushCol(`${key}_raw`, pgSql`NULL`);
    } else if (typeof val === 'number') {
      pushCol(key, pgSql`${String(val)}::numeric`);
      pushCol(`${key}_kind`, pgSql`${'number'}`);
      pushCol(`${key}_raw`, pgSql`NULL`);
    } else {
      pushCol(key, pgSql`NULL`);
      pushCol(`${key}_kind`, pgSql`${'text'}`);
      pushCol(`${key}_raw`, pgSql`${String(val)}`);
    }
  }

  if (doc.withdraw_regions !== undefined) {
    pushCol(
      'withdraw_regions',
      doc.withdraw_regions === null
        ? pgSql`NULL`
        : pgSql`${JSON.stringify(doc.withdraw_regions)}::jsonb`,
    );
  }
  if (doc.global_max_cap_mode !== undefined) {
    pushCol(
      'global_max_cap_mode',
      pgSql`${doc.global_max_cap_mode as string | null}`,
    );
  }
  if (doc.global_max_cap_currency !== undefined) {
    pushCol(
      'global_max_cap_currency',
      pgSql`${doc.global_max_cap_currency as string | null}`,
    );
  }
  if (doc.global_withdraw_currency !== undefined) {
    pushCol(
      'global_withdraw_currency',
      pgSql`${doc.global_withdraw_currency as string | null}`,
    );
  }
  if (doc.withdraw_processing_days_min !== undefined) {
    pushCol(
      'withdraw_processing_days_min',
      pgSql`${doc.withdraw_processing_days_min as number | null}::integer`,
    );
  }
  if (doc.withdraw_processing_days_max !== undefined) {
    pushCol(
      'withdraw_processing_days_max',
      pgSql`${doc.withdraw_processing_days_max as number | null}::integer`,
    );
  }
  if (doc.createdAt instanceof Date) {
    pushCol('created_at', pgSql`${doc.createdAt.toISOString()}::timestamptz`);
  }
  if (doc.updatedAt instanceof Date) {
    pushCol('updated_at', pgSql`${doc.updatedAt.toISOString()}::timestamptz`);
  }

  const extra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(doc)) {
    if (!DECLARED_FEE_RATE_KEYS.has(k) && v !== undefined) {
      extra[k] = v;
    }
  }
  pushCol('extra', pgSql`${JSON.stringify(extra)}::jsonb`);

  return { columns, values };
}

function castSetFieldValue(key: string, value: unknown): unknown {
  if (value === null) return null;
  if (
    (STORED_DECIMAL_FIELDS as readonly string[]).includes(key) ||
    (UNSTORED_DECIMAL_FIELDS as readonly string[]).includes(key)
  ) {
    return castNumberOrNull(value, key);
  }
  if (
    key === 'withdraw_processing_days_min' ||
    key === 'withdraw_processing_days_max'
  ) {
    const num = toFiniteNumber(value, key);
    return Math.trunc(num);
  }
  if (key === 'global_max_cap_currency' || key === 'global_withdraw_currency') {
    return castStringOrNull(value, key, true);
  }
  if (key === 'global_max_cap_mode') {
    return castStringOrNull(value, key, false);
  }
  if (key === 'withdraw_regions') {
    if (!Array.isArray(value)) {
      throw validationError('withdraw_regions must be an array');
    }
    return value.map(hydrateRegionRule);
  }
  if (key === 'createdAt' || key === 'updatedAt') {
    return castDate(value, key);
  }
  return value;
}

function buildUpdateSetFragments(
  castFields: Record<string, unknown>,
  now: Date,
): PgSqlFragment[] {
  const sets: PgSqlFragment[] = [];
  const extraPatch: Record<string, unknown> = {};

  for (const [key, val] of Object.entries(castFields)) {
    if (key === '_id' || val === undefined) continue;
    if ((STORED_DECIMAL_FIELDS as readonly string[]).includes(key)) {
      const col = pgRaw(key);
      const colStored = pgRaw(`${key}_stored`);
      const colKind = pgRaw(`${key}_kind`);
      const colRaw = pgRaw(`${key}_raw`);
      if (val === null) {
        sets.push(
          pgSql`${col} = NULL`,
          pgSql`${colStored} = TRUE`,
          pgSql`${colKind} = 'null'`,
          pgSql`${colRaw} = NULL`,
        );
      } else {
        sets.push(
          pgSql`${col} = ${String(val)}::numeric`,
          pgSql`${colStored} = TRUE`,
          pgSql`${colKind} = 'number'`,
          pgSql`${colRaw} = NULL`,
        );
      }
      continue;
    }
    if ((UNSTORED_DECIMAL_FIELDS as readonly string[]).includes(key)) {
      const col = pgRaw(key);
      const colKind = pgRaw(`${key}_kind`);
      const colRaw = pgRaw(`${key}_raw`);
      if (val === null) {
        sets.push(
          pgSql`${col} = NULL`,
          pgSql`${colKind} = 'null'`,
          pgSql`${colRaw} = NULL`,
        );
      } else {
        sets.push(
          pgSql`${col} = ${String(val)}::numeric`,
          pgSql`${colKind} = 'number'`,
          pgSql`${colRaw} = NULL`,
        );
      }
      continue;
    }
    if (key === 'withdraw_regions') {
      sets.push(
        val === null
          ? pgSql`withdraw_regions = NULL`
          : pgSql`withdraw_regions = ${JSON.stringify(val)}::jsonb`,
      );
      continue;
    }
    if (key === 'global_max_cap_mode') {
      sets.push(pgSql`global_max_cap_mode = ${val as string | null}`);
      continue;
    }
    if (key === 'global_max_cap_currency') {
      sets.push(pgSql`global_max_cap_currency = ${val as string | null}`);
      continue;
    }
    if (key === 'global_withdraw_currency') {
      sets.push(pgSql`global_withdraw_currency = ${val as string | null}`);
      continue;
    }
    if (key === 'withdraw_processing_days_min') {
      sets.push(
        pgSql`withdraw_processing_days_min = ${val as number | null}::integer`,
      );
      continue;
    }
    if (key === 'withdraw_processing_days_max') {
      sets.push(
        pgSql`withdraw_processing_days_max = ${val as number | null}::integer`,
      );
      continue;
    }
    if (key === 'createdAt') {
      sets.push(
        pgSql`created_at = ${val instanceof Date ? val.toISOString() : null}::timestamptz`,
      );
      continue;
    }
    if (key === 'updatedAt') {
      continue;
    }
    extraPatch[key] = val;
  }

  if (Object.keys(extraPatch).length > 0) {
    sets.push(
      pgSql`extra = fee_rates.extra || ${JSON.stringify(extraPatch)}::jsonb`,
    );
  }
  sets.push(pgSql`updated_at = ${now.toISOString()}::timestamptz`);
  return sets;
}

export interface PostgresAdminMoneyOptions {
  hasTermsStore?: boolean;
  schema?: string;
}

/**
 * Direct-`pg` implementation of {@link AdminMoneyPort} backed by `fee_rates`
 * (`0034_fee_rates.sql`) and `brand_terms_versions` (`0040_brand_terms_versions.sql`).
 */
export class PostgresAdminMoneyAdapter extends AdminMoneyPort {
  private readonly executor: PgQueryExecutor;
  private readonly feeRates: PgRawSql;
  private readonly brandTermsVersions: PgRawSql;
  private readonly hasTermsStore: boolean;

  constructor(pool: Pool, options: PostgresAdminMoneyOptions = {}) {
    super();
    this.executor = toPgExecutor(pool);
    this.feeRates = pgTable('fee_rates', options.schema);
    this.brandTermsVersions = pgTable('brand_terms_versions', options.schema);
    this.hasTermsStore = options.hasTermsStore ?? true;
  }

  async listFeeRates(): Promise<FeeRateRow[]> {
    const rows = await this.executor.query<FeeRateSqlRow>(
      pgSql`SELECT ${FEE_RATES_SELECT}
            FROM ${this.feeRates}
            ORDER BY row_id ASC`,
    );
    return rows.map(decodeHydratedFeeRate);
  }

  async firstFeeRate(): Promise<FeeRateRow | null> {
    const row = await this.executor.queryOne<FeeRateSqlRow>(
      pgSql`SELECT ${FEE_RATES_SELECT}
            FROM ${this.feeRates}
            ORDER BY row_id ASC
            LIMIT 1`,
    );
    return row ? decodeHydratedFeeRate(row) : null;
  }

  async referralBonusPercentRow(): Promise<FeeRateRow | null> {
    const row = await this.executor.queryOne<{
      id: string;
      referral_bonus_percent: string | null;
      referral_bonus_percent_stored: boolean | null;
      referral_bonus_percent_kind: string | null;
      referral_bonus_percent_raw: string | null;
    }>(
      pgSql`SELECT id,
                   referral_bonus_percent::text AS referral_bonus_percent,
                   referral_bonus_percent_stored,
                   referral_bonus_percent_kind,
                   referral_bonus_percent_raw
            FROM ${this.feeRates}
            ORDER BY row_id ASC
            LIMIT 1`,
    );
    if (!row) return null;
    const out: Record<string, unknown> = {
      _id: new Types.ObjectId(row.id),
    };
    const decoded = decodeDecimalColumn(
      row.referral_bonus_percent,
      row.referral_bonus_percent_kind,
      row.referral_bonus_percent_raw,
      row.referral_bonus_percent_stored,
      true,
    );
    if (decoded.present) {
      out.referral_bonus_percent = decoded.value;
    }
    return out as FeeRateRow;
  }

  async feeRateInRun(
    id: string,
    tx: TransactionToken,
  ): Promise<FeeRateRow | null> {
    const idHex = requireObjectIdHex(id);
    const exec = postgresExecutorOf(tx);
    const row = await exec.queryOne<FeeRateSqlRow>(
      pgSql`SELECT ${FEE_RATES_SELECT}
            FROM ${this.feeRates}
            WHERE id = ${idHex}
            LIMIT 1`,
    );
    return row ? decodeLeanFeeRate(row) : null;
  }

  async setFeeRate(
    id: string,
    fields: FeeRateFields,
    tx: TransactionToken,
  ): Promise<FeeRateRow> {
    const idHex = requireObjectIdHex(id);
    const exec = postgresExecutorOf(tx);
    const now = new Date();

    const castFields: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(fields)) {
      if (k === '_id' || v === undefined) continue;
      castFields[k] = castSetFieldValue(k, v);
    }

    const insertDoc: Record<string, unknown> = {
      withdraw_regions: [],
      global_max_cap_mode: 'percent',
      global_max_cap_percent: 0,
      global_max_cap_amount: 0,
      global_max_cap_currency: 'THB',
      withdraw_processing_days_min: 3,
      withdraw_processing_days_max: 5,
      referral_bonus_percent: 10,
      __v: 0,
      createdAt: now,
      ...castFields,
      updatedAt: now,
    };

    const { columns, values } = buildFeeRateInsertColumns(insertDoc, idHex);
    const updateSets = buildUpdateSetFragments(castFields, now);

    try {
      const written = await exec.queryOne<FeeRateSqlRow>(
        pgSql`INSERT INTO ${this.feeRates} (${pgJoin(
          columns.map((c) => pgSql`${pgRaw(c)}`),
          ', ',
        )})
              VALUES (${pgJoin(values, ', ')})
              ON CONFLICT (id) DO UPDATE
              SET ${pgJoin(updateSets, ', ')}
              RETURNING ${FEE_RATES_SELECT}`,
      );
      if (!written) {
        throw new Error('Failed to upsert fee_rates row');
      }
      return decodeHydratedFeeRate(written);
    } catch (error) {
      if (isPostgresUniqueViolation(error)) {
        throw postgresDuplicateIn(tx, error);
      }
      throw error;
    }
  }

  async createFeeRate(
    fields: FeeRateFields,
    tx: TransactionToken,
  ): Promise<{ id: string; row: FeeRateRow }> {
    const now = new Date();
    const doc = buildValidatedNewFeeRate(fields, now);
    const idHex = doc._id as string;
    const exec = postgresExecutorOf(tx);
    const { columns, values } = buildFeeRateInsertColumns(doc, idHex);

    try {
      const written = await exec.queryOne<FeeRateSqlRow>(
        pgSql`INSERT INTO ${this.feeRates} (${pgJoin(
          columns.map((c) => pgSql`${pgRaw(c)}`),
          ', ',
        )})
              VALUES (${pgJoin(values, ', ')})
              RETURNING ${FEE_RATES_SELECT}`,
      );
      if (!written) {
        throw new Error('Failed to insert fee_rates row');
      }
      return {
        id: idHex,
        row: decodeHydratedFeeRate(written),
      };
    } catch (error) {
      if (isPostgresUniqueViolation(error)) {
        throw postgresDuplicateIn(tx, error);
      }
      throw error;
    }
  }

  async addFeeTermsVersion(
    record: FeeTermsVersionRecord,
    tx: TransactionToken,
  ): Promise<'added' | undefined> {
    if (!this.hasTermsStore) return undefined;

    if (typeof record.scope !== 'string' || !TERMS_SCOPES.has(record.scope)) {
      throw validationError(
        `Invalid brand terms scope: "${String(record.scope)}"`,
      );
    }
    if (record.effective_from === undefined || record.effective_from === null) {
      throw validationError('effective_from is required');
    }
    const effectiveFrom = castDate(record.effective_from, 'effective_from');
    if (
      !record.before ||
      typeof record.before !== 'object' ||
      Array.isArray(record.before)
    ) {
      throw validationError('before is required');
    }
    if (
      !record.after ||
      typeof record.after !== 'object' ||
      Array.isArray(record.after)
    ) {
      throw validationError('after is required');
    }

    const idHex =
      record._id !== undefined
        ? requireObjectIdHex(record._id)
        : new Types.ObjectId().toHexString();
    const recordedAt =
      record.recorded_at !== undefined
        ? castDate(record.recorded_at, 'recorded_at')
        : new Date();
    const version =
      typeof record.__v === 'number' && Number.isInteger(record.__v)
        ? record.__v
        : 0;

    const actorId =
      record.actor_id === undefined || record.actor_id === null
        ? null
        : String(record.actor_id);
    const actorLabel =
      record.actor_label === undefined || record.actor_label === null
        ? null
        : String(record.actor_label);
    const actorRole =
      record.actor_role === undefined || record.actor_role === null
        ? null
        : String(record.actor_role);
    const feeRateId =
      record.fee_rate_id === undefined || record.fee_rate_id === null
        ? null
        : requireObjectIdHex(record.fee_rate_id, 'fee_rate_id');
    const offerRef =
      record.offer_ref === undefined || record.offer_ref === null
        ? null
        : requireObjectIdHex(record.offer_ref, 'offer_ref');
    const offerSource =
      record.offer_source === undefined || record.offer_source === null
        ? null
        : String(record.offer_source);

    let offerIdVal: string | null = null;
    let offerIdKind: string | null = null;
    if (record.offer_id === null) {
      offerIdKind = 'null';
    } else if (record.offer_id !== undefined) {
      offerIdVal = String(toFiniteNumber(record.offer_id, 'offer_id'));
      offerIdKind = 'number';
    }

    const extra: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(record)) {
      if (!BRAND_TERMS_DECLARED_KEYS.has(k) && v !== undefined) {
        extra[k] = v;
      }
    }
    const extraFrag =
      Object.keys(extra).length > 0
        ? pgSql`${JSON.stringify(extra)}::jsonb`
        : pgSql`NULL`;

    const exec = postgresExecutorOf(tx);
    try {
      await exec.execute(
        pgSql`INSERT INTO ${this.brandTermsVersions} (
                id,
                scope,
                effective_from,
                effective_from_kind,
                effective_from_raw,
                before,
                after,
                actor_id,
                actor_id_is_null,
                actor_label,
                actor_role,
                fee_rate_id,
                offer_ref,
                offer_source,
                offer_id,
                offer_id_kind,
                offer_id_text,
                recorded_at,
                version,
                extra
              ) VALUES (
                ${idHex},
                ${record.scope},
                ${effectiveFrom.toISOString()}::timestamptz,
                ${'date'},
                NULL,
                ${JSON.stringify(record.before)}::jsonb,
                ${JSON.stringify(record.after)}::jsonb,
                ${actorId},
                ${actorId === null ? true : null},
                ${JSON.stringify(actorLabel)}::jsonb,
                ${JSON.stringify(actorRole)}::jsonb,
                ${feeRateId},
                ${offerRef},
                ${offerSource},
                ${offerIdVal}::numeric,
                ${offerIdKind},
                NULL,
                ${recordedAt.toISOString()}::timestamptz,
                ${version}::integer,
                ${extraFrag}
              )`,
      );
      return 'added';
    } catch (error) {
      if (isPostgresUniqueViolation(error)) {
        throw postgresDuplicateIn(tx, error);
      }
      throw error;
    }
  }
}
