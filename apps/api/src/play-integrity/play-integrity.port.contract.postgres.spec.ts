import type { Pool } from 'pg';

import { applyMigrationFile } from 'src/data-access/postgres/apply-migration';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { describePlayIntegrityPortContract } from './play-integrity.port.contract';
import { PostgresPlayIntegrityAdapter } from './play-integrity.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[play-integrity postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

const CHALLENGES = 'play_integrity_challenges';
const VERDICTS = 'play_integrity_verdicts';
const UTC_FMT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';

type StoredChallengeRow = {
  nonce_hash: string;
  user_id: string;
  action: string;
  idempotency_key: string | null;
  status: string;
  expires_at_utc: string;
  consumed_at_utc: string | null;
  created_at_utc: string | null;
};

type StoredVerdictRow = {
  user_id: string;
  action: string;
  idempotency_key: string | null;
  mode: string;
  outcome: string;
  blocked: boolean;
  reasons: string[];
  risk_signals: string[];
  remediation: string | null;
  client_error_code: number | null;
  decode_ms: number | null;
  signals: Record<string, unknown>;
  expires_at_utc: string;
  created_at_utc: string | null;
};

describePostgres('PostgresPlayIntegrityAdapter on PostgreSQL 19 (0051)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let brokenSchema: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('playint');
    brokenSchema = await server.createSchema('playintbroken');
    pool = server.newPool(2);
    await applyMigrationFile(pool, '0005_core_users.sql', schema);
    await applyMigrationFile(
      pool,
      '0051_platform_ops_and_misc_tables.sql',
      schema,
    );
    await pool.query(`
      CREATE VIEW "${brokenSchema}".${CHALLENGES} AS
      SELECT ''::text AS id,
             ''::text AS nonce_hash,
             ''::text AS user_id,
             ''::text AS action,
             NULL::text AS idempotency_key,
             'issued'::text AS status,
             now() AS expires_at,
             NULL::timestamptz AS consumed_at,
             now() AS created_at,
             now() AS updated_at
      FROM (VALUES (1)) AS v(n)
      WHERE v.n / (v.n - 1) = 1
    `);
    await pool.query(`
      CREATE VIEW "${brokenSchema}".${VERDICTS} AS
      SELECT ''::text AS id,
             ''::text AS user_id,
             ''::text AS action,
             NULL::text AS idempotency_key,
             'shadow'::text AS mode,
             'missing'::text AS outcome,
             false AS blocked,
             ARRAY[]::text[] AS reasons,
             ARRAY[]::text[] AS risk_signals,
             NULL::text AS remediation,
             NULL::integer AS client_error_code,
             NULL::integer AS decode_ms,
             '{}'::jsonb AS signals,
             now() AS expires_at,
             now() AS created_at,
             now() AS updated_at
      FROM (VALUES (1)) AS v(n)
      WHERE v.n / (v.n - 1) = 1
    `);
  });

  afterAll(async () => {
    await server?.stop();
  });

  describePlayIntegrityPortContract('PostgreSQL', () => ({
    port: () => new PostgresPlayIntegrityAdapter(pool, schema),
    reset: async () => {
      await pool.query(
        `TRUNCATE "${schema}".${CHALLENGES}, "${schema}".${VERDICTS}`,
      );
    },
    storedChallenges: async () => {
      const result = await pool.query<StoredChallengeRow>(`
        SELECT nonce_hash, user_id, action, idempotency_key, status,
               to_char(expires_at AT TIME ZONE 'UTC', '${UTC_FMT}') AS expires_at_utc,
               to_char(consumed_at AT TIME ZONE 'UTC', '${UTC_FMT}') AS consumed_at_utc,
               to_char(created_at AT TIME ZONE 'UTC', '${UTC_FMT}') AS created_at_utc
        FROM "${schema}".${CHALLENGES}
        ORDER BY id
      `);
      return result.rows.map((row) => ({
        nonce_hash: row.nonce_hash,
        user_id: row.user_id,
        action: row.action,
        ...(row.idempotency_key !== null
          ? { idempotency_key: row.idempotency_key }
          : {}),
        status: row.status,
        expires_at: new Date(row.expires_at_utc),
        ...(row.consumed_at_utc !== null
          ? { consumed_at: new Date(row.consumed_at_utc) }
          : {}),
        ...(row.created_at_utc !== null
          ? { createdAt: new Date(row.created_at_utc) }
          : {}),
      }));
    },
    storedVerdicts: async () => {
      const result = await pool.query<StoredVerdictRow>(`
        SELECT user_id, action, idempotency_key, mode, outcome, blocked,
               reasons, risk_signals, remediation, client_error_code, decode_ms,
               signals,
               to_char(expires_at AT TIME ZONE 'UTC', '${UTC_FMT}') AS expires_at_utc,
               to_char(created_at AT TIME ZONE 'UTC', '${UTC_FMT}') AS created_at_utc
        FROM "${schema}".${VERDICTS}
        ORDER BY id
      `);
      return result.rows.map((row) => ({
        user_id: row.user_id,
        action: row.action,
        ...(row.idempotency_key !== null
          ? { idempotency_key: row.idempotency_key }
          : {}),
        mode: row.mode,
        outcome: row.outcome,
        blocked: row.blocked,
        reasons: [...row.reasons],
        risk_signals: [...row.risk_signals],
        ...(row.remediation !== null ? { remediation: row.remediation } : {}),
        ...(row.client_error_code !== null
          ? { client_error_code: row.client_error_code }
          : {}),
        ...(row.decode_ms !== null ? { decode_ms: row.decode_ms } : {}),
        signals: row.signals,
        expires_at: new Date(row.expires_at_utc),
        ...(row.created_at_utc !== null
          ? { createdAt: new Date(row.created_at_utc) }
          : {}),
      }));
    },
    brokenPort: () => new PostgresPlayIntegrityAdapter(pool, brokenSchema),
  }));

  describeZones(
    `PlayIntegrityPort on PostgreSQL with server TimeZone=${ZONE}`,
    () => {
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

      it('round-trips challenge expires_at and consumed_at in UTC', async () => {
        await zonePool.query(
          `TRUNCATE "${schema}".${CHALLENGES}, "${schema}".${VERDICTS}`,
        );
        const expiresAt = new Date('2026-11-15T05:05:00.123Z');
        const consumedAt = new Date('2026-11-15T05:01:00.456Z');
        const userId = '64b0000000000000000000a1';
        const adapter = new PostgresPlayIntegrityAdapter(zonePool, schema);
        await adapter.insertChallenge({
          nonceHash: 'ef'.repeat(32),
          userId,
          action: 'withdraw.bank_transfer',
          expiresAt,
        });
        const consumed = await adapter.consumeIssuedChallenge({
          nonceHash: 'ef'.repeat(32),
          userId,
          action: 'withdraw.bank_transfer',
          now: consumedAt,
        });
        expect(consumed?.expiresAt).toEqual(expiresAt);
        const [listed] = await adapter.findChallengesForMember(userId);
        expect(listed.expires_at).toEqual(expiresAt);
        expect(listed.consumed_at).toEqual(consumedAt);
      });
    },
  );
});
