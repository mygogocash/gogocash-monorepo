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

import { describeTelegramMemberPortContract } from './telegram-member.port.contract';
import { PostgresTelegramMemberAdapter } from './telegram-member.postgres.adapter';

/**
 * `TelegramMemberPort` on PostgreSQL 19 (`0005_core_users.sql`), running the
 * shared contract, broken-view error propagation, and `America/New_York` TZ
 * verification.
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[telegram-member postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

describePostgres('PostgresTelegramMemberAdapter on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let brokenSchema: string;
  let adapter: PostgresTelegramMemberAdapter;
  let brokenAdapter: PostgresTelegramMemberAdapter;

  beforeAll(async () => {
    server = await startTestPostgres();
    pool = server.newPool(4);
    schema = await server.createSchema('telegrammember');
    brokenSchema = await server.createSchema('telegrammemberbroken');
    await applyAllMigrations(pool, schema);
    await pool.query(`
      CREATE VIEW "${brokenSchema}".users AS
      SELECT (1 / 0)::text AS id,
             ''::text AS email,
             ''::text AS mobile,
             ''::text AS username,
             ''::text AS address,
             ''::text AS id_firebase,
             ''::text AS country,
             ''::text AS market,
             ''::text AS locale,
             ''::text AS privilege,
             false AS disabled,
             ''::text AS id_telegram
      WHERE (1 / 0) = 0;
    `);
    adapter = new PostgresTelegramMemberAdapter(pool, schema);
    brokenAdapter = new PostgresTelegramMemberAdapter(pool, brokenSchema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  const reset = async (): Promise<void> => {
    await pool.query(`TRUNCATE "${schema}".users CASCADE`);
  };

  const seed = async (
    rows: readonly Record<string, unknown>[],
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
           mobile,
           username,
           address
         ) VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          id,
          String(row.id_firebase ?? `fb_${id}`),
          row.email === undefined || row.email === null
            ? null
            : String(row.email),
          row.mobile === undefined || row.mobile === null
            ? null
            : String(row.mobile),
          row.username === undefined || row.username === null
            ? null
            : String(row.username),
          row.address === undefined || row.address === null
            ? null
            : String(row.address),
        ],
      );
    }
  };

  describeTelegramMemberPortContract('postgres', {
    port: () => adapter,
    brokenPort: () => brokenAdapter,
    reset,
    seed,
    brokenErrorMatch: { code: '22012' },
  });

  describeZones(`TimeZone ${ZONE} parity`, () => {
    it('matches exact login identifiers under America/New_York', async () => {
      await reset();
      const id = new Types.ObjectId('639910c00000000000000099');
      await seed([
        {
          _id: id,
          id_firebase: 'telegram_tz_99',
          email: 'tz@example.com',
          mobile: '+66800000299',
          username: 'tg-tz',
        },
      ]);

      await withSessionTimeZone(ZONE, async () => {
        const found = await adapter.findMemberForLogin({
          email: 'tz@example.com',
        });
        expect(found).toMatchObject({
          _id: id,
          email: 'tz@example.com',
          mobile: '+66800000299',
          username: 'tg-tz',
          address: '',
        });
      });
    });
  });
});
