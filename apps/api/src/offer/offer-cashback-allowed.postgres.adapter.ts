import { Injectable } from '@nestjs/common';

import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';

import { OfferCashbackAllowedPort } from './offer-cashback-allowed.port';
import type { OfferSource } from './schemas/offer.schema';

type DistinctProviderOfferIdRow = {
  provider_offer_id: string | number | null;
  provider_offer_id_kind: string | null;
  provider_offer_id_raw: unknown;
};

/**
 * `OfferCashbackAllowedPort` on PostgreSQL via direct `pg` (`pg-sql.ts`),
 * backed by `offers` (`0033_offers.sql` + `0055`/`0056` markers).
 */
@Injectable()
export class PostgresOfferCashbackAllowedAdapter extends OfferCashbackAllowedPort {
  private readonly db: PgQueryExecutor;
  private readonly offersTable: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.offersTable = pgTable('offers', schema);
  }

  async existsFlaggedInvolveProgramme(offerId: number): Promise<boolean> {
    if (!Number.isSafeInteger(offerId)) return false;
    const row = await this.db.queryOne<{ hit: number }>(
      pgSql`SELECT 1 AS hit
            FROM ${this.offersTable}
            WHERE offer_id = ${String(offerId)}::bigint
              AND (source = 'involve' OR source IS NULL)
              AND cashback_allowed = false
            LIMIT 1`,
    );
    return row !== null;
  }

  async distinctInvolveProviderOfferIds(
    offerId: number,
  ): Promise<readonly unknown[]> {
    if (!Number.isSafeInteger(offerId)) return [];
    const rows = await this.db.query<DistinctProviderOfferIdRow>(
      pgSql`SELECT provider_offer_id, provider_offer_id_kind, provider_offer_id_raw
            FROM ${this.offersTable}
            WHERE offer_id = ${String(offerId)}::bigint
              AND (source = 'involve' OR source IS NULL)
              AND (
                provider_offer_id IS NOT NULL
                OR provider_offer_id_kind IS NOT NULL
                OR provider_offer_id_raw IS NOT NULL
              )`,
    );
    const seen = new Set<string>();
    const values: unknown[] = [];
    for (const row of rows) {
      let val: unknown;
      if (row.provider_offer_id !== null) {
        val =
          typeof row.provider_offer_id === 'number'
            ? row.provider_offer_id
            : Number(row.provider_offer_id);
      } else if (row.provider_offer_id_kind === 'null') {
        val = null;
      } else if (row.provider_offer_id_raw !== null) {
        val = row.provider_offer_id_raw;
      } else {
        continue;
      }
      const key = `${typeof val}:${JSON.stringify(val)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      values.push(val);
    }
    return values;
  }

  async existsInvolveProgrammeForbidden(programmeId: number): Promise<boolean> {
    if (!Number.isSafeInteger(programmeId)) return false;
    const idParam = String(programmeId);
    const row = await this.db.queryOne<{ hit: number }>(
      pgSql`SELECT 1 AS hit
            FROM ${this.offersTable}
            WHERE (source = 'involve' OR source IS NULL)
              AND cashback_allowed = false
              AND (
                offer_id = ${idParam}::bigint
                OR provider_offer_id = ${idParam}::bigint
              )
            LIMIT 1`,
    );
    return row !== null;
  }

  async existsProgrammeForbiddenForSource(
    source: OfferSource,
    offerId: number,
  ): Promise<boolean> {
    if (!Number.isSafeInteger(offerId)) return false;
    const sourceFilter =
      source === 'involve'
        ? pgSql`(source = 'involve' OR source IS NULL)`
        : pgSql`source = ${source}`;
    const row = await this.db.queryOne<{ hit: number }>(
      pgSql`SELECT 1 AS hit
            FROM ${this.offersTable}
            WHERE offer_id = ${String(offerId)}::bigint
              AND ${sourceFilter}
              AND cashback_allowed = false
            LIMIT 1`,
    );
    return row !== null;
  }
}
