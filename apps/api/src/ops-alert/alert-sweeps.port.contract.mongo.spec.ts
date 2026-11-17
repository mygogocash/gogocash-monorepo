import mongoose, { type Connection, Types } from 'mongoose';

import { AFFILIATE_MINT_RESERVATION_COLLECTION } from 'src/involve/schemas/affiliate-mint-reservation.schema';
import { Deeplink, DeeplinkSchema } from 'src/involve/schemas/deeplink.schema';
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

import { MongoAlertSweepsAdapter } from './alert-sweeps.mongo.adapter';
import {
  describeAlertSweepsPortContract,
  type AlertSweepsContractHarness,
} from './alert-sweeps.port.contract';

/**
 * #6401 Part 7: the sweeps port on a real MongoDB replica set. Skipped unless
 * QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * The collections are made without their production indexes: an index that
 * walks `createdAt` or `lease_expires_at` in the sort's own direction would
 * return the right order even if the adapter dropped its sort.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type Row = Record<string, unknown>;

const FAILING_ROWS = 'alert_sweeps_failing_rows';
const FAILING_OFFERS = 'alert_sweeps_failing_offers';
const FAILING_CONVERSIONS = 'alert_sweeps_failing_conversions';
const FAILING_RESERVATIONS = 'alert_sweeps_failing_reservations';

const OFFER_ID_FIELDS = ['_id', 'brand_id'] as const;
const CONVERSION_ID_FIELDS = ['_id', 'user_id'] as const;
const RESERVATION_ID_FIELDS = ['user_id'] as const;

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

/** The row as the contract reads it: each named id field is hex text. */
function asText(row: Row, fields: readonly string[]): Row {
  const copy = { ...row };
  for (const field of fields) {
    const value = copy[field];
    if (value instanceof Types.ObjectId) copy[field] = value.toHexString();
  }
  return copy;
}

