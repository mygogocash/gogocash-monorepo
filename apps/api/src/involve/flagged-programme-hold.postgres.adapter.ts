import { assertSchemaName } from 'src/data-access/postgres/apply-migration';
import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';
import {
  offerTermsOf,
  type OfferTerms,
} from 'src/withdraw/brand-terms-versions';

import { FlaggedProgrammeHoldPort } from './flagged-programme-hold.port';

/**
 * Direct-`pg` PostgreSQL implementation of {@link FlaggedProgrammeHoldPort}
 * backed by `brand_terms_versions` (`0040_brand_terms_versions.sql`).
 */
export class PostgresFlaggedProgrammeHoldAdapter extends FlaggedProgrammeHoldPort {
  private readonly db: PgQueryExecutor;
  private readonly termsTable: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    if (schema !== undefined) assertSchemaName(schema);
    this.db = toPgExecutor(connection);
    this.termsTable = pgTable('brand_terms_versions', schema);
  }

  async loadOfferTermsReplacedAfter(args: {
    purchasedAt: Date;
    offer: { source: string; offerId: number };
  }): Promise<OfferTerms | null> {
    if (
      !Number.isFinite(args.purchasedAt.getTime()) ||
      !Number.isFinite(args.offer.offerId)
    ) {
      return null;
    }
    const purchasedIso = args.purchasedAt.toISOString();
    const row = await this.db.queryOne<{ before: unknown }>(pgSql`
      SELECT before
      FROM ${this.termsTable}
      WHERE scope = 'offer'
        AND offer_source = ${args.offer.source}
        AND offer_id = ${args.offer.offerId}
        AND effective_from > ${purchasedIso}::timestamptz
      ORDER BY effective_from ASC, id ASC
      LIMIT 1
    `);
    return row ? offerTermsOf(row.before) : null;
  }
}
