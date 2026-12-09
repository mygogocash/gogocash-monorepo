import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
} from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeMyCashbackClaimPortContract,
  type MyCashbackClaimContractHarness,
  type Row,
} from './mycashback-claim.port.contract';
import { PostgresMyCashbackClaimAdapter } from './mycashback-claim.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[mycashback-claim postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;
const utc = (col: string) =>
  `to_char(${col} AT TIME ZONE 'UTC', ${UTC_FMT}) AS ${col}`;

function oidHex(value: unknown): string {
  if (value instanceof Types.ObjectId) return value.toHexString().toLowerCase();
  if (typeof value === 'string' && /^[0-9a-f]{24}$/i.test(value)) {
    return value.toLowerCase();
  }
  throw new Error(`Expected ObjectId or 24-hex string, got ${String(value)}`);
}

function isoOrNull(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) return value.toISOString();
  return new Date(String(value)).toISOString();
}

function createHarness(
  pool: Pool,
  schema: string,
  emptySchema: string,
): MyCashbackClaimContractHarness {
  const exec = toPgExecutor(pool);
  const otpsTable = pgTable('mycashback_claim_otps', schema);
  const usersTable = pgTable('users', schema);
  const linksTable = pgTable('user_mycashback_links', schema);
  const accountsTable = pgTable('user_mycashbacks', schema);
  const fencedHashIndexName = `${schema}_fence_otp_hash_idx`;

  return {
    port: () => new PostgresMyCashbackClaimAdapter(pool, schema),
    brokenPort: () => new PostgresMyCashbackClaimAdapter(pool, emptySchema),
    isStoreDownError: (error) =>
      typeof error === 'object' &&
      error !== null &&
      (error as { code?: unknown }).code === '42P01',
    idOf: (hex) => hex.toLowerCase(),
    supportsNullExpiresAt: false,
    supportsMissingAttemptsVerified: false,
    supportsVersionField: false,
    duplicateKeyErrorMatch: { code: '23505' },
    reset: async () => {
      await pool.query(
        `DROP INDEX IF EXISTS "${schema}"."${fencedHashIndexName}"`,
      );
      await exec.query(
        pgSql`TRUNCATE TABLE ${otpsTable}, ${linksTable}, ${usersTable}, ${accountsTable} CASCADE`,
      );
    },
    fenceCodeHashes: async () => {
      await pool.query(
        `CREATE UNIQUE INDEX "${fencedHashIndexName}" ON "${schema}"."mycashback_claim_otps" (otp_hash)`,
      );
    },
    removeCode: async (hex) => {
      await exec.query(
        pgSql`DELETE FROM ${otpsTable} WHERE id = ${oidHex(hex)}`,
      );
    },
    storeCodes: async (rows: Row[]) => {
      for (const row of rows) {
        const linked = Array.isArray(row.linkedMyCashbackIds)
          ? row.linkedMyCashbackIds.map(oidHex)
          : [];
        const conflicted = Array.isArray(row.conflictedMyCashbackIds)
          ? row.conflictedMyCashbackIds.map(oidHex)
          : [];
        await exec.query(pgSql`
          INSERT INTO ${otpsTable} (
            id,
            user_id,
            channel,
            target,
            otp_hash,
            expires_at,
            attempts,
            verified,
            linked_mycashback_ids,
            conflicted_mycashback_ids,
            verified_at,
            created_at,
            updated_at
          ) VALUES (
            ${oidHex(row._id)},
            ${oidHex(row.userId)},
            ${String(row.channel)},
            ${String(row.target)},
            ${String(row.otpHash)},
            ${isoOrNull(row.expiresAt)}::timestamptz,
            ${Number(row.attempts ?? 0)},
            ${Boolean(row.verified ?? false)},
            ${linked}::text[],
            ${conflicted}::text[],
            ${isoOrNull(row.verifiedAt)}::timestamptz,
            ${isoOrNull(row.createdAt)}::timestamptz,
            ${isoOrNull(row.updatedAt)}::timestamptz
          )
        `);
      }
    },
    storeMembers: async (rows: Row[]) => {
      for (const row of rows) {
        const userId = oidHex(row._id);
        await exec.query(pgSql`
          INSERT INTO ${usersTable} (
            id,
            id_firebase,
            email,
            created_at,
            updated_at
          ) VALUES (
            ${userId},
            ${String(row.id_firebase)},
            ${typeof row.email === 'string' ? row.email : null},
            ${isoOrNull(row.createdAt)}::timestamptz,
            ${isoOrNull(row.updatedAt)}::timestamptz
          )
        `);
        if (Array.isArray(row.mycashback_linked_ids)) {
          for (let i = 0; i < row.mycashback_linked_ids.length; i += 1) {
            await exec.query(pgSql`
              INSERT INTO ${linksTable} (user_id, array_index, mycashback_id)
              VALUES (${userId}, ${i}, ${oidHex(row.mycashback_linked_ids[i])})
            `);
          }
        }
      }
    },
    storeAccounts: async (rows: Row[]) => {
      for (const row of rows) {
        const bannedStored = row.banned !== undefined;
        await exec.query(pgSql`
          INSERT INTO ${accountsTable} (
            id,
            buyer_id,
            buyer_token,
            phone_number,
            email,
            balance_stored,
            banned,
            banned_stored,
            created_at,
            updated_at
          ) VALUES (
            ${oidHex(row._id)},
            ${typeof row.buyerId === 'string' ? row.buyerId : null},
            ${typeof row.buyerToken === 'string' ? row.buyerToken : null},
            ${typeof row.phoneNumber === 'string' ? row.phoneNumber : null},
            ${typeof row.email === 'string' ? row.email : null},
            false,
            ${typeof row.banned === 'boolean' ? row.banned : null},
            ${bannedStored},
            ${isoOrNull(row.createdAt)}::timestamptz,
            ${isoOrNull(row.updatedAt)}::timestamptz
          )
        `);
      }
    },
    storedCodes: async () => {
      const rows = await pool.query<{
        id: string;
        user_id: string;
        channel: string;
        target: string;
        otp_hash: string;
        expires_at: string;
        attempts: number;
        verified: boolean;
        linked_mycashback_ids: string[];
        conflicted_mycashback_ids: string[];
        verified_at: string | null;
        created_at: string;
        updated_at: string;
      }>(`
        SELECT
          id,
          user_id,
          channel,
          target,
          otp_hash,
          ${utc('expires_at')},
          attempts,
          verified,
          linked_mycashback_ids,
          conflicted_mycashback_ids,
          ${utc('verified_at')},
          ${utc('created_at')},
          ${utc('updated_at')}
        FROM "${schema}"."mycashback_claim_otps"
        ORDER BY id COLLATE "C" ASC
      `);
      return rows.rows.map((r) => ({
        _id: r.id,
        userId: r.user_id,
        channel: r.channel,
        target: r.target,
        otpHash: r.otp_hash,
        expiresAt: new Date(r.expires_at),
        attempts: r.attempts,
        verified: r.verified,
        linkedMyCashbackIds: r.linked_mycashback_ids,
        conflictedMyCashbackIds: r.conflicted_mycashback_ids,
        verifiedAt: r.verified_at ? new Date(r.verified_at) : null,
        createdAt: new Date(r.created_at),
        updatedAt: new Date(r.updated_at),
      }));
    },
    storedMembers: async () => {
      const members = await pool.query<{
        id: string;
        id_firebase: string;
        email: string | null;
        created_at: string;
        updated_at: string;
      }>(`
        SELECT
          id,
          id_firebase,
          email,
          ${utc('created_at')},
          ${utc('updated_at')}
        FROM "${schema}"."users"
        ORDER BY id COLLATE "C" ASC
      `);
      const links = await pool.query<{
        user_id: string;
        array_index: number;
        mycashback_id: string;
      }>(`
        SELECT user_id, array_index, mycashback_id
        FROM "${schema}"."user_mycashback_links"
        ORDER BY user_id ASC, array_index ASC
      `);
      const byUser = new Map<string, string[]>();
      for (const link of links.rows) {
        const list = byUser.get(link.user_id) ?? [];
        list.push(link.mycashback_id);
        byUser.set(link.user_id, list);
      }
      return members.rows.map((m) => {
        const linked = byUser.get(m.id);
        return {
          _id: m.id,
          ...(m.email !== null ? { email: m.email } : {}),
          id_firebase: m.id_firebase,
          ...(linked && linked.length > 0
            ? { mycashback_linked_ids: linked }
            : {}),
          createdAt: new Date(m.created_at),
          updatedAt: new Date(m.updated_at),
        };
      });
    },
  };
}

