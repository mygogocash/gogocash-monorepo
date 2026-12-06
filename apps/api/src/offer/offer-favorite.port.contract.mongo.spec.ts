import mongoose, { type Connection, type Model, Types } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoOfferCatalogueReadAdapter } from './offer-catalogue-read.mongo.adapter';
import { MongoOfferFavoriteAdapter } from './offer-favorite.mongo.adapter';
import { describeOfferFavoritePortContract } from './offer-favorite.port.contract';
import {
  FavoriteOffer,
  FavoriteOfferSchema,
} from './schemas/favorite-offer.schema';
import { Offer, OfferSchema } from './schemas/offer.schema';
import { exactCommandLog } from './testing/exact-command-log';

/**
 * #6463 Part 11: the favorites port on a real MongoDB replica set. Skipped
 * unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * The collections have the server's own indexes: the favorites' `{ user_id,
 * offer_id }` index (not unique, so a pair can be stored twice, as in
 * production) and the offers' unique `{ source, offer_id }` pair. The broken
 * store is a view over each collection, which fails every read and refuses
 * every write.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const HEX_ID = /^[a-f0-9]{24}$/i;
const ID_FIELDS = ['_id', 'user_id', 'offer_id', 'brand_id'] as const;
const idAt = (n: number) => n.toString(16).padStart(24, '0');
const oid = (n: number) => new Types.ObjectId(idAt(n));

type Row = Record<string, unknown>;

describeLocalMongo(
  'MongoOfferFavoriteAdapter on a real MongoDB (#6463)',
  () => {
    jest.setTimeout(120_000);
    const database = `data_access_offer_favorite_6463_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let favorites: Model<FavoriteOffer>;
    let offers: Model<Offer>;
    let brokenFavorites: Model<FavoriteOffer>;
    let brokenOffers: Model<Offer>;
    /** What the failing views raise, sampled once: a read, a write and a delete. */
    let downSamples: Error[] = [];

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      favorites = connection.model(FavoriteOffer.name, FavoriteOfferSchema);
      offers = connection.model(Offer.name, OfferSchema);
      await favorites.createCollection();
      await favorites.createIndexes();
      await offers.createCollection();
      await offers.createIndexes();
      expect(favorites.collection.name).toBe('favoriteoffers');
      expect(offers.collection.name).toBe('offers');

      await createFailingView(
        connection,
        favorites.collection.name,
        'favoriteoffers_failing',
      );
      await createFailingView(
        connection,
        offers.collection.name,
        'offers_failing',
      );
      brokenFavorites = connection.model(
        `${FavoriteOffer.name}Failing`,
        FavoriteOfferSchema,
        'favoriteoffers_failing',
      );
      brokenOffers = connection.model(
        `${Offer.name}Failing`,
        OfferSchema,
        'offers_failing',
      );
      const sample = (run: () => Promise<unknown>) =>
        run().then(
          () => {
            throw new Error('the failing view answered');
          },
          (error: unknown) => error as Error,
        );
      downSamples = [
        await sample(() => brokenFavorites.find({ user_id: oid(1) }).lean()),
        await sample(() =>
          new brokenFavorites({ user_id: oid(1), offer_id: oid(11) }).save(),
        ),
        await sample(() => brokenFavorites.deleteOne({ user_id: oid(1) })),
        await sample(() => brokenFavorites.countDocuments({ user_id: oid(1) })),
        await sample(() => brokenFavorites.findOne({ user_id: oid(1) })),
      ];
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    const adapter = () => new MongoOfferFavoriteAdapter(favorites, offers);

    function stored(row: Row): Row {
      const out: Row = { ...row };
      for (const field of ID_FIELDS) {
        const value = out[field];
        if (typeof value === 'string' && HEX_ID.test(value)) {
          out[field] = new Types.ObjectId(value);
        }
      }
      return out;
    }

    const reset = async () => {
      await favorites.deleteMany({});
      await offers.deleteMany({});
    };

    describeOfferFavoritePortContract('MongoDB', () => ({
      port: adapter,
      reset,
      insertFavorites: async (rows) => {
        await favorites.collection.insertMany(rows.map(stored));
      },
      storedFavorites: async () =>
        (
          await favorites.collection.find({}, { sort: { _id: 1 } }).toArray()
        ).map((row) => {
          const out: Row = { ...row };
          delete out.__v;
          for (const field of ID_FIELDS) {
            const value = out[field];
            if (value instanceof Types.ObjectId)
              out[field] = value.toHexString();
          }
          return out;
        }),
      insertOffers: async (docs) => {
        await offers.collection.insertMany(docs.map(stored));
      },
      idAt,
      brokenPort: () =>
        new MongoOfferFavoriteAdapter(brokenFavorites, brokenOffers),
      isStoreDownError: (error) =>
        error instanceof Error &&
        downSamples.some(
          (sample) =>
            sample.name === error.name && sample.message === error.message,
        ),
    }));

    describe('on MongoDB only', () => {
      beforeEach(reset);

      const member = idAt(1);
      const favorite = (n: number, offer: unknown, extra: Row = {}): Row => ({
        _id: oid(100 + n),
        user_id: oid(1),
        ...(offer === undefined ? {} : { offer_id: offer }),
        createdAt: new Date('2026-11-10T05:00:00.000Z'),
        updatedAt: new Date('2026-11-10T05:00:00.000Z'),
        __v: 0,
        ...extra,
      });
      const offer = (n: number, extra: Row = {}): Row => ({
        _id: oid(n),
        offer_id: 500 + n,
        source: 'involve',
        offer_name: `Shop ${n}`,
        status: 'approved',
        disabled: false,
        ...extra,
      });

      it('has the collection and the non-unique index the route has always used', async () => {
        const indexes = await favorites.collection.indexes();

        const index = indexes.find(
          (entry) => entry.name === 'favorite_user_offer_v1',
        );
        expect(index?.key).toEqual({ user_id: 1, offer_id: 1 });
        expect(index?.unique).toBeUndefined();
      });

      it('answers the stored row with the fields in the order the route has always sent them, and __v 0', async () => {
        const row = await adapter().addFavoriteOffer(member, idAt(11));

        expect(Object.keys(row)).toEqual([
          'offer_id',
          'user_id',
          '_id',
          'createdAt',
          'updatedAt',
          '__v',
        ]);
        expect(row.__v).toBe(0);
        const raw = await favorites.collection.findOne({});
        expect(Object.keys(raw!)).toEqual([
          '_id',
          'offer_id',
          'user_id',
          'createdAt',
          'updatedAt',
          '__v',
        ]);
      });

      it('lists in the order of the favorite_user_offer_v1 index: no offer id and null first, text, then offer ids ascending, equal ones in the order stored', async () => {
        await favorites.collection.insertMany([
          favorite(1, oid(13)),
          favorite(2, oid(11)),
          favorite(3, undefined),
          favorite(4, null),
          favorite(5, oid(11)),
          favorite(6, idAt(12)),
          favorite(7, oid(12)),
        ]);
        await offers.collection.insertMany([offer(11), offer(12), offer(13)]);

        const rows = await adapter().findFavoritesWithOffers(member, {
          skip: 0,
          limit: 100,
        });

        expect(rows.map((row) => row._id)).toEqual(
          [3, 4, 6, 2, 5, 7, 1].map((n) => idAt(100 + n)),
        );
      });

      it('shows the offer of a favorite that stores its offer id as text, and of the same id stored both ways', async () => {
        await favorites.collection.insertMany([
          favorite(1, oid(11)),
          favorite(2, idAt(11)),
          favorite(3, idAt(12)),
        ]);
        await offers.collection.insertMany([offer(11), offer(12)]);

        const rows = await adapter().findFavoritesWithOffers(member, {
          skip: 0,
          limit: 100,
        });

        // Text sorts before an id in the index, so the two text favorites come
        // first, in the order of their text, and both show their offer.
        expect(rows.map((row) => [row._id, row.offer_id?._id])).toEqual([
          [idAt(102), idAt(11)],
          [idAt(103), idAt(12)],
          [idAt(101), idAt(11)],
        ]);
      });

      it('fails the whole list when a favorite stores an offer id that is not an id, with the cast error populate raised', async () => {
        await favorites.collection.insertMany([
          favorite(1, 'not-an-id'),
          favorite(2, oid(11)),
        ]);
        await offers.collection.insertMany([offer(11)]);

        await expect(
          adapter().findFavoritesWithOffers(member, { skip: 0, limit: 10 }),
        ).rejects.toMatchObject({
          name: 'CastError',
          message: expect.stringContaining(
            'Cast to ObjectId failed for value "not-an-id"',
          ),
        });
      });

      it('fails the whole list when only the offers cannot be read', async () => {
        await favorites.collection.insertMany([favorite(1, oid(11))]);
        const port = new MongoOfferFavoriteAdapter(favorites, brokenOffers);

        await expect(
          port.findFavoritesWithOffers(member, { skip: 0, limit: 10 }),
        ).rejects.toMatchObject({ message: downSamples[0].message });
      });

      describe('the driver commands, whole and in the order their keys were sent', () => {
        const log = exactCommandLog(
          () => connection,
          ['favoriteoffers', 'offers'],
        );

        async function commandsOf(
          run: () => Promise<unknown>,
        ): Promise<string[]> {
          await log.begin();
          try {
            await run();
          } finally {
            // `end` returns the commands seen since `begin`.
          }
          return (await log.end()) as string[];
        }

        it('sends one find on the pair with limit 1 and singleBatch, to look for a favorite', async () => {
          const commands = await commandsOf(() =>
            adapter().isFavorite(member, idAt(11)),
          );

          expect(commands).toEqual([
            JSON.stringify({
              find: 'favoriteoffers',
              filter: {
                user_id: { $oid: idAt(1) },
                offer_id: { $oid: idAt(11) },
              },
              limit: 1,
              singleBatch: true,
            }),
          ]);
        });

        it('sends one insert of the pair with its stamps and __v 0, and no read before it', async () => {
          const commands = await commandsOf(() =>
            adapter().addFavoriteOffer(member, idAt(11)),
          );

          expect(commands).toHaveLength(1);
          const command = JSON.parse(commands[0]) as {
            insert: string;
            ordered: boolean;
            documents: Row[];
          };
          expect(Object.keys(command)).toEqual([
            'insert',
            'documents',
            'ordered',
          ]);
          expect(command.insert).toBe('favoriteoffers');
          expect(command.ordered).toBe(true);
          expect(Object.keys(command.documents[0])).toEqual([
            'offer_id',
            'user_id',
            '_id',
            'createdAt',
            'updatedAt',
            '__v',
          ]);
          expect(command.documents[0].offer_id).toEqual({ $oid: idAt(11) });
          expect(command.documents[0].user_id).toEqual({ $oid: idAt(1) });
          expect(command.documents[0].__v).toBe(0);
        });

        it('sends one delete of the pair with limit 1', async () => {
          await favorites.collection.insertOne(favorite(1, oid(11)));

          const commands = await commandsOf(() =>
            adapter().removeFavoriteOffer(member, idAt(11)),
          );

          expect(commands).toEqual([
            JSON.stringify({
              delete: 'favoriteoffers',
              deletes: [
                {
                  q: {
                    user_id: { $oid: idAt(1) },
                    offer_id: { $oid: idAt(11) },
                  },
                  limit: 1,
                },
              ],
              ordered: true,
            }),
          ]);
        });

        it('sends a find of the member with skip and limit and no sort, then one find of the offers with the card fields, then the count', async () => {
          await favorites.collection.insertMany([
            favorite(1, oid(11)),
            favorite(2, oid(12)),
          ]);
          await offers.collection.insertMany([offer(11), offer(12)]);

          const commands = await commandsOf(async () => {
            await adapter().findFavoritesWithOffers(member, {
              skip: 0,
              limit: 2,
            });
            await adapter().countFavorites(member);
          });

          expect(commands).toEqual([
            JSON.stringify({
              find: 'favoriteoffers',
              filter: { user_id: { $oid: idAt(1) } },
              skip: 0,
              limit: 2,
            }),
            JSON.stringify({
              find: 'offers',
              filter: {
                _id: { $in: [{ $oid: idAt(11) }, { $oid: idAt(12) }] },
              },
              projection: Object.fromEntries(
                [
                  'offer_name',
                  'offer_id',
                  'logo_desktop',
                  'logo',
                  'logo_mobile',
                  'commission_store',
                  'product_type',
                  'offer_name_display',
                  'offer_display_tags',
                  'categories',
                  'countries',
                  'is_global',
                  'status',
                  'disabled',
                ].map((field) => [field, 1]),
              ),
            }),
            JSON.stringify({
              aggregate: 'favoriteoffers',
              pipeline: [
                { $match: { user_id: { $oid: idAt(1) } } },
                { $group: { _id: 1, n: { $sum: 1 } } },
              ],
              cursor: {},
            }),
          ]);
        });

        it('sends no read of the offers when no favorite on the page stores an offer id, or every one stores null', async () => {
          await favorites.collection.insertMany([
            favorite(1, undefined),
            favorite(2, null),
          ]);

          const commands = await commandsOf(() =>
            adapter().findFavoritesWithOffers(member, { skip: 0, limit: 10 }),
          );

          expect(commands).toHaveLength(1);
          expect(JSON.parse(commands[0]).find).toBe('favoriteoffers');
        });

        it('sends null in the list of offer ids when another id is named, and casts an id stored as text', async () => {
          await favorites.collection.insertMany([
            favorite(1, null),
            favorite(2, idAt(11)),
            favorite(3, oid(11)),
          ]);
          await offers.collection.insertMany([offer(11)]);

          const commands = await commandsOf(() =>
            adapter().findFavoritesWithOffers(member, { skip: 0, limit: 10 }),
          );

          expect(commands).toHaveLength(2);
          expect(JSON.parse(commands[1]).filter).toEqual({
            _id: { $in: [null, { $oid: idAt(11) }, { $oid: idAt(11) }] },
          });
        });

        it('sends each offer id once when two favorites name the same offer', async () => {
          await favorites.collection.insertMany([
            favorite(1, oid(11)),
            favorite(2, oid(11)),
            favorite(3, oid(12)),
          ]);
          await offers.collection.insertMany([offer(11), offer(12)]);

          const commands = await commandsOf(() =>
            adapter().findFavoritesWithOffers(member, { skip: 0, limit: 10 }),
          );

          expect(commands).toHaveLength(2);
          expect(JSON.parse(commands[1]).filter).toEqual({
            _id: { $in: [{ $oid: idAt(11) }, { $oid: idAt(12) }] },
          });
        });

        it('sends the names read as one find of the provider ids with the three name fields', async () => {
          await offers.collection.insertMany([offer(11)]);

          const commands = await commandsOf(() =>
            new MongoOfferCatalogueReadAdapter(
              offers,
              {} as never,
              {} as never,
            ).findNamesByProviderOfferIds([511, 512]),
          );

          expect(commands).toEqual([
            JSON.stringify({
              find: 'offers',
              filter: { offer_id: { $in: [511, 512] } },
              projection: { offer_id: 1, offer_name: 1, source: 1 },
            }),
          ]);
        });
      });
    });
  },
);
