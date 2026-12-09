import type { Pool, PoolClient } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { DirectPgTransactionAdapter } from 'src/data-access/postgres/pg-sql';
import { PostgresTransactionAdapter } from 'src/data-access/postgres/transaction.postgres.adapter';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { newObjectIdHex } from './admin-b2-pg.helpers';
import {
  describeAdminInvitePortContract,
  type AdminInviteContractHarness,
} from './admin-invite.port.contract';
import { PostgresAdminInviteAdapter } from './admin-invite.postgres.adapter';
import type { AdminGeoScope } from './scope/admin-geo-scope';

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

function buildScope(
  kind: string | null,
  regionIds: string[] | null,
  countryCodes: string[] | null,
): AdminGeoScope | undefined {
  if (!kind) return undefined;
  if (kind === 'region') {
    return { kind: 'region', regionIds: regionIds ?? [] };
  }
  if (kind === 'country') {
    return { kind: 'country', countryCodes: countryCodes ?? [] };
  }
  return { kind: kind as AdminGeoScope['kind'] };
}

describePostgres('PostgresAdminInviteAdapter (PostgreSQL 19)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema = '';
  let brokenSchema = '';
  let storeSeq = 0;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('admininvitemain');
    brokenSchema = await server.createSchema('admininvitebroken');
    pool = server.newPool(6);
    await applyAllMigrations(pool, schema);

    await pool.query(`
      CREATE VIEW "${brokenSchema}".user_admins AS
      SELECT NULL::text AS id,
             NULL::bigint AS seq,
             NULL::text AS username,
             NULL::text AS email,
             NULL::text AS password,
             NULL::text AS role,
             NULL::boolean AS role_stored_null,
             NULL::bigint AS session_version,
             NULL::boolean AS session_version_stored_null,
             NULL::text AS scope_kind,
             NULL::text[] AS scope_region_ids,
             NULL::text[] AS scope_country_codes,
             NULL::timestamptz AS created_at,
             NULL::timestamptz AS updated_at
      FROM (VALUES (1)) AS v(n)
      WHERE v.n / (v.n - 1) = 1;

      CREATE VIEW "${brokenSchema}".admin_tokens AS
      SELECT NULL::text AS id,
             NULL::text AS email,
             NULL::text AS token_hash,
             NULL::text AS purpose,
             NULL::text AS admin_id,
             NULL::integer AS session_version,
             NULL::text AS role,
             NULL::jsonb AS scope,
             NULL::timestamptz AS expires_at,
             NULL::timestamptz AS used_at,
             NULL::timestamptz AS created_at,
             NULL::timestamptz AS updated_at
      FROM (VALUES (1)) AS v(n)
      WHERE v.n / (v.n - 1) = 1;

      CREATE VIEW "${brokenSchema}".admin_invite_states AS
      SELECT NULL::text AS id,
             NULL::text AS email,
             NULL::text AS active_token_hash,
             NULL::text AS lease_owner,
             NULL::timestamptz AS lease_expires_at,
             NULL::timestamptz AS created_at,
             NULL::timestamptz AS updated_at
      FROM (VALUES (1)) AS v(n)
      WHERE v.n / (v.n - 1) = 1;
    `);
  });

  afterAll(async () => {
    await server?.stop();
  });

  const makeHarness = (
    txKind: 'postgres' | 'direct',
  ): AdminInviteContractHarness => {
    const txAdapter =
      txKind === 'direct'
        ? new DirectPgTransactionAdapter(pool)
        : new PostgresTransactionAdapter(pool);

    return {
      supportsMissingRequiredTokenColumns: false,
      supportsNullTokenRoleDistinction: false,
      supportsAbsentStateTokenHash: false,
      port: () => new PostgresAdminInviteAdapter(pool, schema),
      brokenPort: () => new PostgresAdminInviteAdapter(pool, brokenSchema),
      run: (fn) => txAdapter.run(fn),
      reset: async () => {
        storeSeq = 0;
        await pool.query(
          `TRUNCATE "${schema}".admin_tokens, "${schema}".admin_invite_states, "${schema}".user_admins RESTART IDENTITY`,
        );
      },
      store: async (rows) => {
        for (const a of rows.admins ?? []) {
          storeSeq += 1;
          const hasVersion = Object.prototype.hasOwnProperty.call(
            a,
            'session_version',
          );
          const version = hasVersion ? a.session_version : null;
          const versionStoredNull = hasVersion && a.session_version === null;
          const scope = a.scope as AdminGeoScope | undefined;
          const scopeKind = scope?.kind ?? null;
          const regionIds =
            scope?.kind === 'region' ? (scope.regionIds ?? []) : null;
          const countryCodes =
            scope?.kind === 'country' ? (scope.countryCodes ?? []) : null;
          await pool.query(
            `INSERT INTO "${schema}".user_admins (
              id, username, email, password, role, role_stored_null,
              session_version, session_version_stored_null,
              scope_kind, scope_region_ids, scope_country_codes,
              created_at, updated_at
            ) VALUES (
              $1, $2, $3, $4, $5, $6, $7, $8, $9, $10::text[], $11::text[],
              $12::timestamptz, $12::timestamptz
            )`,
            [
              a._id.toLowerCase(),
              a.username,
              a.email,
              a.password,
              a.role ?? null,
              a.role === null ? true : null,
              version,
              versionStoredNull ? true : null,
              scopeKind,
              regionIds,
              countryCodes,
              new Date(Date.UTC(2000, 0, 1, 0, 0, storeSeq)).toISOString(),
            ],
          );
        }

        for (const t of rows.tokens ?? []) {
          storeSeq += 1;
          await pool.query(
            `INSERT INTO "${schema}".admin_tokens (
              id, email, token_hash, purpose, admin_id, session_version,
              role, scope, expires_at, used_at, created_at, updated_at
            ) VALUES (
              $1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::timestamptz, $10::timestamptz,
              $11::timestamptz, $11::timestamptz
            )`,
            [
              t._id.toLowerCase(),
              t.email,
              t.tokenHash,
              t.purpose,
              t.adminId ? t.adminId.toLowerCase() : null,
              t.sessionVersion ?? null,
              t.role ?? null,
              t.scope !== undefined ? JSON.stringify(t.scope) : null,
              t.expiresAt.toISOString(),
              t.usedAt ? t.usedAt.toISOString() : null,
              new Date(Date.UTC(2000, 0, 1, 0, 0, storeSeq)).toISOString(),
            ],
          );
        }

        for (const s of rows.states ?? []) {
          storeSeq += 1;
          await pool.query(
            `INSERT INTO "${schema}".admin_invite_states (
              id, email, active_token_hash, lease_owner, lease_expires_at,
              created_at, updated_at
            ) VALUES (
              $1, $2, $3, $4, $5::timestamptz, $6::timestamptz, $6::timestamptz
            )`,
            [
              s._id.toLowerCase() || newObjectIdHex(),
              s.email,
              s.activeTokenHash ?? null,
              s.leaseOwner ?? null,
              s.leaseExpiresAt ? s.leaseExpiresAt.toISOString() : null,
              new Date(Date.UTC(2000, 0, 1, 0, 0, storeSeq)).toISOString(),
            ],
          );
        }
      },
      admins: async () => {
        const { rows } = await pool.query<{
          id: string;
          username: string | null;
          email: string | null;
          password: string | null;
          role: string | null;
          role_stored_null: boolean | null;
          session_version: string | null;
          session_version_stored_null: boolean | null;
          scope_kind: string | null;
          scope_region_ids: string[] | null;
          scope_country_codes: string[] | null;
        }>(
          `SELECT id, username, email, password, role, role_stored_null,
                  session_version, session_version_stored_null,
                  scope_kind, scope_region_ids, scope_country_codes
           FROM "${schema}".user_admins
           ORDER BY seq ASC NULLS LAST, ctid ASC`,
        );
        return rows.map((row) => {
          const out: Record<string, unknown> = {
            _id: row.id,
            username: row.username,
            email: row.email,
            password: row.password,
          };
          if (row.role !== null) out.role = row.role;
          else if (row.role_stored_null === true) out.role = null;
          if (row.session_version !== null) {
            out.session_version = Number(row.session_version);
          } else if (row.session_version_stored_null === true) {
            out.session_version = null;
          }
          const scope = buildScope(
            row.scope_kind,
            row.scope_region_ids,
            row.scope_country_codes,
          );
          if (scope !== undefined) out.scope = scope;
          return out;
        });
      },
      tokens: async () => {
        const { rows } = await pool.query<{
          id: string;
          email: string;
          token_hash: string;
          purpose: 'invite' | 'reset';
          admin_id: string | null;
          session_version: number | null;
          role: string | null;
          scope: unknown;
          expires_at: Date;
          used_at: Date | null;
        }>(
          `SELECT id, email, token_hash, purpose, admin_id, session_version,
                  role, scope, expires_at, used_at
           FROM "${schema}".admin_tokens
           ORDER BY created_at ASC NULLS LAST, id ASC`,
        );
        return rows.map((row) => {
          const out: Record<string, unknown> = {
            _id: row.id,
            email: row.email,
            tokenHash: row.token_hash,
            purpose: row.purpose,
            expiresAt: row.expires_at,
            usedAt: row.used_at,
          };
          if (row.admin_id !== null) out.adminId = row.admin_id;
          if (row.session_version !== null) {
            out.sessionVersion = Number(row.session_version);
          }
          if (row.role !== null || row.purpose === 'reset') {
            out.role = row.role;
          }
          if (row.scope !== null) out.scope = row.scope;
          return out;
        });
      },
      states: async () => {
        const { rows } = await pool.query<{
          email: string;
          active_token_hash: string | null;
          lease_owner: string | null;
          lease_expires_at: Date | null;
        }>(
          `SELECT email, active_token_hash, lease_owner, lease_expires_at
           FROM "${schema}".admin_invite_states
           ORDER BY created_at ASC NULLS LAST, id ASC`,
        );
        return rows.map((row) => ({
          email: row.email,
          activeTokenHash: row.active_token_hash,
          leaseOwner: row.lease_owner,
          leaseExpiresAt: row.lease_expires_at,
        }));
      },
    };
  };

  describeAdminInvitePortContract('Postgres (PostgresTransactionAdapter)', () =>
    makeHarness('postgres'),
  );

  describeZones(
    'PostgresAdminInviteAdapter DirectPgTransactionAdapter + America/New_York TZ',
    () => {
      it('commits resetAdminPassword and consumeResetToken under DirectPgTransactionAdapter + America/New_York TZ', async () => {
        const h = makeHarness('direct');
        await h.reset();
        const adminId = '17b000000000000000000001';
        const tokenId = '17b000000000000000000002';
        const expiresAt = new Date('2099-11-22T05:00:00.000Z');
        const now = new Date('2099-11-15T05:00:00.000Z');
        const usedAt = new Date('2099-11-15T06:00:00.000Z');

        await h.store({
          admins: [
            {
              _id: adminId,
              username: 'Admin One',
              email: 'admin1@example.invalid',
              password: 'old',
              role: 'editor',
              session_version: 0,
              scope: { kind: 'hq' },
            },
          ],
          tokens: [
            {
              _id: tokenId,
              email: 'admin1@example.invalid',
              tokenHash: 'direct-tx-hash',
              purpose: 'reset',
              adminId,
              sessionVersion: 0,
              role: null,
              expiresAt,
              usedAt: null,
            },
          ],
        });

        await withSessionTimeZone(pool, 'America/New_York', async (client) => {
          const directTx = new DirectPgTransactionAdapter(pool);
          const result = await directTx.run(async (tx) => {
            const adapter = new PostgresAdminInviteAdapter(client, schema);
            const consumed = await adapter.consumeResetToken(
              {
                tokenHash: 'direct-tx-hash',
                email: 'admin1@example.invalid',
                notExpiredAt: now,
                usedAt,
              },
              tx,
            );
            const pw = await adapter.resetAdminPassword(
              { adminId, sessionVersion: 0, passwordHash: 'new-pw' },
              tx,
            );
            return { consumed, pw };
          });

          expect(result.consumed?.usedAt?.toISOString()).toBe(
            usedAt.toISOString(),
          );
          expect(result.pw).toEqual({ matchedCount: 1 });
        });
      });
    },
  );
});
