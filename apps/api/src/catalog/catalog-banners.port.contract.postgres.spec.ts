import { randomBytes } from 'node:crypto';

import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  pgRaw,
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgConnection,
} from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeCatalogBannersPortContract,
  type CatalogBannersContractHarness,
} from './catalog-banners.port.contract';
import { PostgresCatalogBannersAdapter } from './catalog-banners.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[catalog-banners postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

function makeSchemaPool(
  rawPool: Pool,
  schema: string,
  timeZone?: string,
): PgConnection {
  const setupSql = timeZone
    ? `SET search_path TO "${schema}"; SET TIME ZONE '${timeZone}';`
    : `SET search_path TO "${schema}";`;
  return {
    query: (async (text: string, values?: unknown[]) => {
      const client = await rawPool.connect();
      try {
        await client.query(setupSql);
        return await client.query(text, values);
      } finally {
        client.release();
      }
    }) as Pool['query'],
  };
}

async function createBrokenView(
  pool: Pool,
  brokenSchema: string,
): Promise<void> {
  const qSchema = `"${brokenSchema}"`;
  await pool.query(`
    CREATE SCHEMA IF NOT EXISTS ${qSchema};
    CREATE VIEW ${qSchema}.catalog_banners AS
    SELECT (1 / 0)::text AS id,
           ''::text AS title,
           NULL::text AS subtitle,
           ''::text AS image_url,
           NULL::text AS image_alt,
           'home_hero'::text AS placement,
           'all'::text AS locale,
           'all'::text AS device,
           'none'::text AS cta_type,
           NULL::text AS cta_value,
           0::integer AS priority,
           'published'::text AS status,
           NULL::timestamptz AS starts_at,
           NULL::timestamptz AS ends_at,
           NULL::text AS created_by,
           NULL::text AS updated_by,
           NULL::timestamptz AS created_at,
           NULL::timestamptz AS updated_at,
           0::integer AS version,
           NULL::jsonb AS extra
    WHERE (1 / 0) = 0;
  `);
}

const KNOWN_COLUMNS = new Set([
  '_id',
  'title',
  'subtitle',
  'image_url',
  'image_alt',
  'placement',
  'locale',
  'device',
  'cta_type',
  'cta_value',
  'priority',
  'status',
  'starts_at',
  'ends_at',
  'created_by',
  'updated_by',
  'createdAt',
  'updatedAt',
  '__v',
]);

