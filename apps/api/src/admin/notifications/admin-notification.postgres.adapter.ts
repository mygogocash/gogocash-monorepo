import { randomBytes } from 'node:crypto';

import type { Pool } from 'pg';

import {
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgQueryExecutor,
} from 'src/data-access/postgres/pg-sql';
import { DEFAULT_MARKET } from 'src/utils/market';

import type { AdminCountrySet } from '../scope/admin-geo-scope';
import type { AdminNotificationReadIndexResult } from './admin-notification-read-index';
import {
  AdminNotificationPort,
  type MarkReadResult,
  type MemberNameRow,
  type OnHoldConversionRow,
  type OpenMissingOrderClaimRow,
  type PendingReviewOfferRow,
  type PendingWithdrawalRow,
  type StuckReservationRow,
} from './admin-notification.port';

const OBJECT_ID_HEX = /^[0-9a-fA-F]{24}$/;
const VALID_SCHEMA = /^[a-z0-9_]+$/;
const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;
const READ_MARK_INDEX_NAME = 'uniq_admin_notification_read_item_admin';

function utcCol(col: string, alias = `${col}_utc`): string {
  return `to_char(${col} AT TIME ZONE 'UTC', ${UTC_FMT}) AS ${alias}`;
}

function toUtcDate(value: string, label: string): Date {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error(`Invalid UTC timestamp for ${label}: ${value}`);
  }
  return parsed;
}

function marketScopeSql(countrySet: AdminCountrySet) {
  if (countrySet === 'all') return pgSql`TRUE`;
  if (countrySet.length === 0) return pgSql`FALSE`;
  const markets = [...countrySet];
  if (markets.includes(DEFAULT_MARKET)) {
    return pgSql`(market = ANY(${markets}::text[]) OR market IS NULL)`;
  }
  return pgSql`market = ANY(${markets}::text[])`;
}

function offerCountryScopeSql(countrySet: AdminCountrySet) {
  if (countrySet === 'all') return pgSql`TRUE`;
  if (countrySet.length === 0) return pgSql`FALSE`;
  const tokens = [...new Set([...countrySet, 'INTERNATIONAL', 'GLOBAL'])];
  return pgSql`(
    is_global IS TRUE
    OR EXISTS (
      SELECT 1
      FROM jsonb_array_elements_text(COALESCE(countries_iso, '[]'::jsonb)) AS c(token)
      WHERE c.token = ANY(${tokens}::text[])
    )
  )`;
}

function decodeTextValue(
  stored: string | null,
  raw: unknown,
  kind: string | null,
  absentSet: Set<string>,
  nullSet: Set<string>,
  field: string,
): unknown {
  if (absentSet.has(field) || kind === 'absent') return undefined;
  if (nullSet.has(field) || kind === 'null') return null;
  if (kind === 'string' && typeof raw === 'string') return raw;
  return stored ?? undefined;
}

type WithdrawalSqlRow = {
  id: string;
  user_id: string | null;
  user_id_kind: string | null;
  user_id_raw: unknown;
  amount_net: string | null;
  amount_net_kind: string | null;
  currency: string | null;
  currency_kind: string | null;
  created_at_utc: string | null;
  created_at_kind: string | null;
  stored_absent_keys: string[] | null;
  stored_null_keys: string[] | null;
};

type OfferSqlRow = {
  id: string;
  offer_name: string | null;
  offer_name_display: string | null;
  partner_display_name: string | null;
  source: string | null;
  created_at_utc: string | null;
  stored_null_keys: string[] | null;
};

type ReservationSqlRow = {
  id: string;
  offer_id: string | null;
  offer_id_kind: string | null;
  lease_expires_at_utc: string | null;
  lease_expires_at_kind: string | null;
};

type ConversionSqlRow = {
  id: string;
  conversion_id: string | number | null;
  conversion_id_kind: string | null;
  conversion_id_raw: unknown;
  offer_name: string | null;
  datetime_conversion_utc: string | null;
  datetime_conversion_kind: string | null;
  stored_absent_keys: string[] | null;
  stored_null_keys: string[] | null;
};

