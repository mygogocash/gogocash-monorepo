import mongoose, { Types } from 'mongoose';
import type { Model } from 'mongoose';

import {
  GOGOPASS_BILLING_LEDGER_REQUIRED_INDEXES,
  GOGOPASS_BILLING_LEDGER_SUPPORT_INDEXES,
} from '../src/customer-billing/gogopass-billing-ledger.contract';
import {
  migrateGoGoPassBillingLedger,
  type GoGoPassBillingLedgerMigrationDatabase,
} from '../src/customer-billing/gogopass-billing-ledger.migration';
import { GoGoPassBillingLedgerService } from '../src/customer-billing/gogopass-billing-ledger.service';
import {
  GoGoPassBillingEvent,
  GoGoPassBillingEventSchema,
} from '../src/customer-billing/schemas/gogopass-billing-ledger.schema';
import { User, UserSchema } from '../src/user/schemas/user.schema';

/**
 * The GoGoPass billing ledger expand migration and shadow writer against a
 * real replica set: real index builds (including the partial and unique
 * options the writer attests before it writes), the real satang backfill and
 * quarantine report, and real inserts through the immutable ledger schema.
 *
 * Every collection the migration names is mapped to a run-scoped name inside
 * the configured database and dropped afterwards, so the suite never touches
 * the shared `memberships`, inbox or redemption collections.
 *
 * Runs only when MONGO_URI is set, for example:
 *   MONGO_URI='mongodb://127.0.0.1:27017/gogopass_stress?replicaSet=rs0' \
 *     npm run test:e2e -w gogocash-api -- gogopass-ledger
 */
const MONGO_URI = process.env.MONGO_URI;
const suite = MONGO_URI ? describe : describe.skip;

const RUN = `${Date.now()}_${process.pid}`;
const scoped = (name: string) => `${name}_ledger_e2e_${RUN}`;
const ALL_INDEXES = [
  ...GOGOPASS_BILLING_LEDGER_REQUIRED_INDEXES,
  ...GOGOPASS_BILLING_LEDGER_SUPPORT_INDEXES,
];
const touchedCollections = new Set<string>([
  ...ALL_INDEXES.map((index) => index.collection),
  'gogopass_benefit_redemptions',
  'users',
]);