function harness(
  getPool: () => Pool,
  schema: string,
  brokenSchema: string,
): CatalogBannersContractHarness {
  const bannersTable = pgTable('catalog_banners', schema);
  const exec = () => toPgPoolExecutor(getPool());

  return {
    port: () => new PostgresCatalogBannersAdapter(getPool(), schema),
    brokenPort: () =>
      new PostgresCatalogBannersAdapter(getPool(), brokenSchema),
    reset: async () => {
      await exec().execute(pgSql`TRUNCATE TABLE ${bannersTable}`);
    },
    storeBanners: async (...rows) => {
      for (const row of rows) {
        const absentKeys: string[] = [];
        const nullKeys: string[] = [];
        const checkPresence = (key: string) => {
          if (!Object.prototype.hasOwnProperty.call(row, key)) {
            absentKeys.push(key);
          } else if (row[key] === null) {
            nullKeys.push(key);
          }
        };

        for (const k of [
          'locale',
          'device',
          'cta_type',
          'priority',
          'status',
          'starts_at',
          'ends_at',
          '__v',
        ]) {
          checkPresence(k);
        }

        const extra: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(row)) {
          if (!KNOWN_COLUMNS.has(k) && v !== undefined) {
            extra[k] = v;
          }
        }
        if (absentKeys.length > 0) extra.__absent_keys = absentKeys;
        if (nullKeys.length > 0) extra.__null_keys = nullKeys;

        const idHex =
          row._id instanceof Types.ObjectId
            ? row._id.toHexString()
            : String(row._id).toLowerCase();

        await exec().execute(pgSql`
          INSERT INTO ${bannersTable} (
            id, title, subtitle, image_url, image_alt, placement,
            locale, device, cta_type, cta_value, priority, status,
            starts_at, ends_at, created_by, updated_by,
            created_at, updated_at, version, extra
          ) VALUES (
            ${idHex},
            ${String(row.title)},
            ${typeof row.subtitle === 'string' ? row.subtitle : null},
            ${String(row.image_url)},
            ${typeof row.image_alt === 'string' ? row.image_alt : null},
            ${String(row.placement)},
            ${typeof row.locale === 'string' ? row.locale : 'all'},
            ${typeof row.device === 'string' ? row.device : 'all'},
            ${typeof row.cta_type === 'string' ? row.cta_type : 'none'},
            ${typeof row.cta_value === 'string' ? row.cta_value : null},
            ${typeof row.priority === 'number' ? row.priority : 0},
            ${typeof row.status === 'string' ? row.status : 'draft'},
            ${row.starts_at instanceof Date ? row.starts_at.toISOString() : null}::timestamptz,
            ${row.ends_at instanceof Date ? row.ends_at.toISOString() : null}::timestamptz,
            ${typeof row.created_by === 'string' ? row.created_by : null},
            ${typeof row.updated_by === 'string' ? row.updated_by : null},
            ${row.createdAt instanceof Date ? row.createdAt.toISOString() : null}::timestamptz,
            ${row.updatedAt instanceof Date ? row.updatedAt.toISOString() : null}::timestamptz,
            ${typeof row.__v === 'number' ? row.__v : null}::integer,
            ${Object.keys(extra).length > 0 ? JSON.stringify(extra) : null}::jsonb
          )
        `);
      }
    },
    storedBanners: async () => {
      const rows = await exec().query<{
        id: string;
        title: string;
        subtitle: string | null;
        image_url: string;
        image_alt: string | null;
        placement: string;
        locale: string;
        device: string;
        cta_type: string;
        cta_value: string | null;
        priority: number;
        status: string;
        starts_at: string | null;
        ends_at: string | null;
        created_by: string | null;
        updated_by: string | null;
        created_at: string | null;
        updated_at: string | null;
        version: number | null;
        extra: Record<string, unknown> | null;
      }>(pgSql`
        SELECT id, title, subtitle, image_url, image_alt, placement,
               locale, device, cta_type, cta_value, priority, status,
               ${pgRaw(`to_char(starts_at AT TIME ZONE 'UTC', ${UTC_FMT}) AS starts_at`)},
               ${pgRaw(`to_char(ends_at AT TIME ZONE 'UTC', ${UTC_FMT}) AS ends_at`)},
               created_by, updated_by,
               ${pgRaw(`to_char(created_at AT TIME ZONE 'UTC', ${UTC_FMT}) AS created_at`)},
               ${pgRaw(`to_char(updated_at AT TIME ZONE 'UTC', ${UTC_FMT}) AS updated_at`)},
               version, extra
        FROM ${bannersTable}
        ORDER BY id ASC
      `);
      return rows.map((row) => {
        const extra = row.extra ?? {};
        const absent = new Set(
          Array.isArray(extra.__absent_keys)
            ? (extra.__absent_keys as string[])
            : [],
        );
        const nullKeys = new Set(
          Array.isArray(extra.__null_keys)
            ? (extra.__null_keys as string[])
            : [],
        );
        const out: Record<string, unknown> = {
          _id: new Types.ObjectId(row.id),
          title: row.title,
          image_url: row.image_url,
          placement: row.placement,
        };
        if (row.subtitle !== null) out.subtitle = row.subtitle;
        if (row.image_alt !== null) out.image_alt = row.image_alt;
        if (!absent.has('locale')) out.locale = row.locale;
        if (!absent.has('device')) out.device = row.device;
        if (!absent.has('cta_type')) out.cta_type = row.cta_type;
        if (row.cta_value !== null) out.cta_value = row.cta_value;
        if (!absent.has('priority')) out.priority = row.priority;
        if (!absent.has('status')) out.status = row.status;
        if (row.starts_at !== null) out.starts_at = new Date(row.starts_at);
        else if (nullKeys.has('starts_at')) out.starts_at = null;
        if (row.ends_at !== null) out.ends_at = new Date(row.ends_at);
        else if (nullKeys.has('ends_at')) out.ends_at = null;
        if (row.created_by !== null) out.created_by = row.created_by;
        if (row.updated_by !== null) out.updated_by = row.updated_by;
        for (const [k, v] of Object.entries(extra)) {
          if (k === '__absent_keys' || k === '__null_keys') continue;
          out[k] = v;
        }
        if (row.created_at !== null) out.createdAt = new Date(row.created_at);
        if (row.updated_at !== null) out.updatedAt = new Date(row.updated_at);
        if (row.version !== null && !absent.has('__v')) out.__v = row.version;
        return out;
      });
    },
  };
}

describePostgres(
  'PostgresCatalogBannersAdapter contract on real PostgreSQL 19',
  () => {
    jest.setTimeout(60_000);
    const schema = `catalog_banners_pg_${process.pid}_${randomBytes(4).toString('hex')}`;
    const brokenSchema = `${schema}_broken`;
    let pg: TestPostgres;
    let pool: Pool;

    beforeAll(async () => {
      pg = await startTestPostgres();
      pool = pg.newPool(4);
      await pool.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
      await applyAllMigrations(pool, schema);
      await createBrokenView(pool, brokenSchema);
    });

    afterAll(async () => {
      await pool?.end().catch(() => undefined);
      await pg?.stop().catch(() => undefined);
    });

    describeCatalogBannersPortContract('postgres', () =>
      harness(() => pool, schema, brokenSchema),
    );

    describeZones(`in TimeZone=${ZONE}`, () => {
      let tzPool: PgConnection;
      beforeAll(() => {
        tzPool = makeSchemaPool(pool, schema, ZONE);
      });

      it('stores and reads banner timestamps in UTC regardless of session TimeZone', async () => {
        await pool.query(`TRUNCATE TABLE "${schema}".catalog_banners`);
        const adapter = new PostgresCatalogBannersAdapter(tzPool, schema);
        const start = new Date('2099-04-05T04:00:00.000Z');
        const created = await adapter.create({
          title: 'TZ Banner',
          image_url: 'https://media.example.invalid/tz.webp',
          placement: 'home_hero',
          status: 'published',
          starts_at: start,
        });

        expect(created.starts_at).toEqual(start);
        const rows = await adapter.listPublished({ now: start, limit: 10 });
        expect(rows).toHaveLength(1);
        expect(rows[0]!.starts_at).toEqual(start);
      });
    });
  },
);
