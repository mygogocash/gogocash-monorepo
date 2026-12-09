import {
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';

import {
  GoGoPassBillingMemberDataPort,
  type GoGoPassBillingMemberAccount,
  type GoGoPassBillingMemberLedgerRow,
  type GoGoPassBillingMemberRowsKey,
} from './gogopass-billing-member-data.port';
import {
  decodeInstant,
  normalizeObjectIdHex,
  utcCol,
} from './postgres-billing.helpers';

type MemberAccountRow = {
  revenuecat_app_user_id: string | null;
  anonymized_at: string | null;
};

type RawLedgerRow = {
  id: string;
  event_type: string | null;
  observed_at: string | null;
  product_id: string | null;
  new_product_id: string | null;
  period_type: string | null;
  store: string | null;
  environment: string | null;
  environment_is_null: boolean | null;
  price_minor: string | null;
  price_minor_is_null: boolean | null;
  currency: string | null;
  reason: string | null;
  is_family_share: boolean | null;
  purchased_at: string | null;
  purchased_at_is_null: boolean | null;
  expires_at: string | null;
};

type CountRow = { count: number | string };

type FirstTrialRow = {
  id: string;
  observed_at: string | null;
};

const MEMBER_READ_COLUMNS = pgRaw(
  `id, event_type, ${utcCol('observed_at')}, product_id, new_product_id,
   period_type, store, environment, environment_is_null,
   price_minor::text AS price_minor, price_minor_is_null,
   currency, reason, is_family_share,
   ${utcCol('purchased_at')}, purchased_at_is_null,
   ${utcCol('expires_at')}`,
);

function memberFilter(key: GoGoPassBillingMemberRowsKey): PgSqlFragment {
  const userId = normalizeObjectIdHex(key.userId);
  const appUserId =
    typeof key.revenueCatAppUserId === 'string'
      ? key.revenueCatAppUserId.trim()
      : '';
  if (appUserId !== '') {
    return pgSql`(user_id = ${userId} OR (app_user_id = ${appUserId} AND user_id IS NULL))`;
  }
  return pgSql`user_id = ${userId}`;
}

function toMemberLedgerRow(row: RawLedgerRow): GoGoPassBillingMemberLedgerRow {
  const out: GoGoPassBillingMemberLedgerRow = { _id: row.id };
  if (row.event_type !== null) out.event_type = row.event_type;
  const observedAt = decodeInstant(row.observed_at);
  if (observedAt !== undefined) out.observed_at = observedAt;
  if (row.product_id !== null) out.product_id = row.product_id;
  if (row.new_product_id !== null) out.new_product_id = row.new_product_id;
  if (row.period_type !== null) out.period_type = row.period_type;
  if (row.store !== null) out.store = row.store;
  if (row.environment !== null) {
    out.environment = row.environment;
  } else if (row.environment_is_null === true) {
    out.environment = null;
  }
  if (row.price_minor !== null) {
    out.price_minor = Number(row.price_minor);
  } else if (row.price_minor_is_null === true) {
    out.price_minor = null;
  }
  if (row.currency !== null) out.currency = row.currency;
  if (row.reason !== null) out.reason = row.reason;
  if (row.is_family_share !== null) out.is_family_share = row.is_family_share;
  const purchasedAt = decodeInstant(row.purchased_at);
  if (purchasedAt !== undefined) {
    out.purchased_at = purchasedAt;
  } else if (row.purchased_at_is_null === true) {
    out.purchased_at = null;
  }
  const expiresAt = decodeInstant(row.expires_at);
  if (expiresAt !== undefined) out.expires_at = expiresAt;
  return out;
}

/**
 * `GoGoPassBillingMemberDataPort` on PostgreSQL via direct `pg` (`pg-sql.ts`),
 * backed by `users` (`0005_core_users.sql`) and `gogopass_billing_events`
 * (`0042_gogopass_billing.sql`).
 */
export class PostgresGoGoPassBillingMemberDataAdapter extends GoGoPassBillingMemberDataPort {
  private readonly db: PgQueryExecutor;
  private readonly usersTable: PgRawSql;
  private readonly ledgerTable: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.usersTable = pgTable('users', schema);
    this.ledgerTable = pgTable('gogopass_billing_events', schema);
  }

  async findAccount(
    userId: string,
  ): Promise<GoGoPassBillingMemberAccount | null> {
    const id = normalizeObjectIdHex(userId);
    const anonymizedCol = pgRaw(utcCol('anonymized_at'));
    const row = await this.db.queryOne<MemberAccountRow>(
      pgSql`SELECT revenuecat_app_user_id, ${anonymizedCol}
            FROM ${this.usersTable}
            WHERE id = ${id}`,
    );
    if (row === null) return null;
    const anonymizedAt = decodeInstant(row.anonymized_at);
    return {
      ...(row.revenuecat_app_user_id !== null
        ? { revenuecat_app_user_id: row.revenuecat_app_user_id }
        : {}),
      ...(anonymizedAt !== undefined ? { anonymized_at: anonymizedAt } : {}),
    };
  }

  async memberRowsNewestFirst(
    key: GoGoPassBillingMemberRowsKey,
    skip: number,
    limit: number,
  ): Promise<GoGoPassBillingMemberLedgerRow[]> {
    const filter = memberFilter(key);
    const rows = await this.db.query<RawLedgerRow>(
      pgSql`SELECT ${MEMBER_READ_COLUMNS}
            FROM ${this.ledgerTable}
            WHERE ${filter}
            ORDER BY observed_at DESC NULLS LAST, id DESC
            OFFSET ${skip} LIMIT ${limit}`,
    );
    return rows.map(toMemberLedgerRow);
  }

  async countMemberRows(key: GoGoPassBillingMemberRowsKey): Promise<number> {
    const filter = memberFilter(key);
    const row = await this.db.queryOne<CountRow>(
      pgSql`SELECT count(*)::int AS count
            FROM ${this.ledgerTable}
            WHERE ${filter}`,
    );
    return row ? Number(row.count) : 0;
  }

  async firstTrialRow(
    key: GoGoPassBillingMemberRowsKey,
  ): Promise<GoGoPassBillingMemberLedgerRow | null> {
    const filter = memberFilter(key);
    const observedCol = pgRaw(utcCol('observed_at'));
    const row = await this.db.queryOne<FirstTrialRow>(
      pgSql`SELECT id, ${observedCol}
            FROM ${this.ledgerTable}
            WHERE ${filter}
              AND period_type = 'trial'
              AND environment IS DISTINCT FROM 'sandbox'
            ORDER BY observed_at ASC NULLS FIRST, id ASC
            LIMIT 1`,
    );
    if (row === null) return null;
    const observedAt = decodeInstant(row.observed_at);
    return {
      _id: row.id,
      ...(observedAt !== undefined ? { observed_at: observedAt } : {}),
    };
  }

  async memberRowsOldestFirst(
    key: GoGoPassBillingMemberRowsKey,
  ): Promise<GoGoPassBillingMemberLedgerRow[]> {
    const filter = memberFilter(key);
    const rows = await this.db.query<RawLedgerRow>(
      pgSql`SELECT ${MEMBER_READ_COLUMNS}
            FROM ${this.ledgerTable}
            WHERE ${filter}
            ORDER BY observed_at ASC NULLS FIRST, id ASC`,
    );
    return rows.map(toMemberLedgerRow);
  }
}