describePostgres('PostgresMyCashbackClaimAdapter on PostgreSQL (#6399)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let emptySchema: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('mcbmain');
    emptySchema = await server.createSchema('mcbempty');
    pool = server.newPool(4);
    await applyAllMigrations(pool, schema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  it('refuses an invalid schema identifier', () => {
    expect(
      () =>
        new PostgresMyCashbackClaimAdapter({} as PgConnection, 'bad-schema!'),
    ).toThrow(/schema/i);
  });

  describeMyCashbackClaimPortContract('PostgreSQL', () =>
    createHarness(pool, schema, emptySchema),
  );

  describe('PostgreSQL linkToMember concurrency', () => {
    it('retries user_mycashback_links_pkey contention so concurrent links for the same member and distinct accounts both succeed', async () => {
      const h = createHarness(pool, schema, emptySchema);
      await h.reset();
      const memberId = '6399b1000000000000000001';
      const acc1 = '6399ac000000000000000001';
      const acc2 = '6399ac000000000000000002';
      await h.storeMembers([
        {
          _id: memberId,
          id_firebase: 'fb-race-1',
          createdAt: new Date('2026-11-01T00:00:00.000Z'),
          updatedAt: new Date('2026-11-01T00:00:00.000Z'),
        },
      ]);

      const port = h.port();
      const outcomes = await Promise.all([
        port.linkToMember(memberId, acc1),
        port.linkToMember(memberId, acc2),
      ]);
      expect(outcomes).toEqual(['linked', 'linked']);

      const members = await h.storedMembers();
      expect(
        (members[0].mycashback_linked_ids as string[]).slice().sort(),
      ).toEqual([acc1, acc2]);
    });

    it('treats concurrent linkToMember calls for the same member and same account as idempotent linked instead of held', async () => {
      const h = createHarness(pool, schema, emptySchema);
      await h.reset();
      const memberId = '6399b1000000000000000001';
      const acc1 = '6399ac000000000000000001';
      await h.storeMembers([
        {
          _id: memberId,
          id_firebase: 'fb-race-2',
          createdAt: new Date('2026-11-01T00:00:00.000Z'),
          updatedAt: new Date('2026-11-01T00:00:00.000Z'),
        },
      ]);

      const port = h.port();
      const outcomes = await Promise.all([
        port.linkToMember(memberId, acc1),
        port.linkToMember(memberId, acc1),
      ]);
      expect(outcomes).toEqual(['linked', 'linked']);

      const members = await h.storedMembers();
      expect(members[0].mycashback_linked_ids).toEqual([acc1]);
    });
  });

  describeZones(`with the database TimeZone ${ZONE}`, () => {
    let zonedPool: Pool;
    let database: string;
    const previousTz = process.env.TZ;

    beforeAll(async () => {
      const current = await pool.query(
        'SELECT quote_ident(current_database()) AS name',
      );
      database = (current.rows[0] as { name: string }).name;
      await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
      process.env.TZ = ZONE;
      zonedPool = server.newPool(4);
    });

    afterAll(async () => {
      if (previousTz === undefined) delete process.env.TZ;
      else process.env.TZ = previousTz;
      await server
        .newPool(1)
        .query(`ALTER DATABASE ${database} RESET TimeZone`);
    });

    describeMyCashbackClaimPortContract(`PostgreSQL, ${ZONE}`, () =>
      createHarness(zonedPool, schema, emptySchema),
    );
  });
});
