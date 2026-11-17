import mongoose, { Connection, Model, Types } from 'mongoose';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { legacyPurchasePointKey } from './legacy-reward-identity';
import { MongoTasksAdapter } from './tasks.mongo.adapter';
import { TasksService } from './tasks.service';

jest.mock('src/utils/helper', () => ({
  rateCurrencyUSD: jest.fn().mockResolvedValue({ THB: 35 }),
}));

/*
 * #5602 item 2 (founder answer A, "hold"), on a real `conversions` and
 * `users` collection with the real schemas. The unit specs prove what the
 * writer sends; this proves the strict Conversion schema keeps the hold stamp,
 * that the scan finds a held purchase after its 30-day window, and that the
 * completion fence lets two overlapping runs pay it once.
 */

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const suite = baseMongoUri ? describe : describe.skip;

suite('#5602 purchase points hold: real Mongo', () => {
  jest.setTimeout(30_000);

  const database = `purchase_points_hold_${process.pid}_${Date.now()}`;
  const mongoUri = baseMongoUri
    ? localMongoDatabaseUri(baseMongoUri, database)
    : '';
  const DAY = 24 * 60 * 60 * 1000;
  const NOW = new Date('2026-11-06T00:00:00.000Z');
  let connection: Connection;
  let conversionModel: Model<Conversion>;
  let userModel: Model<User>;
  // The ledger's own guard, as the real one keys it: one credit per key.
  let ledger: Map<string, number>;
  let service: TasksService;

  beforeAll(async () => {
    connection = await mongoose.createConnection(mongoUri).asPromise();
    conversionModel = connection.model(
      'HoldConversion',
      ConversionSchema,
      'conversions',
    );
    userModel = connection.model('HoldUser', UserSchema, 'users');
    await Promise.all([
      connection.createCollection('conversions'),
      connection.createCollection('users'),
    ]);
    await Promise.all([conversionModel.init(), userModel.init()]);
  });

  afterAll(async () => {
    await connection?.dropDatabase();
    await connection?.close();
  });

  beforeEach(async () => {
    await conversionModel.deleteMany({});
    await userModel.collection.deleteMany({});
    ledger = new Map();
    const pointService = {
      addPointsToUser: jest.fn(
        async (
          _userId: string,
          amount: number,
          _conversionId: number,
          _action: string | undefined,
          key: string,
        ) => {
          if (!ledger.has(key)) ledger.set(key, amount);
          return {};
        },
      ),
      hasOtherPurchaseCredit: jest.fn().mockResolvedValue(false),
    };
    const nothing = { findOne: () => ({ lean: async () => null }) };
    // #6401 Part 10b: the models the service took sit in the adapter's slots.
    service = new TasksService(
      {} as never,
      {} as never,
      pointService as never,
      { dispatch: jest.fn() } as never,
      { capture: jest.fn() } as never,
      new MongoTasksAdapter(
        conversionModel as never,
        {} as never,
        undefined as never,
        {} as never,
        userModel as never,
        nothing as never,
        { updateOne: jest.fn(), countDocuments: jest.fn() } as never,
      ),
      {} as never,
    );
  });

  async function memberRow(state: Record<string, unknown>) {
    const _id = new Types.ObjectId();
    await userModel.collection.insertOne({ _id, ...state });
    return _id;
  }

  async function readyPurchase(
    memberId: Types.ObjectId,
    conversionId: number,
    shoppedDaysAgo: number,
  ) {
    const row = {
      _id: new Types.ObjectId(),
      conversion_id: conversionId,
      source: 'involve',
      provider_account: 'th',
      provider_conversion_id: `provider-${conversionId}`,
      offer_name: 'A partner shop',
      user_id: memberId,
      conversion_status: 'approved',
      currency: 'THB',
      sale_amount: 250,
      payout: 20,
      datetime_conversion: new Date(NOW.getTime() - shoppedDaysAgo * DAY),
      legacy_point_reconciliation_status: 'ready',
      legacy_point_reconciliation_version: 1,
      legacy_point_amount: 250,
    };
    const payoutKey = legacyPurchasePointKey(row);
    await conversionModel.collection.insertOne({
      ...row,
      legacy_point_payout_key: payoutKey,
    });
    return { _id: row._id, payoutKey };
  }

  const stored = async (id: Types.ObjectId) =>
    (await conversionModel.collection.findOne({ _id: id })) as Record<
      string,
      unknown
    >;

  it('M1: given a frozen member > then the purchase is held: the strict schema keeps the stamp, nothing is credited, the row stays unpaid', async () => {
    const member = await memberRow({ wallet_frozen: true });
    const purchase = await readyPurchase(member, 501, 10);

    await expect(service.awardApprovedConversionPoints(NOW)).resolves.toEqual({
      scanned: 1,
      held: 1,
    });

    const row = await stored(purchase._id);
    expect(row.purchase_points_held_at).toBeInstanceOf(Date);
    expect(row.purchase_points_hold_reason).toBe('frozen');
    expect(row.add_point).toBeUndefined();
    expect(row.legacy_point_reconciliation_status).toBe('ready');
    expect(ledger.size).toBe(0);
  });

  it('M2: given that held purchase 70 days old and the member unfrozen > then two overlapping runs credit it once, and a third run finds nothing', async () => {
    const member = await memberRow({ wallet_frozen: true });
    const purchase = await readyPurchase(member, 502, 10);
    await service.awardApprovedConversionPoints(NOW);
    const heldAt = (await stored(purchase._id)).purchase_points_held_at;

    await userModel.collection.updateOne(
      { _id: member },
      { $set: { wallet_frozen: false } },
    );
    const later = new Date(NOW.getTime() + 60 * DAY);
    const runs = await Promise.all([
      service.awardApprovedConversionPoints(later),
      service.awardApprovedConversionPoints(later),
    ]);

    expect(runs).toEqual([
      { scanned: 1, held: 0 },
      { scanned: 1, held: 0 },
    ]);
    expect([...ledger.entries()]).toEqual([[purchase.payoutKey, 250]]);
    const row = await stored(purchase._id);
    expect(row.add_point).toBe(true);
    expect(row.legacy_point_reconciliation_status).toBe('completed');
    // The stamp stays as a record of the hold; the scans also need add_point.
    expect(row.purchase_points_held_at).toEqual(heldAt);

    await expect(service.awardApprovedConversionPoints(later)).resolves.toEqual(
      { scanned: 0, held: 0 },
    );
    expect(ledger.size).toBe(1);
  });

  it('M3: given an open member > then a purchase inside the window is paid, and one never held outside it is not scanned', async () => {
    const member = await memberRow({ wallet_frozen: false, disabled: false });
    const inside = await readyPurchase(member, 503, 10);
    const outside = await readyPurchase(member, 504, 45);

    await expect(service.awardApprovedConversionPoints(NOW)).resolves.toEqual({
      scanned: 1,
      held: 0,
    });

    expect([...ledger.keys()]).toEqual([inside.payoutKey]);
    expect((await stored(outside._id)).add_point).toBeUndefined();
  });

  it('M4: given a closed and disabled member > then the purchase is held as closed, and a held row is not written again on the next run', async () => {
    const member = await memberRow({
      anonymized_at: new Date('2026-10-01T00:00:00.000Z'),
      disabled: true,
    });
    const purchase = await readyPurchase(member, 505, 10);

    await service.awardApprovedConversionPoints(NOW);
    const first = await stored(purchase._id);
    expect(first.purchase_points_hold_reason).toBe('closed');
    expect(first.updatedAt).toBeInstanceOf(Date);

    await service.awardApprovedConversionPoints(
      new Date(NOW.getTime() + 2 * DAY),
    );
    const second = await stored(purchase._id);
    expect(second.purchase_points_held_at).toEqual(
      first.purchase_points_held_at,
    );
    expect(second.updatedAt).toEqual(first.updatedAt);
    expect(ledger.size).toBe(0);
  });
});
