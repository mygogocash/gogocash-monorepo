import mongoose, { type Connection, Types } from 'mongoose';

import {
  UserAdmin,
  UserAdminSchema,
} from 'src/admin/user-admin/schemas/user-admin.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { Withdraw, WithdrawSchema } from 'src/withdraw/schemas/withdraw.schema';

import { MongoAlertDigestsAdapter } from './alert-digests.mongo.adapter';
import {
  describeAlertDigestsPortContract,
  type AlertDigestsContractHarness,
} from './alert-digests.port.contract';

/**
 * #6401 Part 9: the digests port on a real MongoDB replica set. Skipped unless
 * QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * The collections are made without their production indexes: an index that
 * walks `datetime_conversion`, `partner_approved_at` or `createdAt` in the
 * sort's own direction would return the right order even if the adapter
 * dropped its sort.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type Row = Record<string, unknown>;

const FAILING_ROWS = 'alert_digests_failing_rows';
const FAILING_CONVERSIONS = 'alert_digests_failing_conversions';
const FAILING_OFFERS = 'alert_digests_failing_offers';
const FAILING_WITHDRAWS = 'alert_digests_failing_withdraws';
const FAILING_ADMINS = 'alert_digests_failing_admins';

const CONVERSION_ID_FIELDS = ['_id', 'user_id'] as const;
const OFFER_ID_FIELDS = ['_id', 'brand_id'] as const;
const WITHDRAW_ID_FIELDS = ['_id', 'user_id', 'parent_withdraw_id'] as const;
const ADMIN_ID_FIELDS = ['_id'] as const;

/** The row as the store keeps it: each named id field is an ObjectId, not text. */
function stored(row: Row, fields: readonly string[]): Row {
  const copy = structuredClone(row);
  for (const field of fields) {
    if (typeof copy[field] === 'string') {
      copy[field] = new Types.ObjectId(copy[field]);
    }
  }
  return copy;
}

