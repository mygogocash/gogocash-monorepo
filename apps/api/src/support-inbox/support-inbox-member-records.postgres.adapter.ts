import { Types } from 'mongoose';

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
  SupportInboxMemberRecordsPort,
  type SupportClaimCardRow,
  type SupportLatestConversionRow,
  type SupportOwnRecordQuery,
  type SupportStoredMemberLink,
  type SupportWithdrawalCardRow,
} from './support-inbox-member-records.port';

const OPEN_CLAIM_STATUSES = ['pending', 'under_review'] as const;
const OPEN_DISPUTE_STATUSES = [
  'pending',
  'under_review',
  'investigating',
] as const;

const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

function utcCol(col: string, alias: string = col): string {
  return `to_char(${col} AT TIME ZONE 'UTC', ${UTC_FMT}) AS ${alias}`;
}

type ExtraBag = {
  __pg_null_keys?: string[];
  __pg_absent_keys?: string[];
  __pg_raw?: Record<string, unknown>;
};

function readExtraNulls(extra: ExtraBag | null): Set<string> {
  return new Set(
    extra && Array.isArray(extra.__pg_null_keys) ? extra.__pg_null_keys : [],
  );
}

function readExtraAbsents(extra: ExtraBag | null): Set<string> {
  return new Set(
    extra && Array.isArray(extra.__pg_absent_keys)
      ? extra.__pg_absent_keys
      : [],
  );
}

function readExtraRaw(extra: ExtraBag | null, key: string): unknown {
  if (!extra || typeof extra !== 'object') return undefined;
  const raw = extra.__pg_raw;
  if (!raw || typeof raw !== 'object') return undefined;
  return key in raw ? raw[key] : undefined;
}

function assignKindDateOrRaw(
  out: Record<string, unknown>,
  outKey: string,
  isoValue: string | null,
  kind: string | null,
  rawValue: unknown,
): void {
  if (kind === 'absent') return;
  if (kind === 'null') {
    out[outKey] = null;
    return;
  }
  if (kind === 'text' || kind === 'number') {
    out[outKey] = rawValue;
    return;
  }
  if (kind === 'date' || (kind === null && isoValue !== null)) {
    if (isoValue !== null) {
      out[outKey] = new Date(isoValue);
    }
  }
}

/**
 * PostgreSQL adapter for {@link SupportInboxMemberRecordsPort} backed by
 * `mission_orders` (`0031` + `0056`), `withdraws` (`0007` + `0055`), and
 * `conversions` (`0006` + `0055`), using parameterized queries via `pg-sql.ts`.
 */
