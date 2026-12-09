import type { Pool, PoolClient } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { newObjectIdHex } from '../admin-b2-pg.helpers';
import {
  describeAdminSessionPortContract,
  type AdminSessionContractHarness,
  type SeedAdmin,
  type SeedChain,
} from './admin-session.port.contract';
import { PostgresAdminSessionAdapter } from './admin-session.postgres.adapter';
import type { AdminSessionChannel } from './admin-session.service';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

async function withSessionTimeZone<T>(
  pool: Pool,
  timeZone: string,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query(`SET TIME ZONE '${timeZone}'`);
    return await fn(client);
  } finally {
    await client.query('SET TIME ZONE DEFAULT');
    client.release();
  }
}

describePostgres('PostgresAdminSessionAdapter (PostgreSQL 19)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema = '';
  let brokenSchema = '';

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('adminsessionmain');
    brokenSchema = await server.createSchema('adminsessionbroken');
    pool = server.newPool(6);
    await applyAllMigrations(pool, schema);
    // AdminSessionPort contract seeds twin admins sharing `email: 'twin@example.invalid'`
    // to verify id predicates; drop the unused email unique index in this test schema only.
    await pool.query(`DROP INDEX IF EXISTS "${schema}".user_admins_email_1`);

    await pool.query(`
      CREATE VIEW "${brokenSchema}".user_admins AS
      SELECT NULL::text AS id,
             NULL::text AS email,
             NULL::text AS username,
             NULL::text AS role,
             NULL::boolean AS role_stored_null,
             NULL::bigint AS session_version,
             NULL::boolean AS session_version_stored_null,
             NULL::timestamptz AS updated_at
      FROM (VALUES (1)) AS v(n)
      WHERE v.n / (v.n - 1) = 1;

      CREATE VIEW "${brokenSchema}".admin_refresh_chains AS
      SELECT NULL::text AS id,
             NULL::text AS admin_id,
             NULL::text AS chain_id,
             NULL::text AS session_channel,
             NULL::text AS current_jti,
             NULL::timestamptz AS revoked_at,
             NULL::timestamptz AS expires_at,
             NULL::timestamptz AS created_at,
             NULL::timestamptz AS updated_at
      FROM (VALUES (1)) AS v(n)
      WHERE v.n / (v.n - 1) = 1;
    `);
  });

  afterAll(async () => {
    await server?.stop();
  });

  const harness = (): AdminSessionContractHarness => ({
    supportsAbsentRevokedAt: false,
    port: () => new PostgresAdminSessionAdapter(pool, schema),
    brokenPort: () => new PostgresAdminSessionAdapter(pool, brokenSchema),
    isStoreDownError: (error) =>
      error instanceof Error &&
      (/statement on the test database failed/i.test(error.message) ||
        /division by zero|cannot insert into|cannot update view|automatically updatable/i.test(
          error.message,
        )),
    reset: async () => {
      await pool.query(
        `TRUNCATE "${schema}".admin_refresh_chains, "${schema}".user_admins RESTART IDENTITY`,
      );
    },
    storeAdmins: async (rows: SeedAdmin[]) => {
      for (const row of rows) {
        const hasVersion = Object.prototype.hasOwnProperty.call(
          row,
          'session_version',
        );
        const version = hasVersion ? row.session_version : null;
        const versionStoredNull = hasVersion && row.session_version === null;
        await pool.query(
          `INSERT INTO "${schema}".user_admins (
            id, email, username, role, password, session_version, session_version_stored_null
          ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            row._id.toLowerCase(),
            row.email,
            row.username,
            row.role,
            row.password,
            version,
            versionStoredNull ? true : null,
          ],
        );
      }
    },
    storeChains: async (rows: SeedChain[]) => {
      let idx = 0;
      for (const row of rows) {
        idx += 1;
        await pool.query(
          `INSERT INTO "${schema}".admin_refresh_chains (
            id, admin_id, chain_id, session_channel, current_jti, revoked_at, expires_at, created_at, updated_at
          ) VALUES ($1, $2, $3, $4, $5, $6::timestamptz, $7::timestamptz, $8::timestamptz, $8::timestamptz)`,
          [
            newObjectIdHex(),
            row.admin_id.toLowerCase(),
            row.chain_id,
            row.session_channel,
            row.current_jti,
            row.revoked_at ? row.revoked_at.toISOString() : null,
            row.expires_at.toISOString(),
            new Date(Date.UTC(2000, 0, 1, 0, 0, idx)).toISOString(),
          ],
        );
      }
    },
    storedAdmins: async () => {
      const { rows } = await pool.query<{
        id: string;
        session_version: string | null;
        session_version_stored_null: boolean | null;
      }>(
        `SELECT id, session_version, session_version_stored_null
         FROM "${schema}".user_admins
         ORDER BY seq ASC NULLS LAST, ctid ASC`,
      );
      return rows.map((row) => ({
        _id: row.id,
        ...(row.session_version !== null
          ? { session_version: Number(row.session_version) }
          : row.session_version_stored_null === true
            ? { session_version: null }
            : {}),
      }));
    },
    storedChains: async () => {
      const { rows } = await pool.query<{
        admin_id: string;
        chain_id: string;
        session_channel: AdminSessionChannel;
        current_jti: string;
        revoked_at: Date | null;
        expires_at: Date;
      }>(
        `SELECT admin_id, chain_id, session_channel, current_jti, revoked_at, expires_at
         FROM "${schema}".admin_refresh_chains
         ORDER BY created_at ASC NULLS LAST, id ASC`,
      );
      return rows.map((row) => ({
        admin_id: row.admin_id,
        chain_id: row.chain_id,
        session_channel: row.session_channel,
        current_jti: row.current_jti,
        revoked_at: row.revoked_at,
        expires_at: row.expires_at,
      }));
    },
  });

  describeAdminSessionPortContract('Postgres', harness);

  describeZones('America/New_York TimeZone parity', () => {
    it('preserves UTC rotation and expiry instants under America/New_York session TimeZone', async () => {
      await harness().reset();
      const adminId = 'a00000000000000000000099';
      const expires = new Date('2099-11-30T05:00:00.000Z');
      const nextExpires = new Date('2099-12-07T05:00:00.000Z');
      const revokedAt = new Date('2099-11-23T05:00:00.000Z');

      await withSessionTimeZone(pool, 'America/New_York', async (client) => {
        const adapter = new PostgresAdminSessionAdapter(client, schema);
        await adapter.startChain({
          adminId,
          chainId: 'tz-chain-1',
          channel: 'web',
          currentJti: 'jti-1',
          expiresAt: expires,
        });
        const prev = await adapter.rotateChain({
          adminId,
          chainId: 'tz-chain-1',
          channel: 'web',
          presentedJti: 'jti-1',
          nextJti: 'jti-2',
          nextExpiresAt: nextExpires,
          revokedAt,
        });
        expect(prev).toEqual({
          admin_id: adminId,
          chain_id: 'tz-chain-1',
          session_channel: 'web',
          current_jti: 'jti-1',
          revoked_at: null,
          expires_at: expires,
        });
        const reused = await adapter.rotateChain({
          adminId,
          chainId: 'tz-chain-1',
          channel: 'web',
          presentedJti: 'jti-1',
          nextJti: 'jti-3',
          nextExpiresAt: nextExpires,
          revokedAt,
        });
        expect(reused?.expires_at.toISOString()).toBe(
          nextExpires.toISOString(),
        );
      });
    });
  });
});
