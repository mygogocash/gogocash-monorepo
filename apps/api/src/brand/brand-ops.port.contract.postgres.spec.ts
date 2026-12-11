import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  DirectPgTransactionAdapter,
  isPgUniqueViolation,
  pgSql,
  pgTable,
  toPgExecutor,
} from 'src/data-access/postgres/pg-sql';
import { PostgresTransactionAdapter } from 'src/data-access/postgres/transaction.postgres.adapter';
import { sqlStateOf } from 'src/data-access/postgres/transaction-retry';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { BRAND_OPS_PORT_PROVIDER } from './brand-ops.mongo.adapter';
import {
  describeBrandOpsPortContract,
  type BrandOpsContractHarness,
} from './brand-ops.port.contract';
import {
  decodeProductImportRow,
  hydrateBrandRowFromPg,
  type PgProductImportSqlRow,
  PRODUCT_IMPORT_SELECT_SQL,
} from './brand-ops.postgres.codec';
import { PostgresBrandOpsAdapter } from './brand-ops.postgres.adapter';
import {
  BRAND_FULL_SELECT_SQL,
  BRAND_OFFER_SELECT_SQL,
  decodeOfferRowForBrand,
  type PgBrandFullRow,
  type PgBrandOfferSqlRow,
} from './brand-postgres.helpers';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[brand-ops postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

const UTC_FMT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';

function idHex(value: unknown): string {
  if (value instanceof Types.ObjectId) return value.toHexString();
  if (typeof value === 'string' && /^[0-9a-fA-F]{24}$/.test(value)) {
    return value.toLowerCase();
  }
  throw new Error(`Invalid ObjectId value: ${String(value)}`);
}

function isoOrNull(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  return value instanceof Date
    ? value.toISOString()
    : new Date(String(value)).toISOString();
}

async function createBrokenBrandOpsViews(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): Promise<void> {
  for (const table of [
    'brands',
    'offers',
    'fee_rates',
    'brand_terms_versions',
    'affiliate_product_imports',
    'catalog_products',
    'brand_groupings',
  ] as const) {
    await pool.query(
      `CREATE VIEW "${brokenSchema}"."${table}" AS
       SELECT * FROM "${schema}"."${table}" WHERE (1 / 0) = 1`,
    );
  }
}

describePostgres('PostgresBrandOpsAdapter on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('brandops');
    brokenSchema = await server.createSchema('brandopsbroken');
    pool = server.newPool(6);
    await applyAllMigrations(pool, schema);
    await createBrokenBrandOpsViews(pool, schema, brokenSchema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  const makeHarness = (useNestTx = false): BrandOpsContractHarness => {
    const exec = toPgExecutor(pool);
    const brandsTable = () => pgTable('brands', schema);
    const offersTable = () => pgTable('offers', schema);
    const feeRatesTable = () => pgTable('fee_rates', schema);
    const catalogProductsTable = () => pgTable('catalog_products', schema);
    const groupingsTable = () => pgTable('brand_groupings', schema);
    const importsTable = () => pgTable('affiliate_product_imports', schema);

    return {
      port: () => new PostgresBrandOpsAdapter(pool, schema),
      portWithoutTerms: () =>
        new PostgresBrandOpsAdapter(pool, schema, { withTerms: false }),
      transactions: () =>
        useNestTx
          ? new PostgresTransactionAdapter(pool)
          : new DirectPgTransactionAdapter(pool),
      reset: async () => {
        await pool.query(
          `TRUNCATE "${schema}".brands, "${schema}".offers, "${schema}".fee_rates, "${schema}".brand_terms_versions, "${schema}".affiliate_product_imports, "${schema}".catalog_products, "${schema}".brand_groupings`,
        );
      },
      seedBrand: async (row) => {
        const id = idHex(row._id);
        const now = new Date().toISOString();
        const sw = row.switched_off as Record<string, unknown> | undefined;
        const swJson = sw
          ? JSON.stringify({
              ...sw,
              at: isoOrNull(sw.at),
              offer_ids: Array.isArray(sw.offer_ids)
                ? sw.offer_ids.map(idHex)
                : [],
            })
          : null;
        await exec.execute(pgSql`
          INSERT INTO ${brandsTable()} (
            id, brand_name, brand_slug, default_country, is_global,
            countries, categories, disabled, switched_off,
            created_at, updated_at
          ) VALUES (
            ${id},
            ${(row.brand_name as string | undefined) ?? null},
            ${(row.brand_slug as string | undefined) ?? null},
            ${(row.default_country as string | undefined) ?? null},
            ${(row.is_global as boolean | undefined) ?? false},
            ${(row.countries as string[] | undefined) ?? null}::text[],
            ${(row.categories as string[] | undefined) ?? []}::text[],
            ${(row.disabled as boolean | undefined) ?? false},
            ${swJson}::jsonb,
            ${now}::timestamptz,
            ${now}::timestamptz
          )
        `);
      },
      seedOffer: async (row) => {
        const id = idHex(row._id);
        const now = new Date().toISOString();
        const brandHex =
          row.brand_id !== undefined && row.brand_id !== null
            ? idHex(row.brand_id)
            : null;
        await exec.execute(pgSql`
          INSERT INTO ${offersTable()} (
            id, brand_id, brand_id_kind, source, offer_id, merchant_id,
            provider_external_id, partner_display_name, offer_name,
            offer_name_display, sync_mode, fee_mode, status,
            partner_availability, disabled, cashback_allowed,
            commission_store, countries, countries_iso, is_global,
            default_country, created_at, updated_at
          ) VALUES (
            ${id},
            ${brandHex},
            ${brandHex ? 'objectid' : 'absent'},
            ${(row.source as string | undefined) ?? null},
            ${row.offer_id !== undefined ? String(row.offer_id) : null},
            ${row.merchant_id !== undefined ? String(row.merchant_id) : null},
            ${(row.provider_external_id as string | undefined) ?? null},
            ${(row.partner_display_name as string | undefined) ?? null},
            ${(row.offer_name as string | undefined) ?? null},
            ${(row.offer_name_display as string | undefined) ?? null},
            ${(row.sync_mode as string | undefined) ?? null},
            ${(row.fee_mode as string | undefined) ?? null},
            ${(row.status as string | undefined) ?? null},
            ${(row.partner_availability as string | undefined) ?? null},
            ${(row.disabled as boolean | undefined) ?? false},
            ${(row.cashback_allowed as boolean | undefined) ?? true},
            ${
              row.commission_store !== undefined
                ? String(row.commission_store)
                : null
            },
            ${(row.countries as string | undefined) ?? null},
            ${
              row.countries_iso !== undefined
                ? JSON.stringify(row.countries_iso)
                : null
            }::jsonb,
            ${(row.is_global as boolean | undefined) ?? false},
            ${(row.default_country as string | undefined) ?? null},
            ${now}::timestamptz,
            ${now}::timestamptz
          )
        `);
      },
      seedFeeRate: async (row) => {
        const id = idHex(row._id);
        await exec.execute(pgSql`
          INSERT INTO ${feeRatesTable()} (
            id, system, system_stored, system_kind
          ) VALUES (
            ${id},
            ${String(row.system)},
            TRUE,
            'number'
          )
        `);
      },
      seedCatalogProduct: async (row) => {
        const id = idHex(row._id);
        const now = new Date().toISOString();
        await exec.execute(pgSql`
          INSERT INTO ${catalogProductsTable()} (
            id, title, slug, brand_id, default_sku, price_amount,
            currency, inventory_quantity, reserved_quantity,
            images, variants, tags, status, created_at, updated_at
          ) VALUES (
            ${id},
            ${String(row.title)},
            ${String(row.slug)},
            ${idHex(row.brand_id)},
            ${String(row.default_sku)},
            ${String(row.price_amount)},
            ${String(row.currency)},
            0,
            0,
            '{}'::text[],
            '[]'::jsonb,
            '{}'::text[],
            'draft',
            ${now}::timestamptz,
            ${now}::timestamptz
          )
        `);
      },
      seedGrouping: async (row) => {
        const id = idHex(row._id);
        const links = Array.isArray(row.links)
          ? row.links.map((l) => {
              const rec = l as {
                offer_id?: unknown;
                before_brand_id?: unknown;
              };
              return {
                offer_id: idHex(rec.offer_id),
                before_brand_id:
                  rec.before_brand_id === null ||
                  rec.before_brand_id === undefined
                    ? null
                    : idHex(rec.before_brand_id),
              };
            })
          : [];
        await exec.execute(pgSql`
          INSERT INTO ${groupingsTable()} (
            id, request_id, payload_hash, country, brand_id, brand_created,
            links, brand_after, status, applied_by, applied_at
          ) VALUES (
            ${id},
            ${String(row.request_id)},
            ${String(row.payload_hash)},
            ${String(row.country)},
            ${idHex(row.brand_id)},
            ${Boolean(row.brand_created)},
            ${JSON.stringify(links)}::jsonb,
            ${JSON.stringify(row.brand_after)}::jsonb,
            ${String(row.status)},
            ${JSON.stringify(row.applied_by)}::jsonb,
            ${isoOrNull(row.applied_at)}::timestamptz
          )
        `);
      },
      readBrands: async () => {
        const rows = await exec.query<PgBrandFullRow>(
          pgSql`SELECT ${BRAND_FULL_SELECT_SQL}
                FROM ${brandsTable()}
                ORDER BY id COLLATE "C" ASC`,
        );
        return rows.map((row) => hydrateBrandRowFromPg(row));
      },
      readOffers: async () => {
        const rows = await exec.query<PgBrandOfferSqlRow>(
          pgSql`SELECT ${BRAND_OFFER_SELECT_SQL}
                FROM ${offersTable()}
                ORDER BY id COLLATE "C" ASC`,
        );
        return rows.map((row) =>
          decodeOfferRowForBrand(row, { hydrate: false }),
        );
      },
      readBrandTermsVersions: async () => {
        const raw = await pool.query<{
          id: string;
          scope: string | null;
          effective_from_iso: string | null;
          before: Record<string, unknown> | null;
          after: Record<string, unknown> | null;
          actor_id: string | null;
          offer_source: string | null;
          offer_id: string | null;
        }>(
          `SELECT id,
                  scope,
                  to_char(effective_from AT TIME ZONE 'UTC', '${UTC_FMT}') AS effective_from_iso,
                  before,
                  after,
                  actor_id,
                  offer_source,
                  offer_id
           FROM "${schema}".brand_terms_versions
           ORDER BY id COLLATE "C" ASC`,
        );
        return raw.rows.map((r) => ({
          _id: new Types.ObjectId(r.id),
          scope: r.scope,
          effective_from: r.effective_from_iso
            ? new Date(r.effective_from_iso)
            : null,
          before: r.before,
          after: r.after,
          actor_id: r.actor_id,
          offer_source: r.offer_source,
          offer_id: r.offer_id !== null ? Number(r.offer_id) : null,
        }));
      },
      readProductImports: async () => {
        const rows = await exec.query<PgProductImportSqlRow>(
          pgSql`SELECT ${PRODUCT_IMPORT_SELECT_SQL}
                FROM ${importsTable()}
                ORDER BY id COLLATE "C" ASC`,
        );
        return rows.map(
          (row) =>
            decodeProductImportRow(row) as unknown as Record<string, unknown>,
        );
      },
      isDuplicateError: (err) => isPgUniqueViolation(err),
      isValidationError: (err) =>
        err instanceof Error && err.name === 'ValidationError',
    };
  };

  describeBrandOpsPortContract(
    'PostgresBrandOpsAdapter (DirectPgTransactionAdapter)',
    () => makeHarness(false),
  );

  it('supports PostgresTransactionAdapter tokens in BrandOpsPort transactional methods', async () => {
    const harness = makeHarness(true);
    await harness.reset();
    const port = harness.port();
    const brandId = new Types.ObjectId();
    await harness.seedBrand({
      _id: brandId,
      brand_name: 'NestTxBrand',
      brand_slug: 'nest-tx-brand',
      disabled: false,
    });
    const updated = await harness
      .transactions()
      .run((tx) =>
        port.updateBrandById(brandId, { brand_name: 'Committed' }, tx),
      );
    expect(updated?.brand_name).toBe('Committed');
  });

  it('propagates store errors on broken views and keeps manual fee helpers fail-safe', async () => {
    const broken = new PostgresBrandOpsAdapter(pool, brokenSchema);
    const id = new Types.ObjectId();

    await expect(broken.findBrandLeanById(id)).rejects.toMatchObject({
      code: expect.any(String),
    });
    let integrationErr: unknown;
    try {
      await broken.findIntegrationOfBrand(id, new Types.ObjectId());
    } catch (error) {
      integrationErr = error;
    }
    expect(sqlStateOf(integrationErr)).toBeDefined();

    let countErr: unknown;
    try {
      await broken.countBrandOffers(id);
    } catch (error) {
      countErr = error;
    }
    expect(sqlStateOf(countErr)).toBeDefined();

    process.env.PROGRAM_MANUAL_FEE_ENABLED = '1';
    try {
      await expect(broken.readManualFeeFlagPercent()).resolves.toBeUndefined();
      await expect(
        broken.readManualFeeFlagBeforeForIntegration(
          id,
          new Types.ObjectId(),
          30,
        ),
      ).resolves.toBeNull();
    } finally {
      delete process.env.PROGRAM_MANUAL_FEE_ENABLED;
    }
    expect(BRAND_OPS_PORT_PROVIDER).toBeDefined();
  });

  it('writes canonical brand_id_kind=objectid and clears stale brand markers on switch-off/disable/clear', async () => {
    const port = new PostgresBrandOpsAdapter(pool, schema);
    const brandId = new Types.ObjectId();
    const offerId = new Types.ObjectId();
    const now = new Date().toISOString();

    await pool.query(
      `INSERT INTO "${schema}".brands (
        id, brand_name, brand_slug, disabled, stored_null_keys, extra, created_at, updated_at
      ) VALUES (
        $1, 'MarkerBrand', 'marker-brand', false,
        ARRAY['disabled', 'updatedAt', 'updated_at'],
        '{"_pg_raw_overrides":{"disabled":"false","switched_off":null,"updatedAt":"old"}}'::jsonb,
        $2::timestamptz, $2::timestamptz
      )`,
      [brandId.toHexString(), now],
    );
    await pool.query(
      `INSERT INTO "${schema}".offers (
        id, brand_id, brand_id_kind, source, sync_mode, offer_id, disabled, created_at, updated_at
      ) VALUES (
        $1, NULL, 'absent', 'involve', 'managed', 9951, false, $2::timestamptz, $2::timestamptz
      )`,
      [offerId.toHexString(), now],
    );

    // Writing brand_id via offer patch sets canonical 'objectid' (not 'object_id').
    await pool.query(
      `UPDATE "${schema}".offers SET brand_id = $1, brand_id_kind = 'objectid' WHERE id = $2`,
      [brandId.toHexString(), offerId.toHexString()],
    );
    const updatedOffer = await port.updateManagedIntegrationSyncOutcome(
      brandId,
      offerId,
      { brand_id: brandId, partner_last_sync_state: 'succeeded' },
    );
    expect(updatedOffer).not.toBeNull();
    const offerDb = await pool.query<{ brand_id_kind: string | null }>(
      `SELECT brand_id_kind FROM "${schema}".offers WHERE id = $1`,
      [offerId.toHexString()],
    );
    expect(offerDb.rows[0].brand_id_kind).toBe('objectid');

    const switchAt = new Date('2026-12-08T01:00:00.000Z');
    const claimed = await port.claimBrandSwitchOff(brandId, {
      reason: 'marker check',
      by_id: 'a1',
      by: 'Admin',
      at: switchAt,
      offer_ids: [offerId],
    });
    expect(claimed?.disabled).toBe(true);
    const afterClaim = await pool.query<{
      stored_null_keys: string[] | null;
      extra: Record<string, unknown> | null;
    }>(`SELECT stored_null_keys, extra FROM "${schema}".brands WHERE id = $1`, [
      brandId.toHexString(),
    ]);
    expect(afterClaim.rows[0].stored_null_keys).toBeNull();
    expect(afterClaim.rows[0].extra).toBeNull();

    // Seed stale markers again before clearBrandSwitchOff & disableBrandLegacy.
    await pool.query(
      `UPDATE "${schema}".brands
       SET stored_null_keys = ARRAY['disabled', 'switched_off', 'updatedAt'],
           extra = '{"_pg_raw_overrides":{"disabled":"true","updatedAt":"old"}}'::jsonb
       WHERE id = $1`,
      [brandId.toHexString()],
    );
    const cleared = await port.clearBrandSwitchOff(brandId, switchAt);
    expect(cleared?.disabled).toBe(false);
    const afterClear = await pool.query<{
      stored_null_keys: string[] | null;
      extra: Record<string, unknown> | null;
    }>(`SELECT stored_null_keys, extra FROM "${schema}".brands WHERE id = $1`, [
      brandId.toHexString(),
    ]);
    expect(afterClear.rows[0].stored_null_keys).toBeNull();
    expect(afterClear.rows[0].extra).toBeNull();

    await pool.query(
      `UPDATE "${schema}".brands
       SET stored_null_keys = ARRAY['disabled', 'switched_off', 'updated_at'],
           extra = '{"_pg_raw_overrides":{"disabled":"false"}}'::jsonb
       WHERE id = $1`,
      [brandId.toHexString()],
    );
    await port.disableBrandLegacy(brandId);
    const afterDisable = await pool.query<{
      stored_null_keys: string[] | null;
      extra: Record<string, unknown> | null;
    }>(`SELECT stored_null_keys, extra FROM "${schema}".brands WHERE id = $1`, [
      brandId.toHexString(),
    ]);
    expect(afterDisable.rows[0].stored_null_keys).toBeNull();
    expect(afterDisable.rows[0].extra).toBeNull();
  });
});

describeZones(`PostgresBrandOpsAdapter with PG TimeZone=${ZONE}`, () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let pool: Pool;
  let database: string;
  const previousTz = process.env.TZ;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('brandopsny');
    const setupPool = server.newPool(4);
    await applyAllMigrations(setupPool, schema);
    const current = await setupPool.query<{ name: string }>(
      'SELECT quote_ident(current_database()) AS name',
    );
    database = current.rows[0].name;
    await setupPool.query(
      `ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`,
    );
    process.env.TZ = ZONE;
    pool = server.newPool(4);
  });

  afterAll(async () => {
    if (previousTz === undefined) delete process.env.TZ;
    else process.env.TZ = previousTz;
    if (database && server) {
      await server
        .newPool(1)
        .query(`ALTER DATABASE ${database} RESET TimeZone`)
        .catch(() => undefined);
    }
    await server?.stop();
  });

  it('preserves exact UTC timestamps under America/New_York TimeZone', async () => {
    const port = new PostgresBrandOpsAdapter(pool, schema);
    const brandId = new Types.ObjectId();
    const offerId = new Types.ObjectId();
    const importId = new Types.ObjectId();
    const now = new Date().toISOString();

    await pool.query(
      `INSERT INTO "${schema}".brands (id, brand_name, brand_slug, disabled, created_at, updated_at)
       VALUES ($1, 'TZBrand', 'tz-brand', false, $2::timestamptz, $2::timestamptz)`,
      [brandId.toHexString(), now],
    );
    await pool.query(
      `INSERT INTO "${schema}".offers (id, brand_id, brand_id_kind, source, sync_mode, offer_id, disabled, created_at, updated_at)
       VALUES ($1, $2, 'objectid', 'involve', 'managed', 9901, false, $3::timestamptz, $3::timestamptz)`,
      [offerId.toHexString(), brandId.toHexString(), now],
    );
    await pool.query(
      `INSERT INTO "${schema}".affiliate_product_imports (
        id, brand_id, integration_id, external_product_id, partner_title,
        partner_availability, status, partner_last_synced_at,
        partner_last_sync_state, created_at, updated_at
      ) VALUES (
        $1, $2, $3, 'tz-sku', 'TZ Item', 'available', 'pending_review',
        $4::timestamptz, 'succeeded', $4::timestamptz, $4::timestamptz
      )`,
      [
        importId.toHexString(),
        brandId.toHexString(),
        offerId.toHexString(),
        '2026-07-15T18:30:45.321Z',
      ],
    );

    const switchAt = new Date('2026-03-08T07:05:06.789Z'); // US DST boundary
    const claimed = await port.claimBrandSwitchOff(brandId, {
      reason: 'dst check',
      by_id: 'a1',
      by: 'Admin',
      at: switchAt,
      offer_ids: [offerId],
    });
    expect(claimed).not.toBeNull();
    expect((claimed!.switched_off as { at: Date }).at.toISOString()).toBe(
      switchAt.toISOString(),
    );

    const cleared = await port.clearBrandSwitchOff(brandId, switchAt);
    expect(cleared?.disabled).toBe(false);

    const syncAt = new Date('2026-11-01T05:30:00.456Z');
    const synced = await port.updateManagedIntegrationSyncOutcome(
      brandId,
      offerId,
      {
        partner_last_synced_at: syncAt,
        partner_last_sync_state: 'succeeded',
      },
    );
    expect(synced).not.toBeNull();
    expect((synced!.partner_last_synced_at as Date).toISOString()).toBe(
      syncAt.toISOString(),
    );

    const reviewAt = new Date('2026-07-15T19:00:00.654Z');
    const rejected = await port.rejectProductImport(brandId, importId, {
      rejection_reason: 'dst reject',
      reviewed_by: 'ops',
      reviewed_at: reviewAt,
    });
    expect(rejected).not.toBeNull();
    expect((rejected!.reviewed_at as Date).toISOString()).toBe(
      reviewAt.toISOString(),
    );
  });
});
