import { randomBytes } from 'node:crypto';

import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { pgSql, type PgConnection } from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describePartnerPortContract,
  type PartnerStoreFault,
} from './partner.port.contract';
import { PostgresPartnerAdapter } from './partner.postgres.adapter';

const ZONE_NEW_YORK = 'America/New_York';
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
if (skipReason !== null) {
  console.warn(`[partner postgres spec] skipped: ${skipReason}`);
}
const describePostgres = skipReason === null ? describe : describe.skip;
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

function makeSchemaPool(
  rawPool: Pool,
  schema: string,
  timeZone?: string,
): { query: Pool['query'] } & PgConnection {
  const setupSql = timeZone
    ? `SET search_path TO "${schema}"; SET TIME ZONE '${timeZone}';`
    : `SET search_path TO "${schema}";`;
  return {
    query: (async (text: string, values?: unknown[]) => {
      const client = await rawPool.connect();
      try {
        await client.query(setupSql);
        return await client.query(text, values);
      } finally {
        client.release();
      }
    }) as Pool['query'],
  };
}

async function createPartnerBrokenViews(
  pool: Pool,
  brokenSchema: string,
): Promise<void> {
  const qSchema = `"${brokenSchema}"`;
  await pool.query(`
    CREATE SCHEMA IF NOT EXISTS ${qSchema};
    CREATE VIEW ${qSchema}.partner_apps AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS partner_key,
           (1 / 0)::text AS status,
           (1 / 0)::text AS display_name,
           '{}'::jsonb AS identity,
           (1 / 0)::text AS auth_mode,
           '[]'::jsonb AS actions,
           NULL::jsonb AS chain_config,
           '{}'::jsonb AS ingest_limits,
           (1 / 0)::text AS deeplink_key,
           NULL::numeric AS daily_point_cap,
           (1 / 0)::integer AS config_revision,
           now() AS created_at,
           now() AS updated_at
    WHERE (1 / 0) = 0;

    CREATE VIEW ${qSchema}.partner_credentials AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS partner_key,
           (1 / 0)::text AS credential_id,
           (1 / 0)::text AS env,
           (1 / 0)::text AS secret_hash,
           (1 / 0)::text AS secret_salt,
           (1 / 0)::text AS hmac_secret_encrypted,
           (1 / 0)::text AS status,
           now() AS last_used_at,
           now() AS created_at
    WHERE (1 / 0) = 0;

    CREATE VIEW ${qSchema}.partner_event_receipts AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS partner_key,
           (1 / 0)::text AS credential_env,
           (1 / 0)::text AS event_id,
           (1 / 0)::text AS action_key,
           (1 / 0)::text AS outcome,
           (1 / 0)::text AS quarantine_reason,
           (1 / 0)::text AS rejection_code,
           (1 / 0)::text AS rejection_message,
           (1 / 0)::text AS user_id,
           (1 / 0)::text AS identity_provider,
           (1 / 0)::text AS external_user_id,
           now() AS occurred_at,
           NULL::numeric AS amount_minor,
           (1 / 0)::text AS tx_hash,
           (1 / 0)::integer AS log_index,
           (1 / 0)::integer AS chain_id,
           (1 / 0)::integer AS config_revision,
           now() AS created_at,
           now() AS updated_at
    WHERE (1 / 0) = 0;

    CREATE VIEW ${qSchema}.partner_circuit_breaker_events AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS partner_key,
           (1 / 0)::text AS action_key,
           (1 / 0)::text AS reason,
           (1 / 0)::text AS day_utc,
           NULL::numeric AS attempted_points,
           NULL::numeric AS cap_points,
           (1 / 0)::text AS detail,
           now() AS created_at
    WHERE (1 / 0) = 0;

    CREATE VIEW ${qSchema}.partner_chain_claims AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS partner_key,
           (1 / 0)::integer AS chain_id,
           (1 / 0)::text AS tx_hash,
           (1 / 0)::integer AS log_index,
           (1 / 0)::text AS event_id,
           (1 / 0)::text AS token_address,
           (1 / 0)::text AS recipient,
           (1 / 0)::text AS amount_minor,
           (1 / 0)::integer AS confirmations,
           now() AS created_at,
           now() AS updated_at
    WHERE (1 / 0) = 0;
  `);
}

