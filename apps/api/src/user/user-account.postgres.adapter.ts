import mongoose, { Error as MongooseError, Types } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import {
  isPgUniqueViolation,
  pgJoin,
  pgRaw,
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgPoolConnection,
  type PgPoolExecutor,
  type PgQueryExecutor,
  type PgRawSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';

import { User, UserSchema } from './schemas/user.schema';
import {
  UserAccountPort,
  type UserAccountProjection,
  type UserAccountReadRow,
  type UserAccountWriteOptions,
} from './user-account.port';

type Row = Record<string, unknown>;

const OBJECT_ID_HEX = /^[0-9a-fA-F]{24}$/;
const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

const offline = new mongoose.Mongoose();
const OfflineUser = offline.model<User>(User.name, UserSchema.clone());

const INSERT_DEFAULTS: Row = (() => {
  const doc = new OfflineUser({}).toObject() as unknown as Row;
  delete doc._id;
  return doc;
})();

const WRITE_OPTIONS = new Set([
  'upsert',
  'returnDocument',
  'runValidators',
  'lean',
]);
const UPDATE_OPERATORS = new Set(['$set', '$unset', '$inc', '$addToSet']);

const TEXT_COLUMNS = new Set([
  'id_firebase',
  'email',
  'username',
  'address',
  'id_crossmint',
  'id_twitter',
  'country',
  'market',
  'locale',
  'privilege',
  'mobile',
  'phone',
  'wallet_address',
  'verified_phone_e164',
  'birthdate',
  'gender',
  'provider',
  'id_telegram',
  'wallet_frozen_by',
  'referred_by',
  'referral_code',
  'credit_tier',
  'revenuecat_app_user_id',
  'membership_tier',
  'id_line',
  'id_google',
  'id_facebook',
  'id_password',
  'email_undeliverable_reason',
  'email_undeliverable_fingerprint',
  'legal_address',
  'state',
  'city',
  'zip',
  'email_mcb',
  'mycashback_linked_by',
  'avatar_url',
  'terms_version_accepted',
  'terms_content_sha256_accepted',
  'firebase_uid_pending_delete',
]);

const OBJECT_ID_COLUMNS = new Set([
  'merged_into_user_id',
  'deletion_follows_user_id',
]);

const TIMESTAMP_COLUMNS = new Map<string, string>([
  ['sessions_revoked_at', 'sessions_revoked_at'],
  ['wallet_frozen_at', 'wallet_frozen_at'],
  ['email_linked_at', 'email_linked_at'],
  ['email_undeliverable_at', 'email_undeliverable_at'],
  ['email_undeliverable_cleared_at', 'email_undeliverable_cleared_at'],
  ['mycashback_linked_at', 'mycashback_linked_at'],
  ['mycashback_link_released_at', 'mycashback_link_released_at'],
  ['age_attested_at', 'age_attested_at'],
  ['terms_accepted_at', 'terms_accepted_at'],
  ['deletion_requested_at', 'deletion_requested_at'],
  ['deletion_scheduled_for', 'deletion_scheduled_for'],
  ['anonymized_at', 'anonymized_at'],
  ['createdAt', 'created_at'],
  ['updatedAt', 'updated_at'],
]);

const BOOLEAN_COLUMNS = new Set([
  'disabled',
  'wallet_frozen',
  'referral_bonus_eligible',
  'email_verified',
]);

const INTEGER_COLUMNS = new Set([
  'withdraw_lock_seq',
  'quest_task_award_lock_seq',
  'session_version',
  'referral_window_days',
  '__v',
]);

const STRING_ARRAY_COLUMNS = new Set([
  'retired_password_uids',
  'firebase_phone_uids',
  'firebase_uids_pending_delete',
  'firebase_phones_pending_lookup',
]);

const COLUMN_BY_FIELD: Record<string, string> = {
  _id: 'id',
  createdAt: 'created_at',
  updatedAt: 'updated_at',
  __v: 'version',
};

function sqlColumnOf(field: string): string | null {
  if (field in COLUMN_BY_FIELD) return COLUMN_BY_FIELD[field];
  if (
    TEXT_COLUMNS.has(field) ||
    OBJECT_ID_COLUMNS.has(field) ||
    TIMESTAMP_COLUMNS.has(field) ||
    BOOLEAN_COLUMNS.has(field) ||
    INTEGER_COLUMNS.has(field) ||
    STRING_ARRAY_COLUMNS.has(field) ||
    field === 'merged_account_ids' ||
    field === 'consent' ||
    field === 'credit_score'
  ) {
    return field;
  }
  return null;
}

const RAW_COMPANION_BY_FIELD: Record<string, string> = {
  merged_into_user_id: 'merged_into_user_id_raw',
  email_verified: 'email_verified_raw',
  anonymized_at: 'anonymized_at_raw',
  verified_phone_e164: 'verified_phone_e164_raw',
  firebase_uid_pending_delete: 'firebase_uid_pending_delete_raw',
  firebase_uids_pending_delete: 'firebase_uids_pending_delete_raw',
  country: 'country_raw',
  locale: 'locale_raw',
  merged_account_ids: 'merged_account_ids_raw',
  referred_by: 'referred_by_raw',
  createdAt: 'created_at_raw',
  deletion_scheduled_for: 'deletion_scheduled_for_raw',
  mycashback_linked_ids: 'mycashback_linked_ids_raw',
};

function utcCol(col: string, alias: string = col): string {
  return `to_char(${col} AT TIME ZONE 'UTC', ${UTC_FMT}) AS ${alias}`;
}

function isObjectIdHex(value: unknown): value is string {
  return typeof value === 'string' && OBJECT_ID_HEX.test(value);
}

function castId(value: unknown): Types.ObjectId {
  if (value instanceof Types.ObjectId) return value;
  if (isObjectIdHex(value)) return new Types.ObjectId(value);
  throw new MongooseError.CastError('ObjectId', value, '_id');
}

function isOperatorObject(value: unknown): value is Row {
  return (
    value !== null &&
    typeof value === 'object' &&
    !(value instanceof Types.ObjectId) &&
    !(value instanceof Date) &&
    !Array.isArray(value)
  );
}

function clone(value: unknown): unknown {
  if (value instanceof Types.ObjectId) return value;
  if (value instanceof Date) return new Date(value.getTime());
  if (Array.isArray(value)) return value.map(clone);
  if (value !== null && typeof value === 'object') {
    const out: Row = {};
    for (const [key, inner] of Object.entries(value)) out[key] = clone(inner);
    return out;
  }
  return value;
}

function cloneRow(row: Row): Row {
  return clone(row) as Row;
}

function hydrated(row: Row): Row {
  return OfflineUser.hydrate(cloneRow(row)).toJSON() as unknown as Row;
}

function project(row: Row, projection: UserAccountProjection): Row {
  return cloneRow(
    Object.fromEntries(
      Object.entries(row).filter(
        ([key]) => key === '_id' || projection[key] === 1,
      ),
    ),
  );
}

function selectedFields(fields: string): UserAccountProjection {
  return Object.fromEntries(fields.split(' ').map((field) => [field, 1]));
}

function same(a: unknown, b: unknown): boolean {
  if (a instanceof Types.ObjectId || b instanceof Types.ObjectId) {
    return (
      a instanceof Types.ObjectId && b instanceof Types.ObjectId && a.equals(b)
    );
  }
  if (a instanceof Date && b instanceof Date) {
    return a.getTime() === b.getTime();
  }
  return a === b;
}

type PgUserRow = Record<string, unknown> & {
  id: string;
  stored_null_keys: string[] | null;
  extra: {
    __pg_extra_fields?: Record<string, unknown>;
    __pg_raw?: Record<string, unknown>;
    __pg_string_oids?: string[];
  } | null;
  mycashback_link_ids: string[] | null;
};

type ExtraBag = {
  __pg_extra_fields?: Record<string, unknown>;
  __pg_raw?: Record<string, unknown>;
  __pg_string_oids?: string[];
};

const ALL_SELECT_SQL = pgRaw(`
  u.id,
  u.seq,
  u.version,
  u.stored_null_keys,
  u.withdraw_lock_seq,
  u.quest_task_award_lock_seq,
  u.session_version,
  u.session_version_text,
  ${utcCol('u.sessions_revoked_at', 'sessions_revoked_at')},
  u.address,
  u.id_crossmint,
  u.id_firebase,
  u.email,
  u.username,
  u.id_twitter,
  u.country,
  u.country_kind,
  u.country_raw,
  u.market,
  u.locale,
  u.locale_kind,
  u.locale_raw,
  u.privilege,
  u.mobile,
  u.phone,
  u.wallet_address,
  u.verified_phone_e164,
  u.verified_phone_e164_kind,
  u.verified_phone_e164_raw,
  u.birthdate,
  u.gender,
  u.provider,
  u.disabled,
  u.disabled_text,
  u.disabled_kind,
  u.id_telegram,
  u.wallet_frozen,
  ${utcCol('u.wallet_frozen_at', 'wallet_frozen_at')},
  u.wallet_frozen_by,
  u.referred_by,
  u.referred_by_kind,
  u.referred_by_raw,
  u.referral_window_days,
  u.referral_bonus_eligible,
  u.referral_code,
  u.credit_score,
  u.credit_tier,
  u.revenuecat_app_user_id,
  u.membership_tier,
  u.id_line,
  u.id_google,
  u.id_facebook,
  u.id_password,
  u.retired_password_uids,
  u.firebase_phone_uids,
  u.email_verified,
  u.email_verified_raw,
  ${utcCol('u.email_linked_at', 'email_linked_at')},
  ${utcCol('u.email_undeliverable_at', 'email_undeliverable_at')},
  u.email_undeliverable_reason,
  u.email_undeliverable_fingerprint,
  ${utcCol('u.email_undeliverable_cleared_at', 'email_undeliverable_cleared_at')},
  u.legal_address,
  u.state,
  u.city,
  u.zip,
  u.email_mcb,
  ${utcCol('u.mycashback_linked_at', 'mycashback_linked_at')},
  u.mycashback_linked_by,
  ${utcCol('u.mycashback_link_released_at', 'mycashback_link_released_at')},
  u.mycashback_linked_ids_kind,
  u.mycashback_linked_ids_raw,
  u.avatar_url,
  u.consent,
  ${utcCol('u.age_attested_at', 'age_attested_at')},
  u.terms_version_accepted,
  u.terms_content_sha256_accepted,
  ${utcCol('u.terms_accepted_at', 'terms_accepted_at')},
  ${utcCol('u.deletion_requested_at', 'deletion_requested_at')},
  ${utcCol('u.deletion_scheduled_for', 'deletion_scheduled_for')},
  u.deletion_scheduled_for_raw,
  u.deletion_scheduled_for_kind,
  u.deletion_scheduled_for_text,
  ${utcCol('u.anonymized_at', 'anonymized_at')},
  u.anonymized_at_raw,
  u.merged_into_user_id,
  u.merged_into_user_id_raw,
  u.merged_account_ids,
  u.merged_account_ids_raw,
  u.deletion_follows_user_id,
  u.firebase_uid_pending_delete,
  u.firebase_uid_pending_delete_kind,
  u.firebase_uid_pending_delete_raw,
  u.firebase_uids_pending_delete,
  u.firebase_uids_pending_delete_kind,
  u.firebase_uids_pending_delete_raw,
  u.firebase_phones_pending_lookup,
  ${utcCol('u.created_at', 'created_at')},
  u.created_at_kind,
  u.created_at_raw,
  ${utcCol('u.updated_at', 'updated_at')},
  u.extra
`);

function encodeMixedArray(val: unknown): {
  hexes: string[] | null;
  raw: unknown;
  allOids: boolean;
} {
  if (!Array.isArray(val)) return { hexes: null, raw: val, allOids: false };
  const allOids = val.every((item) => item instanceof Types.ObjectId);
  if (allOids) {
    return {
      hexes: val.map((item) =>
        (item as Types.ObjectId).toHexString().toLowerCase(),
      ),
      raw: null,
      allOids: true,
    };
  }
  const encoded = val.map((item) =>
    item instanceof Types.ObjectId
      ? { __pg_oid: item.toHexString().toLowerCase() }
      : item,
  );
  return { hexes: null, raw: encoded, allOids: false };
}

function decodeMixedArray(raw: unknown): unknown {
  if (!Array.isArray(raw)) return raw;
  return raw.map((item) => {
    if (
      typeof item === 'object' &&
      item !== null &&
      '__pg_oid' in item &&
      typeof (item as { __pg_oid: unknown }).__pg_oid === 'string'
    ) {
      return new Types.ObjectId((item as { __pg_oid: string }).__pg_oid);
    }
    return item;
  });
}

/** Encodes a `users` document into SQL column values + `mycashback_linked_ids`. */
function encodeUserRow(doc: Row): {
  columns: Record<string, unknown>;
  mycashbackLinks: string[];
} {
  const nullKeys: string[] = [];
  const extraFields: Record<string, unknown> = {};
  const extraRaw: Record<string, unknown> = {};
  const stringOids: string[] = [];

  const columns: Record<string, unknown> = {
    id: castId(doc._id).toHexString().toLowerCase(),
    version: null,
    withdraw_lock_seq: null,
    quest_task_award_lock_seq: null,
    session_version: null,
    session_version_text: null,
    sessions_revoked_at: null,
    address: null,
    id_crossmint: null,
    id_firebase: null,
    email: null,
    username: null,
    id_twitter: null,
    country: null,
    country_kind: null,
    country_raw: null,
    market: null,
    locale: null,
    locale_kind: null,
    locale_raw: null,
    privilege: null,
    mobile: null,
    phone: null,
    wallet_address: null,
    verified_phone_e164: null,
    verified_phone_e164_kind: null,
    verified_phone_e164_raw: null,
    birthdate: null,
    gender: null,
    provider: null,
    disabled: null,
    disabled_text: null,
    disabled_kind: null,
    id_telegram: null,
    wallet_frozen: null,
    wallet_frozen_at: null,
    wallet_frozen_by: null,
    referred_by: null,
    referred_by_kind: null,
    referred_by_raw: null,
    referral_window_days: null,
    referral_bonus_eligible: null,
    referral_code: null,
    credit_score: null,
    credit_tier: null,
    revenuecat_app_user_id: null,
    membership_tier: null,
    id_line: null,
    id_google: null,
    id_facebook: null,
    id_password: null,
    retired_password_uids: null,
    firebase_phone_uids: null,
    email_verified: null,
    email_verified_raw: null,
    email_linked_at: null,
    email_undeliverable_at: null,
    email_undeliverable_reason: null,
    email_undeliverable_fingerprint: null,
    email_undeliverable_cleared_at: null,
    legal_address: null,
    state: null,
    city: null,
    zip: null,
    email_mcb: null,
    mycashback_linked_at: null,
    mycashback_linked_by: null,
    mycashback_link_released_at: null,
    mycashback_linked_ids_kind: null,
    mycashback_linked_ids_raw: null,
    avatar_url: null,
    consent: null,
    age_attested_at: null,
    terms_version_accepted: null,
    terms_content_sha256_accepted: null,
    terms_accepted_at: null,
    deletion_requested_at: null,
    deletion_scheduled_for: null,
    deletion_scheduled_for_raw: null,
    deletion_scheduled_for_kind: null,
    deletion_scheduled_for_text: null,
    anonymized_at: null,
    anonymized_at_raw: null,
    merged_into_user_id: null,
    merged_into_user_id_raw: null,
    merged_account_ids: null,
    merged_account_ids_raw: null,
    deletion_follows_user_id: null,
    firebase_uid_pending_delete: null,
    firebase_uid_pending_delete_kind: null,
    firebase_uid_pending_delete_raw: null,
    firebase_uids_pending_delete: null,
    firebase_uids_pending_delete_kind: null,
    firebase_uids_pending_delete_raw: null,
    firebase_phones_pending_lookup: null,
    created_at: null,
    created_at_kind: null,
    created_at_raw: null,
    updated_at: null,
  };

  let mycashbackLinks: string[] = [];

  for (const [key, val] of Object.entries(doc)) {
    if (key === '_id') continue;
    if (val === undefined) continue;
    if (val === null) {
      nullKeys.push(key);
      if (key === 'verified_phone_e164')
        columns.verified_phone_e164_kind = 'null';
      else if (key === 'country') columns.country_kind = 'null';
      else if (key === 'locale') columns.locale_kind = 'null';
      else if (key === 'referred_by') columns.referred_by_kind = 'null';
      else if (key === 'firebase_uid_pending_delete') {
        columns.firebase_uid_pending_delete_kind = 'null';
      } else if (key === 'firebase_uids_pending_delete') {
        columns.firebase_uids_pending_delete_kind = 'null';
      } else if (key === 'deletion_scheduled_for') {
        columns.deletion_scheduled_for_kind = 'null';
      } else if (key === 'createdAt') {
        columns.created_at_kind = 'null';
      } else if (key === 'mycashback_linked_ids') {
        columns.mycashback_linked_ids_kind = 'null';
      }
      continue;
    }

    if (key === 'mycashback_linked_ids') {
      const encoded = encodeMixedArray(val);
      if (encoded.allOids && encoded.hexes) {
        columns.mycashback_linked_ids_kind = 'array';
        mycashbackLinks = encoded.hexes;
      } else {
        columns.mycashback_linked_ids_kind = 'json';
        columns.mycashback_linked_ids_raw = JSON.stringify(encoded.raw);
      }
      continue;
    }

    if (key === 'merged_account_ids') {
      const encoded = encodeMixedArray(val);
      if (encoded.allOids && encoded.hexes) {
        columns.merged_account_ids = encoded.hexes;
      } else {
        columns.merged_account_ids_raw = JSON.stringify(encoded.raw);
      }
      continue;
    }

    if (key === 'merged_into_user_id') {
      if (val instanceof Types.ObjectId) {
        columns.merged_into_user_id = val.toHexString().toLowerCase();
      } else if (isObjectIdHex(val)) {
        columns.merged_into_user_id = val.toLowerCase();
        columns.merged_into_user_id_raw = JSON.stringify(val);
      } else {
        columns.merged_into_user_id_raw = JSON.stringify(val);
      }
      continue;
    }

    if (key === 'deletion_follows_user_id') {
      if (val instanceof Types.ObjectId) {
        columns.deletion_follows_user_id = val.toHexString().toLowerCase();
      } else if (isObjectIdHex(val)) {
        columns.deletion_follows_user_id = val.toLowerCase();
        stringOids.push(key);
      } else {
        extraRaw[key] = val;
      }
      continue;
    }

    if (key === '__v') {
      if (typeof val === 'number') columns.version = val;
      else extraRaw[key] = val;
      continue;
    }

    if (key === 'consent') {
      columns.consent = JSON.stringify(val);
      continue;
    }

    if (TIMESTAMP_COLUMNS.has(key)) {
      const colName = TIMESTAMP_COLUMNS.get(key)!;
      if (val instanceof Date) {
        columns[colName] = val.toISOString();
        if (key === 'createdAt') columns.created_at_kind = 'date';
        if (key === 'deletion_scheduled_for') {
          columns.deletion_scheduled_for_kind = 'date';
        }
      } else if (key === 'anonymized_at') {
        columns.anonymized_at_raw = JSON.stringify(val);
      } else if (key === 'deletion_scheduled_for') {
        columns.deletion_scheduled_for_raw = JSON.stringify(val);
        if (typeof val === 'string') {
          columns.deletion_scheduled_for_kind = 'text';
          columns.deletion_scheduled_for_text = val;
        }
      } else if (key === 'createdAt') {
        columns.created_at_raw = JSON.stringify(val);
        columns.created_at_kind = typeof val === 'string' ? 'text' : 'json';
      } else {
        extraRaw[key] = val;
      }
      continue;
    }

    if (BOOLEAN_COLUMNS.has(key)) {
      if (typeof val === 'boolean') {
        columns[key] = val;
        if (key === 'disabled') columns.disabled_kind = 'boolean';
      } else if (key === 'disabled' && typeof val === 'string') {
        columns.disabled_text = val;
        columns.disabled_kind = 'string';
      } else if (key === 'email_verified') {
        columns.email_verified_raw = JSON.stringify(val);
      } else {
        extraRaw[key] = val;
      }
      continue;
    }

    if (INTEGER_COLUMNS.has(key)) {
      if (typeof val === 'number' && Number.isInteger(val)) {
        columns[key] = val;
      } else if (key === 'session_version' && typeof val === 'string') {
        columns.session_version_text = val;
      } else {
        extraRaw[key] = val;
      }
      continue;
    }

    if (STRING_ARRAY_COLUMNS.has(key)) {
      if (Array.isArray(val) && val.every((item) => typeof item === 'string')) {
        columns[key] = val;
        if (key === 'firebase_uids_pending_delete') {
          columns.firebase_uids_pending_delete_kind = 'array';
        }
      } else if (key === 'firebase_uids_pending_delete') {
        columns.firebase_uids_pending_delete_kind =
          typeof val === 'string' ? 'text' : 'json';
        columns.firebase_uids_pending_delete_raw = JSON.stringify(val);
      } else {
        extraRaw[key] = val;
      }
      continue;
    }

    if (TEXT_COLUMNS.has(key)) {
      if (typeof val === 'string') {
        columns[key] = val;
        if (key === 'verified_phone_e164') {
          columns.verified_phone_e164_kind = 'string';
        } else if (key === 'country') {
          columns.country_kind = 'string';
        } else if (key === 'locale') {
          columns.locale_kind = 'string';
        } else if (key === 'referred_by') {
          columns.referred_by_kind = 'string';
        } else if (key === 'firebase_uid_pending_delete') {
          columns.firebase_uid_pending_delete_kind = 'string';
        }
      } else if (key in RAW_COMPANION_BY_FIELD) {
        const rawCol = RAW_COMPANION_BY_FIELD[key];
        columns[rawCol] = JSON.stringify(val);
        if (key === 'verified_phone_e164') {
          columns.verified_phone_e164_kind = 'json';
        } else if (key === 'country') {
          columns.country_kind = 'json';
        } else if (key === 'locale') {
          columns.locale_kind = 'json';
        } else if (key === 'referred_by') {
          columns.referred_by_kind = 'json';
        } else if (key === 'firebase_uid_pending_delete') {
          columns.firebase_uid_pending_delete_kind = 'json';
        }
      } else {
        extraRaw[key] = val;
      }
      continue;
    }

    extraFields[key] = val;
  }

  const extraBag: ExtraBag = {};
  if (Object.keys(extraFields).length > 0) {
    extraBag.__pg_extra_fields = extraFields;
  }
  if (Object.keys(extraRaw).length > 0) extraBag.__pg_raw = extraRaw;
  if (stringOids.length > 0) extraBag.__pg_string_oids = stringOids;

  columns.stored_null_keys = nullKeys.length > 0 ? nullKeys : null;
  columns.extra =
    Object.keys(extraBag).length > 0 ? JSON.stringify(extraBag) : null;

  return { columns, mycashbackLinks };
}

/** Decodes a SQL row + `user_mycashback_links` back to a plain Mongo-shaped document. */
export function decodeUserRow(row: PgUserRow): Row {
  const nulls = new Set(row.stored_null_keys ?? []);
  const extraBag = row.extra ?? {};
  const extraRaw = extraBag.__pg_raw ?? {};
  const extraFields = extraBag.__pg_extra_fields ?? {};
  const stringOids = new Set(extraBag.__pg_string_oids ?? []);

  const out: Row = {
    _id: new Types.ObjectId(row.id),
  };

  for (const field of TEXT_COLUMNS) {
    if (nulls.has(field)) {
      out[field] = null;
      continue;
    }
    const rawCol = RAW_COMPANION_BY_FIELD[field];
    if (rawCol && row[rawCol] !== null && row[rawCol] !== undefined) {
      out[field] = row[rawCol];
      continue;
    }
    if (field in extraRaw) {
      out[field] = extraRaw[field];
      continue;
    }
    if (row[field] !== null && row[field] !== undefined) {
      out[field] = row[field];
    }
  }

  for (const field of BOOLEAN_COLUMNS) {
    if (nulls.has(field)) {
      out[field] = null;
      continue;
    }
    if (field === 'disabled' && row.disabled_text !== null) {
      out[field] = row.disabled_text;
      continue;
    }
    const rawCol = RAW_COMPANION_BY_FIELD[field];
    if (rawCol && row[rawCol] !== null && row[rawCol] !== undefined) {
      out[field] = row[rawCol];
      continue;
    }
    if (field in extraRaw) {
      out[field] = extraRaw[field];
      continue;
    }
    if (row[field] !== null && row[field] !== undefined) {
      out[field] = row[field];
    }
  }

  for (const field of INTEGER_COLUMNS) {
    const col = COLUMN_BY_FIELD[field] ?? field;
    if (nulls.has(field)) {
      out[field] = null;
      continue;
    }
    if (field === 'session_version' && row.session_version_text !== null) {
      out[field] = row.session_version_text;
      continue;
    }
    if (field in extraRaw) {
      out[field] = extraRaw[field];
      continue;
    }
    if (row[col] !== null && row[col] !== undefined) {
      out[field] = Number(row[col]);
    }
  }

  for (const field of STRING_ARRAY_COLUMNS) {
    if (nulls.has(field)) {
      out[field] = null;
      continue;
    }
    const rawCol = RAW_COMPANION_BY_FIELD[field];
    if (rawCol && row[rawCol] !== null && row[rawCol] !== undefined) {
      out[field] = row[rawCol];
      continue;
    }
    if (field in extraRaw) {
      out[field] = extraRaw[field];
      continue;
    }
    if (row[field] !== null && row[field] !== undefined) {
      out[field] = row[field];
    }
  }

  for (const [field, col] of TIMESTAMP_COLUMNS) {
    if (nulls.has(field)) {
      out[field] = null;
      continue;
    }
    const rawCol = RAW_COMPANION_BY_FIELD[field];
    if (rawCol && row[rawCol] !== null && row[rawCol] !== undefined) {
      out[field] = row[rawCol];
      continue;
    }
    if (field in extraRaw) {
      out[field] = extraRaw[field];
      continue;
    }
    if (row[col] !== null && row[col] !== undefined) {
      out[field] = new Date(row[col] as string);
    }
  }

  if (nulls.has('merged_into_user_id')) {
    out.merged_into_user_id = null;
  } else if (row.merged_into_user_id_raw !== null) {
    out.merged_into_user_id = row.merged_into_user_id_raw;
  } else if (typeof row.merged_into_user_id === 'string') {
    out.merged_into_user_id = new Types.ObjectId(row.merged_into_user_id);
  }

  if (nulls.has('deletion_follows_user_id')) {
    out.deletion_follows_user_id = null;
  } else if ('deletion_follows_user_id' in extraRaw) {
    out.deletion_follows_user_id = extraRaw.deletion_follows_user_id;
  } else if (typeof row.deletion_follows_user_id === 'string') {
    out.deletion_follows_user_id = stringOids.has('deletion_follows_user_id')
      ? row.deletion_follows_user_id
      : new Types.ObjectId(row.deletion_follows_user_id);
  }

  if (nulls.has('merged_account_ids')) {
    out.merged_account_ids = null;
  } else if (row.merged_account_ids_raw !== null) {
    out.merged_account_ids = decodeMixedArray(row.merged_account_ids_raw);
  } else if (Array.isArray(row.merged_account_ids)) {
    out.merged_account_ids = (row.merged_account_ids as string[]).map(
      (hex) => new Types.ObjectId(hex),
    );
  }

  if (nulls.has('mycashback_linked_ids')) {
    out.mycashback_linked_ids = null;
  } else if (row.mycashback_linked_ids_raw !== null) {
    out.mycashback_linked_ids = decodeMixedArray(row.mycashback_linked_ids_raw);
  } else if (row.mycashback_linked_ids_kind === 'array') {
    out.mycashback_linked_ids = (row.mycashback_link_ids ?? []).map(
      (hex) => new Types.ObjectId(hex),
    );
  }

  if (nulls.has('consent')) out.consent = null;
  else if (row.consent !== null && row.consent !== undefined) {
    out.consent = row.consent;
  }

  for (const [k, v] of Object.entries(extraFields)) {
    out[k] = clone(v);
  }

  return out;
}

function compileFieldEquality(
  field: string,
  wanted: unknown,
  isArrayElem = false,
): PgSqlFragment {
  if (field === '_id') {
    if (wanted === null || wanted === undefined) return pgSql`FALSE`;
    const idHex = castId(wanted).toHexString().toLowerCase();
    return pgSql`u.id = ${idHex}`;
  }
  const col = sqlColumnOf(field);
  if (!col) return pgSql`FALSE`;
  const colRef = pgRaw(`u.${col}`);
  const rawCol = RAW_COMPANION_BY_FIELD[field];

  if (wanted === null || wanted === undefined) {
    if (rawCol) {
      return pgSql`(${colRef} IS NULL AND ${pgRaw(`u.${rawCol}`)} IS NULL)`;
    }
    return pgSql`(${colRef} IS NULL AND (u.extra->'__pg_raw'->${field}) IS NULL)`;
  }

  if (isArrayElem || STRING_ARRAY_COLUMNS.has(field)) {
    if (typeof wanted === 'string') {
      return pgSql`${wanted} = ANY(COALESCE(${colRef}, '{}'::text[]))`;
    }
    return pgSql`FALSE`;
  }

  if (OBJECT_ID_COLUMNS.has(field)) {
    if (wanted instanceof Types.ObjectId) {
      const hex = wanted.toHexString().toLowerCase();
      return pgSql`(${colRef} = ${hex} AND NOT (COALESCE(u.extra->'__pg_string_oids', '[]'::jsonb) @> ${JSON.stringify([field])}::jsonb))`;
    }
    if (isObjectIdHex(wanted)) {
      const hex = wanted.toLowerCase();
      return pgSql`(${colRef} = ${hex} AND COALESCE(u.extra->'__pg_string_oids', '[]'::jsonb) @> ${JSON.stringify([field])}::jsonb)`;
    }
    return rawCol
      ? pgSql`${pgRaw(`u.${rawCol}`)} = ${JSON.stringify(wanted)}::jsonb`
      : pgSql`(u.extra->'__pg_raw'->${field}) = ${JSON.stringify(wanted)}::jsonb`;
  }

  if (BOOLEAN_COLUMNS.has(field)) {
    return typeof wanted === 'boolean'
      ? pgSql`${colRef} = ${wanted}`
      : pgSql`FALSE`;
  }

  if (INTEGER_COLUMNS.has(field)) {
    return typeof wanted === 'number'
      ? pgSql`${colRef} = ${wanted}`
      : pgSql`FALSE`;
  }

  if (TIMESTAMP_COLUMNS.has(field)) {
    return wanted instanceof Date
      ? pgSql`${colRef} = ${wanted.toISOString()}::timestamptz`
      : pgSql`FALSE`;
  }

  return typeof wanted === 'string'
    ? pgSql`${colRef} = ${wanted}`
    : pgSql`FALSE`;
}

function compileFieldOperators(field: string, ops: Row): PgSqlFragment {
  const parts: PgSqlFragment[] = [];

  if (field === '_id') {
    for (const [op, operand] of Object.entries(ops)) {
      if (op === '$eq') {
        parts.push(compileFieldEquality('_id', operand));
      } else if (op === '$ne') {
        parts.push(
          pgSql`u.id <> ${castId(operand).toHexString().toLowerCase()}`,
        );
      } else if (op === '$in' && Array.isArray(operand)) {
        const ids = operand.map((x) => castId(x).toHexString().toLowerCase());
        parts.push(pgSql`u.id = ANY(${ids}::text[])`);
      } else {
        throw new Error(`Unsupported _id operator: ${op}`);
      }
    }
    return pgJoin(parts, ' AND ');
  }

  if (field.endsWith('.0') && ops.$exists === true) {
    const baseField = field.slice(0, -2);
    const col = sqlColumnOf(baseField);
    if (!col || !STRING_ARRAY_COLUMNS.has(baseField)) return pgSql`FALSE`;
    return pgSql`(${pgRaw(`u.${col}`)} IS NOT NULL AND cardinality(${pgRaw(`u.${col}`)}) > 0)`;
  }

  const col = sqlColumnOf(field);
  if (!col) return pgSql`FALSE`;
  const colRef = pgRaw(`u.${col}`);

  for (const [op, operand] of Object.entries(ops)) {
    if (op === '$eq') {
      parts.push(compileFieldEquality(field, operand));
    } else if (op === '$ne') {
      parts.push(pgSql`NOT (${compileFieldEquality(field, operand)})`);
    } else if (op === '$exists') {
      parts.push(
        operand === true
          ? pgSql`NOT (${compileFieldEquality(field, null)}) OR ${field} = ANY(COALESCE(u.stored_null_keys, '{}'))`
          : pgSql`${compileFieldEquality(field, null)} AND NOT (${field} = ANY(COALESCE(u.stored_null_keys, '{}')))`,
      );
    } else if (op === '$lte' && operand instanceof Date) {
      parts.push(
        pgSql`(${colRef} IS NOT NULL AND ${colRef} <= ${operand.toISOString()}::timestamptz)`,
      );
    } else if (op === '$in' && Array.isArray(operand)) {
      const branches = operand.map((candidate) =>
        compileFieldEquality(field, candidate),
      );
      parts.push(
        branches.length === 0
          ? pgSql`FALSE`
          : pgSql`(${pgJoin(branches, ' OR ')})`,
      );
    } else if (
      op === '$regex' &&
      typeof operand === 'string' &&
      ops.$options === 'i'
    ) {
      parts.push(pgSql`(${colRef} IS NOT NULL AND ${colRef} ~* ${operand})`);
    } else if (op === '$options' && '$regex' in ops && operand === 'i') {
      parts.push(pgSql`TRUE`);
    } else if (op === '$type' && operand === 'string') {
      if (STRING_ARRAY_COLUMNS.has(field)) {
        parts.push(
          pgSql`(${colRef} IS NOT NULL AND cardinality(${colRef}) > 0)`,
        );
      } else {
        const rawCol = RAW_COMPANION_BY_FIELD[field];
        parts.push(
          rawCol
            ? pgSql`(${colRef} IS NOT NULL AND ${pgRaw(`u.${rawCol}`)} IS NULL)`
            : pgSql`${colRef} IS NOT NULL`,
        );
      }
    } else {
      throw new Error(`Unsupported filter operator on ${field}: ${op}`);
    }
  }
  return pgJoin(parts, ' AND ');
}

function compileFilterSql(filter: Row): PgSqlFragment {
  const entries = Object.entries(filter);
  if (entries.length === 0) return pgSql`TRUE`;
  const clauses: PgSqlFragment[] = [];

  for (const [key, wanted] of entries) {
    if (key === '$or' || key === '$and') {
      if (!Array.isArray(wanted)) {
        throw new Error(`Filter ${key} must be an array`);
      }
      if (wanted.length === 0) {
        clauses.push(key === '$or' ? pgSql`FALSE` : pgSql`TRUE`);
        continue;
      }
      const sub = wanted.map(
        (branch) => pgSql`(${compileFilterSql(branch as Row)})`,
      );
      clauses.push(
        key === '$or'
          ? pgSql`(${pgJoin(sub, ' OR ')})`
          : pgSql`(${pgJoin(sub, ' AND ')})`,
      );
      continue;
    }
    if (key.startsWith('$')) {
      throw new Error(`Unsupported top-level operator: ${key}`);
    }
    if (isOperatorObject(wanted)) {
      clauses.push(pgSql`(${compileFieldOperators(key, wanted)})`);
    } else {
      clauses.push(pgSql`(${compileFieldEquality(key, wanted)})`);
    }
  }
  return pgJoin(clauses, ' AND ');
}

function equalityFields(filter: Row): Row {
  const out: Row = {};
  for (const [key, value] of Object.entries(filter)) {
    if (!key.startsWith('$') && !isOperatorObject(value)) {
      out[key] = clone(value);
    }
  }
  return out;
}

function operatorsOf(update: Row): Row {
  const set: Row = {};
  const out: Row = {};
  for (const [key, value] of Object.entries(update)) {
    if (key.startsWith('$')) {
      if (!UPDATE_OPERATORS.has(key)) {
        throw new Error(`Unsupported update operator: ${key}`);
      }
      out[key] = value;
    } else {
      set[key] = value;
    }
  }
  if (Object.keys(set).length > 0) {
    out.$set = { ...((out.$set as Row | undefined) ?? {}), ...set };
  }
  return out;
}

function applyUpdateToDoc(
  doc: Row,
  update: Row,
  now: Date,
  inserting: boolean,
  strict?: false,
): Row {
  const next = cloneRow(doc);
  const rawOperators = operatorsOf(update);
  const accepted =
    !inserting && strict !== false
      ? Object.fromEntries(
          Object.entries(rawOperators).map(([operator, fields]) => [
            operator,
            Object.fromEntries(
              Object.entries(fields as Row).filter(([field]) =>
                OfflineUser.schema.path(field),
              ),
            ),
          ]),
        )
      : rawOperators;

  const set = accepted.$set as Row | undefined;
  if (set) {
    for (const [key, value] of Object.entries(set)) next[key] = clone(value);
  }
  const unset = accepted.$unset as Row | undefined;
  if (unset) {
    for (const key of Object.keys(unset)) delete next[key];
  }
  const inc = accepted.$inc as Row | undefined;
  if (inc) {
    for (const [key, by] of Object.entries(inc)) {
      const has = Object.prototype.hasOwnProperty.call(next, key);
      if (has && typeof next[key] !== 'number') {
        throw new Error(
          `Cannot apply $inc to a value of non-numeric type (${key})`,
        );
      }
      next[key] = (has ? (next[key] as number) : 0) + (by as number);
    }
  }
  const add = accepted.$addToSet as Row | undefined;
  if (add) {
    for (const [key, value] of Object.entries(add)) {
      const has = Object.prototype.hasOwnProperty.call(next, key);
      if (has && !Array.isArray(next[key])) {
        throw new Error(`Cannot apply $addToSet to a non-array field (${key})`);
      }
      const list = has ? [...(next[key] as unknown[])] : [];
      const items =
        isOperatorObject(value) && '$each' in value
          ? (value.$each as unknown[])
          : [value];
      for (const item of items) {
        if (!list.some((existing) => same(existing, item))) {
          list.push(clone(item));
        }
      }
      next[key] = list;
    }
  }
  if (inserting) {
    for (const [key, value] of Object.entries(INSERT_DEFAULTS)) {
      if (!Object.prototype.hasOwnProperty.call(next, key)) {
        next[key] = clone(value);
      }
    }
    next.createdAt = new Date(now.getTime());
    next.__v = 0;
  }
  next.updatedAt = new Date(now.getTime());
  return next;
}

const INSERT_COLUMN_NAMES = [
  'id',
  'version',
  'stored_null_keys',
  'withdraw_lock_seq',
  'quest_task_award_lock_seq',
  'session_version',
  'session_version_text',
  'sessions_revoked_at',
  'address',
  'id_crossmint',
  'id_firebase',
  'email',
  'username',
  'id_twitter',
  'country',
  'country_kind',
  'country_raw',
  'market',
  'locale',
  'locale_kind',
  'locale_raw',
  'privilege',
  'mobile',
  'phone',
  'wallet_address',
  'verified_phone_e164',
  'verified_phone_e164_kind',
  'verified_phone_e164_raw',
  'birthdate',
  'gender',
  'provider',
  'disabled',
  'disabled_text',
  'disabled_kind',
  'id_telegram',
  'wallet_frozen',
  'wallet_frozen_at',
  'wallet_frozen_by',
  'referred_by',
  'referred_by_kind',
  'referred_by_raw',
  'referral_window_days',
  'referral_bonus_eligible',
  'referral_code',
  'credit_score',
  'credit_tier',
  'revenuecat_app_user_id',
  'membership_tier',
  'id_line',
  'id_google',
  'id_facebook',
  'id_password',
  'retired_password_uids',
  'firebase_phone_uids',
  'email_verified',
  'email_verified_raw',
  'email_linked_at',
  'email_undeliverable_at',
  'email_undeliverable_reason',
  'email_undeliverable_fingerprint',
  'email_undeliverable_cleared_at',
  'legal_address',
  'state',
  'city',
  'zip',
  'email_mcb',
  'mycashback_linked_at',
  'mycashback_linked_by',
  'mycashback_link_released_at',
  'mycashback_linked_ids_kind',
  'mycashback_linked_ids_raw',
  'avatar_url',
  'consent',
  'age_attested_at',
  'terms_version_accepted',
  'terms_content_sha256_accepted',
  'terms_accepted_at',
  'deletion_requested_at',
  'deletion_scheduled_for',
  'deletion_scheduled_for_raw',
  'deletion_scheduled_for_kind',
  'deletion_scheduled_for_text',
  'anonymized_at',
  'anonymized_at_raw',
  'merged_into_user_id',
  'merged_into_user_id_raw',
  'merged_account_ids',
  'merged_account_ids_raw',
  'deletion_follows_user_id',
  'firebase_uid_pending_delete',
  'firebase_uid_pending_delete_kind',
  'firebase_uid_pending_delete_raw',
  'firebase_uids_pending_delete',
  'firebase_uids_pending_delete_kind',
  'firebase_uids_pending_delete_raw',
  'firebase_phones_pending_lookup',
  'created_at',
  'created_at_kind',
  'created_at_raw',
  'updated_at',
  'extra',
] as const;

const JSONB_COLS = new Set([
  'country_raw',
  'locale_raw',
  'verified_phone_e164_raw',
  'referred_by_raw',
  'email_verified_raw',
  'mycashback_linked_ids_raw',
  'consent',
  'deletion_scheduled_for_raw',
  'anonymized_at_raw',
  'merged_into_user_id_raw',
  'merged_account_ids_raw',
  'firebase_uid_pending_delete_raw',
  'firebase_uids_pending_delete_raw',
  'created_at_raw',
  'extra',
]);

const TEXT_ARRAY_COLS = new Set([
  'stored_null_keys',
  'retired_password_uids',
  'firebase_phone_uids',
  'merged_account_ids',
  'firebase_uids_pending_delete',
  'firebase_phones_pending_lookup',
]);

const TIMESTAMPTZ_COLS = new Set(TIMESTAMP_COLUMNS.values());

function colParamSql(col: string, val: unknown): PgSqlFragment {
  if (JSONB_COLS.has(col)) return pgSql`${val}::jsonb`;
  if (TEXT_ARRAY_COLS.has(col)) return pgSql`${val}::text[]`;
  if (TIMESTAMPTZ_COLS.has(col)) return pgSql`${val}::timestamptz`;
  return pgSql`${val}`;
}

export async function insertEncodedUserRow(
  exec: PgQueryExecutor,
  usersTable: PgRawSql,
  linksTable: PgRawSql,
  doc: Row,
): Promise<void> {
  const { columns, mycashbackLinks } = encodeUserRow(doc);
  const colNames = pgRaw(INSERT_COLUMN_NAMES.join(', '));
  const vals = pgJoin(
    INSERT_COLUMN_NAMES.map((c) => colParamSql(c, columns[c])),
    ', ',
  );
  await exec.query(
    pgSql`INSERT INTO ${usersTable} (${colNames}) VALUES (${vals})`,
  );
  for (let i = 0; i < mycashbackLinks.length; i += 1) {
    await exec.query(pgSql`
      INSERT INTO ${linksTable} (user_id, array_index, mycashback_id)
      VALUES (${columns.id}, ${i}, ${mycashbackLinks[i]})
    `);
  }
}

async function updateEncodedUserRow(
  exec: PgQueryExecutor,
  usersTable: PgRawSql,
  linksTable: PgRawSql,
  doc: Row,
): Promise<void> {
  const { columns, mycashbackLinks } = encodeUserRow(doc);
  const assignments = pgJoin(
    INSERT_COLUMN_NAMES.filter((c) => c !== 'id').map(
      (c) => pgSql`${pgRaw(c)} = ${colParamSql(c, columns[c])}`,
    ),
    ', ',
  );
  await exec.query(pgSql`
    UPDATE ${usersTable}
    SET ${assignments}
    WHERE id = ${columns.id}
  `);
  await exec.query(pgSql`
    DELETE FROM ${linksTable} WHERE user_id = ${columns.id}
  `);
  for (let i = 0; i < mycashbackLinks.length; i += 1) {
    await exec.query(pgSql`
      INSERT INTO ${linksTable} (user_id, array_index, mycashback_id)
      VALUES (${columns.id}, ${i}, ${mycashbackLinks[i]})
    `);
  }
}

/**
 * PostgreSQL adapter for {@link UserAccountPort} backed by `users`
 * (`0005` + `0043` + `0055` + `0056`) and `user_mycashback_links` (`0005`),
 * using parameterized queries via `pg-sql.ts`.
 */
export class PostgresUserAccountAdapter extends UserAccountPort {
  private readonly db: PgPoolExecutor;
  private readonly usersTable: PgRawSql;
  private readonly linksTable: PgRawSql;
  private readonly schemaName: string | undefined;

  constructor(connection: PgPoolConnection, schema?: string) {
    super();
    this.db = toPgPoolExecutor(connection);
    this.schemaName = schema;
    this.usersTable = pgTable('users', schema);
    this.linksTable = pgTable('user_mycashback_links', schema);
  }

  private linkAggJoin(): PgSqlFragment {
    return pgSql`
      LEFT JOIN LATERAL (
        SELECT array_agg(l.mycashback_id ORDER BY l.array_index ASC) AS mycashback_link_ids
        FROM ${this.linksTable} l
        WHERE l.user_id = u.id
      ) lagg ON TRUE
    `;
  }

  private async selectMatchingDocs(
    exec: PgQueryExecutor,
    whereSql: PgSqlFragment,
    options: { limit?: number; offset?: number; forUpdate?: boolean } = {},
  ): Promise<Row[]> {
    const limitSql =
      options.limit !== undefined && options.limit > 0
        ? pgSql`LIMIT ${options.limit}`
        : pgSql``;
    const offsetSql =
      options.offset !== undefined && options.offset > 0
        ? pgSql`OFFSET ${options.offset}`
        : pgSql``;
    const lockSql = options.forUpdate ? pgSql`FOR UPDATE OF u` : pgSql``;
    const rows = await exec.query<PgUserRow>(pgSql`
      SELECT ${ALL_SELECT_SQL}, lagg.mycashback_link_ids
      FROM ${this.usersTable} u
      ${this.linkAggJoin()}
      WHERE ${whereSql}
      ORDER BY u.seq ASC NULLS LAST, u.id ASC
      ${limitSql}
      ${offsetSql}
      ${lockSql}
    `);
    return rows.map(decodeUserRow);
  }

  async findMany(
    filter: Record<string, unknown>,
    projection?: UserAccountProjection,
  ): Promise<UserAccountReadRow[]> {
    const docs = await this.selectMatchingDocs(
      this.db,
      compileFilterSql(filter),
    );
    return docs.map(
      (doc) =>
        OfflineUser.hydrate(
          projection ? project(doc, projection) : cloneRow(doc),
          projection && { _id: 1, ...projection },
        ).toObject() as unknown as UserAccountReadRow,
    );
  }

  async findManyLean(
    filter: Record<string, unknown>,
    projection: UserAccountProjection,
  ): Promise<Record<string, unknown>[]> {
    const docs = await this.selectMatchingDocs(
      this.db,
      compileFilterSql(filter),
    );
    return docs.map((doc) => project(doc, projection));
  }

  async findByIdLean(
    id: unknown,
    projection: UserAccountProjection,
  ): Promise<Record<string, unknown> | null> {
    return this.findByIdProject(id, projection);
  }

  async findOne(
    filter: Record<string, unknown>,
  ): Promise<Record<string, unknown> | null> {
    const docs = await this.selectMatchingDocs(
      this.db,
      compileFilterSql(filter),
      { limit: 1 },
    );
    return docs[0] ? hydrated(docs[0]) : null;
  }

  async findById(id: unknown): Promise<Record<string, unknown> | null> {
    const idHex = castId(id).toHexString().toLowerCase();
    const docs = await this.selectMatchingDocs(
      this.db,
      pgSql`u.id = ${idHex}`,
      { limit: 1 },
    );
    return docs[0] ? hydrated(docs[0]) : null;
  }

  async findByIdSelect(
    id: unknown,
    fields: string,
  ): Promise<Record<string, unknown> | null> {
    return this.findByIdProject(id, selectedFields(fields));
  }

  async findByIdProject(
    id: unknown,
    projection: UserAccountProjection,
  ): Promise<Record<string, unknown> | null> {
    const idHex = castId(id).toHexString().toLowerCase();
    const docs = await this.selectMatchingDocs(
      this.db,
      pgSql`u.id = ${idHex}`,
      { limit: 1 },
    );
    return docs[0] ? project(docs[0], projection) : null;
  }

  async findOneSelect(
    filter: Record<string, unknown>,
    fields: string,
  ): Promise<Record<string, unknown> | null> {
    const docs = await this.selectMatchingDocs(
      this.db,
      compileFilterSql(filter),
      { limit: 1 },
    );
    return docs[0] ? project(docs[0], selectedFields(fields)) : null;
  }

  async findPage(
    filter: Record<string, unknown>,
    projection: UserAccountProjection,
    skip: number,
    limit: number,
  ): Promise<Record<string, unknown>[]> {
    const docs = await this.selectMatchingDocs(
      this.db,
      compileFilterSql(filter),
      { offset: skip, limit },
    );
    return docs.map((doc) =>
      OfflineUser.hydrate(project(doc, projection), projection).toObject<Row>(),
    );
  }

  async countAll(filter: Record<string, unknown>): Promise<number> {
    return this.count(filter, 0);
  }

  async findFirst(
    filter: Record<string, unknown>,
  ): Promise<Record<string, unknown>[]> {
    const docs = await this.selectMatchingDocs(
      this.db,
      compileFilterSql(filter),
      { limit: 1 },
    );
    return docs[0]
      ? [OfflineUser.hydrate(cloneRow(docs[0])).toObject<Row>()]
      : [];
  }

  async count(filter: Record<string, unknown>, limit: number): Promise<number> {
    const whereSql = compileFilterSql(filter);
    const row =
      limit > 0
        ? await this.db.queryOne<{ count: number }>(pgSql`
            SELECT count(*)::int AS count
            FROM (
              SELECT u.id
              FROM ${this.usersTable} u
              WHERE ${whereSql}
              LIMIT ${limit}
            ) limited
          `)
        : await this.db.queryOne<{ count: number }>(pgSql`
            SELECT count(*)::int AS count
            FROM ${this.usersTable} u
            WHERE ${whereSql}
          `);
    return Number(row?.count ?? 0);
  }

  async exists(
    filter: Record<string, unknown>,
    hint?: string,
  ): Promise<boolean> {
    if (hint !== undefined) {
      const idxRow =
        this.schemaName !== undefined
          ? await this.db.queryOne<{ indexname: string }>(pgSql`
              SELECT indexname
              FROM pg_indexes
              WHERE schemaname = ${this.schemaName}
                AND tablename = 'users'
                AND indexname = ${hint}
              LIMIT 1
            `)
          : await this.db.queryOne<{ indexname: string }>(pgSql`
              SELECT indexname
              FROM pg_indexes
              WHERE schemaname = current_schema()
                AND tablename = 'users'
                AND indexname = ${hint}
              LIMIT 1
            `);
      if (!idxRow) {
        throw new Error(
          `hint provided (${hint}) does not correspond to an existing index`,
        );
      }
    }
    const row = await this.db.queryOne<{ found: number }>(pgSql`
      SELECT 1 AS found
      FROM ${this.usersTable} u
      WHERE ${compileFilterSql(filter)}
      LIMIT 1
    `);
    return Boolean(row);
  }

  async updateOne(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options?: { strict: false },
  ): Promise<void> {
    const whereSql = compileFilterSql(filter);
    await this.runWriteTx(async (tx) => {
      const docs = await this.selectMatchingDocs(tx, whereSql, {
        limit: 1,
        forUpdate: true,
      });
      if (!docs[0]) return;
      const next = applyUpdateToDoc(
        docs[0],
        update,
        new Date(),
        false,
        options?.strict,
      );
      await updateEncodedUserRow(tx, this.usersTable, this.linksTable, next);
    });
  }

  async updateMany(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
  ): Promise<void> {
    const whereSql = compileFilterSql(filter);
    await this.runWriteTx(async (tx) => {
      const docs = await this.selectMatchingDocs(tx, whereSql, {
        forUpdate: true,
      });
      const now = new Date();
      for (const doc of docs) {
        const next = applyUpdateToDoc(doc, update, now, false);
        await updateEncodedUserRow(tx, this.usersTable, this.linksTable, next);
      }
    });
  }

  async clearMemberAddressUndeliverable(input: {
    addresses: readonly string[];
    fingerprint: string;
    clearedAt: Date;
  }): Promise<number> {
    const addrs = [...input.addresses];
    if (addrs.length === 0) return 0;
    const rows = await this.db.query<{ id: string }>(pgSql`
      UPDATE ${this.usersTable}
      SET
        email_undeliverable_cleared_at = ${input.clearedAt.toISOString()}::timestamptz,
        email_undeliverable_at = NULL,
        email_undeliverable_reason = NULL,
        email_undeliverable_fingerprint = NULL,
        stored_null_keys = array_remove(
          array_remove(
            array_remove(
              array_remove(stored_null_keys, 'email_undeliverable_at'),
              'email_undeliverable_reason'
            ),
            'email_undeliverable_fingerprint'
          ),
          'email_undeliverable_cleared_at'
        ),
        updated_at = ${new Date().toISOString()}::timestamptz
      WHERE email = ANY(${addrs}::text[])
        AND email_undeliverable_fingerprint = ${input.fingerprint}
      RETURNING id
    `);
    return rows.length;
  }

  async modifyById(
    id: unknown,
    update: Record<string, unknown>,
    options: UserAccountWriteOptions,
  ): Promise<Record<string, unknown> | null> {
    const idObj = castId(id);
    return this.modify({ _id: idObj }, update, options);
  }

  modifyOne(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options: UserAccountWriteOptions,
  ): Promise<Record<string, unknown> | null> {
    return this.modify(filter, update, options);
  }

  private async modify(
    filter: Row,
    update: Row,
    options: UserAccountWriteOptions,
  ): Promise<Row | null> {
    for (const key of Object.keys(options)) {
      if (!WRITE_OPTIONS.has(key)) {
        throw new Error(`Unsupported write option: ${key}`);
      }
    }
    const whereSql = compileFilterSql(filter);
    return this.runWriteTx(async (tx) => {
      const docs = await this.selectMatchingDocs(tx, whereSql, {
        limit: 1,
        forUpdate: true,
      });
      const existing = docs[0] ?? null;
      if (!existing && options.upsert !== true) return null;

      const now = new Date();
      const inserting = !existing;
      const before = existing;
      const base = inserting
        ? { _id: new Types.ObjectId(), ...equalityFields(filter) }
        : before!;
      const after = applyUpdateToDoc(base, update, now, inserting, false);

      if (inserting) {
        await insertEncodedUserRow(tx, this.usersTable, this.linksTable, after);
      } else {
        await updateEncodedUserRow(tx, this.usersTable, this.linksTable, after);
      }

      const answered = options.returnDocument === 'after' ? after : before;
      if (!answered) return null;
      return options.lean ? cloneRow(answered) : hydrated(answered);
    });
  }

  private async runWriteTx<T>(
    fn: (tx: PgQueryExecutor) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.db.runInPoolTransaction(fn);
    } catch (error) {
      if (isPgUniqueViolation(error)) {
        throw new DuplicateKeyError('A unique key refused the write.', {
          cause: error,
        });
      }
      throw error;
    }
  }
}
