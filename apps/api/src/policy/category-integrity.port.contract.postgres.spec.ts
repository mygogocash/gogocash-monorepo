import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyMigrationFile } from 'src/data-access/postgres/apply-migration';
import {
  DirectPgTransactionAdapter,
  pgSql,
  pgTable,
  toPgExecutor,
} from 'src/data-access/postgres/pg-sql';
import { PostgresTransactionAdapter } from 'src/data-access/postgres/transaction.postgres.adapter';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { describeCategoryIntegrityPortContract } from './category-integrity.port.contract';
import { PostgresCategoryIntegrityAdapter } from './category-integrity.postgres.adapter';
import { CATEGORY_INTEGRITY_STATE_KEY } from './policy-integrity-fence.service';
import {
  CATEGORY_SELECT,
  decodeCategoryRow,
  decodeJsonValue,
  decodeLifecycleCommandRow,
  decodePolicyRow,
  decodeSourceRow,
  encodeIconKey,
  encodeLifecycleStatus,
  encodeNameNormalized,
  encodePurgeAfter,
  encodeRetiredAt,
  encodeRevision,
  fromUtcIso,
  jsonParam,
  LIFECYCLE_COMMAND_SELECT,
  POLICY_SELECT,
  SOURCE_SELECT,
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
  console.warn(`[category-integrity postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

const BOOKKEEPING = ['createdAt', 'updatedAt', '__v'] as const;

function stripBookkeeping(row: Row): Row {
  const out: Row = { ...row };
  for (const key of BOOKKEEPING) delete out[key];
  return out;
}

async function applyIntegritySchema(pool: Pool, schema: string): Promise<void> {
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

async function createBrokenIntegrityViews(
  pool: Pool,
  schema: string,
): Promise<void> {
  await pool.query(`
    CREATE VIEW "${schema}".policy_integrity_states AS
    SELECT id, key, migration_version, status, applied_at, migration_attempt_token,
           migration_lease_expires_at, counts, quarantine, last_error,
           write_epoch, created_at, updated_at
    FROM (
      SELECT ''::text AS id, ''::text AS key, 1 AS migration_version,
             'ready'::text AS status, NULL::timestamptz AS applied_at,
             NULL::text AS migration_attempt_token,
             NULL::timestamptz AS migration_lease_expires_at,
             NULL::jsonb AS counts, NULL::jsonb AS quarantine,
             NULL::text AS last_error, 0 AS write_epoch,
             NULL::timestamptz AS created_at, NULL::timestamptz AS updated_at
    ) t WHERE (1 / 0) = 0
  `);
  await pool.query(`
    CREATE VIEW "${schema}".categories AS
    SELECT id, name, name_normalized, name_normalized_kind,
           icon_key, icon_key_kind, lifecycle_status, lifecycle_status_kind,
           revision, revision_text, revision_kind, retired_at, retired_at_kind,
           purge_after, purge_after_text, purge_after_kind, image, banner,
           image_asset, banner_asset, sort_order, sort_order_kind, extra,
           created_at, updated_at
    FROM (
      SELECT ''::text AS id, ''::text AS name, NULL::text AS name_normalized,
             NULL::text AS name_normalized_kind, NULL::text AS icon_key,
             NULL::text AS icon_key_kind, NULL::text AS lifecycle_status,
             NULL::text AS lifecycle_status_kind, NULL::integer AS revision,
             NULL::text AS revision_text, NULL::text AS revision_kind,
             NULL::timestamptz AS retired_at, NULL::text AS retired_at_kind,
             NULL::timestamptz AS purge_after, NULL::text AS purge_after_text,
             NULL::text AS purge_after_kind, NULL::jsonb AS image,
             NULL::jsonb AS banner, NULL::jsonb AS image_asset,
             NULL::jsonb AS banner_asset, NULL::integer AS sort_order,
             NULL::text AS sort_order_kind, NULL::jsonb AS extra,
             NULL::timestamptz AS created_at, NULL::timestamptz AS updated_at
    ) t WHERE (1 / 0) = 0
  `);
  await pool.query(`
    CREATE VIEW "${schema}".offers AS
    SELECT id, policy_category_id, categories_normalized
    FROM (
      SELECT ''::text AS id, NULL::text AS policy_category_id,
             NULL::text AS categories_normalized
    ) t WHERE (1 / 0) = 0
  `);
  await pool.query(`
    CREATE VIEW "${schema}".policy_category_sources AS
    SELECT id, category_id, source, source_key, request_key, active,
           tombstoned, revision, retired_at, purged_at, created_at, updated_at
    FROM (
      SELECT ''::text AS id, ''::text AS category_id, 'policy-admin'::text AS source,
             ''::text AS source_key, ''::text AS request_key, true AS active,
             false AS tombstoned, 1 AS revision, NULL::timestamptz AS retired_at,
             NULL::timestamptz AS purged_at, NULL::timestamptz AS created_at,
             NULL::timestamptz AS updated_at
    ) t WHERE (1 / 0) = 0
  `);
  await pool.query(`
    CREATE VIEW "${schema}".policies AS
    SELECT id, category_id, banner, terms, created_at, updated_at
    FROM (
      SELECT ''::text AS id, ''::text AS category_id, '{}'::jsonb AS banner,
             '{}'::jsonb AS terms, now() AS created_at, now() AS updated_at
    ) t WHERE (1 / 0) = 0
  `);
  await pool.query(`
    CREATE VIEW "${schema}".policy_lifecycle_commands AS
    SELECT id, request_key, payload_hash, category_id, operation, status,
           attempt_token, compensation_token, compensation_claimed_at,
           lease_expires_at, attempts, upload_state, planned_asset,
           response, last_error, created_at, updated_at
    FROM (
      SELECT ''::text AS id, ''::text AS request_key, ''::text AS payload_hash,
             ''::text AS category_id, NULL::text AS operation, 'processing'::text AS status,
             ''::text AS attempt_token, NULL::text AS compensation_token,
             NULL::timestamptz AS compensation_claimed_at, NULL::timestamptz AS lease_expires_at,
             0 AS attempts, NULL::text AS upload_state, NULL::jsonb AS planned_asset,
             NULL::jsonb AS response, NULL::text AS last_error,
             NULL::timestamptz AS created_at, NULL::timestamptz AS updated_at
    ) t WHERE (1 / 0) = 0
  `);
}

describePostgres('PostgresCategoryIntegrityAdapter (PostgreSQL 19)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let brokenSchema: string;
  let offerSerial = 0;

  beforeAll(async () => {
    server = await startTestPostgres();
    pool = server.newPool(4);
    schema = await server.createSchema('catintegrity');
    brokenSchema = await server.createSchema('catintbroken');
    await applyIntegritySchema(pool, schema);
    await createBrokenIntegrityViews(pool, brokenSchema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  describeCategoryIntegrityPortContract('PostgreSQL', () => ({
    port: () => new PostgresCategoryIntegrityAdapter(pool, schema),
    transactions: () => new DirectPgTransactionAdapter(pool),
    brokenPort: () => new PostgresCategoryIntegrityAdapter(pool, brokenSchema),
    reset: async () => {
      await toPgExecutor(pool).query(pgSql`
        TRUNCATE TABLE
          ${pgTable('policy_integrity_states', schema)},
          ${pgTable('categories', schema)},
          ${pgTable('offers', schema)},
          ${pgTable('policy_category_sources', schema)},
          ${pgTable('policies', schema)},
          ${pgTable('policy_lifecycle_commands', schema)}
      `);
      offerSerial = 0;
    },
    newId: () => new Types.ObjectId().toHexString(),
    sameId: (left: unknown, right: unknown) => toIdHex(left) === toIdHex(right),
    idText: (id: unknown) =>
      id instanceof Types.ObjectId ? id.toHexString() : String(id),
    storeLatches: async (rows: Row[]) => {
      const exec = toPgExecutor(pool);
      for (const row of rows) {
        const id = row._id
          ? toIdHex(row._id)
          : new Types.ObjectId().toHexString();
        await exec.query(pgSql`
          INSERT INTO ${pgTable('policy_integrity_states', schema)} (
            id, key, migration_version, status, applied_at,
            migration_attempt_token, migration_lease_expires_at,
            counts, quarantine, last_error, write_epoch
          ) VALUES (
            ${id},
            ${String(row.key)},
            ${Number(row.migration_version ?? 2)},
            ${String(row.status)},
            ${row.applied_at instanceof Date ? toIsoUtc(row.applied_at) : null}::timestamptz,
            ${row.migration_attempt_token !== undefined ? String(row.migration_attempt_token) : null},
            ${row.migration_lease_expires_at instanceof Date ? toIsoUtc(row.migration_lease_expires_at) : null}::timestamptz,
            ${jsonParam(row.counts)}::jsonb,
            ${jsonParam(row.quarantine)}::jsonb,
            ${row.last_error !== undefined ? String(row.last_error) : null},
            ${Number(row.write_epoch ?? 0)}
          )
        `);
      }
    },
    storeCategories: async (rows: Row[]) => {
      const exec = toPgExecutor(pool);
      for (const row of rows) {
        const id = row._id
          ? toIdHex(row._id)
          : new Types.ObjectId().toHexString();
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
            image, banner, image_asset, banner_asset
          ) VALUES (
            ${id},
            ${String(row.name ?? `Category ${id}`)},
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
            ${jsonParam(row.banner_asset)}::jsonb
          )
        `);
      }
    },
    storeAliases: async (rows: Row[]) => {
      const exec = toPgExecutor(pool);
      for (const row of rows) {
        const id = row._id
          ? toIdHex(row._id)
          : new Types.ObjectId().toHexString();
        await exec.query(pgSql`
          INSERT INTO ${pgTable('policy_category_sources', schema)} (
            id, category_id, source, source_key, request_key,
            active, tombstoned, revision, retired_at, purged_at
          ) VALUES (
            ${id},
            ${toIdHex(row.category_id)},
            ${String(row.source ?? 'legacy')},
            ${String(row.source_key)},
            ${String(row.request_key ?? 'req-1')},
            ${Boolean(row.active ?? true)},
            ${Boolean(row.tombstoned ?? false)},
            ${Number(row.revision ?? 1)},
            ${row.retired_at instanceof Date ? toIsoUtc(row.retired_at) : null}::timestamptz,
            ${row.purged_at instanceof Date ? toIsoUtc(row.purged_at) : null}::timestamptz
          )
        `);
      }
    },
    storeOffers: async (rows: Row[]) => {
      const exec = toPgExecutor(pool);
      for (const row of rows) {
        offerSerial += 1;
        const id = row._id
          ? toIdHex(row._id)
          : new Types.ObjectId().toHexString();
        const catNorm = Array.isArray(row.categories_normalized)
          ? String(row.categories_normalized[0] ?? '')
          : row.categories_normalized !== undefined
            ? String(row.categories_normalized)
            : null;
        const policyCategoryId =
          typeof row.policy_category_id === 'string'
            ? row.policy_category_id
            : null;
        await exec.query(pgSql`
          INSERT INTO ${pgTable('offers', schema)} (
            id, source, offer_id, policy_category_id, categories_normalized
          ) VALUES (
            ${id},
            'manual',
            ${offerSerial},
            ${policyCategoryId},
            ${catNorm}
          )
        `);
      }
    },
    storePolicies: async (rows: Row[]) => {
      const exec = toPgExecutor(pool);
      for (const row of rows) {
        const id = row._id
          ? toIdHex(row._id)
          : new Types.ObjectId().toHexString();
        await exec.query(pgSql`
          INSERT INTO ${pgTable('policies', schema)} (
            id, category_id, banner, terms
          ) VALUES (
            ${id},
            ${toIdHex(row.category_id)},
            ${jsonParam(row.banner)}::jsonb,
            ${jsonParam(row.terms)}::jsonb
          )
        `);
      }
    },
    storeCommands: async (rows: Row[]) => {
      const exec = toPgExecutor(pool);
      for (const row of rows) {
        const id = row._id
          ? toIdHex(row._id)
          : new Types.ObjectId().toHexString();
        await exec.query(pgSql`
          INSERT INTO ${pgTable('policy_lifecycle_commands', schema)} (
            id, request_key, payload_hash, category_id, operation, status,
            attempt_token, attempts, response
          ) VALUES (
            ${id},
            ${String(row.request_key)},
            ${String(row.payload_hash)},
            ${toIdHex(row.category_id)},
            ${row.operation !== undefined ? String(row.operation) : null},
            ${String(row.status)},
            ${String(row.attempt_token)},
            ${Number(row.attempts ?? 1)},
            ${jsonParam(row.response)}::jsonb
          )
        `);
      }
    },
    categoryRows: async () => {
      const rows = await toPgExecutor(pool).query<Row>(pgSql`
        SELECT ${CATEGORY_SELECT}
        FROM ${pgTable('categories', schema)}
        ORDER BY id
      `);
      return rows.map((row) => stripBookkeeping(decodeCategoryRow(row)));
    },
    aliasRows: async () => {
      const rows = await toPgExecutor(pool).query<Row>(pgSql`
        SELECT ${SOURCE_SELECT}
        FROM ${pgTable('policy_category_sources', schema)}
        ORDER BY id
      `);
      return rows.map((row) => stripBookkeeping(decodeSourceRow(row)));
    },
    policyRows: async () => {
      const rows = await toPgExecutor(pool).query<Row>(pgSql`
        SELECT ${POLICY_SELECT}
        FROM ${pgTable('policies', schema)}
        ORDER BY id
      `);
      return rows.map((row) => stripBookkeeping(decodePolicyRow(row)));
    },
    commandRows: async () => {
      const rows = await toPgExecutor(pool).query<Row>(pgSql`
        SELECT ${LIFECYCLE_COMMAND_SELECT}
        FROM ${pgTable('policy_lifecycle_commands', schema)}
        ORDER BY id
      `);
      return rows.map((row) =>
        stripBookkeeping(decodeLifecycleCommandRow(row)),
      );
    },
    withoutBookkeeping: stripBookkeeping,
    supportsStringVsObjectId: false,
    supportsArrayCategoriesNormalized: false,
    supportsLegacyExtraFields: false,
  }));

  it('retires category and aliases atomically inside PostgresTransactionAdapter', async () => {
    await toPgExecutor(pool).query(pgSql`
      TRUNCATE TABLE
        ${pgTable('policy_integrity_states', schema)},
        ${pgTable('categories', schema)},
        ${pgTable('policy_category_sources', schema)}
    `);
    const adapter = new PostgresCategoryIntegrityAdapter(pool, schema);
    const txAdapter = new PostgresTransactionAdapter(pool);
    const categoryId = new Types.ObjectId().toHexString();
    const retiredAt = new Date('2026-10-21T05:00:00.000Z');
    const purgeAfter = new Date('2026-11-20T05:00:00.000Z');

    await txAdapter.run(async (tx) => {
      await adapter.insertCategory(
        {
          _id: categoryId,
          name: 'TX Retire',
          name_normalized: 'tx retire',
          lifecycle_status: 'active',
          revision: 1,
        },
        tx,
      );
      await adapter.reserveLegacyAlias(
        {
          category_id: categoryId,
          source_key: 'tx-retire',
          request_key: 'req-1',
        },
        tx,
      );
      const retired = await adapter.retireCategory(
        categoryId,
        1,
        { retired_at: retiredAt, purge_after: purgeAfter },
        tx,
      );
      expect(retired?.lifecycle_status).toBe('retired');
      await adapter.retireCategoryAliases(categoryId, retiredAt, tx);
    });

    await toPgExecutor(pool).query(pgSql`
      INSERT INTO ${pgTable('policy_integrity_states', schema)} (
        id, key, migration_version, status, write_epoch
      ) VALUES (
        ${new Types.ObjectId().toHexString()},
        ${CATEGORY_INTEGRITY_STATE_KEY},
        2,
        'ready',
        0
      )
    `);
    expect((await adapter.activationLatch())?.status).toBe('ready');
    const offerScalar = new Types.ObjectId().toHexString();
    await toPgExecutor(pool).query(pgSql`
      INSERT INTO ${pgTable('offers', schema)} (id, source, offer_id, categories_normalized)
      VALUES (${offerScalar}, 'manual', 999, 'tx-scalar')
    `);
    expect(await adapter.offerIdsByNormalizedCategory(['tx-scalar'])).toEqual([
      offerScalar,
    ]);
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

    it('preserves exact UTC retired_at and purge_after timestamps under SET TIME ZONE', async () => {
      const adapter = new PostgresCategoryIntegrityAdapter(zonePool, schema);
      const txAdapter = new PostgresTransactionAdapter(zonePool);
      const categoryId = new Types.ObjectId().toHexString();
      const retiredAt = new Date('2026-06-15T12:00:00.123Z');
      const purgeAfter = new Date('2026-07-15T12:00:00.456Z');

      const retired = await txAdapter.run(async (tx) => {
        await adapter.insertCategory(
          {
            _id: categoryId,
            name: 'Zone Retire',
            name_normalized: 'zone retire',
            lifecycle_status: 'active',
            revision: 1,
          },
          tx,
        );
        return adapter.retireCategory(
          categoryId,
          1,
          { retired_at: retiredAt, purge_after: purgeAfter },
          tx,
        );
      });

      expect((retired?.retired_at as Date | undefined)?.toISOString()).toBe(
        retiredAt.toISOString(),
      );
      expect((retired?.purge_after as Date | undefined)?.toISOString()).toBe(
        purgeAfter.toISOString(),
      );
    });
  });

  it('unused json decode helpers check cleanly', () => {
    expect(decodeJsonValue({ a: 1 })).toEqual({ a: 1 });
    expect(fromUtcIso(null)).toBeUndefined();
  });
});
