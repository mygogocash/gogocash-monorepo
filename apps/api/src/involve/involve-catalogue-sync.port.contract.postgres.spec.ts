import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  pgSql,
  pgTable,
  toPgPoolExecutor,
} from 'src/data-access/postgres/pg-sql';
import {
  isPostgresUniqueViolation,
  PostgresTransactionAdapter,
} from 'src/data-access/postgres/transaction.postgres.adapter';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeInvolveCatalogueSyncPortContract,
  idOf,
  type InvolveCatalogueSyncContractHarness,
  type SeedRow,
  type StoredRow,
} from './involve-catalogue-sync.port.contract';
import {
  CATALOGUE_OFFER_SELECT_SQL,
  type CatalogueOfferSqlRow,
  insertOfferDocumentSql,
  mapOfferSqlRowToDoc,
  PostgresInvolveCatalogueSyncAdapter,
} from './involve-catalogue-sync.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[involve-catalogue-sync postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

const OFFERS_TABLE = 'offers';
const FEE_RATES_TABLE = 'fee_rates';
const SYSTEM_GENERATED_DATE_FIELDS = new Set(['createdAt', 'updatedAt']);

async function createBrokenViews(
  pool: Pool,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`
    CREATE VIEW "${brokenSchema}".offers AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::bigint AS offer_id,
           (1 / 0)::text AS offer_id_kind,
           'null'::jsonb AS offer_id_raw,
           (1 / 0)::bigint AS merchant_id,
           (1 / 0)::text AS offer_name,
           (1 / 0)::text AS description,
           (1 / 0)::text AS preview_url,
           ARRAY[]::text[] AS merchant_domains,
           (1 / 0)::text AS shop_now_url,
           false AS allows_deep_linking,
           0::integer AS is_require_approval,
           (1 / 0)::text AS currency,
           (1 / 0)::text AS cap_currency,
           (1 / 0)::text AS logo,
           'null'::jsonb AS logo_asset,
           (1 / 0)::text AS lookup_value,
           0::numeric AS validation_terms,
           (1 / 0)::text AS validation_terms_kind,
           'null'::jsonb AS validation_terms_raw,
           0::numeric AS payment_terms,
           (1 / 0)::text AS payment_terms_kind,
           'null'::jsonb AS payment_terms_raw,
           (1 / 0)::text AS tracking_period_mode,
           (1 / 0)::text AS tracking_mode,
           (1 / 0)::text AS confirm_mode,
           0::numeric AS tracking_days,
           0::numeric AS confirm_days,
           (1 / 0)::text AS flow_type,
           (1 / 0)::text AS tracking_subtitle,
           (1 / 0)::text AS confirm_subtitle,
           now() AS datetime_updated,
           now() AS datetime_created,
           false AS marketplace_store_offer,
           (1 / 0)::text AS categories,
           (1 / 0)::text AS categories_normalized,
           (1 / 0)::text AS countries,
           (1 / 0)::text AS countries_kind,
           'null'::jsonb AS countries_raw,
           'null'::jsonb AS countries_iso,
           'null'::jsonb AS commissions,
           'null'::jsonb AS special_commissions,
           (1 / 0)::text AS tracking_link,
           (1 / 0)::bigint AS provider_offer_id,
           (1 / 0)::text AS provider_offer_id_kind,
           'null'::jsonb AS provider_offer_id_raw,
           (1 / 0)::bigint AS provider_merchant_id,
           (1 / 0)::text AS provider_merchant_id_kind,
           'null'::jsonb AS provider_merchant_id_raw,
           (1 / 0)::bigint AS manual_policy_reserved_by_offer_id,
           (1 / 0)::text AS commission_tracking,
           (1 / 0)::text AS tracking_type,
           (1 / 0)::text AS directory_page,
           (1 / 0)::text AS logo_desktop,
           (1 / 0)::text AS logo_mobile,
           (1 / 0)::text AS offer_name_display,
           (1 / 0)::text AS brand_color,
           (1 / 0)::text AS banner,
           'null'::jsonb AS banner_asset,
           (1 / 0)::text AS logo_circle,
           false AS disabled,
           (1 / 0)::text AS disabled_text,
           0::numeric AS commission_store,
           (1 / 0)::text AS commission_store_kind,
           'null'::jsonb AS commission_store_raw,
           (1 / 0)::text AS fee_mode,
           'null'::jsonb AS competitor_rates,
           0::numeric AS max_cap,
           (1 / 0)::text AS max_cap_kind,
           'null'::jsonb AS max_cap_raw,
           (1 / 0)::text AS banner_mobile,
           (1 / 0)::text AS type,
           false AS extra_store,
           0::integer AS extra_store_sort,
           0::numeric AS extra_point,
           'null'::jsonb AS product_type,
           false AS all_product_types,
           (1 / 0)::text AS upsize_start_date,
           (1 / 0)::text AS upsize_end_date,
           (1 / 0)::text AS upsize_start_time,
           (1 / 0)::text AS upsize_end_time,
           0::numeric AS upsize_special_commission,
           (1 / 0)::text AS upsize_special_commission_kind,
           'null'::jsonb AS upsize_special_commission_raw,
           0::numeric AS upsize_max_cap,
           (1 / 0)::text AS upsize_max_cap_kind,
           'null'::jsonb AS upsize_max_cap_raw,
           'null'::jsonb AS partner_currency_held,
           false AS upsize_all_product_types,
           'null'::jsonb AS upsize_product_types,
           (1 / 0)::text AS source,
           (1 / 0)::text AS source_kind,
           (1 / 0)::text AS sync_mode,
           (1 / 0)::text AS provider_external_id,
           (1 / 0)::text AS partner_display_name,
           (1 / 0)::text AS partner_description,
           (1 / 0)::text AS partner_availability,
           now() AS partner_last_synced_at,
           (1 / 0)::text AS partner_last_sync_state,
           (1 / 0)::text AS partner_last_sync_error,
           (1 / 0)::text AS partner_hidden_reason,
           now() AS partner_hidden_at,
           (1 / 0)::text AS partner_hidden_by_type,
           (1 / 0)::text AS partner_hidden_by_id,
           (1 / 0)::text AS partner_hidden_by_label,
           false AS partner_hidden_was_live,
           (1 / 0)::text AS tracking_hop_class,
           now() AS tracking_hop_probed_at,
           0::integer AS tracking_hop_status,
           (1 / 0)::text AS tracking_hop_host,
           (1 / 0)::text AS tracking_hop_error,
           (1 / 0)::bigint AS tracking_hop_remap_previous_offer_id,
           (1 / 0)::bigint AS tracking_hop_remap_next_offer_id,
           now() AS tracking_relinked_at,
           (1 / 0)::bigint AS tracking_relink_from_offer_id,
           (1 / 0)::bigint AS tracking_relink_to_offer_id,
           (1 / 0)::text AS tracking_liveness_applied_by_type,
           (1 / 0)::text AS tracking_liveness_applied_by_id,
           (1 / 0)::text AS tracking_liveness_applied_by_label,
           now() AS tracking_liveness_applied_at,
           (1 / 0)::text AS tracking_liveness_unhide_override_reason,
           false AS tracking_liveness_skip_auto_hide,
           false AS cashback_allowed,
           0::integer AS consecutive_mint_failures,
           now() AS mint_circuit_last_failure_at,
           now() AS mint_circuit_updated_at,
           (1 / 0)::text AS affiliate_network_id,
           (1 / 0)::text AS deeplink_store_id,
           (1 / 0)::text AS status,
           (1 / 0)::text AS reviewed_by,
           now() AS reviewed_at,
           (1 / 0)::text AS rejection_reason,
           now() AS ops_alerted_at,
           (1 / 0)::text AS brand_id,
           (1 / 0)::text AS brand_id_kind,
           'null'::jsonb AS brand_id_raw,
           false AS is_global,
           false AS is_platform,
           (1 / 0)::text AS default_country,
           (1 / 0)::text AS policy_category_id,
           (1 / 0)::text AS custom_terms,
           (1 / 0)::text AS note_to_user,
           (1 / 0)::text AS app_deeplink,
           'null'::jsonb AS offer_display_tags,
           ARRAY[]::text[] AS stored_null_keys,
           'null'::jsonb AS extra
    FROM (VALUES (1)) AS v(n)
    WHERE v.n / (v.n - 1) = 1;

    CREATE VIEW "${brokenSchema}".fee_rates AS
    SELECT 1::bigint AS row_id,
           0::numeric AS system,
           true AS system_stored,
           (1 / 0)::text AS system_kind,
           'null'::jsonb AS system_raw
    FROM (VALUES (1)) AS v(n)
    WHERE v.n / (v.n - 1) = 1;
  `);
}