export class PostgresSupportInboxMemberRecordsAdapter extends SupportInboxMemberRecordsPort {
  private readonly db: PgQueryExecutor;
  private readonly claimsTable: PgRawSql;
  private readonly withdrawsTable: PgRawSql;
  private readonly conversionsTable: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.claimsTable = pgTable('mission_orders', schema);
    this.withdrawsTable = pgTable('withdraws', schema);
    this.conversionsTable = pgTable('conversions', schema);
  }

  async findOwnClaimCard(
    query: SupportOwnRecordQuery,
  ): Promise<SupportClaimCardRow | null> {
    const recordHex = query.recordId.toHexString().toLowerCase();
    const memberHex = query.memberId.toHexString().toLowerCase();
    const selectCols = pgRaw(`
      status,
      currency,
      ${utcCol('purchase_date')},
      purchase_date_kind,
      purchase_date_raw,
      ${utcCol('created_at')},
      created_at_kind,
      created_at_raw,
      offer_snapshot,
      extra
    `);
    const row = await this.db.queryOne<{
      status: string | null;
      currency: string | null;
      purchase_date: string | null;
      purchase_date_kind: string | null;
      purchase_date_raw: unknown;
      created_at: string | null;
      created_at_kind: string | null;
      created_at_raw: unknown;
      offer_snapshot: unknown;
      extra: ExtraBag | null;
    }>(pgSql`
      SELECT ${selectCols}
      FROM ${this.claimsTable}
      WHERE id = ${recordHex}
        AND user_id = ${memberHex}
        AND user_id_kind = 'objectid'
      LIMIT 1
    `);
    if (!row) return null;

    const nulls = readExtraNulls(row.extra);
    const out: SupportClaimCardRow = {};
    if (nulls.has('status')) {
      out.status = null;
    } else {
      const statusRaw = readExtraRaw(row.extra, 'status');
      if (statusRaw !== undefined) out.status = statusRaw;
      else if (row.status !== null) out.status = row.status;
    }

    if (nulls.has('currency')) {
      out.currency = null;
    } else {
      const currencyRaw = readExtraRaw(row.extra, 'currency');
      if (currencyRaw !== undefined) out.currency = currencyRaw;
      else if (row.currency !== null) out.currency = row.currency;
    }

    assignKindDateOrRaw(
      out,
      'purchase_date',
      row.purchase_date,
      row.purchase_date_kind,
      row.purchase_date_raw,
    );
    assignKindDateOrRaw(
      out,
      'createdAt',
      row.created_at,
      row.created_at_kind,
      row.created_at_raw,
    );

    if (nulls.has('offer_snapshot')) {
      out.offer_snapshot = null;
    } else if (
      row.offer_snapshot !== null &&
      row.offer_snapshot !== undefined
    ) {
      if (typeof row.offer_snapshot === 'object') {
        const snap = row.offer_snapshot as Record<string, unknown>;
        out.offer_snapshot = 'name' in snap ? { name: snap.name } : {};
      } else {
        out.offer_snapshot = row.offer_snapshot;
      }
    }
    return out;
  }

  async findOwnWithdrawalCard(
    query: SupportOwnRecordQuery,
  ): Promise<SupportWithdrawalCardRow | null> {
    const recordHex = query.recordId.toHexString().toLowerCase();
    const memberHex = query.memberId.toHexString().toLowerCase();
    const selectCols = pgRaw(`
      status,
      currency,
      ${utcCol('created_at')},
      created_at_kind,
      created_at_raw,
      stored_null_keys,
      stored_absent_keys,
      extra
    `);
    const row = await this.db.queryOne<{
      status: string | null;
      currency: string | null;
      created_at: string | null;
      created_at_kind: string | null;
      created_at_raw: unknown;
      stored_null_keys: string[] | null;
      stored_absent_keys: string[] | null;
      extra: ExtraBag | null;
    }>(pgSql`
      SELECT ${selectCols}
      FROM ${this.withdrawsTable}
      WHERE id = ${recordHex}
        AND user_id = ${memberHex}
        AND (user_id_kind IS NULL OR user_id_kind = 'objectid')
      LIMIT 1
    `);
    if (!row) return null;

    const nulls = new Set(row.stored_null_keys ?? []);
    const absents = new Set(row.stored_absent_keys ?? []);
    const out: SupportWithdrawalCardRow = {};

    if (!absents.has('status')) {
      if (nulls.has('status')) out.status = null;
      else {
        const raw = readExtraRaw(row.extra, 'status');
        if (raw !== undefined) out.status = raw;
        else if (row.status !== null) out.status = row.status;
      }
    }
    if (!absents.has('currency')) {
      if (nulls.has('currency')) out.currency = null;
      else {
        const raw = readExtraRaw(row.extra, 'currency');
        if (raw !== undefined) out.currency = raw;
        else if (row.currency !== null) out.currency = row.currency;
      }
    }
    if (!absents.has('createdAt')) {
      if (nulls.has('createdAt')) {
        out.createdAt = null;
      } else {
        assignKindDateOrRaw(
          out,
          'createdAt',
          row.created_at,
          row.created_at_kind,
          row.created_at_raw,
        );
      }
    }
    return out;
  }

  async findLatestConversion(
    memberLink: SupportStoredMemberLink,
  ): Promise<SupportLatestConversionRow | null> {
    const memberWhere =
      memberLink instanceof Types.ObjectId
        ? pgSql`user_id = ${memberLink.toHexString().toLowerCase()} AND (user_id_kind IS NULL OR user_id_kind = 'objectid')`
        : pgSql`(
            (user_id = ${memberLink} AND user_id_kind = 'string')
            OR user_id_raw = ${JSON.stringify(memberLink)}::jsonb
          )`;

    const selectCols = pgRaw(`
      conversion_status,
      conversion_status_raw,
      ${utcCol('datetime_conversion')},
      datetime_conversion_kind,
      datetime_conversion_raw,
      stored_null_keys,
      stored_absent_keys,
      extra
    `);
    const orderClause = pgRaw(`
      CASE
        WHEN datetime_conversion_kind = 'date' THEN 0
        WHEN datetime_conversion_kind IS NULL
          AND NOT ('datetime_conversion' = ANY(COALESCE(stored_absent_keys, '{}')))
          AND NOT ('datetime_conversion' = ANY(COALESCE(stored_null_keys, '{}')))
          THEN 0
        WHEN datetime_conversion_kind = 'text' THEN 1
        WHEN datetime_conversion_kind = 'number' THEN 2
        ELSE 3
      END ASC,
      datetime_conversion DESC NULLS LAST,
      datetime_conversion_raw DESC NULLS LAST,
      CASE
        WHEN created_at_kind = 'date' THEN 0
        WHEN created_at_kind IS NULL
          AND NOT ('createdAt' = ANY(COALESCE(stored_absent_keys, '{}')))
          AND NOT ('createdAt' = ANY(COALESCE(stored_null_keys, '{}')))
          THEN 0
        WHEN created_at_kind = 'text' THEN 1
        ELSE 2
      END ASC,
      created_at DESC NULLS LAST,
      created_at_raw DESC NULLS LAST,
      seq DESC NULLS LAST,
      id DESC
    `);
    const row = await this.db.queryOne<{
      conversion_status: string | null;
      conversion_status_raw: unknown;
      datetime_conversion: string | null;
      datetime_conversion_kind: string | null;
      datetime_conversion_raw: unknown;
      stored_null_keys: string[] | null;
      stored_absent_keys: string[] | null;
      extra: ExtraBag | null;
    }>(pgSql`
      SELECT ${selectCols}
      FROM ${this.conversionsTable}
      WHERE ${memberWhere}
      ORDER BY ${orderClause}
      LIMIT 1
    `);
    if (!row) return null;

    const nulls = new Set(row.stored_null_keys ?? []);
    const absents = new Set([
      ...(row.stored_absent_keys ?? []),
      ...readExtraAbsents(row.extra),
    ]);
    const out: SupportLatestConversionRow = {};

    if (!absents.has('conversion_status')) {
      if (nulls.has('conversion_status')) {
        out.conversion_status = null;
      } else if (row.conversion_status_raw !== null) {
        out.conversion_status = row.conversion_status_raw;
      } else if (row.conversion_status !== null) {
        out.conversion_status = row.conversion_status;
      }
    }
    if (!absents.has('datetime_conversion')) {
      if (nulls.has('datetime_conversion')) {
        out.datetime_conversion = null;
      } else {
        assignKindDateOrRaw(
          out,
          'datetime_conversion',
          row.datetime_conversion,
          row.datetime_conversion_kind,
          row.datetime_conversion_raw,
        );
      }
    }
    return out;
  }

  async countOpenClaims(memberLink: SupportStoredMemberLink): Promise<number> {
    const memberWhere =
      memberLink instanceof Types.ObjectId
        ? pgSql`user_id = ${memberLink.toHexString().toLowerCase()} AND user_id_kind = 'objectid'`
        : pgSql`user_id = ${memberLink} AND user_id_kind = 'string'`;
    const statuses = [...OPEN_CLAIM_STATUSES];
    const row = await this.db.queryOne<{ count: number }>(pgSql`
      SELECT count(*)::int AS count
      FROM ${this.claimsTable}
      WHERE ${memberWhere}
        AND status = ANY(${statuses}::text[])
    `);
    return Number(row?.count ?? 0);
  }

  async listMembersWithOpenDisputes(
    memberIds: readonly Types.ObjectId[],
  ): Promise<string[]> {
    if (memberIds.length === 0) {
      await this.db.query(
        pgSql`SELECT id FROM ${this.claimsTable} WHERE FALSE LIMIT 1`,
      );
      return [];
    }
    const idList = [
      ...new Set(memberIds.map((id) => id.toHexString().toLowerCase())),
    ];
    const statuses = [...OPEN_DISPUTE_STATUSES];
    const rows = await this.db.query<{ user_id: string }>(pgSql`
      SELECT user_id
      FROM ${this.claimsTable}
      WHERE user_id = ANY(${idList}::text[])
        AND user_id_kind = 'objectid'
        AND status = ANY(${statuses}::text[])
    `);
    return rows.map((r) => r.user_id);
  }
}
