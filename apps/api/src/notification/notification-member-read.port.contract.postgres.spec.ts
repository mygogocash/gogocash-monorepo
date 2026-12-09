import { Types } from 'mongoose';

import { applyMigrationFile } from 'src/data-access/postgres/apply-migration';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { withSessionTimeZone } from 'src/test-support/session-time-zone';

import { PostgresNotificationMemberReadAdapter } from './notification-member-read.postgres.adapter';
import { describeNotificationMemberReadPortContract } from './notification-member-read.port.contract';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;

const TABLE = 'users';
const MIGRATION = '0005_core_users.sql';

type Pool = ReturnType<TestPostgres['newPool']>;

async function insertMemberRow(
  pool: Pool,
  schema: string,
  row: Record<string, unknown> & { _id: Types.ObjectId },
): Promise<void> {
  const id = row._id.toHexString();
  const firebaseId =
    typeof row.id_firebase === 'string' ? row.id_firebase : `fb-${id}`;
  const merged =
    row.merged_into_user_id instanceof Types.ObjectId
      ? row.merged_into_user_id.toHexString()
      : (row.merged_into_user_id ?? null);

  await pool.query(
    `INSERT INTO "${schema}".${TABLE} (
       id,
       id_firebase,
       anonymized_at,
       email,
       email_verified,
       locale,
       email_undeliverable_at,
       email_undeliverable_reason,
       email_undeliverable_fingerprint,
       market,
       id_line,
       username,
       mobile,
       id_password,
       merged_into_user_id
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
    [
      id,
      firebaseId,
      row.anonymized_at instanceof Date
        ? row.anonymized_at.toISOString()
        : null,
      row.email ?? null,
      typeof row.email_verified === 'boolean' ? row.email_verified : null,
      row.locale ?? null,
      row.email_undeliverable_at instanceof Date
        ? row.email_undeliverable_at.toISOString()
        : null,
      row.email_undeliverable_reason ?? null,
      row.email_undeliverable_fingerprint ?? null,
      row.market ?? null,
      row.id_line ?? null,
      row.username ?? null,
      typeof row.mobile === 'string' ? `${row.mobile}-${id}` : null,
      typeof row.password === 'string' ? `${row.password}-${id}` : null,
      merged,
    ],
  );
}

describePostgres(
  'PostgresNotificationMemberReadAdapter on real PostgreSQL 19',
  () => {
    jest.setTimeout(60_000);
    let pg: TestPostgres;
    let pool: Pool;
    let schema: string;
    let brokenSchema: string;

    beforeAll(async () => {
      pg = await startTestPostgres();
      pool = pg.newPool();
      schema = await pg.createSchema('notifmembermain');
      brokenSchema = await pg.createSchema('notifmemberbroken');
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

    describeNotificationMemberReadPortContract('PostgreSQL', () => ({
      port: () => new PostgresNotificationMemberReadAdapter(pool, schema),
      reset: async () => {
        await pool.query(`TRUNCATE "${schema}".${TABLE} CASCADE`);
      },
      store: (row) => insertMemberRow(pool, schema, row),
      brokenPort: () =>
        new PostgresNotificationMemberReadAdapter(pool, brokenSchema),
      isStoreDownError: (error) =>
        error instanceof Error &&
        (error as { code?: unknown }).code === '22012',
      capabilities: {
        supportsExplicitNullMergeLink: false,
        supportsNonObjectIdMergePointers: false,
        supportsNonBooleanEmailVerified: false,
      },
    }));

    describe('PostgreSQL non-UTC TimeZone (America/New_York)', () => {
      it('decodes anonymized_at and email_undeliverable_at identically in UTC under America/New_York', async () => {
        await withSessionTimeZone('America/New_York', async () => {
          const tzPool = pg.newPool();
          try {
            const tzSchema = await pg.createSchema('notifmemberny');
            await applyMigrationFile(tzPool, MIGRATION, tzSchema);
            const id = new Types.ObjectId('6400240a0000000000000099');
            const instant = new Date('2026-11-20T03:04:05.123Z');
            await insertMemberRow(tzPool, tzSchema, {
              _id: id,
              anonymized_at: instant,
              email_undeliverable_at: instant,
              email: 'tz@example.test',
              email_verified: true,
              locale: 'th',
            });
            const adapter = new PostgresNotificationMemberReadAdapter(
              tzPool,
              tzSchema,
            );
            const row = await adapter.findDispatchMember(id);
            expect(row).toEqual({
              _id: id,
              anonymized_at: instant,
              email_undeliverable_at: instant,
              email: 'tz@example.test',
              email_verified: true,
              locale: 'th',
            });
          } finally {
            await tzPool.end().catch(() => undefined);
          }
        });
      });
    });
  },
);
