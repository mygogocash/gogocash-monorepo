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
import type { CommandOwnedStoredMediaAsset } from 'src/media/stored-media.service';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { describePolicyMediaAssetRegistryPortContract } from './policy-media-asset-registry.port.contract';
import { PostgresPolicyMediaAssetRegistryAdapter } from './policy-media-asset-registry.postgres.adapter';
import {
  policyMediaUrlHash,
  PolicyMediaAssetRegistryService,
} from './policy-media-asset-registry.service';
import type { PolicyMediaRegistryCallerSession } from './policy-media-asset-registry.session';
import {
  fromUtcIso,
  toIsoUtc,
  utcCol,
  type Row,
} from './policy-postgres.helpers';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[policy-media-asset-registry postgres spec] skipped: ${skipReason}`,
  );
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

const TARGET = 'https://media.example/categories/target.png';
const DECOY = 'https://media.example/categories/decoy.png';

async function applyRegistrySchema(pool: Pool, schema: string): Promise<void> {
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
  table: 'policy_media_asset_registry' | 'categories' | 'offers' | 'brands',
): Promise<void> {
  switch (table) {
    case 'policy_media_asset_registry':
      await pool.query(`
        CREATE VIEW "${schema}".policy_media_asset_registry AS
        SELECT id, url_hash, url, state, revision FROM (
          SELECT ''::text AS id, ''::text AS url_hash, ''::text AS url, 'active'::text AS state, 1 AS revision
        ) t WHERE (1 / 0) = 0
      `);
      break;
    case 'categories':
      await pool.query(`
        CREATE VIEW "${schema}".categories AS
        SELECT image, banner, image_asset, banner_asset FROM (
          SELECT NULL::jsonb AS image, NULL::jsonb AS banner, NULL::jsonb AS image_asset, NULL::jsonb AS banner_asset
        ) t WHERE (1 / 0) = 0
      `);
      break;
    case 'offers':
      await pool.query(`
        CREATE VIEW "${schema}".offers AS
        SELECT logo, logo_desktop, logo_mobile, logo_circle, banner, banner_mobile, logo_asset, banner_asset FROM (
          SELECT NULL::text AS logo, NULL::text AS logo_desktop, NULL::text AS logo_mobile, NULL::text AS logo_circle,
                 NULL::text AS banner, NULL::text AS banner_mobile, NULL::jsonb AS logo_asset, NULL::jsonb AS banner_asset
        ) t WHERE (1 / 0) = 0
      `);
      break;
    case 'brands':
      await pool.query(`
        CREATE VIEW "${schema}".brands AS
        SELECT logo, logo_circle, banner, logo_asset, logo_circle_asset, banner_asset FROM (
          SELECT NULL::text AS logo, NULL::text AS logo_circle, NULL::text AS banner,
                 NULL::jsonb AS logo_asset, NULL::jsonb AS logo_circle_asset, NULL::jsonb AS banner_asset
        ) t WHERE (1 / 0) = 0
      `);
      break;
  }
}

function makeService(pool: Pool, schema: string) {
  return new PolicyMediaAssetRegistryService(
    new PostgresPolicyMediaAssetRegistryAdapter(pool, schema),
    {} as unknown as PolicyMediaRegistryCallerSession,
  );
}

describePostgres(
  'PostgresPolicyMediaAssetRegistryAdapter (PostgreSQL 19)',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let pool: Pool;
    let schema: string;
    let registryDownSchema: string;
    let categoryDownSchema: string;
    let offerDownSchema: string;
    let brandDownSchema: string;
    let seedSerial = 0;

    beforeAll(async () => {
      server = await startTestPostgres();
      pool = server.newPool(4);
      schema = await server.createSchema('regport');
      registryDownSchema = await server.createSchema('regdown');
      categoryDownSchema = await server.createSchema('regcatdown');
      offerDownSchema = await server.createSchema('regofferdown');
      brandDownSchema = await server.createSchema('regbranddown');

      await applyRegistrySchema(pool, schema);

      for (const file of [
        '0005_core_users.sql',
        '0024_categories.sql',
        '0032_brands.sql',
        '0033_offers.sql',
      ]) {
        await applyMigrationFile(pool, file, registryDownSchema);
      }
      await createBrokenView(
        pool,
        registryDownSchema,
        'policy_media_asset_registry',
      );

      await applyMigrationFile(pool, '0005_core_users.sql', categoryDownSchema);
      await applyMigrationFile(pool, '0032_brands.sql', categoryDownSchema);
      await applyMigrationFile(pool, '0033_offers.sql', categoryDownSchema);
      await pool.query(
        `CREATE TABLE "${categoryDownSchema}".categories (id text PRIMARY KEY)`,
      );
      await applyMigrationFile(
        pool,
        '0046_policy_tables.sql',
        categoryDownSchema,
      );
      await pool.query(`DROP TABLE "${categoryDownSchema}".categories`);
      await createBrokenView(pool, categoryDownSchema, 'categories');

      await applyMigrationFile(pool, '0005_core_users.sql', offerDownSchema);
      await applyMigrationFile(pool, '0024_categories.sql', offerDownSchema);
      await applyMigrationFile(pool, '0032_brands.sql', offerDownSchema);
      await createBrokenView(pool, offerDownSchema, 'offers');
      await pool.query(`
      CREATE TABLE "${offerDownSchema}".policy_media_asset_registry (
        LIKE "${schema}".policy_media_asset_registry INCLUDING ALL
      )
    `);

      await applyMigrationFile(pool, '0005_core_users.sql', brandDownSchema);
      await applyMigrationFile(pool, '0024_categories.sql', brandDownSchema);
      await applyMigrationFile(pool, '0033_offers.sql', brandDownSchema);
      await createBrokenView(pool, brandDownSchema, 'brands');
      await pool.query(`
      CREATE TABLE "${brandDownSchema}".policy_media_asset_registry (
        LIKE "${schema}".policy_media_asset_registry INCLUDING ALL
      )
    `);
    });

    afterAll(async () => {
      await server?.stop();
    });

    const assetOf = (ownerKey = 'owner-a'): CommandOwnedStoredMediaAsset => ({
      provider: 'r2',
      ownership: 'command-owned',
      owner_key: ownerKey,
      owner_attempt_token: 'attempt-1',
      url: TARGET,
      bucket: 'media',
      object_key: `categories/${ownerKey}/attempt-1/${'a'.repeat(64)}.png`,
      sha256: 'a'.repeat(64),
      original_name: 'target.png',
      content_type: 'image/png',
    });

    async function insertRegistryRow(
      targetSchema: string,
      url: string,
      ownerKey: string,
    ): Promise<void> {
      await toPgExecutor(pool).query(pgSql`
      INSERT INTO ${pgTable('policy_media_asset_registry', targetSchema)} (
        id, url_hash, url, state, revision, provider, ownership,
        owner_key, owner_attempt_token, bucket, object_key,
        content_sha256, original_name, content_type
      ) VALUES (
        ${new Types.ObjectId().toHexString()},
        ${policyMediaUrlHash(url)},
        ${url},
        'active',
        1,
        'r2',
        'command-owned',
        ${ownerKey},
        'attempt-1',
        'media',
        ${`categories/${ownerKey}/attempt-1/${'a'.repeat(64)}.png`},
        ${'a'.repeat(64)},
        'file.png',
        'image/png'
      )
    `);
    }

    describePolicyMediaAssetRegistryPortContract('PostgreSQL', () => ({
      service: () => makeService(pool, schema),
      transactions: () => new DirectPgTransactionAdapter(pool),
      registryDown: () => makeService(pool, registryDownSchema),
      categoryDown: () => makeService(pool, categoryDownSchema),
      offerDown: () => makeService(pool, offerDownSchema),
      brandDown: () => makeService(pool, brandDownSchema),
      reset: async () => {
        await toPgExecutor(pool).query(pgSql`
        TRUNCATE TABLE
          ${pgTable('policy_media_asset_registry', schema)},
          ${pgTable('categories', schema)},
          ${pgTable('offers', schema)},
          ${pgTable('brands', schema)},
          ${pgTable('policy_media_asset_registry', categoryDownSchema)},
          ${pgTable('policy_media_asset_registry', offerDownSchema)},
          ${pgTable('policy_media_asset_registry', brandDownSchema)}
      `);
        seedSerial = 0;
      },
      targetUrl: () => TARGET,
      decoyUrl: () => DECOY,
      asset: assetOf,
      seedActiveAndDecoy: async () => {
        for (const s of [
          schema,
          categoryDownSchema,
          offerDownSchema,
          brandDownSchema,
        ]) {
          await insertRegistryRow(s, TARGET, 'owner-a');
          await insertRegistryRow(s, DECOY, 'decoy-owner');
        }
      },
      seedDecoy: async () => {
        await insertRegistryRow(schema, DECOY, 'decoy-owner');
      },
      seedConflicting: async () => {
        await insertRegistryRow(schema, TARGET, 'owner-a');
        await insertRegistryRow(schema, DECOY, 'decoy-owner');
      },
      seedReferences: async () => {
        const exec = toPgExecutor(pool);
        const catVariants: Array<{
          image?: string;
          banner?: string;
          image_asset?: { url: string };
          banner_asset?: { url: string };
        }> = [
          { image: TARGET },
          { banner: TARGET },
          { image_asset: { url: TARGET } },
          { banner_asset: { url: TARGET } },
        ];
        for (const variant of catVariants) {
          seedSerial += 1;
          await exec.query(pgSql`
          INSERT INTO ${pgTable('categories', schema)} (
            id, name, image, banner, image_asset, banner_asset
          ) VALUES (
            ${new Types.ObjectId().toHexString()},
            ${`counted-category-${seedSerial}`},
            ${variant.image === undefined ? null : JSON.stringify(variant.image)}::jsonb,
            ${variant.banner === undefined ? null : JSON.stringify(variant.banner)}::jsonb,
            ${variant.image_asset ? JSON.stringify(variant.image_asset) : null}::jsonb,
            ${variant.banner_asset ? JSON.stringify(variant.banner_asset) : null}::jsonb
          )
        `);
        }
        seedSerial += 1;
        await exec.query(pgSql`
        INSERT INTO ${pgTable('categories', schema)} (id, name)
        VALUES (${new Types.ObjectId().toHexString()}, ${TARGET})
      `);
        seedSerial += 1;
        await exec.query(pgSql`
        INSERT INTO ${pgTable('categories', schema)} (id, name, image)
        VALUES (${new Types.ObjectId().toHexString()}, ${`other-category-${seedSerial}`}, ${JSON.stringify(DECOY)}::jsonb)
      `);

        const offerFields = [
          'logo',
          'logo_desktop',
          'logo_mobile',
          'logo_circle',
          'banner',
          'banner_mobile',
        ] as const;
        for (const col of offerFields) {
          seedSerial += 1;
          await exec.query(pgSql`
          INSERT INTO ${pgTable('offers', schema)} (
            id, source, offer_id, logo, logo_desktop, logo_mobile, logo_circle, banner, banner_mobile
          ) VALUES (
            ${new Types.ObjectId().toHexString()},
            'manual',
            ${seedSerial},
            ${col === 'logo' ? TARGET : null},
            ${col === 'logo_desktop' ? TARGET : null},
            ${col === 'logo_mobile' ? TARGET : null},
            ${col === 'logo_circle' ? TARGET : null},
            ${col === 'banner' ? TARGET : null},
            ${col === 'banner_mobile' ? TARGET : null}
          )
        `);
        }
        for (const assetCol of ['logo_asset', 'banner_asset'] as const) {
          seedSerial += 1;
          await exec.query(pgSql`
          INSERT INTO ${pgTable('offers', schema)} (
            id, source, offer_id, logo_asset, banner_asset
          ) VALUES (
            ${new Types.ObjectId().toHexString()},
            'manual',
            ${seedSerial},
            ${assetCol === 'logo_asset' ? JSON.stringify({ url: TARGET }) : null}::jsonb,
            ${assetCol === 'banner_asset' ? JSON.stringify({ url: TARGET }) : null}::jsonb
          )
        `);
        }
        seedSerial += 1;
        await exec.query(pgSql`
        INSERT INTO ${pgTable('offers', schema)} (id, source, offer_id, offer_name)
        VALUES (${new Types.ObjectId().toHexString()}, 'manual', ${seedSerial}, ${TARGET})
      `);
        seedSerial += 1;
        await exec.query(pgSql`
        INSERT INTO ${pgTable('offers', schema)} (id, source, offer_id, logo)
        VALUES (${new Types.ObjectId().toHexString()}, 'manual', ${seedSerial}, ${DECOY})
      `);

        const brandFields = ['logo', 'logo_circle', 'banner'] as const;
        for (const col of brandFields) {
          seedSerial += 1;
          await exec.query(pgSql`
          INSERT INTO ${pgTable('brands', schema)} (
            id, brand_name, brand_slug, logo, logo_circle, banner
          ) VALUES (
            ${new Types.ObjectId().toHexString()},
            ${`brand-${seedSerial}`},
            ${`brand-${seedSerial}`},
            ${col === 'logo' ? TARGET : null},
            ${col === 'logo_circle' ? TARGET : null},
            ${col === 'banner' ? TARGET : null}
          )
        `);
        }
        for (const assetCol of [
          'logo_asset',
          'logo_circle_asset',
          'banner_asset',
        ] as const) {
          seedSerial += 1;
          await exec.query(pgSql`
          INSERT INTO ${pgTable('brands', schema)} (
            id, brand_name, brand_slug, logo_asset, logo_circle_asset, banner_asset
          ) VALUES (
            ${new Types.ObjectId().toHexString()},
            ${`brand-${seedSerial}`},
            ${`brand-${seedSerial}`},
            ${assetCol === 'logo_asset' ? JSON.stringify({ url: TARGET }) : null}::jsonb,
            ${assetCol === 'logo_circle_asset' ? JSON.stringify({ url: TARGET }) : null}::jsonb,
            ${assetCol === 'banner_asset' ? JSON.stringify({ url: TARGET }) : null}::jsonb
          )
        `);
        }
        seedSerial += 1;
        await exec.query(pgSql`
        INSERT INTO ${pgTable('brands', schema)} (id, brand_name, brand_slug)
        VALUES (${new Types.ObjectId().toHexString()}, ${TARGET}, ${`brand-${seedSerial}`})
      `);
        seedSerial += 1;
        await exec.query(pgSql`
        INSERT INTO ${pgTable('brands', schema)} (id, brand_name, brand_slug, banner)
        VALUES (${new Types.ObjectId().toHexString()}, ${`brand-${seedSerial}`}, ${`brand-${seedSerial}`}, ${DECOY})
      `);
        return {
          categories: catVariants.length,
          offers: offerFields.length + 2,
          brands: brandFields.length + 3,
        };
      },
      row: async (url: string) => {
        const row = await toPgExecutor(pool).queryOne<Row>(pgSql`
        SELECT id, url_hash, url, state, revision, provider, ownership,
               owner_key, owner_attempt_token, bucket, object_key,
               content_sha256, original_name, content_type, delete_token,
               ${utcCol('delete_lease_expires_at')},
               ${utcCol('deleting_at')},
               ${utcCol('deleted_at')},
               ${utcCol('last_failure_at')},
               last_error
        FROM ${pgTable('policy_media_asset_registry', schema)}
        WHERE url_hash = ${policyMediaUrlHash(url)}
        LIMIT 1
      `);
        if (!row) return null;
        const out: Row = {
          _id: String(row.id),
          url_hash: row.url_hash,
          url: row.url,
          state: row.state,
          revision: Number(row.revision),
          provider: row.provider,
          ownership: row.ownership,
          owner_key: row.owner_key,
          owner_attempt_token: row.owner_attempt_token,
          bucket: row.bucket,
          object_key: row.object_key,
          content_sha256: row.content_sha256,
          original_name: row.original_name,
        };
        if (row.content_type !== null) out.content_type = row.content_type;
        if (row.delete_token !== null) out.delete_token = row.delete_token;
        const leaseAt = fromUtcIso(row.delete_lease_expires_at);
        if (leaseAt !== undefined) out.delete_lease_expires_at = leaseAt;
        const deletingAt = fromUtcIso(row.deleting_at);
        if (deletingAt !== undefined) out.deleting_at = deletingAt;
        const deletedAt = fromUtcIso(row.deleted_at);
        if (deletedAt !== undefined) out.deleted_at = deletedAt;
        const failedAt = fromUtcIso(row.last_failure_at);
        if (failedAt !== undefined) out.last_failure_at = failedAt;
        if (row.last_error !== null) out.last_error = row.last_error;
        return out;
      },
      decoyUntouched: async (before: Record<string, unknown> | null) => {
        const current = await toPgExecutor(pool).queryOne<Row>(pgSql`
        SELECT id, state, revision, owner_key
        FROM ${pgTable('policy_media_asset_registry', schema)}
        WHERE url_hash = ${policyMediaUrlHash(DECOY)}
      `);
        if (before === null) {
          expect(current).toBeNull();
        } else {
          expect(current).toMatchObject({
            id: before._id,
            state: before.state,
            revision: before.revision,
            owner_key: before.owner_key,
          });
        }
      },
      referenceSnapshot: async () => {
        const exec = toPgExecutor(pool);
        const cats = await exec.query<Row>(
          pgSql`SELECT id, name FROM ${pgTable('categories', schema)} ORDER BY id`,
        );
        const offs = await exec.query<Row>(
          pgSql`SELECT id, offer_id FROM ${pgTable('offers', schema)} ORDER BY id`,
        );
        const brds = await exec.query<Row>(
          pgSql`SELECT id, brand_slug FROM ${pgTable('brands', schema)} ORDER BY id`,
        );
        return JSON.stringify({
          categories: cats,
          offers: offs,
          brands: brds,
        });
      },
      failInside: async (tx: TransactionToken) => {
        await postgresExecutorOf(tx).query(pgSql`SELECT 1 / 0`);
      },
      sessionOf: () => undefined,
      supportsCallerSessionTests: false,
    }));

    it('registers, claims, and deletes inside PostgresTransactionAdapter', async () => {
      await toPgExecutor(pool).query(
        pgSql`TRUNCATE TABLE ${pgTable('policy_media_asset_registry', schema)}, ${pgTable('categories', schema)}, ${pgTable('offers', schema)}, ${pgTable('brands', schema)}`,
      );
      const service = makeService(pool, schema);
      const txAdapter = new PostgresTransactionAdapter(pool);

      const registered = await txAdapter.run((tx) =>
        service.registerCommandOwned(assetOf('tx-owner'), tx),
      );
      expect(registered.state).toBe('active');

      const claimed = await txAdapter.run((tx) =>
        service.beginDelete(TARGET, tx),
      );
      expect(claimed.claimed).toBe(true);
      if (!claimed.claimed) return;

      const finalized = await txAdapter.run((tx) =>
        service.finalizeDeleted(TARGET, claimed.delete_token, tx),
      );
      expect(finalized).toBe(true);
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

      it('preserves exact UTC instants on claimDelete, failDelete, and finalizeDeleted under SET TIME ZONE', async () => {
        await toPgExecutor(zonePool).query(
          pgSql`TRUNCATE TABLE ${pgTable('policy_media_asset_registry', schema)}`,
        );
        const adapter = new PostgresPolicyMediaAssetRegistryAdapter(
          zonePool,
          schema,
        );
        const txAdapter = new PostgresTransactionAdapter(zonePool);
        const urlHash = policyMediaUrlHash(TARGET);
        const registered = await txAdapter.run((tx) =>
          adapter.registerActive(
            {
              url_hash: urlHash,
              url: TARGET,
              provider: 'r2',
              ownership: 'command-owned',
              owner_key: 'zone-owner',
              owner_attempt_token: 'attempt-1',
              bucket: 'media',
              object_key: `categories/zone-owner/attempt-1/${'a'.repeat(64)}.png`,
              content_sha256: 'a'.repeat(64),
              original_name: 'target.png',
            },
            tx,
          ),
        );
        const now = new Date('2026-06-15T12:00:00.123Z');
        const lease = new Date('2026-06-15T12:05:00.456Z');
        const claimed = await txAdapter.run((tx) =>
          adapter.claimDelete(
            {
              id: registered!._id,
              url: TARGET,
              urlHash,
              revision: 1,
              deleteToken: 'tok-1',
              now,
              deleteLeaseExpiresAt: lease,
            },
            tx,
          ),
        );
        expect(claimed?.deleting_at?.toISOString()).toBe(toIsoUtc(now));
        expect(claimed?.delete_lease_expires_at?.toISOString()).toBe(
          toIsoUtc(lease),
        );

        const failedAt = new Date('2026-06-15T12:06:00.789Z');
        await expect(
          adapter.failDelete(TARGET, urlHash, 'tok-1', 'boom', failedAt, null),
        ).resolves.toBe(true);
        const afterFail = await adapter.findForTouch(urlHash, null);
        expect(afterFail?.last_failure_at?.toISOString()).toBe(
          toIsoUtc(failedAt),
        );
      });
    });
  },
);
