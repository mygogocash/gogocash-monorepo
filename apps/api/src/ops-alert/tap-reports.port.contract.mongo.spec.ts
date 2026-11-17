import mongoose, { type Connection, type Model } from 'mongoose';

import {
  Offer,
  OfferSchema,
  type OfferDocument,
} from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import {
  TRACKING_TAP_COLLECTION,
  TRACKING_TAP_RESULT_TIME_INDEX,
} from 'src/tracking-tap/schemas/tracking-tap.schema';
import { TRACKING_TAP_DROP_COUNTS_COLLECTION } from 'src/tracking-tap/tracking-tap-drop-count';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';

import { MongoTapReportsAdapter } from './tap-reports.mongo.adapter';
import { describeTapReportsPortContract } from './tap-reports.port.contract';
import type { TapReportsPort } from './tap-reports.port';

/**
 * #6401 Part 6: the tap-reports port on a real MongoDB replica set. Skipped
 * unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * The 60-second limit of the watch's reads is not run out here: no stand-in
 * for a slow read lasts a minute. The commands below show it is the limit that
 * goes to the server, and the missing-index test shows the hint does too.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const FAILING_ROWS = 'tap_reports_failing_rows';
const INSTANT = new Date('2026-11-15T03:00:00.000Z');
/** Before the two rows the missing-index test stores. */
const EARLY = new Date('2026-09-01T00:00:00.000Z');
const WINDOWS = {
  baselineStart: new Date('2026-10-24T17:00:00.000Z'),
  recentStart: new Date('2026-11-07T17:00:00.000Z'),
  recentEnd: new Date('2026-11-14T17:00:00.000Z'),
};

