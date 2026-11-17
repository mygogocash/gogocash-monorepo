import mongoose, { type Connection, Types } from 'mongoose';

import { MISSION_ORDER_COLLECTION } from 'src/offer/schemas/missing-order.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoDailyReportAdapter } from './daily-report.mongo.adapter';
import {
  describeDailyReportPortContract,
  type DailyReportContractHarness,
} from './daily-report.port.contract';

/**
 * #6401 Part 8: the daily report's port on a real MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * The collections are made without their production indexes: an index that
 * walks the sort's own key in the sort's own direction would return the right
 * order even if the adapter dropped its sort, and an index on a filtered
 * field would change which claim a group reads first.
 *
 * The 20-second limit of the two conversion reads is not run out here: no
 * stand-in for a slow read lasts that long. The commands below show it is the
 * limit that goes to the server, and that no other read carries one.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type Row = Record<string, unknown>;

const FAILING_SEED = 'daily_report_failing_seed';

const OFFER_ID_FIELDS = ['_id', 'brand_id'] as const;
const CLAIM_ID_FIELDS = ['_id', 'offer_id', 'user_id'] as const;
const CONVERSION_ID_FIELDS = ['_id', 'user_id'] as const;

const HEX_ID = /^[0-9a-f]{24}$/i;

/** The row as the store keeps it: each named id field that holds hex text is an ObjectId. */
function stored(row: Row, fields: readonly string[]): Row {
  const copy = structuredClone(row);
  for (const field of fields) {
    const value = copy[field];
    if (typeof value === 'string' && HEX_ID.test(value)) {
      copy[field] = new Types.ObjectId(value);
    }
  }
  return copy;
}

/** The row as the contract reads it: each named id field is hex text. */
function asText(row: Row, fields: readonly string[]): Row {
  const copy = { ...row };
  for (const field of fields) {
    const value = copy[field];
    if (value instanceof Types.ObjectId) copy[field] = value.toHexString();
  }
  return copy;
}

