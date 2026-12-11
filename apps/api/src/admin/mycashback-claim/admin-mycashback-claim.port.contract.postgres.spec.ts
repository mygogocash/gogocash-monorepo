import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
} from 'src/data-access/postgres/pg-sql';
import { PostgresTransactionAdapter } from 'src/data-access/postgres/transaction.postgres.adapter';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeAdminMyCashbackClaimPortContract,
  type AdminMyCashbackClaimContractHarness,
  type Row,
} from './admin-mycashback-claim.port.contract';
import { PostgresAdminMyCashbackClaimAdapter } from './admin-mycashback-claim.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[admin-mycashback-claim postgres spec] skipped: ${skipReason}`);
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

async function createBrokenViews(
  pool: Pool,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`
    CREATE VIEW "${brokenSchema}"."mycashback_claim_otps" AS
    SELECT
      NULL::text AS id,
      NULL::text AS user_id,
      NULL::text AS channel,
      NULL::text AS target,
      NULL::text AS delivery_email,
      NULL::text AS otp_hash,
      NULL::timestamptz AS expires_at,
      NULL::integer AS attempts,
      NULL::boolean AS verified,
      NULL::text[] AS linked_mycashback_ids,
      NULL::text[] AS conflicted_mycashback_ids,
      NULL::timestamptz AS verified_at,
      NULL::timestamptz AS created_at,
      NULL::timestamptz AS updated_at
    FROM (VALUES (1)) AS v(n)
    WHERE v.n / (v.n - 1) = 1
  `);
  await pool.query(`
    CREATE VIEW "${brokenSchema}"."users" AS
    SELECT
      NULL::text AS id,
      NULL::text AS id_firebase,
      NULL::text AS email,
      NULL::text AS market,
      NULL::boolean AS disabled,
      NULL::timestamptz AS anonymized_at,
      NULL::timestamptz AS deletion_requested_at,
      NULL::timestamptz AS mycashback_linked_at,
      NULL::text AS mycashback_linked_by,
      NULL::timestamptz AS mycashback_link_released_at,
      NULL::timestamptz AS created_at,
      NULL::timestamptz AS updated_at
    FROM (VALUES (1)) AS v(n)
    WHERE v.n / (v.n - 1) = 1
  `);
  await pool.query(`
    CREATE VIEW "${brokenSchema}"."user_mycashback_links" AS
    SELECT
      NULL::text AS user_id,
      NULL::integer AS array_index,
      NULL::text AS mycashback_id
    FROM (VALUES (1)) AS v(n)
    WHERE v.n / (v.n - 1) = 1
  `);
  await pool.query(`
    CREATE VIEW "${brokenSchema}"."user_mycashbacks" AS
    SELECT
      NULL::tid AS ctid,
      NULL::text AS id,
      NULL::text AS buyer_id,
      NULL::text AS buyer_token,
      NULL::text AS phone_number,
      NULL::text AS email,
      NULL::boolean AS balance_stored,
      NULL::boolean AS banned,
      NULL::boolean AS banned_stored,
      NULL::timestamptz AS created_at,
      NULL::timestamptz AS updated_at
    FROM (VALUES (1)) AS v(n)
    WHERE v.n / (v.n - 1) = 1
  `);
}

