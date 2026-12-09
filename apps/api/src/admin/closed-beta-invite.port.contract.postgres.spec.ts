import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { withSessionTimeZone } from 'src/test-support/session-time-zone';

import { describeClosedBetaInvitePortContract } from './closed-beta-invite.port.contract';
import { PostgresClosedBetaInviteAdapter } from './closed-beta-invite.postgres.adapter';

/**
 * `ClosedBetaInvitePort` on PostgreSQL 19 (`0005_core_users.sql`), running
 * the shared contract, broken-view error propagation, and `America/New_York`
 * TZ verification.
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[closed-beta-invite postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

describePostgres('PostgresClosedBetaInviteAdapter on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let brokenSchema: string;
  let adapter: PostgresClosedBetaInviteAdapter;
  let brokenAdapter: PostgresClosedBetaInviteAdapter;

  beforeAll(async () => {
    server = await startTestPostgres();
    pool = server.newPool(4);
    schema = await server.createSchema('closedbetainvite');
    brokenSchema = await server.createSchema('closedbetainvitebroken');
    await applyAllMigrations(pool, schema);
    await pool.query(`
      CREATE VIEW "${brokenSchema}".users AS
      SELECT (1 / 0)::text AS id,
             ''::text AS email
      WHERE (1 / 0) = 0;
    `);
    adapter = new PostgresClosedBetaInviteAdapter(pool, schema);
    brokenAdapter = new PostgresClosedBetaInviteAdapter(pool, brokenSchema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  const reset = async (): Promise<void> => {
    await pool.query(`TRUNCATE "${schema}".users CASCADE`);
  };

  const storeMembers = async (
    ...rows: Record<string, unknown>[]
  ): Promise<void> => {
    for (const row of rows) {
      const id =
        row._id instanceof Types.ObjectId
          ? row._id.toHexString()
          : String(row._id).toLowerCase();
      await pool.query(
        `INSERT INTO "${schema}".users (
           id,
           id_firebase,
           email,
           market
         ) VALUES ($1, $2, $3, $4)`,
        [
          id,
          String(row.id_firebase ?? `fb_${id}`),
          row.email === undefined || row.email === null
            ? null
            : String(row.email),
          row.market === undefined || row.market === null
            ? null
            : String(row.market),
        ],
      );
    }
  };

  describeClosedBetaInvitePortContract('postgres', () => ({
    port: () => adapter,
    reset,
    storeMembers,
    brokenPort: () => brokenAdapter,
    supportsLegacyTextId: false,
  }));

  describeZones(`TimeZone ${ZONE} parity`, () => {
    it('resolves exact case-insensitive member id under America/New_York', async () => {
      await reset();
      const hex = '64028c020000000000000099';
      await storeMembers({
        _id: new Types.ObjectId(hex),
        id_firebase: 'synthetic-tz-beta-99',
        email: 'Beta.Tz@Example.invalid',
        market: 'TH',
      });

      await withSessionTimeZone(ZONE, async () => {
        await expect(
          adapter.findMemberIdByEmail('beta.tz@example.invalid'),
        ).resolves.toBe(hex);
      });
    });
  });
});
