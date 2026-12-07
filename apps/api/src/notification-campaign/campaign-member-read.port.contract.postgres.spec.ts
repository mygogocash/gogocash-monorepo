import { Types } from 'mongoose';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import type { PgConnection } from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeCampaignMemberReadPortContract,
  type CampaignMemberReadContractHarness,
} from './campaign-member-read.port.contract';
import { PostgresCampaignMemberReadAdapter } from './campaign-member-read.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[campaign-member-read postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

type Pool = ReturnType<TestPostgres['newPool']>;

const USERS_TABLE = 'users';
const PREFS_TABLE = 'notification_preferences';
const DEVICES_TABLE = 'push_devices';
const DEFAULT_DEVICE_AT = '2026-11-20T03:04:05.000Z';

function asHex(value: unknown): string {
  if (value instanceof Types.ObjectId) return value.toHexString();
  if (typeof value === 'string') return value;
  return new Types.ObjectId().toHexString();
}

function asIsoOrNull(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') return value;
  return null;
}

function harness(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): CampaignMemberReadContractHarness {
  return {
    supportsNonStringEmail: false,
    supportsNonBooleanPreferences: false,
    port: () => new PostgresCampaignMemberReadAdapter(pool, schema),
    reset: async () => {
      await pool.query(
        `TRUNCATE "${schema}".${DEVICES_TABLE}, "${schema}".${PREFS_TABLE}, "${schema}".${USERS_TABLE} CASCADE`,
      );
    },
    storeMembers: async (...rows) => {
      for (const row of rows) {
        const id = row._id.toHexString();
        const idFirebase =
          typeof row.id_firebase === 'string' ? row.id_firebase : `fb-${id}`;
        await pool.query(
          `INSERT INTO "${schema}".${USERS_TABLE} (
             id, id_firebase, market, email, email_verified,
             locale, country, membership_tier, disabled, anonymized_at,
             username, mobile, id_password
           ) VALUES (
             $1, $2, $3, $4, $5,
             $6, $7, $8, $9, $10::timestamptz,
             $11, $12, $13
           )`,
          [
            id,
            idFirebase,
            typeof row.market === 'string' ? row.market : null,
            typeof row.email === 'string' ? row.email : null,
            typeof row.email_verified === 'boolean' ? row.email_verified : null,
            typeof row.locale === 'string' ? row.locale : null,
            typeof row.country === 'string' ? row.country : null,
            typeof row.membership_tier === 'string'
              ? row.membership_tier
              : null,
            typeof row.disabled === 'boolean' ? row.disabled : null,
            asIsoOrNull(row.anonymized_at),
            typeof row.username === 'string' ? row.username : null,
            typeof row.mobile === 'string' ? `${row.mobile}-${id}` : null,
            typeof row.password === 'string' ? `${row.password}-${id}` : null,
          ],
        );
      }
    },
    storePreferences: async (...rows) => {
      for (const row of rows) {
        const id = asHex(row._id);
        const userId = asHex(row.user_id);
        await pool.query(
          `INSERT INTO "${schema}".${PREFS_TABLE} (
             id, user_id, email_enabled, line_enabled, push_enabled,
             marketing_in_app_enabled
           ) VALUES ($1, $2, $3, $4, $5, $6)`,
          [
            id,
            userId,
            typeof row.email_enabled === 'boolean' ? row.email_enabled : false,
            typeof row.line_enabled === 'boolean' ? row.line_enabled : false,
            typeof row.push_enabled === 'boolean' ? row.push_enabled : false,
            typeof row.marketing_in_app_enabled === 'boolean'
              ? row.marketing_in_app_enabled
              : null,
          ],
        );
      }
    },
    storePushDevices: async (...rows) => {
      for (const row of rows) {
        const id = asHex(row._id);
        const userId = asHex(row.user_id);
        await pool.query(
          `INSERT INTO "${schema}".${DEVICES_TABLE} (
             id, user_id, transport, token, platform, locale, last_seen_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz)`,
          [
            id,
            userId,
            typeof row.transport === 'string' ? row.transport : 'expo',
            typeof row.token === 'string' ? row.token : `tok-${id}`,
            typeof row.platform === 'string' ? row.platform : 'ios',
            typeof row.locale === 'string' ? row.locale : 'en',
            asIsoOrNull(row.last_seen_at) ?? DEFAULT_DEVICE_AT,
          ],
        );
      }
    },
    brokenPort: () => new PostgresCampaignMemberReadAdapter(pool, brokenSchema),
    isStoreDownError: (error) =>
      error instanceof Error && (error as { code?: string }).code === '22012',
  };
}

describePostgres('PostgresCampaignMemberReadAdapter on PostgreSQL', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('memberread');
    brokenSchema = await server.createSchema('memberreadbroken');
    pool = server.newPool();
    await applyAllMigrations(pool, schema);
    await pool.query(
      `CREATE VIEW "${brokenSchema}".${USERS_TABLE} AS
       SELECT ''::text AS id,
              ''::text AS market,
              ''::text AS email,
              false AS email_verified,
              ''::text AS locale,
              ''::text AS country,
              ''::text AS membership_tier,
              false AS disabled,
              now() AS anonymized_at
       WHERE (1 / 0) = 0`,
    );
    await pool.query(
      `CREATE VIEW "${brokenSchema}".${PREFS_TABLE} AS
       SELECT ''::text AS id,
              ''::text AS user_id,
              false AS email_enabled,
              false AS line_enabled,
              false AS push_enabled,
              false AS marketing_in_app_enabled
       WHERE (1 / 0) = 0`,
    );
    await pool.query(
      `CREATE VIEW "${brokenSchema}".${DEVICES_TABLE} AS
       SELECT ''::text AS id,
              ''::text AS user_id
       WHERE (1 / 0) = 0`,
    );
  });

  afterAll(async () => {
    await server?.stop();
  });

  describeCampaignMemberReadPortContract('PostgreSQL', () =>
    harness(pool, schema, brokenSchema),
  );

  it('refuses a schema name that is not lowercase letters, digits and _', () => {
    const client = {} as PgConnection;
    expect(
      () => new PostgresCampaignMemberReadAdapter(client, 'a"; DROP'),
    ).toThrow(/schema name/);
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
      zonePool = server.newPool();
    });

    afterAll(async () => {
      if (previousTz === undefined) delete process.env.TZ;
      else process.env.TZ = previousTz;
      await server
        .newPool(1)
        .query(`ALTER DATABASE ${database} RESET TimeZone`);
    });

    describeCampaignMemberReadPortContract(`PostgreSQL, ${ZONE}`, () =>
      harness(zonePool, schema, brokenSchema),
    );
  });
});