suite('GoGoPass billing ledger migration and writer — real Mongo', () => {
  let connection: mongoose.Connection;
  let database: GoGoPassBillingLedgerMigrationDatabase;
  let ledgerModel: Model<GoGoPassBillingEvent>;
  let ledger: GoGoPassBillingLedgerService;
  const valid = [
    new Types.ObjectId(),
    new Types.ObjectId(),
    new Types.ObjectId(),
  ];
  const invalid = new Types.ObjectId();
  const conflict = new Types.ObjectId();
  const done = new Types.ObjectId();

  beforeAll(async () => {
    // autoCreate off too: registering the ledger model must not create the
    // collection, or the dry-run "writes nothing" proof would see the
    // fixture's own collection instead of the migration's behaviour.
    connection = await mongoose
      .createConnection(MONGO_URI as string, {
        autoCreate: false,
        autoIndex: false,
      })
      .asPromise();
    const db = connection.db!;
    database = {
      collection: (name: string) =>
        db.collection(scoped(name)) as unknown as ReturnType<
          GoGoPassBillingLedgerMigrationDatabase['collection']
        >,
    };
    await db.collection(scoped('gogopass_benefit_redemptions')).insertMany([
      { _id: valid[0], base_fee: 20, discount_amount: 20, final_fee: 0 },
      { _id: valid[1], base_fee: 25.5, discount_amount: 20, final_fee: 5.5 },
      { _id: valid[2], base_fee: 30, discount_amount: 20, final_fee: 10 },
      // Not exact in satang: never rounded, quarantined.
      { _id: invalid, base_fee: 12.345, discount_amount: 12.345, final_fee: 0 },
      // Partial satang that disagrees with its floats: never overwritten.
      {
        _id: conflict,
        base_fee: 30,
        base_fee_minor: 3_100,
        discount_amount: 20,
        final_fee: 10,
      },
      {
        _id: done,
        base_fee: 20,
        base_fee_minor: 2_000,
        discount_amount: 20,
        discount_minor: 2_000,
        final_fee: 0,
        final_fee_minor: 0,
      },
    ]);
    ledgerModel = connection.model(
      GoGoPassBillingEvent.name,
      GoGoPassBillingEventSchema,
      scoped('gogopass_billing_events'),
    );
    const userModel = connection.model(User.name, UserSchema, scoped('users'));
    ledger = new GoGoPassBillingLedgerService(ledgerModel, userModel, {
      ledgerMode: 'shadow',
      reconciliationEnabled: false,
    });
  });

  afterAll(async () => {
    if (!connection) return;
    for (const name of touchedCollections) {
      await connection
        .db!.collection(scoped(name))
        .drop()
        .catch(() => undefined);
    }
    await connection.close();
  });

  async function redemption(id: Types.ObjectId) {
    return connection
      .db!.collection(scoped('gogopass_benefit_redemptions'))
      .findOne({ _id: id });
  }

  it('dry-run is the default and writes nothing', async () => {
    const report = await migrateGoGoPassBillingLedger(database, {
      apply: false,
    });

    expect(report.ready).toBe(false);
    expect(report.indexes.map((row) => [row.name, row.action])).toEqual(
      ALL_INDEXES.map((index) => [index.name, 'missing']),
    );
    expect(report.satang).toEqual({
      action: 'pending',
      conflicts: 1,
      convertible: 3,
      invalid: 1,
      needsReview: 2,
      pending: 5,
      ready: false,
      updated: 0,
    });
    const ledgerCollections = await connection
      .db!.listCollections({ name: scoped('gogopass_billing_events') })
      .toArray();
    expect(ledgerCollections).toHaveLength(0);
    expect(await redemption(valid[0])).not.toHaveProperty('base_fee_minor');
  });

  it('apply builds the exact indexes, migrates every convertible row, quarantines the rest, and is ready', async () => {
    const report = await migrateGoGoPassBillingLedger(database, {
      apply: true,
    });

    expect(report.indexes.map((row) => [row.name, row.action])).toEqual(
      ALL_INDEXES.map((index) => [index.name, 'created']),
    );
    expect(report.satang).toEqual({
      action: 'backfilled',
      conflicts: 1,
      convertible: 3,
      invalid: 1,
      needsReview: 2,
      pending: 5,
      ready: true,
      updated: 3,
    });
    expect(report.ready).toBe(true);

    for (const required of ALL_INDEXES) {
      const indexes = await connection
        .db!.collection(scoped(required.collection))
        .indexes();
      expect(indexes).toContainEqual(
        expect.objectContaining({
          key: required.key,
          name: required.name,
          ...(required.unique ? { unique: true } : {}),
          ...(required.partialFilterExpression
            ? { partialFilterExpression: required.partialFilterExpression }
            : {}),
        }),
      );
    }
    expect(await redemption(valid[1])).toMatchObject({
      base_fee_minor: 2_550,
      discount_minor: 2_000,
      final_fee_minor: 550,
    });
    expect(await redemption(invalid)).not.toHaveProperty('base_fee_minor');
    expect(await redemption(conflict)).toMatchObject({ base_fee_minor: 3_100 });
    expect(await redemption(conflict)).not.toHaveProperty('discount_minor');
  });

  it('a re-run reports ready with the same review list and changes nothing', async () => {
    const report = await migrateGoGoPassBillingLedger(database, {
      apply: true,
    });

    expect(report.ready).toBe(true);
    expect(report.indexes.every((row) => row.action === 'ready')).toBe(true);
    expect(report.satang).toMatchObject({
      action: 'ready',
      convertible: 0,
      needsReview: 2,
      updated: 0,
    });
  });

  it('records each charge once and every non-money event at 0 satang', async () => {
    const receivedAt = new Date();
    const base = {
      app_user_id: '0b8e1f5c-8d2e-4c1a-9f00-000000000001',
      currency: 'THB',
      environment: 'PRODUCTION',
      event_timestamp_ms: receivedAt.getTime() - 60_000,
      expiration_at_ms: receivedAt.getTime() + 30 * 24 * 60 * 60 * 1_000,
      original_transaction_id: `GPA.e2e-${RUN}`,
      period_type: 'NORMAL',
      price_in_purchased_currency: 49,
      product_id: 'gogopass_monthly_thb_v2',
      store: 'PLAY_STORE',
      transaction_id: `GPA.e2e-${RUN}..0`,
    };
    const send = (event: Record<string, unknown>) =>
      ledger.recordWebhookEvent(
        { api_version: '1.0', event: { ...base, ...event } },
        receivedAt,
      );

    await expect(
      send({ id: `${RUN}-1`, type: 'INITIAL_PURCHASE' }),
    ).resolves.toBe('recorded');
    // A redelivery under a new event id is the same charge.
    await expect(
      send({ id: `${RUN}-2`, type: 'INITIAL_PURCHASE' }),
    ).resolves.toBe('duplicate');
    for (const [id, type, extra] of [
      [`${RUN}-3`, 'BILLING_ISSUE', {}],
      [`${RUN}-4`, 'CANCELLATION', { cancel_reason: 'UNSUBSCRIBE' }],
      [`${RUN}-5`, 'UNCANCELLATION', {}],
      [
        `${RUN}-6`,
        'PRODUCT_CHANGE',
        { new_product_id: 'gogopass_annual_thb_v2' },
      ],
      [`${RUN}-7`, 'EXPIRATION', { expiration_reason: 'UNSUBSCRIBE' }],
    ] as const) {
      await expect(send({ id, type, ...extra })).resolves.toBe('recorded');
    }

    const rows = await ledgerModel
      .find({ store_transaction_id: base.transaction_id })
      .lean()
      .exec();
    expect(rows).toHaveLength(6);
    expect(
      Object.fromEntries(rows.map((row) => [row.event_type, row.price_minor])),
    ).toEqual({
      billing_issue: 0,
      cancel: 0,
      expiration: 0,
      initial: 4_900,
      product_change: 0,
      uncancel: 0,
    });

    // A support refund sent unsigned is still stored as money leaving.
    await expect(
      send({
        cancel_reason: 'CUSTOMER_SUPPORT',
        id: `${RUN}-8`,
        type: 'CANCELLATION',
      }),
    ).resolves.toBe('recorded');
    const [net] = await ledgerModel
      .aggregate<{ total: number }>([
        { $match: { store_transaction_id: base.transaction_id } },
        { $group: { _id: null, total: { $sum: '$price_minor' } } },
      ])
      .exec();
    expect(net.total).toBe(0);
    expect(
      await ledgerModel
        .findOne({
          event_type: 'refund',
          store_transaction_id: base.transaction_id,
        })
        .lean()
        .exec(),
    ).toMatchObject({ price_minor: -4_900, reason: 'customer_support' });
  });
});
