import type {
  PushDevicePlatform,
  PushTransport,
  UserLocale,
  WebPushSubscription,
} from '@gogocash/contracts';
import type { Types } from 'mongoose';

import {
  isPgUniqueViolation,
  pgJoin,
  pgRaw,
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgPoolConnection,
  type PgPoolExecutor,
  type PgRawSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';

import {
  newObjectIdHex,
  parseOptionalPgDate,
  parsePgDate,
  pgUtcSelect,
  requireObjectIdHex,
  toObjectId,
} from './notification.postgres.helpers';
import {
  PushDevicePort,
  type PushDeviceChange,
  type PushDeviceRow,
  type PushDeviceUpsert,
} from './push-device.port';
import { isRealObjectId, realObjectIds } from './real-object-ids';

const TABLE = 'push_devices';

type PushDevicePgRow = {
  id: string;
  user_id: string;
  transport: PushTransport;
  token: string;
  subscription: WebPushSubscription | null;
  platform: PushDevicePlatform;
  locale: UserLocale;
  last_seen_at: string;
  endpoint_refused_at: string | null;
  created_at: string | null;
  updated_at: string | null;
};

const SELECT_COLUMNS = pgRaw(`
  id,
  user_id,
  transport,
  token,
  subscription,
  platform,
  locale,
  ${pgUtcSelect('last_seen_at').sqlText},
  ${pgUtcSelect('endpoint_refused_at').sqlText},
  ${pgUtcSelect('created_at').sqlText},
  ${pgUtcSelect('updated_at').sqlText}
`);

function decodeDeviceRow(row: PushDevicePgRow): PushDeviceRow {
  const out: PushDeviceRow = {
    _id: toObjectId(row.id),
    user_id: toObjectId(row.user_id),
    transport: row.transport,
    token: row.token,
    platform: row.platform,
    locale: row.locale,
    last_seen_at: parsePgDate(row.last_seen_at),
  };
  if (row.subscription !== null) {
    out.subscription = row.subscription;
  }
  const endpointRefusedAt = parseOptionalPgDate(row.endpoint_refused_at);
  if (endpointRefusedAt !== undefined) {
    out.endpoint_refused_at = endpointRefusedAt;
  }
  const createdAt = parseOptionalPgDate(row.created_at);
  if (createdAt !== undefined) out.createdAt = createdAt;
  const updatedAt = parseOptionalPgDate(row.updated_at);
  if (updatedAt !== undefined) out.updatedAt = updatedAt;
  return out;
}

function updateAssignments(
  change: PushDeviceChange,
  userHex: string,
  nowIso: string,
): PgSqlFragment {
  const parts: PgSqlFragment[] = [
    pgSql`user_id = ${userHex}`,
    pgSql`transport = ${change.set.transport}`,
    pgSql`platform = ${change.set.platform}`,
    pgSql`locale = ${change.set.locale}`,
    pgSql`last_seen_at = ${change.set.last_seen_at.toISOString()}::timestamptz`,
    pgSql`updated_at = ${nowIso}::timestamptz`,
  ];
  if (change.clearSubscription) {
    parts.push(pgSql`subscription = NULL`);
  } else if (change.set.subscription !== undefined) {
    parts.push(
      pgSql`subscription = ${JSON.stringify(change.set.subscription)}::jsonb`,
    );
  }
  return pgJoin(parts, ', ');
}

/**
 * `PushDevicePort` on PostgreSQL via direct `pg` (`pg-sql.ts`),
 * backed by `push_devices` (`0045_user_identity_and_erasure_tables.sql`).
 */
export class PostgresPushDeviceAdapter extends PushDevicePort {
  private readonly db: PgPoolExecutor;
  private readonly table: PgRawSql;

  constructor(connection: PgPoolConnection, schema?: string) {
    super();
    this.db = toPgPoolExecutor(connection);
    this.table = pgTable(TABLE, schema);
  }

  async findById(id: Types.ObjectId): Promise<PushDeviceRow | null> {
    if (!isRealObjectId(id)) return null;
    const hex = requireObjectIdHex(id);
    const row = await this.db.queryOne<PushDevicePgRow>(pgSql`
      SELECT ${SELECT_COLUMNS}
      FROM ${this.table}
      WHERE id = ${hex}
      LIMIT 1
    `);
    return row ? decodeDeviceRow(row) : null;
  }

  async hasAnyFor(userId: Types.ObjectId): Promise<boolean> {
    const hex = requireObjectIdHex(userId);
    const row = await this.db.queryOne<{ present: number }>(pgSql`
      SELECT 1 AS present
      FROM ${this.table}
      WHERE user_id = ${hex}
      LIMIT 1
    `);
    return row !== null;
  }

  async upsertByToken(
    token: string,
    change: PushDeviceChange,
  ): Promise<PushDeviceUpsert> {
    const id = newObjectIdHex();
    const userHex = requireObjectIdHex(change.set.user_id);
    const nowIso = new Date().toISOString();
    const insertSub =
      change.clearSubscription || change.set.subscription === undefined
        ? null
        : JSON.stringify(change.set.subscription);

    try {
      const row = await this.db.queryOne<PushDevicePgRow>(pgSql`
        INSERT INTO ${this.table} (
          id,
          user_id,
          transport,
          token,
          subscription,
          platform,
          locale,
          last_seen_at,
          created_at,
          updated_at
        )
        VALUES (
          ${id},
          ${userHex},
          ${change.set.transport},
          ${token},
          ${insertSub}::jsonb,
          ${change.set.platform},
          ${change.set.locale},
          ${change.set.last_seen_at.toISOString()}::timestamptz,
          ${nowIso}::timestamptz,
          ${nowIso}::timestamptz
        )
        ON CONFLICT (token) WHERE token <> '' DO UPDATE SET
          ${updateAssignments(change, userHex, nowIso)}
        RETURNING ${SELECT_COLUMNS}
      `);
      return row
        ? { outcome: 'saved', row: decodeDeviceRow(row) }
        : { outcome: 'none' };
    } catch (error) {
      if (isPgUniqueViolation(error)) {
        return { outcome: 'duplicate' };
      }
      throw error;
    }
  }

  async updateByToken(
    token: string,
    change: PushDeviceChange,
  ): Promise<PushDeviceRow | null> {
    const userHex = requireObjectIdHex(change.set.user_id);
    const nowIso = new Date().toISOString();
    const row = await this.db.queryOne<PushDevicePgRow>(pgSql`
      UPDATE ${this.table}
      SET ${updateAssignments(change, userHex, nowIso)}
      WHERE token = ${token}
      RETURNING ${SELECT_COLUMNS}
    `);
    return row ? decodeDeviceRow(row) : null;
  }

  async deleteByTokenAndUser(
    token: string,
    userId: Types.ObjectId,
  ): Promise<boolean> {
    const userHex = requireObjectIdHex(userId);
    const deleted = await this.db.execute(pgSql`
      DELETE FROM ${this.table}
      WHERE token = ${token}
        AND user_id = ${userHex}
    `);
    return deleted > 0;
  }

  async listForUser(userId: Types.ObjectId): Promise<PushDeviceRow[]> {
    const userHex = requireObjectIdHex(userId);
    const rows = await this.db.query<PushDevicePgRow>(pgSql`
      SELECT ${SELECT_COLUMNS}
      FROM ${this.table}
      WHERE user_id = ${userHex}
    `);
    return rows.map(decodeDeviceRow);
  }

  async deleteById(id: Types.ObjectId): Promise<boolean> {
    if (!isRealObjectId(id)) return false;
    const hex = requireObjectIdHex(id);
    const deleted = await this.db.execute(pgSql`
      DELETE FROM ${this.table}
      WHERE id = ${hex}
    `);
    return deleted > 0;
  }

  async deleteByIds(ids: readonly Types.ObjectId[]): Promise<number> {
    const real = realObjectIds(ids);
    if (real.length === 0) return 0;
    const hexes = real.map(requireObjectIdHex);
    return this.db.execute(pgSql`
      DELETE FROM ${this.table}
      WHERE id = ANY(${hexes}::text[])
    `);
  }

  async markEndpointRefused(
    ids: readonly Types.ObjectId[],
    at: Date,
  ): Promise<number> {
    const real = realObjectIds(ids);
    if (real.length === 0) return 0;
    const hexes = real.map(requireObjectIdHex);
    const nowIso = new Date().toISOString();
    return this.db.execute(pgSql`
      UPDATE ${this.table}
      SET endpoint_refused_at = ${at.toISOString()}::timestamptz,
          updated_at = ${nowIso}::timestamptz
      WHERE id = ANY(${hexes}::text[])
        AND transport = 'web'
        AND endpoint_refused_at IS NULL
    `);
  }
}
