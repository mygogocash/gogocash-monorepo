import { randomUUID } from 'node:crypto';

import { ConflictException } from '@nestjs/common';
import mongoose, { type Connection, type Model, Types } from 'mongoose';

import {
  ADMIN_V2_MEMBER_MERGE_ACTIVITY_ACTION,
  adminV2MemberMergeFrozenMessage,
  type AdminV2MemberMergeResponse,
} from '@gogocash/contracts';

import { User, UserSchema } from 'src/user/schemas/user.schema';
import { Withdraw, WithdrawSchema } from 'src/withdraw/schemas/withdraw.schema';
import { AdminActivityService } from '../activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from '../activity/schemas/admin-activity-event.schema';
import {
  Membership,
  MembershipSchema,
} from '../membership/schemas/membership.schema';
import { MEMBER_MERGE_MOVE_FIELDS } from './member-merge-collection-inventory';
import type { MemberMergeMover } from './member-merge-movers';
import {
  MemberMergeRetryLaterException,
  runMemberMerge,
  type MemberMergeWriteDeps,
  type MemberMergeWriteInput,
} from './member-merge-write';
import {
  MEMBER_MERGE_ID_INDEX,
  MemberMerge,
  MemberMergeSchema,
} from './schemas/member-merge.schema';

const mongoTestUri = process.env.MONGO_TEST_URI;
const describeWithMongo = mongoTestUri ? describe : describe.skip;

const ALICE = new Types.ObjectId();
const BEN = new Types.ObjectId();
const KEPT = new Types.ObjectId();
const ACTOR = { id: 'admin-1', label: 'super.admin' };

/**
 * #4336 slice B1 against a real MongoDB replica set: what the in-memory fake
 * in `member-merge-write.spec.ts` can only emulate. The unique `merge_id`
 * index built by `createIndexes()`, an insert that races another open
 * transaction's insert of the same id (a WriteConflict, answered 503), the
 * per-member lock counters two merges write, and an abort that leaves no
 * record, pointer or activity entry. The movers claim every `move` field and
 * move nothing, so only the frame's own writes show.
 *
 * Runs only with MONGO_TEST_URI set (a replica set: transactions need one),
 * like the other `*.mongo.integration.spec.ts` files. CI does not set it.
 */
