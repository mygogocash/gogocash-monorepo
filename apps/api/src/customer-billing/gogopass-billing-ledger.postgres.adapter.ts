import { Types } from 'mongoose';

import { assertSchemaName } from 'src/data-access/postgres/apply-migration';
import {
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';
import { sqlStateOf } from 'src/data-access/postgres/transaction-retry';
import { uniqueViolationName } from 'src/data-access/postgres/unique-violation-name';

import {
  GOGOPASS_BILLING_EVENT_TYPES,
  GOGOPASS_BILLING_PERIOD_TYPES,
} from './gogopass-billing-ledger.contract';
import {
  GoGoPassBillingLedgerPort,
  type GoGoPassBillingLedgerInsert,
  type GoGoPassBillingLedgerMember,
} from './gogopass-billing-ledger.port';
import type { GoGoPassIndexInfo } from './gogopass-index.contract';
import {
  asIsoOrNull,
  decodeInstant,
  encodeExactDecimal,
  isValidObjectIdHex,
  normalizeObjectIdHex,
  utcCol,
} from './postgres-billing.helpers';

const LEDGER_TABLE = 'gogopass_billing_events';

const LEDGER_DUPLICATE_INDEXES = new Set<string>([
  'uniq_gogopass_billing_event_id',
  'uniq_gogopass_billing_store_transaction_event',
]);

const VALID_EVENT_TYPES = new Set<string>(GOGOPASS_BILLING_EVENT_TYPES);
const VALID_PERIOD_TYPES = new Set<string>(GOGOPASS_BILLING_PERIOD_TYPES);
const VALID_ENVIRONMENTS = new Set<string>(['production', 'sandbox']);

type PgIndexCatalogRow = {
  name: string;
  is_unique: boolean;
  columns: string[];
  predicate: string | null;
};

type MemberRow = {
  id: string;
  revenuecat_app_user_id: string | null;
  deletion_requested_at: string | null;
  anonymized_at: string | null;
};

function trimMax(
  value: string | undefined,
  maxLength: number,
  field: string,
): string | null {
  if (value === undefined) return null;
  const trimmed = value.trim();
  if (trimmed.length > maxLength) {
    throw new Error(`${field} exceeds maxlength ${maxLength}`);
  }
  return trimmed;
}

function mapPgLedgerIndex(row: PgIndexCatalogRow): GoGoPassIndexInfo {
  if (
    row.name === 'uniq_gogopass_billing_event_id' &&
    row.is_unique &&
    row.columns.length === 1 &&
    row.columns[0] === 'event_id' &&
    row.predicate === null
  ) {
    return {
      name: 'uniq_gogopass_billing_event_id',
      key: { event_id: 1 },
      unique: true,
    };
  }
  if (
    row.name === 'uniq_gogopass_billing_store_transaction_event' &&
    row.is_unique &&
    row.columns.join(',') === 'store,store_transaction_id,event_type' &&
    row.predicate !== null &&
    row.predicate.includes('initial') &&
    row.predicate.includes('renewal') &&
    row.predicate.includes('refund') &&
    row.predicate.includes('refund_reversed')
  ) {
    return {
      name: 'uniq_gogopass_billing_store_transaction_event',
      key: { store: 1, store_transaction_id: 1, event_type: 1 },
      partialFilterExpression: {
        event_type: {
          $in: ['initial', 'renewal', 'refund', 'refund_reversed'],
        },
      },
      unique: true,
    };
  }
  if (
    row.name === 'gogopass_billing_user_events' &&
    !row.is_unique &&
    row.columns.join(',') === 'user_id,event_type,observed_at' &&
    row.predicate === '(user_id IS NOT NULL)'
  ) {
    return {
      name: 'gogopass_billing_user_events',
      key: { user_id: 1, event_type: 1, observed_at: 1 },
      partialFilterExpression: { user_id: { $type: 'objectId' } },
    };
  }
  if (
    row.name === 'gogopass_billing_app_user' &&
    !row.is_unique &&
    row.columns.length === 1 &&
    row.columns[0] === 'app_user_id' &&
    row.predicate === '(app_user_id IS NOT NULL)'
  ) {
    return {
      name: 'gogopass_billing_app_user',
      key: { app_user_id: 1 },
      partialFilterExpression: { app_user_id: { $type: 'string' } },
    };
  }
  const key: Record<string, 1> = {};
  for (const col of row.columns) {
    key[col === 'id' ? '_id' : col] = 1;
  }
  return {
    name: row.name === `${LEDGER_TABLE}_pkey` ? '_id_' : row.name,
    key,
    ...(row.is_unique && row.name !== `${LEDGER_TABLE}_pkey`
      ? { unique: true }
      : {}),
  };
}

/**
 * `GoGoPassBillingLedgerPort` on PostgreSQL via direct `pg` (`pg-sql.ts`),
 * backed by `gogopass_billing_events` (`0042_gogopass_billing.sql`) and
 * `users` (`0005_core_users.sql`).
 */
export class PostgresGoGoPassBillingLedgerAdapter extends GoGoPassBillingLedgerPort {
  private readonly db: PgQueryExecutor;
  private readonly ledgerTable: PgRawSql;
  private readonly usersTable: PgRawSql;
  private readonly schemaName: string | undefined;

  constructor(connection: PgConnection, schema?: string) {
    super();
    if (schema !== undefined) assertSchemaName(schema);
    this.schemaName = schema;
    this.db = toPgExecutor(connection);
    this.ledgerTable = pgTable(LEDGER_TABLE, schema);
    this.usersTable = pgTable('users', schema);
  }

  async listLedgerIndexes(): Promise<GoGoPassIndexInfo[] | 'missing'> {
    const schemaClause =
      this.schemaName === undefined
        ? pgSql`n.nspname = current_schema()`
        : pgSql`n.nspname = ${this.schemaName}`;

    const rel = await this.db.queryOne<{ relkind: string }>(
      pgSql`SELECT c.relkind::text AS relkind
            FROM pg_class c
            JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE ${schemaClause} AND c.relname = ${LEDGER_TABLE}`,
    );
    if (rel === null) return 'missing';

    // Probe table readability so broken views/tables reject instead of returning stale catalog rows.
    await this.db.query(pgSql`SELECT id FROM ${this.ledgerTable} LIMIT 1`);

    const rows = await this.db.query<PgIndexCatalogRow>(
      pgSql`SELECT c.relname AS name,
                   ix.indisunique AS is_unique,
                   ARRAY(
                     SELECT a.attname::text
                     FROM unnest(ix.indkey::int2[]) WITH ORDINALITY AS k(attnum, ord)
                     JOIN pg_attribute a
                       ON a.attrelid = ix.indrelid AND a.attnum = k.attnum
                     ORDER BY k.ord
                   ) AS columns,
                   pg_get_expr(ix.indpred, ix.indrelid) AS predicate
            FROM pg_index ix
            JOIN pg_class t ON t.oid = ix.indrelid
            JOIN pg_namespace n ON n.oid = t.relnamespace
            JOIN pg_class c ON c.oid = ix.indexrelid
            WHERE ${schemaClause} AND t.relname = ${LEDGER_TABLE}
            ORDER BY c.relname`,
    );
    return rows.map(mapPgLedgerIndex);
  }

  async findMembersByAppUserIds(
    appUserIds: readonly string[],
  ): Promise<GoGoPassBillingLedgerMember[]> {
    const normalized = appUserIds.map((id) => id.trim().toLowerCase());
    if (normalized.length === 0) return [];
    const deletionCol = pgRaw(utcCol('deletion_requested_at'));
    const anonymizedCol = pgRaw(utcCol('anonymized_at'));

    const rows = await this.db.query<MemberRow>(
      pgSql`SELECT id, revenuecat_app_user_id, ${deletionCol}, ${anonymizedCol}
            FROM ${this.usersTable}
            WHERE revenuecat_app_user_id = ANY(${normalized}::text[])
            LIMIT 2`,
    );
    return rows.map((row) => {
      const deletionRequestedAt = decodeInstant(row.deletion_requested_at);
      const anonymizedAt = decodeInstant(row.anonymized_at);
      return {
        _id: isValidObjectIdHex(row.id) ? row.id.toLowerCase() : null,
        ...(row.revenuecat_app_user_id !== null
          ? { revenuecat_app_user_id: row.revenuecat_app_user_id }
          : {}),
        ...(deletionRequestedAt !== undefined
          ? { deletion_requested_at: deletionRequestedAt }
          : {}),
        ...(anonymizedAt !== undefined ? { anonymized_at: anonymizedAt } : {}),
      };
    });
  }

  async insertEvent(
    row: GoGoPassBillingLedgerInsert,
  ): Promise<'inserted' | 'duplicate'> {
    const id = new Types.ObjectId().toHexString();
    const eventId = trimMax(row.event_id, 255, 'event_id');
    if (!eventId) throw new Error('event_id is required');
    const providerEventType = trimMax(
      row.provider_event_type,
      128,
      'provider_event_type',
    );
    if (!providerEventType) throw new Error('provider_event_type is required');
    if (!VALID_EVENT_TYPES.has(row.event_type)) {
      throw new Error(`Invalid event_type: ${String(row.event_type)}`);
    }
    const storeTransactionId = trimMax(
      row.store_transaction_id,
      262,
      'store_transaction_id',
    );
    if (!storeTransactionId)
      throw new Error('store_transaction_id is required');
    if (
      row.period_type !== undefined &&
      !VALID_PERIOD_TYPES.has(row.period_type)
    ) {
      throw new Error(`Invalid period_type: ${String(row.period_type)}`);
    }
    if (
      row.environment !== undefined &&
      !VALID_ENVIRONMENTS.has(row.environment)
    ) {
      throw new Error(`Invalid environment: ${String(row.environment)}`);
    }
    if (
      row.price_minor !== undefined &&
      row.price_minor !== null &&
      !Number.isSafeInteger(row.price_minor)
    ) {
      throw new Error('price_minor must be an integer amount of minor units.');
    }

    const userId =
      row.user_id !== undefined ? normalizeObjectIdHex(row.user_id) : null;
    const priceMinor = encodeExactDecimal(row.price_minor);
    const purchasedAt = asIsoOrNull(row.purchased_at);
    const expiresAt = asIsoOrNull(row.expires_at);
    const observedAt = asIsoOrNull(row.observed_at);
    const receivedAt = asIsoOrNull(row.received_at);
    const createdAt = new Date().toISOString();

    try {
      await this.db.execute(
        pgSql`INSERT INTO ${this.ledgerTable} (
                id, provider, verification, event_id, provider_event_type,
                event_type, store, store_transaction_id, original_transaction_id,
                product_id, new_product_id, period_type, environment,
                price_minor, currency, reason, is_family_share,
                purchased_at, expires_at, observed_at, received_at,
                app_user_id, user_id, created_at, version
              ) VALUES (
                ${id},
                ${row.provider},
                ${row.verification},
                ${eventId},
                ${providerEventType},
                ${row.event_type},
                ${row.store},
                ${storeTransactionId},
                ${trimMax(row.original_transaction_id, 255, 'original_transaction_id')},
                ${trimMax(row.product_id, 255, 'product_id')},
                ${trimMax(row.new_product_id, 255, 'new_product_id')},
                ${row.period_type ?? null},
                ${row.environment ?? null},
                ${priceMinor}::numeric,
                ${row.currency ?? null},
                ${row.reason ?? null},
                ${row.is_family_share ?? null},
                ${purchasedAt}::timestamptz,
                ${expiresAt}::timestamptz,
                ${observedAt}::timestamptz,
                ${receivedAt}::timestamptz,
                ${trimMax(row.app_user_id, 255, 'app_user_id')},
                ${userId},
                ${createdAt}::timestamptz,
                ${0}
              )`,
      );
      return 'inserted';
    } catch (error) {
      const constraint = uniqueViolationName(error);
      if (
        sqlStateOf(error) === '23505' &&
        constraint !== undefined &&
        LEDGER_DUPLICATE_INDEXES.has(constraint)
      ) {
        return 'duplicate';
      }
      throw error;
    }
  }
}
