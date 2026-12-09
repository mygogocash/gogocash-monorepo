import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeQuestOutboxPortContract,
  type QuestOutboxContractHarness,
} from './quest-outbox.port.contract';
import { PostgresQuestOutboxAdapter } from './quest-outbox.postgres.adapter';
import { toObjectId } from './quest-task-engine.postgres.helpers';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[quest-outbox postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

async function createBrokenViews(
  pool: Pool,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`
    CREATE VIEW "${brokenSchema}".quest_outbox AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS source_type,
           (1 / 0)::text AS source_event_id,
           (1 / 0)::text AS aggregate_id,
           (1 / 0)::text AS event_type,
           1::int AS transition_version,
           now() AS occurred_at,
           '{}'::jsonb AS payload,
           (1 / 0)::text AS status,
           0::int AS attempts,
           (1 / 0)::text AS lease_token,
           now() AS lease_expires_at,
           now() AS available_at,
           now() AS completed_at,
           (1 / 0)::text AS last_error,
           now() AS created_at,
           now() AS updated_at
    WHERE (1 / 0) = 0
  `);
}

describePostgres('PostgresQuestOutboxAdapter on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('main');
    brokenSchema = await server.createSchema('broken');
    pool = server.newPool(4);
    await applyAllMigrations(pool, schema);
    await createBrokenViews(pool, brokenSchema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  const harness = (
    getPool: () => Pool = () => pool,
  ): QuestOutboxContractHarness => ({
    port: () => new PostgresQuestOutboxAdapter(getPool(), schema),
    reset: async () => {
      await getPool().query(`TRUNCATE "${schema}".quest_outbox CASCADE`);
    },
    stored: async () => {
      const result = await getPool().query<{
        source_type: string;
        source_event_id: string;
        aggregate_id: string;
        event_type: string;
        transition_version: number;
        occurred_at_iso: string;
        payload: Record<string, unknown>;
        status: string;
        attempts: number;
        available_at_iso: string | null;
      }>(`
        SELECT
          source_type,
          source_event_id,
          aggregate_id,
          event_type,
          transition_version,
          to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS occurred_at_iso,
          payload,
          status,
          attempts,
          to_char(available_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS available_at_iso
        FROM "${schema}".quest_outbox
        ORDER BY id ASC
      `);
      return result.rows.map((row) => ({
        source_type: row.source_type,
        source_event_id: row.source_event_id,
        aggregate_id: row.aggregate_id,
        event_type: row.event_type,
        transition_version: row.transition_version,
        occurred_at: new Date(row.occurred_at_iso),
        payload: row.payload,
        status: row.status,
        attempts: row.attempts,
        ...(row.available_at_iso
          ? { available_at: new Date(row.available_at_iso) }
          : {}),
      }));
    },
    brokenPort: () => new PostgresQuestOutboxAdapter(getPool(), brokenSchema),
    idOf: async (sourceEventId: string) => {
      const result = await getPool().query<{ id: string }>(
        `SELECT id FROM "${schema}".quest_outbox WHERE source_event_id = $1 LIMIT 1`,
        [sourceEventId],
      );
      if (result.rows.length === 0) {
        throw new Error(`Missing quest_outbox row for ${sourceEventId}`);
      }
      return toObjectId(result.rows[0].id);
    },
  });

  describeQuestOutboxPortContract('PostgreSQL', () => harness());

  describeZones(`with database TimeZone=${ZONE}`, () => {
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
      zonePool = server.newPool(4);
    });

    afterAll(async () => {
      if (previousTz === undefined) delete process.env.TZ;
      else process.env.TZ = previousTz;
      await server
        .newPool(1)
        .query(`ALTER DATABASE ${database} RESET TimeZone`);
    });

    describeQuestOutboxPortContract(`PostgreSQL (${ZONE})`, () =>
      harness(() => zonePool),
    );
  });
});
