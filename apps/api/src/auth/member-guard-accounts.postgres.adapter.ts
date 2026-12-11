import { Error as MongooseError, Types } from 'mongoose';

import {
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';

import {
  MemberGuardAccountsPort,
  type MemberLinkedSocialField,
  type MemberLoginRow,
  type MemberMergedLoginHopRow,
  type MemberSessionStateRow,
} from './member-guard-accounts.port';

const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;
const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

function utcCol(col: string, alias: string = col): string {
  return `to_char(${col} AT TIME ZONE 'UTC', ${UTC_FMT}) AS ${alias}`;
}

type ExtraBag = {
  __pg_raw?: Record<string, unknown>;
};

type PgSessionStateRow = {
  id: string;
  disabled: boolean | null;
  disabled_text: string | null;
  session_version: string | number | null;
  session_version_text: string | null;
  merged_into_user_id: string | null;
  merged_into_user_id_raw: unknown;
  stored_null_keys: string[] | null;
  extra: ExtraBag | null;
};

type PgLoginHopRow = {
  id: string;
  merged_into_user_id: string | null;
  merged_into_user_id_raw: unknown;
  disabled: boolean | null;
  disabled_text: string | null;
  anonymized_at: string | null;
  anonymized_at_raw: unknown;
  sessions_revoked_at: string | null;
  verified_phone_e164: string | null;
  verified_phone_e164_kind: string | null;
  verified_phone_e164_raw: unknown;
  id_firebase: string | null;
  id_password: string | null;
  id_google: string | null;
  id_facebook: string | null;
  provider: string | null;
  retired_password_uids: string[] | null;
  stored_null_keys: string[] | null;
  extra: ExtraBag | null;
};

type PgLoginRow = {
  id: string;
  id_firebase: string | null;
  id_google: string | null;
  id_facebook: string | null;
  id_password: string | null;
  retired_password_uids: string[] | null;
  disabled: boolean | null;
  disabled_text: string | null;
  sessions_revoked_at: string | null;
  verified_phone_e164: string | null;
  verified_phone_e164_kind: string | null;
  verified_phone_e164_raw: unknown;
  provider: string | null;
  merged_into_user_id: string | null;
  merged_into_user_id_raw: unknown;
  stored_null_keys: string[] | null;
  extra: ExtraBag | null;
};

function nullKeySet(keys: string[] | null): Set<string> {
  return new Set(Array.isArray(keys) ? keys : []);
}

function rawOverride(extra: ExtraBag | null, key: string): unknown {
  if (!extra || typeof extra !== 'object') return undefined;
  const raw = extra.__pg_raw;
  if (!raw || typeof raw !== 'object') return undefined;
  return key in raw ? raw[key] : undefined;
}

function assignDisabled(
  out: Record<string, unknown>,
  row: {
    disabled: boolean | null;
    disabled_text: string | null;
    extra: ExtraBag | null;
  },
  nulls: Set<string>,
): void {
  if (nulls.has('disabled')) {
    out.disabled = null;
    return;
  }
  const override = rawOverride(row.extra, 'disabled');
  if (override !== undefined) {
    out.disabled = override;
    return;
  }
  if (row.disabled_text !== null) {
    out.disabled = row.disabled_text;
    return;
  }
  if (row.disabled !== null) {
    out.disabled = row.disabled;
  }
}

function assignSessionVersion(
  out: Record<string, unknown>,
  row: {
    session_version: string | number | null;
    session_version_text: string | null;
    extra: ExtraBag | null;
  },
  nulls: Set<string>,
): void {
  if (nulls.has('session_version')) {
    out.session_version = null;
    return;
  }
  const override = rawOverride(row.extra, 'session_version');
  if (override !== undefined) {
    out.session_version = override;
    return;
  }
  if (row.session_version_text !== null) {
    out.session_version = row.session_version_text;
    return;
  }
  if (row.session_version !== null) {
    out.session_version = Number(row.session_version);
  }
}

function assignMergedIntoUserId(
  out: Record<string, unknown>,
  row: {
    merged_into_user_id: string | null;
    merged_into_user_id_raw: unknown;
  },
  nulls: Set<string>,
): void {
  if (nulls.has('merged_into_user_id')) {
    out.merged_into_user_id = null;
    return;
  }
  if (row.merged_into_user_id_raw !== null) {
    out.merged_into_user_id = row.merged_into_user_id_raw;
    return;
  }
  if (row.merged_into_user_id !== null) {
    out.merged_into_user_id = new Types.ObjectId(row.merged_into_user_id);
  }
}

function assignPlainTextField(
  out: Record<string, unknown>,
  key: string,
  colValue: string | null,
  extra: ExtraBag | null,
  nulls: Set<string>,
): void {
  if (nulls.has(key)) {
    out[key] = null;
    return;
  }
  const override = rawOverride(extra, key);
  if (override !== undefined) {
    out[key] = override;
    return;
  }
  if (colValue !== null) {
    out[key] = colValue;
  }
}

function assignTimestampField(
  out: Record<string, unknown>,
  key: string,
  isoValue: string | null,
  rawColumn: unknown,
  extra: ExtraBag | null,
  nulls: Set<string>,
): void {
  if (nulls.has(key)) {
    out[key] = null;
    return;
  }
  if (rawColumn !== null && rawColumn !== undefined) {
    out[key] = rawColumn;
    return;
  }
  const override = rawOverride(extra, key);
  if (override !== undefined) {
    out[key] = override;
    return;
  }
  if (isoValue !== null) {
    out[key] = new Date(isoValue);
  }
}

function assignVerifiedPhone(
  out: Record<string, unknown>,
  row: {
    verified_phone_e164: string | null;
    verified_phone_e164_kind: string | null;
    verified_phone_e164_raw: unknown;
    extra: ExtraBag | null;
  },
  nulls: Set<string>,
): void {
  if (
    row.verified_phone_e164_kind === 'null' ||
    nulls.has('verified_phone_e164')
  ) {
    out.verified_phone_e164 = null;
    return;
  }
  if (row.verified_phone_e164_raw !== null) {
    out.verified_phone_e164 = row.verified_phone_e164_raw;
    return;
  }
  const override = rawOverride(row.extra, 'verified_phone_e164');
  if (override !== undefined) {
    out.verified_phone_e164 = override;
    return;
  }
  if (row.verified_phone_e164 !== null) {
    out.verified_phone_e164 = row.verified_phone_e164;
  }
}

function assignRetiredPasswords(
  out: Record<string, unknown>,
  row: { retired_password_uids: string[] | null; extra: ExtraBag | null },
  nulls: Set<string>,
): void {
  if (nulls.has('retired_password_uids')) {
    out.retired_password_uids = null;
    return;
  }
  const override = rawOverride(row.extra, 'retired_password_uids');
  if (override !== undefined) {
    out.retired_password_uids = override;
    return;
  }
  if (row.retired_password_uids !== null) {
    out.retired_password_uids = row.retired_password_uids;
  }
}

function mapLoginRow(row: PgLoginRow): MemberLoginRow {
  const nulls = nullKeySet(row.stored_null_keys);
  const out: Record<string, unknown> = {
    _id: new Types.ObjectId(row.id),
  };
  assignPlainTextField(out, 'id_firebase', row.id_firebase, row.extra, nulls);
  assignPlainTextField(out, 'id_google', row.id_google, row.extra, nulls);
  assignPlainTextField(out, 'id_facebook', row.id_facebook, row.extra, nulls);
  assignPlainTextField(out, 'id_password', row.id_password, row.extra, nulls);
  assignRetiredPasswords(out, row, nulls);
  assignDisabled(out, row, nulls);
  assignTimestampField(
    out,
    'sessions_revoked_at',
    row.sessions_revoked_at,
    null,
    row.extra,
    nulls,
  );
  assignVerifiedPhone(out, row, nulls);
  assignPlainTextField(out, 'provider', row.provider, row.extra, nulls);
  assignMergedIntoUserId(out, row, nulls);
  return out as MemberLoginRow;
}

const LOGIN_SELECT = pgRaw(`
  id,
  id_firebase,
  id_google,
  id_facebook,
  id_password,
  retired_password_uids,
  disabled,
  disabled_text,
  ${utcCol('sessions_revoked_at')},
  verified_phone_e164,
  verified_phone_e164_kind,
  verified_phone_e164_raw,
  provider,
  merged_into_user_id,
  merged_into_user_id_raw,
  stored_null_keys,
  extra
`);

/**
 * PostgreSQL adapter for {@link MemberGuardAccountsPort} backed by `users`
 * (`0005` + `0043` + `0055`), using parameterized queries via `pg-sql.ts`.
 */
export class PostgresMemberGuardAccountsAdapter extends MemberGuardAccountsPort {
  private readonly db: PgQueryExecutor;
  private readonly usersTable: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.usersTable = pgTable('users', schema);
  }

  async readSessionState(
    subject: string,
  ): Promise<MemberSessionStateRow | null> {
    if (typeof subject !== 'string' || !OBJECT_ID_HEX.test(subject)) {
      throw new MongooseError.CastError('ObjectId', subject, '_id');
    }
    const row = await this.db.queryOne<PgSessionStateRow>(pgSql`
      SELECT
        id,
        disabled,
        disabled_text,
        session_version,
        session_version_text,
        merged_into_user_id,
        merged_into_user_id_raw,
        stored_null_keys,
        extra
      FROM ${this.usersTable}
      WHERE id = ${subject.toLowerCase()}
      LIMIT 1
    `);
    if (!row) return null;
    const nulls = nullKeySet(row.stored_null_keys);
    const out: Record<string, unknown> = {
      _id: new Types.ObjectId(row.id),
    };
    assignDisabled(out, row, nulls);
    assignSessionVersion(out, row, nulls);
    assignMergedIntoUserId(out, row, nulls);
    return out as MemberSessionStateRow;
  }

  async readMergedLoginHop(
    id: Types.ObjectId,
  ): Promise<MemberMergedLoginHopRow | null> {
    const idHex = id.toHexString().toLowerCase();
    const hopSelect = pgRaw(`
      id,
      merged_into_user_id,
      merged_into_user_id_raw,
      disabled,
      disabled_text,
      ${utcCol('anonymized_at')},
      anonymized_at_raw,
      ${utcCol('sessions_revoked_at')},
      verified_phone_e164,
      verified_phone_e164_kind,
      verified_phone_e164_raw,
      id_firebase,
      id_password,
      id_google,
      id_facebook,
      provider,
      retired_password_uids,
      stored_null_keys,
      extra
    `);
    const row = await this.db.queryOne<PgLoginHopRow>(pgSql`
      SELECT ${hopSelect}
      FROM ${this.usersTable}
      WHERE id = ${idHex}
      LIMIT 1
    `);
    if (!row) return null;
    const nulls = nullKeySet(row.stored_null_keys);
    const out: Record<string, unknown> = {
      _id: new Types.ObjectId(row.id),
    };
    assignMergedIntoUserId(out, row, nulls);
    assignDisabled(out, row, nulls);
    assignTimestampField(
      out,
      'anonymized_at',
      row.anonymized_at,
      row.anonymized_at_raw,
      row.extra,
      nulls,
    );
    assignTimestampField(
      out,
      'sessions_revoked_at',
      row.sessions_revoked_at,
      null,
      row.extra,
      nulls,
    );
    assignVerifiedPhone(out, row, nulls);
    assignPlainTextField(out, 'id_firebase', row.id_firebase, row.extra, nulls);
    assignPlainTextField(out, 'id_password', row.id_password, row.extra, nulls);
    assignPlainTextField(out, 'id_google', row.id_google, row.extra, nulls);
    assignPlainTextField(out, 'id_facebook', row.id_facebook, row.extra, nulls);
    assignPlainTextField(out, 'provider', row.provider, row.extra, nulls);
    assignRetiredPasswords(out, row, nulls);
    return out as MemberMergedLoginHopRow;
  }

  async findLoginByUid(
    uid: unknown,
    linkedSocialField: MemberLinkedSocialField | null,
  ): Promise<MemberLoginRow | null> {
    if (typeof uid !== 'string') return null;
    const linkedClause =
      linkedSocialField === 'id_google'
        ? pgSql` OR id_google = ${uid}`
        : linkedSocialField === 'id_facebook'
          ? pgSql` OR id_facebook = ${uid}`
          : pgSql``;
    const row = await this.db.queryOne<PgLoginRow>(pgSql`
      SELECT ${LOGIN_SELECT}
      FROM ${this.usersTable}
      WHERE (id_firebase = ${uid}${linkedClause})
      ORDER BY seq ASC NULLS LAST, id ASC
      LIMIT 1
    `);
    return row ? mapLoginRow(row) : null;
  }

  async findLoginByVerifiedEmail(
    email: unknown,
  ): Promise<MemberLoginRow | null> {
    if (typeof email !== 'string') return null;
    const row = await this.db.queryOne<PgLoginRow>(pgSql`
      SELECT ${LOGIN_SELECT}
      FROM ${this.usersTable}
      WHERE email = ${email}
        AND email_verified = true
        AND email_verified_raw IS NULL
        AND NOT ('email_verified' = ANY(COALESCE(stored_null_keys, '{}')))
      ORDER BY seq ASC NULLS LAST, id ASC
      LIMIT 1
    `);
    return row ? mapLoginRow(row) : null;
  }
}
