import { Types } from 'mongoose';

import { currentWriteFence } from 'src/common/scheduler-lock/scheduler-fence';
import {
  PgSqlFragment,
  pgJoin,
  pgRaw,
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
  StuckReservationsPort,
  type CachedDeeplinkIdentity,
  type CachedDeeplinkRow,
  type StuckReservationAdoption,
  type StuckReservationRecord,
} from './stuck-reservations.port';

type ReservationSqlRow = {
  id: string;
  source: string | null;
  source_kind: string | null;
  source_raw: unknown;
  user_id: string | null;
  user_id_kind: string | null;
  user_id_raw: unknown;
  offer_id: string | null;
  offer_id_kind: string | null;
  offer_id_raw: unknown;
  merchant_id: string | null;
  merchant_id_kind: string | null;
  merchant_id_raw: unknown;
  destination_hash: string | null;
  destination_hash_kind: string | null;
  destination_hash_raw: unknown;
  destination_url: string | null;
  destination_url_kind: string | null;
  destination_url_raw: unknown;
  status: string | null;
  owner_token: string | null;
  attempt_token: string | null;
  lease_expires_at_iso: string | null;
  lease_expires_at_kind: string | null;
  lease_expires_at_raw: unknown;
  provider_started_at_iso: string | null;
  provider_started_at_kind: string | null;
  provider_started_at_raw: unknown;
  provider_succeeded_at_iso: string | null;
  provider_rejected_at_iso: string | null;
  provider_status_code: number | null;
  provider_status_code_kind: string | null;
  provider_status_code_raw: unknown;
  committed_at_iso: string | null;
  pre_mint_failed_at_iso: string | null;
  failure_code: string | null;
  tracked_deeplink: string | null;
  tracked_deeplink_kind: string | null;
  tracked_deeplink_raw: unknown;
  expires_at_iso: string | null;
  created_at_iso: string | null;
  updated_at_iso: string | null;
  ops_alerted_at_iso: string | null;
  extra: Record<string, unknown> | null;
};

type DeeplinkSqlRow = {
  id: string;
  source: string | null;
  source_kind: string | null;
  source_number: number | null;
  user_id: string | null;
  user_id_kind: string | null;
  offer_id: string | null;
  offer_id_text: string | null;
  offer_id_kind: string | null;
  merchant_id: string | null;
  destination_hash: string | null;
  destination_hash_kind: string | null;
  destination_hash_number: number | null;
  destination_url: string | null;
  destination_url_kind: string | null;
  deeplink: string | null;
  created_at_iso: string | null;
  updated_at_iso: string | null;
  extra: Record<string, unknown> | null;
};

type Row = Record<string, unknown>;

function isPlainObject(value: unknown): value is Row {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

function decodeWithMarkers(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(decodeWithMarkers);
  }
  if (isPlainObject(value)) {
    if (typeof value.$oid === 'string' && Object.keys(value).length === 1) {
      return new Types.ObjectId(value.$oid);
    }
    if (typeof value.$date === 'string' && Object.keys(value).length === 1) {
      return new Date(value.$date);
    }
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, decodeWithMarkers(v)]),
    );
  }
  return value;
}

function readExtra(extra: unknown): Row {
  return isPlainObject(extra) ? extra : {};
}

function readStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : [];
}

function decodePresenceField(
  kind: string | null,
  colValue: unknown,
  rawFields: Row,
  field: string,
): { present: boolean; value: unknown } {
  if (Object.prototype.hasOwnProperty.call(rawFields, field)) {
    return { present: true, value: decodeWithMarkers(rawFields[field]) };
  }
  if (kind === null) {
    return { present: false, value: undefined };
  }
  if (kind === 'null') {
    return { present: true, value: null };
  }
  return { present: true, value: colValue };
}

