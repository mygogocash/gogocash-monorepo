import mongoose, { type Connection, type Model, Types } from 'mongoose';

import type { TransactionToken } from 'src/data-access/transaction.port';

import { involveDuplicateFilter } from 'src/admin/brand-grouping/involve-duplicate';
import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import {
  type LoggedCommand,
  transactionCommandLog,
} from '../offer/testing/transaction-command-log';
import { MongoBrandRoutesAdapter } from './brand-routes.mongo.adapter';
import { describeBrandRoutesPortContract } from './brand-routes.port.contract';
import { BrandRoute, BrandRouteSchema } from './schemas/brand-route.schema';
import { Brand, BrandSchema } from './schemas/brand.schema';

/**
 * #6464 Parts 8 to 13: the brand routes port on a real MongoDB replica set, with
 * the real `MongoTransactionAdapter`. Skipped unless QA_LOCAL_MONGO_URI is a
 * loopback URI (`npm run test:mongo`).
 *
 * The brands, offers and brand_routes collections are created before the
 * first test (a run cannot read a collection created after its snapshot),
 * with the schemas' indexes built, so the route's unique key is the
 * server's own. The broken store is a view over each, which fails every
 * read and refuses every write. The MongoDB-only cases pin what the
 * store-neutral contract cannot: the collections, the route's unique key,
 * and that each adapter call goes out on the wire exactly as the call
 * `BrandService` sent before the move (the same command, in the run's
 * transaction when given a token and outside any when not).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const FROZEN = new Date('2026-12-06T09:10:11.012Z');
const FAKE_TIMERS = {
  now: FROZEN,
  doNotFake: [
    'hrtime',
    'nextTick',
    'performance',
    'queueMicrotask',
    'setImmediate',
    'clearImmediate',
    'setInterval',
    'clearInterval',
    'setTimeout',
    'clearTimeout',
  ] as const,
};

describeLocalMongo(
  'MongoBrandRoutesAdapter on a real MongoDB (#6464 Part 8)',
  () => {
    jest.setTimeout(120_000);
    const database = `data_access_brand_routes_6464_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let routes: Model<BrandRoute>;
    let brands: Model<Brand>;
    let offers: Model<Offer>;
    let brokenRoutes: Model<BrandRoute>;
    let brokenBrands: Model<Brand>;
    let brokenOffers: Model<Offer>;
    /** The codes the failing views raise, sampled: a read and writes, in a run and outside. */
    const downCodes = new Set<number>();

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      routes = connection.model(
        BrandRoute.name,
        BrandRouteSchema,
      ) as unknown as Model<BrandRoute>;
      brands = connection.model(
        Brand.name,
        BrandSchema,
      ) as unknown as Model<Brand>;
      offers = connection.model(
        Offer.name,
        OfferSchema,
      ) as unknown as Model<Offer>;
      for (const model of [routes, brands, offers] as Model<unknown>[]) {
        await model.createCollection();
        await model.createIndexes();
      }
      await createFailingView(
        connection,
        'brand_routes',
        'brand_routes_failing',
      );
      await createFailingView(connection, 'brands', 'brands_failing');
      await createFailingView(connection, 'offers', 'offers_failing');
      brokenRoutes = connection.model(
        `${BrandRoute.name}Failing`,
        BrandRouteSchema,
        'brand_routes_failing',
      ) as unknown as Model<BrandRoute>;
      brokenBrands = connection.model(
        `${Brand.name}Failing`,
        BrandSchema,
        'brands_failing',
      ) as unknown as Model<Brand>;
      brokenOffers = connection.model(
        `${Offer.name}Failing`,
        OfferSchema,
        'offers_failing',
      ) as unknown as Model<Offer>;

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
      const routeKey = {
        brand_id: new Types.ObjectId(),
        integration_id: new Types.ObjectId(),
        country: 'Thailand',
      };
      await sample(() =>
        brokenOffers
          .findOne({
            _id: new Types.ObjectId(),
            brand_id: new Types.ObjectId(),
          })
          .lean(),
      );
      await sample(() =>
        brokenRoutes
          .findOneAndUpdate(
            routeKey,
            { $set: { priority: 1, enabled: true }, $setOnInsert: routeKey },
            { upsert: true, returnDocument: 'after' },
          )
          .exec(),
      );
      await sample(() =>
        brokenBrands
          .findByIdAndUpdate(
            new Types.ObjectId(),
            { $set: { route_mode: 'route-priority' } },
            { returnDocument: 'after' },
          )
          .exec(),
      );
      // #6464 Part 10: an insert and an update on a view, outside a run.
      await sample(() =>
        brokenOffers.create([
          {
            _id: new Types.ObjectId(),
            offer_id: 1,
            merchant_id: 1,
            offer_name: 'Down',
          } as never,
        ]),
      );
      await sample(() =>
        Promise.resolve(
          brokenOffers.updateOne(
            { _id: new Types.ObjectId() },
            { $set: { updatedAt: new Date() } },
          ),
        ),
      );
      // #6464 Part 12: a lean find on brands and a lean findOneAndUpdate on offers.
      await sample(() =>
        brokenBrands
          .find({ disabled: false, brand_name: { $in: ['Down'] } })
          .select('_id brand_name')
          .lean(),
      );
      await sample(() =>
        brokenOffers
          .findOneAndUpdate(
            { _id: new Types.ObjectId(), source: 'impact' },
            { $set: { commission_store: 1 } },
            { returnDocument: 'before', runValidators: true },
          )
          .lean(),
      );
      const session = await connection.startSession();
      try {
        await sample(() =>
          session.withTransaction(() =>
            brokenRoutes
              .findOneAndUpdate(
                routeKey,
                {
                  $set: { priority: 1, enabled: true },
                  $setOnInsert: routeKey,
                },
                { upsert: true, returnDocument: 'after', session },
              )
              .exec(),
          ),
        );
        await sample(() =>
          session.withTransaction(() =>
            brokenBrands
              .findByIdAndUpdate(
                new Types.ObjectId(),
                { $set: { route_mode: 'route-priority' } },
                { returnDocument: 'after', session },
              )
              .exec(),
          ),
        );
        await sample(() =>
          session.withTransaction(() =>
            brokenOffers.create(
              [
                {
                  _id: new Types.ObjectId(),
                  offer_id: 2,
                  merchant_id: 2,
                  offer_name: 'Down',
                } as never,
              ],
              { session },
            ),
          ),
        );
      } finally {
        await session.endSession();
      }
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    const transactions = () => new MongoTransactionAdapter(connection);
    const COLLECTION = {
      brands: 'brands',
      offers: 'offers',
      routes: 'brand_routes',
    } as const;
    const reset = async () => {
      for (const name of Object.values(COLLECTION)) {
        await connection.collection(name).deleteMany({});
      }
    };
    const port = () => new MongoBrandRoutesAdapter(routes, brands, offers);

    describeBrandRoutesPortContract('MongoDB', () => ({
      port,
      transactions,
      reset,
      insert: async (rows) => {
        for (const [key, name] of Object.entries(COLLECTION)) {
          const list = rows[key as keyof typeof rows];
          if (list && list.length > 0) {
            await connection.collection(name).insertMany([...list]);
          }
        }
      },
      stored: async (collection) =>
        (await connection
          .collection(COLLECTION[collection])
          .find({})
          .sort({ _id: 1 })
          .toArray()) as Array<Record<string, unknown>>,
      idOf: (hex) => new Types.ObjectId(hex),
      brokenPort: () =>
        new MongoBrandRoutesAdapter(brokenRoutes, brokenBrands, brokenOffers),
      isStoreDownError: (error) =>
        error instanceof mongoose.mongo.MongoServerError &&
        typeof error.code === 'number' &&
        downCodes.has(error.code),
    }));

    describe('on MongoDB only', () => {
      beforeEach(reset);

      it('writes the brand_routes collection, whose unique key is the brand, the country and the integration', async () => {
        expect(routes.collection.name).toBe('brand_routes');
        expect(brands.collection.name).toBe('brands');
        expect(offers.collection.name).toBe('offers');
        const indexes = await connection.collection('brand_routes').indexes();
        expect(
          indexes
            .filter((index) => index.unique)
            .map((index) => ({ name: index.name, key: index.key })),
        ).toEqual([
          {
            name: 'brand_route_country_integration_unique',
            key: { brand_id: 1, country: 1, integration_id: 1 },
          },
        ]);
      });

      describe('each call goes out exactly as BrandService sent it before the move', () => {
        const BRAND = new Types.ObjectId('646408c0ffee0000000000aa');
        const PROGRAM = new Types.ObjectId('646408c0ffee0000000000ab');
        const log = transactionCommandLog(() => connection);

        beforeEach(() => {
          jest.useFakeTimers({
            ...FAKE_TIMERS,
            doNotFake: [...FAKE_TIMERS.doNotFake],
          });
        });
        afterEach(() => {
          jest.useRealTimers();
        });

        /** Each command `work` sent, as logged (name, collection, transaction, wire form). */
        const sent = async (work: () => Promise<unknown>) => {
          log.begin();
          let logged: LoggedCommand[];
          try {
            await work();
          } finally {
            logged = log.end() as LoggedCommand[];
          }
          return logged;
        };
        /** Runs `work` in a transaction that is then aborted, so each pair starts from the same rows. */
        const inAbortedRun = async (
          work: (session: mongoose.ClientSession) => Promise<unknown>,
        ) => {
          const session = await connection.startSession();
          try {
            session.startTransaction();
            await work(session);
          } finally {
            await session.abortTransaction().catch(() => undefined);
            await session.endSession();
          }
        };
        const withoutTxRows = (rows: LoggedCommand[]) =>
          rows.filter((row) => 'collection' in row);

        it('isProgramOfBrand: the lean findOne on offers by _id and brand_id', async () => {
          await connection
            .collection('offers')
            .insertOne({ _id: PROGRAM, brand_id: BRAND, offer_name: 'Wire' });

          const before = await sent(() =>
            offers.findOne({ _id: PROGRAM, brand_id: BRAND }).lean(),
          );
          const after = await sent(() =>
            port().isProgramOfBrand(BRAND, PROGRAM),
          );

          expect(after).toEqual(before);
          expect(
            after.map((row) =>
              'collection' in row
                ? `${row.op} ${row.collection} ${row.transaction}`
                : row.op,
            ),
          ).toEqual(['find offers none']);
        });

        it('upsertRoute without a token: the upsert findOneAndUpdate on brand_routes, outside any transaction', async () => {
          const filter = {
            brand_id: BRAND,
            integration_id: PROGRAM,
            country: 'Thailand',
          };
          const before = await sent(() =>
            routes
              .findOneAndUpdate(
                filter,
                {
                  $set: { priority: 4, enabled: true },
                  $setOnInsert: { ...filter },
                },
                { upsert: true, returnDocument: 'after' },
              )
              .exec(),
          );
          await reset();
          const after = await sent(() =>
            port().upsertRoute(
              { brandId: BRAND, programId: PROGRAM, country: 'Thailand' },
              { priority: 4, enabled: true },
              null,
            ),
          );

          expect(after).toEqual(before);
          expect(
            after.map((row) =>
              'collection' in row
                ? `${row.op} ${row.collection} ${row.transaction}`
                : row.op,
            ),
          ).toEqual(['findAndModify brand_routes none']);
        });

        it('upsertRoute with a token: the same upsert, in the run that the token names', async () => {
          const filter = {
            brand_id: BRAND,
            integration_id: PROGRAM,
            country: 'Vietnam',
          };
          const before = await sent(() =>
            inAbortedRun((session) =>
              routes
                .findOneAndUpdate(
                  filter,
                  {
                    $set: { priority: 2, enabled: false },
                    $setOnInsert: { ...filter },
                  },
                  { upsert: true, returnDocument: 'after', session },
                )
                .exec(),
            ),
          );
          const after = await sent(() =>
            transactions().run((tx) =>
              port().upsertRoute(
                { brandId: BRAND, programId: PROGRAM, country: 'Vietnam' },
                { priority: 2, enabled: false },
                tx,
              ),
            ),
          );

          expect(withoutTxRows(after)).toEqual(withoutTxRows(before));
          expect(
            after.map((row) =>
              'collection' in row
                ? `${row.op} ${row.collection} ${row.transaction}`
                : row.op,
            ),
          ).toEqual(['findAndModify brand_routes starts', 'commitTransaction']);
        });

        it('setRoutePriorityMode: the findByIdAndUpdate on brands, outside any transaction without a token and in the run with one', async () => {
          await connection.collection('brands').insertOne({
            _id: BRAND,
            brand_name: 'Wire',
            brand_slug: 'wire',
            route_mode: 'legacy',
          });

          const plainBefore = await sent(() =>
            brands
              .findByIdAndUpdate(
                BRAND,
                { $set: { route_mode: 'route-priority' } },
                { returnDocument: 'after' },
              )
              .exec(),
          );
          const plainAfter = await sent(() =>
            port().setRoutePriorityMode(BRAND, null),
          );
          expect(plainAfter).toEqual(plainBefore);
          expect(
            plainAfter.map((row) =>
              'collection' in row
                ? `${row.op} ${row.collection} ${row.transaction}`
                : row.op,
            ),
          ).toEqual(['findAndModify brands none']);

          const runBefore = await sent(() =>
            inAbortedRun((session) =>
              brands
                .findByIdAndUpdate(
                  BRAND,
                  { $set: { route_mode: 'route-priority' } },
                  { returnDocument: 'after', session },
                )
                .exec(),
            ),
          );
          const runAfter = await sent(() =>
            transactions().run((tx) => port().setRoutePriorityMode(BRAND, tx)),
          );
          expect(withoutTxRows(runAfter)).toEqual(withoutTxRows(runBefore));
          expect(
            runAfter.map((row) =>
              'collection' in row
                ? `${row.op} ${row.collection} ${row.transaction}`
                : row.op,
            ),
          ).toEqual(['findAndModify brands starts', 'commitTransaction']);
        });

        /**
         * #6464 Part 9: `before(session)` is the model call the service sent
         * and `after(tx)` the adapter call; each goes out the same, outside
         * any transaction without a session or token and in the run with
         * one, as the one command `op` on `collection`. `between` runs
         * after the plain model call, outside the log (a reset, so both
         * plain calls start from the same rows).
         */
        const pinBothWays = async (
          op: string,
          collection: string,
          before: (session?: mongoose.ClientSession) => Promise<unknown>,
          after: (tx: TransactionToken | null) => Promise<unknown>,
          between: () => Promise<unknown> = async () => undefined,
        ) => {
          const shape = (rows: LoggedCommand[]) =>
            rows.map((row) =>
              'collection' in row
                ? `${row.op} ${row.collection} ${row.transaction}`
                : row.op,
            );
          const plainBefore = await sent(() => before());
          await between();
          const plainAfter = await sent(() => after(null));
          expect(plainAfter).toEqual(plainBefore);
          expect(shape(plainAfter)).toEqual([`${op} ${collection} none`]);

          const runBefore = await sent(() =>
            inAbortedRun((session) => before(session)),
          );
          const runAfter = await sent(() =>
            transactions().run((tx) => after(tx)),
          );
          expect(withoutTxRows(runAfter)).toEqual(withoutTxRows(runBefore));
          expect(shape(runAfter)).toEqual([
            `${op} ${collection} starts`,
            'commitTransaction',
          ]);
        };

        it("findRouteModeOfBrand: the lean findById on brands with route_mode only, chained to the run's session when given one", async () => {
          await connection.collection('brands').insertOne({
            _id: BRAND,
            brand_name: 'Wire',
            brand_slug: 'wire',
            route_mode: 'legacy',
          });

          await pinBothWays(
            'find',
            'brands',
            (session) => {
              let query = brands.findById(BRAND).select('route_mode');
              if (session) query = query.session(session);
              return query.lean();
            },
            (tx) => port().findRouteModeOfBrand(BRAND, tx),
          );
        });

        it('listLiveProgramCountries: the lean find on offers by brand and the live filter, with _id and countries only', async () => {
          await connection.collection('offers').insertOne({
            _id: PROGRAM,
            brand_id: BRAND,
            offer_name: 'Wire',
            countries: 'Thailand',
            disabled: false,
          });

          await pinBothWays(
            'find',
            'offers',
            (session) => {
              let query = offers
                .find({
                  brand_id: BRAND,
                  disabled: false,
                  status: { $nin: ['pending_review', 'rejected'] },
                  partner_availability: { $ne: 'unavailable' },
                })
                .select('_id countries');
              if (session) query = query.session(session);
              return query.lean();
            },
            (tx) => port().listLiveProgramCountries(BRAND, tx),
          );
        });

        it('addRouteIfMissing: the $setOnInsert upsert findOneAndUpdate on brand_routes', async () => {
          const filter = {
            brand_id: BRAND,
            integration_id: PROGRAM,
            country: 'Thailand',
          };

          await pinBothWays(
            'findAndModify',
            'brand_routes',
            async (session) => {
              await routes
                .findOneAndUpdate(
                  filter,
                  {
                    $setOnInsert: {
                      ...filter,
                      priority: 1000,
                      enabled: true,
                    },
                  },
                  {
                    upsert: true,
                    returnDocument: 'after',
                    ...(session ? { session } : {}),
                  },
                )
                .exec();
            },
            (tx) =>
              port().addRouteIfMissing(
                { brandId: BRAND, programId: PROGRAM, country: 'Thailand' },
                { priority: 1000, enabled: true },
                tx,
              ),
            // Both plain calls start from no route, so each one inserts.
            reset,
          );
        });

        it('listEnabledRouteCountries: the lean find on brand_routes by brand, integration and enabled, with country only', async () => {
          await connection.collection('brand_routes').insertOne({
            brand_id: BRAND,
            integration_id: PROGRAM,
            country: 'Thailand',
            priority: 1,
            enabled: true,
          });

          await pinBothWays(
            'find',
            'brand_routes',
            (session) => {
              let query = routes
                .find({
                  brand_id: BRAND,
                  integration_id: PROGRAM,
                  enabled: true,
                })
                .select('country');
              if (session) query = query.session(session);
              return query.lean();
            },
            (tx) => port().listEnabledRouteCountries(BRAND, PROGRAM, tx),
          );
        });

        it('mirrorProgramCountries: the findOneAndUpdate on offers by _id and brand_id, setting countries and countries_iso', async () => {
          await connection.collection('offers').insertOne({
            _id: PROGRAM,
            brand_id: BRAND,
            offer_name: 'Wire',
            countries: 'Thailand',
          });
          const set = {
            countries: 'Thailand, Malaysia',
            countries_iso: ['TH', 'MY'],
          };

          await pinBothWays(
            'findAndModify',
            'offers',
            (session) =>
              Promise.resolve(
                offers.findOneAndUpdate(
                  { _id: PROGRAM, brand_id: BRAND },
                  { $set: set },
                  { returnDocument: 'after', ...(session ? { session } : {}) },
                ),
              ),
            (tx) => port().mirrorProgramCountries(BRAND, PROGRAM, set, tx),
          );
        });

        // #6464 Part 10: the attach's calls, each as `attachIntegrationInSession`
        // (and the Involve helpers of `involve-duplicate.ts`) sent it.
        const CANDIDATE = new Types.ObjectId('646408c0ffee0000000000ac');
        const DUPLICATE = new Types.ObjectId('646408c0ffee0000000000ad');
        const CAMPAIGN_ID = 640811;
        const candidateRow = () => ({
          _id: CANDIDATE,
          offer_id: CAMPAIGN_ID,
          merchant_id: CAMPAIGN_ID,
          offer_name: 'Wire candidate',
          source: 'involve',
          sync_mode: 'managed',
          status: 'pending_review',
          disabled: true,
          updatedAt: FROZEN,
        });
        const duplicateRow = () => ({
          _id: DUPLICATE,
          offer_id: CAMPAIGN_ID,
          merchant_id: CAMPAIGN_ID,
          offer_name: 'Wire duplicate',
        });
        const shapeOf = (rows: LoggedCommand[]) =>
          rows.map((row) =>
            'collection' in row
              ? `${row.op} ${row.collection} ${row.transaction}`
              : row.op,
          );

        it('findLiveBrand: the lean findOne on brands by _id and disabled false, chained to the run when given one', async () => {
          await connection.collection('brands').insertOne({
            _id: BRAND,
            brand_name: 'Wire',
            brand_slug: 'wire',
            disabled: false,
          });

          await pinBothWays(
            'find',
            'brands',
            (session) => {
              let brandQuery = brands.findOne({ _id: BRAND, disabled: false });
              if (session) brandQuery = brandQuery.session(session);
              return brandQuery.lean();
            },
            (tx) => port().findLiveBrand(BRAND, tx),
          );
        });

        it('createProgram: the create of one offer, with the session in its options only in a run', async () => {
          const program = () => ({
            _id: PROGRAM,
            offer_id: 640812,
            merchant_id: 640812,
            offer_name: 'Wire - manual',
            source: 'manual',
            sync_mode: 'manual',
            status: 'pending_review',
            disabled: true,
            countries: 'Thailand',
            countries_iso: ['TH'],
            commissions: [],
            brand_id: BRAND,
          });

          const plainBefore = await sent(() =>
            offers.create([program() as never], {}),
          );
          await reset();
          const plainAfter = await sent(() =>
            port().createProgram(program() as never, null),
          );
          expect(plainAfter).toEqual(plainBefore);
          expect(shapeOf(plainAfter)).toEqual(['insert offers none']);

          await reset();
          const runBefore = await sent(() =>
            inAbortedRun((session) =>
              offers.create([program() as never], { session }),
            ),
          );
          const runAfter = await sent(() =>
            transactions().run((tx) =>
              port().createProgram(program() as never, tx),
            ),
          );
          expect(withoutTxRows(runAfter)).toEqual(withoutTxRows(runBefore));
          expect(shapeOf(runAfter)).toEqual([
            'insert offers starts',
            'commitTransaction',
          ]);
        });

        it('findProgramOfSource: the lean findOne on offers by _id and source, chained to the run when given one', async () => {
          await connection.collection('offers').insertOne(candidateRow());

          await pinBothWays(
            'find',
            'offers',
            (session) => {
              let candidateQuery = offers.findOne({
                _id: CANDIDATE,
                source: 'involve',
              });
              if (session) candidateQuery = candidateQuery.session(session);
              return candidateQuery.lean();
            },
            (tx) => port().findProgramOfSource(CANDIDATE, 'involve', tx),
          );
        });

        it("claimProgram: the findOneAndUpdate on offers with the claimable filter, run validators, and the session only in a run, with and without the cashback answer's guard", async () => {
          const set = {
            brand_id: BRAND,
            sync_mode: 'managed',
            status: 'approved',
            disabled: false,
            countries: 'Thailand',
            countries_iso: ['TH'],
          };
          const reseed = async () => {
            await reset();
            await connection.collection('offers').insertOne(candidateRow());
          };
          for (const onlyWithoutCashbackAnswer of [false, true]) {
            await reseed();
            await pinBothWays(
              'findAndModify',
              'offers',
              (session) =>
                Promise.resolve(
                  offers.findOneAndUpdate(
                    {
                      _id: CANDIDATE,
                      source: 'involve',
                      sync_mode: { $ne: 'manual' },
                      partner_availability: { $ne: 'unavailable' },
                      $or: [
                        { brand_id: { $exists: false } },
                        { brand_id: null },
                        { brand_id: BRAND },
                      ],
                      ...(onlyWithoutCashbackAnswer
                        ? { cashback_allowed: null }
                        : {}),
                    },
                    { $set: set },
                    {
                      returnDocument: 'after',
                      runValidators: true,
                      ...(session ? { session } : {}),
                    },
                  ),
                ),
              (tx) =>
                port().claimProgram(
                  {
                    programId: CANDIDATE,
                    source: 'involve',
                    brandId: BRAND,
                    onlyWithoutCashbackAnswer,
                  },
                  set,
                  tx,
                ),
              reseed,
            );
          }
        });

        it('restoreClaimedProgram: the updateOne on offers by _id, brand, approved, enabled and updatedAt, with $set and $unset and no options, outside any transaction', async () => {
          await connection.collection('offers').insertOne({
            ...candidateRow(),
            brand_id: BRAND,
            status: 'approved',
            disabled: false,
          });
          const set = { status: 'pending_review', disabled: true };

          const before = await sent(() =>
            Promise.resolve(
              offers.updateOne(
                {
                  _id: CANDIDATE,
                  brand_id: BRAND,
                  status: 'approved',
                  disabled: false,
                  updatedAt: FROZEN,
                },
                { $set: set, $unset: { brand_id: 1 } },
              ),
            ),
          );
          const after = await sent(() =>
            port().restoreClaimedProgram(CANDIDATE, BRAND, FROZEN, {
              set,
              unset: ['brand_id'],
            }),
          );
          expect(after).toEqual(before);
          expect(shapeOf(after)).toEqual(['update offers none']);

          // With nothing to remove, no $unset goes out (and no $set with nothing to set).
          const setOnlyBefore = await sent(() =>
            Promise.resolve(
              offers.updateOne(
                {
                  _id: CANDIDATE,
                  brand_id: BRAND,
                  status: 'approved',
                  disabled: false,
                  updatedAt: FROZEN,
                },
                { $set: set },
              ),
            ),
          );
          const setOnlyAfter = await sent(() =>
            port().restoreClaimedProgram(CANDIDATE, BRAND, FROZEN, {
              set,
              unset: [],
            }),
          );
          expect(setOnlyAfter).toEqual(setOnlyBefore);
          const unsetOnlyBefore = await sent(() =>
            Promise.resolve(
              offers.updateOne(
                {
                  _id: CANDIDATE,
                  brand_id: BRAND,
                  status: 'approved',
                  disabled: false,
                  updatedAt: FROZEN,
                },
                { $unset: { brand_id: 1 } },
              ),
            ),
          );
          const unsetOnlyAfter = await sent(() =>
            port().restoreClaimedProgram(CANDIDATE, BRAND, FROZEN, {
              set: {},
              unset: ['brand_id'],
            }),
          );
          expect(unsetOnlyAfter).toEqual(unsetOnlyBefore);
        });

        it('programsSplitFromInvolveDuplicate: the lean find on offers by the Involve duplicate filter, with offer_id and brand_id only, outside any transaction', async () => {
          await connection
            .collection('offers')
            .insertMany([candidateRow(), duplicateRow()]);

          const before = await sent(() =>
            offers
              .find(involveDuplicateFilter([candidateRow()]) as never)
              .select('offer_id brand_id')
              .lean()
              .exec(),
          );
          const after = await sent(() =>
            port().programsSplitFromInvolveDuplicate([candidateRow()], BRAND),
          );
          expect(after).toEqual(before);
          expect(shapeOf(after)).toEqual(['find offers none']);
        });

        it('holdInvolveDuplicates: the lean find of the duplicates with _id only, chained to the session or to null, then an updateOne of each by its id and brand, with the session only in a run', async () => {
          const reseed = async () => {
            await reset();
            await connection
              .collection('offers')
              .insertMany([candidateRow(), duplicateRow()]);
          };
          const legacyHold = async (session?: mongoose.ClientSession) => {
            const duplicates = (await offers
              .find(involveDuplicateFilter([candidateRow()]) as never)
              .select('_id')
              .session(session ?? null)
              .lean()
              .exec()) as unknown as Array<{ _id: Types.ObjectId }>;
            for (const duplicate of duplicates) {
              const res = await offers.updateOne(
                { _id: duplicate._id, brand_id: { $in: [null, BRAND] } },
                { $set: { updatedAt: new Date() } },
                session ? { session } : undefined,
              );
              if (res.matchedCount !== 1) return false;
            }
            return true;
          };

          await reseed();
          const plainBefore = await sent(() => legacyHold());
          await reseed();
          const plainAfter = await sent(() =>
            port().holdInvolveDuplicates([candidateRow()], BRAND, null),
          );
          expect(plainAfter).toEqual(plainBefore);
          expect(shapeOf(plainAfter)).toEqual([
            'find offers none',
            'update offers none',
          ]);

          await reseed();
          const runBefore = await sent(() =>
            inAbortedRun((session) => legacyHold(session)),
          );
          const runAfter = await sent(() =>
            transactions().run((tx) =>
              port().holdInvolveDuplicates([candidateRow()], BRAND, tx),
            ),
          );
          expect(withoutTxRows(runAfter)).toEqual(withoutTxRows(runBefore));
          expect(shapeOf(runAfter)).toEqual([
            'find offers starts',
            'update offers in',
            'commitTransaction',
          ]);
        });

        // #6464 Part 11: the Attach helpers' reads.
        const helperRow = () => ({
          _id: PROGRAM,
          brand_id: BRAND,
          offer_id: 640921,
          merchant_id: 640921,
          offer_name: 'Wire helper',
          source: 'impact',
          status: 'pending_review',
          disabled: true,
          commission_store: 3,
          tracking_link: 'https://example.sjv.io/c/111/222/640921',
        });

        it('findProgramGoLiveState: the lean findOne on offers by _id and brand_id, with the go-live fields only, outside any transaction', async () => {
          await connection.collection('offers').insertOne(helperRow());

          const before = await sent(() =>
            offers
              .findOne({ _id: PROGRAM, brand_id: BRAND })
              .select(
                'status disabled cashback_allowed commission_store product_type partner_availability source tracking_link',
              )
              .lean(),
          );
          const after = await sent(() =>
            port().findProgramGoLiveState(BRAND, PROGRAM),
          );

          expect(after).toEqual(before);
          expect(shapeOf(after)).toEqual(['find offers none']);
        });

        it('findProgramMemberRates: the lean findOne on offers by _id, brand_id and the source when given, with the member-rate fields only, outside any transaction', async () => {
          await connection.collection('offers').insertOne(helperRow());
          const select =
            'source offer_id commission_store commissions product_type upsize_special_commission upsize_product_types';

          const beforePatch = await sent(() =>
            offers
              .findOne({ _id: PROGRAM, brand_id: BRAND })
              .select(select)
              .lean(),
          );
          const afterPatch = await sent(() =>
            port().findProgramMemberRates({
              programId: PROGRAM,
              brandId: BRAND,
            }),
          );
          expect(afterPatch).toEqual(beforePatch);
          expect(shapeOf(afterPatch)).toEqual(['find offers none']);

          const beforeBulk = await sent(() =>
            offers
              .findOne({ _id: PROGRAM, brand_id: BRAND, source: 'impact' })
              .select(select)
              .lean(),
          );
          const afterBulk = await sent(() =>
            port().findProgramMemberRates({
              programId: PROGRAM,
              brandId: BRAND,
              source: 'impact',
            }),
          );
          expect(afterBulk).toEqual(beforeBulk);
          expect(shapeOf(afterBulk)).toEqual(['find offers none']);
        });

        it('findImpactProgramForLink: the hydrated findOne on offers by brand, impact and the link, provider id or offer id, chained to the run when given one, answered as its toObject()', async () => {
          await connection.collection('offers').insertOne(helperRow());
          const trackingLink = 'https://example.sjv.io/c/111/222/640921';
          const filter = {
            brand_id: BRAND,
            source: 'impact' as const,
            $or: [
              { tracking_link: trackingLink },
              { provider_external_id: '640921' },
              { offer_id: 640921 },
            ],
          };

          await pinBothWays(
            'find',
            'offers',
            async (session) => {
              let existingQuery = offers.findOne(filter);
              if (session) existingQuery = existingQuery.session(session);
              return existingQuery;
            },
            (tx) =>
              port().findImpactProgramForLink(
                BRAND,
                { trackingLink, campaignId: 640921 },
                tx,
              ),
          );

          const hydrated = await offers.findOne(filter);
          await expect(
            port().findImpactProgramForLink(
              BRAND,
              { trackingLink, campaignId: 640921 },
              null,
            ),
          ).resolves.toStrictEqual(hydrated!.toObject());
        });

        it('listLiveBrandsNamed: the lean find on brands by disabled false and the names, with the match fields only, outside any transaction', async () => {
          await connection.collection('brands').insertOne({
            _id: BRAND,
            brand_name: 'Wire',
            brand_slug: 'wire',
            default_country: 'TH',
            shop_slug: 'wire-shop',
            disabled: false,
          });
          const names = ['Wire', 'Wire Two'];

          const before = await sent(() =>
            brands
              .find({ disabled: false, brand_name: { $in: names } })
              .select('_id brand_name default_country shop_slug shop_visible')
              .lean(),
          );
          const after = await sent(() => port().listLiveBrandsNamed(names));

          expect(after).toEqual(before);
          expect(shapeOf(after)).toEqual(['find brands none']);
        });

        it('listImpactProgramsOfBrands: the lean find on offers by the brand ids and impact, with the bulk fields only, outside any transaction', async () => {
          await connection.collection('offers').insertOne(helperRow());
          const brandIds = [BRAND, PROGRAM];

          const before = await sent(() =>
            offers
              .find({ brand_id: { $in: brandIds }, source: 'impact' })
              .select(
                '_id brand_id tracking_link provider_external_id offer_id fee_mode',
              )
              .lean(),
          );
          const after = await sent(() =>
            port().listImpactProgramsOfBrands(brandIds),
          );

          expect(after).toEqual(before);
          expect(shapeOf(after)).toEqual(['find offers none']);
        });

        it('findBrandDefaultCountry: the lean findById on brands with default_country only, outside any transaction', async () => {
          await connection.collection('brands').insertOne({
            _id: BRAND,
            brand_name: 'Wire',
            brand_slug: 'wire',
            default_country: 'VN',
            disabled: true,
          });

          const before = await sent(() =>
            brands.findById(BRAND).select('default_country').lean(),
          );
          const after = await sent(() => port().findBrandDefaultCountry(BRAND));

          expect(after).toEqual(before);
          expect(shapeOf(after)).toEqual(['find brands none']);
        });

        it('isShopSlugHeldByAnother: the lean findOne on brands by shop_slug and _id not that brand, with _id only, outside any transaction', async () => {
          await connection.collection('brands').insertOne({
            _id: PROGRAM,
            brand_name: 'Holder',
            brand_slug: 'holder',
            shop_slug: 'wire-shop',
            disabled: true,
          });

          const before = await sent(() =>
            brands
              .findOne({ shop_slug: 'wire-shop', _id: { $ne: BRAND } })
              .select('_id')
              .lean(),
          );
          const after = await sent(() =>
            port().isShopSlugHeldByAnother('wire-shop', BRAND),
          );

          expect(after).toEqual(before);
          expect(shapeOf(after)).toEqual(['find brands none']);
          await expect(
            port().isShopSlugHeldByAnother('wire-shop', BRAND),
          ).resolves.toBe(true);
        });

        it('setImpactProgramRates: the lean findOneAndUpdate on offers by _id, brand_id, impact and the fee mode when given, returning the row before the write, with run validators, outside any transaction', async () => {
          const set = {
            commissions: [{ Commission: '9%', type: 'percent' }],
            commission_store: 6.3,
          };
          const filter = {
            _id: PROGRAM,
            brand_id: BRAND,
            source: 'impact' as const,
          };
          const cases = [
            { feeMode: undefined, wire: filter, stored: 'auto' },
            {
              feeMode: 'not-manual' as const,
              wire: { ...filter, fee_mode: { $ne: 'manual' } },
              stored: 'auto',
            },
            {
              feeMode: 'manual' as const,
              wire: { ...filter, fee_mode: 'manual' },
              stored: 'manual',
            },
          ];
          const reseed = async (feeMode: string) => {
            await reset();
            await connection
              .collection('offers')
              .insertOne({ ...helperRow(), fee_mode: feeMode });
          };
          for (const each of cases) {
            await reseed(each.stored);
            let wroteBefore: unknown;
            const before = await sent(async () => {
              wroteBefore = await offers
                .findOneAndUpdate(
                  each.wire as never,
                  { $set: set },
                  { returnDocument: 'before', runValidators: true },
                )
                .lean();
            });
            const storedBefore = await connection
              .collection('offers')
              .findOne({ _id: PROGRAM });
            await reseed(each.stored);
            let wroteAfter: unknown;
            const after = await sent(async () => {
              wroteAfter = await port().setImpactProgramRates(
                {
                  programId: PROGRAM,
                  brandId: BRAND,
                  ...(each.feeMode === undefined
                    ? {}
                    : { feeMode: each.feeMode }),
                },
                set,
              );
            });

            expect(after).toEqual(before);
            expect(shapeOf(after)).toEqual(['findAndModify offers none']);
            expect(wroteAfter).toStrictEqual(wroteBefore);
            expect(wroteAfter).toMatchObject({ commission_store: 3 });
            expect(
              await connection.collection('offers').findOne({ _id: PROGRAM }),
            ).toStrictEqual(storedBefore);
          }
        });

        // #6464 Part 13: the integration save's reads and its write.
        it('findWholeBrand: the lean findById on brands with no select, outside any transaction', async () => {
          await connection.collection('brands').insertOne({
            _id: BRAND,
            brand_name: 'Wire',
            brand_slug: 'wire',
            disabled: true,
          });

          let readBefore: unknown;
          const before = await sent(async () => {
            readBefore = await brands.findById(BRAND).lean();
          });
          let readAfter: unknown;
          const after = await sent(async () => {
            readAfter = await port().findWholeBrand(BRAND);
          });

          expect(after).toEqual(before);
          expect(shapeOf(after)).toEqual(['find brands none']);
          expect(readAfter).toStrictEqual(readBefore);
        });

        it('findProgramSource: the lean findOne on offers by _id and brand_id, with source only, outside any transaction', async () => {
          await connection
            .collection('offers')
            .insertOne({ ...helperRow(), source: 'accesstrade' });

          const before = await sent(() =>
            offers
              .findOne({ _id: PROGRAM, brand_id: BRAND })
              .select('source')
              .lean(),
          );
          const after = await sent(() =>
            port().findProgramSource(BRAND, PROGRAM),
          );

          expect(after).toEqual(before);
          expect(shapeOf(after)).toEqual(['find offers none']);
        });

        it('findProgramTerms: the lean findOne on offers by _id and brand_id, with the terms fields only, outside any transaction', async () => {
          await connection.collection('offers').insertOne({
            ...helperRow(),
            max_cap: '5',
            currency: 'THB',
          });

          let readBefore: unknown;
          const before = await sent(async () => {
            readBefore = await offers
              .findOne({ _id: PROGRAM, brand_id: BRAND })
              .select(
                'source offer_id max_cap commission_store currency cap_currency upsize_max_cap',
              )
              .lean();
          });
          let readAfter: unknown;
          const after = await sent(async () => {
            readAfter = await port().findProgramTerms(BRAND, PROGRAM);
          });

          expect(after).toEqual(before);
          expect(shapeOf(after)).toEqual(['find offers none']);
          expect(readAfter).toStrictEqual(readBefore);
        });

        it('setProgramOfBrand: the hydrated findOneAndUpdate on offers by _id and brand_id, returning the row after the write, with run validators, outside any transaction, answered as its toObject()', async () => {
          const set = { commission_store: 6.3, max_cap: 250, disabled: false };
          const reseed = async () => {
            await reset();
            await connection.collection('offers').insertOne(helperRow());
          };

          await reseed();
          let wroteBefore: unknown;
          const before = await sent(async () => {
            const updated = await offers.findOneAndUpdate(
              { _id: PROGRAM, brand_id: BRAND },
              { $set: set },
              { returnDocument: 'after', runValidators: true },
            );
            wroteBefore = updated!.toObject();
          });
          const storedBefore = await connection
            .collection('offers')
            .findOne({ _id: PROGRAM });
          await reseed();
          let wroteAfter: unknown;
          const after = await sent(async () => {
            wroteAfter = await port().setProgramOfBrand(BRAND, PROGRAM, set);
          });

          expect(after).toEqual(before);
          expect(shapeOf(after)).toEqual(['findAndModify offers none']);
          expect(wroteAfter).toStrictEqual(wroteBefore);
          expect(
            await connection.collection('offers').findOne({ _id: PROGRAM }),
          ).toStrictEqual(storedBefore);
        });
      });
    });
  },
);
