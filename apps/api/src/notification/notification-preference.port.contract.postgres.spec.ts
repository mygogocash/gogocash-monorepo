import { Types } from 'mongoose';

import { applyMigrationFile } from 'src/data-access/postgres/apply-migration';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { withSessionTimeZone } from 'src/test-support/session-time-zone';

import { PostgresNotificationPreferenceAdapter } from './notification-preference.postgres.adapter';
import { describeNotificationPreferencePortContract } from './notification-preference.port.contract';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;

const TABLE = 'notification_preferences';
const MIGRATION = '0045_user_identity_and_erasure_tables.sql';

type Pool = ReturnType<TestPostgres['newPool']>;

async function readStored(
  pool: Pool,
  schema: string,
): Promise<Array<Record<string, unknown>>> {
  const result = await pool.query(
    `SELECT user_id,
            email_enabled,
            line_enabled,
            push_enabled,
            marketing_in_app_enabled
     FROM "${schema}".${TABLE}
     ORDER BY id`,
  );
  return (result.rows as Array<Record<string, unknown>>).map((row) => {
    const out: Record<string, unknown> = {
      user_id: new Types.ObjectId(row.user_id as string),
      email_enabled: row.email_enabled,
      line_enabled: row.line_enabled,
      push_enabled: row.push_enabled,
    };
    if (
      row.marketing_in_app_enabled !== null &&
      row.marketing_in_app_enabled !== undefined
    ) {
      out.marketing_in_app_enabled = row.marketing_in_app_enabled;
    }
    return out;
  });
}

async function storeRaw(
  pool: Pool,
  schema: string,
  row: Record<string, unknown>,
): Promise<void> {
  const id = new Types.ObjectId().toHexString();
  const userId =
    row.user_id instanceof Types.ObjectId
      ? row.user_id.toHexString()
      : String(row.user_id);
  const now = new Date().toISOString();
  await pool.query(
    `INSERT INTO "${schema}".${TABLE} (
       id,
       user_id,
       email_enabled,
       line_enabled,
       push_enabled,
       marketing_in_app_enabled,
       created_at,
       updated_at
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [
      id,
      userId,
      Boolean(row.email_enabled ?? false),
      Boolean(row.line_enabled ?? false),
      Boolean(row.push_enabled ?? false),
      row.marketing_in_app_enabled ?? null,
      now,
      now,
    ],
  );
}

describePostgres(
  'PostgresNotificationPreferenceAdapter on real PostgreSQL 19',
  () => {
    jest.setTimeout(60_000);
    let pg: TestPostgres;
    let pool: Pool;
    let schema: string;
    let brokenSchema: string;

    beforeAll(async () => {
      pg = await startTestPostgres();
      pool = pg.newPool();
      schema = await pg.createSchema('notifprefmain');
      brokenSchema = await pg.createSchema('notifprefbroken');
      await applyMigrationFile(pool, MIGRATION, schema);
      await pool.query(
        `CREATE VIEW "${brokenSchema}".${TABLE} AS
         SELECT * FROM "${schema}".${TABLE} WHERE (1 / 0) = 0`,
      );
    });

    afterAll(async () => {
      await pool?.end().catch(() => undefined);
      await pg?.stop();
    });

    describeNotificationPreferencePortContract('PostgreSQL', () => ({
      port: () => new PostgresNotificationPreferenceAdapter(pool, schema),
      reset: async () => {
        await pool.query(`TRUNCATE "${schema}".${TABLE}`);
        await pool.query(
          `CREATE UNIQUE INDEX IF NOT EXISTS uniq_notification_preference_user
           ON "${schema}".${TABLE} (user_id)`,
        );
      },
      stored: () => readStored(pool, schema),
      storeRaw: (row) => storeRaw(pool, schema, row),
      brokenPort: () =>
        new PostgresNotificationPreferenceAdapter(pool, brokenSchema),
      dropIndexes: async () => {
        await pool.query(
          `DROP INDEX IF EXISTS "${schema}".uniq_notification_preference_user`,
        );
      },
      capabilities: {
        supportsMissingChannelColumns: false,
        supportsNonBooleanFlags: false,
      },
    }));

    describe('PostgreSQL non-UTC TimeZone (America/New_York)', () => {
      it('upserts and decodes timestamps and marketing flags cleanly under America/New_York', async () => {
        await withSessionTimeZone('America/New_York', async () => {
          const tzPool = pg.newPool();
          try {
            const tzSchema = await pg.createSchema('notifprefny');
            await applyMigrationFile(tzPool, MIGRATION, tzSchema);
            const userId = new Types.ObjectId();
            const adapter = new PostgresNotificationPreferenceAdapter(
              tzPool,
              tzSchema,
            );
            const created = await adapter.upsert(userId, {
              push_enabled: true,
            });
            expect(created?.createdAt).toBeInstanceOf(Date);
            expect(created).not.toHaveProperty('marketing_in_app_enabled');
            const updated = await adapter.upsert(userId, {
              marketing_in_app_enabled: true,
            });
            expect(updated?.marketing_in_app_enabled).toBe(true);
            expect(
              await adapter.optedInMemberIds([userId], 'push_enabled'),
            ).toEqual([userId]);
            expect(
              await adapter.inAppMarketingMemberIds([userId], true),
            ).toEqual([userId]);
          } finally {
            await tzPool.end().catch(() => undefined);
          }
        });
      });
    });
  },
);