export function decodeReservationRow(
  row: ReservationSqlRow,
): StuckReservationRecord {
  const extra = readExtra(row.extra);
  const absents = new Set(readStringArray(extra.__absent_keys));
  const nulls = new Set(readStringArray(extra.__null_keys));
  const rawFields = isPlainObject(extra.__raw_fields) ? extra.__raw_fields : {};

  const out: Row = { _id: row.id };

  const assignPresence = (
    field: string,
    kind: string | null,
    val: unknown,
  ): void => {
    const res = decodePresenceField(kind, val, rawFields, field);
    if (res.present) {
      out[field] = res.value;
    }
  };

  assignPresence('source', row.source_kind, row.source);
  if (Object.prototype.hasOwnProperty.call(rawFields, 'user_id')) {
    out.user_id = decodeWithMarkers(rawFields.user_id);
  } else if (row.user_id_kind === 'null') {
    out.user_id = null;
  } else if (row.user_id_kind === 'value' && row.user_id !== null) {
    out.user_id = new Types.ObjectId(row.user_id);
  }
  assignPresence(
    'offer_id',
    row.offer_id_kind,
    row.offer_id === null ? null : Number(row.offer_id),
  );
  assignPresence(
    'merchant_id',
    row.merchant_id_kind,
    row.merchant_id === null ? null : Number(row.merchant_id),
  );
  assignPresence(
    'destination_hash',
    row.destination_hash_kind,
    row.destination_hash,
  );
  assignPresence(
    'destination_url',
    row.destination_url_kind,
    row.destination_url,
  );
  assignPresence(
    'lease_expires_at',
    row.lease_expires_at_kind,
    row.lease_expires_at_iso === null
      ? null
      : new Date(row.lease_expires_at_iso),
  );
  assignPresence(
    'provider_started_at',
    row.provider_started_at_kind,
    row.provider_started_at_iso === null
      ? null
      : new Date(row.provider_started_at_iso),
  );
  assignPresence(
    'provider_status_code',
    row.provider_status_code_kind,
    row.provider_status_code,
  );
  assignPresence(
    'tracked_deeplink',
    row.tracked_deeplink_kind,
    row.tracked_deeplink,
  );

  const assignSimple = (field: string, val: unknown): void => {
    if (absents.has(field)) return;
    if (nulls.has(field)) {
      out[field] = null;
      return;
    }
    if (Object.prototype.hasOwnProperty.call(rawFields, field)) {
      out[field] = decodeWithMarkers(rawFields[field]);
      return;
    }
    if (val !== null) {
      out[field] = val;
    }
  };

  assignSimple('status', row.status);
  assignSimple('owner_token', row.owner_token);
  assignSimple('attempt_token', row.attempt_token);
  assignSimple(
    'provider_succeeded_at',
    row.provider_succeeded_at_iso === null
      ? null
      : new Date(row.provider_succeeded_at_iso),
  );
  assignSimple(
    'provider_rejected_at',
    row.provider_rejected_at_iso === null
      ? null
      : new Date(row.provider_rejected_at_iso),
  );
  assignSimple(
    'committed_at',
    row.committed_at_iso === null ? null : new Date(row.committed_at_iso),
  );
  assignSimple(
    'pre_mint_failed_at',
    row.pre_mint_failed_at_iso === null
      ? null
      : new Date(row.pre_mint_failed_at_iso),
  );
  assignSimple('failure_code', row.failure_code);
  assignSimple(
    'expires_at',
    row.expires_at_iso === null ? null : new Date(row.expires_at_iso),
  );
  assignSimple(
    'created_at',
    row.created_at_iso === null ? null : new Date(row.created_at_iso),
  );
  assignSimple(
    'updated_at',
    row.updated_at_iso === null ? null : new Date(row.updated_at_iso),
  );
  assignSimple(
    'ops_alerted_at',
    row.ops_alerted_at_iso === null ? null : new Date(row.ops_alerted_at_iso),
  );

  if (isPlainObject(extra.__extra_props)) {
    Object.assign(out, decodeWithMarkers(extra.__extra_props));
  }

  return out as unknown as StuckReservationRecord;
}