function createHarness(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): AdminMyCashbackClaimContractHarness {
  const exec = toPgExecutor(pool);
  const otpsTable = pgTable('mycashback_claim_otps', schema);
  const usersTable = pgTable('users', schema);
  const linksTable = pgTable('user_mycashback_links', schema);
  const accountsTable = pgTable('user_mycashbacks', schema);
  const fencedHashIndexName = `${schema}_admin_fence_otp_hash_idx`;

  return {
    port: () => new PostgresAdminMyCashbackClaimAdapter(pool, schema),
    transactions: () => new PostgresTransactionAdapter(pool),
    brokenPort: () =>
      new PostgresAdminMyCashbackClaimAdapter(pool, brokenSchema),
    isStoreDownError: (error) => {
      if (typeof error !== 'object' || error === null) return false;
      const code = (error as { code?: unknown }).code;
      return code === '22012' || code === '55000';
    },
    idOf: (hex) => hex.toLowerCase(),
    supportsNullExpiresAt: false,
    supportsVersionField: false,
    supportsNullAnonymizedAt: false,
    supportsMultipleLiveCodesPerContact: false,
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
            delivery_email,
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
            ${typeof row.deliveryEmail === 'string' ? row.deliveryEmail : null},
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
            market,
            disabled,
            anonymized_at,
            deletion_requested_at,
            mycashback_linked_at,
            mycashback_linked_by,
            mycashback_link_released_at,
            created_at,
            updated_at
          ) VALUES (
            ${userId},
            ${String(row.id_firebase)},
            ${typeof row.email === 'string' ? row.email : null},
            ${typeof row.market === 'string' ? row.market : null},
            ${typeof row.disabled === 'boolean' ? row.disabled : null},
            ${isoOrNull(row.anonymized_at)}::timestamptz,
            ${isoOrNull(row.deletion_requested_at)}::timestamptz,
            ${isoOrNull(row.mycashback_linked_at)}::timestamptz,
            ${typeof row.mycashback_linked_by === 'string' ? row.mycashback_linked_by : null},
            ${isoOrNull(row.mycashback_link_released_at)}::timestamptz,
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
        delivery_email: string | null;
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
          delivery_email,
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
        ORDER BY created_at ASC, id COLLATE "C" ASC
      `);
      return rows.rows.map((r) => ({
        _id: r.id,
        userId: r.user_id,
        channel: r.channel,
        target: r.target,
        ...(r.delivery_email !== null
          ? { deliveryEmail: r.delivery_email }
          : {}),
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
        market: string | null;
        disabled: boolean | null;
        anonymized_at: string | null;
        deletion_requested_at: string | null;
        mycashback_linked_at: string | null;
        mycashback_linked_by: string | null;
        mycashback_link_released_at: string | null;
        created_at: string;
        updated_at: string;
      }>(`
        SELECT
          id,
          id_firebase,
          email,
          market,
          disabled,
          ${utc('anonymized_at')},
          ${utc('deletion_requested_at')},
          ${utc('mycashback_linked_at')},
          mycashback_linked_by,
          ${utc('mycashback_link_released_at')},
          ${utc('created_at')},
          ${utc('updated_at')}
        FROM "${schema}"."users"
        ORDER BY created_at ASC, id COLLATE "C" ASC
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
          ...(m.market !== null ? { market: m.market } : {}),
          ...(m.disabled !== null ? { disabled: m.disabled } : {}),
          ...(m.anonymized_at !== null
            ? { anonymized_at: new Date(m.anonymized_at) }
            : {}),
          ...(m.deletion_requested_at !== null
            ? { deletion_requested_at: new Date(m.deletion_requested_at) }
            : {}),
          ...(linked && linked.length > 0
            ? { mycashback_linked_ids: linked }
            : {}),
          ...(m.mycashback_linked_at !== null
            ? { mycashback_linked_at: new Date(m.mycashback_linked_at) }
            : {}),
          ...(m.mycashback_linked_by !== null
            ? { mycashback_linked_by: m.mycashback_linked_by }
            : {}),
          ...(m.mycashback_link_released_at !== null
            ? {
                mycashback_link_released_at: new Date(
                  m.mycashback_link_released_at,
                ),
              }
            : {}),
          createdAt: new Date(m.created_at),
          updatedAt: new Date(m.updated_at),
        };
      });
    },
  };
}

