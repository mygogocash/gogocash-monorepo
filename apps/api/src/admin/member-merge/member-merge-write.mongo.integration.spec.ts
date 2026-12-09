import { randomUUID } from 'node:crypto';

import { ConflictException, ForbiddenException } from '@nestjs/common';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import mongoose, { type Connection, type Model, Types } from 'mongoose';

import {
  ADMIN_V2_MEMBER_MERGE_ACTIVITY_ACTION,
  ADMIN_V2_MEMBER_MERGE_REPLAY_OUT_OF_SCOPE_CODE,
  ADMIN_V2_MEMBER_MERGE_REPLAY_OUT_OF_SCOPE_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_RESULT_READ_ACTION,
  adminV2MemberMergeFrozenMessage,
  type AdminV2MemberMergeResponse,
} from '@gogocash/contracts';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import {
  MERGED_ACCOUNT_REFUSED_MESSAGE,
  NOT_MERGED,
  refuseIfMerged,
} from 'src/user/merged-account-lock';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { Withdraw, WithdrawSchema } from 'src/withdraw/schemas/withdraw.schema';
import { WithdrawService } from 'src/withdraw/withdraw.service';
import { MongoAdminActivityAdapter } from '../activity/admin-activity.mongo.adapter';
import { AdminActivityService } from '../activity/admin-activity.service';
import { AdminService } from '../admin.service';
import {
  WalletAdjustment,
  WalletAdjustmentSchema,
} from '../wallets/schemas/wallet-adjustment.schema';
import { commitWalletAdjustment } from '../wallets/wallet-adjustment-command';
import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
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
import { MongoMemberMergeWriteAdapter } from './member-merge-write.mongo.adapter';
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
      adjustments: Model<WalletAdjustment>;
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
        writePort: new MongoMemberMergeWriteAdapter(
          models.users,
          models.merges,
          models.withdraws,
          models.memberships,
        ),
        transactions: new MongoTransactionAdapter(connection),
        memberMergeModel: models.merges,
        adminActivity: new AdminActivityService(
          new MongoAdminActivityAdapter(models.activity),
        ),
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
        // The write has no default scope (#5601 follow-up 21).
        access: HQ_ACCESS,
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
        adjustments: connection.model(
          WalletAdjustment.name,
          WalletAdjustmentSchema,
        ),
      };
      // Collections exist before any transaction writes to them.
      await models.users.createCollection();
      await models.merges.createCollection();
      await models.withdraws.createCollection();
      await models.memberships.createCollection();
      await models.activity.createCollection();
      await models.adjustments.createCollection();
      // #5199 review L3: Mongoose builds each model's indexes in the
      // background (autoIndex). A build still running when the first test
      // writes is a catalog change: the merge's lock got WriteConflict 112
      // ("being changed", 503) on a fresh database. Wait for every build.
      await Promise.all(Object.values(models).map((model) => model.init()));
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
      await models.adjustments.deleteMany({});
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
      // #5601 follow-up 22: the replay writes no second merge entry, only
      // one personal-data read row.
      expect(
        await models.activity.countDocuments({
          action: ADMIN_V2_MEMBER_MERGE_ACTIVITY_ACTION,
        }),
      ).toBe(1);
      expect(await models.activity.countDocuments({})).toBe(2);
    });

    /**
     * #5601 follow-up 22 through the real `AdminActivityService`: the read
     * action must be registered (an unregistered one throws), the row is a
     * read with its expiry, and it names both members and nothing else.
     */
    describe('a replay of a finished mergeId (#5601 follow-up 22)', () => {
      const thailand: AdminGeoAccess = {
        scope: { kind: 'country', countryCodes: ['TH'] },
        countrySet: ['TH'],
      };
      const vietnam: AdminGeoAccess = {
        scope: { kind: 'country', countryCodes: ['VN'] },
        countrySet: ['VN'],
      };
      /** The merge went through, so the 403 is coded (review L1 on #5671). */
      const expectReplayWithheld = (failure: unknown) => {
        expect(failure).toBeInstanceOf(ForbiddenException);
        expect((failure as ForbiddenException).getResponse()).toEqual({
          code: ADMIN_V2_MEMBER_MERGE_REPLAY_OUT_OF_SCOPE_CODE,
          message: ADMIN_V2_MEMBER_MERGE_REPLAY_OUT_OF_SCOPE_MESSAGE,
        });
      };

      it('writes one personal-data read row naming both members, then answers', async () => {
        const answer = await runMemberMerge(
          deps(),
          input({ mergeId: 'merge-read' }),
        );
        const again = await runMemberMerge(
          deps(),
          input({ mergeId: 'merge-read', access: thailand }),
        );
        expect(again).toEqual({ ...answer, duplicate: true });
        const reads = await models.activity.collection
          .find({ access_kind: 'read' })
          .toArray();
        expect(reads).toHaveLength(1);
        expect(reads[0]).toMatchObject({
          actor_type: 'admin',
          actor_id: 'admin-1',
          action: ADMIN_V2_MEMBER_MERGE_RESULT_READ_ACTION,
          entity_type: 'user',
          entity_id: ALICE.toHexString(),
          metadata: {
            result_count: 2,
            subject_ids: [ALICE.toHexString(), BEN.toHexString()],
          },
        });
        expect(reads[0].expire_at).toBeInstanceOf(Date);
        const stored = JSON.stringify(reads[0]);
        for (const data of ['Alice Smith', 'Ben Lee', 'One person signed']) {
          expect(stored).not.toContain(data);
        }
      });

      it("coded 403 to an admin outside the stored pair's markets, with no read row", async () => {
        await runMemberMerge(deps(), input({ mergeId: 'merge-scope' }));
        const failure = await settle(
          runMemberMerge(
            deps(),
            input({ mergeId: 'merge-scope', access: vietnam }),
          ),
        );
        expectReplayWithheld(failure);
        expect(
          await models.activity.countDocuments({ access_kind: 'read' }),
        ).toBe(0);
      });

      it('coded 403 once the closed account is outside the admin markets, read from the stored row', async () => {
        await runMemberMerge(deps(), input({ mergeId: 'merge-moved' }));
        await models.users.collection.updateOne(
          { _id: BEN },
          { $set: { market: 'VN' } },
        );
        const failure = await settle(
          runMemberMerge(
            deps(),
            input({ mergeId: 'merge-moved', access: thailand }),
          ),
        );
        expectReplayWithheld(failure);
        expect(
          await models.activity.countDocuments({ access_kind: 'read' }),
        ).toBe(0);
      });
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

    /**
     * #5199 review M2 (the money reviewer's probe P1): a money write that
     * races a merge waits for it on the per-member lock, and once the merge
     * has committed its retry must be refused, never land on the closed
     * account. Holds the merge open between its lock and its commit.
     */
    describe('money writes that race a merge (#5199 review M2)', () => {
      function heldMerge() {
        let open!: () => void;
        let reached!: () => void;
        const paused = new Promise<void>((resolve) => (reached = resolve));
        const held = new Promise<void>((resolve) => (open = resolve));
        const merge = runMemberMerge(
          deps(async () => {
            reached();
            await held;
          }),
          input(),
        );
        return { merge, paused, open };
      }

      it('a withdrawal-style transaction on the closed account is refused after the merge commits; no withdrawal lands on it', async () => {
        const { merge, paused, open } = heldMerge();
        await paused;

        // runSerializedWithdraw's lock, as in withdraw.service.ts.
        const session = await connection.startSession();
        let attempts = 0;
        const withdrawal = (async () => {
          try {
            await session.withTransaction(async () => {
              attempts += 1;
              const locked = await models.users.findOneAndUpdate(
                { _id: BEN, wallet_frozen: { $ne: true }, ...NOT_MERGED },
                { $inc: { withdraw_lock_seq: 1 } },
                { session },
              );
              if (!locked) {
                await refuseIfMerged(models.users, BEN, session);
                throw new Error('member not found');
              }
              await models.withdraws.collection.insertOne(
                { user_id: BEN, status: 'pending', amount_total: 100 },
                { session },
              );
            });
            return 'committed';
          } catch (error) {
            return error as Error;
          } finally {
            await session.endSession();
          }
        })();

        // While the merge holds the lock, the withdrawal waits and retries.
        await new Promise((resolve) => setTimeout(resolve, 500));
        const attemptsWhileHeld = attempts;
        open();
        expect((await merge).duplicate).toBe(false);
        const outcome = await withdrawal;

        expect(attemptsWhileHeld).toBeGreaterThanOrEqual(1);
        expect(outcome).toEqual(
          new ConflictException(MERGED_ACCOUNT_REFUSED_MESSAGE),
        );
        expect(await models.withdraws.countDocuments({ user_id: BEN })).toBe(0);
        const ben = await models.users.findById(BEN).lean().exec();
        expect(ben?.merged_into_user_id).toEqual(ALICE);
        // Only the merge's own lock bump; the refused write left none.
        expect(ben?.withdraw_lock_seq).toBe(1);
      }, 30_000);

      describe('the classic payout approval (#5441)', () => {
        // PATCH /admin/update-request-withdraw, the real AdminService on the
        // real models. Its other collaborators are stubs: approving a legacy
        // `completed` row sends no notice and records no analytics.
        async function adminService(): Promise<AdminService> {
          const moduleRef = await Test.createTestingModule({
            providers: [
              AdminService,
              { provide: getModelToken(User.name), useValue: models.users },
              {
                provide: getModelToken(Withdraw.name),
                useValue: models.withdraws,
              },
              { provide: getConnectionToken(), useValue: connection },
              {
                provide: AdminActivityService,
                useValue: new AdminActivityService(
                  new MongoAdminActivityAdapter(models.activity),
                ),
              },
            ],
          })
            .useMocker(() => ({}))
            .compile();
          return moduleRef.get(AdminService);
        }

        // This harness's movers move nothing, so the row still names the
        // closed account after the merge, as a row whose `user_id` the
        // production mover cannot match would. `completed`, the legacy
        // spelling of a settled payout, may still be approved.
        async function legacyCompletedTransfer(owner: Types.ObjectId) {
          const _id = new Types.ObjectId();
          await models.withdraws.collection.insertOne({
            _id,
            user_id: owner,
            method: 'bank_transfer',
            status: 'completed',
            slip_file: 'withdraw-slips/legacy-slip.png',
            amount_total: 100,
            amount_net: 100,
            currency: 'THB',
          });
          return _id;
        }

        function approve(service: AdminService, withdrawId: Types.ObjectId) {
          return settle(
            service.updateRequestWithdraw(
              { id: withdrawId.toHexString(), status: 'approved' } as never,
              undefined as never,
              {
                id: 'admin-2',
                label: 'Approver',
                email: 'approver@gogocash.co',
              } as never,
              HQ_ACCESS,
            ),
          );
        }

        const savedWithdrawals = process.env.WITHDRAWALS_ENABLED;
        const savedSettlements = process.env.WITHDRAWAL_SETTLEMENTS_ENABLED;
        beforeEach(() => {
          process.env.WITHDRAWALS_ENABLED = 'true';
          delete process.env.WITHDRAWAL_SETTLEMENTS_ENABLED;
        });
        afterEach(() => {
          if (savedWithdrawals === undefined)
            delete process.env.WITHDRAWALS_ENABLED;
          else process.env.WITHDRAWALS_ENABLED = savedWithdrawals;
          if (savedSettlements === undefined)
            delete process.env.WITHDRAWAL_SETTLEMENTS_ENABLED;
          else process.env.WITHDRAWAL_SETTLEMENTS_ENABLED = savedSettlements;
        });

        it("an approval of the closed account's transfer is refused after the merge commits; nothing is approved", async () => {
          const withdrawId = await legacyCompletedTransfer(BEN);
          const service = await adminService();
          const { merge, paused, open } = heldMerge();
          await paused;

          const approval = approve(service, withdrawId);
          // While the merge holds BEN's row, the approval waits and retries.
          await new Promise((resolve) => setTimeout(resolve, 500));
          open();
          expect((await merge).duplicate).toBe(false);

          const outcome = await approval;
          const row = await models.withdraws.collection.findOne({
            _id: withdrawId,
          });
          expect(row?.status).toBe('completed');
          expect(outcome).toBeInstanceOf(ConflictException);
          expect((outcome as Error).message).toBe(
            MERGED_ACCOUNT_REFUSED_MESSAGE,
          );
          const ben = await models.users.findById(BEN).lean().exec();
          expect(ben?.merged_into_user_id).toEqual(ALICE);
          // Only the merge's own lock bump; the refused approval left none.
          expect(ben?.withdraw_lock_seq).toBe(1);
        }, 30_000);

        it('control: the same approval on an open account goes through', async () => {
          const withdrawId = await legacyCompletedTransfer(KEPT);

          const outcome = await approve(await adminService(), withdrawId);

          expect(outcome).not.toBeInstanceOf(Error);
          const row = await models.withdraws.collection.findOne({
            _id: withdrawId,
          });
          expect(row?.status).toBe('approved');
          const kept = await models.users.findById(KEPT).lean().exec();
          expect(kept?.withdraw_lock_seq).toBe(1);
        }, 30_000);
      });

      it('a wallet adjustment (commitWalletAdjustment) on the closed account is refused after the merge commits; no credit lands on it', async () => {
        const { merge, paused, open } = heldMerge();
        await paused;

        const adjustment = commitWalletAdjustment(
          {
            userModel: models.users,
            walletAdjustmentModel: models.adjustments,
            connection,
            adminActivity: new AdminActivityService(
              new MongoAdminActivityAdapter(models.activity),
            ),
          },
          {
            userId: BEN.toHexString(),
            effect: {
              type: 'credit',
              amount: 50,
              currency: 'THB',
              reason: 'Order not tracked',
            },
            actor: ACTOR,
            idempotencyKey: `adjust-${randomUUID()}`,
            activity: (adjustmentId) => ({
              actor_type: 'admin',
              actor_id: ACTOR.id,
              actor_label: ACTOR.label,
              action: 'wallet.adjusted',
              entity_type: 'user',
              entity_id: adjustmentId,
              summary: 'Adjusted a wallet',
              metadata: {},
            }),
          },
        ).then(
          () => 'committed' as const,
          (error: unknown) => error as Error,
        );

        await new Promise((resolve) => setTimeout(resolve, 500));
        open();
        await merge;

        expect(await adjustment).toEqual(
          new ConflictException(MERGED_ACCOUNT_REFUSED_MESSAGE),
        );
        expect(await models.adjustments.countDocuments({})).toBe(0);
        expect(
          await models.activity.countDocuments({ action: 'wallet.adjusted' }),
        ).toBe(0);
      }, 30_000);

      it('control: a money write on the KEPT account after the merge still goes through', async () => {
        await runMemberMerge(deps(), input());
        const session = await connection.startSession();
        try {
          await session.withTransaction(async () => {
            const locked = await models.users.findOneAndUpdate(
              { _id: ALICE, ...NOT_MERGED },
              { $inc: { withdraw_lock_seq: 1 } },
              { session },
            );
            expect(locked).not.toBeNull();
          });
        } finally {
          await session.endSession();
        }
        const alice = await models.users.findById(ALICE).lean().exec();
        expect(alice?.withdraw_lock_seq).toBe(2);
      });
    });

    /**
     * #5199 review round 2, F2: the real `WithdrawService.runSerializedWithdraw`
     * on the real `UserSchema`. `merged_into_user_id` is an ObjectId path, so
     * a hydrated read drops a stored value that is not an id; the merged check
     * reads lean, so every stored pointer gets the merged 409, never the
     * "wallet frozen" 403, and the withdrawal's work never runs.
     */
    describe('the withdrawal lock on a merged account (#5199 round 2)', () => {
      function withdrawService(): {
        runSerializedWithdraw: (
          userId: string,
          work: () => Promise<string>,
        ) => Promise<string>;
      } {
        const unused = {} as never;
        return new WithdrawService(
          models.users as never,
          unused, // withdraw
          unused, // feeRate
          unused, // offer
          unused, // conversion
          unused, // rewardList
          unused, // quest
          unused, // withdrawMethod
          unused, // userMyCashback
          unused, // withdrawFeeCoupon
          unused, // withdrawFeeCouponRedemption
          unused, // gogopassBenefitRedemption
          unused, // membership
          unused, // walletAdjustment
          unused, // involveService
          unused, // pointService
          connection as never,
          unused, // adminActivity
          unused, // notifications
          unused, // opsAlerts
          unused, // revenueCatOptions
          unused, // gogopassIndexReadiness
          unused, // marketAvailability
        ) as never;
      }

      it.each([
        ['an id', () => ALICE],
        ['a blank', () => ''],
        ['a string that is not an id', () => 'not-an-id'],
        ['false', () => false],
        ['zero', () => 0],
        ['an object', () => ({})],
      ])(
        'a pointer that is %s is refused with the merged 409, not the frozen 403, and nothing runs',
        async (_label, pointer) => {
          await models.users.collection.updateOne(
            { _id: BEN },
            { $set: { merged_into_user_id: pointer() } },
          );
          const work = jest.fn(async () => 'ran');

          const outcome = await settle(
            withdrawService().runSerializedWithdraw(BEN.toHexString(), work),
          );

          expect(outcome).toEqual(
            new ConflictException(MERGED_ACCOUNT_REFUSED_MESSAGE),
          );
          expect(work).not.toHaveBeenCalled();
          const ben = await models.users.collection.findOne({ _id: BEN });
          expect(ben?.withdraw_lock_seq).toBe(0);
        },
      );

      it('control: a frozen wallet with no pointer still gets the frozen 403, and an open one runs', async () => {
        await models.users.collection.updateOne(
          { _id: BEN },
          { $set: { wallet_frozen: true } },
        );
        const work = jest.fn(async () => 'ran');
        const frozen = await settle(
          withdrawService().runSerializedWithdraw(BEN.toHexString(), work),
        );
        expect(frozen).toMatchObject({ status: 403 });
        expect(work).not.toHaveBeenCalled();

        expect(
          await withdrawService().runSerializedWithdraw(
            ALICE.toHexString(),
            work,
          ),
        ).toBe('ran');
      });
    });
  },
);
