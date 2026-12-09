import { Types } from 'mongoose';

import { applyMigrationFile } from 'src/data-access/postgres/apply-migration';
import { CATEGORY_ICON_KEYS } from 'src/offer/schemas/category.schema';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeCategoryOrderPortContract,
  type CategoryOrderContractHarness,
} from './category-order.port.contract';
import { PostgresCategoryOrderAdapter } from './category-order.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[category-order postgres spec] skipped: ${skipReason}`);
}

const TABLE = 'categories';
const ICON_KEYS = new Set<string>(CATEGORY_ICON_KEYS);
const LIFECYCLES = new Set<string>(['active', 'retired', 'purging']);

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
  sort_order: number | null;
  sort_order_kind: string | null;
  created_at: string | null;
  updated_at: string | null;
};

function toStoredRow(row: StoredSqlRow): Row {
  const out: Row = { _id: row.id };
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
  if (row.banner_text !== null) {
    out.banner = JSON.parse(row.banner_text) as unknown;
  }
  if (row.sort_order_kind === 'null') out.sort_order = null;
  else if (row.sort_order_kind === 'number' && row.sort_order !== null) {
    out.sort_order = Number(row.sort_order);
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

  let sortOrder: number | null = null;
  let sortOrderKind: string | null = null;
  if ('sort_order' in row && row.sort_order !== undefined) {
    if (row.sort_order === null) sortOrderKind = 'null';
    else {
      sortOrder = Number(row.sort_order);
      sortOrderKind = 'number';
    }
  }

  const createdAt =
    row.createdAt instanceof Date ? row.createdAt.toISOString() : null;
  const updatedAt =
    row.updatedAt instanceof Date ? row.updatedAt.toISOString() : null;

  await pool.query(
    `INSERT INTO "${schema}"."${TABLE}" (
      id, name, name_normalized, name_normalized_kind,
      icon_key, icon_key_kind,
      lifecycle_status, lifecycle_status_kind,
      revision, revision_text, revision_kind,
      retired_at, retired_at_kind,
      purge_after, purge_after_text, purge_after_kind,
      image, banner, sort_order, sort_order_kind,
      created_at, updated_at
    ) VALUES (
      $1, $2, $3, $4,
      $5, $6,
      $7, $8,
      $9, $10, $11,
      $12::timestamptz, $13,
      $14::timestamptz, $15, $16,
      $17::jsonb, $18::jsonb, $19::double precision, $20,
      $21::timestamptz, $22::timestamptz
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
      sortOrder,
      sortOrderKind,
      createdAt,
      updatedAt,
    ],
  );
}

const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

describePostgres('CategoryOrderPort on real PostgreSQL', () => {
  let pg: TestPostgres;
  let pool: Pool;
  let nyPool: Pool;
  let schema: string;
  let nySchema: string;
  let brokenSchema: string;

  beforeAll(async () => {
    pg = await startTestPostgres();
    pool = pg.newPool(4);
    schema = await pg.createSchema('main');
    nySchema = await pg.createSchema('ny');
    await applyMigrationFile(pool, '0024_categories.sql', schema);
    await applyMigrationFile(pool, '0024_categories.sql', nySchema);

    brokenSchema = await pg.createSchema('broken');
    await pool.query(
      `CREATE VIEW "${brokenSchema}"."${TABLE}" AS SELECT * FROM "${schema}"."${TABLE}" WHERE 1 / 0 = 0`,
    );
  }, 60_000);

  afterAll(async () => {
    await nyPool?.end();
    await pool?.end();
    await pg?.stop();
  });

  function makeHarness(
    activePool: () => Pool,
    activeSchema: () => string,
  ): CategoryOrderContractHarness {
    const adapter = () =>
      new PostgresCategoryOrderAdapter(activePool(), activeSchema());
    return {
      omitVersion: true,
      port: adapter,
      brokenPort: () =>
        new PostgresCategoryOrderAdapter(activePool(), brokenSchema),
      async reset() {
        await activePool().query(
          `DROP TRIGGER IF EXISTS refuse_position_trg ON "${activeSchema()}"."${TABLE}"`,
        );
        await activePool().query(
          `DROP FUNCTION IF EXISTS "${activeSchema()}".refuse_position_fn()`,
        );
        await activePool().query(
          `TRUNCATE TABLE "${activeSchema()}"."${TABLE}"`,
        );
      },
      async store(...rows) {
        for (const row of rows) {
          await insertSeedRow(activePool(), activeSchema(), row);
        }
      },
      async stored() {
        const res = await activePool().query<StoredSqlRow>(
          `SELECT
            id, name, name_normalized, name_normalized_kind,
            icon_key, icon_key_kind,
            lifecycle_status, lifecycle_status_kind,
            revision, revision_text, revision_kind,
            to_char(retired_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS retired_at,
            retired_at_kind,
            to_char(purge_after AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS purge_after,
            purge_after_text, purge_after_kind,
            image::text AS image_text,
            banner::text AS banner_text,
            sort_order, sort_order_kind,
            to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at,
            to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at
          FROM "${activeSchema()}"."${TABLE}"
          ORDER BY id ASC`,
        );
        return res.rows.map(toStoredRow);
      },
      async refusePosition(position: number) {
        const literal = Number(position);
        await activePool().query(`
          CREATE OR REPLACE FUNCTION "${activeSchema()}".refuse_position_fn()
          RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN
            IF NEW.sort_order = ${literal}::double precision THEN
              RAISE EXCEPTION 'refused sort_order %', NEW.sort_order;
            END IF;
            RETURN NEW;
          END;
          $$;
          CREATE TRIGGER refuse_position_trg
            BEFORE INSERT OR UPDATE ON "${activeSchema()}"."${TABLE}"
            FOR EACH ROW EXECUTE FUNCTION "${activeSchema()}".refuse_position_fn();
        `);
      },
    };
  }

  describeCategoryOrderPortContract('PostgresCategoryOrderAdapter (UTC)', () =>
    makeHarness(
      () => pool,
      () => schema,
    ),
  );

  describeZones('with America/New_York TimeZone', () => {
    beforeAll(async () => {
      await pool.query(
        `ALTER DATABASE postgres SET TimeZone = 'America/New_York'`,
      );
      nyPool = pg.newPool(4);
    });

    afterAll(async () => {
      await pool.query(`ALTER DATABASE postgres RESET TimeZone`);
    });

    describeCategoryOrderPortContract(
      'PostgresCategoryOrderAdapter (America/New_York)',
      () =>
        makeHarness(
          () => nyPool,
          () => nySchema,
        ),
    );
  });
});
