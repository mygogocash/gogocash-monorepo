import type { Pool, PoolClient } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { DirectPgTransactionAdapter } from 'src/data-access/postgres/pg-sql';
import { sqlStateOf } from 'src/data-access/postgres/transaction-retry';
import { PostgresTransactionAdapter } from 'src/data-access/postgres/transaction.postgres.adapter';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeShopLinksPortContract,
  type ShopLinkFence,
  type ShopLinksContractHarness,
} from './shop-links.port.contract';
import { PostgresShopLinksAdapter } from './shop-links.postgres.adapter';

type Row = Record<string, unknown>;

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

async function withSessionTimeZone<T>(
  pool: Pool,
  timeZone: string,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query(`SET TIME ZONE '${timeZone}'`);
    return await fn(client);
  } finally {
    await client.query('SET TIME ZONE DEFAULT');
    client.release();
  }
}

describePostgres('PostgresShopLinksAdapter (PostgreSQL 19)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema = '';
  let brokenSchema = '';
  let slowSchema = '';
  let convSeq = 0;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('shoplinksmain');
    brokenSchema = await server.createSchema('shoplinksbroken');
    slowSchema = await server.createSchema('shoplinksslow');
    pool = server.newPool(6);
    await applyAllMigrations(pool, schema);
    await pool.query(`DROP INDEX IF EXISTS "${schema}".source_1_offer_id_1`);

    await pool.query(`
      CREATE VIEW "${brokenSchema}".shop_links AS
      SELECT NULL::text AS id, NULL::text AS shop_name, NULL::text AS marketplace,
             NULL::text AS country, NULL::text AS shop_url, NULL::text AS shop_key,
             NULL::text AS offer_id, NULL::numeric AS cashback_rate,
             NULL::text AS logo_url, NULL::text AS source,
             NULL::bigint AS involve_shop_id, NULL::timestamptz AS xtra_valid_from,
             NULL::timestamptz AS xtra_valid_until, NULL::boolean AS enabled,
             NULL::timestamptz AS admin_edited_at, NULL::timestamptz AS imported_at,
             NULL::text AS created_by, NULL::text AS updated_by,
             NULL::jsonb AS extra, NULL::timestamptz AS created_at,
             NULL::timestamptz AS updated_at
      FROM (VALUES (1)) AS v(n)
      WHERE v.n / (v.n - 1) = 1;

      CREATE VIEW "${brokenSchema}".offers AS
      SELECT NULL::text AS id, NULL::text AS offer_name,
             NULL::text AS offer_name_display, NULL::text AS source,
             NULL::text AS countries, NULL::jsonb AS countries_raw,
             NULL::jsonb AS countries_iso, NULL::boolean AS is_global,
             NULL::text[] AS merchant_domains, NULL::boolean AS disabled,
             NULL::text AS status, NULL::text AS partner_availability,
             NULL::boolean AS cashback_allowed, NULL::text[] AS stored_null_keys
      FROM (VALUES (1)) AS v(n)
      WHERE v.n / (v.n - 1) = 1;

      CREATE VIEW "${brokenSchema}".conversions AS
      SELECT NULL::text AS id, NULL::text AS provider_shop_id,
             NULL::text AS adv_sub1, NULL::bigint AS conversion_id,
             NULL::jsonb AS conversion_id_raw, NULL::boolean AS provider_same_shop,
             NULL::timestamptz AS datetime_conversion
      FROM (VALUES (1)) AS v(n)
      WHERE v.n / (v.n - 1) = 1;

      CREATE VIEW "${brokenSchema}".involve_shops AS
      SELECT NULL::text AS id, NULL::text AS source, NULL::text AS marketplace,
             NULL::boolean AS active, NULL::text AS active_kind,
             NULL::text AS country, NULL::text AS shop_id,
             NULL::text AS shop_name, NULL::text AS shop_link,
             NULL::text AS shop_image, NULL::numeric AS cashback_rate,
             NULL::timestamptz AS period_start, NULL::timestamptz AS period_end,
             NULL::text AS offer_id
      FROM (VALUES (1)) AS v(n)
      WHERE v.n / (v.n - 1) = 1;
    `);
  });

  afterAll(async () => {
    await server?.stop();
  });

  const makeHarness = (
    txKind: 'postgres' | 'direct',
  ): ShopLinksContractHarness => {
    const txAdapter =
      txKind === 'direct'
        ? new DirectPgTransactionAdapter(pool)
        : new PostgresTransactionAdapter(pool);

    return {
      supportsBsonMixedConversionTypes: false,
      port: () => new PostgresShopLinksAdapter(pool, schema),
      transactions: () => txAdapter,
      idOf: (hex: string) => hex.toLowerCase(),
      hexOf: (id: unknown) => String(id).toLowerCase(),
      brokenPort: () => new PostgresShopLinksAdapter(pool, brokenSchema),
      isStoreDownError: (error) =>
        error instanceof Error &&
        (/statement on the test database failed/i.test(error.message) ||
          /division by zero|cannot insert into|cannot update view|automatically updatable/i.test(
            error.message,
          )),
      slowConversionsPort: async (msPerRow: number) => {
        const sec = (msPerRow / 1000).toFixed(3);
        await pool.query(`DROP VIEW IF EXISTS "${slowSchema}".conversions`);
        await pool.query(`
          CREATE VIEW "${slowSchema}".conversions AS
          SELECT id, provider_shop_id, adv_sub1, conversion_id,
                 conversion_id_raw, provider_same_shop, datetime_conversion
          FROM "${schema}".conversions
          WHERE pg_sleep(${sec}) IS NOT NULL
        `);
        return new PostgresShopLinksAdapter(pool, slowSchema);
      },
      isTimeLimitError: (error) => sqlStateOf(error) === '57014',
      reset: async () => {
        convSeq = 0;
        await pool.query(
          `DROP INDEX IF EXISTS "${schema}".shop_link_key_unique_v1, "${schema}".shop_link_involve_shop_unique_v1`,
        );
        await pool.query(
          `TRUNCATE "${schema}".shop_links, "${schema}".offers, "${schema}".conversions, "${schema}".involve_shops RESTART IDENTITY CASCADE`,
        );
      },
      buildFences: async (which: 'both' | ShopLinkFence) => {
        if (which === 'both' || which === 'link-key') {
          await pool.query(`
            CREATE UNIQUE INDEX IF NOT EXISTS shop_link_key_unique_v1
            ON "${schema}".shop_links (shop_key)
            WHERE shop_key IS NOT NULL
          `);
        }
        if (which === 'both' || which === 'feed-shop') {
          await pool.query(`
            CREATE UNIQUE INDEX IF NOT EXISTS shop_link_involve_shop_unique_v1
            ON "${schema}".shop_links (involve_shop_id)
            WHERE involve_shop_id IS NOT NULL
          `);
        }
      },
      insert: async (rows) => {
        for (const sl of rows.shopLinks ?? []) {
          const has = (k: string) =>
            Object.prototype.hasOwnProperty.call(sl, k);
          const knownCols = new Set([
            '_id',
            'shop_name',
            'marketplace',
            'country',
            'shop_url',
            'shop_key',
            'offer_id',
            'cashback_rate',
            'logo_url',
            'source',
            'involve_shop_id',
            'xtra_valid_from',
            'xtra_valid_until',
            'enabled',
            'admin_edited_at',
            'imported_at',
            'created_by',
            'updated_by',
            'createdAt',
            'updatedAt',
          ]);
          const extra: Record<string, unknown> = {};
          const absentKeys: string[] = [];
          for (const opt of [
            'shop_key',
            'logo_url',
            'involve_shop_id',
            'xtra_valid_from',
            'xtra_valid_until',
            'admin_edited_at',
            'imported_at',
          ]) {
            if (!has(opt)) absentKeys.push(opt);
          }
          if (absentKeys.length > 0) extra.__absent_keys = absentKeys;
          for (const [k, v] of Object.entries(sl)) {
            if (!knownCols.has(k)) extra[k] = v;
          }

          await pool.query(
            `INSERT INTO "${schema}".shop_links (
              id, shop_name, marketplace, country, shop_url, shop_key,
              offer_id, offer_id_kind, cashback_rate, logo_url, source,
              involve_shop_id, xtra_valid_from, xtra_valid_until, enabled,
              admin_edited_at, imported_at, created_by, updated_by,
              extra, created_at, updated_at
            ) VALUES (
              $1, $2, $3, $4, $5, $6,
              $7, 'objectid', $8, $9, $10,
              $11, $12::timestamptz, $13::timestamptz, $14,
              $15::timestamptz, $16::timestamptz, $17, $18,
              $19::jsonb, $20::timestamptz, $21::timestamptz
            )`,
            [
              String(sl._id).toLowerCase(),
              sl.shop_name,
              sl.marketplace,
              sl.country,
              sl.shop_url,
              sl.shop_key ?? null,
              String(sl.offer_id).toLowerCase(),
              Number(sl.cashback_rate),
              sl.logo_url ?? null,
              sl.source,
              sl.involve_shop_id ?? null,
              sl.xtra_valid_from instanceof Date
                ? sl.xtra_valid_from.toISOString()
                : null,
              sl.xtra_valid_until instanceof Date
                ? sl.xtra_valid_until.toISOString()
                : null,
              sl.enabled,
              sl.admin_edited_at instanceof Date
                ? sl.admin_edited_at.toISOString()
                : null,
              sl.imported_at instanceof Date
                ? sl.imported_at.toISOString()
                : null,
              sl.created_by ?? null,
              sl.updated_by ?? null,
              Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
              sl.createdAt instanceof Date ? sl.createdAt.toISOString() : null,
              sl.updatedAt instanceof Date ? sl.updatedAt.toISOString() : null,
            ],
          );
        }

        for (const o of rows.offers ?? []) {
          const has = (k: string) => Object.prototype.hasOwnProperty.call(o, k);
          const nulls: string[] = [];
          for (const k of [
            'offer_name',
            'offer_name_display',
            'source',
            'countries',
            'countries_iso',
            'is_global',
            'merchant_domains',
            'disabled',
            'status',
            'partner_availability',
            'cashback_allowed',
          ]) {
            if (has(k) && o[k] === null) nulls.push(k);
          }
          await pool.query(
            `INSERT INTO "${schema}".offers (
              id, offer_name, offer_name_display, source,
              countries, countries_raw, countries_iso, is_global,
              merchant_domains, disabled, status, partner_availability,
              cashback_allowed, offer_id, stored_null_keys, created_at
            ) VALUES (
              $1, $2, $3, $4,
              $5, $6::jsonb, $7::jsonb, $8,
              $9::text[], $10, $11, $12,
              $13, $14, $15::text[], $16::timestamptz
            )`,
            [
              String(o._id).toLowerCase(),
              o.offer_name ?? null,
              o.offer_name_display ?? null,
              o.source ?? null,
              typeof o.countries === 'string' ? o.countries : null,
              o.countries !== undefined ? JSON.stringify(o.countries) : null,
              o.countries_iso !== undefined
                ? JSON.stringify(o.countries_iso)
                : null,
              o.is_global ?? null,
              Array.isArray(o.merchant_domains) ? o.merchant_domains : null,
              o.disabled ?? null,
              o.status ?? null,
              o.partner_availability ?? null,
              o.cashback_allowed ?? null,
              o.offer_id ?? null,
              nulls.length > 0 ? nulls : null,
              o.createdAt instanceof Date ? o.createdAt.toISOString() : null,
            ],
          );
        }

        for (const c of rows.conversions ?? []) {
          convSeq += 1;
          const isNumericCid = typeof c.conversion_id === 'number';
          await pool.query(
            `INSERT INTO "${schema}".conversions (
              id, conversion_id, conversion_id_kind, conversion_id_raw,
              offer_id, offer_name, merchant_id,
              provider_shop_id, datetime_conversion, adv_sub1,
              provider_same_shop, conversion_status, currency, sale_amount, payout
            ) VALUES (
              $1, $2, $3, $4::jsonb,
              1, 'Synthetic', 1,
              $5, $6::timestamptz, $7,
              $8, 'pending', 'THB', 0, $9
            )`,
            [
              String(c._id).toLowerCase(),
              isNumericCid ? c.conversion_id : convSeq,
              isNumericCid ? 'number' : 'string',
              JSON.stringify(c.conversion_id),
              c.provider_shop_id ?? null,
              (c.datetime_conversion as Date).toISOString(),
              c.adv_sub1 ?? null,
              c.provider_same_shop ?? null,
              Number(c.payout ?? 0),
            ],
          );
        }

        for (const f of rows.feed ?? []) {
          const has = (k: string) => Object.prototype.hasOwnProperty.call(f, k);
          const activeBool = typeof f.active === 'boolean' ? f.active : null;
          const activeText = typeof f.active === 'string' ? f.active : null;
          const activeKind =
            activeBool !== null
              ? 'bool'
              : activeText !== null
                ? 'string'
                : null;
          const cbNum =
            typeof f.cashbackRate === 'number' ? f.cashbackRate : null;
          const cbText =
            typeof f.cashbackRate === 'string' ? f.cashbackRate : null;
          const cbKind =
            cbNum !== null ? 'number' : cbText !== null ? 'string' : null;
          const periodEndVal =
            f.periodEnd instanceof Date ? f.periodEnd.toISOString() : null;
          const periodEndKind =
            periodEndVal !== null
              ? 'instant'
              : has('periodEnd') && f.periodEnd === null
                ? 'null'
                : null;
          const syncedAtVal =
            f.syncedAt instanceof Date ? f.syncedAt.toISOString() : null;
          const syncedAtKind =
            syncedAtVal !== null
              ? 'instant'
              : has('syncedAt') && f.syncedAt === null
                ? 'null'
                : null;
          const offerIdVal = f.offerId ? String(f.offerId).toLowerCase() : null;
          const offerIdKind =
            offerIdVal !== null
              ? 'objectid'
              : has('offerId') && f.offerId === null
                ? 'null'
                : null;
          await pool.query(
            `INSERT INTO "${schema}".involve_shops (
              id, source, marketplace, active, active_text, active_kind, country,
              shop_id, shop_id_kind, shop_name, shop_link, shop_image,
              cashback_rate, cashback_rate_text, cashback_rate_kind,
              period_start, period_end, period_end_kind,
              offer_id, offer_id_kind, synced_at, synced_at_kind
            ) VALUES (
              $1, $2, $3, $4, $5, $6, $7,
              $8, 'number', $9, $10, $11,
              $12, $13, $14,
              $15::timestamptz, $16::timestamptz, $17,
              $18, $19, $20::timestamptz, $21
            )`,
            [
              String(f._id).toLowerCase(),
              f.source ?? null,
              f.marketplace ?? null,
              activeBool,
              activeText,
              activeKind,
              f.country ?? null,
              String(f.shopId),
              f.shopName ?? null,
              f.shopLink ?? null,
              f.shopImage ?? null,
              cbNum,
              cbText,
              cbKind,
              f.periodStart instanceof Date
                ? f.periodStart.toISOString()
                : null,
              periodEndVal,
              periodEndKind,
              offerIdVal,
              offerIdKind,
              syncedAtVal,
              syncedAtKind,
            ],
          );
        }
      },
      storedShopLinks: async () => {
        const { rows } = await pool.query<Record<string, unknown>>(
          `SELECT * FROM "${schema}".shop_links ORDER BY seq ASC, id ASC`,
        );
        return rows.map((row) => {
          const extra =
            row.extra && typeof row.extra === 'object'
              ? (row.extra as Record<string, unknown>)
              : {};
          const absent = Array.isArray(extra.__absent_keys)
            ? (extra.__absent_keys as string[])
            : [];
          const isAbsent = (k: string) => absent.includes(k);
          const out: Row = {
            _id: row.id,
            shop_name: row.shop_name,
            marketplace: row.marketplace,
            country: row.country,
            shop_url: row.shop_url,
            offer_id: row.offer_id,
            cashback_rate: Number(row.cashback_rate),
            source: row.source,
            enabled: row.enabled,
          };
          if (!isAbsent('shop_key') && row.shop_key !== null) {
            out.shop_key = row.shop_key;
          }
          if (!isAbsent('logo_url')) out.logo_url = row.logo_url;
          if (!isAbsent('involve_shop_id')) {
            out.involve_shop_id =
              row.involve_shop_id !== null ? Number(row.involve_shop_id) : null;
          }
          if (!isAbsent('xtra_valid_from')) {
            out.xtra_valid_from = row.xtra_valid_from;
          }
          if (!isAbsent('xtra_valid_until')) {
            out.xtra_valid_until = row.xtra_valid_until;
          }
          if (!isAbsent('admin_edited_at')) {
            out.admin_edited_at = row.admin_edited_at;
          }
          if (!isAbsent('imported_at')) out.imported_at = row.imported_at;
          if (row.created_by !== null) out.created_by = row.created_by;
          if (row.updated_by !== null) out.updated_by = row.updated_by;
          if (row.created_at !== null) out.createdAt = row.created_at;
          if (row.updated_at !== null) out.updatedAt = row.updated_at;
          for (const [k, v] of Object.entries(extra)) {
            if (k !== '__absent_keys') out[k] = v;
          }
          return out;
        });
      },
    };
  };

  describeShopLinksPortContract('Postgres (PostgresTransactionAdapter)', () =>
    makeHarness('postgres'),
  );

  describeZones(
    'PostgresShopLinksAdapter DirectPgTransactionAdapter + America/New_York TZ',
    () => {
      it('commits importXtraShops under DirectPgTransactionAdapter + America/New_York TZ', async () => {
        const h = makeHarness('direct');
        await h.reset();
        await h.buildFences('both');
        const importedAt = new Date('2026-11-15T05:00:00.000Z');
        const offerId = 'b00000000000000000000001';

        await withSessionTimeZone(pool, 'America/New_York', async (client) => {
          const directTx = new DirectPgTransactionAdapter(pool);
          const adapter = new PostgresShopLinksAdapter(client, schema);
          const written = await directTx.run((tx) =>
            adapter.importXtraShops(
              {
                country: 'TH',
                create: [
                  {
                    shop_name: 'TZ Shop',
                    shop_url: 'https://shopee.co.th/tz-shop',
                    shop_key: 'shopee.co.th/tz-shop',
                    offer_id: offerId,
                    cashback_rate: 2.5,
                    logo_url: null,
                    xtra_valid_from: importedAt,
                    xtra_valid_until: null,
                    involve_shop_id: 9001,
                  },
                ],
                update: [],
                importedAt,
                by: 'admin-tz',
              },
              tx,
            ),
          );
          expect(written).toEqual({ inserted: 1, matched: 0 });
          const rows = await adapter.listShopeeShopLinks('TH');
          expect(rows).toHaveLength(1);
          expect(rows[0].xtra_valid_from?.toISOString()).toBe(
            importedAt.toISOString(),
          );
        });
      });
    },
  );
});
