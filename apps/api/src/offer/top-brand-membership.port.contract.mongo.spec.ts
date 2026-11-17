import mongoose, { type Connection, type Model, Types } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { Offer, OfferSchema } from './schemas/offer.schema';
import {
  TopBrandConfig,
  TopBrandConfigSchema,
} from './schemas/top-brand-config.schema';
import { MongoTopBrandMembershipAdapter } from './top-brand-membership.mongo.adapter';
import {
  describeTopBrandMembershipPortContract,
  holdingReads,
  LIMIT_MESSAGE,
  type ConfigSeed,
  type OfferSeed,
  type StoredOffer,
} from './top-brand-membership.port.contract';
import { syncTopBrandMembership } from './top-brand-membership';

/**
 * #6463 Part 6: the top-brand membership port on a real MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * After the shared contract come the things only this store can show: the
 * collections and what an upsert stamps on the document it creates, a write
 * that fails on the server (a validator stands in for a fail point), and
 * overlapping callers on a real server.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const A = '665f0c0ffee0000000000a01';
const B = '665f0c0ffee0000000000a02';
const C = '665f0c0ffee0000000000a03';
const D = '665f0c0ffee0000000000a04';
const FIRST = '665f0c0ffee0000000000c01';

const list = (...ids: string[]) =>
  ids.map((offerId) => ({ offerId, cashback: '' }));
const ids = (entries: unknown): string[] =>
  ((entries ?? []) as { offerId: string }[]).map((entry) => entry.offerId);

describeLocalMongo(
  'MongoTopBrandMembershipAdapter on a real MongoDB (#6463 Part 6)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_top_brand_membership_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let configs: Model<TopBrandConfig>;
    let offers: Model<Offer>;
    let brokenConfigs: Model<TopBrandConfig>;
    let brokenOffers: Model<Offer>;
    let port: MongoTopBrandMembershipAdapter;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      configs = connection.model(TopBrandConfig.name, TopBrandConfigSchema);
      offers = connection.model(Offer.name, OfferSchema);
      await configs.createCollection();
      await offers.createCollection();
      await createFailingView(
        connection,
        configs.collection.name,
        'topbrandconfigs_failing',
      );
      await createFailingView(
        connection,
        offers.collection.name,
        'offers_failing',
      );
      brokenConfigs = connection.model(
        `${TopBrandConfig.name}Failing`,
        TopBrandConfigSchema,
        'topbrandconfigs_failing',
      );
      brokenOffers = connection.model(
        `${Offer.name}Failing`,
        OfferSchema,
        'offers_failing',
      );
      port = new MongoTopBrandMembershipAdapter(configs, offers);
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    const storedConfigs = async (): Promise<ConfigSeed[]> => {
      const docs = await configs.collection
        .find({}, { sort: { _id: 1 } })
        .toArray();
      return docs.map((doc) => ({
        id: (doc._id as Types.ObjectId).toHexString(),
        ...(doc.brands !== undefined ? { brands: doc.brands } : {}),
        ...(doc.brandsDesktop !== undefined
          ? { brandsDesktop: doc.brandsDesktop }
          : {}),
        ...(doc.brandsMobile !== undefined
          ? { brandsMobile: doc.brandsMobile }
          : {}),
      }));
    };

    const storedOffers = async (): Promise<StoredOffer[]> => {
      const docs = await offers.collection
        .find({}, { sort: { _id: 1 } })
        .toArray();
      return docs.map((doc) => ({
        id: (doc._id as Types.ObjectId).toHexString(),
        name: String(doc.offer_name),
        extraStore: doc.extra_store === true,
      }));
    };

    // The whole stored document, `updatedAt` and a missing `extra_store`
    // included: the contract compares two of these to see whether a row was
    // written, which `storedOffers` (missing reads as false) cannot show.
    const offerSnapshots = async (): Promise<unknown[]> =>
      offers.collection.find({}, { sort: { _id: 1 } }).toArray();

    const seedConfigs = async (rows: readonly ConfigSeed[]) => {
      for (const row of rows) {
        const { id, ...lists } = row;
        await configs.collection.insertOne({
          _id: new Types.ObjectId(id),
          ...lists,
          createdAt: new Date('2026-11-01T05:00:00.000Z'),
          updatedAt: new Date('2026-11-01T05:00:00.000Z'),
          __v: 0,
        });
      }
    };

    const seedOffers = async (rows: readonly OfferSeed[]) => {
      for (const row of rows) {
        await offers.collection.insertOne({
          _id: new Types.ObjectId(row.id),
          offer_id: 1,
          merchant_id: 1,
          offer_name: row.name,
          ...(row.extraStore !== undefined
            ? { extra_store: row.extraStore }
            : {}),
          createdAt: new Date('2026-11-01T05:00:00.000Z'),
          updatedAt: new Date('2026-11-01T05:00:00.000Z'),
          __v: 0,
        });
      }
    };

    const reset = async () => {
      await configs.collection.deleteMany({});
      await offers.collection.deleteMany({});
    };

    describeTopBrandMembershipPortContract('MongoDB', () => ({
      port: () => new MongoTopBrandMembershipAdapter(configs, offers),
      reset,
      seedConfigs,
      storedConfigs,
      seedOffers,
      storedOffers,
      offerSnapshots,
      brokenPort: () =>
        new MongoTopBrandMembershipAdapter(brokenConfigs, brokenOffers),
    }));

    describe('the collections', () => {
      beforeEach(reset);

      it('keeps the config and offer collection names, and no index but _id on the config', async () => {
        expect(configs.collection.name).toBe('topbrandconfigs');
        expect(offers.collection.name).toBe('offers');
        const indexes = await configs.collection.indexes();
        expect(indexes.map((index) => index.key)).toEqual([{ _id: 1 }]);
      });

      it('creates the config with the schema defaults and both stamps when it upserts', async () => {
        await port.replaceLists({
          brands: list(A),
          brandsDesktop: list(A),
          brandsMobile: list(A),
        });

        const [doc] = await configs.collection.find({}).toArray();
        expect(doc.market).toBe('TH');
        expect(doc.createdAt).toBeInstanceOf(Date);
        expect(doc.updatedAt).toBeInstanceOf(Date);
        expect(doc.__v).toBe(0);
      });

      it('passes a list stored as null through as null, as the lean read always did', async () => {
        await configs.collection.insertOne({
          _id: new Types.ObjectId(FIRST),
          brands: list(A),
          brandsDesktop: null,
          brandsMobile: null,
        });

        await expect(port.findLists()).resolves.toEqual({
          brands: list(A),
          brandsDesktop: null,
          brandsMobile: null,
        });
      });

      it('stamps the offers it flags and leaves a never-flagged, unnamed offer byte for byte as it was', async () => {
        await seedOffers([
          { id: A, name: 'Offer A', extraStore: false },
          { id: B, name: 'Offer B', extraStore: true },
          { id: D, name: 'Offer D' },
        ]);
        const before = await offers.collection
          .find({}, { sort: { _id: 1 } })
          .toArray();

        await port.setExtraStoreMembers([A]);

        const after = await offers.collection
          .find({}, { sort: { _id: 1 } })
          .toArray();
        expect(after[2]).toEqual(before[2]);
        expect(after[2]).not.toHaveProperty('extra_store');
        expect(after[0].updatedAt.getTime()).toBeGreaterThan(
          before[0].updatedAt.getTime(),
        );
        expect(after[1].updatedAt.getTime()).toBeGreaterThan(
          before[1].updatedAt.getTime(),
        );
      });

      it('clears a flagged offer by setting false and stamping it, and leaves an unflagged offer byte for byte as it was, when no offer is named', async () => {
        await seedOffers([
          { id: A, name: 'Offer A', extraStore: false },
          { id: B, name: 'Offer B', extraStore: true },
          { id: D, name: 'Offer D' },
        ]);
        const before = await offers.collection
          .find({}, { sort: { _id: 1 } })
          .toArray();

        await port.setExtraStoreMembers([]);

        const after = await offers.collection
          .find({}, { sort: { _id: 1 } })
          .toArray();
        // The flagged offer: the flag is stored as false and not removed, the
        // stamp moves, and no other field changes.
        const {
          extra_store: wasFlagged,
          updatedAt: wasStamped,
          ...fieldsBefore
        } = before[1];
        const {
          extra_store: isFlagged,
          updatedAt: isStamped,
          ...fieldsAfter
        } = after[1];
        expect(wasFlagged).toBe(true);
        expect(isFlagged).toBe(false);
        expect(isStamped.getTime()).toBeGreaterThan(wasStamped.getTime());
        expect(fieldsAfter).toEqual(fieldsBefore);
        // The offer flagged off and the one never flagged are not written.
        expect(after[0]).toEqual(before[0]);
        expect(after[2]).toEqual(before[2]);
        expect(after[2]).not.toHaveProperty('extra_store');
      });
    });

    describe('a write that fails on the server, one step at a time', () => {
      beforeEach(reset);
      afterEach(async () => {
        await connection.db!.command({
          collMod: offers.collection.name,
          validator: {},
          validationLevel: 'off',
        });
      });

      const refuseFlag = (value: boolean) =>
        connection.db!.command({
          collMod: offers.collection.name,
          validator: { extra_store: { $ne: value } },
          validationLevel: 'strict',
          validationAction: 'error',
        });

      it('stops at the first write when the server refuses a flag going on, and flags nothing', async () => {
        await seedOffers([
          { id: A, name: 'Offer A', extraStore: false },
          { id: B, name: 'Offer B', extraStore: true },
        ]);
        await refuseFlag(true);

        await expect(port.setExtraStoreMembers([A])).rejects.toThrow();

        expect(await storedOffers()).toEqual([
          { id: A, name: 'Offer A', extraStore: false },
          { id: B, name: 'Offer B', extraStore: true },
        ]);
      });

      it('leaves the first write applied when the server refuses a flag going off', async () => {
        await seedOffers([
          { id: A, name: 'Offer A', extraStore: false },
          { id: B, name: 'Offer B', extraStore: true },
        ]);
        await refuseFlag(false);

        await expect(port.setExtraStoreMembers([A])).rejects.toThrow();

        expect(await storedOffers()).toEqual([
          { id: A, name: 'Offer A', extraStore: true },
          { id: B, name: 'Offer B', extraStore: true },
        ]);
      });

      it('refuses the clear-all write the same way when no offer is named', async () => {
        await seedOffers([{ id: B, name: 'Offer B', extraStore: true }]);
        await refuseFlag(false);

        await expect(port.setExtraStoreMembers([])).rejects.toThrow();

        expect(await storedOffers()).toEqual([
          { id: B, name: 'Offer B', extraStore: true },
        ]);
      });
    });

    describe('overlapping callers', () => {
      beforeEach(reset);

      it('keeps the offer once in every list of every config when twelve callers enable it on an empty store', async () => {
        // The config is a singleton by convention only: nothing is unique on
        // it, so overlapping first upserts can each create a document. How
        // many is not pinned; that each holds the offer exactly once is.
        const results = await Promise.allSettled(
          Array.from({ length: 12 }, () =>
            syncTopBrandMembership(port, A, true),
          ),
        );

        expect(results.every((r) => r.status === 'fulfilled')).toBe(true);
        const stored = await storedConfigs();
        expect(stored.length).toBeGreaterThanOrEqual(1);
        for (const config of stored) {
          expect(ids(config.brands)).toEqual([A]);
          expect(ids(config.brandsDesktop)).toEqual([A]);
          expect(ids(config.brandsMobile)).toEqual([A]);
        }
      });

      it('lets the last writer win when callers all read the same lists: one new offer survives, never a mix', async () => {
        // Today's behaviour, pinned so that a move cannot change it. Each caller
        // replaces the lists with what it read plus its own offer, so when
        // every caller reads before any writes, only the last write is kept.
        await seedConfigs([
          {
            id: FIRST,
            brands: list(C),
            brandsDesktop: list(C),
            brandsMobile: list(C),
          },
        ]);
        const holding = holdingReads(port, 5);
        const newcomers = [
          A,
          B,
          D,
          '665f0c0ffee0000000000a06',
          '665f0c0ffee0000000000a07',
        ];

        await Promise.all(
          newcomers.map((id) => syncTopBrandMembership(holding, id, true)),
        );

        const [stored] = await storedConfigs();
        for (const lists of [
          stored.brands,
          stored.brandsDesktop,
          stored.brandsMobile,
        ]) {
          const held = ids(lists);
          expect(held).toHaveLength(2);
          expect(held[0]).toBe(C);
          expect(newcomers).toContain(held[1]);
        }
      });

      it('never repeats an offer or loses a stored one when twenty callers enable twenty offers at once', async () => {
        await seedConfigs([
          {
            id: FIRST,
            brands: list(C),
            brandsDesktop: list(C),
            brandsMobile: list(C),
          },
        ]);
        const newcomers = Array.from(
          { length: 20 },
          (_, i) => `665f0c0ffee00000000d${i.toString(16).padStart(4, '0')}`,
        );

        const results = await Promise.allSettled(
          newcomers.map((id) => syncTopBrandMembership(port, id, true)),
        );

        expect(results.every((r) => r.status === 'fulfilled')).toBe(true);
        const [stored] = await storedConfigs();
        expect(ids(stored.brands)).toEqual(ids(stored.brandsDesktop));
        for (const lists of [stored.brandsDesktop, stored.brandsMobile]) {
          const held = ids(lists);
          expect(new Set(held).size).toBe(held.length);
          expect(held[0]).toBe(C);
          expect(held.length).toBeGreaterThanOrEqual(2);
          expect(held.length).toBeLessThanOrEqual(21);
        }
      });

      it('leaves the offer in all three lists or in none when an enable and a disable overlap', async () => {
        for (let round = 0; round < 10; round += 1) {
          await reset();
          await seedConfigs([
            {
              id: FIRST,
              brands: list(C),
              brandsDesktop: list(C),
              brandsMobile: list(C),
            },
          ]);

          await Promise.all([
            syncTopBrandMembership(port, A, true),
            syncTopBrandMembership(port, A, false),
            syncTopBrandMembership(port, A, true),
            syncTopBrandMembership(port, A, false),
          ]);

          const [stored] = await storedConfigs();
          const holds = [
            stored.brands,
            stored.brandsDesktop,
            stored.brandsMobile,
          ].map((lists) => ids(lists).includes(A));
          expect(new Set(holds).size).toBe(1);
        }
      });

      it('never lets a list grow past 30 when eight callers enable eight offers into lists of 29', async () => {
        const stored29 = Array.from(
          { length: 29 },
          (_, i) => `665f0c0ffee00000000b${i.toString(16).padStart(4, '0')}`,
        );
        await seedConfigs([
          {
            id: FIRST,
            brands: list(...stored29),
            brandsDesktop: list(...stored29),
            brandsMobile: list(...stored29),
          },
        ]);
        const newcomers = Array.from(
          { length: 8 },
          (_, i) => `665f0c0ffee00000000d${i.toString(16).padStart(4, '0')}`,
        );

        const results = await Promise.allSettled(
          newcomers.map((id) => syncTopBrandMembership(port, id, true)),
        );

        expect(results.some((r) => r.status === 'fulfilled')).toBe(true);
        for (const result of results) {
          if (result.status === 'rejected') {
            expect((result.reason as Error).message).toBe(LIMIT_MESSAGE);
          }
        }
        const [stored] = await storedConfigs();
        expect(ids(stored.brandsDesktop)).toHaveLength(30);
        expect(ids(stored.brandsMobile)).toHaveLength(30);
      });
    });
  },
);
