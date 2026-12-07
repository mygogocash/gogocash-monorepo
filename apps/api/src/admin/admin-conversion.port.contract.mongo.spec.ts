import mongoose, { type Connection, type Model } from 'mongoose';

import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  createFailingView,
  createSlowView,
} from 'src/test-support/mongo-port-contract';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';

import { MongoAdminConversionAdapter } from './admin-conversion.mongo.adapter';
import {
  describeAdminConversionPortContract,
  type AdminConversionStore,
} from './admin-conversion.port.contract';
import {
  mainConversionExportPipeline,
  mainConversionPagePipeline,
  mainCountPipeline,
} from './testing/admin-conversion-main-pipelines';

/**
 * #6405 Parts 32b and 32c: the admin conversion port (the list and export
 * reads, and the single-record reads) on a REAL MongoDB replica set. Skipped unless QA_LOCAL_MONGO_URI is a loopback
 * URI (`npm run test:mongo`).
 *
 * The connection sets `autoIndex: false` and `autoCreate: false`, as the API
 * does; the three collections are made here with their schemas' own indexes,
 * so a seed the unique indexes refuse fails here too. The broken port runs
 * on a second database of the same client, in which each collection is a
 * view that fails every read; the slow port on a third, whose conversions
 * are a view that takes a second of server time per row (six rows).
 *
 * After the contract: the collection names, and each command as it goes on
 * the wire, compared with the command main's own call sends on the same
 * model (the filter, pipeline and every option besides what the driver adds,
 * in key order), once with the payout stages' environment switches set.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;
const { EJSON } = mongoose.mongo.BSON;

/** What the server answers a read of a failing view (its `$divide` by zero). */
const FAILING_VIEW_ERROR = { code: 2, codeName: 'BadValue' };

/** What the driver adds to every command; not an option the adapter sent. */
const DRIVER_METADATA = new Set([
  'lsid',
  '$clusterTime',
  '$db',
  '$readPreference',
  'readConcern',
]);

type Models = {
  conversions: Model<Conversion>;
  offers: Model<Offer>;
  users: Model<User>;
};

function modelsOn(connection: Connection): Models {
  return {
    conversions: connection.model<Conversion>(
      Conversion.name,
      ConversionSchema,
    ),
    offers: connection.model<Offer>(Offer.name, OfferSchema),
    users: connection.model<User>(User.name, UserSchema),
  };
}

const adapterOn = (models: Models) =>
  new MongoAdminConversionAdapter(
    models.conversions,
    models.users,
    models.offers,
  );

/** A captured command as the wire carries it: its name and target, its body, and every other option. */
const wireOf = (command: Record<string, unknown>) => {
  const name = Object.keys(command)[0];
  const body = name === 'find' ? 'filter' : 'pipeline';
  return {
    command: `${name} ${String(command[name])}`,
    options: Object.fromEntries(
      Object.entries(command).filter(
        ([key]) => key !== name && key !== body && !DRIVER_METADATA.has(key),
      ),
    ),
    query: EJSON.stringify(command[body], { relaxed: false }),
  };
};