function asIdHex(value: unknown): string {
  if (value instanceof Types.ObjectId) return value.toHexString();
  if (typeof value === 'string') return value.toLowerCase();
  return new Types.ObjectId().toHexString();
}

describePostgres('PostgresPartnerAdapter', () => {
  let postgres: TestPostgres;
  let schema: string;
  let rawPool: Pool;
  let pool: { query: Pool['query'] } & PgConnection;
  let brokenPool: PgConnection;

  beforeAll(async () => {
    postgres = await startTestPostgres();
    schema = `partner_contract_${randomBytes(4).toString('hex')}`;
    rawPool = postgres.newPool(6);
    try {
      await rawPool.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
      await applyAllMigrations(rawPool, schema);
      await createPartnerBrokenViews(rawPool, `${schema}_broken`);
    } catch (error) {
      await rawPool.end().catch(() => undefined);
      await postgres.stop().catch(() => undefined);
      throw error;
    }
    pool = makeSchemaPool(rawPool, schema);
    brokenPool = makeSchemaPool(rawPool, `${schema}_broken`);
  }, 60_000);

  afterAll(async () => {
    await rawPool?.end().catch(() => undefined);
    await postgres?.stop().catch(() => undefined);
  });

  describePartnerPortContract('postgres', () => ({
    port: () => new PostgresPartnerAdapter(pool),
    reset: async () => {
      await pool.query(
        'TRUNCATE partner_chain_claims, partner_circuit_breaker_events, partner_event_receipts, partner_credentials, partner_apps CASCADE',
      );
    },
    seedApp: async (doc) => {
      await new PostgresPartnerAdapter(pool).createPartnerApp(doc);
    },
    seedCredential: async (doc) => {
      await new PostgresPartnerAdapter(pool).createPartnerCredential(doc);
    },
    seedReceipt: async (doc) => {
      const id = doc._id
        ? asIdHex(doc._id)
        : new Types.ObjectId().toHexString();
      const nowIso = new Date().toISOString();
      const createdIso =
        doc.createdAt instanceof Date ? doc.createdAt.toISOString() : nowIso;
      const q = pgSql`INSERT INTO partner_event_receipts (
          id, partner_key, credential_env, event_id, action_key, outcome,
          quarantine_reason, rejection_code, rejection_message,
          user_id, identity_provider, external_user_id, occurred_at,
          amount_minor, tx_hash, log_index, chain_id, config_revision,
          created_at, updated_at
        ) VALUES (
          ${id},
          ${String(doc.partner_key).trim().toLowerCase()},
          ${String(doc.credential_env)},
          ${String(doc.event_id).trim()},
          ${String(doc.action_key).trim()},
          ${String(doc.outcome)},
          ${(doc.quarantine_reason as string | null) ?? null},
          ${(doc.rejection_code as string | null) ?? null},
          ${(doc.rejection_message as string | null) ?? null},
          ${doc.user_id ? asIdHex(doc.user_id) : null},
          ${(doc.identity_provider as string | null) ?? null},
          ${(doc.external_user_id as string | null) ?? null},
          ${doc.occurred_at instanceof Date ? doc.occurred_at.toISOString() : null},
          ${doc.amount_minor != null ? String(doc.amount_minor) : null}::numeric,
          ${(doc.tx_hash as string | null) ?? null},
          ${(doc.log_index as number | null) ?? null},
          ${(doc.chain_id as number | null) ?? null},
          ${Number(doc.config_revision ?? 0)},
          ${createdIso},
          ${nowIso}
        )`.compile();
      await pool.query(q.text, q.values);
    },
    apps: () => new PostgresPartnerAdapter(pool).listPartnerApps(),
    credentials: async () => {
      const { rows } = await pool.query<{
        id: string;
        partner_key: string;
        credential_id: string;
        env: string;
        status: string;
        last_used_at: Date | null;
        created_at: Date | null;
      }>(
        'SELECT id, partner_key, credential_id, env, status, last_used_at, created_at FROM partner_credentials ORDER BY id COLLATE "C" ASC',
      );
      return rows.map((row) => ({ ...row, _id: row.id }));
    },
    receipts: async () => {
      const { rows } = await pool.query<Record<string, unknown>>(
        'SELECT id, partner_key, credential_env, event_id, action_key, outcome, quarantine_reason, rejection_code, rejection_message, user_id, identity_provider, external_user_id, occurred_at, amount_minor::text AS amount_minor_text, tx_hash, log_index, chain_id, config_revision, created_at, updated_at FROM partner_event_receipts ORDER BY id COLLATE "C" ASC',
      );
      return rows.map((row) => ({
        ...row,
        _id: row.id,
        amount_minor:
          row.amount_minor_text != null ? Number(row.amount_minor_text) : null,
      }));
    },
    breakerEvents: async () => {
      const { rows } = await pool.query<Record<string, unknown>>(
        'SELECT id, partner_key, action_key, reason, day_utc, attempted_points::text AS attempted_points_text, cap_points::text AS cap_points_text, detail, created_at FROM partner_circuit_breaker_events ORDER BY id COLLATE "C" ASC',
      );
      return rows.map((row) => ({
        ...row,
        _id: row.id,
        attempted_points: Number(row.attempted_points_text),
        cap_points:
          row.cap_points_text != null ? Number(row.cap_points_text) : null,
      }));
    },
    chainClaims: async () => {
      const { rows } = await pool.query<Record<string, unknown>>(
        'SELECT id, partner_key, chain_id, tx_hash, log_index, event_id, token_address, recipient, amount_minor, confirmations, created_at, updated_at FROM partner_chain_claims ORDER BY id COLLATE "C" ASC',
      );
      return rows.map((row) => ({ ...row, _id: row.id }));
    },
    broken: (_fault: PartnerStoreFault) =>
      new PostgresPartnerAdapter(brokenPool),
  }));

  describeZones(`session TimeZone=${ZONE_NEW_YORK}`, () => {
    let nyRawPool: Pool;
    let nyPool: { query: Pool['query'] } & PgConnection;

    beforeAll(() => {
      nyRawPool = postgres.newPool(4);
      nyPool = makeSchemaPool(nyRawPool, schema, ZONE_NEW_YORK);
    });

    afterAll(async () => {
      await nyRawPool?.end().catch(() => undefined);
    });

    beforeEach(async () => {
      await pool.query(
        'TRUNCATE partner_chain_claims, partner_circuit_breaker_events, partner_event_receipts, partner_credentials, partner_apps CASCADE',
      );
    });

    it('counts live receipts and updates credential timestamps in exact UTC under America/New_York', async () => {
      const adapter = new PostgresPartnerAdapter(nyPool);
      const startUtc = new Date('2026-11-15T05:00:00.000Z');
      const beforeUtc = new Date('2026-11-15T04:59:59.000Z');
      const afterUtc = new Date('2026-11-15T05:00:01.000Z');

      await adapter.insertPartnerEventReceipt({
        partner_key: 'ny_partner',
        event_id: 'evt-before',
        credential_env: 'live',
        action_key: 'signup',
        outcome: 'accepted',
        config_revision: 1,
        createdAt: beforeUtc,
      });
      await adapter.insertPartnerEventReceipt({
        partner_key: 'ny_partner',
        event_id: 'evt-after',
        credential_env: 'live',
        action_key: 'signup',
        outcome: 'accepted',
        config_revision: 1,
        createdAt: afterUtc,
      });

      await expect(
        adapter.countAcceptedLivePartnerReceiptsSince('ny_partner', startUtc),
      ).resolves.toBe(1);

      await adapter.createPartnerCredential({
        partner_key: 'ny_partner',
        credential_id: 'pk_ny_1',
        env: 'live',
        status: 'active',
        secret_hash: 'h',
        secret_salt: 's',
      });
      await adapter.touchPartnerCredentialLastUsed('pk_ny_1', startUtc);
      const cred = await adapter.findPartnerCredentialForVerify('pk_ny_1');
      expect(cred?.last_used_at).toEqual(startUtc);
    });
  });
});
