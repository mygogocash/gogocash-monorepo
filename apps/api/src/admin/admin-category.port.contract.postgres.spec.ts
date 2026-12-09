import { Types } from 'mongoose';

import { applyMigrationFile } from 'src/data-access/postgres/apply-migration';
import {
  DirectPgTransactionAdapter,
  type PgConnection,
} from 'src/data-access/postgres/pg-sql';
import { sqlStateOf } from 'src/data-access/postgres/transaction-retry';
import { CATEGORY_ICON_KEYS } from 'src/offer/schemas/category.schema';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { PostgresAdminCategoryAdapter } from './admin-category.postgres.adapter';
import { describeAdminCategoryPortContract } from './admin-category.port.contract';
import { categoryAsRead } from './testing/fake-admin-category-models';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[admin-category postgres spec] skipped: ${skipReason}`);
}

const TABLE = 'categories';
const ICON_KEYS = new Set<string>(CATEGORY_ICON_KEYS);
const LIFECYCLES = new Set<string>(['active', 'retired', 'purging']);

const SCHEMA_KEYS = new Set([
  '_id',
  'name',
  'name_normalized',
  'icon_key',
  'lifecycle_status',
  'revision',
  'retired_at',
  'purge_after',
  'image',
  'image_asset',
  'banner',
  'banner_asset',
  'sort_order',
  'createdAt',
  'updatedAt',
  '__v',
]);

type Pool = ReturnType<TestPostgres['newPool']>;
type Row = Record<string, unknown>;

type StoredSqlRow = {
  id: string;
  name: string | null;
  name_normalized: string | null;
  name_normalized_kind: string | null;
  icon_key: string | null;
  icon_key_kind: string | null;
  lifecycle_status: string | null;
  lifecycle_status_kind: string | null;
  revision: number | null;
  revision_text: string | null;
  revision_kind: string | null;
  retired_at: string | null;
  retired_at_kind: string | null;
  purge_after: string | null;
  purge_after_text: string | null;
  purge_after_kind: string | null;
  image_text: string | null;
  banner_text: string | null;
  image_asset: unknown;
  banner_asset: unknown;
  sort_order: number | null;
  sort_order_kind: string | null;
  extra: unknown;
  created_at: string | null;
  updated_at: string | null;
};

function reviveAsset(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  const out = { ...(value as Record<string, unknown>) };
  if (typeof out.uploaded_at === 'string') {
    const d = new Date(out.uploaded_at);
    if (!Number.isNaN(d.getTime())) out.uploaded_at = d;
  }
  return out;
}

function toStoredRow(row: StoredSqlRow): Row {
  const out: Row = { _id: new Types.ObjectId(row.id) };
  if (row.name !== null) out.name = row.name;
  if (row.name_normalized_kind === 'null') out.name_normalized = null;
  else if (row.name_normalized_kind === 'string') {
    out.name_normalized = row.name_normalized;
  }
  if (row.icon_key_kind !== null && row.icon_key !== null) {
    out.icon_key = row.icon_key;
  }
  if (row.lifecycle_status_kind === 'null') out.lifecycle_status = null;
  else if (row.lifecycle_status_kind !== null) {
    out.lifecycle_status = row.lifecycle_status;
  }
  if (row.revision_kind === 'number' || row.revision_kind === 'raw') {
    out.revision = Number(row.revision);
  } else if (row.revision_kind === 'string' && row.revision_text !== null) {
    out.revision = row.revision_text;
  }
  if (row.retired_at_kind === 'null') out.retired_at = null;
  else if (row.retired_at_kind === 'date' && row.retired_at !== null) {
    out.retired_at = new Date(row.retired_at);
  }
  if (row.purge_after_kind === 'null') out.purge_after = null;
  else if (row.purge_after_kind === 'date' && row.purge_after !== null) {
    out.purge_after = new Date(row.purge_after);
  } else if (row.purge_after_kind === 'text' && row.purge_after_text !== null) {
    out.purge_after = row.purge_after_text;
  }
  if (row.image_text !== null)
    out.image = JSON.parse(row.image_text) as unknown;
  const imageAsset = reviveAsset(row.image_asset);
  if (imageAsset !== null) out.image_asset = imageAsset;
  if (row.banner_text !== null) {
    out.banner = JSON.parse(row.banner_text) as unknown;
  }
  const bannerAsset = reviveAsset(row.banner_asset);
  if (bannerAsset !== null) out.banner_asset = bannerAsset;
  if (row.sort_order_kind === 'null') out.sort_order = null;
  else if (row.sort_order_kind === 'number' && row.sort_order !== null) {
    out.sort_order = Number(row.sort_order);
  }
  if (
    row.extra !== null &&
    typeof row.extra === 'object' &&
    !Array.isArray(row.extra)
  ) {
    for (const [k, v] of Object.entries(row.extra as Record<string, unknown>)) {
      out[k] = v;
    }
  }
  if (row.created_at !== null) out.createdAt = new Date(row.created_at);
  if (row.updated_at !== null) out.updatedAt = new Date(row.updated_at);
  return out;
}

async function insertSeedRow(
  pool: Pool,
  schema: string,
  row: Row,
): Promise<void> {
  const id =
    row._id instanceof Types.ObjectId
      ? row._id.toHexString()
      : String(row._id).toLowerCase();

  const name =
    'name' in row && row.name !== undefined
      ? (row.name as string | null)
      : null;

  let nameNormalized: string | null = null;
  let nameNormalizedKind: string | null = null;
  if ('name_normalized' in row && row.name_normalized !== undefined) {
    if (row.name_normalized === null) nameNormalizedKind = 'null';
    else {
      nameNormalized = String(row.name_normalized);
      nameNormalizedKind = 'string';
    }
  }

  let iconKey: string | null = null;
  let iconKeyKind: string | null = null;
  if (
    'icon_key' in row &&
    row.icon_key !== undefined &&
    row.icon_key !== null
  ) {
    iconKey = String(row.icon_key);
    iconKeyKind = ICON_KEYS.has(iconKey) ? 'enum' : 'raw';
  }

  let lifecycleStatus: string | null = null;
  let lifecycleStatusKind: string | null = null;
  if ('lifecycle_status' in row && row.lifecycle_status !== undefined) {
    if (row.lifecycle_status === null) lifecycleStatusKind = 'null';
    else {
      lifecycleStatus = String(row.lifecycle_status);
      lifecycleStatusKind = LIFECYCLES.has(lifecycleStatus) ? 'enum' : 'raw';
    }
  }

  let revision: number | null = null;
  let revisionText: string | null = null;
  let revisionKind: string | null = null;
  if ('revision' in row && row.revision !== undefined) {
    if (typeof row.revision === 'string') {
      revisionText = row.revision;
      revisionKind = 'string';
    } else if (typeof row.revision === 'number') {
      revision = row.revision;
      revisionKind = revision >= 1 ? 'number' : 'raw';
    }
  }

  let retiredAt: string | null = null;
  let retiredAtKind: string | null = null;
  if ('retired_at' in row && row.retired_at !== undefined) {
    if (row.retired_at === null) retiredAtKind = 'null';
    else if (row.retired_at instanceof Date) {
      retiredAt = row.retired_at.toISOString();
      retiredAtKind = 'date';
    }
  }

  let purgeAfter: string | null = null;
  let purgeAfterText: string | null = null;
  let purgeAfterKind: string | null = null;
  if ('purge_after' in row && row.purge_after !== undefined) {
    if (row.purge_after === null) purgeAfterKind = 'null';
    else if (row.purge_after instanceof Date) {
      purgeAfter = row.purge_after.toISOString();
      purgeAfterKind = 'date';
    } else {
      purgeAfterText = String(row.purge_after);
      purgeAfterKind = 'text';
    }
  }

  const image =
    'image' in row && row.image !== undefined
      ? JSON.stringify(row.image)
      : null;
  const banner =
    'banner' in row && row.banner !== undefined
      ? JSON.stringify(row.banner)
      : null;
  const imageAsset =
    'image_asset' in row && row.image_asset !== undefined
      ? JSON.stringify(row.image_asset)
      : null;
  const bannerAsset =
    'banner_asset' in row && row.banner_asset !== undefined
      ? JSON.stringify(row.banner_asset)
      : null;

  let sortOrder: number | null = null;
  let sortOrderKind: string | null = null;
  if ('sort_order' in row && row.sort_order !== undefined) {
    if (row.sort_order === null) sortOrderKind = 'null';
    else {
      sortOrder = Number(row.sort_order);
      sortOrderKind = 'number';
    }
  }

  const extraEntries = Object.entries(row).filter(
    ([key, value]) => !SCHEMA_KEYS.has(key) && value !== undefined,
  );
  const extra =
    extraEntries.length > 0
      ? JSON.stringify(Object.fromEntries(extraEntries))
      : null;

  const createdAt =
    row.createdAt instanceof Date ? row.createdAt.toISOString() : null;
  const updatedAt =
    row.updatedAt instanceof Date ? row.updatedAt.toISOString() : null;

  await pool.query(
    `INSERT INTO "${schema}".${TABLE} (
       id, name, name_normalized, name_normalized_kind,
       icon_key, icon_key_kind,
       lifecycle_status, lifecycle_status_kind,
       revision, revision_text, revision_kind,
       retired_at, retired_at_kind,
       purge_after, purge_after_text, purge_after_kind,
       image, banner, image_asset, banner_asset,
       sort_order, sort_order_kind, extra, created_at, updated_at
     ) VALUES (
       $1, $2, $3, $4,
       $5, $6,
       $7, $8,
       $9, $10, $11,
       $12::timestamptz, $13,
       $14::timestamptz, $15, $16,
       $17::jsonb, $18::jsonb, $19::jsonb, $20::jsonb,
       $21, $22, $23::jsonb, $24::timestamptz, $25::timestamptz
     )`,
    [
      id,
      name,
      nameNormalized,
      nameNormalizedKind,
      iconKey,
      iconKeyKind,
      lifecycleStatus,
      lifecycleStatusKind,
      revision,
      revisionText,
      revisionKind,
      retiredAt,
      retiredAtKind,
      purgeAfter,
      purgeAfterText,
      purgeAfterKind,
      image,
      banner,
      imageAsset,
      bannerAsset,
      sortOrder,
      sortOrderKind,
      extra,
      createdAt,
      updatedAt,
    ],
  );
}

describePostgres('PostgresAdminCategoryAdapter on PostgreSQL', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('main');
    brokenSchema = await server.createSchema('broken');
    pool = server.newPool();
    await applyMigrationFile(pool, '0024_categories.sql', schema);
    await pool.query(
      `CREATE VIEW "${brokenSchema}".${TABLE} AS
         SELECT (1 / 0)::text AS id, ''::text AS name,
                ''::text AS name_normalized, ''::text AS name_normalized_kind,
                ''::text AS icon_key, ''::text AS icon_key_kind,
                ''::text AS lifecycle_status, ''::text AS lifecycle_status_kind,
                0::double precision AS revision, ''::text AS revision_text, ''::text AS revision_kind,
                now() AS retired_at, ''::text AS retired_at_kind,
                now() AS purge_after, ''::text AS purge_after_text, ''::text AS purge_after_kind,
                'null'::jsonb AS image, 'null'::jsonb AS banner,
                NULL::jsonb AS image_asset, NULL::jsonb AS banner_asset,
                0::double precision AS sort_order, ''::text AS sort_order_kind,
                NULL::jsonb AS extra, now() AS created_at, now() AS updated_at`,
    );
  });

  afterAll(async () => {
    await server?.stop();
  });

  describeAdminCategoryPortContract('PostgreSQL', () => ({
    port: () => new PostgresAdminCategoryAdapter(pool, schema),
    transactions: () => new DirectPgTransactionAdapter(pool),
    reset: async () => {
      await pool.query(`TRUNCATE "${schema}".${TABLE}`);
    },
    store: async (...rows) => {
      for (const row of rows) {
        await insertSeedRow(pool, schema, row);
      }
    },
    stored: async () => {
      const result = await pool.query<StoredSqlRow>(
        `SELECT id, name, name_normalized, name_normalized_kind,
                icon_key, icon_key_kind,
                lifecycle_status, lifecycle_status_kind,
                revision, revision_text, revision_kind,
                to_char(retired_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS retired_at,
                retired_at_kind,
                to_char(purge_after AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS purge_after,
                purge_after_text, purge_after_kind,
                image::text AS image_text,
                banner::text AS banner_text,
                image_asset, banner_asset,
                sort_order, sort_order_kind,
                extra,
                to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at,
                to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at
         FROM "${schema}".${TABLE}
         ORDER BY id`,
      );
      return result.rows.map(toStoredRow);
    },
    asRead: (row) => {
      const { __v: _omit, ...rest } = categoryAsRead(row);
      return rest;
    },
    brokenPort: () => new PostgresAdminCategoryAdapter(pool, brokenSchema),
    isStoreFailure: (error) => {
      const code = sqlStateOf(error);
      return code === '22012' || code === '55000';
    },
    isRefusedId: (error) =>
      error instanceof Error && error.name === 'CastError',
    omitVersion: true,
  }));

  it('refuses a schema name that is not lowercase letters, digits and _', () => {
    const connection = {} as PgConnection;
    expect(
      () => new PostgresAdminCategoryAdapter(connection, 'a"; DROP'),
    ).toThrow(/schema name/);
  });
});