describeLocalMongo('MongoAlertDigestsAdapter on a real MongoDB (#6401)', () => {
  jest.setTimeout(60_000);
  const database = `data_access_alert_digests_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let adapter: MongoAlertDigestsAdapter;
  let brokenAdapter: MongoAlertDigestsAdapter;

  const conversions = () => connection.collection('conversions');
  const offers = () => connection.collection('offers');
  const withdraws = () => connection.collection('withdraws');
  const admins = () => connection.collection('useradmins');

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    adapter = new MongoAlertDigestsAdapter(
      connection.model(Conversion.name, ConversionSchema) as never,
      connection.model(Offer.name, OfferSchema) as never,
      connection.model(Withdraw.name, WithdrawSchema) as never,
      connection.model(UserAdmin.name, UserAdminSchema) as never,
    );

    await connection
      .collection(FAILING_ROWS)
      .insertOne({ _id: 'seed' } as never);
    for (const view of [
      FAILING_CONVERSIONS,
      FAILING_OFFERS,
      FAILING_WITHDRAWS,
      FAILING_ADMINS,
    ]) {
      await createFailingView(connection, FAILING_ROWS, view);
    }
    brokenAdapter = new MongoAlertDigestsAdapter(
      connection.model(
        `${Conversion.name}Failing`,
        ConversionSchema,
        FAILING_CONVERSIONS,
      ) as never,
      connection.model(
        `${Offer.name}Failing`,
        OfferSchema,
        FAILING_OFFERS,
      ) as never,
      connection.model(
        `${Withdraw.name}Failing`,
        WithdrawSchema,
        FAILING_WITHDRAWS,
      ) as never,
      connection.model(
        `${UserAdmin.name}Failing`,
        UserAdminSchema,
        FAILING_ADMINS,
      ) as never,
    );
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  const insert = async (
    collection: () => ReturnType<Connection['collection']>,
    rows: Row[],
    fields: readonly string[],
  ): Promise<void> => {
    if (rows.length === 0) return;
    await collection().insertMany(rows.map((r) => stored(r, fields)) as never);
  };

  const harness = (): AlertDigestsContractHarness => ({
    port: () => adapter,
    reset: async () => {
      await conversions().deleteMany({});
      await offers().deleteMany({});
      await withdraws().deleteMany({});
      await admins().deleteMany({});
    },
    storeConversions: (rows) => insert(conversions, rows, CONVERSION_ID_FIELDS),
    storeOffers: (rows) => insert(offers, rows, OFFER_ID_FIELDS),
    storeWithdrawals: (rows) => insert(withdraws, rows, WITHDRAW_ID_FIELDS),
    storeAdmins: (rows) => insert(admins, rows, ADMIN_ID_FIELDS),
    brokenPort: () => brokenAdapter,
  });

  describeAlertDigestsPortContract('MongoDB', harness);

  describe('what only MongoDB can show', () => {
    const BY = new Date('2026-09-01T00:00:00.000Z');
    const CUTOFF = new Date('2026-11-16T05:00:00.000Z');
    const EARLIER = new Date('2026-08-01T00:00:00.000Z');
    const oid = (n: number) =>
      new Types.ObjectId(`6551e${String(n).padStart(19, '0')}`);

    beforeEach(async () => {
      await conversions().deleteMany({});
      await withdraws().deleteMany({});
    });

    it('keeps the collection names the services always used', () => {
      expect(conversions().collectionName).toBe('conversions');
      expect(offers().collectionName).toBe('offers');
      expect(withdraws().collectionName).toBe('withdraws');
      expect(admins().collectionName).toBe('useradmins');
    });

    it('leaves out a purchase date stored as text and an approval time stored as text: a date range matches dates only', async () => {
      await conversions().insertMany([
        {
          _id: oid(1),
          conversion_id: 1,
          conversion_status: 'pending',
          datetime_conversion: '2026-01-01',
        },
        {
          _id: oid(2),
          conversion_id: 2,
          conversion_status: 'pending',
          datetime_conversion: EARLIER,
        },
        {
          _id: oid(3),
          conversion_id: 3,
          conversion_status: 'approved',
          source: 'involve',
          partner_approved_at: '2026-01-01',
        },
        {
          _id: oid(4),
          conversion_id: 4,
          conversion_status: 'approved',
          source: 'involve',
          partner_approved_at: EARLIER,
        },
      ] as never);

      const pending = await adapter.overdueCandidateConversions(CUTOFF);
      const overdue = await adapter.paymentOverdueConversions(BY, 10);

      expect(pending.map((found) => found.conversion_id)).toEqual([2]);
      expect(overdue.map((found) => found.conversion_id)).toEqual([4]);
      await expect(adapter.countPaymentOverdueConversions(BY)).resolves.toBe(1);
    });

    it('returns the halves of a parent whose id is stored as an ObjectId, and reads a parent id as the text of one', async () => {
      await withdraws().insertMany([
        {
          _id: oid(20),
          parent_withdraw_id: oid(1),
          amount_total: 40,
          status: 'pending',
        },
      ] as never);

      const found = await adapter.liveCompanionWithdrawals([
        oid(1).toHexString(),
      ]);

      expect(found).toEqual([
        {
          parent_withdraw_id: oid(1).toHexString(),
          amount_total: 40,
          status: 'pending',
        },
      ]);
    });

    it('does not find a half whose parent id is stored as text: the schema path is Mixed, so a parent id is matched as the ObjectId it spells and never cast', async () => {
      await withdraws().insertMany([
        {
          _id: oid(21),
          parent_withdraw_id: oid(1).toHexString(),
          amount_total: 40,
          status: 'pending',
        },
      ] as never);

      await expect(
        adapter.liveCompanionWithdrawals([oid(1).toHexString()]),
      ).resolves.toEqual([]);
    });
  });
});