type ClaimSqlRow = {
  id: string;
  offer_name: string | null;
  status: string | null;
  created_at_utc: string | null;
};

type MemberSqlRow = {
  id: string;
  username: string | null;
};

type ReadKeySqlRow = {
  item_key: string;
};

export class PostgresAdminNotificationAdapter extends AdminNotificationPort {
  private readonly executor: PgQueryExecutor;
  private readonly schema: string | undefined;

  constructor(poolOrExecutor: Pool | PgQueryExecutor, schema?: string) {
    super();
    if (schema !== undefined && !VALID_SCHEMA.test(schema)) {
      throw new Error(`Invalid Postgres schema identifier: ${schema}`);
    }
    this.executor = toPgExecutor(poolOrExecutor);
    this.schema = schema;
  }

  pendingWithdrawals(
    countrySet: AdminCountrySet,
    limit: number,
  ): Promise<PendingWithdrawalRow[]> {
    const query = pgSql`
      SELECT
        id,
        user_id, user_id_kind, user_id_raw,
        amount_net::text AS amount_net, amount_net_kind,
        currency, currency_kind,
        ${pgRaw(utcCol('created_at'))}, created_at_kind,
        stored_absent_keys, stored_null_keys
      FROM ${pgTable('withdraws', this.schema)}
      WHERE COALESCE(
          CASE
            WHEN 'status' = ANY(COALESCE(stored_absent_keys, '{}'))
              OR 'status' = ANY(COALESCE(stored_null_keys, '{}'))
              OR status_kind IN ('absent', 'null')
              OR status_raw = 'null'::jsonb
            THEN NULL
            ELSE COALESCE(status_raw #>> '{}', status)
          END,
          ''
        ) = 'pending'
        AND ${marketScopeSql(countrySet)}
      ORDER BY created_at DESC NULLS LAST
      LIMIT ${limit}
    `;
    return this.executor.query<WithdrawalSqlRow>(query).then((rows) =>
      rows.map((row) => {
        const absent = new Set(row.stored_absent_keys ?? []);
        const nulls = new Set(row.stored_null_keys ?? []);
        const out: Record<string, unknown> = { _id: row.id };

        const userVal = decodeTextValue(
          row.user_id,
          row.user_id_raw,
          row.user_id_kind,
          absent,
          nulls,
          'user_id',
        );
        if (typeof userVal === 'string' && userVal.length > 0) {
          out.user_id = userVal;
        }

        if (!absent.has('amount_net') && row.amount_net_kind !== 'absent') {
          if (nulls.has('amount_net') || row.amount_net_kind === 'null') {
            out.amount_net = null;
          } else if (row.amount_net !== null) {
            out.amount_net = Number(row.amount_net);
          }
        }

        const currencyVal = decodeTextValue(
          row.currency,
          undefined,
          row.currency_kind,
          absent,
          nulls,
          'currency',
        );
        if (currencyVal !== undefined) {
          out.currency = currencyVal;
        }

        if (!absent.has('createdAt') && row.created_at_kind !== 'absent') {
          if (nulls.has('createdAt') || row.created_at_kind === 'null') {
            out.createdAt = null;
          } else if (row.created_at_utc !== null) {
            out.createdAt = toUtcDate(
              row.created_at_utc,
              'withdraws.created_at',
            );
          }
        }

        return out as PendingWithdrawalRow;
      }),
    );
  }