describeLocalMongo('MongoTapReportsAdapter on a real MongoDB (#6401)', () => {
  jest.setTimeout(90_000);
  const database = `data_access_tap_reports_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let failing: Connection;
  let offers: Model<OfferDocument>;
  let conversions: Model<Conversion>;
  let brokenOffers: Model<OfferDocument>;
  let brokenConversions: Model<Conversion>;
  const commands: Array<Record<string, unknown>> = [];

  const createResultTimeIndex = () =>
    connection
      .collection(TRACKING_TAP_COLLECTION)
      .createIndex(
        { result: 1, occurred_at: 1 },
        { name: TRACKING_TAP_RESULT_TIME_INDEX },
      );

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
        monitorCommands: true,
      })
      .asPromise();
    connection.getClient().on('commandStarted', (event) => {
      if (event.commandName === 'find' || event.commandName === 'aggregate') {
        commands.push(event.command as Record<string, unknown>);
      }
    });
    offers = connection.model(Offer.name, OfferSchema) as never;
    conversions = connection.model(Conversion.name, ConversionSchema) as never;
    await createResultTimeIndex();

    failing = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, `${database}_f`), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    await failing.collection(FAILING_ROWS).insertOne({ _id: 'seed' } as never);
    for (const name of [
      TRACKING_TAP_COLLECTION,
      TRACKING_TAP_DROP_COUNTS_COLLECTION,
      'offers',
      'conversions',
    ]) {
      await createFailingView(failing, FAILING_ROWS, name);
    }
    brokenOffers = failing.model(Offer.name, OfferSchema) as never;
    brokenConversions = failing.model(
      Conversion.name,
      ConversionSchema,
    ) as never;
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
    await failing?.dropDatabase().catch(() => undefined);
    await failing?.close();
  });

  const insert = async (
    collection: string,
    rows: Array<Record<string, unknown>>,
  ) => {
    if (rows.length === 0) return;
    await connection
      .collection(collection)
      .insertMany(rows.map((row) => structuredClone(row)) as never);
  };

  describeTapReportsPortContract('MongoDB', () => ({
    port: () => new MongoTapReportsAdapter(offers, conversions),
    reset: async () => {
      for (const collection of [
        TRACKING_TAP_COLLECTION,
        TRACKING_TAP_DROP_COUNTS_COLLECTION,
        'offers',
        'conversions',
      ]) {
        await connection.collection(collection).deleteMany({});
      }
    },
    storeTaps: (rows) => insert(TRACKING_TAP_COLLECTION, rows),
    storeOffers: (rows) => insert('offers', rows),
    storeConversions: (rows) => insert('conversions', rows),
    storeDropCount: (dayKey, count) =>
      insert(TRACKING_TAP_DROP_COUNTS_COLLECTION, [
        { _id: dayKey, count, updated_at: INSTANT },
      ]),
    brokenPort: () =>
      new MongoTapReportsAdapter(brokenOffers, brokenConversions),
  }));

  describe('the hint and the time limit', () => {
    const port = (): TapReportsPort =>
      new MongoTapReportsAdapter(offers, conversions);

    beforeEach(async () => {
      await connection.collection(TRACKING_TAP_COLLECTION).deleteMany({});
    });

    it('a hinted tap read throws when the index it names is missing, and the reads with no hint still answer', async () => {
      await insert(TRACKING_TAP_COLLECTION, [
        {
          result: 'success',
          partner: 'involve',
          offer_id: 101,
          occurred_at: new Date('2026-10-01T00:00:00.000Z'),
        },
        {
          result: 'failure',
          partner: 'involve',
          offer_id: 101,
          occurred_at: new Date('2026-10-01T00:00:00.000Z'),
        },
      ]);
      const taps = connection.collection(TRACKING_TAP_COLLECTION);
      await expect(port().hasSuccessTapBefore(INSTANT)).resolves.toBe(true);
      await taps.dropIndex(TRACKING_TAP_RESULT_TIME_INDEX);
      try {
        // BadValue (2): "hint provided does not correspond to an existing index".
        await expect(port().hasSuccessTapBefore(INSTANT)).rejects.toMatchObject(
          {
            code: 2,
          },
        );
        await expect(
          port().successTapWindowCounts(WINDOWS),
        ).rejects.toMatchObject({ code: 2 });
        // These never carried a hint, so a missing index does not stop them.
        await expect(port().hasTapBefore(INSTANT)).resolves.toBe(true);
        await expect(
          port().failedTapBuckets(EARLY, INSTANT),
        ).resolves.toHaveLength(1);
        await expect(
          port().successTapCounts(EARLY, INSTANT),
        ).resolves.toHaveLength(1);
      } finally {
        await createResultTimeIndex();
      }
      await expect(port().successTapWindowCounts(WINDOWS)).resolves.toEqual([]);
    });

    it.each<
      [string, (p: TapReportsPort) => Promise<unknown>, Record<string, unknown>]
    >([
      ['hasTapBefore', (p) => p.hasTapBefore(INSTANT), {}],
      [
        'failedTapBuckets',
        (p) => p.failedTapBuckets(WINDOWS.recentStart, INSTANT),
        {},
      ],
      ['droppedTapCount', (p) => p.droppedTapCount('2026-11-15'), {}],
      ['offerNames', (p) => p.offerNames([101]), {}],
      [
        'successTapCounts',
        (p) => p.successTapCounts(WINDOWS.recentStart, INSTANT),
        {},
      ],
      [
        'conversionCounts',
        (p) => p.conversionCounts(WINDOWS.recentStart, INSTANT),
        {},
      ],
      [
        'hasSuccessTapBefore',
        (p) => p.hasSuccessTapBefore(INSTANT),
        { hint: TRACKING_TAP_RESULT_TIME_INDEX, maxTimeMS: 60_000 },
      ],
      [
        'successTapWindowCounts',
        (p) => p.successTapWindowCounts(WINDOWS),
        { hint: TRACKING_TAP_RESULT_TIME_INDEX, maxTimeMS: 60_000 },
      ],
      [
        'conversionWindowCounts',
        (p) => p.conversionWindowCounts(WINDOWS),
        { maxTimeMS: 60_000 },
      ],
      [
        'offerNamesBounded',
        (p) => p.offerNamesBounded([101]),
        { maxTimeMS: 60_000 },
      ],
    ])(
      '%s sends the hint and the time limit it always sent',
      async (_name, run, expected) => {
        commands.length = 0;
        await run(port());
        expect(commands).toHaveLength(1);
        const [sent] = commands;
        expect({ hint: sent.hint, maxTimeMS: sent.maxTimeMS }).toEqual({
          hint: expected.hint,
          maxTimeMS: expected.maxTimeMS,
        });
      },
    );
  });
});