function createHarness(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): InvolveCatalogueSyncContractHarness {
  const executor = toPgPoolExecutor(pool);
  const offersTable = pgTable(OFFERS_TABLE, schema);

  return {
    port: () => new PostgresInvolveCatalogueSyncAdapter(pool, schema),
    brokenPort: () =>
      new PostgresInvolveCatalogueSyncAdapter(pool, brokenSchema),
    reset: async () => {
      await pool.query(
        `TRUNCATE TABLE "${schema}".${OFFERS_TABLE}, "${schema}".${FEE_RATES_TABLE} RESTART IDENTITY CASCADE`,
      );
    },
    seedOffers: async (rows: readonly SeedRow[]) => {
      for (const { id, ...fields } of rows) {
        await insertOfferDocumentSql(executor, offersTable, id, fields);
      }
    },
    seedFeeRates: async (rows: readonly SeedRow[]) => {
      for (const row of rows) {
        const system =
          typeof row.system === 'number' && Number.isFinite(row.system)
            ? String(row.system)
            : null;
        const systemStored = Object.prototype.hasOwnProperty.call(row, 'system')
          ? true
          : null;
        const systemKind =
          row.system === undefined
            ? null
            : row.system === null
              ? 'null'
              : typeof row.system === 'number'
                ? 'number'
                : 'text';
        const systemRaw = systemKind === 'text' ? String(row.system) : null;
        await pool.query(
          `INSERT INTO "${schema}".${FEE_RATES_TABLE} (
             id, system, system_stored, system_kind, system_raw
           ) VALUES ($1, $2::numeric, $3, $4, $5)`,
          [row.id.toLowerCase(), system, systemStored, systemKind, systemRaw],
        );
      }
    },
    storedOffers: async (): Promise<StoredRow[]> => {
      const rows = await executor.query<CatalogueOfferSqlRow>(
        pgSql`SELECT ${CATALOGUE_OFFER_SELECT_SQL}
              FROM ${offersTable}
              ORDER BY id ASC`,
      );
      return rows.map((row) => {
        const doc = mapOfferSqlRowToDoc(row);
        for (const key of SYSTEM_GENERATED_DATE_FIELDS) {
          delete doc[key];
        }
        return doc as StoredRow;
      });
    },
    offerId: (id: string) => id.toLowerCase(),
    isStoreDuplicate: isPostgresUniqueViolation,
    run: (fn) => new PostgresTransactionAdapter(pool).run(fn),
  };
}