describeLocalMongo(
  'MongoAdminConversionAdapter on a real MongoDB (#6405 Parts 32b and 32c)',
  () => {
    jest.setTimeout(60_000);
    // A database name holds at most 63 characters; `_broken` is added below.
    const database = `adm_conv_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let brokenConnection: Connection;
    let slowConnection: Connection;
    let models: Models;
    let brokenModels: Models;
    let slowModels: Models;
    const commands: Array<Record<string, unknown>> = [];

    const collectionOf = (kind: AdminConversionStore) =>
      connection.collection(models[kind].collection.collectionName);

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      connection.getClient().on('commandStarted', (event) => {
        if (event.databaseName !== database) return;
        if (event.commandName !== 'find' && event.commandName !== 'aggregate')
          return;
        commands.push(event.command as Record<string, unknown>);
      });
      models = modelsOn(connection);
      for (const model of Object.values(models)) {
        await model.createCollection();
        await model.createIndexes();
      }

      // The other two databases share the working connection's client.
      brokenConnection = connection.useDb(`${database}_broken`, {
        useCache: false,
      });
      brokenModels = modelsOn(brokenConnection);
      await brokenConnection.db!.createCollection('failing_source');
      for (const model of Object.values(brokenModels)) {
        await createFailingView(
          brokenConnection,
          'failing_source',
          model.collection.collectionName,
        );
      }

      slowConnection = connection.useDb(`${database}_slow`, {
        useCache: false,
      });
      slowModels = modelsOn(slowConnection);
      await slowConnection.db!.collection('slow_source').insertMany(
        Array.from({ length: 6 }, (_, n) => ({
          conversion_id: 640_532_100 + n,
        })),
      );
      await createSlowView(
        slowConnection,
        'slow_source',
        slowModels.conversions.collection.collectionName,
        1_000,
      );
    });

    afterAll(async () => {
      // One client serves the three databases: closing the working
      // connection closes it for the other two.
      try {
        await brokenConnection?.dropDatabase().catch(() => undefined);
        await slowConnection?.dropDatabase().catch(() => undefined);
        await connection?.dropDatabase().catch(() => undefined);
      } finally {
        await connection?.close();
      }
    });

    const reset = async () => {
      for (const kind of ['conversions', 'offers', 'users'] as const) {
        await collectionOf(kind).deleteMany({});
      }
    };

    describeAdminConversionPortContract('MongoDB', () => ({
      port: () => adapterOn(models),
      reset,
      store: async (kind, ...rows) => {
        if (rows.length === 0) return;
        await collectionOf(kind).insertMany(
          rows.map((row) => ({ ...row })) as never,
        );
      },
      aggregateOutsidePort: (pipeline) =>
        models.conversions.aggregate(pipeline as never).exec(),
      brokenPort: () => adapterOn(brokenModels),
      expectStoreError: (error) => {
        // The failing view's own server error, as the driver raised it.
        expect(error).toBeInstanceOf(mongoose.mongo.MongoServerError);
        expect(error).toMatchObject(FAILING_VIEW_ERROR);
      },
      slowPort: () => adapterOn(slowModels),
      recordingPort: () => {
        const from = commands.length;
        return {
          port: adapterOn(models),
          maxTimeMSSent: () =>
            commands
              .slice(from)
              .filter((command) => 'aggregate' in command)
              .map((command) => command.maxTimeMS as number | undefined),
        };
      },
    }));

    describe('what only a real store shows', () => {
      beforeEach(reset);

      const FILTER = {
        conversion_status: 'pending',
        market: { $in: ['TH'] },
      };
      const FEE = { system: 20, max_cap: 300 };
      const PAID_ONLY_FROM = new Date('2026-10-01T00:00:00.000Z');
      const QUERY = {
        $or: [
          { 'raw.source': 'admin_manual' },
          { offer_name: 'reward_conversion_quest' },
        ],
      };

      /** The commands `act` sends, as the wire carries them. */
      const wireAfter = async (act: () => Promise<unknown>) => {
        const from = commands.length;
        await act();
        return commands.slice(from).map(wireOf);
      };

      it('reads the collection the admin conversion list always read, and joins the offers by name', () => {
        expect(models.conversions.collection.collectionName).toBe(
          'conversions',
        );
        expect(models.offers.collection.collectionName).toBe('offers');
      });

      it("sends each read on the wire as main's own call sends it: same keys in the same order, with the same options", async () => {
        const port = adapterOn(models);
        const conversions = models.conversions;

        const sent = await wireAfter(async () => {
          await port.conversionPage(FILTER, { skip: 40, limit: 20 }, FEE, null);
          await port.conversionPage(
            FILTER,
            { skip: 0, limit: 20 },
            FEE,
            PAID_ONLY_FROM,
          );
          await port.countConversions(FILTER);
          await port.countConversionsInFrame(FILTER, 5_000);
          await port.conversionExportRows(FILTER, 10_001, FEE);
          await port.findConversionsByIds(FILTER);
          await port.createdConversionPage(QUERY, { skip: 30, limit: 10 });
          await port.countCreatedConversions(QUERY);
          await port.storedInvolveMarket(640_532_001);
        });
        // Main's own calls (`admin.service.ts` at `e91a2fe4fa`), on the same model.
        const main = await wireAfter(async () => {
          await conversions
            .aggregate(mainConversionPagePipeline(FILTER, 40, 20, FEE, null))
            .exec();
          await conversions
            .aggregate(
              mainConversionPagePipeline(FILTER, 0, 20, FEE, PAID_ONLY_FROM),
            )
            .exec();
          await conversions.aggregate(mainCountPipeline(FILTER)).exec();
          await conversions
            .aggregate(mainCountPipeline(FILTER), { maxTimeMS: 5_000 })
            .exec();
          await conversions
            .aggregate(mainConversionExportPipeline(FILTER, 10_001, FEE))
            .exec();
          await conversions
            .find(FILTER)
            .sort({ datetime_conversion: -1 })
            .lean();
          await conversions
            .find(QUERY)
            .select('-raw')
            .sort({ datetime_conversion: -1 })
            .skip(30)
            .limit(10)
            .lean();
          await conversions.countDocuments(QUERY);
          await conversions
            .findOne(
              {
                conversion_id: 640_532_001,
                source: { $in: ['involve', null] },
              } as never,
              { market: 1, _id: 0 },
            )
            .lean()
            .exec();
        });

        expect(sent).toHaveLength(9);
        expect(sent).toStrictEqual(main);
        expect(sent.map((wire) => wire.command)).toEqual([
          'aggregate conversions',
          'aggregate conversions',
          'aggregate conversions',
          'aggregate conversions',
          'aggregate conversions',
          'find conversions',
          'find conversions',
          'aggregate conversions',
          'find conversions',
        ]);
        expect(sent[3].options).toEqual({ cursor: {}, maxTimeMS: 5_000 });
        expect(sent[2].options).toEqual({ cursor: {} });
      });

      it("sends each single-record read on the wire as main's own call sends it: same keys in the same order, with the same options (#6405 Part 32c)", async () => {
        const port = adapterOn(models);
        const member = new mongoose.Types.ObjectId('6405ad000000000000000001');

        const sent = await wireAfter(async () => {
          await port.findConversionByConversionId('640532001');
          await port.findInvolveConversionMember(member);
          await port.findMemberForManualConversion(member.toHexString());
          await port.findInvolveOffer(7_101);
          await port.findLegacyOffer(7_101);
          await port.findConversionByMerchantOrder(51_001, 'ORDER-A7');
        });
        // Main's own calls (`admin.service.ts` at `0e7fedbee0`), on the same models.
        const main = await wireAfter(async () => {
          await models.conversions
            .findOne({ conversion_id: '640532001' } as never)
            .lean()
            .exec();
          await models.users.findById(member);
          await models.users.findById(member.toHexString()).lean();
          await models.offers
            .findOne({ source: 'involve', offer_id: 7_101 })
            .select('offer_name merchant_id currency')
            .lean();
          await models.offers
            .findOne({ source: { $exists: false }, offer_id: 7_101 })
            .select('offer_name merchant_id currency')
            .lean();
          await models.conversions
            .findOne({ merchant_id: 51_001, adv_sub2: 'ORDER-A7' })
            .select('_id conversion_id conversion_status')
            .lean();
        });

        expect(sent).toHaveLength(6);
        expect(sent).toStrictEqual(main);
        expect(sent.map((wire) => wire.command)).toEqual([
          'find conversions',
          'find users',
          'find users',
          'find offers',
          'find offers',
          'find conversions',
        ]);
        // The filters as cast: the conversion id as a number, the member id
        // as an ObjectId in both member reads.
        expect(sent[0].query).toBe(
          '{"conversion_id":{"$numberInt":"640532001"}}',
        );
        expect(sent[1].query).toBe(sent[2].query);
        expect(sent[1].query).toBe(
          '{"_id":{"$oid":"6405ad000000000000000001"}}',
        );
        expect(sent[3].options).toMatchObject({
          projection: { offer_name: 1, merchant_id: 1, currency: 1 },
          limit: 1,
        });
        expect(sent[5].options).toMatchObject({
          projection: { _id: 1, conversion_id: 1, conversion_status: 1 },
          limit: 1,
        });
      });

      it('sends the joined reads on the wire as main sends them while every payout switch is set', async () => {
        const switches: Record<string, string> = {
          MAX_CAP_ENFORCE_FROM: '2026-08-01T00:00:00.000Z',
          UPSIZE_MAX_CAP_ENFORCE_FROM: '2026-09-01T00:00:00.000Z',
          CASHBACK_LOCK_ENABLED: '1',
        };
        const saved = Object.fromEntries(
          Object.keys(switches).map((key) => [key, process.env[key]]),
        );
        Object.assign(process.env, switches);
        try {
          const port = adapterOn(models);
          const sent = await wireAfter(async () => {
            await port.conversionPage(
              FILTER,
              { skip: 0, limit: 20 },
              FEE,
              null,
            );
            await port.conversionExportRows(FILTER, 10_001, FEE);
          });
          const page = mainConversionPagePipeline(FILTER, 0, 20, FEE, null);
          const exported = mainConversionExportPipeline(FILTER, 10_001, FEE);

          expect(sent.map((wire) => wire.query)).toEqual([
            EJSON.stringify(page, { relaxed: false }),
            EJSON.stringify(exported, { relaxed: false }),
          ]);
          expect(sent[0].query).toContain('$locked_cashback');
          // Canonical EJSON writes a date as its milliseconds.
          for (const date of [
            switches.MAX_CAP_ENFORCE_FROM,
            switches.UPSIZE_MAX_CAP_ENFORCE_FROM,
          ]) {
            expect(sent[0].query).toContain(`"${Date.parse(date)}"`);
          }
        } finally {
          for (const [key, value] of Object.entries(saved)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
          }
        }
      });
    });
  },
);