function decodeDeeplinkRow(row: DeeplinkSqlRow): CachedDeeplinkRow {
  const extra = readExtra(row.extra);
  const absents = new Set(readStringArray(extra.__absent_keys));
  const nulls = new Set(readStringArray(extra.__null_keys));
  const rawFields = isPlainObject(extra.__raw_fields) ? extra.__raw_fields : {};

  const out: Row = {
    _id: new Types.ObjectId(row.id),
  };

  if (!absents.has('source')) {
    if (row.source_kind === 'null' || nulls.has('source')) out.source = null;
    else if (row.source_kind === 'number') out.source = row.source_number;
    else if (row.source_kind === 'string') out.source = row.source;
    else if (row.source !== null) out.source = row.source;
  }

  if (!absents.has('user_id')) {
    if (Object.prototype.hasOwnProperty.call(rawFields, 'user_id')) {
      out.user_id = decodeWithMarkers(rawFields.user_id);
    } else if (row.user_id_kind === 'null' || nulls.has('user_id')) {
      out.user_id = null;
    } else if (row.user_id_kind === 'string') {
      out.user_id = row.user_id;
    } else if (row.user_id !== null) {
      out.user_id = new Types.ObjectId(row.user_id);
    }
  }

  if (!absents.has('offer_id')) {
    if (row.offer_id_kind === 'null' || nulls.has('offer_id')) {
      out.offer_id = null;
    } else if (row.offer_id_kind === 'string') {
      out.offer_id = row.offer_id_text;
    } else if (row.offer_id_kind === 'number' && row.offer_id !== null) {
      out.offer_id = Number(row.offer_id);
    } else if (row.offer_id !== null) {
      out.offer_id = Number(row.offer_id);
    }
  }

  if (!absents.has('merchant_id')) {
    if (Object.prototype.hasOwnProperty.call(rawFields, 'merchant_id')) {
      out.merchant_id = decodeWithMarkers(rawFields.merchant_id);
    } else if (nulls.has('merchant_id')) {
      out.merchant_id = null;
    } else if (row.merchant_id !== null) {
      out.merchant_id = Number(row.merchant_id);
    }
  }

  if (!absents.has('destination_hash')) {
    if (row.destination_hash_kind === 'null' || nulls.has('destination_hash')) {
      out.destination_hash = null;
    } else if (row.destination_hash_kind === 'number') {
      out.destination_hash = row.destination_hash_number;
    } else if (row.destination_hash_kind === 'string') {
      out.destination_hash = row.destination_hash;
    } else if (row.destination_hash !== null) {
      out.destination_hash = row.destination_hash;
    }
  }

  if (!absents.has('destination_url')) {
    if (row.destination_url_kind === 'null' || nulls.has('destination_url')) {
      out.destination_url = null;
    } else if (row.destination_url !== null) {
      out.destination_url = row.destination_url;
    }
  }

  if (!absents.has('deeplink')) {
    if (nulls.has('deeplink')) out.deeplink = null;
    else if (row.deeplink !== null) out.deeplink = row.deeplink;
  }

  if (isPlainObject(extra.__extra_props)) {
    Object.assign(out, decodeWithMarkers(extra.__extra_props));
  }

  return out as CachedDeeplinkRow;
}

