import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { describeMintLedgerRetentionPortContract } from './mint-ledger-retention.port.contract';
import { PostgresMintLedgerRetentionAdapter } from './mint-ledger-retention.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describeLive = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[mint-ledger-retention postgres spec] skipped: ${skipReason}`);
}

const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

describeLive('PostgresMintLedgerRetentionAdapter on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let brokenSchema: string;
  let adapter: PostgresMintLedgerRetentionAdapter;
  let brokenAdapter: PostgresMintLedgerRetentionAdapter;

  beforeAll(async () => {
    server = await startTestPostgres();
    pool = server.newPool(2);
    schema = await server.createSchema('mintledgerret');
    brokenSchema = await server.createSchema('mintledgerretbroken');
    await applyAllMigrations(pool, schema);
    await pool.query(`
      CREATE VIEW "${brokenSchema}".affiliate_mint_reservations AS
      SELECT (1 / 0)::text AS id, (1 / 0)::text AS status,
             (1 / 0)::text AS user_id, (1 / 0)::text AS user_id_kind,
             (1 / 0)::numeric AS offer_id, (1 / 0)::text AS offer_id_kind,
             (1 / 0)::numeric AS merchant_id, (1 / 0)::text AS merchant_id_kind,
             now() AS created_at, now() AS expires_at
      WHERE (1 / 0) = 0;
      CREATE VIEW "${brokenSchema}".users AS
      SELECT (1 / 0)::text AS id, now() AS anonymized_at, now() AS deletion_requested_at
      WHERE (1 / 0) = 0;
      CREATE VIEW "${brokenSchema}".offers AS
      SELECT (1 / 0)::text AS source, (1 / 0)::bigint AS offer_id,
             (1 / 0)::bigint AS merchant_id, (1 / 0)::bigint AS provider_offer_id,
             (1 / 0)::bigint AS provider_merchant_id
      WHERE (1 / 0) = 0;
      CREATE VIEW "${brokenSchema}".conversions AS
      SELECT (1 / 0)::text AS id, (1 / 0)::text AS user_id, (1 / 0)::bigint AS offer_id,
             (1 / 0)::bigint AS merchant_id, (1 / 0)::text AS source,
             (1 / 0)::text AS conversion_status, now() AS datetime_conversion,
             now() AS lifecycle_occurred_at, now() AS updated_at
      WHERE (1 / 0) = 0;
    `);
    adapter = new PostgresMintLedgerRetentionAdapter(pool, schema);
    brokenAdapter = new PostgresMintLedgerRetentionAdapter(pool, brokenSchema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  const reset = async (): Promise<void> => {
    await pool.query(
      `TRUNCATE "${schema}".affiliate_mint_reservations, "${schema}".conversions, "${schema}".users, "${schema}".offers CASCADE`,
    );
  };

  const seedReservations = async (
    rows: readonly Record<string, unknown>[],
  ): Promise<void> => {
    for (const row of rows) {
      const id = String(row._id);
      const status = typeof row.status === 'string' ? row.status : 'committed';
      const userId =
        row.user_id instanceof Types.ObjectId
          ? row.user_id.toHexString()
          : typeof row.user_id === 'string'
            ? row.user_id.toLowerCase()
            : null;
      const userIdKind = userId !== null ? 'value' : null;
      const offerId = row.offer_id != null ? String(row.offer_id) : null;
      const offerIdKind = offerId !== null ? 'value' : null;
      const merchantId =
        row.merchant_id != null ? String(row.merchant_id) : null;
      const merchantIdKind = merchantId !== null ? 'value' : null;
      const createdAt =
        row.created_at instanceof Date ? row.created_at.toISOString() : null;
      const expiresAt =
        row.expires_at instanceof Date ? row.expires_at.toISOString() : null;

      await pool.query(
        `INSERT INTO "${schema}".affiliate_mint_reservations (
           id, status,
           user_id, user_id_kind,
           offer_id, offer_id_kind,
           merchant_id, merchant_id_kind,
           created_at, expires_at
         ) VALUES (
           $1, $2,
           $3, $4,
           $5::numeric, $6,
           $7::numeric, $8,
           $9::timestamptz, $10::timestamptz
         )`,
        [
          id,
          status,
          userId,
          userIdKind,
          offerId,
          offerIdKind,
          merchantId,
          merchantIdKind,
          createdAt,
          expiresAt,
        ],
      );
    }
  };

  const seedUsers = async (
    rows: readonly Record<string, unknown>[],
  ): Promise<void> => {
    for (const row of rows) {
      const id =
        row._id instanceof Types.ObjectId
          ? row._id.toHexString()
          : typeof row._id === 'string'
            ? row._id.toLowerCase()
            : new Types.ObjectId().toHexString();
      const idFirebase =
        typeof row.id_firebase === 'string' ? row.id_firebase : `fb_${id}`;
      const anonymizedAt =
        row.anonymized_at instanceof Date
          ? row.anonymized_at.toISOString()
          : null;
      const deletionRequestedAt =
        row.deletion_requested_at instanceof Date
          ? row.deletion_requested_at.toISOString()
          : null;
      await pool.query(
        `INSERT INTO "${schema}".users (id, id_firebase, anonymized_at, deletion_requested_at)
         VALUES ($1, $2, $3::timestamptz, $4::timestamptz)`,
        [id, idFirebase, anonymizedAt, deletionRequestedAt],
      );
    }
  };

  const reservations = async (): Promise<Record<string, unknown>[]> => {
    const res = await pool.query<{
      id: string;
      status: string;
      user_id: string | null;
      offer_id: string | null;
      merchant_id: string | null;
      created_at: string | null;
      expires_at: string | null;
    }>(
      `SELECT id, status, user_id, offer_id::text, merchant_id::text,
              to_char(created_at AT TIME ZONE 'UTC', ${UTC_FMT}) AS created_at,
              to_char(expires_at AT TIME ZONE 'UTC', ${UTC_FMT}) AS expires_at
         FROM "${schema}".affiliate_mint_reservations
         ORDER BY id ASC`,
    );
    return res.rows.map((r) => ({
      _id: r.id,
      status: r.status,
      user_id: r.user_id,
      offer_id: r.offer_id !== null ? Number(r.offer_id) : null,
      merchant_id: r.merchant_id !== null ? Number(r.merchant_id) : null,
      created_at: r.created_at !== null ? new Date(r.created_at) : null,
      expires_at: r.expires_at !== null ? new Date(r.expires_at) : null,
    }));
  };

  describeMintLedgerRetentionPortContract('PostgreSQL', () => ({
    port: () => adapter,
    reset,
    seedReservations,
    seedUsers,
    reservations,
  }));

  it('reads offer cards, retention orders, and extends future expiries preserving UTC instants under America/New_York', async () => {
    await reset();
    const member = new Types.ObjectId('6398a1000000000000000022');
    const other = new Types.ObjectId('6398a1000000000000000023');
    const createdAt = new Date('2026-07-01T10:00:00.000Z');
    const futureExpiry = new Date('2099-01-01T00:00:00.000Z');
    const extendedExpiry = new Date('2099-06-01T00:00:00.000Z');

    await seedReservations([
      {
        _id: 'future-1',
        status: 'committed',
        user_id: member,
        offer_id: 7001,
        merchant_id: 8001,
        created_at: createdAt,
        expires_at: futureExpiry,
      },
    ]);

    await pool.query(
      `INSERT INTO "${schema}".offers (id, source, offer_id, merchant_id, provider_offer_id, provider_merchant_id)
       VALUES ($1, 'involve', 7001, 8001, 9001, 9002),
              ($2, 'optimise', 7002, 8002, NULL, NULL)`,
      [new Types.ObjectId().toHexString(), new Types.ObjectId().toHexString()],
    );

    await pool.query(
      `INSERT INTO "${schema}".conversions (
         id, conversion_id, offer_id, offer_name, merchant_id, source, user_id,
         conversion_status, datetime_conversion, updated_at, currency, sale_amount, payout
       ) VALUES (
         $1, 1001, 7001, 'Shop', 8001, NULL, $2,
         'pending', $3::timestamptz, $4::timestamptz, 'THB', '100', '10'
       ), (
         $5, 1002, 7001, 'Shop', 8001, 'optimise', $2,
         'pending', $3::timestamptz, $4::timestamptz, 'THB', '100', '10'
       ), (
         $6, 1003, 7001, 'Shop', 8001, 'involve', $7,
         'pending', $3::timestamptz, $4::timestamptz, 'THB', '100', '10'
       )`,
      [
        new Types.ObjectId().toHexString(),
        member.toHexString(),
        createdAt.toISOString(),
        createdAt.toISOString(),
        new Types.ObjectId().toHexString(),
        new Types.ObjectId().toHexString(),
        other.toHexString(),
      ],
    );

    const client = await pool.connect();
    try {
      await client.query(`SET TIME ZONE 'America/New_York'`);
      const tzAdapter = new PostgresMintLedgerRetentionAdapter(client, schema);

      const cards = await tzAdapter.findInvolveOfferCards([7001, 7002]);
      expect(cards).toEqual([
        {
          offer_id: 7001,
          merchant_id: 8001,
          provider_offer_id: 9001,
          provider_merchant_id: 9002,
        },
      ]);

      const orders = await tzAdapter.findOrdersForRetention({
        memberIds: [member],
        offerIds: [7001],
        excludedSources: ['optimise', 'accesstrade', 'impact'],
        earliestMadeAt: createdAt,
        orderLimit: 10,
      });
      expect(orders).toHaveLength(1);
      expect((orders[0].datetime_conversion as Date).toISOString()).toBe(
        createdAt.toISOString(),
      );
      expect((orders[0].updatedAt as Date).toISOString()).toBe(
        createdAt.toISOString(),
      );

      const own = await tzAdapter.findOwnCommittedMints({
        memberIds: [member],
        offerIds: [7001],
      });
      expect(own).toHaveLength(1);
      expect((own[0].created_at as Date).toISOString()).toBe(
        createdAt.toISOString(),
      );

      await tzAdapter.extendReservationExpiry('future-1', extendedExpiry);
      const after = await reservations();
      expect((after[0].expires_at as Date).toISOString()).toBe(
        extendedExpiry.toISOString(),
      );
    } finally {
      client.release();
    }
  });

  it('rejects cleanly when the store refuses reads or writes', async () => {
    const member = new Types.ObjectId('6398a1000000000000000022');
    const now = new Date('2026-07-01T10:00:00.000Z');
    await expect(
      brokenAdapter.findDueReservations({
        now,
        windowEnd: new Date(now.getTime() + 60_000),
        limit: 10,
      }),
    ).rejects.toThrow();
    await expect(brokenAdapter.findLiveMembers([member])).rejects.toThrow();
    await expect(brokenAdapter.findInvolveOfferCards([7001])).rejects.toThrow();
    await expect(
      brokenAdapter.findOrdersForRetention({
        memberIds: [member],
        offerIds: [7001],
        excludedSources: ['optimise'],
        earliestMadeAt: now,
        orderLimit: 10,
      }),
    ).rejects.toThrow();
    await expect(
      brokenAdapter.findOwnCommittedMints({
        memberIds: [member],
        offerIds: [7001],
      }),
    ).rejects.toThrow();
    await expect(
      brokenAdapter.extendReservationExpiry('future-1', now),
    ).rejects.toThrow();
  });
});
