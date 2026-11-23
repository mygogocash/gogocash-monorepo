import mongoose, { type Connection, type Model, Types } from 'mongoose';

import {
  SearchBoostRule,
  SearchBoostRuleSchema,
} from 'src/admin/search/schemas/boost-rule.schema';
import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import { Deeplink, DeeplinkSchema } from 'src/involve/schemas/deeplink.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import {
  TrackingTap,
  TrackingTapSchema,
} from 'src/tracking-tap/schemas/tracking-tap.schema';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';

import { MongoOfferDeleteAdapter } from './offer-delete.mongo.adapter';
import {
  type OfferDeleteCollection,
  describeOfferDeletePortContract,
} from './offer-delete.port.contract';
import {
  FavoriteOffer,
  FavoriteOfferSchema,
} from './schemas/favorite-offer.schema';
import {
  MissionOrder,
  MissionOrderSchema,
} from './schemas/missing-order.schema';
import { Offer, OfferSchema } from './schemas/offer.schema';
import {
  TopBrandConfig,
  TopBrandConfigSchema,
} from './schemas/top-brand-config.schema';
import {
  type LoggedCommand,
  transactionCommandLog,
} from './testing/transaction-command-log';

/**
 * #6463 Part 17: the programme delete port on a real MongoDB replica set,
 * with the real `MongoTransactionAdapter`. Skipped unless QA_LOCAL_MONGO_URI
 * is a loopback URI (`npm run test:mongo`).
 *
 * The collections are the models' own, created before the first test (a run
 * cannot read a collection created after its snapshot), with no index built.
 * The broken store is a view over each, which fails every read and refuses
 * every write. The MongoDB-only cases below pin what the store-neutral
 * contract cannot: the collection names, and that each call goes out in the
 * run's transaction when it is given a token and outside any when it is not.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type Models = {
  offers: Model<Offer>;
  favoriteoffers: Model<FavoriteOffer>;
  topbrandconfigs: Model<TopBrandConfig>;
  searchboostrules: Model<SearchBoostRule>;
  conversions: Model<Conversion>;
  tracking_taps: Model<TrackingTap>;
  deeplinks: Model<Deeplink>;
  missionorders: Model<MissionOrder>;
};

const adapterOver = (models: Models) =>
  new MongoOfferDeleteAdapter(
    models.offers,
    models.favoriteoffers,
    models.topbrandconfigs,
    models.searchboostrules,
    models.conversions,
    models.tracking_taps,
    models.deeplinks,
    models.missionorders,
  );

describeLocalMongo(
  'MongoOfferDeleteAdapter on a real MongoDB (#6463 Part 17)',
  () => {
    jest.setTimeout(120_000);
    const database = `data_access_offer_delete_6463_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let models: Models;
    let broken: Models;
    /** The codes the failing views raise, sampled: reads and writes, in a run and outside. */
    const downCodes = new Set<number>();

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      const register = <T>(
        name: string,
        schema: unknown,
        collection?: string,
      ) =>
        connection.model(
          name,
          schema as never,
          collection,
        ) as unknown as Model<T>;
      models = {
        offers: register<Offer>(Offer.name, OfferSchema),
        favoriteoffers: register<FavoriteOffer>(
          FavoriteOffer.name,
          FavoriteOfferSchema,
        ),
        topbrandconfigs: register<TopBrandConfig>(
          TopBrandConfig.name,
          TopBrandConfigSchema,
        ),
        searchboostrules: register<SearchBoostRule>(
          SearchBoostRule.name,
          SearchBoostRuleSchema,
        ),
        conversions: register<Conversion>(Conversion.name, ConversionSchema),
        tracking_taps: register<TrackingTap>(
          TrackingTap.name,
          TrackingTapSchema,
        ),
        deeplinks: register<Deeplink>(Deeplink.name, DeeplinkSchema),
        missionorders: register<MissionOrder>(
          MissionOrder.name,
          MissionOrderSchema,
        ),
      };
      const schemas: Record<keyof Models, unknown> = {
        offers: OfferSchema,
        favoriteoffers: FavoriteOfferSchema,
        topbrandconfigs: TopBrandConfigSchema,
        searchboostrules: SearchBoostRuleSchema,
        conversions: ConversionSchema,
        tracking_taps: TrackingTapSchema,
        deeplinks: DeeplinkSchema,
        missionorders: MissionOrderSchema,
      };
      const failing = {} as Record<keyof Models, Model<unknown>>;
      for (const [key, model] of Object.entries(models) as Array<
        [keyof Models, Model<unknown>]
      >) {
        await model.createCollection();
        const view = `${model.collection.name}_failing`;
        await createFailingView(connection, model.collection.name, view);
        failing[key] = register(
          `${model.modelName}Failing`,
          schemas[key],
          view,
        );
      }
      broken = failing as unknown as Models;

      const sample = async (run: () => Promise<unknown>) => {
        const error = await run().then(
          () => {
            throw new Error('the failing view answered');
          },
          (thrown: unknown) => thrown as { code?: unknown },
        );
        if (typeof error.code !== 'number') throw error;
        downCodes.add(error.code);
      };
      /** `work` in a transaction of its own, as the adapter's calls run. */
      const inTransaction = async (
        work: (session: mongoose.ClientSession) => Promise<unknown>,
      ) => {
        const session = await connection.startSession();
        try {
          return await session.withTransaction(() => work(session));
        } finally {
          await session.endSession();
        }
      };
      await sample(() =>
        broken.offers.findById(new Types.ObjectId()).lean().exec(),
      );
      await sample(() =>
        broken.offers.findOneAndDelete({ _id: new Types.ObjectId() }).exec(),
      );
      await sample(() =>
        broken.favoriteoffers
          .deleteMany({ offer_id: new Types.ObjectId() })
          .exec(),
      );
      await sample(() =>
        broken.topbrandconfigs
          .updateOne({}, { $pull: { brands: { offerId: 'x' } } })
          .exec(),
      );
      await sample(() => broken.conversions.exists({ offer_id: 1 }).exec());
      await sample(() =>
        inTransaction((session) =>
          broken.offers
            .findById(new Types.ObjectId())
            .session(session)
            .lean()
            .exec(),
        ),
      );
      await sample(() =>
        inTransaction((session) =>
          broken.offers
            .deleteOne({ _id: new Types.ObjectId() }, { session })
            .exec(),
        ),
      );
      await sample(() =>
        inTransaction((session) =>
          broken.searchboostrules
            .deleteMany({ offer_id: 'x' }, { session })
            .exec(),
        ),
      );
      await sample(() =>
        inTransaction((session) =>
          broken.topbrandconfigs
            .updateOne({}, { $pull: { brands: { offerId: 'x' } } }, { session })
            .exec(),
        ),
      );
      await sample(() =>
        inTransaction((session) =>
          broken.missionorders
            .exists({ offer_id: new Types.ObjectId() })
            .session(session)
            .exec(),
        ),
      );
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    const transactions = () => new MongoTransactionAdapter(connection);
    const reset = async () => {
      await Promise.all(
        (Object.values(models) as Model<unknown>[]).map((model) =>
          model.deleteMany({}),
        ),
      );
    };
    const collectionOf = (name: OfferDeleteCollection) =>
      connection.collection(name);

    describeOfferDeletePortContract('MongoDB', () => ({
      port: () => adapterOver(models),
      transactions,
      reset,
      insert: async (collection, rows) => {
        if (rows.length > 0)
          await collectionOf(collection).insertMany([...rows]);
      },
      stored: async (collection) =>
        (await collectionOf(collection).find({}).toArray()) as Array<
          Record<string, unknown>
        >,
      idOf: (hex) => new Types.ObjectId(hex),
      brokenPort: () => adapterOver(broken),
      isStoreDownError: (error) =>
        error instanceof mongoose.mongo.MongoServerError &&
        typeof error.code === 'number' &&
        downCodes.has(error.code),
    }));

    describe('on MongoDB only', () => {
      beforeEach(reset);

      it('reads and writes the collections the service did', () => {
        expect(
          Object.fromEntries(
            (Object.entries(models) as Array<[string, Model<unknown>]>).map(
              ([key, model]) => [key, model.collection.name],
            ),
          ),
        ).toEqual({
          offers: 'offers',
          favoriteoffers: 'favoriteoffers',
          topbrandconfigs: 'topbrandconfigs',
          searchboostrules: 'searchboostrules',
          conversions: 'conversions',
          tracking_taps: 'tracking_taps',
          deeplinks: 'deeplinks',
          missionorders: 'missionorders',
        });
      });

      describe('each call goes out in the transaction its token names', () => {
        const OFFER = new Types.ObjectId('6463170100000000000000aa');
        const PROGRAMME = { source: 'involve', offer_id: 501 };
        const port = () => adapterOver(models);
        const log = transactionCommandLog(() => connection);

        beforeEach(async () => {
          await collectionOf('offers').insertOne({ _id: OFFER, ...PROGRAMME });
        });

        /** The collection and the transaction of each command `work` sent. */
        const sent = async (work: () => Promise<unknown>) => {
          log.begin();
          let logged: LoggedCommand[];
          try {
            await work();
          } finally {
            // `end` stops the listener whatever `work` did.
            logged = log.end() as LoggedCommand[];
          }
          return logged.map((row) =>
            'collection' in row
              ? `${row.op} ${row.collection} ${row.transaction}`
              : row.op,
          );
        };

        it('sends every call given a token in the run', async () => {
          const hex = OFFER.toHexString();
          const commands = await sent(() =>
            transactions().run(async (tx) => {
              const p = port();
              await p.findOffer(hex, tx);
              await p.hasOrders(hex, PROGRAMME, tx);
              await p.hasTrackingTaps(hex, PROGRAMME, tx);
              await p.hasSavedLinks(hex, PROGRAMME, tx);
              await p.hasClaims(hex, tx);
              await p.deleteFavorites(hex, tx);
              await p.removeFromTopBrands(hex, tx);
              await p.deleteSearchBoosts(hex, tx);
              await p.deleteOfferUnlessProviderBoundInRun(hex, tx);
            }),
          );

          expect(commands).toEqual([
            'find offers starts',
            'find conversions in',
            'find tracking_taps in',
            'find deeplinks in',
            'find missionorders in',
            'delete favoriteoffers in',
            'update topbrandconfigs in',
            'delete searchboostrules in',
            'delete offers in',
            'commitTransaction',
          ]);
        });

        it('sends every call given no token outside any transaction', async () => {
          const hex = OFFER.toHexString();
          const commands = await sent(async () => {
            const p = port();
            await p.findOffer(hex);
            await p.findOfferOnPrimary(hex);
            await p.offerIsStored(hex);
            await p.hasOrders(hex, PROGRAMME, null);
            await p.hasTrackingTaps(hex, PROGRAMME, null);
            await p.hasSavedLinks(hex, PROGRAMME, null);
            await p.hasClaims(hex, null);
            await p.deleteFavorites(hex, null);
            await p.removeFromTopBrands(hex, null);
            await p.deleteSearchBoosts(hex, null);
            await p.deleteOfferUnlessProviderBound(hex);
          });

          expect(commands).toEqual([
            'find offers none',
            'find offers none',
            'find offers none',
            'find conversions none',
            'find tracking_taps none',
            'find deeplinks none',
            'find missionorders none',
            'delete favoriteoffers none',
            'update topbrandconfigs none',
            'delete searchboostrules none',
            'findAndModify offers none',
          ]);
        });
      });
    });
  },
);
