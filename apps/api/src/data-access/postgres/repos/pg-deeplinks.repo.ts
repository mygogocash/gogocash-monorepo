import type { TransactionToken } from '../../transaction.port';
import {
  pgRaw,
  pgSql,
  pgTable,
  type PgQueryExecutor,
  type PgRawSql,
} from '../pg-sql';
import {
  executorFor,
  insertWithDuplicateOutcome,
  patchById,
  type ColumnSpec,
} from './repo-helpers';

/** Row shape of `deeplinks` from `0027_deeplinks.sql`. */
export interface PgDeeplinkRow extends Record<string, unknown> {
  id: string;
  offer_id: string | number | bigint | null;
  offer_id_text: string | null;
  offer_id_kind: string | null;
  merchant_id: string | number | bigint | null;
  user_id: string | null;
  user_id_kind: string | null;
  deeplink: string | null;
  click_date: Date[] | null;
  click_date_kind: string | null;
  click_date_scalar: string | null;
  source: string | null;
  source_kind: string | null;
  source_number: number | null;
  destination_url: string | null;
  destination_url_kind: string | null;
  destination_hash: string | null;
  destination_hash_kind: string | null;
  destination_hash_number: number | null;
  created_at: Date | null;
  updated_at: Date | null;
}

export type PgDeeplinkInsert = Pick<PgDeeplinkRow, 'id'> &
  Partial<Omit<PgDeeplinkRow, 'id'>>;

export type PgDeeplinkPatch = Partial<Omit<PgDeeplinkRow, 'id'>>;

const DEEPLINK_COLUMNS: readonly ColumnSpec[] = [
  { column: 'id', kind: 'scalar' },
  { column: 'offer_id', kind: 'bigint' },
  { column: 'offer_id_text', kind: 'scalar' },
  { column: 'offer_id_kind', kind: 'scalar' },
  { column: 'merchant_id', kind: 'bigint' },
  { column: 'user_id', kind: 'scalar' },
  { column: 'user_id_kind', kind: 'scalar' },
  { column: 'deeplink', kind: 'scalar' },
  { column: 'click_date', kind: 'timestamptz[]' },
  { column: 'click_date_kind', kind: 'scalar' },
  { column: 'click_date_scalar', kind: 'scalar' },
  { column: 'source', kind: 'scalar' },
  { column: 'source_kind', kind: 'scalar' },
  { column: 'source_number', kind: 'double' },
  { column: 'destination_url', kind: 'scalar' },
  { column: 'destination_url_kind', kind: 'scalar' },
  { column: 'destination_hash', kind: 'scalar' },
  { column: 'destination_hash_kind', kind: 'scalar' },
  { column: 'destination_hash_number', kind: 'double' },
  { column: 'created_at', kind: 'timestamptz' },
  { column: 'updated_at', kind: 'timestamptz' },
];

const SELECT_DEEPLINK_COLS = pgRaw(
  DEEPLINK_COLUMNS.map((c) => `"${c.column}"`).join(', '),
);

function bindNullableBigint(
  value: number | string | bigint | null,
): string | number | null {
  if (value === null) return null;
  return typeof value === 'bigint' ? value.toString() : value;
}

/**
 * Canonical shared Postgres repository for `deeplinks` (`0027_deeplinks.sql`,
 * decision `2A`).
 */
export class PgDeeplinksRepo {
  private readonly deeplinksTable: PgRawSql;

  constructor(
    private readonly db: PgQueryExecutor,
    schema?: string,
  ) {
    this.deeplinksTable = pgTable('deeplinks', schema);
  }

  async findById(
    id: string,
    tx?: TransactionToken | null,
  ): Promise<PgDeeplinkRow | null> {
    return executorFor(this.db, tx).queryOne<PgDeeplinkRow>(
      pgSql`SELECT ${SELECT_DEEPLINK_COLS} FROM ${this.deeplinksTable} WHERE id = ${id}`,
    );
  }

  async findByIds(
    ids: readonly string[],
    tx?: TransactionToken | null,
  ): Promise<PgDeeplinkRow[]> {
    if (ids.length === 0) return [];
    return executorFor(this.db, tx).query<PgDeeplinkRow>(
      pgSql`SELECT ${SELECT_DEEPLINK_COLS} FROM ${this.deeplinksTable} WHERE id = ANY(${ids}::text[])`,
    );
  }

