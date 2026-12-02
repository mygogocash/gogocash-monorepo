import { applyMigrationFile } from 'src/data-access/postgres/apply-migration';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import {
  prismaOnPool,
  type SpecPrismaClient,
} from 'src/test-support/prisma-on-pool';

import { PostgresSupportAiStoreAdapter } from './support-ai-store.postgres.adapter';
import { describeSupportAiStorePortContract } from './support-ai-store.port.contract';

/**
 * The inbox AI store on PostgreSQL, running the same contract as the
 * MongoDB adapter. The server is the throwaway one `npm run test:pg` starts,
 * or the one `POSTGRES_TEST_URL` names; without either the spec skips, and
 * under `GOGOCASH_TEST_PG=1` a missing server fails it.
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;

type Pool = ReturnType<TestPostgres['newPool']>;

describePostgres('PostgresSupportAiStoreAdapter on PostgreSQL', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;
  let prisma: SpecPrismaClient;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('main');
    brokenSchema = await server.createSchema('broken');
    pool = server.newPool();
    prisma = await prismaOnPool(pool);
    await applyMigrationFile(pool, '0043_support_ai.sql', schema);
    // Views every read of which fails and which take no write.
    await pool.query(
      `CREATE VIEW "${brokenSchema}".support_ai_drafts AS
       SELECT (1 / 0)::bigint AS id, (1 / 0)::text AS thread_id,
              (1 / 0)::text AS message_id, (1 / 0)::text AS kind,
              (1 / 0)::text AS decision, to_jsonb((1 / 0)::text) AS bubbles,
              (1 / 0) = 1 AS sticker, (1 / 0)::text AS handoff_reason,
              (1 / 0)::text AS handoff_priority,
              (1 / 0)::text AS summary_for_staff,
              to_jsonb((1 / 0)::text) AS recheck,
              (1 / 0)::text AS confidence,
              to_jsonb((1 / 0)::text) AS lookups_used,
              (1 / 0)::bigint AS cost_micros,
              now() AS created_at, now() + interval '1 day' AS expire_at`,
    );
    await pool.query(
      `CREATE VIEW "${brokenSchema}".support_ai_spend AS
       SELECT (1 / 0)::text AS month, (1 / 0)::bigint AS cost_micros`,
    );
  });

  afterAll(async () => {
    await prisma?.$disconnect().catch(() => undefined);
    await server?.stop();
  });

  describeSupportAiStorePortContract('PostgreSQL', () => ({
    port: () => new PostgresSupportAiStoreAdapter(prisma, schema),
    reset: async () => {
      await pool.query(
        `TRUNCATE "${schema}".support_ai_drafts, "${schema}".support_ai_spend`,
      );
    },
    storedDraftKeys: async () =>
      (
        await pool.query(
          `SELECT thread_id, message_id FROM "${schema}".support_ai_drafts ORDER BY id`,
        )
      ).rows,
    brokenPort: () => new PostgresSupportAiStoreAdapter(prisma, brokenSchema),
  }));

  it('refuses a schema name that is not lowercase letters, digits and _', () => {
    expect(
      () => new PostgresSupportAiStoreAdapter({} as SpecPrismaClient, 'a"; x'),
    ).toThrow(/schema name/);
  });

  it('refuses a malformed month or a negative spend in the table itself', async () => {
    await expect(
      pool.query(
        `INSERT INTO "${schema}".support_ai_spend VALUES ('2026-13', 1)`,
      ),
    ).rejects.toThrow();
    await expect(
      pool.query(
        `INSERT INTO "${schema}".support_ai_spend VALUES ('2026-12', -1)`,
      ),
    ).rejects.toThrow();
  });
});