  pendingReviewOffers(
    countrySet: AdminCountrySet,
    limit: number,
  ): Promise<PendingReviewOfferRow[]> {
    const query = pgSql`
      SELECT
        id,
        offer_name,
        offer_name_display,
        partner_display_name,
        source,
        ${pgRaw(utcCol('created_at'))},
        stored_null_keys
      FROM ${pgTable('offers', this.schema)}
      WHERE status = 'pending_review'
        AND ${offerCountryScopeSql(countrySet)}
      ORDER BY created_at DESC NULLS LAST
      LIMIT ${limit}
    `;
    return this.executor.query<OfferSqlRow>(query).then((rows) =>
      rows.map((row) => {
        const nulls = new Set(row.stored_null_keys ?? []);
        const out: Record<string, unknown> = { _id: row.id };
        if (row.offer_name !== null || nulls.has('offer_name')) {
          out.offer_name = row.offer_name;
        }
        if (
          row.offer_name_display !== null ||
          nulls.has('offer_name_display')
        ) {
          out.offer_name_display = row.offer_name_display;
        }
        if (
          row.partner_display_name !== null ||
          nulls.has('partner_display_name')
        ) {
          out.partner_display_name = row.partner_display_name;
        }
        if (row.source !== null || nulls.has('source')) {
          out.source = row.source;
        }
        if (row.created_at_utc !== null) {
          out.createdAt = toUtcDate(row.created_at_utc, 'offers.created_at');
        } else if (nulls.has('createdAt')) {
          out.createdAt = null;
        }
        return out as PendingReviewOfferRow;
      }),
    );
  }

  stuckReservations(limit: number): Promise<StuckReservationRow[]> {
    const query = pgSql`
      SELECT
        id,
        offer_id::text AS offer_id,
        offer_id_kind,
        ${pgRaw(utcCol('lease_expires_at'))},
        lease_expires_at_kind
      FROM ${pgTable('affiliate_mint_reservations', this.schema)}
      WHERE status = 'provider_started'
      ORDER BY lease_expires_at ASC NULLS LAST
      LIMIT ${limit}
    `;
    return this.executor.query<ReservationSqlRow>(query).then((rows) =>
      rows.map((row) => {
        const out: Record<string, unknown> = { _id: row.id };
        if (row.offer_id_kind === 'null') {
          out.offer_id = null;
        } else if (row.offer_id !== null) {
          out.offer_id = Number(row.offer_id);
        }
        if (row.lease_expires_at_kind === 'null') {
          out.lease_expires_at = null;
        } else if (row.lease_expires_at_utc !== null) {
          out.lease_expires_at = toUtcDate(
            row.lease_expires_at_utc,
            'affiliate_mint_reservations.lease_expires_at',
          );
        }
        return out as StuckReservationRow;
      }),
    );
  }

  onHoldConversions(limit: number): Promise<OnHoldConversionRow[]> {
    const query = pgSql`
      SELECT
        id,
        conversion_id::text AS conversion_id,
        conversion_id_kind,
        conversion_id_raw,
        offer_name,
        ${pgRaw(utcCol('datetime_conversion'))},
        datetime_conversion_kind,
        stored_absent_keys,
        stored_null_keys
      FROM ${pgTable('conversions', this.schema)}
      WHERE conversion_status = 'quarantined'
        AND flag_reason = 'unmatched_attribution'
      ORDER BY datetime_conversion DESC NULLS LAST
      LIMIT ${limit}
    `;
    return this.executor.query<ConversionSqlRow>(query).then((rows) =>
      rows.map((row) => {
        const absent = new Set(row.stored_absent_keys ?? []);
        const nulls = new Set(row.stored_null_keys ?? []);
        const out: Record<string, unknown> = { _id: row.id };

        if (!absent.has('conversion_id')) {
          if (nulls.has('conversion_id') || row.conversion_id_kind === 'null') {
            out.conversion_id = null;
          } else if (
            row.conversion_id_kind === 'string' &&
            typeof row.conversion_id_raw === 'string'
          ) {
            out.conversion_id = row.conversion_id_raw;
          } else if (row.conversion_id !== null) {
            out.conversion_id = Number(row.conversion_id);
          }
        }

        if (!absent.has('offer_name')) {
          if (nulls.has('offer_name')) out.offer_name = null;
          else if (row.offer_name !== null) out.offer_name = row.offer_name;
        }

        if (!absent.has('datetime_conversion')) {
          if (
            nulls.has('datetime_conversion') ||
            row.datetime_conversion_kind === 'null'
          ) {
            out.datetime_conversion = null;
          } else if (row.datetime_conversion_utc !== null) {
            out.datetime_conversion = toUtcDate(
              row.datetime_conversion_utc,
              'conversions.datetime_conversion',
            );
          }
        }

        return out as OnHoldConversionRow;
      }),
    );
  }

