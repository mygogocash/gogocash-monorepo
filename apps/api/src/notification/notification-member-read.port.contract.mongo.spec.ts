import mongoose, { Types, type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import { MongoNotificationMemberReadAdapter } from './notification-member-read.mongo.adapter';
import { DISPATCH_MEMBER_FIELDS } from './notification-member-read.port';
import { describeNotificationMemberReadPortContract } from './notification-member-read.port.contract';

/**
 * #6400 Part 24a: the notification module's member reads on a REAL MongoDB
 * replica set. Skipped unless QA_LOCAL_MONGO_URI is a loopback URI
 * (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type CommandEvent = {
  commandName: string;
  command: Record<string, unknown>;
};

describeLocalMongo(
  'MongoNotificationMemberReadAdapter on a real MongoDB (#6400)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_notification_member_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let users: Model<User>;
    let broken: Model<User>;
    let downSample: unknown;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      users = connection.model(User.name, UserSchema) as unknown as Model<User>;
      await users.createCollection();
      await createFailingView(
        connection,
        users.collection.name,
        'users_failing',
      );
      broken = connection.model(
        `${User.name}Failing`,
        UserSchema,
        'users_failing',
      ) as unknown as Model<User>;
      try {
        await broken.findOne({}).lean();
      } catch (error) {
        downSample = error;
      }
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    const sameFailure = (error: unknown): boolean =>
      error instanceof Error &&
      downSample instanceof Error &&
      error.constructor === downSample.constructor &&
      (error as { code?: unknown }).code ===
        (downSample as { code?: unknown }).code;

    describeNotificationMemberReadPortContract('MongoDB', () => ({
      port: () => new MongoNotificationMemberReadAdapter(users as never),
      reset: async () => {
        await users.deleteMany({});
      },
      store: async (row) => {
        await connection
          .collection(users.collection.name)
          .insertOne({ ...row });
      },
      brokenPort: () => new MongoNotificationMemberReadAdapter(broken as never),
      isStoreDownError: sameFailure,
    }));

    it('the failing view refuses reads with a server error (the broken port is real)', () => {
      expect(downSample).toBeInstanceOf(Error);
      expect((downSample as { code?: unknown }).code).toEqual(
        expect.any(Number),
      );
    });

    /**
     * On MongoDB only: the commands each method sends, as the services sent
     * them on main. Filters and projections are the wire's own.
     */
    describe('on MongoDB only: the wire commands', () => {
      const MEMBER = new Types.ObjectId('6400240a0000000000000001');

      async function commandsOf(run: () => Promise<unknown>) {
        const seen: CommandEvent[] = [];
        const client = connection.getClient();
        const listen = (event: CommandEvent) => {
          if (
            event.commandName === 'find' ||
            event.commandName === 'findAndModify'
          ) {
            seen.push({
              commandName: event.commandName,
              command: event.command,
            });
          }
        };
        client.on('commandStarted', listen);
        try {
          await run();
        } finally {
          client.off('commandStarted', listen);
        }
        return seen.map(({ commandName, command }) => ({
          commandName,
          filter: command.filter,
          projection: command.projection,
          limit: command.limit,
        }));
      }

      beforeEach(async () => {
        await users.deleteMany({});
        await connection
          .collection(users.collection.name)
          .insertOne({ _id: MEMBER, locale: 'th' });
      });

      it('findDispatchMember sends one find by _id with the dispatch projection, limit 1', async () => {
        const port = new MongoNotificationMemberReadAdapter(users as never);
        expect(await commandsOf(() => port.findDispatchMember(MEMBER))).toEqual(
          [
            {
              commandName: 'find',
              filter: { _id: MEMBER },
              projection: { ...DISPATCH_MEMBER_FIELDS },
              limit: 1,
            },
          ],
        );
      });

      it('findLocale sends one find by _id with the locale projection, limit 1', async () => {
        const port = new MongoNotificationMemberReadAdapter(users as never);
        expect(await commandsOf(() => port.findLocale(MEMBER))).toEqual([
          {
            commandName: 'find',
            filter: { _id: MEMBER },
            projection: { locale: 1 },
            limit: 1,
          },
        ]);
      });

      it('existsById sends one find by _id that reads the id alone, limit 1', async () => {
        const port = new MongoNotificationMemberReadAdapter(users as never);
        expect(await commandsOf(() => port.existsById(MEMBER))).toEqual([
          {
            commandName: 'find',
            filter: { _id: MEMBER },
            projection: { _id: 1 },
            limit: 1,
          },
        ]);
      });

      it('findMergeLink sends one find by _id with the pointer projection, limit 1', async () => {
        const port = new MongoNotificationMemberReadAdapter(users as never);
        expect(await commandsOf(() => port.findMergeLink(MEMBER))).toEqual([
          {
            commandName: 'find',
            filter: { _id: MEMBER },
            projection: { _id: 1, merged_into_user_id: 1 },
            limit: 1,
          },
        ]);
      });

      it('findChannels sends one find by _id with no projection, limit 1', async () => {
        const port = new MongoNotificationMemberReadAdapter(users as never);
        expect(await commandsOf(() => port.findChannels(MEMBER))).toEqual([
          {
            commandName: 'find',
            filter: { _id: MEMBER },
            projection: undefined,
            limit: 1,
          },
        ]);
      });
    });
  },
);