describeWithMongo(
  'member merge write frame on real Mongo (#4336 slice B1)',
  () => {
    let connection: Connection;
    let models: {
      users: Model<User>;
      merges: Model<MemberMerge>;
      withdraws: Model<Withdraw>;
      memberships: Model<Membership>;
      activity: Model<AdminActivityEvent>;
    };

    function deps(pause?: () => Promise<void>): MemberMergeWriteDeps {
      const movers: MemberMergeMover[] = [
        {
          fields: MEMBER_MERGE_MOVE_FIELDS,
          move: async () => {
            await pause?.();
            return {};
          },
        },
      ];
      return {
        connection,
        userModel: models.users,
        memberMergeModel: models.merges,
        withdrawModel: models.withdraws,
        membershipModel: models.memberships,
        adminActivity: new AdminActivityService(models.activity),
        movers,
      };
    }

    function input(overrides: Partial<MemberMergeWriteInput> = {}) {
      return {
        keptUserId: ALICE.toHexString(),
        closedUserId: BEN.toHexString(),
        reason: 'One person signed up twice.',
        mergeId: `merge-${randomUUID()}`,
        pictures: [],
        actor: ACTOR,
        ...overrides,
      };
    }

    async function settle<T>(promise: Promise<T>): Promise<T | Error> {
      try {
        return await promise;
      } catch (error) {
        return error as Error;
      }
    }

    const savedSwitch = process.env.MEMBER_MERGE_ENABLED;

    beforeAll(async () => {
      process.env.MEMBER_MERGE_ENABLED = '1';
      connection = await mongoose
        .createConnection(mongoTestUri as string, {
          dbName: `gogocash_member_merge_${randomUUID().replaceAll('-', '')}`,
        })
        .asPromise();
      models = {
        users: connection.model(User.name, UserSchema),
        merges: connection.model(MemberMerge.name, MemberMergeSchema),
        withdraws: connection.model(Withdraw.name, WithdrawSchema),
        memberships: connection.model(Membership.name, MembershipSchema),
        activity: connection.model(
          AdminActivityEvent.name,
          AdminActivityEventSchema,
        ),
      };
      // Collections exist before any transaction writes to them.
      await models.users.createCollection();
      await models.merges.createCollection();
      await models.withdraws.createCollection();
      await models.memberships.createCollection();
      await models.activity.createCollection();
    }, 30_000);

    afterAll(async () => {
      if (savedSwitch === undefined) delete process.env.MEMBER_MERGE_ENABLED;
      else process.env.MEMBER_MERGE_ENABLED = savedSwitch;
      if (!connection) return;
      await connection.dropDatabase();
      await connection.close();
    });

    beforeEach(async () => {
      await models.users.deleteMany({});
      await models.merges.deleteMany({});
      await models.withdraws.deleteMany({});
      await models.memberships.deleteMany({});
      await models.activity.deleteMany({});
      await models.users.collection.insertMany(
        [ALICE, BEN, KEPT].map((_id, index) => ({
          _id,
          id_firebase: `firebase-${_id.toHexString()}`,
          username: ['Alice Smith', 'Ben Lee', 'Kept Account'][index],
          market: 'TH',
          withdraw_lock_seq: 0,
          quest_task_award_lock_seq: 0,
        })),
      );
    });

    it('builds the unique merge_id index before the first claim', async () => {
      await runMemberMerge(deps(), input());
      const indexes = await models.merges.collection.indexes();
      expect(indexes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: MEMBER_MERGE_ID_INDEX,
            unique: true,
            key: { merge_id: 1 },
          }),
        ]),
      );
    });

    it('merges once: the record, the pointer, both lock counters and one activity entry', async () => {
      const answer = await runMemberMerge(
        deps(),
        input({ mergeId: 'merge-1' }),
      );
      expect(answer.duplicate).toBe(false);
      const ben = await models.users.findById(BEN).lean().exec();
      const alice = await models.users.findById(ALICE).lean().exec();
      expect(ben?.merged_into_user_id).toEqual(ALICE);
      expect(ben?.withdraw_lock_seq).toBe(1);
      expect(alice?.quest_task_award_lock_seq).toBe(1);
      expect(await models.merges.countDocuments({ status: 'done' })).toBe(1);
      expect(
        await models.activity.countDocuments({
          action: ADMIN_V2_MEMBER_MERGE_ACTIVITY_ACTION,
        }),
      ).toBe(1);
      const again = await runMemberMerge(deps(), input({ mergeId: 'merge-1' }));
      expect(again).toEqual({ ...answer, duplicate: true });
      expect(await models.activity.countDocuments({})).toBe(1);
    });

    it('a repeat of a running id meets the open transaction on the unique index: 503, then the replay', async () => {
      let open!: () => void;
      let reached!: () => void;
      const paused = new Promise<void>((resolve) => (reached = resolve));
      const held = new Promise<void>((resolve) => (open = resolve));
      const first = runMemberMerge(
        deps(async () => {
          reached();
          await held;
        }),
        input({ mergeId: 'merge-run' }),
      );
      await paused;
      const repeat = await settle(
        runMemberMerge(deps(), input({ mergeId: 'merge-run' })),
      );
      expect(repeat).toBeInstanceOf(MemberMergeRetryLaterException);
      open();
      const done = await first;
      expect(
        await runMemberMerge(deps(), input({ mergeId: 'merge-run' })),
      ).toEqual({ ...done, duplicate: true });
    }, 20_000);

    it('two merges touching one account: one goes through, the other is 503 and then already merged', async () => {
      let open!: () => void;
      let reached!: () => void;
      const paused = new Promise<void>((resolve) => (reached = resolve));
      const held = new Promise<void>((resolve) => (open = resolve));
      const first = runMemberMerge(
        deps(async () => {
          reached();
          await held;
        }),
        input(),
      );
      await paused;
      const opposite = input({
        keptUserId: BEN.toHexString(),
        closedUserId: ALICE.toHexString(),
      });
      const during = await settle(runMemberMerge(deps(), opposite));
      expect(during).toBeInstanceOf(MemberMergeRetryLaterException);
      open();
      await first;
      const retry = await settle(runMemberMerge(deps(), opposite));
      expect(retry).toBeInstanceOf(ConflictException);
      expect(await models.merges.countDocuments({})).toBe(1);
      expect(await models.activity.countDocuments({})).toBe(1);
    }, 20_000);

    it('two writes for one pair at the same moment: exactly one merge', async () => {
      const results = await Promise.all(
        Array.from({ length: 4 }, () =>
          settle(runMemberMerge(deps(), input())),
        ),
      );
      const merged = results.filter(
        (result) => !(result instanceof Error),
      ) as AdminV2MemberMergeResponse[];
      expect(merged).toHaveLength(1);
      expect(await models.merges.countDocuments({})).toBe(1);
      expect(await models.activity.countDocuments({})).toBe(1);
      const alice = await models.users.findById(ALICE).lean().exec();
      expect(alice?.withdraw_lock_seq).toBe(1);
    }, 20_000);

    it('a block found on the locked rows aborts everything: no record, no pointer, no counters, no entry', async () => {
      await models.users.updateOne(
        { _id: BEN },
        { $set: { wallet_frozen: true } },
      );
      const mergeId = 'merge-frozen';
      await expect(runMemberMerge(deps(), input({ mergeId }))).rejects.toThrow(
        adminV2MemberMergeFrozenMessage('Ben Lee'),
      );
      expect(await models.merges.countDocuments({ merge_id: mergeId })).toBe(0);
      const ben = await models.users.findById(BEN).lean().exec();
      expect(ben?.merged_into_user_id).toBeUndefined();
      expect(ben?.withdraw_lock_seq).toBe(0);
      expect(await models.activity.countDocuments({})).toBe(0);
      // The id was not reserved by the refusal (rule 3).
      await models.users.updateOne(
        { _id: BEN },
        { $set: { wallet_frozen: false } },
      );
      expect((await runMemberMerge(deps(), input({ mergeId }))).duplicate).toBe(
        false,
      );
    });
  },
);
