import { readFileSync } from 'node:fs';
import path from 'node:path';

import { cutMoneyToMinor } from '@gogocash/contracts';
import { ConflictException } from '@nestjs/common';
import mongoose, { type Connection, type Model, Types } from 'mongoose';

import { MongoAdminActivityAdapter } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from 'src/admin/activity/schemas/admin-activity-event.schema';
import {
  MongoTransactionAdapter,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import { ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY } from './account-closure-payout';
import {
  ACCOUNT_CLOSURE_PAYOUT_CANCELLED_REASON,
  type AccountClosurePayoutCancelDeps,
  type AccountClosurePayoutCancelOutcome,
  rejectPendingAccountClosurePayout,
} from './account-closure-payout-cancel';
import { MongoAccountClosurePayoutAdapter } from './account-closure-payout.mongo.adapter';
import {
  GoGoPassBenefitRedemption,
  GoGoPassBenefitRedemptionSchema,
} from './schemas/gogopass-benefit-redemption.schema';
import {
  WithdrawFeeCouponRedemption,
  WithdrawFeeCouponRedemptionSchema,
} from './schemas/withdraw-fee-coupon-redemption.schema';
import {
  WithdrawFeeCoupon,
  WithdrawFeeCouponSchema,
} from './schemas/withdraw-fee-coupon.schema';
import { Withdraw, WithdrawSchema } from './schemas/withdraw.schema';

/**
 * #6405 Part 20b, PR B: the money pass conditions of the cancel's move behind
 * AccountClosurePayoutPort and TransactionPort, on a REAL replica set, with
 * the schema indexes built.
 *
 * - Races, forced with a barrier, never by timing: the member's cancel against
 *   the daily sweep; the cancel against an accountant who moves the payout
 *   (the compare-and-set) or its MyCashback half (the halves write) while the
 *   cancel's run is open. Exactly one side's write lands.
 * - Idempotency: the same reject twice, and the sweep after it, change the
 *   state once.
 * - Rollback: a run that fails after the compare-and-set and the halves write
 *   matched leaves no status, no half, no member-lock bump and no activity
 *   row.
 * - Minor units: a reject leaves `amount_net`, `amount_total` and
 *   `withdraw_fee_final` as stored, in value, minor units and BSON type, for
 *   each 2-decimal vector of `packages/contracts/src/money-vectors.json`.
 *
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback replica set URI (run it
 * with `npm run test:mongo -w gogocash-api -- <this file>`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

/** Untyped on purpose: tsc stays fast and the cases assert plain values. */
type AnyModel = Model<any>;
type Row = Record<string, unknown>;
type Store = AccountClosurePayoutCancelDeps['store'];
type StoreMethod = keyof Store;

const HALF_CONFLICT =
  'A MyCashback half of the closure payout is not in the same state, so it was not cancelled.';

/**
 * A barrier for the first `parties` arrivals: each waits until all of them
 * have arrived. A later arrival (a retried run) passes at once.
 */
function barrier(parties: number): { arrive: () => Promise<void> } {
  let arrived = 0;
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return {
    async arrive() {
      arrived += 1;
      if (arrived === parties) open();
      if (arrived <= parties) await opened;
    },
  };
}

type Vector = { input: string; minor?: number; listed?: unknown };
type VectorGroup = { name: string; scale: number; vectors: Vector[] };

/** The 2-decimal money vectors the rule computes (none of the listed ones). */
function twoDecimalVectors(): Array<Vector & { group: string }> {
  const file = JSON.parse(
    readFileSync(
      path.join(
        __dirname,
        '../../../../packages/contracts/src/money-vectors.json',
      ),
      'utf8',
    ),
  ) as { groups: VectorGroup[] };
  return file.groups
    .filter((group) => group.scale === 2)
    .flatMap((group) =>
      group.vectors
        .filter((vector) => !vector.listed)
        .map((vector) => ({ ...vector, group: group.name })),
    );
}

/** The minor units of an amount, `-0` read as 0. */
const minorOf = (amount: unknown): number =>
  cutMoneyToMinor(amount as number) + 0;

describeLocalMongo(
  'account closure payout cancel money pass conditions on real MongoDB (#6405 Part 20b)',
  () => {
    jest.setTimeout(120_000);
    const database = `closure_cancel_money_${process.pid}_${Date.now()}`;
    const savedBrake = process.env.WITHDRAWALS_ENABLED;
    let connection: Connection;
    let withdrawModel: AnyModel;
    let activityModel: AnyModel;
    let userModel: AnyModel;
    let transactions: MongoTransactionAdapter;
    let adapter: MongoAccountClosurePayoutAdapter;
    let adminActivity: AdminActivityService;
    let releaseModels: Pick<
      AccountClosurePayoutCancelDeps,
      | 'goGoPassBenefitRedemptionModel'
      | 'withdrawFeeCouponRedemptionModel'
      | 'withdrawFeeCouponModel'
    >;

    beforeAll(async () => {
      // The daily sweep's run reads the master brake last: pinned on.
      process.env.WITHDRAWALS_ENABLED = 'true';
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      const hello = await connection.db.admin().command({ hello: 1 });
      if (connection.db.databaseName !== database || !hello.setName) {
        throw new Error(
          'This suite needs a loopback replica set and its own database.',
        );
      }
      withdrawModel = connection.model(
        Withdraw.name,
        WithdrawSchema,
      ) as AnyModel;
      activityModel = connection.model(
        AdminActivityEvent.name,
        AdminActivityEventSchema,
      ) as AnyModel;
      userModel = connection.model(User.name, UserSchema) as AnyModel;
      const gogopass = connection.model(
        GoGoPassBenefitRedemption.name,
        GoGoPassBenefitRedemptionSchema,
      );
      const couponRedemptions = connection.model(
        WithdrawFeeCouponRedemption.name,
        WithdrawFeeCouponRedemptionSchema,
      );
      const coupons = connection.model(
        WithdrawFeeCoupon.name,
        WithdrawFeeCouponSchema,
      );
      for (const model of Object.values(connection.models)) {
        await connection.createCollection(model.collection.collectionName);
      }
      // The schema indexes, built before any case: the member and the
      // closure payout keys are unique as they are in production.
      await userModel.createIndexes();
      await withdrawModel.createIndexes();
      await activityModel.createIndexes();
      transactions = new MongoTransactionAdapter(connection);
      adapter = new MongoAccountClosurePayoutAdapter(
        userModel as never,
        withdrawModel as never,
        {} as never,
      );
      adminActivity = new AdminActivityService(
        new MongoAdminActivityAdapter(activityModel as never),
      );
      releaseModels = {
        goGoPassBenefitRedemptionModel: gogopass as never,
        withdrawFeeCouponRedemptionModel: couponRedemptions as never,
        withdrawFeeCouponModel: coupons as never,
      };
    });

    beforeEach(async () => {
      await withdrawModel.deleteMany({});
      await activityModel.deleteMany({});
      await userModel.deleteMany({});
    });

    afterAll(async () => {
      if (savedBrake === undefined) delete process.env.WITHDRAWALS_ENABLED;
      else process.env.WITHDRAWALS_ENABLED = savedBrake;
      if (!connection) return;
      try {
        await connection.dropDatabase();
      } finally {
        await connection.close();
      }
    });

    /**
     * The real adapter, with `before` and `after` steps run around the
     * methods named, and every answer of each method kept in `answers`.
     */
    function storeWith(
      hooks: Partial<
        Record<
          StoreMethod,
          { before?: () => Promise<void>; after?: () => Promise<void> }
        >
      > = {},
    ): { store: Store; answers: Partial<Record<StoreMethod, unknown[]>> } {
      const answers: Partial<Record<StoreMethod, unknown[]>> = {};
      const store = {} as Record<StoreMethod, unknown>;
      const methods: StoreMethod[] = [
        'assertWriteFence',
        'closurePayoutsInTransaction',
        'lockMemberWithNoDeletion',
        'rejectClosurePayoutInStatus',
        'liveHalvesOf',
        'rejectLiveHalvesInStatus',
      ];
      for (const method of methods) {
        store[method] = async (...args: unknown[]) => {
          await hooks[method]?.before?.();
          const answer = await (
            adapter[method] as (...a: unknown[]) => Promise<unknown>
          ).apply(adapter, args);
          (answers[method] ??= []).push(answer);
          await hooks[method]?.after?.();
          return answer;
        };
      }
      return { store: store as unknown as Store, answers };
    }

    function depsOver(
      store: Store,
      activity: Pick<
        AdminActivityService,
        'appendRequiredInTx'
      > = adminActivity,
    ): AccountClosurePayoutCancelDeps {
      return {
        store,
        transactions,
        adminActivity: activity,
        ...releaseModels,
        // The cancel calls only appendRequiredInTx of the full service.
      } as unknown as AccountClosurePayoutCancelDeps;
    }

    let firebaseSeq = 0;

    /** A member whose deletion was cancelled, and their pending closure payout with one live MyCashback half. */
    async function file(
      amounts: Row = {
        amount_net: 1234.56,
        amount_total: 1250.06,
        withdraw_fee_final: 15.5,
      },
    ): Promise<{
      member: Types.ObjectId;
      payout: Types.ObjectId;
      half: Types.ObjectId;
    }> {
      const member = new Types.ObjectId();
      const payout = new Types.ObjectId();
      const half = new Types.ObjectId();
      firebaseSeq += 1;
      await userModel.collection.insertOne({
        _id: member,
        id_firebase: `fb-money-${firebaseSeq}`,
        market: 'TH',
        withdraw_lock_seq: 3,
        deletion_requested_at: null,
        anonymized_at: null,
      });
      await withdrawModel.collection.insertOne({
        _id: payout,
        user_id: member,
        idempotency_key: ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY,
        method: 'bank_transfer',
        status: 'pending',
        currency: 'THB',
        account_closure_payout: true,
        ...amounts,
      });
      await withdrawModel.collection.insertOne({
        _id: half,
        user_id: member,
        parent_withdraw_id: payout,
        mycashback_voided_at: null,
        method: 'bank_transfer',
        status: 'pending',
        currency: 'THB',
        amount_total: 100.25,
      });
      return { member, payout, half };
    }

    const rowOf = async (model: AnyModel, id: Types.ObjectId): Promise<Row> =>
      (await model.collection.findOne({ _id: id })) as Row;

    /** Every row of the three collections the cancel writes, in `_id` order. */
    async function everything(): Promise<Row> {
      const all = (model: AnyModel) =>
        model.collection.find({}).sort({ _id: 1 }).toArray();
      return {
        users: await all(userModel),
        withdraws: await all(withdrawModel),
        activity: await all(activityModel),
      };
    }

    /** Counts each attempt of a run: the fence is the first call of each. */
    const attempts = (answers: Partial<Record<StoreMethod, unknown[]>>) =>
      answers.assertWriteFence?.length ?? 0;

    // --- (a) races, forced ---------------------------------------------

    it('the cancel and the daily sweep both read the payout pending > one rejects, the other answers already_released; one activity row, one lock bump', async () => {
      const { member, payout, half } = await file();
      const bothRead = barrier(2);
      const cancel = storeWith({
        closurePayoutsInTransaction: { after: () => bothRead.arrive() },
      });
      const sweep = storeWith({
        closurePayoutsInTransaction: { after: () => bothRead.arrive() },
      });

      const outcomes = await Promise.all([
        rejectPendingAccountClosurePayout(
          depsOver(cancel.store),
          member.toHexString(),
          'cancel',
        ),
        rejectPendingAccountClosurePayout(
          depsOver(sweep.store),
          member.toHexString(),
          'daily_sweep',
        ),
      ]);

      // Both first attempts read it pending: the race was forced.
      for (const side of [cancel, sweep]) {
        expect(side.answers.closurePayoutsInTransaction?.[0]).toEqual([
          expect.objectContaining({ status: 'pending' }),
        ]);
      }
      const rejected: AccountClosurePayoutCancelOutcome = {
        kind: 'rejected',
        withdrawId: String(payout),
        companions: 1,
      };
      const released: AccountClosurePayoutCancelOutcome = {
        kind: 'already_released',
        status: 'rejected',
      };
      expect(
        [...outcomes].sort((a, b) => a.kind.localeCompare(b.kind)),
      ).toStrictEqual([released, rejected]);
      // The loser ran again after the winner's commit.
      const loser = outcomes[0].kind === 'rejected' ? sweep : cancel;
      expect(attempts(loser.answers)).toBeGreaterThanOrEqual(2);
      expect(loser.answers.rejectClosurePayoutInStatus ?? []).toHaveLength(0);

      expect((await rowOf(userModel, member)).withdraw_lock_seq).toBe(4);
      expect(await rowOf(withdrawModel, payout)).toMatchObject({
        status: 'rejected',
        rejection_reason: ACCOUNT_CLOSURE_PAYOUT_CANCELLED_REASON,
      });
      expect((await rowOf(withdrawModel, half)).status).toBe('rejected');
      const activity = await activityModel.collection.find({}).toArray();
      expect(activity).toHaveLength(1);
      expect(activity[0]).toMatchObject({
        entity_id: String(payout),
        metadata: {
          from: 'pending',
          to: 'rejected',
          companion_status_changes: 1,
          source: outcomes[0].kind === 'rejected' ? 'cancel' : 'daily_sweep',
        },
      });
    });

    it('an accountant approves the payout after the cancel locked the member and before its compare-and-set > the approval stands, the cancel answers left and writes nothing', async () => {
      const { member, payout, half } = await file();
      const approved = { done: false };
      const cancel = storeWith({
        rejectClosurePayoutInStatus: {
          before: async () => {
            if (approved.done) return;
            approved.done = true;
            // The accountant's own run commits first.
            await transactions.run(async (tx) => {
              const moved = await withdrawModel.collection.updateOne(
                { _id: payout, status: 'pending' },
                { $set: { status: 'approved' } },
                { session: mongoSessionOf(tx) },
              );
              expect(moved.modifiedCount).toBe(1);
            });
          },
        },
      });

      await expect(
        rejectPendingAccountClosurePayout(
          depsOver(cancel.store),
          member.toHexString(),
        ),
      ).resolves.toStrictEqual({ kind: 'left', status: 'approved' });

      // The first attempt locked the member and met the approval at the
      // compare-and-set; the run aborted and ran again.
      expect(cancel.answers.lockMemberWithNoDeletion?.[0]).toStrictEqual({
        _id: member,
      });
      expect(attempts(cancel.answers)).toBe(2);
      expect(cancel.answers.rejectClosurePayoutInStatus ?? []).toHaveLength(0);
      const stored = await rowOf(withdrawModel, payout);
      expect(stored.status).toBe('approved');
      expect(stored).not.toHaveProperty('rejection_reason');
      expect((await rowOf(withdrawModel, half)).status).toBe('pending');
      expect((await rowOf(userModel, member)).withdraw_lock_seq).toBe(3);
      expect(await activityModel.countDocuments({})).toBe(0);
    });

    it('an accountant approves the MyCashback half after the cancel rejected the payout and before its halves write > the approval stands, the cancel is refused and nothing of it commits', async () => {
      const { member, payout, half } = await file();
      const approved = { done: false };
      const cancel = storeWith({
        rejectLiveHalvesInStatus: {
          before: async () => {
            if (approved.done) return;
            approved.done = true;
            const moved = await withdrawModel.collection.updateOne(
              { _id: half, status: 'pending' },
              { $set: { status: 'approved' } },
            );
            expect(moved.modifiedCount).toBe(1);
          },
        },
      });

      await expect(
        rejectPendingAccountClosurePayout(
          depsOver(cancel.store),
          member.toHexString(),
        ),
      ).rejects.toThrow(new ConflictException(HALF_CONFLICT));

      // The first attempt's compare-and-set matched; the halves write met
      // the approval, the run ran again, and saw the half approved.
      expect(cancel.answers.rejectClosurePayoutInStatus).toStrictEqual([
        true,
        true,
      ]);
      expect(cancel.answers.liveHalvesOf?.[1]).toStrictEqual([
        { _id: half, status: 'approved' },
      ]);
      expect(cancel.answers.rejectLiveHalvesInStatus ?? []).toHaveLength(0);
      const stored = await rowOf(withdrawModel, payout);
      expect(stored.status).toBe('pending');
      expect(stored).not.toHaveProperty('rejection_reason');
      expect((await rowOf(withdrawModel, half)).status).toBe('approved');
      expect((await rowOf(userModel, member)).withdraw_lock_seq).toBe(3);
      expect(await activityModel.countDocuments({})).toBe(0);
    });

    // --- (b) idempotency -----------------------------------------------

    it('the same reject twice, and the daily sweep after it, change the state once', async () => {
      const { member, payout, half } = await file();
      const deps = depsOver(storeWith().store);

      await expect(
        rejectPendingAccountClosurePayout(deps, member.toHexString()),
      ).resolves.toStrictEqual({
        kind: 'rejected',
        withdrawId: String(payout),
        companions: 1,
      });
      const once = await everything();
      expect((await rowOf(userModel, member)).withdraw_lock_seq).toBe(4);
      expect((await rowOf(withdrawModel, payout)).status).toBe('rejected');
      expect((await rowOf(withdrawModel, half)).status).toBe('rejected');
      expect(await activityModel.countDocuments({})).toBe(1);

      for (const source of ['cancel', 'daily_sweep'] as const) {
        await expect(
          rejectPendingAccountClosurePayout(deps, member.toHexString(), source),
        ).resolves.toStrictEqual({
          kind: 'already_released',
          status: 'rejected',
        });
      }
      expect(await everything()).toStrictEqual(once);
    });

    // --- (c) rollback ----------------------------------------------------

    it('the activity row fails after the compare-and-set, the halves write and the row itself were written > nothing of the run commits', async () => {
      const { member } = await file();
      const before = await everything();
      const failure = new Error('the activity log refused the row');
      const appended: unknown[] = [];
      const failingActivity: Pick<AdminActivityService, 'appendRequiredInTx'> =
        {
          appendRequiredInTx: async (event, tx) => {
            appended.push(await adminActivity.appendRequiredInTx(event, tx));
            throw failure;
          },
        };
      const cancel = storeWith();

      await expect(
        rejectPendingAccountClosurePayout(
          depsOver(cancel.store, failingActivity),
          member.toHexString(),
        ),
      ).rejects.toBe(failure);

      // Every write matched before the failure.
      expect(cancel.answers.lockMemberWithNoDeletion).toStrictEqual([
        { _id: member },
      ]);
      expect(cancel.answers.rejectClosurePayoutInStatus).toStrictEqual([true]);
      expect(cancel.answers.rejectLiveHalvesInStatus).toStrictEqual([1]);
      expect(appended).toHaveLength(1);
      // No status, no half, no lock bump, no activity row.
      expect(await everything()).toStrictEqual(before);
    });

    it('a MyCashback half in another state is refused after the compare-and-set matched > nothing of the run commits', async () => {
      const { member, half } = await file();
      await withdrawModel.collection.updateOne(
        { _id: half },
        { $set: { status: 'approved' } },
      );
      const before = await everything();
      const cancel = storeWith();

      await expect(
        rejectPendingAccountClosurePayout(
          depsOver(cancel.store),
          member.toHexString(),
        ),
      ).rejects.toThrow(new ConflictException(HALF_CONFLICT));

      expect(cancel.answers.lockMemberWithNoDeletion).toStrictEqual([
        { _id: member },
      ]);
      expect(cancel.answers.rejectClosurePayoutInStatus).toStrictEqual([true]);
      expect(await everything()).toStrictEqual(before);
    });

    // --- (d) minor units -------------------------------------------------

    it('a reject leaves amount_net, amount_total and withdraw_fee_final as stored, in minor units and BSON type, for every computed 2-decimal money vector (not the three listed ones)', async () => {
      const vectors = twoDecimalVectors();
      expect(vectors.length).toBeGreaterThan(30);
      const fields = ['amount_net', 'amount_total', 'withdraw_fee_final'];
      const filed: Array<{
        member: Types.ObjectId;
        payout: Types.ObjectId;
        amounts: Row;
      }> = [];
      for (const [index, vector] of vectors.entries()) {
        // Each field a different vector, so a swapped field is seen.
        const amounts = Object.fromEntries(
          fields.map((field, shift) => [
            field,
            Number(vectors[(index + shift) % vectors.length].input),
          ]),
        );
        expect(minorOf(amounts.amount_net)).toBe(vector.minor);
        filed.push({ ...(await file(amounts)), amounts });
      }
      const typesOf = (ids: Types.ObjectId[]) =>
        withdrawModel.collection
          .aggregate([
            { $match: { _id: { $in: ids } } },
            { $sort: { _id: 1 } },
            {
              $project: Object.fromEntries(
                fields.map((field) => [field, { $type: `$${field}` }]),
              ),
            },
          ])
          .toArray();
      const payouts = filed.map((row) => row.payout);
      const typesBefore = await typesOf(payouts);

      const deps = depsOver(storeWith().store);
      for (const { member } of filed) {
        await expect(
          rejectPendingAccountClosurePayout(deps, member.toHexString()),
        ).resolves.toMatchObject({ kind: 'rejected' });
      }

      for (const { payout, amounts } of filed) {
        const stored = await rowOf(withdrawModel, payout);
        expect(stored.status).toBe('rejected');
        for (const field of fields) {
          expect(Object.is(stored[field], amounts[field])).toBe(true);
          expect(minorOf(stored[field])).toBe(minorOf(amounts[field]));
        }
      }
      expect(await typesOf(payouts)).toStrictEqual(typesBefore);
    });
  },
);