  openMissingOrderClaims(limit: number): Promise<OpenMissingOrderClaimRow[]> {
    const query = pgSql`
      SELECT
        id,
        offer_name,
        status,
        ${pgRaw(utcCol('created_at'))}
      FROM ${pgTable('mission_orders', this.schema)}
      WHERE status IN ('pending', 'under_review')
      ORDER BY created_at DESC NULLS LAST
      LIMIT ${limit}
    `;
    return this.executor.query<ClaimSqlRow>(query).then((rows) =>
      rows.map((row) => {
        const out: Record<string, unknown> = { _id: row.id };
        if (row.offer_name !== null) out.offer_name = row.offer_name;
        if (row.status !== null) out.status = row.status;
        if (row.created_at_utc !== null) {
          out.createdAt = toUtcDate(
            row.created_at_utc,
            'mission_orders.created_at',
          );
        }
        return out as OpenMissingOrderClaimRow;
      }),
    );
  }

  async memberNames(memberIds: readonly string[]): Promise<MemberNameRow[]> {
    const hexIds = memberIds.map((id) => {
      if (typeof id !== 'string' || !OBJECT_ID_HEX.test(id)) {
        throw new Error(
          `AdminNotificationPort.memberNames requires 24-hex ids (got ${String(id)})`,
        );
      }
      return id.toLowerCase();
    });
    if (hexIds.length === 0) return [];
    const rows = await this.executor.query<MemberSqlRow>(pgSql`
      SELECT id, username
      FROM ${pgTable('users', this.schema)}
      WHERE id = ANY(${hexIds}::text[])
    `);
    return rows.map((row) => ({
      _id: row.id,
      ...(row.username !== null ? { username: row.username } : {}),
    }));
  }

  async readItemKeys(
    itemKeys: readonly string[],
    adminId: string,
  ): Promise<string[]> {
    const keys = [...itemKeys];
    if (keys.length === 0) return [];
    const rows = await this.executor.query<ReadKeySqlRow>(pgSql`
      SELECT item_key
      FROM ${pgTable('admin_notification_reads', this.schema)}
      WHERE read_by_admin_id = ${adminId}
        AND item_key = ANY(${keys}::text[])
    `);
    return rows.map((row) => row.item_key);
  }

  async markRead(
    itemKeys: readonly string[],
    adminId: string,
    readAt: Date,
  ): Promise<MarkReadResult> {
    const keys = [...itemKeys];
    const ids = keys.map(() => randomBytes(12).toString('hex'));
    const inserted = await this.executor.query<ReadKeySqlRow>(pgSql`
      INSERT INTO ${pgTable('admin_notification_reads', this.schema)} (
        id, item_key, read_by_admin_id, read_at
      )
      SELECT x.id, x.item_key, ${adminId}, ${readAt.toISOString()}::timestamptz
      FROM unnest(${ids}::text[], ${keys}::text[]) AS x(id, item_key)
      ON CONFLICT (item_key, read_by_admin_id) DO NOTHING
      RETURNING item_key
    `);
    return { outcome: 'marked', inserted: inserted.length };
  }

  async ensureReadIndex(): Promise<AdminNotificationReadIndexResult> {
    await this.executor.query(pgSql`
      SELECT 1 FROM ${pgTable('admin_notification_reads', this.schema)} LIMIT 1
    `);
    const schemaFilter =
      this.schema === undefined
        ? pgSql`schemaname = current_schema()`
        : pgSql`schemaname = ${this.schema}`;
    const idx = await this.executor.query<{ indexname: string }>(pgSql`
      SELECT indexname
      FROM pg_indexes
      WHERE ${schemaFilter}
        AND tablename = 'admin_notification_reads'
        AND indexname = ${READ_MARK_INDEX_NAME}
    `);
    if (idx.length === 0) {
      throw new Error(
        `Missing expected unique index ${READ_MARK_INDEX_NAME} on admin_notification_reads`,
      );
    }
    return 'ready';
  }
}
