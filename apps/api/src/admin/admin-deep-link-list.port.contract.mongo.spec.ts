import mongoose, { Types, type Connection, type Model } from 'mongoose';

import { Deeplink, DeeplinkSchema } from 'src/involve/schemas/deeplink.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import { MongoAdminDeepLinkListAdapter } from './admin-deep-link-list.mongo.adapter';
import { describeAdminDeepLinkListPortContract } from './admin-deep-link-list.port.contract';

/**
 * #6402 Part 31: the deep-link list port's contract on a real replica set
 * (`npm run test:mongo -w gogocash-api`; skipped without one). The models are
 * the schemas' own, on a connection that neither builds indexes nor creates
 * collections by itself; the pipeline's joins read `offers` and `users` of
 * the same database. Rows go in through the driver, as given. The broken
 * store is a view over the links that fails every read.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'AdminDeepLinkListPort on a real MongoDB (#6402 Part 31)',
  () => {
    jest.setTimeout(120_000);
    const database = `deep_link_list_port_6402_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let links: Model<Deeplink>;
    let offers: Model<Offer>;
    let members: Model<User>;
    let brokenLinks: Model<Deeplink>;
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
      const name = `${links.collection.name}_failing`;
      await createFailingView(connection, links.collection.name, name);
      brokenLinks = connection.model(
        `${Deeplink.name}Failing`,
        DeeplinkSchema,
        name,
      );
      const error = await brokenLinks.aggregate([{ $match: {} }]).then(
        () => {
          throw new Error('the failing view answered');
        },
        (thrown: unknown) => thrown as { code?: unknown },
      );
      if (typeof error.code !== 'number') throw error;
      downCodes.add(error.code);
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeAdminDeepLinkListPortContract('MongoDB', () => ({
      port: () => new MongoAdminDeepLinkListAdapter(links),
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
        await into(members as unknown as Model<unknown>, rows.members);
        await into(offers as unknown as Model<unknown>, rows.offers);
        await into(links as unknown as Model<unknown>, rows.links);
      },
      idOf: (hex) => new Types.ObjectId(hex),
      brokenPort: () => new MongoAdminDeepLinkListAdapter(brokenLinks),
      isStoreDownError: (error) => {
        const code = (error as { code?: unknown } | null)?.code;
        return typeof code === 'number' && downCodes.has(code);
      },
    }));

    describe('on MongoDB only', () => {
      it('reads the collections the pipeline joins', () => {
        expect([links, offers, members].map((m) => m.collection.name)).toEqual([
          'deeplinks',
          'offers',
          'users',
        ]);
      });
    });
  },
);
