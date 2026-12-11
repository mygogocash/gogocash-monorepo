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

import { PostgresCustomerBillingAccountAdapter } from './customer-billing-account.postgres.adapter';
import { describeCustomerBillingPortContracts } from './customer-billing.port.contract';
import { GOGOPASS_BILLING_LEDGER_REQUIRED_INDEXES } from './gogopass-billing-ledger.contract';
import { PostgresGoGoPassBillingLedgerAdapter } from './gogopass-billing-ledger.postgres.adapter';
import { PostgresGoGoPassBillingMemberDataAdapter } from './gogopass-billing-member-data.postgres.adapter';
import { gogopassIndexMatches } from './gogopass-index.contract';

/**
 * PostgreSQL 19 contract spec for `CustomerBillingAccountPort`,
 * `GoGoPassBillingLedgerPort`, and `GoGoPassBillingMemberDataPort`
 * against `0005_core_users.sql` and `0042_gogopass_billing.sql`.
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[customer-billing postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;
const utc = (col: string) =>
  `to_char(${col} AT TIME ZONE 'UTC', ${UTC_FMT}) AS ${col}`;

function oidHex(value: unknown): string {
  if (value instanceof Types.ObjectId) return value.toHexString();
  return String(value);
}

function isoOrNull(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) return value.toISOString();
  return new Date(String(value)).toISOString();
}

async function createBrokenViews(
  pool: Pool,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`
    CREATE VIEW "${brokenSchema}".users AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS email,
           (1 / 0)::text AS revenuecat_app_user_id,
           now() AS deletion_requested_at,
           now() AS anonymized_at
    WHERE (1 / 0) = 0;

    CREATE VIEW "${brokenSchema}".gogopass_billing_events AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS provider,
           (1 / 0)::text AS verification,
           (1 / 0)::text AS event_id,
           (1 / 0)::text AS provider_event_type,
           (1 / 0)::text AS event_type,
           (1 / 0)::text AS store,
           (1 / 0)::text AS store_transaction_id,
           (1 / 0)::text AS original_transaction_id,
           (1 / 0)::text AS product_id,
           (1 / 0)::text AS new_product_id,
           (1 / 0)::text AS period_type,
           (1 / 0)::text AS environment,
           false AS environment_is_null,
           (1 / 0)::numeric AS price_minor,
           false AS price_minor_is_null,
           (1 / 0)::text AS currency,
           (1 / 0)::text AS reason,
           false AS is_family_share,
           now() AS purchased_at,
           false AS purchased_at_is_null,
           now() AS expires_at,
           now() AS observed_at,
           now() AS received_at,
           (1 / 0)::text AS app_user_id,
           (1 / 0)::text AS user_id,
           false AS user_id_is_null,
           now() AS created_at,
           0::int AS version
    WHERE (1 / 0) = 0;
  `);
}

function harness(
  getPool: () => Pool,
  getSchema: () => string,
  getBrokenSchema: () => string,
) {
  return {
    accountPort: () =>
      new PostgresCustomerBillingAccountAdapter(getPool(), getSchema()),
    ledgerPort: () =>
      new PostgresGoGoPassBillingLedgerAdapter(getPool(), getSchema()),
    memberDataPort: () =>
      new PostgresGoGoPassBillingMemberDataAdapter(getPool(), getSchema()),
    brokenAccountPort: () =>
      new PostgresCustomerBillingAccountAdapter(getPool(), getBrokenSchema()),
    brokenLedgerPort: () =>
      new PostgresGoGoPassBillingLedgerAdapter(getPool(), getBrokenSchema()),
    brokenMemberDataPort: () =>
      new PostgresGoGoPassBillingMemberDataAdapter(
        getPool(),
        getBrokenSchema(),
      ),
    reset: async () => {
      await getPool().query(
        `TRUNCATE "${getSchema()}".user_mycashback_links, "${getSchema()}".users, "${getSchema()}".gogopass_billing_events`,
      );
    },
    storeMembers: async (...rows: Record<string, unknown>[]) => {
      const pool = getPool();
      const schema = getSchema();
      for (const row of rows) {
        await pool.query(
          `INSERT INTO "${schema}".users (
             id, id_firebase, email, username, market,
             revenuecat_app_user_id, membership_tier,
             deletion_requested_at, anonymized_at
           ) VALUES (
             $1, $2, $3, $4, $5, $6, $7, $8::timestamptz, $9::timestamptz
           )`,
          [
            oidHex(row._id),
            row.id_firebase ?? `fb-${oidHex(row._id)}`,
            row.email ?? null,
            row.username ?? null,
            row.market ?? null,
            row.revenuecat_app_user_id ?? null,
            row.membership_tier ?? null,
            isoOrNull(row.deletion_requested_at),
            isoOrNull(row.anonymized_at),
          ],
        );
      }
    },
    prepareLedger: async () => undefined,
    storeLedgerRows: async (...rows: Record<string, unknown>[]) => {
      const pool = getPool();
      const schema = getSchema();
      for (const row of rows) {
        const has = (k: string) =>
          Object.prototype.hasOwnProperty.call(row, k) && row[k] === null;
        await pool.query(
          `INSERT INTO "${schema}".gogopass_billing_events (
             id, provider, verification, event_id, provider_event_type,
             event_type, store, store_transaction_id, original_transaction_id,
             product_id, new_product_id, period_type, environment,
             environment_is_null, price_minor, price_minor_is_null,
             currency, reason, is_family_share, purchased_at,
             purchased_at_is_null, expires_at, observed_at, received_at,
             app_user_id, user_id, user_id_is_null
           ) VALUES (
             $1, $2, $3, $4, $5,
             $6, $7, $8, $9,
             $10, $11, $12, $13,
             $14, $15::numeric, $16,
             $17, $18, $19, $20::timestamptz,
             $21, $22::timestamptz, $23::timestamptz, $24::timestamptz,
             $25, $26, $27
           )`,
          [
            row._id ? oidHex(row._id) : new Types.ObjectId().toHexString(),
            row.provider ?? null,
            row.verification ?? null,
            row.event_id,
            row.provider_event_type ?? null,
            row.event_type ?? null,
            row.store ?? null,
            row.store_transaction_id ?? null,
            row.original_transaction_id ?? null,
            row.product_id ?? null,
            row.new_product_id ?? null,
            row.period_type ?? null,
            row.environment ?? null,
            has('environment') ? true : null,
            row.price_minor === undefined || row.price_minor === null
              ? null
              : String(row.price_minor),
            has('price_minor') ? true : null,
            row.currency ?? null,
            row.reason ?? null,
            row.is_family_share ?? null,
            isoOrNull(row.purchased_at),
            has('purchased_at') ? true : null,
            isoOrNull(row.expires_at),
            isoOrNull(row.observed_at),
            isoOrNull(row.received_at),
            row.app_user_id ?? null,
            row.user_id === undefined || row.user_id === null
              ? null
              : oidHex(row.user_id),
            has('user_id') ? true : null,
          ],
        );
      }
    },
    ledgerRows: async () => {
      const res = await getPool().query(
        `SELECT provider, verification, event_id, provider_event_type,
                event_type, store, store_transaction_id, original_transaction_id,
                product_id, new_product_id, period_type, environment,
                environment_is_null, price_minor::text AS price_minor,
                price_minor_is_null, currency, reason, is_family_share,
                ${utc('purchased_at')}, purchased_at_is_null,
                ${utc('expires_at')}, ${utc('observed_at')}, ${utc('received_at')},
                app_user_id, user_id, user_id_is_null
         FROM "${getSchema()}".gogopass_billing_events
         ORDER BY id`,
      );
      return res.rows.map((r) => {
        const out: Record<string, unknown> = {};
        if (r.provider !== null) out.provider = r.provider;
        if (r.verification !== null) out.verification = r.verification;
        out.event_id = r.event_id;
        if (r.provider_event_type !== null) {
          out.provider_event_type = r.provider_event_type;
        }
        if (r.event_type !== null) out.event_type = r.event_type;
        if (r.store !== null) out.store = r.store;
        if (r.store_transaction_id !== null) {
          out.store_transaction_id = r.store_transaction_id;
        }
        if (r.original_transaction_id !== null) {
          out.original_transaction_id = r.original_transaction_id;
        }
        if (r.product_id !== null) out.product_id = r.product_id;
        if (r.new_product_id !== null) out.new_product_id = r.new_product_id;
        if (r.period_type !== null) out.period_type = r.period_type;
        if (r.environment !== null) {
          out.environment = r.environment;
        } else if (r.environment_is_null === true) {
          out.environment = null;
        }
        if (r.price_minor !== null) {
          out.price_minor = Number(r.price_minor);
        } else if (r.price_minor_is_null === true) {
          out.price_minor = null;
        }
        if (r.currency !== null) out.currency = r.currency;
        if (r.reason !== null) out.reason = r.reason;
        if (r.is_family_share !== null) out.is_family_share = r.is_family_share;
        if (r.purchased_at !== null) {
          out.purchased_at = new Date(r.purchased_at);
        } else if (r.purchased_at_is_null === true) {
          out.purchased_at = null;
        }
        if (r.expires_at !== null) out.expires_at = new Date(r.expires_at);
        if (r.observed_at !== null) out.observed_at = new Date(r.observed_at);
        if (r.received_at !== null) out.received_at = new Date(r.received_at);
        if (r.app_user_id !== null) out.app_user_id = r.app_user_id;
        if (r.user_id !== null) {
          out.user_id = new Types.ObjectId(r.user_id);
        } else if (r.user_id_is_null === true) {
          out.user_id = null;
        }
        return out;
      });
    },
    prepareCollection: async () => undefined,
  };
}

describePostgres(
  'customer-billing account, ledger & member-data adapters on PostgreSQL 19',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let schema: string;
    let emptySchema: string;
    let brokenSchema: string;
    let pool: Pool;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('cbmain');
      emptySchema = await server.createSchema('cbempty');
      brokenSchema = await server.createSchema('cbbroken');
      pool = server.newPool(4);
      await applyAllMigrations(pool, schema);
      await createBrokenViews(pool, brokenSchema);
    });

    afterAll(async () => {
      await server?.stop();
    });

    describeCustomerBillingPortContracts(
      'PostgreSQL',
      () =>
        harness(
          () => pool,
          () => schema,
          () => brokenSchema,
        ),
      {
        omitReadinessPort: true,
        omitUsersNullMarkers: true,
        rejectNonObjectIdUsers: true,
        omitDynamicLedgerIndexPrep: true,
      },
    );

    describe('PostgreSQL-specific checks', () => {
      it('refuses invalid schema names across all three adapters', () => {
        const stub = {} as PgConnection;
        expect(
          () => new PostgresCustomerBillingAccountAdapter(stub, 'bad"; DROP'),
        ).toThrow(/schema/i);
        expect(
          () => new PostgresGoGoPassBillingLedgerAdapter(stub, 'bad"; DROP'),
        ).toThrow(/schema/i);
        expect(
          () =>
            new PostgresGoGoPassBillingMemberDataAdapter(stub, 'bad"; DROP'),
        ).toThrow(/schema/i);
      });

      it('listLedgerIndexes returns missing on an empty schema, matches all 4 0042 indexes after migration, and rejects when broken', async () => {
        const emptyLedger = new PostgresGoGoPassBillingLedgerAdapter(
          pool,
          emptySchema,
        );
        await expect(emptyLedger.listLedgerIndexes()).resolves.toBe('missing');

        const liveLedger = new PostgresGoGoPassBillingLedgerAdapter(
          pool,
          schema,
        );
        const listed = await liveLedger.listLedgerIndexes();
        expect(Array.isArray(listed)).toBe(true);
        if (Array.isArray(listed)) {
          for (const required of GOGOPASS_BILLING_LEDGER_REQUIRED_INDEXES) {
            expect(
              listed.some((index) => gogopassIndexMatches(index, required)),
            ).toBe(true);
          }
        }

        const brokenLedger = new PostgresGoGoPassBillingLedgerAdapter(
          pool,
          brokenSchema,
        );
        await expect(brokenLedger.listLedgerIndexes()).rejects.toBeDefined();
      });
    });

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
        zonePool = server.newPool(4);
      });

      afterAll(async () => {
        if (previousTz === undefined) delete process.env.TZ;
        else process.env.TZ = previousTz;
        await server
          .newPool(1)
          .query(`ALTER DATABASE ${database} RESET TimeZone`);
      });

      describeCustomerBillingPortContracts(
        `PostgreSQL, ${ZONE}`,
        () =>
          harness(
            () => zonePool,
            () => schema,
            () => brokenSchema,
          ),
        {
          omitReadinessPort: true,
          omitUsersNullMarkers: true,
          rejectNonObjectIdUsers: true,
          omitDynamicLedgerIndexPrep: true,
        },
      );
    });
  },
);
