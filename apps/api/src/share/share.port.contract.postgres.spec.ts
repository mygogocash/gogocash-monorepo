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

import { describeSharePortContract } from './share.port.contract';
import { PostgresShareAdapter } from './share.postgres.adapter';

/**
 * `SharePort` on PostgreSQL 19 (`0030_quests.sql`), running the shared
 * contract plus `America/New_York` TimeZone UTC round-trip verification.
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[share postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

async function createBrokenQuestsView(
  pool: Pool,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`
    CREATE VIEW "${brokenSchema}".quests AS
    SELECT (1 / 0)::text AS id,
           ''::text AS publication_status,
           ''::text AS quest_type,
           ''::text AS description_en,
           ''::text AS description_th,
           now() AS end_date,
           '[]'::jsonb AS rewards
  `);
}

function asIso(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') return value;
  throw new Error(`Expected Date/ISO string, got ${typeof value}`);
}

describePostgres('PostgresShareAdapter on PostgreSQL 19 (#6397)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('shareapp');
    brokenSchema = await server.createSchema('sharebroken');
    pool = server.newPool(4);
    await applyMigrationFile(pool, '0030_quests.sql', schema);
    await createBrokenQuestsView(pool, brokenSchema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  const questsTable = () => pgTable('quests', schema);

  describeSharePortContract('PostgreSQL', () => ({
    port: () => new PostgresShareAdapter(pool, schema),
    reset: async () => {
      await toPgExecutor(pool).query(pgSql`TRUNCATE ${questsTable()}`);
    },
    insertQuest: async (doc) => {
      const id = String(doc._id).toLowerCase();
      const questType =
        typeof doc.quest_type === 'string' ? doc.quest_type : null;
      const descriptionEn =
        typeof doc.description_en === 'string' ? doc.description_en : null;
      const descriptionTh =
        typeof doc.description_th === 'string' ? doc.description_th : null;
      const endDate = asIso(doc.end_date);
      const rewards =
        doc.rewards !== undefined ? JSON.stringify(doc.rewards) : null;
      const publicationStatus =
        typeof doc.publication_status === 'string'
          ? doc.publication_status
          : null;

      await toPgExecutor(pool).query(pgSql`
        INSERT INTO ${questsTable()} (
          id, quest_type, description_en, description_th,
          end_date, rewards, publication_status
        ) VALUES (
          ${id}, ${questType}, ${descriptionEn}, ${descriptionTh},
          ${endDate}::timestamptz, ${rewards}::jsonb, ${publicationStatus}
        )
      `);
    },
    freshId: () => new Types.ObjectId().toHexString(),
    brokenPort: () => new PostgresShareAdapter(pool, brokenSchema),
  }));

  describeZones(`SharePort on PostgreSQL with server TimeZone=${ZONE}`, () => {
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

    it('round-trips quest end_date in UTC even under non-UTC server TimeZone', async () => {
      await toPgExecutor(zonePool).query(pgSql`TRUNCATE ${questsTable()}`);
      const id = new Types.ObjectId().toHexString();
      const endDate = new Date('2026-12-01T17:30:45.123Z');
      await toPgExecutor(zonePool).query(pgSql`
          INSERT INTO ${questsTable()} (
            id, quest_type, description_en, end_date, publication_status
          ) VALUES (
            ${id}, 'daily', 'TZ Check', ${endDate.toISOString()}::timestamptz, 'live'
          )
        `);
      const row = await new PostgresShareAdapter(
        zonePool,
        schema,
      ).findPublishedQuest(id);
      expect(row).not.toBeNull();
      expect(row?.end_date).toEqual(endDate);
    });
  });
});
