import { randomUUID } from 'node:crypto';

import { ConflictException } from '@nestjs/common';
import mongoose, { type Connection, type Model, Types } from 'mongoose';

import { cutMoneyToMinor } from '@gogocash/contracts';

import { buildMissionOrderDedupeKey } from 'src/offer/mission-order.contract';
import {
  MissionOrder,
  MissionOrderSchema,
} from 'src/offer/schemas/missing-order.schema';
import { Point, PointSchema } from 'src/point/schemas/point.schema';
import {
  SocialReward,
  SocialRewardSchema,
} from 'src/point/schemas/social-reward.schema';
import { conversionLifecyclePayloadHash } from 'src/quest-task-engine/conversion-lifecycle.service';
import { legacySocialPayoutKey } from 'src/tasks/legacy-reward-identity';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import {
  GoGoPassBenefitRedemption,
  GoGoPassBenefitRedemptionSchema,
} from 'src/withdraw/schemas/gogopass-benefit-redemption.schema';
import {
  PayoutRecord,
  PayoutRecordSchema,
} from 'src/withdraw/schemas/payout-record.schema';
import {
  WithdrawFeeCouponRedemption,
  WithdrawFeeCouponRedemptionSchema,
} from 'src/withdraw/schemas/withdraw-fee-coupon-redemption.schema';
import { Withdraw, WithdrawSchema } from 'src/withdraw/schemas/withdraw.schema';
import {
  WithdrawMethod,
  WithdrawMethodSchema,
} from 'src/withdraw/schemas/withdrawMethod.schema';
import { AdminActivityService } from '../activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from '../activity/schemas/admin-activity-event.schema';
import {
  Membership,
  MembershipSchema,
} from '../membership/schemas/membership.schema';
import {
  WalletAdjustment,
  WalletAdjustmentSchema,
} from '../wallets/schemas/wallet-adjustment.schema';
import {
  memberMergeFieldsWithoutMover,
  type MemberMergeMover,
} from './member-merge-movers';
import {
  MEMBER_MERGE_RECORD_MOVERS,
  type MemberMergeMoverModels,
} from './member-merge-record-movers';
import {
  MemberMergeRetryLaterException,
  runMemberMerge,
  type MemberMergeWriteDeps,
  type MemberMergeWriteInput,
} from './member-merge-write';
import { MemberMerge, MemberMergeSchema } from './schemas/member-merge.schema';

const mongoTestUri = process.env.MONGO_TEST_URI;
const describeWithMongo = mongoTestUri ? describe : describe.skip;

const KEPT = new Types.ObjectId();
const CLOSED = new Types.ObjectId();
const OTHER = new Types.ObjectId();
const THIRD = new Types.ObjectId();
const FRIEND_HEX = new Types.ObjectId();
const FRIEND_OID = new Types.ObjectId();
const KEPT_FRIEND = new Types.ObjectId();
const MCB_KEPT = new Types.ObjectId();
const MCB_CLOSED = new Types.ObjectId();
const QUEST_A = new Types.ObjectId();
const QUEST_B = new Types.ObjectId();
const OFFER = new Types.ObjectId();
const COUPON = new Types.ObjectId();
const ACTOR = { id: 'admin-1', label: 'super.admin' };
/** 12:00 in Bangkok on 6 Nov 2026: this month started 31 Oct 17:00 UTC. */
const NOW = new Date('2026-11-06T05:00:00.000Z');
const THIS_MONTH_FIRST = new Date('2026-10-31T17:00:00.000Z');
const LAST_MONTH_LAST = new Date('2026-10-31T16:59:59.999Z');
const PERIOD = new Date('2026-11-01T00:00:00.000Z');

const tag = (id: Types.ObjectId) => `user_id:${id.toHexString()}`;

/**
 * #4336 slice B2 against a real MongoDB replica set: the movers for the
 * inventory's `move:B2` rows, run through the real merge frame. A stand-in
 * claims the `move:C` rows (no mover yet) and is where a test holds or fails
 * the transaction. Raw rows are seeded through the native collections so
 * both stored id forms (#2867) are real.
 *
 * Runs only with MONGO_TEST_URI set (a replica set: transactions need one).
 * CI does not set it: `npm run test:mongo -w gogocash-api -- <this file>`.
 */
