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

import {
  describePolicyAggregatePortContract,
  type PolicyAggregateCollection,
} from './policy-aggregate.port.contract';
import { PostgresPolicyAggregateAdapter } from './policy-aggregate.postgres.adapter';
import {
  CATEGORY_SELECT,
  decodeCategoryRow,
  decodeLifecycleCommandRow,
  decodePolicyRow,
  decodeSourceRow,
  encodeIconKey,
  encodeLifecycleStatus,
  encodeNameNormalized,
  encodePurgeAfter,
  encodeRetiredAt,
  encodeRevision,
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
  console.warn(`[policy-aggregate postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

async function applyAggregateSchema(pool: Pool, schema: string): Promise<void> {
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

async function createBrokenAggregateViews(
  pool: Pool,
  schema: string,
): Promise<void> {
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
    CREATE VIEW "${schema}".policies AS
    SELECT id, category_id, banner, terms, created_at, updated_at
    FROM (
      SELECT ''::text AS id, ''::text AS category_id, '{}'::jsonb AS banner,
             '{}'::jsonb AS terms, now() AS created_at, now() AS updated_at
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
}

function withObjectIds(row: Row): Row {
  const out: Row = { ...row };
  if (typeof out._id === 'string') {
    out._id = new Types.ObjectId(out._id);
  }
  if (typeof out.category_id === 'string') {
    out.category_id = new Types.ObjectId(out.category_id);
  }
  return out;
}

describePostgres('PostgresPolicyAggregateAdapter (PostgreSQL 19)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let brokenSchema: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    pool = server.newPool(4);
    schema = await server.createSchema('aggport');
    brokenSchema = await server.createSchema('aggbroken');
    await applyAggregateSchema(pool, schema);
    await createBrokenAggregateViews(pool, brokenSchema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  describePolicyAggregatePortContract('PostgreSQL', () => ({
    port: () => new PostgresPolicyAggregateAdapter(pool, schema),
    transactions: () => new DirectPgTransactionAdapter(pool),
    brokenPort: () =>
      new PostgresPolicyAggregateAdapter(
        {
          query: async () => {
            throw Object.assign(new Error('postgres connection lost'), {
              code: '08006',
            });
          },
        } as unknown as Pool,
        brokenSchema,
      ),
    reset: async () => {
      await toPgExecutor(pool).query(pgSql`
        TRUNCATE TABLE
          ${pgTable('policy_lifecycle_commands', schema)},
          ${pgTable('categories', schema)},
          ${pgTable('policies', schema)},
          ${pgTable('policy_category_sources', schema)}
      `);
    },
    newId: () => new Types.ObjectId(),
    idText: (id: unknown) =>
      id instanceof Types.ObjectId ? id.toHexString() : String(id),
    store: async (
      collection: PolicyAggregateCollection,
      rows: Row[],
      tx?: TransactionToken,
    ) => {
      const exec = tx ? postgresExecutorOf(tx) : toPgExecutor(pool);
      for (const row of rows) {
        const id = row._id
          ? toIdHex(row._id)
          : new Types.ObjectId().toHexString();
        if (collection === 'commands') {
          await exec.query(pgSql`
            INSERT INTO ${pgTable('policy_lifecycle_commands', schema)} (
              id, request_key, payload_hash, category_id, operation, status,
              attempt_token, compensation_token, compensation_claimed_at,
              lease_expires_at, attempts, upload_state, planned_asset,
              response, last_error, created_at, updated_at
            ) VALUES (
              ${id},
              ${String(row.request_key)},
              ${String(row.payload_hash)},
              ${toIdHex(row.category_id)},
              ${row.operation !== undefined ? String(row.operation) : 'aggregate-save'},
              ${String(row.status)},
              ${String(row.attempt_token)},
              ${row.compensation_token !== undefined ? String(row.compensation_token) : null},
              ${row.compensation_claimed_at instanceof Date ? toIsoUtc(row.compensation_claimed_at) : null}::timestamptz,
              ${row.lease_expires_at instanceof Date ? toIsoUtc(row.lease_expires_at) : null}::timestamptz,
              ${Number(row.attempts ?? 0)},
              ${
                row.upload_state !== undefined && row.upload_state !== null
                  ? String(row.upload_state)
                  : null
              },
              ${jsonParam(row.planned_asset)}::jsonb,
              ${jsonParam(row.response)}::jsonb,
              ${row.last_error !== undefined ? String(row.last_error) : null},
              ${row.createdAt instanceof Date ? toIsoUtc(row.createdAt) : null}::timestamptz,
              ${row.updatedAt instanceof Date ? toIsoUtc(row.updatedAt) : null}::timestamptz
            )
          `);
        } else if (collection === 'categories') {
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
              ${jsonParam(row.banner_asset)}::jsonb,
              ${row.createdAt instanceof Date ? toIsoUtc(row.createdAt) : null}::timestamptz,
              ${row.updatedAt instanceof Date ? toIsoUtc(row.updatedAt) : null}::timestamptz
            )
          `);
        } else if (collection === 'policies') {
          await exec.query(pgSql`
            INSERT INTO ${pgTable('policies', schema)} (
              id, category_id, banner, terms, created_at, updated_at
            ) VALUES (
              ${id},
              ${toIdHex(row.category_id)},
              ${jsonParam(row.banner)}::jsonb,
              ${jsonParam(row.terms)}::jsonb,
              ${row.createdAt instanceof Date ? toIsoUtc(row.createdAt) : null}::timestamptz,
              ${row.updatedAt instanceof Date ? toIsoUtc(row.updatedAt) : null}::timestamptz
            )
          `);
        } else {
          await exec.query(pgSql`
            INSERT INTO ${pgTable('policy_category_sources', schema)} (
              id, category_id, source, source_key, request_key,
              active, tombstoned, revision, retired_at, purged_at,
              created_at, updated_at
            ) VALUES (
              ${id},
              ${toIdHex(row.category_id)},
              ${String(row.source ?? 'policy-admin')},
              ${String(row.source_key)},
              ${String(row.request_key ?? 'req-1')},
              ${Boolean(row.active ?? true)},
              ${Boolean(row.tombstoned ?? false)},
              ${Number(row.revision ?? 1)},
              ${row.retired_at instanceof Date ? toIsoUtc(row.retired_at) : null}::timestamptz,
              ${row.purged_at instanceof Date ? toIsoUtc(row.purged_at) : null}::timestamptz,
              ${row.createdAt instanceof Date ? toIsoUtc(row.createdAt) : null}::timestamptz,
              ${row.updatedAt instanceof Date ? toIsoUtc(row.updatedAt) : null}::timestamptz
            )
          `);
        }
      }
    },
    rows: async (collection: PolicyAggregateCollection) => {
      const exec = toPgExecutor(pool);
      if (collection === 'commands') {
        const rows = await exec.query<Row>(pgSql`
          SELECT ${LIFECYCLE_COMMAND_SELECT}
          FROM ${pgTable('policy_lifecycle_commands', schema)}
          ORDER BY id
        `);
        return rows.map((row) => withObjectIds(decodeLifecycleCommandRow(row)));
      }
      if (collection === 'categories') {
        const rows = await exec.query<Row>(pgSql`
          SELECT ${CATEGORY_SELECT}
          FROM ${pgTable('categories', schema)}
          ORDER BY id
        `);
        return rows.map((row) => withObjectIds(decodeCategoryRow(row)));
      }
      if (collection === 'policies') {
        const rows = await exec.query<Row>(pgSql`
          SELECT ${POLICY_SELECT}
          FROM ${pgTable('policies', schema)}
          ORDER BY id
        `);
        return rows.map((row) => withObjectIds(decodePolicyRow(row)));
      }
      const rows = await exec.query<Row>(pgSql`
        SELECT ${SOURCE_SELECT}
        FROM ${pgTable('policy_category_sources', schema)}
        ORDER BY id
      `);
      return rows.map((row) => withObjectIds(decodeSourceRow(row)));
    },
    supportsStringVsObjectId: false,
    supportsLegacyExtraFields: false,
    supportsMongooseVersionKey: false,
    supportsExplicitNullVsAbsent: false,
  }));

  it('commits aggregate save inside PostgresTransactionAdapter', async () => {
    await toPgExecutor(pool).query(pgSql`
      TRUNCATE TABLE
        ${pgTable('policy_lifecycle_commands', schema)},
        ${pgTable('categories', schema)},
        ${pgTable('policies', schema)},
        ${pgTable('policy_category_sources', schema)}
    `);
    const adapter = new PostgresPolicyAggregateAdapter(pool, schema);
    const txAdapter = new PostgresTransactionAdapter(pool);
    const categoryId = new Types.ObjectId().toHexString();
    const fence = {
      request_key: 'agg-tx-key',
      payload_hash: 'a'.repeat(64),
      attempt_token: 'att-1',
    };

    await txAdapter.run((tx) =>
      adapter.createCommand(
        {
          ...fence,
          category_id: categoryId,
          status: 'processing',
          lease_expires_at: new Date('2026-11-23T04:00:00.000Z'),
          attempts: 1,
        },
        tx,
      ),
    );
    await txAdapter.run(async (tx) => {
      await adapter.createCategory(
        {
          category_id: categoryId,
          name: 'Travel TX',
          name_normalized: 'travel tx',
          icon_key: 'travel',
          banner: null,
        },
        tx,
      );
      await adapter.savePolicy(
        categoryId,
        {
          $set: {
            terms: { primary_locale: 'en', translations: { en: 'TX terms' } },
          },
        },
        tx,
      );
      await adapter.saveSource(categoryId, 'travel tx', fence.request_key, tx);
      await adapter.commitCommand(fence, null, { ok: true }, tx);
    });

    const cmd = await adapter.commandByRequestKey(fence.request_key, null);
    expect(cmd?.status).toBe('committed');
    expect((await adapter.activeCategory(categoryId))?.name).toBe('Travel TX');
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

    it('preserves exact UTC lease and audit timestamps under SET TIME ZONE', async () => {
      const adapter = new PostgresPolicyAggregateAdapter(zonePool, schema);
      const txAdapter = new PostgresTransactionAdapter(zonePool);
      const categoryId = new Types.ObjectId().toHexString();
      const lease = new Date('2026-06-15T12:00:00.123Z');
      const fence = {
        request_key: 'agg-zone-key',
        payload_hash: 'b'.repeat(64),
        attempt_token: 'att-z',
      };

      await txAdapter.run((tx) =>
        adapter.createCommand(
          {
            ...fence,
            category_id: categoryId,
            status: 'processing',
            lease_expires_at: lease,
            attempts: 1,
          },
          tx,
        ),
      );
      const loaded = await adapter.commandByRequestKey('agg-zone-key', null);
      expect(loaded?.lease_expires_at?.toISOString()).toBe(lease.toISOString());
    });
  });
});
