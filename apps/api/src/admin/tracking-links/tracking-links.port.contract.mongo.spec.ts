import mongoose, { Types, type Connection, type Model } from 'mongoose';

import { Deeplink, DeeplinkSchema } from 'src/involve/schemas/deeplink.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import { MongoTrackingLinksAdapter } from './tracking-links.mongo.adapter';
import { describeTrackingLinksPortContract } from './tracking-links.port.contract';

/**
 * #6402 Part 31: the tracking-links port's contract on a real replica set
 * (`npm run test:mongo -w gogocash-api`; skipped without one). The models are
 * the schemas' own, on a connection that neither builds indexes nor creates
 * collections by itself; the User model is registered because the list's
 * populate reads members through it, as `AdminModule` registers it. Rows go
 * in through the driver, as given. The broken store is a view over each
 * collection that fails every read.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'TrackingLinksPort on a real MongoDB (#6402 Part 31)',
  () => {
    jest.setTimeout(120_000);
    const database = `tracking_links_port_6402_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let links: Model<Deeplink>;
    let offers: Model<Offer>;
    let members: Model<User>;
    let brokenLinks: Model<Deeplink>;
    let brokenOffers: Model<Offer>;
    const downCodes = new Set<number>();

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      links = connection.model(Deeplink.name, DeeplinkSchema);
      offers = connection.model(Offer.name, OfferSchema);
      members = connection.model(User.name, UserSchema);
      for (const model of [links, offers, members] as Model<unknown>[]) {
        await model.createCollection();
      }
      await createFailingView(
        connection,
        links.collection.name,
        `${links.collection.name}_failing`,
      );
      await createFailingView(
        connection,
        offers.collection.name,
        `${offers.collection.name}_failing`,
      );
      brokenLinks = connection.model(
        `${Deeplink.name}Failing`,
        DeeplinkSchema,
        `${links.collection.name}_failing`,
      );
      brokenOffers = connection.model(
        `${Offer.name}Failing`,
        OfferSchema,
        `${offers.collection.name}_failing`,
      );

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
      await sample(() =>
        brokenLinks
          .find({})
          .populate('user_id', 'email')
          .sort({ updatedAt: -1 })
          .skip(0)
          .limit(20)
          .lean()
          .exec(),
      );
      await sample(() => brokenLinks.countDocuments({}).exec());
      await sample(() =>
        brokenOffers
          .find({ offer_id: { $in: [5001] } })
          .select('offer_id offer_name')
          .lean()
          .exec(),
      );
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeTrackingLinksPortContract('MongoDB', () => ({
      port: () => new MongoTrackingLinksAdapter(links, offers),
      reset: async () => {
        for (const model of [links, offers, members] as Model<unknown>[]) {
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
        await into(links as unknown as Model<unknown>, rows.links);
        await into(members as unknown as Model<unknown>, rows.members);
        await into(offers as unknown as Model<unknown>, rows.offers);
      },
      idOf: (hex) => new Types.ObjectId(hex),
      brokenPort: () =>
        new MongoTrackingLinksAdapter(brokenLinks, brokenOffers),
      isStoreDownError: (error) => {
        const code = (error as { code?: unknown } | null)?.code;
        return typeof code === 'number' && downCodes.has(code);
      },
    }));

    describe('on MongoDB only', () => {
      it('reads the collections the schemas name', () => {
        expect([links, offers, members].map((m) => m.collection.name)).toEqual([
          'deeplinks',
          'offers',
          'users',
        ]);
      });
    });
  },
);
