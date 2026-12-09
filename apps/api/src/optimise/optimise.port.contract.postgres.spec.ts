import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyMigrationFile } from 'src/data-access/postgres/apply-migration';
import { pgSql, pgTable, toPgExecutor } from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeOptimisePortContract,
  type OptimiseStoreFault,
} from './optimise.port.contract';
import { PostgresOptimiseAdapter } from './optimise.postgres.adapter';

/**
 * `OptimisePort` on PostgreSQL 19 (`0033_offers.sql`, `0027_deeplinks.sql`,
 * `0034_fee_rates.sql`, `0036_partner_feed_baselines.sql`), running the shared
 * contract plus `America/New_York` TimeZone UTC verification.
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[optimise postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

const UTC_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';

async function createBrokenViews(
  pool: Pool,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`
    CREATE VIEW "${brokenSchema}".offers AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::bigint AS offer_id,
           0::bigint AS merchant_id,
           ''::text AS offer_name,
           ''::text AS source,
           ''::text AS fee_mode,
           ''::text AS brand_id,
           ''::text AS status,
           false AS disabled,
           ''::text AS partner_availability,
           true AS cashback_allowed,
           ''::text AS currency,
           ''::text AS cap_currency,
           0::numeric AS max_cap,
           0::numeric AS upsize_max_cap,
           '{}'::jsonb AS partner_currency_held
    WHERE (1 / 0) = 0
  `);
  await pool.query(`
    CREATE VIEW "${brokenSchema}".deeplinks AS
    SELECT (1 / 0)::text AS id,
           ''::text AS source,
           ''::text AS source_kind,
           ''::text AS user_id,
           ''::text AS user_id_kind,
           0::bigint AS offer_id,
           ''::text AS offer_id_kind,
           0::bigint AS merchant_id,
           ''::text AS destination_hash,
           ''::text AS destination_hash_kind,
           ''::text AS deeplink,
           ''::text AS destination_url,
           ''::text AS destination_url_kind,
           ARRAY[]::timestamptz[] AS click_date,
           ''::text AS click_date_kind
    WHERE (1 / 0) = 0
  `);
  await pool.query(`
    CREATE VIEW "${brokenSchema}".fee_rates AS
    SELECT 1::bigint AS row_id,
           (1 / 0)::numeric AS system,
           ''::text AS system_kind,
           ''::text AS system_raw
    WHERE (1 / 0) = 0
  `);
  await pool.query(`
    CREATE VIEW "${brokenSchema}".partner_feed_baselines AS
    SELECT ''::text AS id,
           (1 / 0)::double precision AS last_good_count,
           now() AS last_good_at,
           0::double precision AS last_refused_count,
           now() AS last_refused_at,
           ''::text AS last_refused_why
    WHERE (1 / 0) = 0
  `);
}

function hideFaultPool(pool: Pool, step: 1 | 2 | 3): Pool {
  let writes = 0;
  return new Proxy(pool, {
    get(target, prop, receiver) {
      if (prop === 'query') {
        return async (...args: unknown[]) => {
          const sqlText =
            typeof args[0] === 'string'
              ? args[0]
              : ((args[0] as { text?: string } | undefined)?.text ?? '');
          if (/^\s*UPDATE\b/i.test(sqlText)) {
            writes += 1;
            if (writes === step) {
              throw new Error(`hide-${step}`);
            }
          }
          return (target.query as (...a: unknown[]) => unknown).apply(
            target,
            args,
          );
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

function toIso(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) return value.toISOString();
  return new Date(String(value)).toISOString();
}

function reviveHeldJson(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const obj = { ...(raw as Record<string, unknown>) };
  for (const key of ['since', 'entry_at', 'reported_at']) {
    if (typeof obj[key] === 'string') {
      const d = new Date(obj[key] as string);
      if (!Number.isNaN(d.getTime())) obj[key] = d;
    }
  }
  return obj;
}

type OfferInspectSqlRow = {
  id: string;
  offer_id: string | null;
  merchant_id: string | null;
  offer_name: string | null;
  provider_external_id: string | null;
  status: string | null;
  disabled: boolean | null;
  partner_availability: string | null;
  cashback_allowed: boolean | null;
  source: string | null;
  sync_mode: string | null;
  fee_mode: string | null;
  brand_id: string | null;
  currency: string | null;
  cap_currency: string | null;
  max_cap: string | null;
  upsize_max_cap: string | null;
  partner_currency_held: unknown;
  partner_last_synced_at: string | null;
  partner_last_sync_state: string | null;
  partner_last_sync_error: string | null;
  partner_hidden_reason: string | null;
  partner_hidden_at: string | null;
  partner_hidden_by_type: string | null;
  partner_hidden_by_id: string | null;
  partner_hidden_by_label: string | null;
  partner_hidden_was_live: boolean | null;
};

type BaselineInspectSqlRow = {
  id: string;
  last_good_count: number | null;
  last_good_at: string | null;
  last_refused_count: number | null;
  last_refused_at: string | null;
  last_refused_why: string | null;
};

type LinkInspectSqlRow = {
  id: string;
  source: string | null;
  user_id: string | null;
  offer_id: string | null;
  merchant_id: string | null;
  destination_hash: string | null;
  deeplink: string | null;
  destination_url: string | null;
  click_date: string[] | null;
};

describePostgres('PostgresOptimiseAdapter on PostgreSQL 19 (#6397)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('optapp');
    brokenSchema = await server.createSchema('optbroken');
    pool = server.newPool(4);
    await applyMigrationFile(pool, '0005_core_users.sql', schema);
    await applyMigrationFile(pool, '0033_offers.sql', schema);
    await applyMigrationFile(pool, '0027_deeplinks.sql', schema);
    await applyMigrationFile(pool, '0034_fee_rates.sql', schema);
    await applyMigrationFile(pool, '0036_partner_feed_baselines.sql', schema);
    await createBrokenViews(pool, brokenSchema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  const offersTable = () => pgTable('offers', schema);
  const deeplinksTable = () => pgTable('deeplinks', schema);
  const feeRatesTable = () => pgTable('fee_rates', schema);
  const baselinesTable = () => pgTable('partner_feed_baselines', schema);

  const seedOffer = async (doc: Record<string, unknown>) => {
    await toPgExecutor(pool).execute(pgSql`
      INSERT INTO ${offersTable()} (
        id, offer_id, merchant_id, offer_name, provider_external_id,
        status, disabled, partner_availability, cashback_allowed,
        source, sync_mode, fee_mode, brand_id, currency, cap_currency,
        max_cap, upsize_max_cap, partner_currency_held,
        partner_last_synced_at, partner_last_sync_state, partner_last_sync_error,
        partner_hidden_reason, partner_hidden_at, partner_hidden_by_type,
        partner_hidden_by_id, partner_hidden_by_label, partner_hidden_was_live
      ) VALUES (
        ${String(doc._id).toLowerCase()},
        ${doc.offer_id == null ? null : String(doc.offer_id)}::bigint,
        ${doc.merchant_id == null ? null : String(doc.merchant_id)}::bigint,
        ${typeof doc.offer_name === 'string' ? doc.offer_name : null},
        ${typeof doc.provider_external_id === 'string' ? doc.provider_external_id : null},
        ${typeof doc.status === 'string' ? doc.status : null},
        ${typeof doc.disabled === 'boolean' ? doc.disabled : null},
        ${typeof doc.partner_availability === 'string' ? doc.partner_availability : null},
        ${typeof doc.cashback_allowed === 'boolean' ? doc.cashback_allowed : null},
        ${typeof doc.source === 'string' ? doc.source : null},
        ${typeof doc.sync_mode === 'string' ? doc.sync_mode : null},
        ${typeof doc.fee_mode === 'string' ? doc.fee_mode : null},
        ${typeof doc.brand_id === 'string' ? doc.brand_id : null},
        ${typeof doc.currency === 'string' ? doc.currency : null},
        ${typeof doc.cap_currency === 'string' ? doc.cap_currency : null},
        ${doc.max_cap == null ? null : String(doc.max_cap)}::numeric,
        ${doc.upsize_max_cap == null ? null : String(doc.upsize_max_cap)}::numeric,
        ${doc.partner_currency_held != null ? JSON.stringify(doc.partner_currency_held) : null}::jsonb,
        ${toIso(doc.partner_last_synced_at)}::timestamptz,
        ${typeof doc.partner_last_sync_state === 'string' ? doc.partner_last_sync_state : null},
        ${typeof doc.partner_last_sync_error === 'string' ? doc.partner_last_sync_error : null},
        ${typeof doc.partner_hidden_reason === 'string' ? doc.partner_hidden_reason : null},
        ${toIso(doc.partner_hidden_at)}::timestamptz,
        ${typeof doc.partner_hidden_by_type === 'string' ? doc.partner_hidden_by_type : null},
        ${typeof doc.partner_hidden_by_id === 'string' ? doc.partner_hidden_by_id : null},
        ${typeof doc.partner_hidden_by_label === 'string' ? doc.partner_hidden_by_label : null},
        ${typeof doc.partner_hidden_was_live === 'boolean' ? doc.partner_hidden_was_live : null}
      )
    `);
  };

  const seedBaseline = async (doc: Record<string, unknown>) => {
    await toPgExecutor(pool).execute(pgSql`
      INSERT INTO ${baselinesTable()} (
        id, last_good_count, last_good_at,
        last_refused_count, last_refused_at, last_refused_why
      ) VALUES (
        ${String(doc._id)},
        ${typeof doc.last_good_count === 'number' ? doc.last_good_count : null},
        ${toIso(doc.last_good_at)}::timestamptz,
        ${typeof doc.last_refused_count === 'number' ? doc.last_refused_count : null},
        ${toIso(doc.last_refused_at)}::timestamptz,
        ${typeof doc.last_refused_why === 'string' ? doc.last_refused_why : null}
      )
    `);
  };

  const seedLink = async (doc: Record<string, unknown>) => {
    const clickDates = Array.isArray(doc.click_date)
      ? doc.click_date.map((d) => toIso(d)!)
      : null;
    const source = typeof doc.source === 'string' ? doc.source : null;
    const userId =
      typeof doc.user_id === 'string' ? doc.user_id.toLowerCase() : null;
    const hasOfferId = doc.offer_id !== undefined && doc.offer_id !== null;
    const hasHash = typeof doc.destination_hash === 'string';
    const hasDestUrl = typeof doc.destination_url === 'string';

    await toPgExecutor(pool).execute(pgSql`
      INSERT INTO ${deeplinksTable()} (
        id,
        source, source_kind,
        user_id, user_id_kind,
        offer_id, offer_id_kind,
        merchant_id,
        destination_hash, destination_hash_kind,
        deeplink,
        destination_url, destination_url_kind,
        click_date, click_date_kind
      ) VALUES (
        ${String(doc._id).toLowerCase()},
        ${source}, ${source !== null ? 'string' : null},
        ${userId}, ${userId !== null ? 'objectid' : null},
        ${hasOfferId ? String(doc.offer_id) : null}::bigint,
        ${hasOfferId ? 'number' : null},
        ${doc.merchant_id == null ? null : String(doc.merchant_id)}::bigint,
        ${hasHash ? String(doc.destination_hash) : null},
        ${hasHash ? 'string' : null},
        ${typeof doc.deeplink === 'string' ? doc.deeplink : null},
        ${hasDestUrl ? String(doc.destination_url) : null},
        ${hasDestUrl ? 'string' : null},
        ${clickDates}::timestamptz[],
        ${clickDates !== null ? 'array' : null}
      )
    `);
  };

  const seedFee = async (doc: Record<string, unknown>) => {
    const id = new Types.ObjectId().toHexString();
    const hasSys = typeof doc.system === 'number';
    await toPgExecutor(pool).execute(pgSql`
      INSERT INTO ${feeRatesTable()} (
        id, system, system_stored, system_kind
      ) VALUES (
        ${id},
        ${hasSys ? String(doc.system) : null}::numeric,
        ${hasSys ? true : null},
        ${hasSys ? 'number' : null}
      )
    `);
  };

  const inspectOffers = async (): Promise<Record<string, unknown>[]> => {
    const rows = await toPgExecutor(pool).query<OfferInspectSqlRow>(pgSql`
      SELECT id,
             offer_id,
             merchant_id,
             offer_name,
             provider_external_id,
             status,
             disabled,
             partner_availability,
             cashback_allowed,
             source,
             sync_mode,
             fee_mode,
             brand_id,
             currency,
             cap_currency,
             max_cap,
             upsize_max_cap,
             partner_currency_held,
             to_char(partner_last_synced_at AT TIME ZONE 'UTC', ${UTC_FORMAT}) AS partner_last_synced_at,
             partner_last_sync_state,
             partner_last_sync_error,
             partner_hidden_reason,
             to_char(partner_hidden_at AT TIME ZONE 'UTC', ${UTC_FORMAT}) AS partner_hidden_at,
             partner_hidden_by_type,
             partner_hidden_by_id,
             partner_hidden_by_label,
             partner_hidden_was_live
        FROM ${offersTable()}
       ORDER BY id COLLATE "C" ASC
    `);
    return rows.map((row) => {
      const out: Record<string, unknown> = { _id: row.id };
      if (row.offer_id !== null) out.offer_id = Number(row.offer_id);
      if (row.merchant_id !== null) out.merchant_id = Number(row.merchant_id);
      if (row.offer_name !== null) out.offer_name = row.offer_name;
      if (row.provider_external_id !== null) {
        out.provider_external_id = row.provider_external_id;
      }
      if (row.status !== null) out.status = row.status;
      if (row.disabled !== null) out.disabled = row.disabled;
      if (row.partner_availability !== null) {
        out.partner_availability = row.partner_availability;
      }
      out.cashback_allowed = row.cashback_allowed;
      if (row.source !== null) out.source = row.source;
      if (row.sync_mode !== null) out.sync_mode = row.sync_mode;
      if (row.fee_mode !== null) out.fee_mode = row.fee_mode;
      if (row.brand_id !== null) out.brand_id = row.brand_id;
      if (row.currency !== null) out.currency = row.currency;
      if (row.cap_currency !== null) out.cap_currency = row.cap_currency;
      if (row.max_cap !== null) out.max_cap = Number(row.max_cap);
      if (row.upsize_max_cap !== null) {
        out.upsize_max_cap = Number(row.upsize_max_cap);
      }
      if (row.partner_currency_held !== null) {
        out.partner_currency_held = reviveHeldJson(row.partner_currency_held);
      }
      if (row.partner_last_synced_at !== null) {
        out.partner_last_synced_at = new Date(row.partner_last_synced_at);
      }
      if (row.partner_last_sync_state !== null) {
        out.partner_last_sync_state = row.partner_last_sync_state;
      }
      out.partner_last_sync_error = row.partner_last_sync_error;
      if (row.partner_hidden_reason !== null) {
        out.partner_hidden_reason = row.partner_hidden_reason;
      }
      if (row.partner_hidden_at !== null) {
        out.partner_hidden_at = new Date(row.partner_hidden_at);
      }
      if (row.partner_hidden_by_type !== null) {
        out.partner_hidden_by_type = row.partner_hidden_by_type;
      }
      if (row.partner_hidden_by_id !== null) {
        out.partner_hidden_by_id = row.partner_hidden_by_id;
      }
      if (row.partner_hidden_by_label !== null) {
        out.partner_hidden_by_label = row.partner_hidden_by_label;
      }
      if (row.partner_hidden_was_live !== null) {
        out.partner_hidden_was_live = row.partner_hidden_was_live;
      }
      return out;
    });
  };

  const inspectBaselines = async (): Promise<Record<string, unknown>[]> => {
    const rows = await toPgExecutor(pool).query<BaselineInspectSqlRow>(pgSql`
      SELECT id,
             last_good_count,
             to_char(last_good_at AT TIME ZONE 'UTC', ${UTC_FORMAT}) AS last_good_at,
             last_refused_count,
             to_char(last_refused_at AT TIME ZONE 'UTC', ${UTC_FORMAT}) AS last_refused_at,
             last_refused_why
        FROM ${baselinesTable()}
       ORDER BY id COLLATE "C" ASC
    `);
    return rows.map((row) => {
      const out: Record<string, unknown> = { _id: row.id };
      if (row.last_good_count !== null) {
        out.last_good_count = row.last_good_count;
      }
      if (row.last_good_at !== null) {
        out.last_good_at = new Date(row.last_good_at);
      }
      if (row.last_refused_count !== null) {
        out.last_refused_count = row.last_refused_count;
      }
      if (row.last_refused_at !== null) {
        out.last_refused_at = new Date(row.last_refused_at);
      }
      if (row.last_refused_why !== null) {
        out.last_refused_why = row.last_refused_why;
      }
      return out;
    });
  };

  const inspectLinks = async (): Promise<Record<string, unknown>[]> => {
    const rows = await toPgExecutor(pool).query<LinkInspectSqlRow>(pgSql`
      SELECT id,
             source,
             user_id,
             offer_id,
             merchant_id,
             destination_hash,
             deeplink,
             destination_url,
             ARRAY(
               SELECT to_char(x AT TIME ZONE 'UTC', ${UTC_FORMAT})
                 FROM unnest(click_date) AS t(x)
             ) AS click_date
        FROM ${deeplinksTable()}
       ORDER BY id COLLATE "C" ASC
    `);
    return rows.map((row) => {
      const out: Record<string, unknown> = { _id: row.id };
      if (row.source !== null) out.source = row.source;
      if (row.user_id !== null) out.user_id = row.user_id;
      if (row.offer_id !== null) out.offer_id = Number(row.offer_id);
      if (row.merchant_id !== null) out.merchant_id = Number(row.merchant_id);
      if (row.destination_hash !== null) {
        out.destination_hash = row.destination_hash;
      }
      if (row.deeplink !== null) out.deeplink = row.deeplink;
      if (row.destination_url !== null) {
        out.destination_url = row.destination_url;
      }
      if (row.click_date !== null) {
        out.click_date = row.click_date.map((iso) => new Date(iso));
      }
      return out;
    });
  };

  describeOptimisePortContract('PostgreSQL', () => ({
    port: () => new PostgresOptimiseAdapter(pool, { schema }),
    reset: async () => {
      await toPgExecutor(pool).execute(
        pgSql`TRUNCATE ${offersTable()}, ${deeplinksTable()}, ${baselinesTable()}, ${feeRatesTable()}`,
      );
    },
    seedOffer,
    seedBaseline,
    seedLink,
    seedFee,
    offers: inspectOffers,
    baselines: inspectBaselines,
    links: inspectLinks,
    broken: (fault: OptimiseStoreFault) => {
      if (fault === 'hide-1' || fault === 'hide-2' || fault === 'hide-3') {
        const step = Number(fault.slice(-1)) as 1 | 2 | 3;
        return new PostgresOptimiseAdapter(pool, {
          schema,
          offerPool: hideFaultPool(pool, step),
        });
      }
      return new PostgresOptimiseAdapter(pool, { schema: brokenSchema });
    },
    absentFeePort: () =>
      new PostgresOptimiseAdapter(pool, { schema, feeRatePool: null }),
    absentBaselinePort: () =>
      new PostgresOptimiseAdapter(pool, { schema, baselinePool: null }),
    supportsNonHexBrandId: false,
  }));

  describeZones(
    `OptimisePort on PostgreSQL with server TimeZone=${ZONE}`,
    () => {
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

      it('stores and reads sync and verdict timestamps in exact UTC', async () => {
        await toPgExecutor(zonePool).execute(
          pgSql`TRUNCATE ${offersTable()}, ${baselinesTable()}`,
        );
        const port = new PostgresOptimiseAdapter(zonePool, { schema });
        const syncAt = new Date('2026-11-17T05:00:00.123Z');
        await port.upsertCampaign(9001, {
          $set: {
            offer_name: 'TZ Optimise',
            source: 'optimise',
            partner_last_synced_at: syncAt,
            partner_last_sync_state: 'succeeded',
          },
          $setOnInsert: { offer_id: 9001 },
        });
        const offerRow = await port.readOfferForSync(
          9001,
          '_id partner_last_synced_at',
        );
        expect(offerRow?.partner_last_synced_at).toEqual(syncAt);

        const verdictAt = new Date('2026-11-17T08:15:30.456Z');
        await port.recordFeedVerdict(
          { hide: true, feedCount: 12, baselineCount: 10 },
          verdictAt,
        );
        const baselines = await inspectBaselines();
        expect(baselines[0]?.last_good_at).toEqual(verdictAt);
      });
    },
  );
});
