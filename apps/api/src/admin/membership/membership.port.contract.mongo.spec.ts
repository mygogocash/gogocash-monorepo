import mongoose, { type Connection, type Model, Types } from 'mongoose';

import { mongoCaseInsensitiveRegex, mongoFilter } from 'src/common/mongo-query';
import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import {
  type LoggedCommand,
  transactionCommandLog,
} from 'src/offer/testing/transaction-command-log';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import {
  type AdminCountrySet,
  mergeMarketScope,
} from '../scope/admin-geo-scope';
import { ADMIN_V2_SUMMARY_MAX_TIME_MS } from '../summary/admin-v2-summary';
import { MongoMembershipAdapter } from './membership.mongo.adapter';
import type { MembershipCriteria } from './membership.port';
import { describeMembershipPortContract } from './membership.port.contract';
import {
  MembershipTier,
  MembershipTierSchema,
} from './schemas/membership-tier.schema';
import { Membership, MembershipSchema } from './schemas/membership.schema';

/**
 * #6402 Part 21: the membership port on a real MongoDB replica set. Skipped
 * unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * The collections are the models' own (`membershiptiers`, `memberships`,
 * `users`), with the membership indexes built, so the joins reach them as the
 * service's did. The broken store is a view over each collection, which fails
 * every read and refuses every write.
 *
 * The MongoDB-only cases below pin what the store-neutral contract cannot:
 * the collections and indexes, the BSON types a row keeps (the routes answer
 * them), the server's clock on an assignment, and that every method sends,
 * byte for byte, the command the service sent before the move, compared as
 * text in sent key order, each in or out of its transaction as before.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type Row = Record<string, unknown>;

const idAt = (n: number) => n.toString(16).padStart(24, '0');
const oid = (n: number) => new Types.ObjectId(idAt(n));

describeLocalMongo(
  'MongoMembershipAdapter on a real MongoDB (#6402 Part 21)',
  () => {
    jest.setTimeout(120_000);
    const database = `data_access_membership_6402_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let users: Model<User>;
    let tiers: Model<MembershipTier>;
    let memberships: Model<Membership>;
    let brokenUsers: Model<User>;
    let brokenTiers: Model<MembershipTier>;
    let brokenMemberships: Model<Membership>;
    /** The codes the failing views raise, sampled: reads and writes, in a run and outside. */
    const downCodes = new Set<number>();

    /** `work` in a transaction of its own, as `MembershipService` ran it before the move. */
    const mainTransaction = async <T>(
      work: (session: mongoose.ClientSession) => Promise<T>,
    ): Promise<T> => {
      const session = await tiers.db.startSession();
      try {
        return await session.withTransaction(() => work(session));
      } finally {
        await session.endSession();
      }
    };

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      users = connection.model(User.name, UserSchema);
      tiers = connection.model(MembershipTier.name, MembershipTierSchema);
      memberships = connection.model(Membership.name, MembershipSchema);
      for (const model of [users, tiers, memberships] as Model<unknown>[]) {
        await model.createCollection();
      }
      await memberships.createIndexes();
      const failing = async <T>(
        model: Model<T>,
        name: string,
        schema: mongoose.Schema,
      ) => {
        await createFailingView(
          connection,
          model.collection.name,
          `${model.collection.name}_failing`,
        );
        return connection.model(
          `${name}Failing`,
          schema,
          `${model.collection.name}_failing`,
        ) as unknown as Model<T>;
      };
      brokenUsers = await failing(users, User.name, UserSchema);
      brokenTiers = await failing(
        tiers,
        MembershipTier.name,
        MembershipTierSchema,
      );
      brokenMemberships = await failing(
        memberships,
        Membership.name,
        MembershipSchema,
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
      await sample(() => brokenTiers.find().lean().exec());
      await sample(() => brokenTiers.create([{ name: 'x' }]));
      await sample(() => brokenMemberships.countDocuments({}).exec());
      await sample(() => brokenUsers.find().select('_id').lean().exec());
      await sample(() => brokenUsers.exists({ _id: oid(1) }).exec());
      await sample(() =>
        brokenMemberships
          .findOneAndUpdate(
            { user_id: oid(1) },
            { $set: { status: 'cancelled' } },
            { returnDocument: 'after' },
          )
          .lean()
          .exec(),
      );
      await sample(() =>
        mainTransaction((session) =>
          brokenTiers.findById(oid(1)).session(session).lean().exec(),
        ),
      );
      await sample(() =>
        mainTransaction((session) =>
          brokenTiers.create([{ name: 'x' }], { session }),
        ),
      );
      await sample(() =>
        mainTransaction((session) =>
          brokenTiers
            .updateOne(
              { _id: oid(1) },
              { $inc: { assignment_fence: 1 } },
              { session, timestamps: false },
            )
            .exec(),
        ),
      );
      await sample(() =>
        mainTransaction((session) =>
          brokenTiers.deleteOne({ _id: oid(1) }, { session }).exec(),
        ),
      );
      await sample(() =>
        mainTransaction((session) =>
          brokenMemberships.countDocuments({}).session(session).exec(),
        ),
      );
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    const adapter = () => new MongoMembershipAdapter(users, tiers, memberships);
    const transactions = () => new MongoTransactionAdapter(connection);
    const collection = (name: string) => connection.collection(name);
    const reset = async () => {
      for (const name of ['membershiptiers', 'memberships', 'users']) {
        await collection(name).deleteMany({});
      }
    };
    const insert = async (rows: {
      tiers?: Row[];
      memberships?: Row[];
      members?: Row[];
    }) => {
      const put = async (name: string, list?: Row[]) => {
        if (list && list.length > 0) await collection(name).insertMany(list);
      };
      await put('membershiptiers', rows.tiers);
      await put('memberships', rows.memberships);
      await put('users', rows.members);
    };
    const harness = () => ({
      port: adapter,
      transactions,
      reset,
      insert,
      storedTier: async (hex: string) =>
        collection('membershiptiers').findOne({ _id: new Types.ObjectId(hex) }),
      storedTierIds: async () =>
        (await collection('membershiptiers').find().toArray())
          .map((row) => (row._id as Types.ObjectId).toHexString())
          .sort(),
      storedMembership: async (hex: string) =>
        collection('memberships').findOne({ _id: new Types.ObjectId(hex) }),
      idOf: (hex: string) => new Types.ObjectId(hex),
      hexOf: (id: unknown) => (id as Types.ObjectId).toHexString(),
      idAt,
      brokenPort: () =>
        new MongoMembershipAdapter(brokenUsers, brokenTiers, brokenMemberships),
      isStoreDownError: (error: unknown) => {
        const code = (error as { code?: unknown } | null)?.code;
        return typeof code === 'number' && downCodes.has(code);
      },
    });

    describeMembershipPortContract('MongoDB', harness);

    describe('on MongoDB only', () => {
      beforeEach(reset);

      const SEEDED = new Date('2026-10-01T05:00:00.000Z');
      const tier = (n: number, fields: Row = {}): Row => ({
        _id: oid(0x100 + n),
        name: `Tier ${n}`,
        price: 100 * n,
        currency: 'THB',
        benefits: ['Perk'],
        cashback_bonus_percent: n,
        is_active: true,
        sort_order: n,
        createdAt: SEEDED,
        updatedAt: SEEDED,
        __v: 0,
        ...fields,
      });
      const member = (n: number, fields: Row = {}): Row => ({
        _id: oid(0x200 + n),
        email: `member.${n}@example.invalid`,
        username: `member_${n}`,
        market: 'TH',
        ...fields,
      });
      const membership = (n: number, fields: Row = {}): Row => ({
        _id: oid(0x300 + n),
        user_id: oid(0x200 + n),
        tier_id: oid(0x101),
        tier_assignment_started_at: SEEDED,
        status: 'active',
        start_date: SEEDED,
        end_date: new Date('2026-11-01T05:00:00.000Z'),
        cancelled_at: null,
        cancellation_reason: null,
        source: 'admin',
        createdAt: new Date(Date.UTC(2026, 9, 2, 6, n)),
        updatedAt: SEEDED,
        __v: 0,
        ...fields,
      });
      const withoutMarket = (row: Row): Row => {
        const copy = { ...row };
        delete copy.market;
        return copy;
      };
      const world = async () => {
        await insert({
          tiers: [tier(1), tier(2, { assignment_fence: 3 }), tier(3)],
          members: [
            member(1),
            member(2, { market: 'VN', username: 'Anna_vn' }),
            member(3, { market: null, email: 'ann@example.invalid' }),
            withoutMarket(member(4)),
            member(5, { market: 'SG' }),
          ],
          memberships: [
            membership(1, { will_renew: true }),
            membership(2, { tier_id: oid(0x102), source: null }),
            membership(3, { status: 'cancelled', will_renew: false }),
            membership(4, { source: 'revenuecat', will_renew: true }),
            membership(6, {
              tier_id: oid(0x102),
              createdAt: new Date('2026-11-01T00:00:00.000Z'),
            }),
          ],
        });
      };

      it("uses each model's own collection, with the membership indexes built", async () => {
        expect(tiers.collection.name).toBe('membershiptiers');
        expect(memberships.collection.name).toBe('memberships');
        expect(users.collection.name).toBe('users');
        const indexes = await memberships.collection.indexes();
        expect(indexes.map((index) => index.name)).toEqual([
          '_id_',
          'uniq_membership_user_id',
          'gogopass_revenuecat_refresh',
        ]);
      });

      it('keeps the BSON types the store answers: ids stay ObjectIds and dates stay dates', async () => {
        await world();

        const [listed] = await adapter().listNewestFirst(
          { memberIds: [idAt(0x201)] },
          { skip: 0, limit: 5 },
        );
        const [tierRow] = await adapter().listTiersInOrder();
        const assigned = await transactions().run((tx) =>
          adapter().assignTier(idAt(0x201), idAt(0x102), tx),
        );

        expect(listed._id).toBeInstanceOf(Types.ObjectId);
        expect((listed.user_id as Row)._id).toBeInstanceOf(Types.ObjectId);
        expect((listed.tier_id as Row)._id).toBeInstanceOf(Types.ObjectId);
        expect(listed.createdAt).toBeInstanceOf(Date);
        expect(tierRow._id).toBeInstanceOf(Types.ObjectId);
        expect(assigned?.user_id).toBeInstanceOf(Types.ObjectId);
        expect((assigned as { tier_id: Row }).tier_id._id).toBeInstanceOf(
          Types.ObjectId,
        );
        expect(assigned?.tier_assignment_started_at).toBeInstanceOf(Date);
        const stored = await collection('memberships').findOne({
          _id: oid(0x301),
        });
        expect(stored?.tier_id).toBeInstanceOf(Types.ObjectId);
      });

      it("stamps an assignment with the server's clock, the one $$NOW reads, not this host's", async () => {
        await world();
        const assigned = await transactions().run((tx) =>
          adapter().assignTier(idAt(0x201), idAt(0x102), tx),
        );
        // The update pipeline reads $$NOW: the stamp is never this process's
        // own Date, which a frozen clock would show.
        const hello = await connection.db!.admin().command({ hello: 1 });
        const server = (hello.localTime as Date).getTime();
        const stamp = (
          (assigned as Row).tier_assignment_started_at as Date
        ).getTime();
        expect(Math.abs(server - stamp)).toBeLessThan(60_000);
      });

      describe('sends, method by method, the command the service sent before the move', () => {
        const FROZEN = new Date('2026-11-21T05:00:00.000Z');
        beforeEach(() => {
          jest.useFakeTimers({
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
            ],
          });
        });
        afterEach(() => {
          jest.useRealTimers();
        });

        /**
         * The commands and the answer of `run`, from the same stored rows. The
         * reads of one `Promise.all` go out together, so `inAnyOrder` compares
         * those commands as a set; every other comparison keeps their order.
         * `normalize` replaces what changes on every run (an id the driver
         * makes, the server's clock) in both.
         */
        async function wire(
          run: () => Promise<unknown>,
          options: {
            inAnyOrder?: boolean;
            normalize?: (text: string) => string;
          } = {},
        ): Promise<{ commands: string[]; answer: string; error?: string }> {
          await reset();
          await world();
          const log = transactionCommandLog(() => connection);
          log.begin();
          let answer: unknown;
          let error: string | undefined;
          try {
            answer = await run();
          } catch (thrown) {
            error = `${(thrown as Error).name}: ${(thrown as Error).message}`;
          }
          const normalize = options.normalize ?? ((text: string) => text);
          const commands = (log.end() as LoggedCommand[]).map((entry) =>
            normalize(
              'collection' in entry
                ? `${entry.op} ${entry.collection} ${entry.transaction} ${entry.command}`
                : entry.op,
            ),
          );
          return {
            commands: options.inAnyOrder ? commands.sort() : commands,
            answer: normalize(JSON.stringify(answer ?? null)),
            ...(error === undefined ? {} : { error }),
          };
        }
        const hexes = (ids: unknown) =>
          (ids as unknown[]).map((id) => String(id));

        // Main's calls, copied from `membership.service.ts` at origin/main
        // b7d747b97b: listMemberIds, getStats, getTiers, createTier,
        // updateTier, deleteTier, getMembers, assertMemberInScope, changeTier,
        // cancelMembership and throwMembershipWriteFailure.
        const main = {
          memberIds: async (
            search: string | undefined,
            countrySet: AdminCountrySet,
            maxTimeMS?: number,
          ) => {
            const userMatch: Record<string, unknown> = {};
            if (search) {
              const searchRegex = mongoCaseInsensitiveRegex(search);
              userMatch.$or = [
                { email: searchRegex },
                { username: searchRegex },
              ];
            }
            const read = users
              .find(mongoFilter(mergeMarketScope(userMatch, countrySet)))
              .select('_id')
              .lean();
            const matchingUsers = await (
              maxTimeMS === undefined ? read : read.maxTimeMS(maxTimeMS)
            ).exec();
            return matchingUsers.map(
              (u) => new Types.ObjectId(u._id?.toString()),
            );
          },
          statsCount: (filter: Row) =>
            memberships
              .countDocuments(mongoFilter(filter))
              .maxTimeMS(ADMIN_V2_SUMMARY_MAX_TIME_MS)
              .exec(),
          tiers: () => tiers.find().sort({ sort_order: 1 }).lean().exec(),
          listCount: (filter: Row) =>
            memberships.countDocuments(mongoFilter(filter)).exec(),
          list: (filter: Row, skip: number, limit: number) =>
            memberships
              .find(mongoFilter(filter))
              .populate('user_id', 'email username')
              .populate('tier_id', 'name price currency')
              .sort({ createdAt: -1 })
              .skip(skip)
              .limit(limit)
              .lean()
              .exec(),
          memberInScope: (
            userObjectId: Types.ObjectId,
            countrySet: AdminCountrySet,
          ) =>
            users
              .exists(
                mongoFilter(
                  mergeMarketScope({ _id: userObjectId }, countrySet),
                ),
              )
              .exec(),
          cancel: (userObjectId: Types.ObjectId, reason: string) =>
            memberships
              .findOneAndUpdate(
                { user_id: userObjectId, source: { $in: ['admin', null] } },
                {
                  $set: {
                    status: 'cancelled',
                    cancelled_at: new Date(),
                    cancellation_reason: reason,
                  },
                },
                { returnDocument: 'after' },
              )
              .lean()
              .exec(),
          managed: (userObjectId: Types.ObjectId) =>
            memberships.exists({ user_id: userObjectId }).exec(),
        };

        it.each([
          ['a search in Thailand, bounded', '  Ann ', ['TH'], true],
          [
            'no search in Vietnam and Thailand, unbounded',
            undefined,
            ['VN', 'TH'],
            false,
          ],
          ['a search in every market, unbounded', 'member', 'all', false],
          ['no search in Vietnam, bounded', undefined, ['VN'], true],
          ['no market at all', 'ann', [], false],
        ] as Array<[string, string | undefined, AdminCountrySet, boolean]>)(
          'the members read, for %s',
          async (_label, search, set, bounded) => {
            const before = await wire(async () =>
              hexes(
                await main.memberIds(
                  search,
                  set,
                  bounded ? ADMIN_V2_SUMMARY_MAX_TIME_MS : undefined,
                ),
              ),
            );
            const after = await wire(() =>
              adapter().memberIdsInMarkets(search, set, bounded),
            );
            expect(after).toStrictEqual(before);
            expect(after.commands).toHaveLength(1);
          },
        );

        it.each([
          ['head office', {}, {}],
          [
            'a member list',
            { user_id: { $in: [oid(0x203), oid(0x201)] } },
            { memberIds: [idAt(0x203), idAt(0x201)] },
          ],
          ['an empty member list', { user_id: { $in: [] } }, { memberIds: [] }],
        ] as Array<[string, Row, MembershipCriteria]>)(
          'the stats, for %s: both counts, bounded',
          async (_label, members, criteria) => {
            const startOfMonth = new Date(2026, 10, 1);
            const before = await wire(
              () =>
                Promise.all([
                  main.statsCount({ ...members, status: 'active' }),
                  main.statsCount({
                    ...members,
                    status: 'active',
                    createdAt: { $gte: startOfMonth },
                  }),
                ]),
              { inAnyOrder: true },
            );
            const after = await wire(
              () =>
                Promise.all([
                  adapter().countDocuments(
                    { ...criteria, status: 'active' },
                    { bounded: true },
                  ),
                  adapter().countDocuments(
                    {
                      ...criteria,
                      status: 'active',
                      createdSince: startOfMonth,
                    },
                    { bounded: true },
                  ),
                ]),
              { inAnyOrder: true },
            );
            expect(after).toStrictEqual(before);
            expect(after.commands).toHaveLength(2);
          },
        );

        it('the tier list', async () => {
          const before = await wire(() => main.tiers());
          const after = await wire(() => adapter().listTiersInOrder());
          expect(after).toStrictEqual(before);
          expect(after.commands).toHaveLength(1);
        });

        it.each([
          ['the name alone', { name: 'Spare' }],
          [
            'every field',
            {
              name: 'Full',
              price: 0,
              currency: 'USD',
              benefits: ['A'],
              cashback_bonus_percent: 3,
              is_active: false,
              sort_order: 9,
            },
          ],
        ] as Array<[string, Row]>)(
          'a tier create, with %s, in its run, and the run commits',
          async (_label, data) => {
            let made = '';
            const normalize = (text: string) =>
              made ? text.split(made).join('<the id the driver made>') : text;
            const before = await wire(
              async () => {
                const row = await mainTransaction(async (session) => {
                  const [created] = await tiers.create([data], { session });
                  return created.toObject();
                });
                made = String(row._id);
                return row;
              },
              { normalize },
            );
            made = '';
            const after = await wire(
              async () => {
                const row = await transactions().run((tx) =>
                  adapter().createTier(data as { name: string }, tx),
                );
                made = String(row._id);
                return row;
              },
              { normalize },
            );
            expect(after).toStrictEqual(before);
            expect(after.commands).toHaveLength(2);
          },
        );

        it.each([
          [
            'a found tier, two fields',
            idAt(0x102),
            { name: 'Renamed', price: 0 },
          ],
          ['a found tier, an empty patch', idAt(0x101), {}],
          ['a tier no row has', idAt(0x109), { price: 1 }],
        ] as Array<[string, string, Row]>)(
          "a tier edit's read and write, for %s, in its run",
          async (_label, hex, patch) => {
            const id = new Types.ObjectId(hex);
            const before = await wire(() =>
              mainTransaction(async (session) => {
                const read = await tiers
                  .findById(id)
                  .session(session)
                  .lean()
                  .exec();
                const written = await tiers
                  .findByIdAndUpdate(
                    id,
                    { $set: patch },
                    { returnDocument: 'after', session },
                  )
                  .lean()
                  .exec();
                return { read, written };
              }),
            );
            const after = await wire(() =>
              transactions().run(async (tx) => ({
                read: await adapter().findTierById(hex, tx),
                written: await adapter().findByIdAndUpdate(hex, patch, tx),
              })),
            );
            expect(after).toStrictEqual(before);
            expect(after.commands).toHaveLength(3);
          },
        );

        it.each([
          ['a tier with no active member', idAt(0x103)],
          ['a tier with active members', idAt(0x101)],
          ['a tier no row has', idAt(0x109)],
        ])(
          "a tier delete's read, count and delete, for %s, in its run",
          async (_label, hex) => {
            const id = new Types.ObjectId(hex);
            const before = await wire(() =>
              mainTransaction(async (session) => {
                const read = await tiers
                  .findById(id)
                  .session(session)
                  .lean()
                  .exec();
                const members = await memberships
                  .countDocuments({ tier_id: id, status: 'active' })
                  .session(session)
                  .exec();
                const { deletedCount } = await tiers
                  .deleteOne({ _id: id }, { session })
                  .exec();
                return { read, members, deletedCount };
              }),
            );
            const after = await wire(() =>
              transactions().run(async (tx) => ({
                read: await adapter().findTierById(hex, tx),
                members: await adapter().countDocuments(
                  { tierId: hex, status: 'active' },
                  { tx },
                ),
                deletedCount: await adapter().deleteTierById(hex, tx),
              })),
            );
            expect(after).toStrictEqual(before);
            expect(after.commands).toHaveLength(4);
          },
        );

        it.each([
          ['no filter, page 1', {}, {}, 0, 20],
          ['page 2 of 3', {}, {}, 2, 2],
          [
            'every list filter',
            {
              status: 'active',
              will_renew: { $ne: true },
              tier_id: oid(0x102),
              user_id: { $in: [oid(0x202), oid(0x206), oid(0x201)] },
            },
            {
              status: 'active',
              renews: false,
              tierId: idAt(0x102),
              memberIds: [idAt(0x202), idAt(0x206), idAt(0x201)],
            },
            0,
            100,
          ],
          [
            'renews, and an empty member list',
            { will_renew: true, user_id: { $in: [] } },
            { renews: true, memberIds: [] },
            0,
            20,
          ],
          [
            // The clauses go out in the order the criteria give them.
            'a member list given before a status',
            { user_id: { $in: [oid(0x201), oid(0x202)] }, status: 'active' },
            { memberIds: [idAt(0x201), idAt(0x202)], status: 'active' },
            0,
            20,
          ],
        ] as Array<[string, Row, MembershipCriteria, number, number]>)(
          'the member list and its count, for %s',
          async (_label, filter, criteria, skip, limit) => {
            const before = await wire(
              () =>
                Promise.all([
                  main.list(filter, skip, limit),
                  main.listCount(filter),
                ]),
              { inAnyOrder: true },
            );
            const after = await wire(
              () =>
                Promise.all([
                  adapter().listNewestFirst(criteria, { skip, limit }),
                  adapter().countDocuments(criteria),
                ]),
              { inAnyOrder: true },
            );
            expect(after).toStrictEqual(before);
            expect(after.commands.length).toBeGreaterThanOrEqual(2);
          },
        );

        it.each([
          ['a Thai member, in Thailand', 0x201, ['TH']],
          ['a member with no market, in Vietnam', 0x204, ['VN']],
          ['a member no row has', 0x209, ['TH', 'VN']],
        ] as Array<[string, number, AdminCountrySet]>)(
          "a write's member check, for %s",
          async (_label, n, set) => {
            const before = await wire(async () =>
              Boolean(await main.memberInScope(oid(n), set)),
            );
            const after = await wire(() =>
              adapter().memberInMarkets(idAt(n), set),
            );
            expect(after).toStrictEqual(before);
            expect(after.commands).toHaveLength(1);
          },
        );

        it.each([
          ['to another tier', 0x201, 0x102],
          ['to the tier it is on', 0x201, 0x101],
          ['a null source', 0x202, 0x103],
          ['a RevenueCat membership', 0x204, 0x102],
          ['a member with no membership', 0x205, 0x102],
          ['a tier no row has', 0x201, 0x109],
        ])(
          'a tier change: the fence and the assignment, %s, in its run',
          async (_label, user, tierN) => {
            const userObjectId = oid(user);
            const tierObjectId = oid(tierN);
            // The server's clock differs between the two runs: read it as one
            // marker in both.
            const normalize = (text: string) =>
              text.replace(
                /"tier_assignment_started_at":(\{"\$date":"2026-1[12]-[^"]+"\}|"2026-1[12]-[^"]+")/g,
                '"tier_assignment_started_at":"<the server clock>"',
              );
            const before = await wire(
              () =>
                mainTransaction(async (session) => {
                  const fence = await tiers
                    .updateOne(
                      { _id: tierObjectId },
                      { $inc: { assignment_fence: 1 } },
                      { session, timestamps: false },
                    )
                    .exec();
                  const membership = await memberships
                    .findOneAndUpdate(
                      {
                        user_id: userObjectId,
                        source: { $in: ['admin', null] },
                      },
                      [
                        {
                          $set: {
                            tier_id: tierObjectId,
                            tier_assignment_started_at: {
                              $cond: [
                                { $eq: ['$tier_id', tierObjectId] },
                                '$tier_assignment_started_at',
                                '$$NOW',
                              ],
                            },
                          },
                        },
                      ],
                      {
                        returnDocument: 'after',
                        updatePipeline: true,
                        session,
                      },
                    )
                    .populate('tier_id', 'name price currency')
                    .lean()
                    .exec();
                  return { matched: fence.matchedCount, membership };
                }),
              { normalize },
            );
            const after = await wire(
              () =>
                transactions().run(async (tx) => ({
                  matched: await adapter().bumpAssignmentFence(idAt(tierN), tx),
                  membership: await adapter().assignTier(
                    idAt(user),
                    idAt(tierN),
                    tx,
                  ),
                })),
              { normalize },
            );
            expect(after).toStrictEqual(before);
            expect(after.commands.length).toBeGreaterThanOrEqual(3);
          },
        );

        it.each([
          ['an admin membership', 0x201],
          ['a RevenueCat membership', 0x204],
          ['a member with no membership', 0x205],
        ])(
          'a cancel and the managed-row check, for %s',
          async (_label, user) => {
            const before = await wire(async () => ({
              cancelled: await main.cancel(oid(user), 'Moved away'),
              managed: Boolean(await main.managed(oid(user))),
            }));
            const after = await wire(async () => ({
              cancelled: await adapter().cancel(
                idAt(user),
                'Moved away',
                new Date(),
              ),
              managed: await adapter().hasMembership(idAt(user)),
            }));
            expect(after).toStrictEqual(before);
            expect(after.commands).toHaveLength(2);
          },
        );
      });
    });
  },
);