describeLocalMongo('MongoAlertSweepsAdapter on a real MongoDB (#6401)', () => {
  jest.setTimeout(60_000);
  const database = `data_access_alert_sweeps_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let adapter: MongoAlertSweepsAdapter;
  let brokenAdapter: MongoAlertSweepsAdapter;

  const offers = () => connection.collection('offers');
  const conversions = () => connection.collection('conversions');
  const reservations = () =>
    connection.collection(AFFILIATE_MINT_RESERVATION_COLLECTION);

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    adapter = new MongoAlertSweepsAdapter(
      connection.model(Offer.name, OfferSchema) as never,
      connection.model(Deeplink.name, DeeplinkSchema) as never,
      connection.model(Conversion.name, ConversionSchema) as never,
    );

    await connection
      .collection(FAILING_ROWS)
      .insertOne({ _id: 'seed' } as never);
    for (const view of [
      FAILING_OFFERS,
      FAILING_CONVERSIONS,
      FAILING_RESERVATIONS,
    ]) {
      await createFailingView(connection, FAILING_ROWS, view);
    }
    // The reservations are reached by collection name through the Deeplink
    // model's connection, so the broken port hands over a connection whose
    // reservation collection is the failing view.
    brokenAdapter = new MongoAlertSweepsAdapter(
      connection.model(
        `${Offer.name}Failing`,
        OfferSchema,
        FAILING_OFFERS,
      ) as never,
      {
        db: { collection: () => connection.collection(FAILING_RESERVATIONS) },
      } as never,
      connection.model(
        `${Conversion.name}Failing`,
        ConversionSchema,
        FAILING_CONVERSIONS,
      ) as never,
    );
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  const harness = (): AlertSweepsContractHarness => ({
    port: () => adapter,
    reset: async () => {
      await offers().deleteMany({});
      await conversions().deleteMany({});
      await reservations().deleteMany({});
    },
    storeOffers: async (rows) => {
      if (rows.length === 0) return;
      await offers().insertMany(
        rows.map((row) => stored(row, OFFER_ID_FIELDS)) as never,
      );
    },
    storeReservations: async (rows) => {
      if (rows.length === 0) return;
      await reservations().insertMany(
        rows.map((row) => stored(row, RESERVATION_ID_FIELDS)) as never,
      );
    },
    storeConversions: async (rows) => {
      if (rows.length === 0) return;
      await conversions().insertMany(
        rows.map((row) => stored(row, CONVERSION_ID_FIELDS)) as never,
      );
    },
    storedOffers: async () =>
      (await offers().find({}).toArray()).map((row) =>
        asText(row as Row, OFFER_ID_FIELDS),
      ),
    storedReservations: async () =>
      (await reservations().find({}).toArray()).map((row) =>
        asText(row as Row, RESERVATION_ID_FIELDS),
      ),
    brokenPort: () => brokenAdapter,
  });

  describeAlertSweepsPortContract('MongoDB', harness);

  describe('what only MongoDB can show', () => {
    const AT = new Date('2026-11-15T05:00:00.000Z');
    const OLD = new Date('2026-11-01T00:00:00.000Z');
    const oid = (n: number) =>
      new Types.ObjectId(`6551e${String(n).padStart(19, '0')}`);

    beforeEach(async () => {
      await offers().deleteMany({});
      await reservations().deleteMany({});
    });

    it('keeps the collection names the services always used', () => {
      expect(offers().collectionName).toBe('offers');
      expect(conversions().collectionName).toBe('conversions');
      expect(reservations().collectionName).toBe('affiliate_mint_reservations');
    });

    it('refreshes the model timestamp on a stamped offer and on no other', async () => {
      await offers().insertMany([
        { _id: oid(1), status: 'pending_review', updatedAt: OLD },
        { _id: oid(2), status: 'pending_review', updatedAt: OLD },
      ] as never);

      await adapter.stampOffersAlerted([oid(1).toHexString()], AT);

      const rows = await offers().find({}).sort({ _id: 1 }).toArray();
      expect(rows[0]?.ops_alerted_at).toEqual(AT);
      const refreshed = rows[0]?.updatedAt as unknown;
      expect(
        refreshed instanceof Date && refreshed.getTime() > OLD.getTime(),
      ).toBe(true);
      expect(rows[1]).toEqual({
        _id: oid(2),
        status: 'pending_review',
        updatedAt: OLD,
      });
    });

    it('counts a stored null stamp as a stamp: the sweeps ask whether the field exists, not whether it is null', async () => {
      await offers().insertMany([
        {
          _id: oid(1),
          status: 'pending_review',
          ops_alerted_at: null,
          createdAt: OLD,
        },
        { _id: oid(2), status: 'pending_review', createdAt: OLD },
      ] as never);
      await reservations().insertMany([
        {
          _id: 'res-1',
          status: 'provider_started',
          lease_expires_at: OLD,
          ops_alerted_at: null,
        },
        {
          _id: 'res-2',
          status: 'provider_started',
          lease_expires_at: OLD,
        },
      ] as never);

      const pending = await adapter.pendingReviewOffers(10);
      const stuck = await adapter.stuckMintReservations(AT, 10);

      expect(pending.map((found) => found._id)).toEqual([oid(2).toHexString()]);
      expect(stuck.map((found) => found._id)).toEqual(['res-2']);
    });

    it('takes a reservation id as text: an id that is an ObjectId in the store is not the text of it', async () => {
      const hexText = oid(5).toHexString();
      await reservations().insertMany([
        { _id: oid(5), status: 'provider_started', lease_expires_at: OLD },
        {
          _id: hexText,
          status: 'provider_started',
          lease_expires_at: OLD,
        },
      ] as never);

      await adapter.stampReservationsAlerted([hexText], AT);

      const rows = await reservations().find({}).toArray();
      const textRow = rows.find((row) => (row._id as unknown) === hexText);
      const objectIdRow = rows.find(
        (row) => (row._id as unknown) instanceof Types.ObjectId,
      );
      expect(textRow?.ops_alerted_at).toEqual(AT);
      expect(objectIdRow?.ops_alerted_at).toBeUndefined();
    });
  });
});
