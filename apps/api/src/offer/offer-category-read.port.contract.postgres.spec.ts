import type { Pool } from 'pg';

import { applyMigrationFile } from 'src/data-access/postgres/apply-migration';
import type { PgPoolConnection } from 'src/data-access/postgres/pg-sql';
import { sqlStateOf } from 'src/data-access/postgres/transaction-retry';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { describeOfferCategoryReadPortContract } from './offer-category-read.port.contract';
import { PostgresOfferCategoryReadAdapter } from './offer-category-read.postgres.adapter';
import { CATEGORY_ICON_KEYS } from './schemas/category.schema';

/**
 * The category read port on PostgreSQL 19, running the shared contract plus
 * statement-timeout (`57014`) and TimeZone pins.
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[offer-category-read postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

const ICON_KEY_SET = new Set<string>(CATEGORY_ICON_KEYS);
const LIFECYCLE_SET = new Set<string>(['active', 'retired', 'purging']);

const KNOWN_CATEGORY_KEYS = new Set([
  '_id',
  'name',
  'name_normalized',
  'icon_key',
  'lifecycle_status',
  'revision',
  'retired_at',
  'purge_after',
  'image',
  'banner',
  'image_asset',
  'banner_asset',
  'sort_order',
  'createdAt',
  'updatedAt',
]);

function encodeDateOrTextOrNull(value: unknown): {
  date: string | null;
  text: string | null;
  kind: string | null;
} {
  if (value === undefined) return { date: null, text: null, kind: null };
  if (value === null) return { date: null, text: null, kind: 'null' };
  if (value instanceof Date) {
    return { date: value.toISOString(), text: null, kind: 'date' };
  }
  return { date: null, text: String(value), kind: 'text' };
}

async function seedCategoryRows(
  pool: Pool,
  schema: string,
  docs: Record<string, unknown>[],
): Promise<void> {
  for (const doc of docs) {
    const has = (k: string) => Object.prototype.hasOwnProperty.call(doc, k);

    const nameNormVal = has('name_normalized')
      ? doc.name_normalized
      : undefined;
    const nameNormalized = typeof nameNormVal === 'string' ? nameNormVal : null;
    const nameNormalizedKind =
      nameNormVal === undefined
        ? null
        : nameNormVal === null
          ? 'null'
          : 'string';

    const iconVal = has('icon_key') ? doc.icon_key : undefined;
    const iconKey = typeof iconVal === 'string' ? iconVal : null;
    const iconKeyKind =
      iconKey === null ? null : ICON_KEY_SET.has(iconKey) ? 'enum' : 'raw';

    const lifecycleVal = has('lifecycle_status')
      ? doc.lifecycle_status
      : undefined;
    const lifecycleStatus =
      typeof lifecycleVal === 'string' ? lifecycleVal : null;
    const lifecycleStatusKind =
      lifecycleVal === undefined
        ? null
        : lifecycleVal === null
          ? 'null'
          : lifecycleStatus !== null && LIFECYCLE_SET.has(lifecycleStatus)
            ? 'enum'
            : 'raw';

    const revVal = has('revision') ? doc.revision : undefined;
    let revision: number | null = null;
    let revisionText: string | null = null;
    let revisionKind: string | null = null;
    if (typeof revVal === 'number') {
      revision = revVal;
      revisionKind = revVal >= 1 ? 'number' : 'raw';
    } else if (typeof revVal === 'string') {
      revisionText = revVal;
      revisionKind = 'string';
    }

    const retired = encodeDateOrTextOrNull(
      has('retired_at') ? doc.retired_at : undefined,
    );
    const purge = encodeDateOrTextOrNull(
      has('purge_after') ? doc.purge_after : undefined,
    );

    const sortVal = has('sort_order') ? doc.sort_order : undefined;
    const sortOrder = typeof sortVal === 'number' ? sortVal : null;
    const sortOrderKind =
      sortVal === undefined ? null : sortVal === null ? 'null' : 'number';

    const extraObj: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(doc)) {
      if (!KNOWN_CATEGORY_KEYS.has(k) && v !== undefined) {
        extraObj[k] = v;
      }
    }
    const extraJson =
      Object.keys(extraObj).length > 0 ? JSON.stringify(extraObj) : null;

    await pool.query(
      `INSERT INTO "${schema}".categories (
         id, name,
         name_normalized, name_normalized_kind,
         icon_key, icon_key_kind,
         lifecycle_status, lifecycle_status_kind,
         revision, revision_text, revision_kind,
         retired_at, retired_at_kind,
         purge_after, purge_after_text, purge_after_kind,
         image, banner, image_asset, banner_asset,
         sort_order, sort_order_kind,
         extra, created_at, updated_at
       ) VALUES (
         $1, $2,
         $3, $4,
         $5, $6,
         $7, $8,
         $9, $10, $11,
         $12::timestamptz, $13,
         $14::timestamptz, $15, $16,
         $17::jsonb, $18::jsonb, $19::jsonb, $20::jsonb,
         $21, $22,
         $23::jsonb, $24::timestamptz, $25::timestamptz
       )`,
      [
        doc._id,
        doc.name ?? null,
        nameNormalized,
        nameNormalizedKind,
        iconKey,
        iconKeyKind,
        lifecycleStatus,
        lifecycleStatusKind,
        revision,
        revisionText,
        revisionKind,
        retired.date,
        retired.kind,
        purge.date,
        purge.text,
        purge.kind,
        has('image') && doc.image !== undefined
          ? JSON.stringify(doc.image)
          : null,
        has('banner') && doc.banner !== undefined
          ? JSON.stringify(doc.banner)
          : null,
        has('image_asset') && doc.image_asset !== undefined
          ? JSON.stringify(doc.image_asset)
          : null,
        has('banner_asset') && doc.banner_asset !== undefined
          ? JSON.stringify(doc.banner_asset)
          : null,
        sortOrder,
        sortOrderKind,
        extraJson,
        doc.createdAt instanceof Date ? doc.createdAt.toISOString() : null,
        doc.updatedAt instanceof Date ? doc.updatedAt.toISOString() : null,
      ],
    );
  }
}

async function createBrokenView(
  pool: Pool,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`
    CREATE VIEW "${brokenSchema}".categories AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS name,
           (1 / 0)::text AS name_normalized,
           (1 / 0)::text AS name_normalized_kind,
           (1 / 0)::text AS icon_key,
           (1 / 0)::text AS icon_key_kind,
           (1 / 0)::text AS lifecycle_status,
           (1 / 0)::text AS lifecycle_status_kind,
           (1 / 0)::float8 AS revision,
           (1 / 0)::text AS revision_text,
           (1 / 0)::text AS revision_kind,
           now() AS retired_at,
           (1 / 0)::text AS retired_at_kind,
           now() AS purge_after,
           (1 / 0)::text AS purge_after_text,
           (1 / 0)::text AS purge_after_kind,
           'null'::jsonb AS image,
           'null'::jsonb AS banner,
           '{}'::jsonb AS image_asset,
           '{}'::jsonb AS banner_asset,
           (1 / 0)::float8 AS sort_order,
           (1 / 0)::text AS sort_order_kind,
           '{}'::jsonb AS extra,
           now() AS created_at,
           now() AS updated_at
    WHERE (1 / 0) = 0
  `);
}

async function createSlowView(
  pool: Pool,
  schema: string,
  slowSchema: string,
): Promise<void> {
  // Copy columns without the unique `name_1` index so three 'Slow Same' rows
  // can coexist, matching `offer-category-read.port.contract.mongo.spec.ts`.
  await pool.query(
    `CREATE TABLE "${slowSchema}".categories_slow_rows (LIKE "${schema}".categories)`,
  );
  const slowDocs: Record<string, unknown>[] = [
    ...Array.from({ length: 7 }, (_, i) => ({
      _id: (1000 + i).toString(16).padStart(24, '0'),
      name: `Slow ${i}`,
      lifecycle_status: 'active',
    })),
    ...Array.from({ length: 3 }, (_, i) => ({
      _id: (2000 + i).toString(16).padStart(24, '0'),
      name: 'Slow Same',
      lifecycle_status: 'active',
    })),
  ];
  for (const doc of slowDocs) {
    await pool.query(
      `INSERT INTO "${slowSchema}".categories_slow_rows (id, name, lifecycle_status, lifecycle_status_kind)
       VALUES ($1, $2, 'active', 'enum')`,
      [doc._id, doc.name],
    );
  }
  await pool.query(`
    CREATE VIEW "${slowSchema}".categories AS
    SELECT CASE WHEN pg_sleep(0.75) IS NOT NULL THEN id END AS id,
           name,
           name_normalized,
           name_normalized_kind,
           icon_key,
           icon_key_kind,
           lifecycle_status,
           lifecycle_status_kind,
           revision,
           revision_text,
           revision_kind,
           retired_at,
           retired_at_kind,
           purge_after,
           purge_after_text,
           purge_after_kind,
           image,
           banner,
           image_asset,
           banner_asset,
           sort_order,
           sort_order_kind,
           extra,
           created_at,
           updated_at
    FROM "${slowSchema}".categories_slow_rows
  `);
}

describe('PostgresOfferCategoryReadAdapter (no server)', () => {
  it('refuses a schema name that is not lowercase letters, digits and _', () => {
    const conn = {} as PgPoolConnection;
    expect(
      () => new PostgresOfferCategoryReadAdapter(conn, 'a"; DROP'),
    ).toThrow(/schema name/);
  });
});

describePostgres('PostgresOfferCategoryReadAdapter on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let slowSchema: string;
  let pool: Pool;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('main');
    brokenSchema = await server.createSchema('broken');
    slowSchema = await server.createSchema('slow');
    pool = server.newPool(4);
    await applyMigrationFile(pool, '0024_categories.sql', schema);
    await createBrokenView(pool, brokenSchema);
    await createSlowView(pool, schema, slowSchema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  const makeHarness = () => ({
    port: () => new PostgresOfferCategoryReadAdapter(pool, schema),
    reset: async () => {
      await pool.query(`TRUNCATE "${schema}".categories`);
    },
    insertCategories: async (docs: Record<string, unknown>[]) =>
      seedCategoryRows(pool, schema, docs),
    idAt: (n: number) => n.toString(16).padStart(24, '0'),
    brokenPort: () => new PostgresOfferCategoryReadAdapter(pool, brokenSchema),
    slowPort: () => new PostgresOfferCategoryReadAdapter(pool, slowSchema),
    isTimeLimitError: (error: unknown) => sqlStateOf(error) === '57014',
  });

  describeOfferCategoryReadPortContract('PostgreSQL', makeHarness);

  describeZones(`with the database TimeZone ${ZONE}`, () => {
    beforeAll(async () => {
      await pool.query(`ALTER DATABASE postgres SET TimeZone = '${ZONE}'`);
    });

    afterAll(async () => {
      await pool.query(`ALTER DATABASE postgres RESET TimeZone`);
    });

    describeOfferCategoryReadPortContract(`PostgreSQL, ${ZONE}`, makeHarness);
  });
});
