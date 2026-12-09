import { Injectable } from '@nestjs/common';

import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
} from 'src/data-access/postgres/pg-sql';

import {
  BrandNameLookupPort,
  type BrandNameRow,
} from './brand-name-lookup.port';

const BRANDS_TABLE = pgTable('brands');
const OBJECT_ID_HEX_REGEX = /^[0-9a-fA-F]{24}$/;

type BrandNameDbRow = {
  id: string;
  brand_name: string | null;
};

function normalizeLookupIds(ids: readonly string[]): string[] {
  return ids.map((id) =>
    OBJECT_ID_HEX_REGEX.test(id) ? id.toLowerCase() : id,
  );
}

/**
 * `BrandNameLookupPort` on PostgreSQL (`brands`, migration 0032_brands.sql).
 */
@Injectable()
export class PostgresBrandNameLookupAdapter extends BrandNameLookupPort {
  private readonly pg: PgQueryExecutor;

  constructor(pool: PgConnection) {
    super();
    this.pg = toPgExecutor(pool);
  }

  async findEnabledBrandNames(
    ids: readonly string[],
  ): Promise<readonly BrandNameRow[]> {
    const lookupIds = normalizeLookupIds(ids);
    const rows = await this.pg.query<BrandNameDbRow>(
      pgSql`
        SELECT id, brand_name
        FROM ${BRANDS_TABLE}
        WHERE id = ANY(${lookupIds}::text[])
          AND disabled IS DISTINCT FROM true
      `,
    );
    return rows.map((row) => ({
      id: row.id,
      brand_name: row.brand_name ?? undefined,
    }));
  }
}