export const RESERVATION_SELECT = `
  id,
  source, source_kind, source_raw,
  user_id, user_id_kind, user_id_raw,
  offer_id, offer_id_kind, offer_id_raw,
  merchant_id, merchant_id_kind, merchant_id_raw,
  destination_hash, destination_hash_kind, destination_hash_raw,
  destination_url, destination_url_kind, destination_url_raw,
  status, owner_token, attempt_token,
  to_char(lease_expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS lease_expires_at_iso,
  lease_expires_at_kind, lease_expires_at_raw,
  to_char(provider_started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS provider_started_at_iso,
  provider_started_at_kind, provider_started_at_raw,
  to_char(provider_succeeded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS provider_succeeded_at_iso,
  to_char(provider_rejected_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS provider_rejected_at_iso,
  provider_status_code, provider_status_code_kind, provider_status_code_raw,
  to_char(committed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS committed_at_iso,
  to_char(pre_mint_failed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS pre_mint_failed_at_iso,
  failure_code,
  tracked_deeplink, tracked_deeplink_kind, tracked_deeplink_raw,
  to_char(expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS expires_at_iso,
  to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at_iso,
  to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at_iso,
  to_char(ops_alerted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS ops_alerted_at_iso,
  extra
`;

function notInRaw(field: string): PgSqlFragment {
  return pgSql`(extra -> '__raw_fields' IS NULL OR NOT (extra -> '__raw_fields' ? ${field}))`;
}

function matchReservationText(
  col: PgRawSql,
  field: string,
  value: unknown,
): PgSqlFragment {
  if (typeof value === 'string') {
    return pgSql`${col} = ${value} AND ${notInRaw(field)}`;
  }
  if (value === null) {
    return pgSql`${col} IS NULL AND (extra -> '__null_keys' ? ${field})`;
  }
  return pgSql`false`;
}

function matchReservationNumber(
  col: PgRawSql,
  field: string,
  value: unknown,
): PgSqlFragment {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return pgSql`${col} = ${value} AND ${notInRaw(field)}`;
  }
  if (value === null) {
    return pgSql`${col} IS NULL AND (extra -> '__null_keys' ? ${field})`;
  }
  return pgSql`false`;
}

function matchReservationUserId(value: unknown): PgSqlFragment {
  if (value instanceof Types.ObjectId) {
    const hex = value.toHexString().toLowerCase();
    return pgSql`user_id_kind = 'value' AND user_id = ${hex} AND ${notInRaw('user_id')}`;
  }
  return pgSql`false`;
}

function matchReservationProviderStatusCode(seen: Row): PgSqlFragment {
  if (!Object.prototype.hasOwnProperty.call(seen, 'provider_status_code')) {
    return pgSql`provider_status_code_kind IS NULL AND ${notInRaw('provider_status_code')}`;
  }
  const code = seen.provider_status_code;
  if (code === null) {
    // Mongo `{ provider_status_code: null }` matches both stored null and missing.
    return pgSql`provider_status_code IS NULL AND ${notInRaw('provider_status_code')}`;
  }
  if (typeof code === 'number' && Number.isInteger(code)) {
    return pgSql`provider_status_code_kind = 'value' AND provider_status_code = ${code} AND ${notInRaw('provider_status_code')}`;
  }
  return pgSql`false`;
}

function buildReservationIdentityClauses(
  id: string,
  seen: Row,
  leaseClause: PgSqlFragment,
): PgSqlFragment[] {
  return [
    pgSql`id = ${id}`,
    pgSql`status = 'provider_started' AND ${notInRaw('status')}`,
    matchReservationText(pgRaw('source'), 'source', seen.source),
    matchReservationUserId(seen.user_id),
    matchReservationNumber(pgRaw('offer_id'), 'offer_id', seen.offer_id),
    matchReservationNumber(
      pgRaw('merchant_id'),
      'merchant_id',
      seen.merchant_id,
    ),
    matchReservationText(
      pgRaw('destination_hash'),
      'destination_hash',
      seen.destination_hash,
    ),
    matchReservationText(
      pgRaw('destination_url'),
      'destination_url',
      seen.destination_url,
    ),
    leaseClause,
    matchReservationProviderStatusCode(seen),
    pgSql`tracked_deeplink_kind IS NULL AND ${notInRaw('tracked_deeplink')}`,
  ];
}