describeLocalMongo('MongoDailyReportAdapter on a real MongoDB (#6401)', () => {
  jest.setTimeout(60_000);
  const database = `data_access_daily_report_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let failing: Connection;
  let adapter: MongoDailyReportAdapter;
  let brokenAdapter: MongoDailyReportAdapter;
  const commands: Array<{ name: string; maxTimeMS: unknown }> = [];

  const offers = () => connection.collection('offers');
  const claims = () => connection.collection(MISSION_ORDER_COLLECTION);
  const conversions = () => connection.collection('conversions');

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
        monitorCommands: true,
      })
      .asPromise();
    connection.getClient().on('commandStarted', (event) => {
      const collection = (event.command as Record<string, unknown>)[
        event.commandName
      ];
      if (
        (event.commandName === 'find' || event.commandName === 'aggregate') &&
        typeof collection === 'string' &&
        ['offers', 'conversions', MISSION_ORDER_COLLECTION].includes(collection)
      ) {
        commands.push({
          name: `${event.commandName} ${collection}`,
          maxTimeMS: (event.command as Record<string, unknown>).maxTimeMS,
        });
      }
    });
    adapter = new MongoDailyReportAdapter(
      connection.model(Offer.name, OfferSchema) as never,
    );

    // Every collection the adapter reads, in a database where each one is a
    // view that fails on read. The adapter reaches the claims and the
    // conversions through the Offer model's connection, so the broken port
    // is the same adapter on a model of that other database.
    failing = await mongoose
      .createConnection(
        localMongoDatabaseUri(baseMongoUri!, `${database}_failing`),
        { autoIndex: false, autoCreate: false },
      )
      .asPromise();
    await failing.collection(FAILING_SEED).insertOne({ _id: 'seed' } as never);
    for (const view of ['offers', MISSION_ORDER_COLLECTION, 'conversions']) {
      await createFailingView(failing, FAILING_SEED, view);
    }
    brokenAdapter = new MongoDailyReportAdapter(
      failing.model(Offer.name, OfferSchema) as never,
    );
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
    await failing?.dropDatabase().catch(() => undefined);
    await failing?.close();
  });

  const harness = (): DailyReportContractHarness => ({
    port: () => adapter,
    reset: async () => {
      await offers().deleteMany({});
      await claims().deleteMany({});
      await conversions().deleteMany({});
    },
    storeOffers: async (rows) => {
      if (rows.length === 0) return;
      await offers().insertMany(
        rows.map((row) => stored(row, OFFER_ID_FIELDS)) as never,
      );
    },
    storeClaims: async (rows) => {
      if (rows.length === 0) return;
      await claims().insertMany(
        rows.map((row) => stored(row, CLAIM_ID_FIELDS)) as never,
      );
    },
    storeConversions: async (rows) => {
      if (rows.length === 0) return;
      await conversions().insertMany(
        rows.map((row) => stored(row, CONVERSION_ID_FIELDS)) as never,
      );
    },
    storedOffers: async () =>
      (await offers().find({}).sort({ _id: 1 }).toArray()).map((row) =>
        asText(row as Row, OFFER_ID_FIELDS),
      ),
    storedClaims: async () =>
      (await claims().find({}).sort({ _id: 1 }).toArray()).map((row) =>
        asText(row as Row, CLAIM_ID_FIELDS),
      ),
    storedConversions: async () =>
      (await conversions().find({}).sort({ _id: 1 }).toArray()).map((row) =>
        asText(row as Row, CONVERSION_ID_FIELDS),
      ),
    brokenPort: () => brokenAdapter,
  });

  describeDailyReportPortContract('MongoDB', harness);

  describe('what only MongoDB can show', () => {
    const NOW = new Date('2026-11-16T23:00:00.000Z');
    const DAY_MS = 24 * 60 * 60 * 1000;
    const ago = (days: number): Date => new Date(NOW.getTime() - days * DAY_MS);
    const oid = (n: number) =>
      new Types.ObjectId(`6551e${String(n).padStart(19, '0')}`);

    beforeEach(async () => {
      await offers().deleteMany({});
      await claims().deleteMany({});
      await conversions().deleteMany({});
    });

    it('keeps the collection names the report always read', () => {
      expect(offers().collectionName).toBe('offers');
      expect(claims().collectionName).toBe('missionorders');
      expect(conversions().collectionName).toBe('conversions');
      expect(connection.model(Offer.name, OfferSchema).collection.name).toBe(
        'offers',
      );
    });

    it('sends the 20-second limit on the owed-points count and on the confirmation read, and no limit on the other four', async () => {
      const sent = async (run: () => Promise<unknown>) => {
        commands.length = 0;
        await run();
        return [...commands];
      };

      expect(await sent(() => adapter.unsentClaimGroups())).toEqual([
        { name: 'aggregate missionorders', maxTimeMS: undefined },
      ]);
      expect(
        await sent(() => adapter.dueClaimGroups(ago(90), ago(83))),
      ).toEqual([{ name: 'aggregate missionorders', maxTimeMS: undefined }]);
      expect(await sent(() => adapter.unansweredClaimGroups(NOW))).toEqual([
        { name: 'aggregate missionorders', maxTimeMS: undefined },
      ]);
      expect(await sent(() => adapter.partnerRefreshOffers())).toEqual([
        { name: 'find offers', maxTimeMS: undefined },
      ]);
      expect(
        await sent(() => adapter.countOwedPurchasesOutsideWindow(NOW, 2)),
      ).toEqual([{ name: 'aggregate conversions', maxTimeMS: 20_000 }]);
      expect(await sent(() => adapter.orderConfirmationRows([9001]))).toEqual([
        { name: 'find conversions', maxTimeMS: 20_000 },
      ]);
    });

    it('does not find the offer of a claim whose offer id is stored as text: the join does not cast', async () => {
      await offers().insertOne({
        _id: oid(1),
        offer_name: 'Offer 1',
        source: 'involve',
      } as never);
      await claims().insertMany([
        {
          _id: oid(201),
          offer_id: oid(1),
          status: 'pending',
          createdAt: ago(5),
        },
        {
          _id: oid(202),
          offer_id: oid(1).toHexString(),
          status: 'pending',
          createdAt: ago(4),
        },
      ] as never);

      const found = await adapter.unsentClaimGroups();

      // Two groups, not one: an ObjectId and its text are two group keys. Only
      // the ObjectId finds the offer.
      const pairs = found.map((group) => [group.count, group.offerName]);
      expect(pairs).toHaveLength(2);
      expect(pairs).toContainEqual([1, 'Offer 1']);
      expect(pairs).toContainEqual([1, null]);
    });

    it('reads the snapshot off the claim the server hands the group first, which with no index is the first one stored', async () => {
      await claims().insertMany([
        {
          _id: oid(201),
          offer_id: oid(1),
          status: 'pending',
          createdAt: ago(5),
          offer_snapshot: { name: 'First stored', source: 'involve' },
        },
        {
          _id: oid(202),
          offer_id: oid(1),
          status: 'pending',
          createdAt: ago(6),
          offer_snapshot: { name: 'Second stored', source: 'optimise' },
        },
        {
          _id: oid(203),
          offer_id: oid(2),
          status: 'pending',
          createdAt: ago(7),
          offer_snapshot: { name: 'Other, stored first', source: 'optimise' },
        },
        {
          _id: oid(204),
          offer_id: oid(2),
          status: 'pending',
          createdAt: ago(8),
          offer_snapshot: { name: 'Other, stored second', source: 'involve' },
        },
      ] as never);

      const found = await adapter.unsentClaimGroups();

      expect(
        found.map((group) => [group.snapshotName, group.snapshotSource]).sort(),
      ).toEqual([
        ['First stored', 'involve'],
        ['Other, stored first', 'optimise'],
      ]);
    });

    it('reads an approval time stored as null as an approval time, not as a missing one: the purchase time is not asked', async () => {
      await conversions().insertMany([
        {
          _id: oid(301),
          conversion_id: 9001,
          conversion_status: 'approved',
          payout: 12,
          user_id: oid(900),
          lifecycle_occurred_at: null,
          datetime_conversion: ago(1),
        },
        {
          _id: oid(302),
          conversion_id: 9002,
          conversion_status: 'approved',
          payout: 12,
          user_id: oid(900),
          datetime_conversion: ago(1),
        },
      ] as never);

      // The second has no approval time, so its purchase time (inside the
      // window) decides, and it is not counted. The first has one, a null,
      // which is outside every window, and the purchase time is not asked.
      await expect(
        adapter.countOwedPurchasesOutsideWindow(NOW, 2),
      ).resolves.toBe(1);
    });

    it('does not find an order whose conversion id is stored as text: the list matches numbers only', async () => {
      await conversions().insertMany([
        { _id: oid(301), conversion_id: '9001', source: 'involve' },
        { _id: oid(302), conversion_id: 9001, source: 'involve' },
      ] as never);

      const found = await adapter.orderConfirmationRows([9001]);

      expect(found).toEqual([{ conversion_id: 9001, source: 'involve' }]);
    });
  });
});
