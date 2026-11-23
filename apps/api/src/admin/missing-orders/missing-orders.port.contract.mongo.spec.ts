import mongoose, { Types, type Connection, type Model } from 'mongoose';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import {
  GOTOTRACK_ACTIVATION_EVENT_COLLECTION,
  GototrackActivationEvent,
  GototrackActivationEventSchema,
} from 'src/gototrack/schemas/gototrack-activation-event.schema';
import { Deeplink, DeeplinkSchema } from 'src/involve/schemas/deeplink.schema';
import {
  MissionOrder,
  MissionOrderSchema,
} from 'src/offer/schemas/missing-order.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import {
  TRACKING_TAP_COLLECTION,
  TRACKING_TAP_MEMBER_OFFER_TIME_INDEX,
  TRACKING_TAP_RESULT_TIME_INDEX,
  TrackingTap,
  TrackingTapSchema,
} from 'src/tracking-tap/schemas/tracking-tap.schema';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';

import { MongoMissingOrdersAdapter } from './missing-orders.mongo.adapter';
import {
  describeMissingOrdersPortContract,
  type MissingOrdersContractHarness,
} from './missing-orders.port.contract';

/**
 * #6402 Parts 33 and 34: the missing-orders port's contract on a real replica
 * set (`npm run test:mongo -w gogocash-api`; skipped without one). The models
 * are the schemas' own, on a connection that neither builds indexes nor
 * creates collections by itself; the claims' unique fences and the tap
 * indexes the two tap reads are hinted to are created from the schema. Rows go
 * in through the driver, as given. The broken store is a view over each
 * collection that fails every read and refuses every write.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'MissingOrdersPort on a real MongoDB (#6402 Parts 33 and 34)',
  () => {
    jest.setTimeout(120_000);
    const database = `missing_orders_port_6402_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let claims: Model<MissionOrder>;
    let offers: Model<Offer>;
    let users: Model<User>;
    let conversions: Model<Conversion>;
    let feeRates: Model<FeeRate>;
    let deeplinks: Model<Deeplink>;
    let activations: Model<GototrackActivationEvent>;
    let taps: Model<TrackingTap>;
    let broken: Model<unknown>[];
    const downCodes = new Set<number>();
    /** The commands the driver sent to the tap collection, in order. */
    const tapCommands: Record<string, unknown>[] = [];

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      connection.getClient().on('commandStarted', (event) => {
        if (event.command.find === TRACKING_TAP_COLLECTION) {
          tapCommands.push(event.command as Record<string, unknown>);
        }
      });
      claims = connection.model(MissionOrder.name, MissionOrderSchema);
      offers = connection.model(Offer.name, OfferSchema);
      users = connection.model(User.name, UserSchema);
      conversions = connection.model(Conversion.name, ConversionSchema);
      feeRates = connection.model(FeeRate.name, FeeRateSchema);
      deeplinks = connection.model(Deeplink.name, DeeplinkSchema);
      activations = connection.model(
        GototrackActivationEvent.name,
        GototrackActivationEventSchema,
      );
      taps = connection.model(TrackingTap.name, TrackingTapSchema);
      const models = [
        claims,
        offers,
        users,
        conversions,
        feeRates,
        deeplinks,
        activations,
        taps,
      ] as Model<unknown>[];
      for (const model of models) await model.createCollection();
      await claims.createIndexes();
      // The schema's own tap indexes, the two the tap reads are hinted to.
      await taps.createIndexes();
      broken = [];
      for (const model of models) {
        const name = `${model.collection.name}_failing`;
        await createFailingView(connection, model.collection.name, name);
        broken.push(
          connection.model(`${model.modelName}Failing`, model.schema, name),
        );
      }
      const [
        brokenClaims,
        brokenOffers,
        brokenUsers,
        ,
        brokenFees,
        brokenDeeplinks,
        brokenActivations,
        brokenTaps,
      ] = broken;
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
      await sample(() => brokenClaims.find().lean().exec());
      await sample(() => brokenClaims.countDocuments({}).exec());
      await sample(async () => brokenClaims.aggregate([{ $match: {} }]));
      await sample(() => brokenUsers.findOne().select('_id').lean().exec());
      await sample(() => brokenFees.findOne().lean().exec());
      await sample(() =>
        brokenOffers.findById(new Types.ObjectId()).select('_id').lean().exec(),
      );
      await sample(() =>
        brokenDeeplinks.find({}).select('source').lean().exec(),
      );
      await sample(() =>
        brokenActivations.find({}).select('offer_id').lean().exec(),
      );
      // The two tap reads as the adapter sends them: time-boxed and hinted.
      await sample(() =>
        brokenTaps
          .find({})
          .select('partner')
          .sort({ occurred_at: -1 })
          .limit(1)
          .maxTimeMS(2000)
          .hint(TRACKING_TAP_MEMBER_OFFER_TIME_INDEX)
          .lean()
          .exec(),
      );
      await sample(() =>
        brokenTaps
          .findOne({})
          .sort({ occurred_at: 1 })
          .select('occurred_at')
          .maxTimeMS(2000)
          .hint(TRACKING_TAP_RESULT_TIME_INDEX)
          .lean()
          .exec(),
      );
      await sample(() =>
        brokenClaims
          .updateOne(
            { status: 'pending' } as never,
            {
              $set: { status: 'approved' },
            } as never,
          )
          .exec(),
      );
      const session = await connection.startSession();
      try {
        await sample(() =>
          session.withTransaction(() =>
            brokenClaims
              .findOneAndUpdate(
                { status: 'pending' },
                { $set: { status: 'under_review' } },
                { returnDocument: 'after', session },
              )
              .lean()
              .exec(),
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

    const harness = (): MissingOrdersContractHarness => ({
      port: () =>
        new MongoMissingOrdersAdapter(
          claims,
          offers,
          users,
          conversions,
          feeRates,
          deeplinks,
          activations,
          taps,
        ),
      transactions: () => new MongoTransactionAdapter(connection),
      reset: async () => {
        for (const model of [
          claims,
          offers,
          users,
          conversions,
          feeRates,
          deeplinks,
          activations,
          taps,
        ] as Model<unknown>[]) {
          await model.collection.deleteMany({});
        }
      },
      insert: async (rows) => {
        const into = async (model: Model<unknown>, list?: object[]) => {
          if (list?.length) {
            await model.collection.insertMany(
              list.map((row) => ({ ...row })) as never[],
            );
          }
        };
        await into(claims as Model<unknown>, rows.claims);
        await into(users as Model<unknown>, rows.members);
        await into(offers as Model<unknown>, rows.offers);
        await into(conversions as Model<unknown>, rows.conversions);
        await into(feeRates as Model<unknown>, rows.feeRates);
        await into(deeplinks as Model<unknown>, rows.deeplinks);
        await into(activations as Model<unknown>, rows.activations);
        await into(taps as Model<unknown>, rows.taps);
      },
      storedClaims: async () =>
        (await claims.collection.find().toArray()) as unknown as Record<
          string,
          unknown
        >[],
      idOf: (hex) => new Types.ObjectId(hex),
      hexOf: (id) => (id as Types.ObjectId).toHexString(),
      brokenPort: () =>
        new MongoMissingOrdersAdapter(
          ...(broken as [
            never,
            never,
            never,
            never,
            never,
            never,
            never,
            never,
          ]),
        ),
      isStoreDownError: (error) => {
        const code = (error as { code?: unknown } | null)?.code;
        return typeof code === 'number' && downCodes.has(code);
      },
    });

    describeMissingOrdersPortContract('MongoDB', harness);

    describe('on MongoDB only', () => {
      it('reads and writes the collections the schemas name', () => {
        expect(
          [
            claims,
            offers,
            users,
            conversions,
            feeRates,
            deeplinks,
            activations,
            taps,
          ].map((model) => model.collection.name),
        ).toEqual([
          'missionorders',
          'offers',
          'users',
          'conversions',
          'feerates',
          'deeplinks',
          GOTOTRACK_ACTIVATION_EVENT_COLLECTION,
          TRACKING_TAP_COLLECTION,
        ]);
      });

      /** The driver may send a sort as a Map. */
      const sortOf = (command: Record<string, unknown>) =>
        command.sort instanceof Map
          ? Object.fromEntries(command.sort)
          : command.sort;

      it("sends a member's failed taps time-boxed, hinted to the member index, capped and newest first", async () => {
        const port = harness().port();
        await harness().reset();
        const from = new Date('2026-09-01T00:00:00.000Z');
        const to = new Date('2026-10-01T00:00:00.000Z');
        const member = new Types.ObjectId();
        tapCommands.length = 0;
        await port.findMemberFailedTaps(
          member.toHexString(),
          { from, to },
          200,
        );
        expect(tapCommands).toHaveLength(1);
        const [command] = tapCommands;
        expect(command.maxTimeMS).toBe(2000);
        expect(command.hint).toBe(TRACKING_TAP_MEMBER_OFFER_TIME_INDEX);
        expect(command.limit).toBe(200);
        expect(sortOf(command)).toEqual({ occurred_at: -1 });
        expect(command.projection).toEqual({
          partner: 1,
          offer_id: 1,
          failure_code: 1,
          occurred_at: 1,
        });
        expect(command.filter).toEqual({
          user_id: member,
          result: 'failure',
          occurred_at: { $gte: from, $lt: to },
        });
      });

      it("sends the tap log's oldest-row read time-boxed and hinted to the result and time index", async () => {
        const port = harness().port();
        await harness().reset();
        tapCommands.length = 0;
        await port.findOldestTap();
        expect(tapCommands).toHaveLength(1);
        const [command] = tapCommands;
        expect(command.maxTimeMS).toBe(2000);
        expect(command.hint).toBe(TRACKING_TAP_RESULT_TIME_INDEX);
        expect(sortOf(command)).toEqual({ occurred_at: 1 });
        expect(command.projection).toEqual({ occurred_at: 1 });
        expect(command.filter).toEqual({
          result: { $in: ['success', 'failure'] },
        });
      });

      it.each([
        ['the member index', TRACKING_TAP_MEMBER_OFFER_TIME_INDEX],
        ['the result and time index', TRACKING_TAP_RESULT_TIME_INDEX],
      ])(
        'rejects the read hinted to %s when that index is gone, and answers again once it is rebuilt',
        async (_name, index) => {
          const port = harness().port();
          await harness().reset();
          const read = () =>
            index === TRACKING_TAP_MEMBER_OFFER_TIME_INDEX
              ? port.findMemberFailedTaps(
                  new Types.ObjectId().toHexString(),
                  {
                    from: new Date('2026-09-01T00:00:00.000Z'),
                    to: new Date('2026-10-01T00:00:00.000Z'),
                  },
                  200,
                )
              : port.findOldestTap();
          await taps.collection.dropIndex(index);
          try {
            await expect(read()).rejects.toThrow(/hint/i);
          } finally {
            await taps.createIndexes();
          }
          await expect(read()).resolves.toBeDefined();
        },
      );

      it('rejects a programme id the store cannot cast, as it did before the move', async () => {
        await expect(
          harness().port().findOfferForTrace('not an id'),
        ).rejects.toThrow(/Cast to ObjectId failed/);
      });
    });
  },
);