describeWithMongo(
  'member merge record movers on real Mongo (#4336 slice B2)',
  () => {
    let connection: Connection;
    let models: {
      users: Model<User>;
      merges: Model<MemberMerge>;
      withdraws: Model<Withdraw>;
      memberships: Model<Membership>;
      activity: Model<AdminActivityEvent>;
      conversions: Model<Conversion>;
      withdrawMethods: Model<WithdrawMethod>;
      walletAdjustments: Model<WalletAdjustment>;
      payoutRecords: Model<PayoutRecord>;
      points: Model<Point>;
      socialRewards: Model<SocialReward>;
      missionOrders: Model<MissionOrder>;
      gogopassBenefitRedemptions: Model<GoGoPassBenefitRedemption>;
      withdrawFeeCouponRedemptions: Model<WithdrawFeeCouponRedemption>;
    };

    const C_FIELDS = memberMergeFieldsWithoutMover(MEMBER_MERGE_RECORD_MOVERS);

    function deps(stub?: () => Promise<void>): MemberMergeWriteDeps {
      const cStandIn: MemberMergeMover = {
        fields: C_FIELDS,
        move: async () => {
          await stub?.();
          return {};
        },
      };
      const moverModels: MemberMergeMoverModels = {
        users: models.users,
        conversions: models.conversions,
        withdraws: models.withdraws,
        withdrawMethods: models.withdrawMethods,
        walletAdjustments: models.walletAdjustments,
        payoutRecords: models.payoutRecords,
        points: models.points,
        socialRewards: models.socialRewards,
        missionOrders: models.missionOrders,
        gogopassBenefitRedemptions: models.gogopassBenefitRedemptions,
        withdrawFeeCouponRedemptions: models.withdrawFeeCouponRedemptions,
      };
      return {
        connection,
        userModel: models.users,
        memberMergeModel: models.merges,
        withdrawModel: models.withdraws,
        membershipModel: models.memberships,
        adminActivity: new AdminActivityService(models.activity),
        movers: [...MEMBER_MERGE_RECORD_MOVERS, cStandIn],
        moverModels,
      };
    }

    function input(
      overrides: Partial<MemberMergeWriteInput> = {},
    ): MemberMergeWriteInput {
      return {
        keptUserId: KEPT.toHexString(),
        closedUserId: CLOSED.toHexString(),
        reason: 'One person signed up twice.',
        mergeId: `merge-${randomUUID()}`,
        pictures: [],
        actor: ACTOR,
        now: NOW,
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

    function held() {
      let open!: () => void;
      let reached!: () => void;
      const paused = new Promise<void>((resolve) => (reached = resolve));
      const gate = new Promise<void>((resolve) => (open = resolve));
      return {
        paused,
        open,
        stub: async () => {
          reached();
          await gate;
        },
      };
    }

    /** Every collection a merge can write, raw, to compare before and after. */
    async function snapshot(): Promise<Record<string, unknown[]>> {
      const out: Record<string, unknown[]> = {};
      for (const [name, model] of Object.entries(models)) {
        out[name] = await model.collection.find({}).sort({ _id: 1 }).toArray();
      }
      return out;
    }

    const raw = (model: { collection: mongoose.Collection }, id: unknown) =>
      model.collection.findOne({ _id: id as Types.ObjectId });

    const conversionRow = (
      id: string,
      owner: Record<string, unknown>,
      payout: number,
      currency = 'THB',
      extra: Record<string, unknown> = {},
    ) => ({
      _id: new Types.ObjectId(),
      source: 'involve',
      provider_account: 'acct-1',
      provider_conversion_id: id,
      conversion_id: Math.floor(Math.random() * 1e9),
      conversion_status: 'approved',
      offer_id: 10,
      merchant_id: 20,
      datetime_conversion: new Date('2026-10-20T03:00:00.000Z'),
      currency,
      sale_amount: 1000,
      payout,
      ...owner,
      ...extra,
    });

    const C1 = conversionRow(
      'c1',
      { user_id: CLOSED, aff_sub1: tag(CLOSED) },
      1375.509,
    );
    const C1_HASH = conversionLifecyclePayloadHash(C1);
    const C2 = conversionRow(
      'c2',
      { user_id: CLOSED.toHexString() },
      10.239,
      'USD',
    );
    const C3 = conversionRow('c3', { aff_sub1: tag(CLOSED) }, 5.5);
    const C4 = conversionRow('c4', { user_id: CLOSED }, 20, 'THB', {
      reward_idempotency_key: 'reward-key-1',
    });
    const K1 = conversionRow('k1', { user_id: KEPT }, 100);
    const O1 = conversionRow('o1', { user_id: OTHER }, 7);

    async function seed(): Promise<void> {
      for (const model of Object.values(models)) {
        await model.collection.deleteMany({});
      }
      const users = [
        {
          _id: KEPT,
          username: 'Kept Kim',
          market: 'TH',
          // Invited by its own closed account: it keeps that inviter (AC 10).
          referred_by: CLOSED.toHexString(),
          mycashback_linked_ids: [MCB_KEPT],
          withdraw_lock_seq: 0,
          quest_task_award_lock_seq: 0,
        },
        {
          _id: CLOSED,
          username: 'Closed Chai',
          market: 'TH',
          referred_by: OTHER.toHexString(),
          mycashback_linked_ids: [MCB_CLOSED],
          session_version: 2,
          withdraw_lock_seq: 0,
          quest_task_award_lock_seq: 0,
        },
        { _id: OTHER, username: 'Other', market: 'TH' },
        { _id: THIRD, username: 'Third', market: 'TH' },
        { _id: FRIEND_HEX, username: 'F1', referred_by: CLOSED.toHexString() },
        { _id: FRIEND_OID, username: 'F2', referred_by: CLOSED },
        { _id: KEPT_FRIEND, username: 'F3', referred_by: KEPT.toHexString() },
      ];
      await models.users.collection.insertMany(
        users.map((row) => ({
          ...row,
          id_firebase: `firebase-${row._id.toHexString()}`,
        })),
      );
      await models.conversions.collection.insertMany([
        { ...C1, lifecycle_payload_hash: C1_HASH },
        C2,
        C3,
        C4,
        K1,
        O1,
      ]);
      await models.withdraws.collection.insertMany([
        {
          _id: new Types.ObjectId(),
          user_id: CLOSED,
          status: 'pending',
          method: 'bank',
          currency: 'THB',
          amount_total: 500,
          amount_net: 500,
          percent_fee: 0,
          conversion_id: [],
          mycashback_id: [],
          account_number: '222-0',
          account_name: 'Chai',
          bank_name: 'KBank',
        },
        {
          _id: new Types.ObjectId(),
          user_id: CLOSED.toHexString(),
          status: 'paid',
          method: 'bank',
          currency: 'THB',
          amount_total: 100,
          amount_net: 100,
          percent_fee: 0,
          conversion_id: [],
          mycashback_id: [],
        },
        {
          _id: new Types.ObjectId(),
          user_id: KEPT,
          status: 'paid',
          method: 'bank',
          currency: 'THB',
          amount_total: 50,
          amount_net: 50,
          percent_fee: 0,
          conversion_id: [],
          mycashback_id: [],
        },
      ]);
      await models.walletAdjustments.collection.insertMany([
        {
          user_id: CLOSED,
          type: 'credit',
          amount: 30,
          currency: 'THB',
          idempotency_key: 'closed-key-1',
        },
        { user_id: CLOSED, type: 'debit', amount: 5, currency: 'THB' },
        {
          user_id: KEPT,
          type: 'credit',
          amount: 10,
          currency: 'THB',
          idempotency_key: 'kept-key-1',
        },
      ]);
      await models.payoutRecords.collection.insertOne({
        user_id: CLOSED,
        record_type: 'withdrawal',
        amount: mongoose.Types.Decimal128.fromString('500.00'),
        currency: 'THB',
        origin_collection: 'withdraws',
        origin_id: new Types.ObjectId(),
      });
      await models.withdrawMethods.collection.insertMany([
        { user_id: KEPT, account_no: '111', is_default: true },
        { user_id: CLOSED, account_no: '111', is_default: true },
        { user_id: CLOSED, account_no: '222', is_default: false },
        { user_id: CLOSED, account_no: '333', is_default: true },
      ]);
      await models.points.collection.insertMany([
        {
          user_id: CLOSED,
          type: 'add',
          point: 100,
          action: 'purchase',
          createdAt: THIS_MONTH_FIRST,
        },
        {
          user_id: CLOSED,
          type: 'remove',
          point: 20,
          action: 'purchase',
          createdAt: NOW,
        },
        {
          user_id: CLOSED,
          type: 'add',
          point: 50,
          action: 'purchase',
          createdAt: LAST_MONTH_LAST,
        },
        {
          user_id: CLOSED.toHexString(),
          type: 'add',
          point: 10,
          action: 'signup',
          createdAt: NOW,
        },
        {
          user_id: KEPT,
          type: 'add',
          point: 5,
          action: 'signup',
          createdAt: NOW,
        },
      ]);
      await models.socialRewards.collection.insertMany([
        {
          user_id: CLOSED,
          quest_id: QUEST_A,
          reward_status: true,
          type: 'follow',
          action: 'line',
          legacy_payout_key: legacySocialPayoutKey(
            QUEST_A,
            CLOSED.toHexString(),
            'follow',
            'line',
          ),
        },
        {
          user_id: CLOSED,
          quest_id: QUEST_B,
          reward_status: true,
          type: 'share',
          action: 'fb',
          legacy_payout_key: legacySocialPayoutKey(
            QUEST_B,
            CLOSED.toHexString(),
            'share',
            'fb',
          ),
        },
        {
          user_id: KEPT,
          quest_id: QUEST_B,
          reward_status: true,
          type: 'share',
          action: 'fb',
          legacy_payout_key: legacySocialPayoutKey(
            QUEST_B,
            KEPT.toHexString(),
            'share',
            'fb',
          ),
        },
      ]);
      await models.missionOrders.collection.insertMany([
        {
          user_id: CLOSED,
          offer_id: OFFER,
          order_id: 'A-1',
          status: 'pending',
          dedupe_key: buildMissionOrderDedupeKey(CLOSED, OFFER, 'A-1'),
        },
        {
          user_id: CLOSED,
          offer_id: OFFER,
          order_id: 'B-2',
          status: 'pending',
          dedupe_key: buildMissionOrderDedupeKey(CLOSED, OFFER, 'B-2'),
        },
        {
          user_id: KEPT,
          offer_id: OFFER,
          order_id: 'B-2',
          status: 'pending',
          dedupe_key: buildMissionOrderDedupeKey(KEPT, OFFER, 'B-2'),
        },
      ]);
      const benefit = (user: Types.ObjectId, slot: number) => ({
        user_id: user,
        membership_id: new Types.ObjectId(),
        withdraw_id: new Types.ObjectId(),
        benefit_key: 'withdraw_fee_waiver_v1',
        period_start: PERIOD,
        period_end: new Date('2026-12-01T00:00:00.000Z'),
        slot,
        base_fee: 20,
        discount_amount: 20,
        final_fee: 0,
        policy_version: 'gogopass-v1',
      });
      await models.gogopassBenefitRedemptions.collection.insertMany([
        benefit(CLOSED, 1),
        benefit(CLOSED, 2),
        benefit(KEPT, 1),
      ]);
      await models.withdrawFeeCouponRedemptions.collection.insertOne({
        coupon_id: COUPON,
        user_id: CLOSED,
        withdraw_id: new Types.ObjectId(),
        code_snapshot: 'FREEFEE',
        base_fee: 20,
        discount_amount: 20,
        final_fee: 0,
      });
    }

    /** THB minor units of every conversion that counts for `id`, cut per line. */
    async function conversionTotal(
      id: Types.ObjectId,
      currency: string,
    ): Promise<number> {
      const rows = await models.conversions.collection
        .find({
          currency,
          $or: [
            { user_id: { $in: [id, id.toHexString()] } },
            { aff_sub1: tag(id) },
          ],
        })
        .toArray();
      return rows.reduce(
        (sum, row) => sum + cutMoneyToMinor(Number(row.payout)),
        0,
      );
    }

    const savedSwitch = process.env.MEMBER_MERGE_ENABLED;

    beforeAll(async () => {
      process.env.MEMBER_MERGE_ENABLED = '1';
      connection = await mongoose
        .createConnection(mongoTestUri as string, {
          dbName: `gogocash_member_merge_b2_${randomUUID().replaceAll('-', '')}`,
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
        conversions: connection.model(Conversion.name, ConversionSchema),
        withdrawMethods: connection.model(
          WithdrawMethod.name,
          WithdrawMethodSchema,
        ),
        walletAdjustments: connection.model(
          WalletAdjustment.name,
          WalletAdjustmentSchema,
        ),
        payoutRecords: connection.model(PayoutRecord.name, PayoutRecordSchema),
        points: connection.model(Point.name, PointSchema),
        socialRewards: connection.model(SocialReward.name, SocialRewardSchema),
        missionOrders: connection.model(MissionOrder.name, MissionOrderSchema),
        gogopassBenefitRedemptions: connection.model(
          GoGoPassBenefitRedemption.name,
          GoGoPassBenefitRedemptionSchema,
        ),
        withdrawFeeCouponRedemptions: connection.model(
          WithdrawFeeCouponRedemption.name,
          WithdrawFeeCouponRedemptionSchema,
        ),
      };
      for (const model of Object.values(models)) {
        await model.createCollection();
      }
      // Every declared index, the unique ones the movers must not break
      // included (some schemas set autoIndex off, so build them here), and
      // no background build left running when the first transaction writes
      // (#5199 review L3).
      await Promise.all(
        Object.values(models).map((model) => model.createIndexes()),
      );
      await Promise.all(Object.values(models).map((model) => model.init()));
    }, 60_000);

    afterAll(async () => {
      if (savedSwitch === undefined) delete process.env.MEMBER_MERGE_ENABLED;
      else process.env.MEMBER_MERGE_ENABLED = savedSwitch;
      if (!connection) return;
      await connection.dropDatabase();
      await connection.close();
    });

    beforeEach(seed);

    it('moves every move:B2 record once, keeps what must stay, and the money adds up (AC 6 to 10)', async () => {
      const thbBefore =
        (await conversionTotal(KEPT, 'THB')) +
        (await conversionTotal(CLOSED, 'THB'));
      const usdBefore =
        (await conversionTotal(KEPT, 'USD')) +
        (await conversionTotal(CLOSED, 'USD'));

      const answer = await runMemberMerge(deps(), input({ mergeId: 'm-1' }));

      expect(answer.duplicate).toBe(false);
      expect(answer.moved).toEqual({
        walletBalance: 0,
        conversions: 4,
        friendsInvited: 2,
        withdrawals: 2,
        pendingWithdrawals: 1,
        questPoints: 90,
        payoutMethods: 2,
        gogopass: 'none',
        signInMethods: [],
      });
      const record = await models.merges.collection.findOne({
        merge_id: 'm-1',
      });
      expect(record?.moved).toEqual(answer.moved);

      // Money: totals per currency are unchanged and all on the kept account.
      expect(await conversionTotal(CLOSED, 'THB')).toBe(0);
      expect(await conversionTotal(CLOSED, 'USD')).toBe(0);
      expect(await conversionTotal(KEPT, 'THB')).toBe(thbBefore);
      expect(await conversionTotal(KEPT, 'USD')).toBe(usdBefore);
      expect(thbBefore).toBe(137550 + 550 + 2000 + 10000);

      // Conversions: owner, tag, pin, form and lifecycle hash.
      const c1 = await raw(models.conversions, C1._id);
      expect(c1).toMatchObject({
        user_id: KEPT,
        aff_sub1: tag(KEPT),
        merged_from_user_id: CLOSED,
        payout: 1375.509,
        conversion_status: 'approved',
        datetime_conversion: C1.datetime_conversion,
      });
      expect(c1?.lifecycle_payload_hash).not.toBe(C1_HASH);
      expect(c1?.lifecycle_payload_hash).toBe(
        conversionLifecyclePayloadHash(c1 as Record<string, unknown>),
      );
      expect((await raw(models.conversions, C2._id))?.user_id).toBe(
        KEPT.toHexString(),
      );
      expect(await raw(models.conversions, C3._id)).toMatchObject({
        user_id: KEPT,
        aff_sub1: tag(KEPT),
      });
      expect(await raw(models.conversions, C4._id)).toMatchObject({
        user_id: KEPT,
        reward_idempotency_key: 'reward-key-1',
      });
      expect((await raw(models.conversions, O1._id))?.user_id).toEqual(OTHER);
      expect(await raw(models.conversions, K1._id)).not.toHaveProperty(
        'merged_from_user_id',
      );

      // Withdrawals: all move, the pending one stays pending with its bank.
      const withdraws = await models.withdraws.collection.find({}).toArray();
      expect(
        withdraws.filter((row) => String(row.user_id) === CLOSED.toHexString()),
      ).toEqual([]);
      expect(withdraws.find((row) => row.status === 'pending')).toMatchObject({
        user_id: KEPT,
        account_number: '222-0',
        bank_name: 'KBank',
      });
      expect(withdraws.some((row) => row.user_id === KEPT.toHexString())).toBe(
        true,
      );

      // Adjustments and payout records follow the money.
      expect(
        await models.walletAdjustments.collection.countDocuments({
          user_id: KEPT,
        }),
      ).toBe(3);
      expect(
        await models.payoutRecords.collection.countDocuments({
          user_id: KEPT,
        }),
      ).toBe(1);

      // Payout methods: the shared account stays behind, one default.
      const keptMethods = await models.withdrawMethods.collection
        .find({ user_id: KEPT })
        .sort({ account_no: 1 })
        .toArray();
      expect(
        keptMethods.map((row) => [row.account_no, row.is_default]),
      ).toEqual([
        ['111', true],
        ['222', false],
        ['333', false],
      ]);
      expect(
        (
          await models.withdrawMethods.collection
            .find({ user_id: CLOSED })
            .toArray()
        ).map((row) => row.account_no),
      ).toEqual(['111']);

      // Points: this Bangkok month moves (string form kept), last month stays.
      const closedPoints = await models.points.collection
        .find({ user_id: { $in: [CLOSED, CLOSED.toHexString()] } })
        .toArray();
      expect(closedPoints.map((row) => row.createdAt)).toEqual([
        LAST_MONTH_LAST,
      ]);
      expect(
        await models.points.collection.countDocuments({
          user_id: KEPT.toHexString(),
        }),
      ).toBe(1);

      // Social rewards and missing orders: re-keyed for the kept account;
      // the one the kept account already holds stays behind.
      const social = await models.socialRewards.collection
        .find({ user_id: KEPT })
        .toArray();
      expect(social.map((row) => row.legacy_payout_key).sort()).toEqual(
        [
          legacySocialPayoutKey(QUEST_A, KEPT.toHexString(), 'follow', 'line'),
          legacySocialPayoutKey(QUEST_B, KEPT.toHexString(), 'share', 'fb'),
        ].sort(),
      );
      expect(
        await models.socialRewards.collection.countDocuments({
          user_id: CLOSED,
          quest_id: QUEST_B,
        }),
      ).toBe(1);
      expect(
        await models.missionOrders.collection.findOne({ order_id: 'A-1' }),
      ).toMatchObject({
        user_id: KEPT,
        dedupe_key: buildMissionOrderDedupeKey(KEPT, OFFER, 'A-1'),
      });
      expect(
        await models.missionOrders.collection.countDocuments({
          user_id: CLOSED,
          order_id: 'B-2',
        }),
      ).toBe(1);

      // Fee waivers: slot 1 was used by both, so the closed one stays.
      const slots = await models.gogopassBenefitRedemptions.collection
        .find({})
        .toArray();
      expect(
        slots.map((row) => [String(row.user_id), row.slot]).sort(),
      ).toEqual(
        [
          [CLOSED.toHexString(), 1],
          [KEPT.toHexString(), 1],
          [KEPT.toHexString(), 2],
        ].sort(),
      );
      expect(
        await models.withdrawFeeCouponRedemptions.collection.countDocuments({
          user_id: KEPT,
        }),
      ).toBe(1);

      // Friends move in their stored form; the kept account keeps its inviter.
      const friendHex = await raw(models.users, FRIEND_HEX);
      const friendOid = await raw(models.users, FRIEND_OID);
      expect(friendHex?.referred_by).toBe(KEPT.toHexString());
      expect(friendOid?.referred_by).toEqual(KEPT);
      expect((await raw(models.users, KEPT_FRIEND))?.referred_by).toBe(
        KEPT.toHexString(),
      );
      const kept = await raw(models.users, KEPT);
      const closed = await raw(models.users, CLOSED);
      expect(kept?.referred_by).toBe(CLOSED.toHexString());
      expect(closed?.referred_by).toBe(OTHER.toHexString());

      // MyCashback links follow; the closed account holds none.
      expect(kept?.mycashback_linked_ids).toEqual([MCB_KEPT, MCB_CLOSED]);
      expect(closed?.mycashback_linked_ids).toEqual([]);

      // The closed account: pointer, sessions ended, not disabled (#5196 item 1).
      expect(closed).toMatchObject({
        merged_into_user_id: KEPT,
        session_version: 3,
        sessions_revoked_at: NOW,
      });
      expect(closed).not.toHaveProperty('disabled');
      expect(kept?.merged_account_ids).toEqual([CLOSED]);
      expect(kept).not.toHaveProperty('sessions_revoked_at');
    }, 30_000);

    it('a retry of the same mergeId replays and moves nothing twice', async () => {
      const first = await runMemberMerge(deps(), input({ mergeId: 'm-2' }));
      const after = await snapshot();
      const again = await runMemberMerge(deps(), input({ mergeId: 'm-2' }));
      expect(again).toEqual({ ...first, duplicate: true });
      expect(await snapshot()).toEqual(after);
    }, 30_000);

    it('a transaction the driver re-runs (TransientTransactionError) still moves each record once', async () => {
      let attempts = 0;
      const answer = await runMemberMerge(
        deps(async () => {
          attempts += 1;
          if (attempts === 1) {
            throw new mongoose.mongo.MongoServerError({
              message: 'injected write conflict',
              code: 112,
              errorLabels: ['TransientTransactionError'],
            });
          }
        }),
        input({ mergeId: 'm-transient' }),
      );
      expect(attempts).toBe(2);
      expect(answer.moved.conversions).toBe(4);
      expect(answer.moved.friendsInvited).toBe(2);
      expect(answer.moved.questPoints).toBe(90);
      expect(await conversionTotal(KEPT, 'THB')).toBe(150100);
      expect(
        await models.withdrawMethods.collection.countDocuments({
          user_id: KEPT,
        }),
      ).toBe(3);
      expect((await raw(models.users, CLOSED))?.session_version).toBe(3);
    }, 30_000);

    it('an abort after the movers wrote leaves every collection as it was', async () => {
      const before = await snapshot();
      await expect(
        runMemberMerge(
          deps(async () => {
            throw new Error('a later step failed');
          }),
          input(),
        ),
      ).rejects.toThrow('a later step failed');
      expect(await snapshot()).toEqual(before);
    }, 30_000);

    it('a unique key both accounts hold aborts the merge with nothing moved', async () => {
      await models.walletAdjustments.collection.insertOne({
        user_id: KEPT,
        type: 'credit',
        amount: 1,
        currency: 'THB',
        idempotency_key: 'closed-key-1',
      });
      const before = await snapshot();
      await expect(runMemberMerge(deps(), input())).rejects.toThrow(
        /walletadjustments holds a unique key on both accounts/,
      );
      expect(await snapshot()).toEqual(before);
    }, 30_000);

    it('two merges of one pair at once with different ids: one moves the money, the other moves nothing', async () => {
      const hold = held();
      const first = runMemberMerge(deps(hold.stub), input({ mergeId: 'm-a' }));
      await hold.paused;
      const second = await settle(
        runMemberMerge(deps(), input({ mergeId: 'm-b' })),
      );
      expect(second).toBeInstanceOf(MemberMergeRetryLaterException);
      const opposite = await settle(
        runMemberMerge(
          deps(),
          input({
            mergeId: 'm-c',
            keptUserId: CLOSED.toHexString(),
            closedUserId: KEPT.toHexString(),
          }),
        ),
      );
      expect(opposite).toBeInstanceOf(MemberMergeRetryLaterException);
      hold.open();
      await first;
      const retry = await settle(
        runMemberMerge(deps(), input({ mergeId: 'm-b' })),
      );
      expect(retry).toBeInstanceOf(ConflictException);
      expect(await conversionTotal(KEPT, 'THB')).toBe(150100);
      expect(await models.merges.countDocuments({})).toBe(1);
      expect(
        await models.withdraws.collection.countDocuments({
          user_id: { $in: [KEPT, KEPT.toHexString()] },
        }),
      ).toBe(3);
    }, 30_000);

    it('the same mergeId sent four times at once merges once', async () => {
      const results = await Promise.all(
        Array.from({ length: 4 }, () =>
          settle(runMemberMerge(deps(), input({ mergeId: 'm-same' }))),
        ),
      );
      const merged = results.filter((result) => !(result instanceof Error));
      expect(merged.length).toBeGreaterThanOrEqual(1);
      for (const result of results) {
        if (result instanceof Error) {
          expect(result).toBeInstanceOf(MemberMergeRetryLaterException);
        }
      }
      expect(await models.merges.countDocuments({})).toBe(1);
      expect(await conversionTotal(KEPT, 'THB')).toBe(150100);
      expect(
        await models.points.collection.countDocuments({
          user_id: { $in: [KEPT, KEPT.toHexString()] },
        }),
      ).toBe(4);
    }, 30_000);

    it('a conversion ingest writes for the closed account while the merge runs is moved after the commit (#5196 money L1)', async () => {
      const hold = held();
      const merge = runMemberMerge(deps(hold.stub), input({ mergeId: 'm-l1' }));
      await hold.paused;
      // Ingest takes no member lock: this insert is outside the merge's
      // snapshot, so the in-transaction move cannot see it.
      const late = conversionRow('late', { user_id: CLOSED }, 1.25);
      await models.conversions.collection.insertOne(late);
      hold.open();
      await merge;
      expect(await raw(models.conversions, late._id)).toMatchObject({
        user_id: KEPT,
        merged_from_user_id: CLOSED,
      });
      expect(await conversionTotal(CLOSED, 'THB')).toBe(0);
    }, 30_000);

    it('a retry sweeps again: a late row the first sweep missed moves on the replay', async () => {
      await runMemberMerge(deps(), input({ mergeId: 'm-sweep' }));
      const straggler = conversionRow(
        'straggler',
        { aff_sub1: tag(CLOSED) },
        2,
      );
      await models.conversions.collection.insertOne(straggler);
      const again = await runMemberMerge(deps(), input({ mergeId: 'm-sweep' }));
      expect(again.duplicate).toBe(true);
      expect(await raw(models.conversions, straggler._id)).toMatchObject({
        user_id: KEPT,
        aff_sub1: tag(KEPT),
      });
    }, 30_000);

    it('a replay after the kept account was itself merged sweeps a late row to the end of the chain', async () => {
      await runMemberMerge(deps(), input({ mergeId: 'm-chain-1' }));
      await runMemberMerge(
        deps(),
        input({
          mergeId: 'm-chain-2',
          keptUserId: THIRD.toHexString(),
          closedUserId: KEPT.toHexString(),
        }),
      );
      const straggler = conversionRow('chain', { user_id: CLOSED }, 3);
      await models.conversions.collection.insertOne(straggler);
      await runMemberMerge(deps(), input({ mergeId: 'm-chain-1' }));
      expect(await raw(models.conversions, straggler._id)).toMatchObject({
        user_id: THIRD,
        merged_from_user_id: CLOSED,
      });
      expect(await conversionTotal(KEPT, 'THB')).toBe(0);
      expect(await conversionTotal(THIRD, 'THB')).toBe(150100 + 300);
    }, 30_000);

    it('two accounts merged into one kept account are both listed on it (#5196 review MR4-3)', async () => {
      await runMemberMerge(deps(), input({ mergeId: 'm-k1' }));
      await runMemberMerge(
        deps(),
        input({ mergeId: 'm-k2', closedUserId: THIRD.toHexString() }),
      );
      const kept = await raw(models.users, KEPT);
      expect(kept?.merged_account_ids).toEqual([CLOSED, THIRD]);
      expect((await raw(models.users, THIRD))?.merged_into_user_id).toEqual(
        KEPT,
      );
      // A repeat of the second adds nothing to the list.
      await runMemberMerge(
        deps(),
        input({ mergeId: 'm-k2', closedUserId: THIRD.toHexString() }),
      );
      expect((await raw(models.users, KEPT))?.merged_account_ids).toEqual([
        CLOSED,
        THIRD,
      ]);
    }, 30_000);
  },
);
