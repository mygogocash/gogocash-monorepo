import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import type { PgConnection } from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeOfferCashbackAllowedPortContract,
  type OfferCashbackAllowedContractHarness,
} from './offer-cashback-allowed.port.contract';
import { PostgresOfferCashbackAllowedAdapter } from './offer-cashback-allowed.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[offer-cashback-allowed postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

function harness(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): OfferCashbackAllowedContractHarness {
  return {
    port: () => new PostgresOfferCashbackAllowedAdapter(pool, schema),
    reset: async () => {
      await pool.query(`TRUNCATE "${schema}".offers`);
    },
    insertOffer: async (doc) => {
      const id = new Types.ObjectId().toHexString();
      const hasProvider = Object.prototype.hasOwnProperty.call(
        doc,
        'provider_offer_id',
      );
      const rawProv = doc.provider_offer_id;
      const numericProv =
        typeof rawProv === 'number' && Number.isSafeInteger(rawProv)
          ? String(rawProv)
          : null;
      const provKind = !hasProvider
        ? null
        : numericProv !== null
          ? null
          : rawProv === null
            ? 'null'
            : typeof rawProv === 'string'
              ? 'string'
              : 'json';
      const provRaw =
        hasProvider && numericProv === null && rawProv !== null
          ? JSON.stringify(rawProv)
          : null;

      await pool.query(
        `INSERT INTO "${schema}".offers (
           id, offer_id, source, provider_offer_id,
           provider_offer_id_kind, provider_offer_id_raw, cashback_allowed
         ) VALUES (
           $1, $2::bigint, $3, $4::bigint,
           $5, $6::jsonb, $7
         )`,
        [
          id,
          typeof doc.offer_id === 'number' ? String(doc.offer_id) : null,
          typeof doc.source === 'string' ? doc.source : null,
          numericProv,
          provKind,
          provRaw,
          typeof doc.cashback_allowed === 'boolean'
            ? doc.cashback_allowed
            : null,
        ],
      );
    },
    storedOffers: async () => {
      const result = await pool.query<{
        id: string;
        offer_id: string | null;
        source: string | null;
        provider_offer_id: string | null;
        provider_offer_id_kind: string | null;
        provider_offer_id_raw: unknown;
        cashback_allowed: boolean | null;
      }>(
        `SELECT id, offer_id::text, source,
                provider_offer_id::text, provider_offer_id_kind,
                provider_offer_id_raw, cashback_allowed
         FROM "${schema}".offers`,
      );
      return result.rows.map((r) => {
        const out: Record<string, unknown> = { _id: r.id };
        if (r.offer_id !== null) out.offer_id = Number(r.offer_id);
        if (r.source !== null) out.source = r.source;
        if (r.provider_offer_id !== null) {
          out.provider_offer_id = Number(r.provider_offer_id);
        } else if (r.provider_offer_id_kind === 'null') {
          out.provider_offer_id = null;
        } else if (r.provider_offer_id_raw !== null) {
          out.provider_offer_id = r.provider_offer_id_raw;
        }
        if (r.cashback_allowed !== null) {
          out.cashback_allowed = r.cashback_allowed;
        }
        return out;
      });
    },
    brokenPort: () =>
      new PostgresOfferCashbackAllowedAdapter(
        pool as unknown as PgConnection,
        brokenSchema,
      ),
  };
}

describePostgres('PostgresOfferCashbackAllowedAdapter on PostgreSQL', () => {
  jest.setTimeout(60_000);
  let server: TestPostgres;
  let pool: Pool;
  const schema = `cashback_allowed_${process.pid}_${Date.now()}`;
  const brokenSchema = `${schema}_broken`;

  beforeAll(async () => {
    server = await startTestPostgres();
    pool = server.newPool();
    await pool.query(`CREATE SCHEMA "${schema}"`);
    await applyAllMigrations(pool, schema);
    await pool.query(`CREATE SCHEMA "${brokenSchema}"`);
    await pool.query(
      `CREATE VIEW "${brokenSchema}".offers AS
       SELECT id, offer_id, source, provider_offer_id,
              provider_offer_id_kind, provider_offer_id_raw, cashback_allowed
       FROM "${schema}".offers
       WHERE (1 / 0) = 0`,
    );
  });

  afterAll(async () => {
    await pool
      ?.query(`DROP SCHEMA IF EXISTS "${brokenSchema}" CASCADE`)
      .catch(() => undefined);
    await pool
      ?.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`)
      .catch(() => undefined);
    await server?.stop();
  });

  describeOfferCashbackAllowedPortContract('PostgreSQL', () =>
    harness(pool, schema, brokenSchema),
  );

  describeZones(`with the database TimeZone ${ZONE}`, () => {
    let zonePool: Pool;
    let database: string;
    const previousTz = process.env.TZ;

    beforeAll(async () => {
      const current = await pool.query(
        'SELECT quote_ident(current_database()) AS name',
      );
      database = (current.rows[0] as { name: string }).name;
      await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
      process.env.TZ = ZONE;
      zonePool = server.newPool();
    });

    afterAll(async () => {
      if (previousTz === undefined) delete process.env.TZ;
      else process.env.TZ = previousTz;
      await server
        .newPool(1)
        .query(`ALTER DATABASE ${database} RESET TimeZone`);
    });

    describeOfferCashbackAllowedPortContract(`PostgreSQL, ${ZONE}`, () =>
      harness(zonePool, schema, brokenSchema),
    );
  });
});
