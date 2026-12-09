import { randomBytes } from 'node:crypto';

import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import type { PgConnection } from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { PostgresCommerceOrdersAdapter } from './commerce-orders.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[commerce-orders postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

function makeSchemaPool(
  rawPool: Pool,
  schema: string,
  timeZone?: string,
): PgConnection {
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

function makePoolWithSearchPath(pool: Pool, schema: string): Pool {
  return {
    query: (async (text: string, values?: unknown[]) => {
      const client = await pool.connect();
      try {
        await client.query(`SET search_path TO "${schema}"`);
        return await client.query(text, values);
      } finally {
        client.release();
      }
    }) as Pool['query'],
    connect: async () => {
      const client = await pool.connect();
      await client.query(`SET search_path TO "${schema}"`);
      return client;
    },
  } as unknown as Pool;
}

async function createBrokenViews(
  pool: Pool,
  brokenSchema: string,
): Promise<void> {
  const qSchema = `"${brokenSchema}"`;
  await pool.query(`
    CREATE SCHEMA IF NOT EXISTS ${qSchema};
    CREATE VIEW ${qSchema}.commerce_orders AS
    SELECT (1 / 0)::text AS id, ''::text AS order_number, ''::text AS user_id,
           '[]'::jsonb AS items, 'THB'::text AS currency,
           0::numeric AS subtotal_amount, 0::numeric AS total_amount,
           'pending_payment'::text AS status, 'unpaid'::text AS payment_status,
           NULL::text AS payment_provider, NULL::text AS checkout_session_id,
           NULL::jsonb AS shipping_address, NULL::text AS admin_note,
           NULL::timestamptz AS paid_at, NULL::timestamptz AS fulfilled_at,
           '[]'::jsonb AS history, NULL::jsonb AS extra,
           NULL::timestamptz AS created_at, NULL::timestamptz AS updated_at
    WHERE (1 / 0) = 0;
    CREATE VIEW ${qSchema}.commerce_payment_attempts AS
    SELECT (1 / 0)::text AS id, ''::text AS order_id, ''::text AS user_id,
           'stripe'::text AS provider, NULL::text AS provider_session_id,
           NULL::text AS checkout_url, ''::text AS idempotency_key,
           0::numeric AS amount, 'THB'::text AS currency,
           'created'::text AS status, '{}'::text[] AS provider_event_ids,
           NULL::timestamptz AS created_at, NULL::timestamptz AS updated_at,
           NULL::jsonb AS extra
    WHERE (1 / 0) = 0;
    CREATE VIEW ${qSchema}.commerce_inventory_reservations AS
    SELECT (1 / 0)::text AS id, ''::text AS product_id, ''::text AS order_id,
           ''::text AS user_id, ''::text AS variant_sku,
           1::integer AS quantity, 'active'::text AS status,
           now() AS expires_at, NULL::timestamptz AS created_at,
           NULL::timestamptz AS updated_at, NULL::jsonb AS extra
    WHERE (1 / 0) = 0;
    CREATE VIEW ${qSchema}.users AS
    SELECT (1 / 0)::text AS id, ''::text AS username
    WHERE (1 / 0) = 0;
  `);
}

describePostgres('PostgresCommerceOrdersAdapter on real PostgreSQL 19', () => {
  jest.setTimeout(60_000);
  const schemaName = `comm_ord_${process.pid}_${randomBytes(4).toString('hex')}`;
  const brokenSchema = `${schemaName}_broken`;
  let pg: TestPostgres;
  let pool: Pool;
  let adapter: PostgresCommerceOrdersAdapter;
  let brokenAdapter: PostgresCommerceOrdersAdapter;

  beforeAll(async () => {
    pg = await startTestPostgres();
    pool = pg.newPool(8);
    await pool.query(`CREATE SCHEMA IF NOT EXISTS "${schemaName}"`);
    await applyAllMigrations(pool, schemaName);
    await createBrokenViews(pool, brokenSchema);
    adapter = new PostgresCommerceOrdersAdapter(
      makePoolWithSearchPath(pool, schemaName),
      schemaName,
    );
    brokenAdapter = new PostgresCommerceOrdersAdapter(pool, brokenSchema);
  });

  afterAll(async () => {
    if (pool) {
      await pool
        .query(
          `DROP SCHEMA IF EXISTS "${schemaName}" CASCADE; DROP SCHEMA IF EXISTS "${brokenSchema}" CASCADE;`,
        )
        .catch(() => undefined);
      await pool.end();
    }
    if (pg) {
      await pg.stop();
    }
  });

  beforeEach(async () => {
    await pool.query(
      `TRUNCATE "${schemaName}".commerce_orders,
                  "${schemaName}".commerce_payment_attempts,
                  "${schemaName}".commerce_inventory_reservations,
                  "${schemaName}".users CASCADE`,
    );
  });

  it('creates, reads, updates, and transitions orders including transactional commitOrderStatusUpdate rollback', async () => {
    const prodId = new Types.ObjectId('64640e100000000000000001');
    const created = await adapter.createOrder({
      order_number: 'ORD-001',
      user_id: 'user-1',
      items: [
        {
          product_id: prodId,
          variant_sku: 'SKU-1',
          quantity: 2,
          unit_amount: 150,
          currency: 'THB',
          title: 'Tea Tin',
          image_url: 'https://media.example.invalid/tea.webp',
        },
      ],
      currency: 'THB',
      subtotal_amount: 300,
      total_amount: 300,
      payment_status: 'unpaid',
      shipping_address: { line1: '123 Tea St', city: 'Bangkok' },
      history: [
        {
          step: 'made',
          actor: { kind: 'member', admin_id: 'user-1', label: 'user-1' },
          note: 'created',
          at: new Date('2099-01-01T00:00:00.000Z'),
        },
      ],
    });

    expect(created._id).toBeInstanceOf(Types.ObjectId);
    expect(created.items[0]!.product_id).toEqual(prodId);

    await adapter.setOrderCheckoutSession(created._id, 'cs_test_1');
    const fetched = await adapter.findOrderById(created._id);
    expect(fetched?.checkout_session_id).toBe('cs_test_1');

    expect(await adapter.countPendingOrders('user-1', ['unpaid'])).toBe(1);
    expect(
      (await adapter.findLatestPendingOrder('user-1', ['unpaid']))?._id,
    ).toEqual(created._id);

    expect(await adapter.findCustomerOrders('user-1', 10)).toHaveLength(1);
    expect(
      await adapter.findAdminOrders({ status: 'pending_payment' }, 10),
    ).toHaveLength(1);
    expect(await adapter.findAdminOrders({ userIds: [] }, 10)).toHaveLength(0);

    // Transactional rollback when onUpdated throws
    await expect(
      adapter.commitOrderStatusUpdate(
        {
          orderId: created._id,
          patch: { status: 'paid', payment_status: 'paid' },
          historyStep: {
            step: 'paid',
            actor: { kind: 'admin', admin_id: 'admin-1', label: 'admin-1' },
            note: null,
            at: new Date('2099-01-02T00:00:00.000Z'),
          },
        },
        async () => {
          throw new Error('downstream failure');
        },
      ),
    ).rejects.toThrow('downstream failure');

    const afterRollback = await adapter.findOrderById(created._id);
    expect(afterRollback?.status).toBe('pending_payment');
    expect(afterRollback?.history).toHaveLength(1);

    // Transactional commit
    const committed = await adapter.commitOrderStatusUpdate(
      {
        orderId: created._id,
        patch: {
          status: 'fulfilled',
          payment_status: 'paid',
          fulfilled_at: new Date('2099-01-03T00:00:00.000Z'),
          admin_note: 'shipped',
        },
        historyStep: {
          step: 'sent',
          actor: { kind: 'admin', admin_id: 'admin-1', label: 'admin-1' },
          note: null,
          at: new Date('2099-01-03T00:00:00.000Z'),
        },
      },
      async () => Promise.resolve(),
    );
    expect(committed?.status).toBe('fulfilled');
    expect(committed?.admin_note).toBe('shipped');
    expect(committed?.history).toHaveLength(2);

    // markOrderPaid & markOrderCancelled
    const paidAt = new Date('2099-01-04T00:00:00.000Z');
    await adapter.markOrderPaid(created._id, paidAt, {
      step: 'paid',
      actor: { kind: 'system', admin_id: 'webhook', label: 'webhook' },
      note: null,
      at: paidAt,
    });
    expect((await adapter.findOrderById(created._id))?.paid_at).toEqual(paidAt);

    await adapter.markOrderCancelled(created._id, {
      step: 'cancelled',
      actor: { kind: 'system', admin_id: 'webhook', label: 'webhook' },
      note: null,
      at: paidAt,
    });
    const cancelled = await adapter.findOrderById(created._id);
    expect(cancelled?.status).toBe('cancelled');
    expect(cancelled?.payment_status).toBe('failed');
  });

  it('manages payment attempts idempotency, reusable pending lookup, save, and refund transitions', async () => {
    const orderId = new Types.ObjectId('64640e200000000000000001');
    await adapter.createPaymentAttempt({
      order_id: orderId,
      user_id: 'user-a',
      provider: 'stripe',
      provider_session_id: 'ps_1',
      checkout_url: 'https://checkout.example.invalid/1',
      idempotency_key: 'idem-1',
      amount: 200,
      currency: 'THB',
      status: 'pending',
    });

    const byUser = await adapter.findPaymentAttemptByIdempotencyKeyAndUser(
      'idem-1',
      'user-a',
    );
    expect(byUser?.provider_session_id).toBe('ps_1');
    expect(
      await adapter.findPaymentAttemptByIdempotencyKeyOtherUser(
        'idem-1',
        'user-b',
      ),
    ).toMatchObject({ user_id: 'user-a' });
    expect(
      await adapter.findPaymentAttemptByIdempotencyKeyOtherUser(
        'idem-1',
        'user-a',
      ),
    ).toBeNull();

    const reusable = await adapter.findReusablePendingAttempt(
      orderId,
      'user-a',
    );
    expect(reusable?.checkout_url).toBe('https://checkout.example.invalid/1');

    const record = await adapter.findPaymentAttemptByProviderSession('ps_1');
    expect(record).not.toBeNull();
    record!.status = 'succeeded';
    record!.provider_event_ids.push('evt_2');
    await adapter.savePaymentAttempt(record!);

    const updated = await adapter.findPaymentAttemptByProviderSession('ps_1');
    expect(updated?.status).toBe('succeeded');
    expect(updated?.provider_event_ids).toEqual(['evt_2']);

    await adapter.markPaymentAttemptsRefunded(orderId);
    const refunded = await adapter.findPaymentAttemptByProviderSession('ps_1');
    expect(refunded?.status).toBe('refunded');
  });

  it('inserts inventory reservations and claims them atomically without double-claiming under concurrency', async () => {
    const orderId = new Types.ObjectId('64640e300000000000000001');
    const p1 = new Types.ObjectId('64640e310000000000000001');
    const p2 = new Types.ObjectId('64640e310000000000000002');
    await adapter.insertReservations([
      {
        product_id: p1,
        order_id: orderId,
        user_id: 'user-1',
        variant_sku: 'SKU-A',
        quantity: 1,
        expires_at: new Date('2099-01-01T01:00:00.000Z'),
      },
      {
        product_id: p2,
        order_id: orderId,
        user_id: 'user-1',
        variant_sku: 'SKU-B',
        quantity: 2,
        expires_at: new Date('2099-01-01T01:00:00.000Z'),
      },
    ]);

    const claims = await Promise.all([
      adapter.claimNextActiveReservation(orderId, 'committed'),
      adapter.claimNextActiveReservation(orderId, 'committed'),
      adapter.claimNextActiveReservation(orderId, 'committed'),
    ]);
    const nonNull = claims.filter((c) => c !== null);
    expect(nonNull).toHaveLength(2);
    expect(nonNull.map((c) => c!.variant_sku).sort()).toEqual([
      'SKU-A',
      'SKU-B',
    ]);
  });

  it('looks up usernames by user ids from users table', async () => {
    const u1 = '64640e400000000000000001';
    const u2 = '64640e400000000000000002';
    await pool.query(
      `INSERT INTO "${schemaName}".users (id, id_firebase, username) VALUES ($1, $2, $3), ($4, $5, NULL)`,
      [u1, 'fb-1', 'alice', u2, 'fb-2'],
    );
    const map = await adapter.findUsernamesByIds([u1, u2, u1, '']);
    expect(map.get(u1)).toBe('alice');
    expect(map.get(u2)).toBe('');
    expect(map.size).toBe(2);
  });

  it('throws when the store fails across reads and writes', async () => {
    const oid = new Types.ObjectId('64640e500000000000000001');
    await expect(brokenAdapter.findOrderById(oid)).rejects.toThrow();
    await expect(
      brokenAdapter.findPaymentAttemptByProviderSession('ps'),
    ).rejects.toThrow();
    await expect(
      brokenAdapter.claimNextActiveReservation(oid, 'released'),
    ).rejects.toThrow();
    await expect(brokenAdapter.findUsernamesByIds(['u1'])).rejects.toThrow();
  });

  describeZones(`in TimeZone=${ZONE}`, () => {
    it('stores and reads order timestamps in UTC regardless of session TimeZone', async () => {
      const tzAdapter = new PostgresCommerceOrdersAdapter(
        makeSchemaPool(pool, schemaName, ZONE),
        schemaName,
      );
      const created = await tzAdapter.createOrder({
        order_number: 'ORD-NY-1',
        user_id: 'user-ny',
        items: [],
        currency: 'USD',
        subtotal_amount: 0,
        total_amount: 0,
        payment_status: 'unpaid',
        shipping_address: {},
        history: [],
      });
      const paidAt = new Date('2099-07-04T18:30:00.000Z');
      await tzAdapter.markOrderPaid(created._id, paidAt, {
        step: 'paid',
        actor: { kind: 'system', admin_id: 'webhook', label: 'webhook' },
        note: null,
        at: paidAt,
      });
      const found = await adapter.findOrderById(created._id);
      expect(found?.paid_at?.toISOString()).toBe(paidAt.toISOString());
      expect(found?.createdAt?.toISOString()).toBe(
        created.createdAt?.toISOString(),
      );
    });
  });
});
