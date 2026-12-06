import mongoose, { Types, type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import { MongoCampaignMemberReadAdapter } from './campaign-member-read.mongo.adapter';
import { describeCampaignMemberReadPortContract } from './campaign-member-read.port.contract';

/**
 * #6400 Part 24b: the campaign module's member reads on a REAL MongoDB
 * replica set. Skipped unless QA_LOCAL_MONGO_URI is a loopback URI
 * (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const PREFERENCES = 'notificationpreferences';
const PUSH_DEVICES = 'pushdevices';

type CommandEvent = {
  commandName: string;
  command: Record<string, unknown>;
};

describeLocalMongo(
  'MongoCampaignMemberReadAdapter on a real MongoDB (#6400 Part 24b)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_campaign_member_${process.pid}_${Date.now()}`;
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
      await connection.createCollection(PREFERENCES);
      await connection.createCollection(PUSH_DEVICES);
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

    describeCampaignMemberReadPortContract('MongoDB', () => ({
      port: () => new MongoCampaignMemberReadAdapter(users as never),
      reset: async () => {
        await connection.collection(users.collection.name).deleteMany({});
        await connection.collection(PREFERENCES).deleteMany({});
        await connection.collection(PUSH_DEVICES).deleteMany({});
      },
      storeMembers: async (...rows) => {
        if (rows.length === 0) return;
        await connection
          .collection(users.collection.name)
          .insertMany(rows.map((row) => ({ ...row })));
      },
      storePreferences: async (...rows) => {
        if (rows.length === 0) return;
        await connection
          .collection(PREFERENCES)
          .insertMany(rows.map((row) => ({ ...row })));
      },
      storePushDevices: async (...rows) => {
        if (rows.length === 0) return;
        await connection
          .collection(PUSH_DEVICES)
          .insertMany(rows.map((row) => ({ ...row })));
      },
      brokenPort: () => new MongoCampaignMemberReadAdapter(broken as never),
      isStoreDownError: sameFailure,
    }));

    it('reads the users collection, and the failing view refuses reads with a server error (the broken port is real)', () => {
      expect(users.collection.collectionName).toBe('users');
      expect(downSample).toBeInstanceOf(Error);
      expect((downSample as { code?: unknown }).code).toEqual(
        expect.any(Number),
      );
    });

    /**
     * On MongoDB only: the commands each method sends, as the services sent
     * them on main. Filters, their key order, projections, sorts and limits
     * are the wire's own; no method sends a time limit.
     */
    describe('on MongoDB only: the wire commands', () => {
      const MEMBER = new Types.ObjectId('6400024b0000000000000001');

      async function commandsOf(run: () => Promise<unknown>) {
        const seen: CommandEvent[] = [];
        const client = connection.getClient();
        const listen = (event: CommandEvent) => {
          if (['find', 'aggregate'].includes(event.commandName)) {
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
        return seen;
      }

      const plain = (value: unknown) =>
        value instanceof Map ? Object.fromEntries(value) : value;

      beforeEach(async () => {
        await connection.collection(users.collection.name).deleteMany({});
        await connection
          .collection(users.collection.name)
          .insertOne({ _id: MEMBER, market: 'TH', locale: 'th' });
      });

      it('listAudiencePage sends one find on users: the audience filter then the cursor, the id projection, sort { _id: 1 }, the limit, no time limit', async () => {
        const port = new MongoCampaignMemberReadAdapter(users as never);
        const [only, ...rest] = await commandsOf(() =>
          port.listAudiencePage({
            market: 'TH',
            audience: { countries: ['th'], membership_tiers: ['gogopass'] },
            cursorAfter: MEMBER.toHexString(),
            limit: 200,
          }),
        );
        expect(rest).toEqual([]);
        expect(only.commandName).toBe('find');
        expect(only.command.find).toBe('users');
        expect(Object.keys(only.command.filter as object)).toEqual([
          'market',
          'disabled',
          'anonymized_at',
          'country',
          'membership_tier',
          '_id',
        ]);
        expect(only.command.filter).toEqual({
          market: 'TH',
          disabled: { $ne: true },
          anonymized_at: null,
          country: { $in: ['TH'] },
          membership_tier: { $in: ['gogopass'] },
          _id: { $gt: MEMBER },
        });
        expect(only.command.projection).toEqual({ _id: 1 });
        expect(plain(only.command.sort)).toEqual({ _id: 1 });
        expect(only.command.limit).toBe(200);
        expect(only.command.maxTimeMS).toBeUndefined();
      });

      it('findEmailRows sends one find on users by $in and the deliverable match, with the email and locale projection', async () => {
        const port = new MongoCampaignMemberReadAdapter(users as never);
        const [only, ...rest] = await commandsOf(() =>
          port.findEmailRows([MEMBER]),
        );
        expect(rest).toEqual([]);
        expect(only.commandName).toBe('find');
        expect(Object.keys(only.command.filter as object)).toEqual([
          '_id',
          'email',
          'email_verified',
        ]);
        expect(only.command.filter).toEqual({
          _id: { $in: [MEMBER] },
          email: { $type: 'string', $nin: [''] },
          email_verified: true,
        });
        expect(only.command.projection).toEqual({ email: 1, locale: 1 });
        expect(only.command.sort).toBeUndefined();
        expect(only.command.limit).toBeUndefined();
      });

      it('findLocale sends one find on users by _id with the locale projection, limit 1', async () => {
        const port = new MongoCampaignMemberReadAdapter(users as never);
        const [only, ...rest] = await commandsOf(() => port.findLocale(MEMBER));
        expect(rest).toEqual([]);
        expect(only.commandName).toBe('find');
        expect(only.command.filter).toEqual({ _id: MEMBER });
        expect(only.command.projection).toEqual({ locale: 1 });
        expect(only.command.limit).toBe(1);
      });

      it('listEmailMembersPage sends one aggregate on users, whose lookup reads one preference row per member', async () => {
        const port = new MongoCampaignMemberReadAdapter(users as never);
        const [only, ...rest] = await commandsOf(() =>
          port.listEmailMembersPage({ market: 'TH', skip: 50, limit: 50 }),
        );
        expect(rest).toEqual([]);
        expect(only.commandName).toBe('aggregate');
        expect(only.command.aggregate).toBe('users');
        const pipeline = only.command.pipeline as Array<
          Record<string, unknown>
        >;
        expect(pipeline.map((stage) => Object.keys(stage)[0])).toEqual([
          '$match',
          '$lookup',
          '$match',
          '$facet',
        ]);
        expect(pipeline[1]).toEqual({
          $lookup: {
            from: 'notificationpreferences',
            let: { userId: '$_id' },
            pipeline: [
              {
                $match: {
                  $expr: {
                    $and: [
                      { $eq: ['$user_id', '$$userId'] },
                      { $eq: ['$email_enabled', true] },
                    ],
                  },
                },
              },
              { $limit: 1 },
            ],
            as: 'emailPreference',
          },
        });
        expect(pipeline[3]).toEqual({
          $facet: {
            total: [{ $count: 'count' }],
            page: [
              { $sort: { _id: 1 } },
              { $skip: 50 },
              { $limit: 50 },
              {
                $project: {
                  email: 1,
                  market: 1,
                  country: 1,
                  membership_tier: 1,
                },
              },
            ],
          },
        });
        expect(only.command.maxTimeMS).toBeUndefined();
      });

      const AUDIENCE_KEYS = [
        'market',
        'disabled',
        'anonymized_at',
        'country',
        'membership_tier',
      ];

      it('countAudience sends one aggregate on users: the audience filter, keys in order, then the count group (#6400 Part 24c)', async () => {
        const port = new MongoCampaignMemberReadAdapter(users as never);
        const [only, ...rest] = await commandsOf(() =>
          port.countAudience({
            market: 'TH',
            audience: { countries: ['th'], membership_tiers: ['gogopass'] },
          }),
        );
        expect(rest).toEqual([]);
        expect(only.commandName).toBe('aggregate');
        expect(only.command.aggregate).toBe('users');
        const pipeline = only.command.pipeline as Array<
          Record<string, Record<string, unknown>>
        >;
        expect(Object.keys(pipeline[0].$match)).toEqual(AUDIENCE_KEYS);
        expect(pipeline).toEqual([
          {
            $match: {
              market: 'TH',
              disabled: { $ne: true },
              anonymized_at: null,
              country: { $in: ['TH'] },
              membership_tier: { $in: ['gogopass'] },
            },
          },
          { $group: { _id: 1, n: { $sum: 1 } } },
        ]);
        expect(only.command.maxTimeMS).toBeUndefined();
      });

      it('countReachable sends one aggregate on users: the audience $match, then one $facet of push, email and, when promotional, inbox_promo (#6400 Part 24c)', async () => {
        const port = new MongoCampaignMemberReadAdapter(users as never);
        const [promo, ...rest] = await commandsOf(() =>
          port.countReachable({
            market: 'TH',
            audience: undefined,
            promotional: true,
            optOut: true,
          }),
        );
        expect(rest).toEqual([]);
        expect(promo.commandName).toBe('aggregate');
        expect(promo.command.aggregate).toBe('users');
        const pipeline = promo.command.pipeline as Array<
          Record<string, Record<string, unknown>>
        >;
        expect(pipeline.map((stage) => Object.keys(stage)[0])).toEqual([
          '$match',
          '$facet',
        ]);
        expect(Object.keys(pipeline[0].$match)).toEqual(
          AUDIENCE_KEYS.slice(0, 3),
        );
        expect(Object.keys(pipeline[1].$facet)).toEqual([
          'push',
          'email',
          'inbox_promo',
        ]);
        expect(
          JSON.stringify(pipeline[1].$facet.inbox_promo as unknown),
        ).toContain('["$marketing_in_app_enabled",false]');
        expect(promo.command.maxTimeMS).toBeUndefined();

        const [plain] = await commandsOf(() =>
          port.countReachable({
            market: 'TH',
            audience: undefined,
            promotional: false,
            optOut: false,
          }),
        );
        const plainPipeline = plain.command.pipeline as Array<
          Record<string, Record<string, unknown>>
        >;
        expect(Object.keys(plainPipeline[1].$facet)).toEqual(['push', 'email']);
      });

      it('listDeliverableEmailPage sends one aggregate on users: the cursor last in the first $match, sort { _id: 1 }, the limit, the four-field projection (#6400 Part 24c)', async () => {
        const port = new MongoCampaignMemberReadAdapter(users as never);
        const [only, ...rest] = await commandsOf(() =>
          port.listDeliverableEmailPage({
            market: 'TH',
            audience: undefined,
            cursorAfter: MEMBER.toHexString(),
            limit: 51,
          }),
        );
        expect(rest).toEqual([]);
        expect(only.commandName).toBe('aggregate');
        expect(only.command.aggregate).toBe('users');
        const pipeline = only.command.pipeline as Array<
          Record<string, Record<string, unknown>>
        >;
        expect(pipeline.map((stage) => Object.keys(stage)[0])).toEqual([
          '$match',
          '$lookup',
          '$match',
          '$sort',
          '$limit',
          '$project',
        ]);
        expect(Object.keys(pipeline[0].$match)).toEqual([
          'market',
          'disabled',
          'anonymized_at',
          'email',
          'email_verified',
          '_id',
        ]);
        expect(pipeline[0].$match._id).toEqual({ $gt: MEMBER });
        expect(pipeline.slice(3)).toEqual([
          { $sort: { _id: 1 } },
          { $limit: 51 },
          {
            $project: {
              email: 1,
              market: 1,
              country: 1,
              membership_tier: 1,
            },
          },
        ]);
        expect(only.command.maxTimeMS).toBeUndefined();
      });
    });
  },
);
