import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { describeInvolveMintQuotaPortContract } from './involve-mint-quota.port.contract';
import { PostgresInvolveMintQuotaAdapter } from './involve-mint-quota.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describeLive = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[involve-mint-quota postgres spec] skipped: ${skipReason}`);
}

const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

describeLive('PostgresInvolveMintQuotaAdapter on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let brokenSchema: string;
  let adapter: PostgresInvolveMintQuotaAdapter;
  let brokenAdapter: PostgresInvolveMintQuotaAdapter;

  beforeAll(async () => {
    server = await startTestPostgres();
    pool = server.newPool(2);
    schema = await server.createSchema('involvemintquota');
    brokenSchema = await server.createSchema('involvemintquotabroken');
    await applyAllMigrations(pool, schema);
    await pool.query(`
      CREATE VIEW "${brokenSchema}".deeplinks AS
      SELECT (1 / 0)::text AS id,
             (1 / 0)::text AS user_id,
             (1 / 0)::text AS user_id_kind,
             (1 / 0)::bigint AS merchant_id,
             (1 / 0)::text AS source,
             (1 / 0)::text AS source_kind,
             now() AS created_at
      WHERE (1 / 0) = 0;
    `);
    adapter = new PostgresInvolveMintQuotaAdapter(pool, schema);
    brokenAdapter = new PostgresInvolveMintQuotaAdapter(pool, brokenSchema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  const reset = async (): Promise<void> => {
    await pool.query(`TRUNCATE "${schema}".deeplinks`);
  };

  const seedLinks = async (
    rows: readonly Record<string, unknown>[],
  ): Promise<void> => {
    for (const row of rows) {
      const id =
        row._id instanceof Types.ObjectId
          ? row._id.toHexString()
          : typeof row._id === 'string' && /^[0-9a-fA-F]{24}$/.test(row._id)
            ? row._id.toLowerCase()
            : new Types.ObjectId().toHexString();
      const userId =
        row.user_id instanceof Types.ObjectId
          ? row.user_id.toHexString()
          : typeof row.user_id === 'string'
            ? row.user_id.toLowerCase()
            : null;
      const userIdKind = userId !== null ? 'objectid' : null;
      const merchantId =
        row.merchant_id != null ? String(row.merchant_id) : null;
      const source = typeof row.source === 'string' ? row.source : null;
      const sourceKind = source !== null ? 'string' : null;
      const createdAt =
        row.createdAt instanceof Date
          ? row.createdAt.toISOString()
          : row.created_at instanceof Date
            ? row.created_at.toISOString()
            : null;

      await pool.query(
        `INSERT INTO "${schema}".deeplinks (
           id, user_id, user_id_kind, merchant_id, source, source_kind, created_at
         ) VALUES ($1, $2, $3, $4::bigint, $5, $6, $7::timestamptz)`,
        [id, userId, userIdKind, merchantId, source, sourceKind, createdAt],
      );
    }
  };

  const links = async (): Promise<Record<string, unknown>[]> => {
    const res = await pool.query<{
      id: string;
      user_id: string | null;
      merchant_id: string | null;
      source: string | null;
      created_at: string | null;
    }>(
      `SELECT id, user_id, merchant_id::text, source,
              to_char(created_at AT TIME ZONE 'UTC', ${UTC_FMT}) AS created_at
         FROM "${schema}".deeplinks
         ORDER BY id ASC`,
    );
    return res.rows.map((r) => ({
      _id: r.id,
      user_id: r.user_id,
      merchant_id: r.merchant_id !== null ? Number(r.merchant_id) : null,
      source: r.source,
      createdAt: r.created_at !== null ? new Date(r.created_at) : null,
    }));
  };

  describeInvolveMintQuotaPortContract('PostgreSQL', () => ({
    port: () => adapter,
    reset,
    seedLinks,
    links,
  }));

  it('aggregates brand counts per member excluding xtra clicks and respects non-UTC TimeZone', async () => {
    await reset();
    const memberA = new Types.ObjectId('6398a1000000000000000011');
    const memberB = new Types.ObjectId('6398a1000000000000000012');
    const boundary = new Date('2026-07-15T12:00:00.000Z');
    await seedLinks([
      {
        user_id: memberA,
        merchant_id: 10,
        source: 'involve',
        createdAt: boundary,
      },
      {
        user_id: memberA,
        merchant_id: 10,
        source: 'involve',
        createdAt: boundary,
      },
      {
        user_id: memberA,
        merchant_id: 20,
        source: 'involve',
        createdAt: new Date(boundary.getTime() - 1),
      },
      {
        user_id: memberB,
        merchant_id: 30,
        source: 'involve_xtra_click',
        createdAt: boundary,
      },
    ]);

    const client = await pool.connect();
    try {
      await client.query(`SET TIME ZONE 'America/New_York'`);
      const tzAdapter = new PostgresInvolveMintQuotaAdapter(client, schema);
      const counts = await tzAdapter.aggregateBrandCountsPerMember();
      expect(counts.map((c) => [String(c._id), c.n])).toEqual([
        [memberA.toHexString(), 2],
      ]);
      const windowRows = await tzAdapter.listWindowMints(boundary);
      expect(windowRows).toHaveLength(2);
      expect(
        windowRows.every((r) => String(r.user_id) === memberA.toHexString()),
      ).toBe(true);
    } finally {
      client.release();
    }
  });

  it('rejects cleanly when the store refuses reads instead of returning empty', async () => {
    const member = new Types.ObjectId('6398a1000000000000000011').toHexString();
    await expect(brokenAdapter.listWindowMints(new Date())).rejects.toThrow();
    await expect(
      brokenAdapter.aggregateBrandCountsPerMember(),
    ).rejects.toThrow();
    await expect(
      brokenAdapter.distinctMerchantsForMember(member),
    ).rejects.toThrow();
  });
});
