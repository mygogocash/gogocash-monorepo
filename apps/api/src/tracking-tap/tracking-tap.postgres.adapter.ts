import { Types } from 'mongoose';

import {
  pgRaw,
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgPoolConnection,
  type PgPoolExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';

import {
  type LinkableTap,
  type MemberTapWindow,
  type NewTrackingTap,
  type TapRetentionState,
  type TapRetentionWrite,
  TrackingTapPort,
} from './tracking-tap.port';

const COUNTRY_LOOKUP_TIMEOUT = '1500ms';
const HISTORY_LOOKUP_TIMEOUT = '500ms';
const UTC_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';
const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

const FULL_TAP_COLUMNS = pgRaw(
  `id,
   to_char(occurred_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS occurred_at,
   flow, partner, user_id, offer_id, merchant_id, shop_id, countries,
   result, failure_code, http_status, upstream_status, latency_ms,
   client_platform, client_version,
   to_char(expires_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS expires_at,
   retention_orders, retention_hold, retention_version`,
);

const LINK_TAP_COLUMNS = pgRaw(
  `id,
   to_char(occurred_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS occurred_at,
   partner, flow, result, user_id, client_platform, client_version`,
);

type TapSqlRow = {
  id: string;
  occurred_at: string | null;
  flow: string | null;
  partner: string | null;
  user_id: string | null;
  offer_id: number | null;
  merchant_id: number | null;
  shop_id: string | null;
  countries: string[] | null;
  result: string | null;
  failure_code: string | null;
  http_status: number | null;
  upstream_status: number | null;
  latency_ms: number | null;
  client_platform: string | null;
  client_version: string | null;
  expires_at: string | null;
  retention_orders: unknown;
  retention_hold: boolean | null;
  retention_version: number | null;
};

type LinkTapSqlRow = {
  id: string;
  occurred_at: string | null;
  partner: string | null;
  flow: string | null;
  result: string | null;
  user_id: string | null;
  client_platform: string | null;
  client_version: string | null;
};

type RetentionSqlRow = {
  retention_orders: unknown;
  retention_hold: boolean | null;
  retention_version: number | null;
};

function reviveRetentionOrders(raw: unknown): unknown {
  if (!Array.isArray(raw)) return raw;
  return raw.map((entry) => {
    if (entry === null || typeof entry !== 'object') return entry;
    const order = entry as Record<string, unknown>;
    if (typeof order.at === 'string') {
      const parsed = new Date(order.at);
      if (!Number.isNaN(parsed.getTime())) {
        return { ...order, at: parsed };
      }
    }
    return order;
  });
}

function setIfPresent(
  out: Record<string, unknown>,
  key: string,
  value: unknown,
): void {
  if (value !== null && value !== undefined) {
    out[key] = value;
  }
}

function toFullTapRow(row: TapSqlRow): Record<string, unknown> {
  const out: Record<string, unknown> = {
    _id: new Types.ObjectId(row.id),
  };
  if (row.occurred_at !== null) out.occurred_at = new Date(row.occurred_at);
  setIfPresent(out, 'flow', row.flow);
  setIfPresent(out, 'partner', row.partner);
  if (row.user_id !== null) out.user_id = new Types.ObjectId(row.user_id);
  setIfPresent(out, 'offer_id', row.offer_id);
  setIfPresent(out, 'merchant_id', row.merchant_id);
  setIfPresent(out, 'shop_id', row.shop_id);
  setIfPresent(out, 'countries', row.countries);
  setIfPresent(out, 'result', row.result);
  setIfPresent(out, 'failure_code', row.failure_code);
  setIfPresent(out, 'http_status', row.http_status);
  setIfPresent(out, 'upstream_status', row.upstream_status);
  setIfPresent(out, 'latency_ms', row.latency_ms);
  setIfPresent(out, 'client_platform', row.client_platform);
  setIfPresent(out, 'client_version', row.client_version);
  if (row.expires_at !== null) out.expires_at = new Date(row.expires_at);
  if (row.retention_orders !== null) {
    out.retention_orders = reviveRetentionOrders(row.retention_orders);
  }
  setIfPresent(out, 'retention_hold', row.retention_hold);
  setIfPresent(out, 'retention_version', row.retention_version);
  return out;
}

/**
 * `TrackingTapPort` on PostgreSQL via direct `pg` (`pg-sql.ts`), against
 * `0022_tracking_taps.sql` and `0033_offers.sql`. Bounded history and offer
 * lookups run under transaction-local `statement_timeout` (`500ms` / `1500ms`),
 * matching `MongoTrackingTapAdapter`'s `maxTimeMS`.
 */
export class PostgresTrackingTapAdapter extends TrackingTapPort {
  private readonly db: PgPoolExecutor;
  private readonly tapsTable: PgRawSql;
  private readonly offersTable: PgRawSql;

  constructor(connection: PgPoolConnection, schema?: string) {
    super();
    this.db = toPgPoolExecutor(connection);
    this.tapsTable = pgTable('tracking_taps', schema);
    this.offersTable = pgTable('offers', schema);
  }

  async recordTap(row: NewTrackingTap): Promise<void> {
    await this.db.execute(pgSql`
      INSERT INTO ${this.tapsTable} (
        id, occurred_at, flow, partner, user_id, offer_id, merchant_id,
        shop_id, countries, result, failure_code, http_status,
        upstream_status, latency_ms, client_platform, client_version, expires_at
      ) VALUES (
        ${row._id.toHexString()},
        ${row.occurred_at.toISOString()}::timestamptz,
        ${row.flow},
        ${row.partner},
        ${row.user_id ? row.user_id.toHexString() : null},
        ${row.offer_id ?? null},
        ${row.merchant_id ?? null},
        ${row.shop_id ?? null},
        ${row.countries ?? null}::text[],
        ${row.result},
        ${row.failure_code ?? null},
        ${row.http_status ?? null},
        ${row.upstream_status ?? null},
        ${row.latency_ms ?? null},
        ${row.client_platform ?? null},
        ${row.client_version ?? null},
        ${row.expires_at.toISOString()}::timestamptz
      )
    `);
  }

  async latestSuccessfulTapId(window: MemberTapWindow): Promise<unknown> {
    const row = await this.db.runWithStatementTimeout(
      HISTORY_LOOKUP_TIMEOUT,
      (tx) =>
        tx.queryOne<{ id: string }>(pgSql`
          SELECT id
          FROM ${this.tapsTable}
          WHERE user_id = ${window.userId.toHexString()}
            AND offer_id = ${window.offerId}
            AND partner = ${window.partner}
            AND flow = ${window.flow}
            AND result = 'success'
            AND occurred_at >= ${window.since.toISOString()}::timestamptz
          ORDER BY occurred_at DESC, id DESC
          LIMIT 1
        `),
    );
    return row ? new Types.ObjectId(row.id) : null;
  }

  async latestTapResult(window: MemberTapWindow): Promise<unknown> {
    const row = await this.db.runWithStatementTimeout(
      HISTORY_LOOKUP_TIMEOUT,
      (tx) =>
        tx.queryOne<{ result: string | null }>(pgSql`
          SELECT result
          FROM ${this.tapsTable}
          WHERE user_id = ${window.userId.toHexString()}
            AND offer_id = ${window.offerId}
            AND partner = ${window.partner}
            AND flow = ${window.flow}
            AND occurred_at >= ${window.since.toISOString()}::timestamptz
          ORDER BY occurred_at DESC, id DESC
          LIMIT 1
        `),
    );
    return row ? row.result : null;
  }

  async findTapForLink(tapId: string): Promise<LinkableTap | null> {
    if (!OBJECT_ID_HEX.test(tapId)) return null;
    const row = await this.db.runWithStatementTimeout(
      HISTORY_LOOKUP_TIMEOUT,
      (tx) =>
        tx.queryOne<LinkTapSqlRow>(pgSql`
          SELECT ${LINK_TAP_COLUMNS}
          FROM ${this.tapsTable}
          WHERE id = ${tapId.toLowerCase()}
        `),
    );
    if (!row) return null;
    const out: Record<string, unknown> = {
      _id: new Types.ObjectId(row.id),
    };
    if (row.occurred_at !== null) out.occurred_at = new Date(row.occurred_at);
    setIfPresent(out, 'partner', row.partner);
    setIfPresent(out, 'flow', row.flow);
    setIfPresent(out, 'result', row.result);
    if (row.user_id !== null) out.user_id = new Types.ObjectId(row.user_id);
    setIfPresent(out, 'client_platform', row.client_platform);
    setIfPresent(out, 'client_version', row.client_version);
    return out as LinkableTap;
  }

  async findRetentionState(
    tapId: Types.ObjectId,
  ): Promise<TapRetentionState | null> {
    const row = await this.db.runWithStatementTimeout(
      HISTORY_LOOKUP_TIMEOUT,
      (tx) =>
        tx.queryOne<RetentionSqlRow>(pgSql`
          SELECT retention_orders, retention_hold, retention_version
          FROM ${this.tapsTable}
          WHERE id = ${tapId.toHexString()}
        `),
    );
    if (!row) return null;
    return {
      orders:
        row.retention_orders === null
          ? undefined
          : reviveRetentionOrders(row.retention_orders),
      hold: row.retention_hold === null ? undefined : row.retention_hold,
      version:
        row.retention_version === null ? undefined : row.retention_version,
    };
  }

  async replaceRetention(
    write: TapRetentionWrite,
  ): Promise<'written' | 'stale'> {
    const versionClause =
      write.version === undefined
        ? pgSql`retention_version IS NULL`
        : pgSql`retention_version = ${write.version}::double precision`;
    const expiresAtValue =
      write.expiresAt !== null
        ? pgSql`${write.expiresAt.toISOString()}::timestamptz`
        : pgSql`NULL`;

    const count = await this.db.execute(pgSql`
      UPDATE ${this.tapsTable}
      SET retention_orders = ${JSON.stringify(write.orders)}::jsonb,
          retention_hold = CASE WHEN ${write.hold} THEN true ELSE retention_hold END,
          expires_at = ${expiresAtValue},
          retention_version = COALESCE(retention_version, 0) + 1
      WHERE id = ${write.tapId.toHexString()}
        AND ${versionClause}
        AND COALESCE(retention_hold, false) = false
    `);
    return count === 0 ? 'stale' : 'written';
  }

  async holdTap(tapId: Types.ObjectId): Promise<void> {
    await this.db.execute(pgSql`
      UPDATE ${this.tapsTable}
      SET retention_hold = true,
          expires_at = NULL
      WHERE id = ${tapId.toHexString()}
    `);
  }

  async readOfferCountries(partner: string, offerId: number): Promise<unknown> {
    const sourceClause =
      partner === 'involve'
        ? pgSql`(source = 'involve' OR source IS NULL)`
        : pgSql`source = ${partner}`;
    const row = await this.db.runWithStatementTimeout(
      COUNTRY_LOOKUP_TIMEOUT,
      (tx) =>
        tx.queryOne<{ countries_iso: unknown }>(pgSql`
          SELECT countries_iso
          FROM ${this.offersTable}
          WHERE ${sourceClause}
            AND offer_id = ${offerId}
          ORDER BY id ASC
          LIMIT 1
        `),
    );
    if (!row) return null;
    return row.countries_iso === null ? undefined : row.countries_iso;
  }

  async listForMember(
    userId: Types.ObjectId,
  ): Promise<Array<Record<string, unknown>>> {
    const rows = await this.db.query<TapSqlRow>(pgSql`
      SELECT ${FULL_TAP_COLUMNS}
      FROM ${this.tapsTable}
      WHERE user_id = ${userId.toHexString()}
      ORDER BY occurred_at ASC NULLS FIRST, id ASC
    `);
    return rows.map(toFullTapRow);
  }

  async deleteAllForMember(userId: Types.ObjectId): Promise<number> {
    return this.db.execute(pgSql`
      DELETE FROM ${this.tapsTable}
      WHERE user_id = ${userId.toHexString()}
    `);
  }
}
