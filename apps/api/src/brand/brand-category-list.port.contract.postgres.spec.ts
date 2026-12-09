import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { pgSql, pgTable, toPgExecutor } from 'src/data-access/postgres/pg-sql';
import { sqlStateOf } from 'src/data-access/postgres/transaction-retry';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeBrandCategoryListPortContract,
  type BrandCategoryListContractHarness,
} from './brand-category-list.port.contract';
import { PostgresBrandCategoryListAdapter } from './brand-category-list.postgres.adapter';

const POSTGRES_QUERY_CANCELED = '57014';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[brand-category-list postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

function idAt(n: number): string {
  return n.toString(16).padStart(24, '0');
}

function mapLifecycleColumns(doc: Record<string, unknown>): {
  lifecycleStatus: string | null;
  lifecycleStatusKind: string | null;
} {
  if (!Object.prototype.hasOwnProperty.call(doc, 'lifecycle_status')) {
    return { lifecycleStatus: null, lifecycleStatusKind: null };
  }
  const raw = doc.lifecycle_status;
  if (raw === null) {
    return { lifecycleStatus: null, lifecycleStatusKind: 'null' };
  }
  if (raw === 'active' || raw === 'retired' || raw === 'purging') {
    return { lifecycleStatus: raw, lifecycleStatusKind: 'enum' };
  }
  return {
    lifecycleStatus: typeof raw === 'string' ? raw : String(raw),
    lifecycleStatusKind: 'raw',
  };
}

async function createDelayFixtureSchemas(
  pool: Pool,
  schema: string,
  brokenSchema: string,
  pastBoundSchema: string,
  withinSrcSchema: string,
  withinBoundSchema: string,
): Promise<void> {
  await pool.query(`
    CREATE VIEW "${brokenSchema}".categories AS
    SELECT id, name, lifecycle_status, lifecycle_status_kind
    FROM "${schema}".categories
    WHERE (1 / 0) = 0
  `);

  await pool.query(`
    CREATE VIEW "${pastBoundSchema}".categories AS
    WITH delay AS MATERIALIZED (
      SELECT 1 AS ok FROM (SELECT pg_sleep(6.5)) _s
    )
    SELECT c.id, c.name, c.lifecycle_status, c.lifecycle_status_kind
    FROM delay
    JOIN "${schema}".categories c ON delay.ok = 1
  `);

  await applyAllMigrations(pool, withinSrcSchema);
  for (let i = 0; i < 3; i += 1) {
    await pool.query(
      `INSERT INTO "${withinSrcSchema}".categories (id, name, lifecycle_status, lifecycle_status_kind)
       VALUES ($1, $2, 'active', 'enum')`,
      [idAt(i + 1), `Within ${i}`],
    );
  }

  await pool.query(`
    CREATE VIEW "${withinBoundSchema}".categories AS
    WITH delay AS MATERIALIZED (
      SELECT 1 AS ok FROM (SELECT pg_sleep(2.5)) _s
    )
    SELECT c.id, c.name, c.lifecycle_status, c.lifecycle_status_kind
    FROM delay
    JOIN "${withinSrcSchema}".categories c ON delay.ok = 1
  `);
}

describePostgres('PostgresBrandCategoryListAdapter on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pastBoundSchema: string;
  let withinSrcSchema: string;
  let withinBoundSchema: string;
  let pool: Pool;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('main');
    brokenSchema = await server.createSchema('broken');
    pastBoundSchema = await server.createSchema('pastbound');
    withinSrcSchema = await server.createSchema('withinsrc');
    withinBoundSchema = await server.createSchema('withinbound');
    pool = server.newPool(4);
    await applyAllMigrations(pool, schema);
    await createDelayFixtureSchemas(
      pool,
      schema,
      brokenSchema,
      pastBoundSchema,
      withinSrcSchema,
      withinBoundSchema,
    );
  });

  afterAll(async () => {
    await server?.stop();
  });

  const harness = (
    getPool: () => Pool = () => pool,
  ): BrandCategoryListContractHarness => ({
    supportsNonStringName: false,
    port: () => new PostgresBrandCategoryListAdapter(getPool(), schema),
    reset: async () => {
      await getPool().query(`TRUNCATE "${schema}".categories CASCADE`);
    },
    insertCategories: async (docs) => {
      const exec = toPgExecutor(getPool());
      const categoriesTable = pgTable('categories', schema);
      for (const doc of docs) {
        const id = String(doc._id);
        const name = typeof doc.name === 'string' ? doc.name : null;
        const { lifecycleStatus, lifecycleStatusKind } =
          mapLifecycleColumns(doc);
        await exec.execute(pgSql`
          INSERT INTO ${categoriesTable} (
            id,
            name,
            lifecycle_status,
            lifecycle_status_kind
          ) VALUES (
            ${id},
            ${name},
            ${lifecycleStatus},
            ${lifecycleStatusKind}
          )
        `);
      }
    },
    idAt,
    brokenPort: () =>
      new PostgresBrandCategoryListAdapter(getPool(), brokenSchema),
    pastBoundPort: () =>
      new PostgresBrandCategoryListAdapter(getPool(), pastBoundSchema),
    withinBoundPort: () =>
      new PostgresBrandCategoryListAdapter(getPool(), withinBoundSchema),
    isTimeLimitError: (error) => sqlStateOf(error) === POSTGRES_QUERY_CANCELED,
  });

  describeBrandCategoryListPortContract('PostgreSQL', () => harness());

  describeZones(`with database TimeZone=${ZONE}`, () => {
    let zonePool: Pool;
    let database: string;
    const previousTz = process.env.TZ;

    beforeAll(async () => {
      const current = await pool.query<{ name: string }>(
        'SELECT quote_ident(current_database()) AS name',
      );
      database = current.rows[0].name;
      await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
      process.env.TZ = ZONE;
      zonePool = server.newPool(4);
    });

    afterAll(async () => {
      if (previousTz === undefined) delete process.env.TZ;
      else process.env.TZ = previousTz;
      await server
        .newPool(1)
        .query(`ALTER DATABASE ${database} RESET TimeZone`);
    });

    describeBrandCategoryListPortContract(`PostgreSQL (${ZONE})`, () =>
      harness(() => zonePool),
    );
  });
});