/**
 * Direct-`pg` Postgres adapter for {@link StuckReservationsPort} (`#6402 Part 32`),
 * backed by `affiliate_mint_reservations` (`0029` + `0055` + `0059`) and
 * `deeplinks` (`0024` + `0055`).
 */
export class PostgresStuckReservationsAdapter extends StuckReservationsPort {
  private readonly db: PgQueryExecutor;
  private readonly reservations: PgRawSql;
  private readonly deeplinks: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.reservations = pgTable('affiliate_mint_reservations', schema);
    this.deeplinks = pgTable('deeplinks', schema);
  }

  async listStartedLeasedBy(cutoff: Date): Promise<StuckReservationRecord[]> {
    const cutoffIso = cutoff.toISOString();
    const rows = await this.db.query<ReservationSqlRow>(pgSql`
      SELECT ${pgRaw(RESERVATION_SELECT)}
      FROM ${this.reservations}
      WHERE status = 'provider_started'
        AND ${notInRaw('status')}
        AND lease_expires_at_kind = 'value'
        AND lease_expires_at <= ${cutoffIso}::timestamptz
      ORDER BY COALESCE((extra ->> '__seq')::bigint, 9223372036854775807) ASC, id ASC
    `);
    return rows.map(decodeReservationRow);
  }

  async findCachedDeeplinks(
    identity: CachedDeeplinkIdentity,
    tx?: TransactionToken,
  ): Promise<CachedDeeplinkRow[]> {
    const exec = tx ? postgresExecutorOf(tx) : this.db;
    const rawIdentity = identity as unknown as Row;
    const clauses: PgSqlFragment[] = [];

    if (typeof rawIdentity.source === 'string') {
      clauses.push(
        pgSql`source_kind = 'string' AND source = ${rawIdentity.source}`,
      );
    } else if (typeof rawIdentity.source === 'number') {
      clauses.push(
        pgSql`source_kind = 'number' AND source_number = ${rawIdentity.source}`,
      );
    } else if (rawIdentity.source === null) {
      clauses.push(pgSql`source_kind = 'null'`);
    } else {
      clauses.push(pgSql`false`);
    }

    if (rawIdentity.user_id instanceof Types.ObjectId) {
      clauses.push(
        pgSql`user_id_kind = 'objectid' AND user_id = ${rawIdentity.user_id.toHexString().toLowerCase()}`,
      );
    } else if (typeof rawIdentity.user_id === 'string') {
      clauses.push(
        pgSql`user_id_kind = 'string' AND user_id = ${rawIdentity.user_id}`,
      );
    } else if (rawIdentity.user_id === null) {
      clauses.push(pgSql`user_id_kind = 'null'`);
    } else {
      clauses.push(pgSql`false`);
    }

    if (
      typeof rawIdentity.offer_id === 'number' &&
      Number.isInteger(rawIdentity.offer_id)
    ) {
      clauses.push(
        pgSql`offer_id_kind = 'number' AND offer_id = ${rawIdentity.offer_id}`,
      );
    } else if (typeof rawIdentity.offer_id === 'string') {
      clauses.push(
        pgSql`offer_id_kind = 'string' AND offer_id_text = ${rawIdentity.offer_id}`,
      );
    } else if (rawIdentity.offer_id === null) {
      clauses.push(pgSql`offer_id_kind = 'null'`);
    } else {
      clauses.push(pgSql`false`);
    }

    if (
      typeof rawIdentity.merchant_id === 'number' &&
      Number.isInteger(rawIdentity.merchant_id)
    ) {
      clauses.push(
        pgSql`merchant_id = ${rawIdentity.merchant_id} AND ${notInRaw('merchant_id')}`,
      );
    } else if (rawIdentity.merchant_id === null) {
      clauses.push(
        pgSql`merchant_id IS NULL AND (extra -> '__null_keys' ? 'merchant_id')`,
      );
    } else {
      clauses.push(pgSql`false`);
    }

    if (typeof rawIdentity.destination_hash === 'string') {
      clauses.push(
        pgSql`destination_hash_kind = 'string' AND destination_hash = ${rawIdentity.destination_hash}`,
      );
    } else if (typeof rawIdentity.destination_hash === 'number') {
      clauses.push(
        pgSql`destination_hash_kind = 'number' AND destination_hash_number = ${rawIdentity.destination_hash}`,
      );
    } else if (rawIdentity.destination_hash === null) {
      clauses.push(pgSql`destination_hash_kind = 'null'`);
    } else {
      clauses.push(pgSql`false`);
    }

    const where = pgJoin(clauses, ' AND ');
    const rows = await exec.query<DeeplinkSqlRow>(pgSql`
      SELECT
        id, source, source_kind, source_number,
        user_id, user_id_kind,
        offer_id, offer_id_text, offer_id_kind,
        merchant_id,
        destination_hash, destination_hash_kind, destination_hash_number,
        destination_url, destination_url_kind,
        deeplink,
        to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at_iso,
        to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at_iso,
        extra
      FROM ${this.deeplinks}
      WHERE ${where}
      ORDER BY COALESCE(seq, 9223372036854775807) ASC, id ASC
      LIMIT 2
    `);
    return rows.map(decodeDeeplinkRow);
  }

  async findReservation(id: string): Promise<StuckReservationRecord | null> {
    const row = await this.db.queryOne<ReservationSqlRow>(pgSql`
      SELECT ${pgRaw(RESERVATION_SELECT)}
      FROM ${this.reservations}
      WHERE id = ${id}
      LIMIT 1
    `);
    return row ? decodeReservationRow(row) : null;
  }

  async findAdoptable(
    id: string,
    cutoff: Date,
    tx: TransactionToken,
  ): Promise<StuckReservationRecord | null> {
    const exec = postgresExecutorOf(tx);
    const cutoffIso = cutoff.toISOString();
    const row = await exec.queryOne<ReservationSqlRow>(pgSql`
      SELECT ${pgRaw(RESERVATION_SELECT)}
      FROM ${this.reservations}
      WHERE id = ${id}
        AND status = 'provider_started'
        AND ${notInRaw('status')}
        AND lease_expires_at_kind = 'value'
        AND lease_expires_at <= ${cutoffIso}::timestamptz
      LIMIT 1
    `);
    return row ? decodeReservationRow(row) : null;
  }

  async findUnchanged(
    id: string,
    seen: StuckReservationRecord,
    tx: TransactionToken,
  ): Promise<StuckReservationRecord | null> {
    const exec = postgresExecutorOf(tx);
    const seenRow = seen as unknown as Row;
    const leaseClause =
      seenRow.lease_expires_at instanceof Date
        ? pgSql`lease_expires_at_kind = 'value' AND lease_expires_at = ${seenRow.lease_expires_at.toISOString()}::timestamptz`
        : pgSql`false`;
    const where = pgJoin(
      buildReservationIdentityClauses(id, seenRow, leaseClause),
      ' AND ',
    );
    const row = await exec.queryOne<ReservationSqlRow>(pgSql`
      SELECT ${pgRaw(RESERVATION_SELECT)}
      FROM ${this.reservations}
      WHERE ${where}
      LIMIT 1
    `);
    return row ? decodeReservationRow(row) : null;
  }

  async adoptTrackedDeeplink(
    adoption: StuckReservationAdoption,
    tx: TransactionToken,
  ): Promise<'adopted' | 'not_adopted'> {
    const exec = postgresExecutorOf(tx);
    const seenRow = adoption.seen as unknown as Row;
    const cutoffIso = adoption.cutoff.toISOString();
    const atIso = adoption.at.toISOString();
    const where = pgJoin(
      buildReservationIdentityClauses(
        adoption.id,
        seenRow,
        pgSql`lease_expires_at_kind = 'value' AND lease_expires_at <= ${cutoffIso}::timestamptz`,
      ),
      ' AND ',
    );
    const affected = await exec.execute(pgSql`
      UPDATE ${this.reservations}
      SET status = 'provider_succeeded',
          tracked_deeplink = ${adoption.trackedDeeplink},
          tracked_deeplink_kind = 'value',
          tracked_deeplink_raw = NULL,
          provider_succeeded_at = ${atIso}::timestamptz,
          updated_at = ${atIso}::timestamptz,
          ops_alerted_at = NULL,
          extra = jsonb_set(
            jsonb_set(
              COALESCE(extra, '{}'::jsonb),
              '{__absent_keys}',
              COALESCE(
                (
                  SELECT jsonb_agg(k)
                  FROM (
                    SELECT DISTINCT k
                    FROM (
                      SELECT jsonb_array_elements_text(
                        COALESCE(extra -> '__absent_keys', '[]'::jsonb)
                      ) AS k
                      UNION ALL
                      SELECT 'ops_alerted_at'::text AS k
                    ) combined
                    WHERE k NOT IN ('status', 'tracked_deeplink', 'provider_succeeded_at', 'updated_at')
                  ) filtered
                ),
                '[]'::jsonb
              ),
              true
            ),
            '{__null_keys}',
            COALESCE(
              (
                SELECT jsonb_agg(k)
                FROM jsonb_array_elements_text(
                  COALESCE(extra -> '__null_keys', '[]'::jsonb)
                ) AS k
                WHERE k NOT IN ('status', 'tracked_deeplink', 'provider_succeeded_at', 'updated_at', 'ops_alerted_at')
              ),
              '[]'::jsonb
            ),
            true
          )
      WHERE ${where}
    `);
    return affected === 1 ? 'adopted' : 'not_adopted';
  }

  async releaseAsRejected(
    id: string,
    seen: StuckReservationRecord,
    at: Date,
    tx: TransactionToken,
  ): Promise<'released' | 'fence_lost'> {
    const exec = postgresExecutorOf(tx);
    const seenRow = seen as unknown as Row;
    const atIso = at.toISOString();
    const leaseClause =
      seenRow.lease_expires_at instanceof Date
        ? pgSql`lease_expires_at_kind = 'value' AND lease_expires_at = ${seenRow.lease_expires_at.toISOString()}::timestamptz`
        : pgSql`false`;
    const where = pgJoin(
      buildReservationIdentityClauses(id, seenRow, leaseClause),
      ' AND ',
    );
    const affected = await exec.execute(pgSql`
      UPDATE ${this.reservations}
      SET status = 'provider_rejected',
          updated_at = ${atIso}::timestamptz,
          ops_alerted_at = NULL,
          extra = jsonb_set(
            jsonb_set(
              COALESCE(extra, '{}'::jsonb),
              '{__absent_keys}',
              COALESCE(
                (
                  SELECT jsonb_agg(k)
                  FROM (
                    SELECT DISTINCT k
                    FROM (
                      SELECT jsonb_array_elements_text(
                        COALESCE(extra -> '__absent_keys', '[]'::jsonb)
                      ) AS k
                      UNION ALL
                      SELECT 'ops_alerted_at'::text AS k
                    ) combined
                    WHERE k NOT IN ('status', 'updated_at')
                  ) filtered
                ),
                '[]'::jsonb
              ),
              true
            ),
            '{__null_keys}',
            COALESCE(
              (
                SELECT jsonb_agg(k)
                FROM jsonb_array_elements_text(
                  COALESCE(extra -> '__null_keys', '[]'::jsonb)
                ) AS k
                WHERE k NOT IN ('status', 'updated_at', 'ops_alerted_at')
              ),
              '[]'::jsonb
            ),
            true
          )
      WHERE ${where}
    `);
    return affected === 1 ? 'released' : 'fence_lost';
  }

  async assertWriteFence(tx: TransactionToken): Promise<void> {
    await currentWriteFence()?.assertInSession(tx as never);
  }
}