  /**
   * Matches `affiliate_destination_identity_unique_v1` with `NULLS NOT DISTINCT`.
   */
  async findByDestinationIdentity(
    source: string,
    userId: string | null,
    offerId: number | string | bigint | null,
    merchantId: number | string | bigint | null,
    destinationHash: string,
    tx?: TransactionToken | null,
  ): Promise<PgDeeplinkRow | null> {
    return executorFor(this.db, tx).queryOne<PgDeeplinkRow>(
      pgSql`SELECT ${SELECT_DEEPLINK_COLS} FROM ${this.deeplinksTable}
        WHERE source = ${source}
          AND destination_hash = ${destinationHash}
          AND user_id IS NOT DISTINCT FROM ${userId}::text
          AND offer_id IS NOT DISTINCT FROM ${bindNullableBigint(offerId)}::bigint
          AND merchant_id IS NOT DISTINCT FROM ${bindNullableBigint(merchantId)}::bigint`,
    );
  }

  async findByOwnerOfferMerchant(
    userId: string,
    offerId: number | string | bigint,
    merchantId: number | string | bigint,
    tx?: TransactionToken | null,
  ): Promise<PgDeeplinkRow[]> {
    return executorFor(this.db, tx).query<PgDeeplinkRow>(
      pgSql`SELECT ${SELECT_DEEPLINK_COLS} FROM ${this.deeplinksTable}
        WHERE user_id = ${userId}
          AND offer_id = ${bindNullableBigint(offerId)}::bigint
          AND merchant_id = ${bindNullableBigint(merchantId)}::bigint
        ORDER BY created_at DESC NULLS LAST, id DESC`,
    );
  }

  async findByUserId(
    userId: string,
    options?: { limit?: number; offset?: number },
    tx?: TransactionToken | null,
  ): Promise<PgDeeplinkRow[]> {
    const limitClause =
      options?.limit !== undefined ? pgSql` LIMIT ${options.limit}` : pgSql``;
    const offsetClause =
      options?.offset !== undefined
        ? pgSql` OFFSET ${options.offset}`
        : pgSql``;
    return executorFor(this.db, tx).query<PgDeeplinkRow>(
      pgSql`SELECT ${SELECT_DEEPLINK_COLS} FROM ${this.deeplinksTable}
        WHERE user_id = ${userId}
        ORDER BY created_at DESC NULLS LAST, id DESC${limitClause}${offsetClause}`,
    );
  }

  async insert(
    row: PgDeeplinkInsert,
    tx: TransactionToken | null = null,
  ): Promise<'inserted' | 'duplicate'> {
    return insertWithDuplicateOutcome(
      this.db,
      this.deeplinksTable,
      DEEPLINK_COLUMNS,
      row,
      tx,
    );
  }

  async updateFields(
    id: string,
    patch: PgDeeplinkPatch,
    tx: TransactionToken | null = null,
  ): Promise<boolean> {
    return patchById(
      this.db,
      this.deeplinksTable,
      id,
      DEEPLINK_COLUMNS,
      patch,
      tx,
    );
  }

  async deleteById(
    id: string,
    tx: TransactionToken | null = null,
  ): Promise<boolean> {
    const count = await executorFor(this.db, tx).execute(
      pgSql`DELETE FROM ${this.deeplinksTable} WHERE id = ${id}`,
    );
    return count === 1;
  }

  async appendClickDate(
    id: string,
    at: Date,
    tx: TransactionToken | null = null,
  ): Promise<boolean> {
    const iso = at.toISOString();
    const count = await executorFor(this.db, tx).execute(
      pgSql`UPDATE ${this.deeplinksTable}
        SET click_date = array_append(coalesce(click_date, ARRAY[]::timestamptz[]), ${iso}::timestamptz),
            click_date_kind = 'array',
            click_date_scalar = NULL,
            updated_at = ${iso}::timestamptz
        WHERE id = ${id}`,
    );
    return count === 1;
  }
}