describePostgres(
  'PostgresAdminMyCashbackClaimAdapter on PostgreSQL (Wave 3C-8b)',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let pool: Pool;
    let schema: string;
    let brokenSchema: string;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('adminmcbmain');
      brokenSchema = await server.createSchema('adminmcbbroken');
      pool = server.newPool(6);
      await applyAllMigrations(pool, schema);
      await createBrokenViews(pool, brokenSchema);
    });

    afterAll(async () => {
      await server?.stop();
    });

    it('refuses an invalid schema identifier', () => {
      expect(
        () =>
          new PostgresAdminMyCashbackClaimAdapter(
            {} as PgConnection,
            'bad-schema!',
          ),
      ).toThrow(/schema/i);
    });

    describeAdminMyCashbackClaimPortContract('PostgreSQL', () =>
      createHarness(pool, schema, brokenSchema),
    );

    describe('PostgreSQL unique live-contact and expiry parity', () => {
      it('deletes an unverified code expiring at now when no other live code shares the contact', async () => {
        const h = createHarness(pool, schema, brokenSchema);
        await h.reset();
        const now = new Date('2099-11-18T05:00:00.000Z');
        await h.storeCodes([
          {
            _id: '6405cc000000000000000001',
            userId: '6405b1000000000000000002',
            channel: 'email',
            target: 'claim-a@example.invalid',
            deliveryEmail: 'claim-a@example.invalid',
            otpHash: 'synthetic-hash-1',
            expiresAt: now,
            attempts: 0,
            verified: false,
            linkedMyCashbackIds: [],
            conflictedMyCashbackIds: [],
            verifiedAt: null,
            createdAt: new Date('2099-11-01T05:00:00.000Z'),
            updatedAt: new Date('2099-11-01T05:00:00.000Z'),
          },
        ]);
        await h
          .port()
          .deleteExpiredCodes('email', 'claim-a@example.invalid', now);
        expect(await h.storedCodes()).toEqual([]);
      });

      it('answers false on hasLiveCodeOfAnotherMember when another member only holds an expired or expiring-now code', async () => {
        const h = createHarness(pool, schema, brokenSchema);
        await h.reset();
        const now = new Date('2099-11-18T05:00:00.000Z');
        await h.storeCodes([
          {
            _id: '6405cc000000000000000001',
            userId: '6405b1000000000000000002',
            channel: 'email',
            target: 'claim-a@example.invalid',
            deliveryEmail: 'claim-a@example.invalid',
            otpHash: 'synthetic-hash-1',
            expiresAt: now,
            attempts: 0,
            verified: false,
            linkedMyCashbackIds: [],
            conflictedMyCashbackIds: [],
            verifiedAt: null,
            createdAt: new Date('2099-11-01T05:00:00.000Z'),
            updatedAt: new Date('2099-11-01T05:00:00.000Z'),
          },
        ]);
        expect(
          await h
            .port()
            .hasLiveCodeOfAnotherMember(
              '6405b1000000000000000001',
              'email',
              'claim-a@example.invalid',
              now,
            ),
        ).toBe(false);
      });

      it('storeCode answers duplicate on uniq_live_mycashback_claim_contact and on fenced otp_hash collisions', async () => {
        const h = createHarness(pool, schema, brokenSchema);
        await h.reset();
        const expiresAt = new Date('2099-11-18T05:10:00.000Z');
        await h.storeCodes([
          {
            _id: '6405cc000000000000000001',
            userId: '6405b1000000000000000002',
            channel: 'email',
            target: 'claim-a@example.invalid',
            deliveryEmail: 'claim-a@example.invalid',
            otpHash: 'synthetic-hash-existing',
            expiresAt,
            attempts: 0,
            verified: false,
            linkedMyCashbackIds: [],
            conflictedMyCashbackIds: [],
            verifiedAt: null,
            createdAt: new Date('2099-11-01T05:00:00.000Z'),
            updatedAt: new Date('2099-11-01T05:00:00.000Z'),
          },
        ]);
        expect(
          await h
            .port()
            .storeCode(
              '6405b1000000000000000001',
              'email',
              'claim-a@example.invalid',
              {
                otpHash: 'synthetic-hash-distinct',
                deliveryEmail: 'delivery@example.invalid',
                expiresAt,
              },
            ),
        ).toBe('duplicate');

        await h.fenceCodeHashes();
        expect(
          await h
            .port()
            .storeCode(
              '6405b1000000000000000001',
              'email',
              'claim-b@example.invalid',
              {
                otpHash: 'synthetic-hash-existing',
                deliveryEmail: 'delivery@example.invalid',
                expiresAt,
              },
            ),
        ).toBe('duplicate');
      });
    });

    describe('PostgreSQL transaction concurrency', () => {
      it('serializes concurrent links to the same member so both distinct accounts are kept', async () => {
        const h = createHarness(pool, schema, brokenSchema);
        await h.reset();
        const memberId = '6405b1000000000000000001';
        const acc1 = '6405ac000000000000000001';
        const acc2 = '6405ac000000000000000002';
        await h.storeMembers([
          {
            _id: memberId,
            id_firebase: 'fb-admin-race-1',
            createdAt: new Date('2099-11-01T05:00:00.000Z'),
            updatedAt: new Date('2099-11-01T05:00:00.000Z'),
          },
        ]);

        const txAdapter = h.transactions();
        const link = {
          linkedAt: new Date('2099-11-18T05:00:00.000Z'),
          linkedBy: 'admin:race-op',
        };
        const outcomes = await Promise.all([
          txAdapter.run((tx) =>
            h.port().linkToMember(memberId, acc1, link, tx),
          ),
          txAdapter.run((tx) =>
            h.port().linkToMember(memberId, acc2, link, tx),
          ),
        ]);
        expect(outcomes).toEqual([true, true]);

        const members = await h.storedMembers();
        expect(
          (members[0].mycashback_linked_ids as string[]).slice().sort(),
        ).toEqual([acc1, acc2]);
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
        zonedPool = server.newPool(6);
      });

      afterAll(async () => {
        if (previousTz === undefined) delete process.env.TZ;
        else process.env.TZ = previousTz;
        await server
          .newPool(1)
          .query(`ALTER DATABASE ${database} RESET TimeZone`);
      });

      describeAdminMyCashbackClaimPortContract(`PostgreSQL, ${ZONE}`, () =>
        createHarness(zonedPool, schema, brokenSchema),
      );
    });
  },
);
