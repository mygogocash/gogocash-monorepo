import mongoose, { type Connection, Types } from 'mongoose';

import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoConversionIngestAdapter } from './conversion-ingest.mongo.adapter';
import {
  describeConversionIngestPortContract,
  type ConversionIngestContractHarness,
} from './conversion-ingest.port.contract';
import { Deeplink, DeeplinkSchema } from './schemas/deeplink.schema';

/**
 * #6466 Part 4: the conversion ingest's port on a real MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * The collections are made without their production indexes, as the links
 * read runs today (an unindexed lookup), and so that natural order is the
 * order rows were stored: an index on `createdAt` would return the right
 * first link even if the adapter dropped its sort.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type Row = Record<string, unknown>;

const FAILING_ROWS = 'conversion_ingest_failing_rows';
const FAILING_OFFERS = 'conversion_ingest_failing_offers';
const FAILING_LINKS = 'conversion_ingest_failing_deeplinks';

const OFFER_ID_FIELDS = ['_id'] as const;
const LINK_ID_FIELDS = ['_id', 'user_id'] as const;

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

describeLocalMongo(
  'MongoConversionIngestAdapter on a real MongoDB (#6466)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_conversion_ingest_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let adapter: MongoConversionIngestAdapter;
    let brokenAdapter: MongoConversionIngestAdapter;

    const offers = () => connection.collection('offers');
    const links = () => connection.collection('deeplinks');

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      adapter = new MongoConversionIngestAdapter(
        connection.model(Offer.name, OfferSchema) as never,
        connection.model(Deeplink.name, DeeplinkSchema) as never,
      );

      await connection
        .collection(FAILING_ROWS)
        .insertOne({ _id: 'seed' } as never);
      for (const view of [FAILING_OFFERS, FAILING_LINKS]) {
        await createFailingView(connection, FAILING_ROWS, view);
      }
      brokenAdapter = new MongoConversionIngestAdapter(
        connection.model(
          `${Offer.name}Failing`,
          OfferSchema,
          FAILING_OFFERS,
        ) as never,
        connection.model(
          `${Deeplink.name}Failing`,
          DeeplinkSchema,
          FAILING_LINKS,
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
      await collection().insertMany(
        rows.map((r) => stored(r, fields)) as never,
      );
    };

    const harness = (): ConversionIngestContractHarness => ({
      port: () => adapter,
      reset: async () => {
        await offers().deleteMany({});
        await links().deleteMany({});
      },
      storeOffers: (rows) => insert(offers, rows, OFFER_ID_FIELDS),
      storeLinks: (rows) => insert(links, rows, LINK_ID_FIELDS),
      brokenPort: () => brokenAdapter,
    });

    describeConversionIngestPortContract('MongoDB', harness);

    describe('what only MongoDB can show', () => {
      const MEMBER = '6466a0000000000000000901';
      const DIRECT = { offer_id: 10, merchant_id: 77 };
      const oid = (n: number) =>
        new Types.ObjectId(`6466a${String(n).padStart(19, '0')}`);

      beforeEach(async () => {
        await offers().deleteMany({});
        await links().deleteMany({});
      });

      it('keeps the collection names the service always used', () => {
        expect(offers().collectionName).toBe('offers');
        expect(links().collectionName).toBe('deeplinks');
      });

      it('answers a merchant id stored as null as null, and a missing one as absent', async () => {
        await offers().insertMany([
          { _id: oid(1), offer_id: 10, source: 'involve', merchant_id: null },
          { _id: oid(2), offer_id: 11, source: 'involve' },
        ] as never);

        await expect(adapter.involveOfferMerchant(10)).resolves.toEqual({
          merchant_id: null,
        });
        const missing = await adapter.involveOfferMerchant(11);
        expect(missing).toEqual({});
        expect(Object.keys(missing ?? { none: true })).toEqual([]);
      });

      it('sorts a creation time stored as text before a date, and returns it as the text it is', async () => {
        await links().insertMany([
          {
            _id: oid(11),
            user_id: new Types.ObjectId(MEMBER),
            offer_id: 10,
            merchant_id: 77,
            source: 'involve',
            createdAt: new Date('2026-01-01T00:00:00.000Z'),
          },
          {
            _id: oid(12),
            user_id: new Types.ObjectId(MEMBER),
            offer_id: 10,
            merchant_id: 77,
            source: 'involve',
            createdAt: '2026-06-01T00:00:00.000Z',
          },
        ] as never);

        await expect(
          adapter.firstMint(MEMBER, 'involve', DIRECT),
        ).resolves.toEqual({ createdAt: '2026-06-01T00:00:00.000Z' });
      });

      it('does not find a link whose member id is stored as text: the member is matched as the ObjectId it spells and never cast', async () => {
        await links().insertMany([
          {
            _id: oid(21),
            user_id: MEMBER,
            offer_id: 10,
            merchant_id: 77,
            source: 'involve',
            createdAt: new Date('2026-01-01T00:00:00.000Z'),
          },
        ] as never);

        await expect(adapter.hasMint(MEMBER, 'involve', DIRECT)).resolves.toBe(
          false,
        );
        await expect(
          adapter.firstMint(MEMBER, 'involve', DIRECT),
        ).resolves.toBeNull();
        await expect(
          adapter.mintIds(MEMBER, 'involve', [DIRECT]),
        ).resolves.toEqual([]);
      });
    });
  },
);
