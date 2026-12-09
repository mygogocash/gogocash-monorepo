import { BadRequestException } from '@nestjs/common';
import { Types } from 'mongoose';

import { toIsoParam } from 'src/admin/admin-b2-pg.helpers';
import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  pgJoin,
  pgSql,
  pgTable,
  toPgExecutor,
} from 'src/data-access/postgres/pg-sql';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { describeBrandMatchPortContract } from './brand-match.port.contract';
import { PostgresBrandMatchAdapter } from './brand-match.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;

function idHexOf(val: unknown): { hex: string | null; isOid: boolean } {
  if (val instanceof Types.ObjectId) {
    return { hex: val.toHexString().toLowerCase(), isOid: true };
  }
  if (typeof val === 'string') {
    return { hex: val.toLowerCase(), isOid: false };
  }
  return { hex: null, isOid: false };
}

describePostgres('PostgresBrandMatchAdapter contract on PostgreSQL', () => {
  jest.setTimeout(120_000);

  let server: TestPostgres;
  let pool: ReturnType<TestPostgres['newPool']>;
  let schema: string;
  let brokenSchema: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    pool = server.newPool();
    schema = await server.createSchema('bmmain');
    brokenSchema = await server.createSchema('bmbroken');

    await applyAllMigrations(pool, schema);
    await pool.query(
      `DO $$ BEGIN EXECUTE format('ALTER DATABASE %I SET TimeZone TO ''America/New_York''', current_database()); END $$;`,
    );
    await pool.end();
    pool = server.newPool();

    for (const tbl of ['offers', 'brands']) {
      await pool.query(`
        CREATE VIEW "${brokenSchema}".${tbl} AS
        SELECT * FROM (SELECT 1 AS n) v
        WHERE v.n / (v.n - 1) = 1
      `);
    }
  });

  afterAll(async () => {
    await pool?.end();
    await server?.stop();
  });

  const offersTable = () => pgTable('offers', schema);
  const brandsTable = () => pgTable('brands', schema);

  const storeProgrammes = async (...rows: Record<string, unknown>[]) => {
    const exec = toPgExecutor(pool);
    for (const row of rows) {
      const absentKeys: string[] = [];
      const nullKeys: string[] = [];
      const optKeys = [
        'source',
        'offer_id',
        'brand_id',
        'offer_name',
        'partner_display_name',
        'countries',
        'countries_iso',
        'is_global',
        'merchant_domains',
        'preview_url',
      ];
      for (const k of optKeys) {
        if (!Object.prototype.hasOwnProperty.call(row, k)) {
          absentKeys.push(k);
        } else if (row[k] === null) {
          nullKeys.push(k);
        }
      }

      const idHex = idHexOf(row._id).hex!;
      const brandRef = idHexOf(row.brand_id);
      const brandIdCol =
        brandRef.hex !== null && /^[0-9a-f]{24}$/.test(brandRef.hex)
          ? brandRef.hex
          : null;
      const brandIdKind = !Object.prototype.hasOwnProperty.call(row, 'brand_id')
        ? null
        : row.brand_id === null
          ? 'null'
          : brandRef.isOid
            ? 'objectid'
            : 'string';
      const brandIdRaw =
        brandIdKind === 'string' ? JSON.stringify(row.brand_id) : null;

      let offerIdCol: number | null = null;
      let offerIdKind: string | null = null;
      let offerIdRaw: string | null = null;
      if (Object.prototype.hasOwnProperty.call(row, 'offer_id')) {
        if (typeof row.offer_id === 'number') {
          offerIdCol = row.offer_id;
          offerIdKind = 'number';
        } else if (row.offer_id === null) {
          offerIdKind = 'null';
        } else {
          offerIdKind = 'string';
          offerIdRaw = JSON.stringify(row.offer_id);
        }
      }

      const sourceCol = typeof row.source === 'string' ? row.source : null;
      const sourceKind = !Object.prototype.hasOwnProperty.call(row, 'source')
        ? null
        : row.source === null
          ? 'null'
          : 'string';

      await exec.execute(pgSql`
        INSERT INTO ${offersTable()} (
          id, source, source_kind, offer_id, offer_id_kind, offer_id_raw,
          brand_id, brand_id_kind, brand_id_raw, offer_name, partner_display_name,
          countries, countries_iso, is_global, merchant_domains, preview_url,
          status, merchant_id, created_at, updated_at, stored_null_keys, extra
        ) VALUES (
          ${idHex},
          ${sourceCol},
          ${sourceKind},
          ${offerIdCol},
          ${offerIdKind},
          ${offerIdRaw}::jsonb,
          ${brandIdCol},
          ${brandIdKind},
          ${brandIdRaw}::jsonb,
          ${typeof row.offer_name === 'string' ? row.offer_name : null},
          ${typeof row.partner_display_name === 'string' ? row.partner_display_name : null},
          ${typeof row.countries === 'string' ? row.countries : null},
          ${row.countries_iso !== undefined && row.countries_iso !== null ? JSON.stringify(row.countries_iso) : null}::jsonb,
          ${typeof row.is_global === 'boolean' ? row.is_global : null},
          ${Array.isArray(row.merchant_domains) ? (row.merchant_domains as string[]) : null}::text[],
          ${typeof row.preview_url === 'string' ? row.preview_url : null},
          ${typeof row.status === 'string' ? row.status : null},
          ${typeof row.merchant_id === 'number' ? row.merchant_id : null},
          ${toIsoParam(row.createdAt as Date | undefined)}::timestamptz,
          ${toIsoParam(row.updatedAt as Date | undefined)}::timestamptz,
          ${nullKeys.length > 0 ? nullKeys : null}::text[],
          ${absentKeys.length > 0 ? JSON.stringify({ __absent_keys: absentKeys }) : null}::jsonb
        )
      `);
    }
  };

  const storeBrands = async (...rows: Record<string, unknown>[]) => {
    const exec = toPgExecutor(pool);
    for (const row of rows) {
      const absentKeys: string[] = [];
      const nullKeys: string[] = [];
      for (const k of [
        'brand_name',
        'logo',
        'is_global',
        'default_country',
        'disabled',
        'switched_off',
      ]) {
        if (!Object.prototype.hasOwnProperty.call(row, k)) {
          absentKeys.push(k);
        } else if (row[k] === null) {
          nullKeys.push(k);
        }
      }
      const idHex = idHexOf(row._id).hex!;
      const switchedOff =
        row.switched_off instanceof Date
          ? row.switched_off.toISOString()
          : row.switched_off;
      await exec.execute(pgSql`
        INSERT INTO ${brandsTable()} (
          id, brand_name, logo, is_global, default_country, disabled,
          switched_off, created_at, updated_at, stored_null_keys, extra
        ) VALUES (
          ${idHex},
          ${typeof row.brand_name === 'string' ? row.brand_name : null},
          ${typeof row.logo === 'string' ? row.logo : null},
          ${typeof row.is_global === 'boolean' ? row.is_global : null},
          ${typeof row.default_country === 'string' ? row.default_country : null},
          ${typeof row.disabled === 'boolean' ? row.disabled : null},
          ${switchedOff !== undefined && switchedOff !== null ? JSON.stringify(switchedOff) : null}::jsonb,
          ${toIsoParam(row.createdAt as Date | undefined)}::timestamptz,
          ${toIsoParam(row.updatedAt as Date | undefined)}::timestamptz,
          ${nullKeys.length > 0 ? nullKeys : null}::text[],
          ${absentKeys.length > 0 ? JSON.stringify({ __absent_keys: absentKeys }) : null}::jsonb
        )
      `);
    }
  };

  describeBrandMatchPortContract('PostgreSQL', () => ({
    port: () => new PostgresBrandMatchAdapter(pool, { schema }),
    reset: async () => {
      const exec = toPgExecutor(pool);
      await exec.execute(
        pgSql`TRUNCATE ${pgJoin([pgSql`${offersTable()}`, pgSql`${brandsTable()}`], ', ')} RESTART IDENTITY`,
      );
    },
    storeProgrammes,
    storeBrands,
    brokenPort: () =>
      new PostgresBrandMatchAdapter(pool, { schema: brokenSchema }),
  }));

  describe('S5-C query consolidation and boundary guards', () => {
    it('executes findBrandsByName in a single brands SELECT and short-circuits empty brandIds', async () => {
      const queries: string[] = [];
      const spyConn = {
        query: (sql: string, params?: unknown[]) => {
          queries.push(sql);
          return pool.query(sql, params as never);
        },
        connect: () => pool.connect(),
      };
      const adapter = new PostgresBrandMatchAdapter(spyConn as never, {
        schema,
      });
      await storeBrands({
        _id: new Types.ObjectId('640241020000000000000099'),
        brand_name: 'Synthetic Single Query',
        disabled: false,
      });

      queries.length = 0;
      const matched = await adapter.findBrandsByName('synthetic single query');
      expect(queries).toHaveLength(1);
      expect(matched[0].map((row) => row.brand_name)).toEqual([
        'Synthetic Single Query',
      ]);

      queries.length = 0;
      await expect(adapter.findProgrammesOfBrands([])).resolves.toEqual([]);
      expect(queries).toHaveLength(0);

      await expect(
        adapter.findCampaignRows({ $ne: null } as unknown as string, 1),
      ).rejects.toThrow(BadRequestException);
      await expect(
        adapter.findProgrammesOfBrands([{ $ne: null }]),
      ).rejects.toThrow(BadRequestException);
    });
  });
});
