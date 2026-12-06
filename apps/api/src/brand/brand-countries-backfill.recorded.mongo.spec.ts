import path from 'node:path';

import mongoose, { Types, type Connection } from 'mongoose';

import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import { recordedServiceCalls } from 'src/test-support/recorded-service-call';

import {
  countryRegistryFromRows,
  runBrandCountriesBackfill,
  type BrandCountriesBackfillDeps,
} from './brand-countries-backfill';
import { MongoBrandCountriesAdapter } from './brand-countries.mongo.adapter';
import { Brand, BrandSchema } from './schemas/brand.schema';
import { brandCountryCommands } from './testing/recorded-brand-country-commands';

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const FIRST = new Types.ObjectId('646400000000000000000001');
const WORLDWIDE = new Types.ObjectId('646400000000000000000002');
const SKIPPED = new Types.ObjectId('646400000000000000000003');
const ALREADY_SET = new Types.ObjectId('646400000000000000000004');
const NULL_LIST = new Types.ObjectId('646400000000000000000005');
const RUN = {
  id: 'brand-countries-recording',
  at: new Date('2026-11-15T05:00:00.000Z'),
};

describeLocalMongo(
  'brand countries backfill before its port move (#6464 Part 3)',
  () => {
    let connection: Connection;
    let deps: BrandCountriesBackfillDeps;
    const conn = () => connection;
    const brands = () => connection.collection('brands');
    const offers = () => connection.collection('offers');
    const activity = () => connection.collection('admin_activity_events');
    const commands = brandCountryCommands(conn);
    const replay = recordedServiceCalls(
      path.join(__dirname, '../test-support/recorded/brand-countries-backfill'),
      {
        effects: {
          commands,
          brands: changedRowsIn(conn, 'brands'),
          offers: changedRowsIn(conn, 'offers'),
          activity: changedRowsIn(conn, 'admin_activity_events', {
            omitInsertedId: true,
          }),
        },
      },
    );

    beforeAll(async () => {
      const database = `recorded_brand_backfill_${process.pid}_${Date.now()}`;
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      const brandModel = connection.model(Brand.name, BrandSchema);
      const offerModel = connection.model(Offer.name, OfferSchema);
      await brandModel.createCollection();
      await brandModel.createIndexes();
      await offerModel.createCollection();
      await offerModel.createIndexes();
      await connection.createCollection('admin_activity_events');
      deps = {
        // The same two models, behind the port since #6464 Part 3 PR B.
        port: new MongoBrandCountriesAdapter(
          brandModel as never,
          offerModel as never,
        ),
        activity: activity(),
        // The script opens a session and runs the work once per candidate.
        runInTransaction: async (work) => {
          const session = await connection.startSession();
          try {
            await session.withTransaction(() => work(session));
          } finally {
            await session.endSession();
          }
        },
        registry: countryRegistryFromRows([
          { iso2: 'TH' },
          { iso2: 'VN' },
          { iso2: 'MY' },
        ]),
        run: RUN,
      } as BrandCountriesBackfillDeps;
      jest.spyOn(mongoose, 'now').mockReturnValue(RUN.at);
    });

    beforeEach(async () => {
      await brands().deleteMany({});
      await offers().deleteMany({});
      await activity().deleteMany({});
      // Insertion order differs from the page order. The existing list is
      // empty (worldwide), which still fences this brand out of the scan.
      await brands().insertMany([
        {
          _id: ALREADY_SET,
          brand_name: 'Already set',
          brand_slug: 'already-set',
          countries: [],
        },
        {
          _id: NULL_LIST,
          brand_name: 'Null list',
          default_country: 'TH',
          countries: null,
        },
        {
          _id: SKIPPED,
          brand_name: 'Unknown code',
          brand_slug: 'unknown',
          default_country: 'ZZ',
        },
        {
          _id: WORLDWIDE,
          brand_name: 'Worldwide program',
          brand_slug: 'worldwide',
        },
        {
          _id: FIRST,
          brand_name: 'Scoped',
          brand_slug: 'scoped',
          default_country: 'TH',
        },
      ]);
      await offers().insertMany([
        { offer_id: 1, brand_id: ALREADY_SET, is_global: true },
        {
          offer_id: 2,
          brand_id: FIRST,
          countries_iso: ['VN', 'MY', 'TH', 'ZZ'],
        },
        { offer_id: 3, brand_id: WORLDWIDE, countries: 'GLOBAL' },
      ]);
    });

    afterEach(async () => {
      await commands.end();
    });

    afterAll(async () => {
      jest.restoreAllMocks();
      try {
        await connection?.dropDatabase();
      } finally {
        await connection?.close();
      }
      expect(replay.unreplayed()).toEqual([]);
    });

    const options = { apply: true, pageSize: 2 };

    it('01-dry-run-pages-without-writing', async () => {
      const dryRun = { ...options, apply: false };
      await replay('01-dry-run-pages-without-writing', dryRun, () =>
        runBrandCountriesBackfill(deps, dryRun),
      );
    });

    it('02-apply-writes-one-event-per-changed-brand', async () => {
      await replay('02-apply-writes-one-event-per-changed-brand', options, () =>
        runBrandCountriesBackfill(deps, options),
      );
    });

    it('03-rerun-leaves-existing-lists-alone', async () => {
      await runBrandCountriesBackfill(deps, options);
      await replay('03-rerun-leaves-existing-lists-alone', options, () =>
        runBrandCountriesBackfill(deps, options),
      );
    });

    it('04-rival-list-wins-and-its-losing-event-rolls-back', async () => {
      const runInTransaction = jest
        .fn(deps.runInTransaction)
        .mockImplementationOnce(async (work) => {
          // The page already holds FIRST with no countries. An admin writes
          // their list just before the backfill opens its first transaction.
          await brands().updateOne(
            { _id: FIRST, countries: { $exists: false } },
            { $set: { countries: ['VN'] } },
          );
          await deps.runInTransaction(work);
        });
      const raced: BrandCountriesBackfillDeps = {
        ...deps,
        runInTransaction,
      };
      await replay(
        '04-rival-list-wins-and-its-losing-event-rolls-back',
        options,
        () => runBrandCountriesBackfill(raced, options),
      );
    });

    it('05-failure-after-write-rolls-back-only-its-own-brand', async () => {
      const fault = new Error('recorded failure after the second brand write');
      let writes = 0;
      const broken: BrandCountriesBackfillDeps = {
        ...deps,
        runInTransaction: (work) =>
          deps.runInTransaction(async (session) => {
            await work(session);
            writes += 1;
            if (writes === 2) throw fault;
          }),
      };
      await replay(
        '05-failure-after-write-rolls-back-only-its-own-brand',
        options,
        async () => {
          await expect(runBrandCountriesBackfill(broken, options)).rejects.toBe(
            fault,
          );
          return { error: fault.message };
        },
      );
    });
  },
);