describePostgres(
  'PostgresInvolveCatalogueSyncAdapter on PostgreSQL (#6465 Part 9)',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let pool: Pool;
    let schema: string;
    let brokenSchema: string;

    beforeAll(async () => {
      server = await startTestPostgres();
      pool = server.newPool(4);
      schema = await server.createSchema('involvecatsync');
      brokenSchema = await server.createSchema('involvecatsyncbroken');
      await applyAllMigrations(pool, schema);
      await createBrokenViews(pool, brokenSchema);
    });

    afterAll(async () => {
      await server?.stop();
    });

    describeInvolveCatalogueSyncPortContract('PostgreSQL', () =>
      createHarness(pool, schema, brokenSchema),
    );

    describe('PostgreSQL-specific assertions', () => {
      it('persists insertedId as text when refreshProgramme inserts', async () => {
        const h = createHarness(pool, schema, brokenSchema);
        await h.reset();
        const { insertedId } = await h
          .port()
          .refreshProgramme(
            42,
            { $set: { offer_name: 'Inserted PG', merchant_id: 7 } },
            true,
            null,
          );
        const rows = await h.storedOffers();
        expect(rows).toHaveLength(1);
        expect(insertedId).toBe(rows[0]._id);
        expect(rows[0]).toMatchObject({
          _id: insertedId,
          offer_id: 42,
          offer_name: 'Inserted PG',
          merchant_id: 7,
        });
      });

      it('stamps updated_at when insertImportedOffer finds an existing programme', async () => {
        const h = createHarness(pool, schema, brokenSchema);
        await h.reset();
        const stamped = '2020-01-01T00:00:00.000Z';
        await pool.query(
          `INSERT INTO "${schema}".${OFFERS_TABLE} (
             id, source, source_kind, offer_id, offer_id_kind, offer_name, updated_at
           ) VALUES ($1, 'involve', 'string', 5116, 'number', 'Kept', $2::timestamptz)`,
          [idOf(1), stamped],
        );
        await expect(
          h
            .port()
            .insertImportedOffer(
              5116,
              { source: 'involve', merchant_id: 2, offer_name: 'Ignored' },
              null,
            ),
        ).resolves.toBe('exists');
        const res = await pool.query<{ updated_at: string }>(
          `SELECT to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at
           FROM "${schema}".${OFFERS_TABLE}
           WHERE id = $1`,
          [idOf(1)],
        );
        expect(new Date(res.rows[0].updated_at).getTime()).toBeGreaterThan(
          new Date(stamped).getTime(),
        );
      });
    });

    describeZones(`with the database TimeZone ${ZONE}`, () => {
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
        const tzCheck = await zonePool.query<{ tz: string }>(
          "SELECT current_setting('TIMEZONE') AS tz",
        );
        expect(tzCheck.rows[0].tz).toBe(ZONE);
      });

      afterAll(async () => {
        if (previousTz === undefined) delete process.env.TZ;
        else process.env.TZ = previousTz;
        await server
          .newPool(1)
          .query(`ALTER DATABASE ${database} RESET TimeZone`);
      });

      describeInvolveCatalogueSyncPortContract(`PostgreSQL, ${ZONE}`, () =>
        createHarness(zonePool, schema, brokenSchema),
      );

      it('round-trips UTC timestamps accurately when PostgreSQL TimeZone is non-UTC', async () => {
        const h = createHarness(zonePool, schema, brokenSchema);
        await h.reset();
        const stamp = new Date('2026-11-18T05:00:00.123Z');
        await h.seedOffers([
          {
            id: idOf(1),
            source: 'involve',
            offer_id: 1,
            offer_name: 'TZ Test',
            partner_last_synced_at: stamp,
          },
        ]);
        const found = await h
          .port()
          .readRefreshProgramme(1, '_id partner_last_synced_at');
        expect(found).toStrictEqual({
          _id: idOf(1),
          partner_last_synced_at: stamp,
        });
      });
    });
  },
);
