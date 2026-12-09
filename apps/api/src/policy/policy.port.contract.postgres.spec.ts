import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyMigrationFile } from 'src/data-access/postgres/apply-migration';
import {
  DirectPgTransactionAdapter,
  pgSql,
  pgTable,
  toPgExecutor,
} from 'src/data-access/postgres/pg-sql';
import {
  postgresExecutorOf,
  PostgresTransactionAdapter,
} from 'src/data-access/postgres/transaction.postgres.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { describePolicyPortContract } from './policy.port.contract';
import { PostgresPolicyAdapter } from './policy.postgres.adapter';
import {
  CATEGORY_SELECT,
  decodeCategoryRow,
  decodePolicyRow,
  encodeIconKey,
  encodeLifecycleStatus,
  encodeNameNormalized,
  encodePurgeAfter,
  encodeRetiredAt,
  encodeRevision,
  jsonParam,
  POLICY_SELECT,
  toIdHex,
  toIsoUtc,
  type Row,
} from './policy-postgres.helpers';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[policy postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

const TEMPLATE_INDEX = 'policy_terms_template_id_contract_uq';

async function applyPolicySchema(pool: Pool, schema: string): Promise<void> {
  for (const file of [
    '0005_core_users.sql',
    '0024_categories.sql',
    '0032_brands.sql',
    '0033_offers.sql',
    '0046_policy_tables.sql',
  ]) {
    await applyMigrationFile(pool, file, schema);
  }
}

async function createBrokenView(
  pool: Pool,
  schema: string,
  table: 'categories' | 'policies',
): Promise<void> {
  await pool.query(
    table === 'categories'
      ? `CREATE VIEW "${schema}".categories AS
         SELECT id, name FROM (SELECT ''::text AS id, ''::text AS name) t WHERE (1 / 0) = 0`
      : `CREATE VIEW "${schema}".policies AS
         SELECT id, category_id, banner, terms, created_at, updated_at
         FROM (SELECT ''::text AS id, ''::text AS category_id, '{}'::jsonb AS banner, '{}'::jsonb AS terms, now() AS created_at, now() AS updated_at) t
         WHERE (1 / 0) = 0`,
  );
}

async function insertCategoryRow(
  exec: ReturnType<typeof toPgExecutor>,
  schema: string,
  row: Row,
): Promise<void> {
  const id = toIdHex(row._id);
  const name = String(row.name ?? `Category ${id}`);
  const norm = encodeNameNormalized(row.name_normalized);
  const icon = encodeIconKey(row.icon_key);
  const lifecycle = encodeLifecycleStatus(row.lifecycle_status);
  const rev = encodeRevision(row.revision);
  const retired = encodeRetiredAt(row.retired_at);
  const purge = encodePurgeAfter(row.purge_after);
  await exec.query(pgSql`
    INSERT INTO ${pgTable('categories', schema)} (
      id, name, name_normalized, name_normalized_kind,
      icon_key, icon_key_kind, lifecycle_status, lifecycle_status_kind,
      revision, revision_text, revision_kind,
      retired_at, retired_at_kind,
      purge_after, purge_after_text, purge_after_kind,
      image, banner, image_asset, banner_asset,
      created_at, updated_at
    ) VALUES (
      ${id},
      ${name},
      ${norm.name_normalized},
      ${norm.name_normalized_kind},
      ${icon.icon_key},
      ${icon.icon_key_kind},
      ${lifecycle.lifecycle_status},
      ${lifecycle.lifecycle_status_kind},
      ${rev.revision},
      ${rev.revision_text},
      ${rev.revision_kind},
      ${retired.retired_at}::timestamptz,
      ${retired.retired_at_kind},
      ${purge.purge_after}::timestamptz,
      ${purge.purge_after_text},
      ${purge.purge_after_kind},
      ${row.image === undefined ? null : JSON.stringify(row.image)}::jsonb,
      ${row.banner === undefined ? null : JSON.stringify(row.banner)}::jsonb,
      ${jsonParam(row.image_asset)}::jsonb,
      ${jsonParam(row.banner_asset)}::jsonb,
      ${row.createdAt instanceof Date ? toIsoUtc(row.createdAt) : null}::timestamptz,
      ${row.updatedAt instanceof Date ? toIsoUtc(row.updatedAt) : null}::timestamptz
    )
  `);
}

async function insertPolicyRow(
  exec: ReturnType<typeof toPgExecutor>,
  schema: string,
  row: Row,
): Promise<void> {
  const id = toIdHex(row._id);
  const categoryId = toIdHex(row.category_id);
  await exec.query(pgSql`
    INSERT INTO ${pgTable('policies', schema)} (
      id, category_id, banner, terms, created_at, updated_at
    ) VALUES (
      ${id},
      ${categoryId},
      ${jsonParam(row.banner)}::jsonb,
      ${jsonParam(row.terms)}::jsonb,
      ${row.createdAt instanceof Date ? toIsoUtc(row.createdAt) : null}::timestamptz,
      ${row.updatedAt instanceof Date ? toIsoUtc(row.updatedAt) : null}::timestamptz
    )
  `);
}

describePostgres('PostgresPolicyAdapter (PostgreSQL 19)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let brokenSchema: string;
  let brokenPoliciesSchema: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    pool = server.newPool(4);
    schema = await server.createSchema('policyport');
    brokenSchema = await server.createSchema('policybroken');
    brokenPoliciesSchema = await server.createSchema('policybrokenpol');

    await applyPolicySchema(pool, schema);
    await createBrokenView(pool, brokenSchema, 'categories');
    await createBrokenView(pool, brokenSchema, 'policies');

    await applyMigrationFile(pool, '0024_categories.sql', brokenPoliciesSchema);
    await createBrokenView(pool, brokenPoliciesSchema, 'policies');
  });

  afterAll(async () => {
    await server?.stop();
  });

  describePolicyPortContract('PostgreSQL', () => ({
    port: () => new PostgresPolicyAdapter(pool, schema),
    transactions: () => new DirectPgTransactionAdapter(pool),
    brokenPort: () => new PostgresPolicyAdapter(pool, brokenSchema),
    brokenPoliciesPort: () =>
      new PostgresPolicyAdapter(pool, brokenPoliciesSchema),
    reset: async () => {
      await pool.query(`DROP INDEX IF EXISTS "${schema}"."${TEMPLATE_INDEX}"`);
      await toPgExecutor(pool).query(
        pgSql`TRUNCATE TABLE ${pgTable('policies', schema)}, ${pgTable('categories', schema)}`,
      );
      await toPgExecutor(pool).query(
        pgSql`TRUNCATE TABLE ${pgTable('categories', brokenPoliciesSchema)}`,
      );
    },
    newId: () => new Types.ObjectId(),
    idText: (id: unknown) =>
      id instanceof Types.ObjectId ? id.toHexString() : String(id),
    storeCategories: async (rows: Row[]) => {
      const exec = toPgExecutor(pool);
      for (const row of rows) {
        await insertCategoryRow(exec, schema, row);
        await insertCategoryRow(exec, brokenPoliciesSchema, row);
      }
    },
    storePolicies: async (rows: Row[]) => {
      const exec = toPgExecutor(pool);
      for (const row of rows) {
        await insertPolicyRow(exec, schema, row);
      }
    },
    storeCategoryIn: async (tx: TransactionToken, row: Row) => {
      await insertCategoryRow(postgresExecutorOf(tx), schema, row);
    },
    policyRows: async () => {
      const rows = await toPgExecutor(pool).query<Row>(
        pgSql`SELECT ${POLICY_SELECT} FROM ${pgTable('policies', schema)} ORDER BY id`,
      );
      return rows.map((row) => decodePolicyRow(row));
    },
    holdTermsTemplate: async (templateId: string) => {
      await insertPolicyRow(toPgExecutor(pool), schema, {
        _id: new Types.ObjectId(),
        category_id: new Types.ObjectId(),
        terms: {
          primary_locale: 'en',
          translations: { en: 'Template terms' },
          template_id: templateId,
        },
      });
      await pool.query(
        `CREATE UNIQUE INDEX "${TEMPLATE_INDEX}"
         ON "${schema}".policies ((terms ->> 'template_id'))
         WHERE terms ? 'template_id'`,
      );
    },
    supportsStringVsObjectId: false,
    supportsLegacyExtraFields: false,
    supportsMongooseVersionKey: false,
  }));

  it('runs writePolicy and policyExists inside PostgresTransactionAdapter', async () => {
    await toPgExecutor(pool).query(
      pgSql`TRUNCATE TABLE ${pgTable('policies', schema)}, ${pgTable('categories', schema)}`,
    );
    const adapter = new PostgresPolicyAdapter(pool, schema);
    const txAdapter = new PostgresTransactionAdapter(pool);
    const categoryId = new Types.ObjectId().toHexString();
    await insertCategoryRow(toPgExecutor(pool), schema, {
      _id: categoryId,
      name: 'Tx Category',
      lifecycle_status: 'active',
    });

    const written = await txAdapter.run(async (tx) => {
      const saved = await adapter.writePolicy(
        categoryId,
        {
          banner: { primary_locale: 'en', translations: { en: 'TX' } },
          terms: { primary_locale: 'en', translations: { en: 'Terms' } },
          insert: true,
        },
        tx,
      );
      expect(await adapter.policyExists(categoryId, tx)).toBe(true);
      return saved;
    });

    expect(written?.category_id).toBe(categoryId);
    expect(await adapter.activeCategoryExists(categoryId, null)).toBe(true);
    const fetched = await adapter.categoryPolicy(categoryId);
    const fetchedCreated = fetched?.createdAt as Date | undefined;
    const writtenCreated = written?.createdAt as Date | undefined;
    const fetchedUpdated = fetched?.updatedAt as Date | undefined;
    const writtenUpdated = written?.updatedAt as Date | undefined;
    expect(fetchedCreated?.toISOString()).toBe(writtenCreated?.toISOString());
    expect(fetchedUpdated?.toISOString()).toBe(writtenUpdated?.toISOString());
    const decoded = decodeCategoryRow(
      (
        await toPgExecutor(pool).query<Row>(
          pgSql`SELECT ${CATEGORY_SELECT} FROM ${pgTable('categories', schema)} WHERE id = ${categoryId}`,
        )
      )[0],
    );
    expect(decoded._id).toBe(categoryId);
  });

  describeZones(`non-UTC TimeZone (${ZONE})`, () => {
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
      zonePool = server.newPool(2);
    });

    afterAll(async () => {
      if (previousTz === undefined) delete process.env.TZ;
      else process.env.TZ = previousTz;
      await server
        .newPool(1)
        .query(`ALTER DATABASE ${database} RESET TimeZone`);
    });

    it('preserves exact UTC instants on writePolicy and categoryPolicy under SET TIME ZONE', async () => {
      const adapter = new PostgresPolicyAdapter(zonePool, schema);
      const txAdapter = new PostgresTransactionAdapter(zonePool);
      const categoryId = new Types.ObjectId().toHexString();
      await insertCategoryRow(toPgExecutor(zonePool), schema, {
        _id: categoryId,
        name: 'Zone Cat',
        lifecycle_status: 'active',
      });

      const saved = await txAdapter.run((tx) =>
        adapter.writePolicy(
          categoryId,
          {
            terms: { primary_locale: 'en', translations: { en: 'Zoned' } },
            insert: true,
          },
          tx,
        ),
      );
      const loaded = await adapter.categoryPolicy(categoryId);
      const active = await adapter.activeCategoryPolicies();

      expect(saved?.createdAt).toBeInstanceOf(Date);
      const savedCreated = saved?.createdAt as Date | undefined;
      const savedUpdated = saved?.updatedAt as Date | undefined;
      expect((loaded?.createdAt as Date | undefined)?.toISOString()).toBe(
        savedCreated?.toISOString(),
      );
      expect((loaded?.updatedAt as Date | undefined)?.toISOString()).toBe(
        savedUpdated?.toISOString(),
      );
      expect((active[0]?.updatedAt as Date | undefined)?.toISOString()).toBe(
        savedUpdated?.toISOString(),
      );
    });
  });
});
