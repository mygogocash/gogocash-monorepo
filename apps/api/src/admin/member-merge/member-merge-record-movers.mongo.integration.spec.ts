import { randomUUID } from 'node:crypto';

import { ConflictException, ForbiddenException } from '@nestjs/common';
import mongoose, { type Connection, type Model, Types } from 'mongoose';

import {
  ADMIN_V2_MEMBER_MERGE_MYCASHBACK_HQ_ONLY_CODE,
  ADMIN_V2_MEMBER_MERGE_MYCASHBACK_HQ_ONLY_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_RESULT_READ_ACTION,
  adminV2MemberMergeDisabledMessage,
  cutMoneyToMinor,
} from '@gogocash/contracts';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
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
import { MongoPushDeviceAdapter } from 'src/notification/push-device.mongo.adapter';
import { PushDeviceService } from 'src/notification/push-device.service';
import {
  PushDevice,
  PushDeviceSchema,
} from 'src/notification/schemas/push-device.schema';
import {
  WithdrawMethod,
  WithdrawMethodSchema,
} from 'src/withdraw/schemas/withdrawMethod.schema';
import { MongoAdminActivityAdapter } from '../activity/admin-activity.mongo.adapter';
import { AdminActivityService } from '../activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from '../activity/schemas/admin-activity-event.schema';
import {
  Membership,
  MembershipSchema,
} from '../membership/schemas/membership.schema';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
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
import { MongoMemberMergeWriteAdapter } from './member-merge-write.mongo.adapter';
import { MemberMerge, MemberMergeSchema } from './schemas/member-merge.schema';
import {
  MEMBER_MERGE_LATE_SWEEP_SETTLE_MS,
  runMemberMergeLateSweep,
} from './member-merge-late-sweep';
import { MongoNotificationMemberReadAdapter } from 'src/notification/notification-member-read.mongo.adapter';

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
      pushDevices: Model<PushDevice>;
    };

    const C_FIELDS = memberMergeFieldsWithoutMover(MEMBER_MERGE_RECORD_MOVERS);

    function deps(
      stub?: () => Promise<void>,
      overrides: Partial<MemberMergeMoverModels> = {},
      movers: readonly MemberMergeMover[] = MEMBER_MERGE_RECORD_MOVERS,
    ): MemberMergeWriteDeps {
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
        pushDevices: models.pushDevices,
        ...overrides,
      };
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
        movers: [...movers, cStandIn],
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
        // The write has no default scope (#5601 follow-up 21).
        access: HQ_ACCESS,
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
      // #4336 slice C movers: the member's phones, one stored with the
      // closed id as a string (#2867).
      const device = (owner: unknown, token: string) => ({
        user_id: owner,
        transport: 'expo',
        token,
        platform: 'android',
        locale: 'th',
        last_seen_at: NOW,
      });
      await models.pushDevices.collection.insertMany([
        device(CLOSED, 'ExponentPushToken[closed-phone]'),
        device(CLOSED.toHexString(), 'ExponentPushToken[closed-tablet]'),
        device(KEPT, 'ExponentPushToken[kept-phone]'),
      ]);
    }

    /**
     * Privacy review M-P1: the ids of every row of the closed account, per
     * trail collection, read straight from the store.
     */
    async function closedRowIds(): Promise<Record<string, string[]>> {
      const forms = { $in: [CLOSED, CLOSED.toHexString()] };
      const ids = async (
        model: { collection: mongoose.Collection },
        filter: Record<string, unknown>,
      ) =>
        (await model.collection.find(filter).toArray())
          .map((row) => String(row._id))
          .sort();
      const closed = await raw(models.users, CLOSED);
      return {
        conversions: await ids(models.conversions, {
          $or: [{ user_id: forms }, { aff_sub1: tag(CLOSED) }],
        }),
        withdraws: await ids(models.withdraws, { user_id: forms }),
        walletadjustments: await ids(models.walletAdjustments, {
          user_id: forms,
        }),
        payout_records: await ids(models.payoutRecords, { user_id: forms }),
        mycashback_links: (
          (closed?.mycashback_linked_ids as unknown[] | undefined) ?? []
        )
          .map(String)
          .sort(),
        withdrawmethods: await ids(models.withdrawMethods, { user_id: forms }),
        gogopass_benefit_redemptions: await ids(
          models.gogopassBenefitRedemptions,
          { user_id: forms },
        ),
        withdraw_fee_coupon_redemptions: await ids(
          models.withdrawFeeCouponRedemptions,
          { user_id: forms },
        ),
        points: await ids(models.points, { user_id: forms }),
        socialrewards: await ids(models.socialRewards, { user_id: forms }),
        friends: await ids(models.users, {
          referred_by: { $in: [CLOSED.toHexString(), CLOSED] },
          _id: { $nin: [KEPT, CLOSED] },
        }),
        missionorders: await ids(models.missionOrders, { user_id: forms }),
        push_devices: await ids(models.pushDevices, { user_id: forms }),
      };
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
        pushDevices: connection.model(PushDevice.name, PushDeviceSchema),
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
      const closedBefore = await closedRowIds();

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

      // Privacy review M-P1: per collection, the record lists the ids of the
      // rows that moved and counts them, and counts the rows left on the
      // closed account; the activity entry has the same counts.
      const closedAfter = await closedRowIds();
      const trailRecord = await models.merges.collection.findOne({
        merge_id: 'm-1',
      });
      const movedIds = trailRecord?.moved_ids as Record<string, string[]>;
      const audit = trailRecord?.audit as {
        moved: Record<string, number>;
        left: Record<string, number>;
        removed: Record<string, number>;
      };
      const removedIds = trailRecord?.removed_ids as Record<string, string[]>;
      expect(Object.keys(movedIds).sort()).toEqual(
        Object.keys(closedBefore).sort(),
      );
      for (const name of Object.keys(closedBefore)) {
        // Push devices are removed at the merge, never moved (review M-D1).
        const expected =
          name === 'push_devices'
            ? []
            : closedBefore[name].filter(
                (id) => !closedAfter[name].includes(id),
              );
        expect([name, [...movedIds[name]].sort()]).toEqual([name, expected]);
        expect([name, audit.moved[name]]).toEqual([name, expected.length]);
        expect([name, audit.left[name]]).toEqual([
          name,
          name === 'mycashback_links' ? 0 : closedAfter[name].length,
        ]);
      }
      expect(audit.left).toMatchObject({
        withdrawmethods: 1,
        gogopass_benefit_redemptions: 1,
        points: 1,
        socialrewards: 1,
        missionorders: 1,
        conversions: 0,
        withdraws: 0,
      });
      expect(movedIds.mycashback_links).toEqual([MCB_CLOSED.toHexString()]);
      // #4336 push-device review M-D1: a device registration is a session.
      // The merge ends the closed account's sessions, so it deletes its
      // devices as a sign-out would (both stored id forms). The kept account
      // gains none; the record lists the removed ids, never a token.
      const devices = await models.pushDevices.collection
        .find({})
        .sort({ token: 1 })
        .toArray();
      expect(devices.map((row) => [row.token, row.user_id])).toEqual([
        ['ExponentPushToken[kept-phone]', KEPT],
      ]);
      expect(audit.removed.push_devices).toBe(2);
      expect(audit.moved.push_devices).toBe(0);
      expect([...removedIds.push_devices].sort()).toEqual(
        closedBefore.push_devices,
      );
      expect(JSON.stringify(removedIds)).not.toContain('ExponentPushToken');
      // Every other collection removes nothing.
      for (const [name, count] of Object.entries(audit.removed)) {
        if (name !== 'push_devices') expect([name, count]).toEqual([name, 0]);
      }
      // The next forwarded sign-in registers the device again, for the kept
      // account; the closed account itself is refused (review L-D1).
      const devicesService = new PushDeviceService(
        new MongoNotificationMemberReadAdapter(models.users as never),
        new MongoPushDeviceAdapter(models.pushDevices as never),
      );
      await expect(
        devicesService.registerDevice(KEPT.toHexString(), {
          transport: 'expo',
          platform: 'android',
          token: 'ExponentPushToken[closed-phone]',
        }),
      ).resolves.toMatchObject({ registered: true });
      await expect(
        devicesService.registerDevice(CLOSED.toHexString(), {
          transport: 'expo',
          platform: 'android',
          token: 'ExponentPushToken[closed-tablet]',
        }),
      ).rejects.toMatchObject({
        status: 409,
        response: { code: 'MEMBER_ACCOUNT_MERGED' },
      });
      expect(
        (
          await models.pushDevices.collection
            .find({})
            .sort({ token: 1 })
            .toArray()
        ).map((row) => [row.token, row.user_id]),
      ).toEqual([
        ['ExponentPushToken[closed-phone]', KEPT],
        ['ExponentPushToken[kept-phone]', KEPT],
      ]);
      expect([...movedIds.friends].sort()).toEqual(
        [FRIEND_HEX.toHexString(), FRIEND_OID.toHexString()].sort(),
      );
      expect(trailRecord?.moved_ids_truncated).toEqual([]);
      const mergeEntry = await models.activity.collection.findOne({
        action: 'member.accounts_merged',
      });
      expect(mergeEntry?.metadata?.audit).toEqual(audit);
      // Ids and counts only: no account number, name, bank, code or key.
      const trailText = JSON.stringify({
        audit: trailRecord?.audit,
        moved_ids: trailRecord?.moved_ids,
        truncated: trailRecord?.moved_ids_truncated,
        entry: mergeEntry?.metadata?.audit,
      });
      for (const value of [
        '222-0',
        'Chai',
        'KBank',
        'Kim',
        'FREEFEE',
        'A-1',
        'B-2',
        'legacy:',
        'closed-key-1',
        'user_id:',
      ]) {
        expect([value, trailText.includes(value)]).toEqual([value, false]);
      }
      for (const list of Object.values(movedIds)) {
        for (const id of list) expect(id).toMatch(/^[0-9a-f]{24}$/);
      }
    }, 30_000);

    it('a retry of the same mergeId replays and moves nothing twice', async () => {
      const first = await runMemberMerge(deps(), input({ mergeId: 'm-2' }));
      const after = await snapshot();
      const again = await runMemberMerge(deps(), input({ mergeId: 'm-2' }));
      expect(again).toEqual({ ...first, duplicate: true });
      // #5601 follow-up 22: the replay adds one personal-data read row and
      // changes nothing else.
      const now = await snapshot();
      const isRead = (row: unknown) =>
        (row as { access_kind?: unknown }).access_kind === 'read';
      expect(now.activity.filter(isRead)).toEqual([
        expect.objectContaining({
          action: ADMIN_V2_MEMBER_MERGE_RESULT_READ_ACTION,
          access_kind: 'read',
        }),
      ]);
      expect({
        ...now,
        activity: now.activity.filter((row) => !isRead(row)),
      }).toEqual(after);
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
      const failure = await settle(runMemberMerge(deps(), input()));
      // Privacy review L-P5: the collection only, never the driver's message,
      // which holds the duplicate key's value.
      expect(failure).toBeInstanceOf(Error);
      expect((failure as Error).message).toBe(
        'member merge: walletadjustments holds a unique key on both accounts; nothing was moved',
      );
      expect(JSON.stringify(failure)).not.toContain('closed-key-1');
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
      // Privacy review M-P1 and L-P4: added to the same record, with one
      // system activity entry (ids and counts only).
      const record = await models.merges.collection.findOne({
        merge_id: 'm-l1',
      });
      expect(record?.moved_ids?.conversions).toContain(String(late._id));
      expect(record?.audit?.moved?.conversions).toBe(5);
      const entry = await models.activity.collection.findOne({
        action: 'member.accounts_merged_late_rows',
      });
      expect(entry).toMatchObject({
        actor_type: 'system',
        entity_id: KEPT.toHexString(),
        metadata: {
          merge_id: 'm-l1',
          kept_user_id: KEPT.toHexString(),
          closed_user_id: CLOSED.toHexString(),
          source: 'after_commit',
          moved: { conversions: 1 },
          moved_ids: { conversions: [String(late._id)] },
        },
      });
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
      const record = await models.merges.collection.findOne({
        merge_id: 'm-sweep',
      });
      expect(record?.moved_ids?.conversions).toContain(String(straggler._id));
      expect(
        await models.activity.collection.countDocuments({
          action: 'member.accounts_merged_late_rows',
          'metadata.source': 'replay',
        }),
      ).toBe(1);
    }, 30_000);

    /**
     * Founder decision, 6 Nov 2026 (privacy review L-P1), on a real database
     * (privacy review round 2, L-R1): the rule reads the closed account's
     * links from the row the lock returns, so it holds only while the lock
     * projects them. The unit fake ignores projections; this does not.
     */
    describe('a merge that moves MyCashback links needs head office (real Mongo)', () => {
      const thailand = {
        scope: { kind: 'country' as const, countryCodes: ['TH'] },
        countrySet: ['TH'],
      };

      it('a country-scoped Super Admin gets the coded 403, and nothing is kept', async () => {
        const before = await snapshot();
        const failure = await settle(
          runMemberMerge(deps(), input({ access: thailand })),
        );
        expect(failure).toBeInstanceOf(ForbiddenException);
        expect((failure as ForbiddenException).getResponse()).toEqual({
          code: ADMIN_V2_MEMBER_MERGE_MYCASHBACK_HQ_ONLY_CODE,
          message: ADMIN_V2_MEMBER_MERGE_MYCASHBACK_HQ_ONLY_MESSAGE,
        });
        expect(await snapshot()).toEqual(before);
      }, 30_000);

      it('the same admin merges once the closed account has no links to move', async () => {
        await models.users.collection.updateOne(
          { _id: CLOSED },
          { $set: { mycashback_linked_ids: [] } },
        );
        const answer = await runMemberMerge(
          deps(),
          input({ mergeId: 'm-scoped', access: thailand }),
        );
        expect(answer.duplicate).toBe(false);
        // The kept account's own link never needed head office.
        expect((await raw(models.users, KEPT))?.mycashback_linked_ids).toEqual([
          MCB_KEPT,
        ]);
      }, 30_000);
    });

    it('a replay or a sweep moves nothing once the closed account no longer points at the kept account (privacy review L-P3)', async () => {
      await runMemberMerge(deps(), input({ mergeId: 'm-unlinked' }));
      const straggler = conversionRow('unlinked', { user_id: CLOSED }, 2);
      await models.conversions.collection.insertOne(straggler);
      // A repair that undid the merge cleared the closed account's pointer.
      await models.users.collection.updateOne(
        { _id: CLOSED },
        { $unset: { merged_into_user_id: '' } },
      );
      const lateEntries = () =>
        models.activity.collection.countDocuments({
          action: 'member.accounts_merged_late_rows',
        });

      await runMemberMerge(deps(), input({ mergeId: 'm-unlinked' }));
      expect((await raw(models.conversions, straggler._id))?.user_id).toEqual(
        CLOSED,
      );

      const result = await runMemberMergeLateSweep(
        {
          memberMergeModel: models.merges,
          models: {
            users: models.users,
            conversions: models.conversions,
            walletAdjustments: models.walletAdjustments,
          },
          adminActivity: new AdminActivityService(
            new MongoAdminActivityAdapter(models.activity),
          ),
        },
        new Date(NOW.getTime() + MEMBER_MERGE_LATE_SWEEP_SETTLE_MS + 60_000),
      );
      expect(result.failures).toHaveLength(1);
      expect((await raw(models.conversions, straggler._id))?.user_id).toEqual(
        CLOSED,
      );
      expect(await lateEntries()).toBe(0);
      const record = await models.merges.collection.findOne({
        merge_id: 'm-unlinked',
      });
      expect(record?.late_sweep_due).toBe(true);
      expect(record?.moved_ids?.conversions).not.toContain(
        String(straggler._id),
      );
    }, 30_000);

    it('a replay or a sweep moves nothing once the closed account was re-pointed at a third account (privacy review round 2, L-R2)', async () => {
      await runMemberMerge(deps(), input({ mergeId: 'm-repointed' }));
      const straggler = conversionRow('repointed', { user_id: CLOSED }, 2);
      await models.conversions.collection.insertOne(straggler);
      // A repair moved the closed account into THIRD: its chain now ends on
      // THIRD, not on the kept account the record names.
      await models.users.collection.updateOne(
        { _id: CLOSED },
        { $set: { merged_into_user_id: THIRD } },
      );
      const lateEntries = () =>
        models.activity.collection.countDocuments({
          action: 'member.accounts_merged_late_rows',
        });

      await runMemberMerge(deps(), input({ mergeId: 'm-repointed' }));
      expect((await raw(models.conversions, straggler._id))?.user_id).toEqual(
        CLOSED,
      );

      const result = await runMemberMergeLateSweep(
        {
          memberMergeModel: models.merges,
          models: {
            users: models.users,
            conversions: models.conversions,
            walletAdjustments: models.walletAdjustments,
          },
          adminActivity: new AdminActivityService(
            new MongoAdminActivityAdapter(models.activity),
          ),
        },
        new Date(NOW.getTime() + MEMBER_MERGE_LATE_SWEEP_SETTLE_MS + 60_000),
      );
      expect(result.failures).toHaveLength(1);
      expect((await raw(models.conversions, straggler._id))?.user_id).toEqual(
        CLOSED,
      );
      expect(await lateEntries()).toBe(0);
      const record = await models.merges.collection.findOne({
        merge_id: 'm-repointed',
      });
      expect(record?.late_sweep_due).toBe(true);
      expect(record?.moved_ids?.conversions).not.toContain(
        String(straggler._id),
      );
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

    /**
     * #4336 slice B2 review L2: which collections the ledger check covers. A
     * mover that says it moved a collection's rows but moved none must abort
     * the merge, for each money collection, with nothing kept.
     */
    describe('the ledger check covers every money collection (review L2)', () => {
      /** The collection's writes report success and write nothing. */
      function silentWrites(model: { collection: mongoose.Collection }) {
        const real = model.collection;
        const collection = new Proxy(real, {
          get(target, prop) {
            if (prop === 'updateMany') {
              return async (
                filter: Record<string, unknown>,
                _update: unknown,
                options?: { session?: mongoose.mongo.ClientSession },
              ) => {
                const n = await target.countDocuments(filter, {
                  session: options?.session,
                });
                return { matchedCount: n, modifiedCount: n };
              };
            }
            if (prop === 'bulkWrite') {
              return async (ops: unknown[]) => ({
                matchedCount: ops.length,
                modifiedCount: ops.length,
              });
            }
            const value = Reflect.get(target, prop, target) as unknown;
            return typeof value === 'function' ? value.bind(target) : value;
          },
        });
        return { collection } as unknown as Model<never>;
      }

      it.each([
        ['conversions'],
        ['withdraws'],
        ['walletAdjustments'],
        ['payoutRecords'],
      ] as const)(
        'a move of %s that writes nothing aborts the merge',
        async (name) => {
          const before = await snapshot();
          await expect(
            runMemberMerge(
              deps(undefined, { [name]: silentWrites(models[name]) }),
              input(),
            ),
          ).rejects.toThrow(/ledger check failed/);
          expect(await snapshot()).toEqual(before);
        },
        30_000,
      );
    });

    it('counts moved conversions whose lifecycle hash was left, in the record and the activity entry (review L3)', async () => {
      await models.conversions.collection.insertOne({
        ...conversionRow('left-hash', { user_id: CLOSED }, 1),
        lifecycle_payload_hash: 'f'.repeat(64),
      });
      await runMemberMerge(deps(), input({ mergeId: 'm-l3' }));
      const record = await models.merges.collection.findOne({
        merge_id: 'm-l3',
      });
      expect(record?.audit).toMatchObject({ conversionHashesLeft: 1 });
      const entry = await models.activity.collection.findOne({});
      expect(entry?.metadata?.audit).toEqual(record?.audit);
    }, 30_000);

    /**
     * #4336 slice B2 review M1: the late sweep. The merge's own pass after
     * the commit can fail, never run (the process stops) or lose a race; the
     * record's `late_sweep_due` marker, written in the merge transaction,
     * makes the scheduled sweep finish the job.
     */
    describe('the late sweep (review M1)', () => {
      const LATER = new Date(
        NOW.getTime() + MEMBER_MERGE_LATE_SWEEP_SETTLE_MS + 60_000,
      );
      const sweep = (
        now: Date,
        overrides: { conversions?: Model<never>; batchSize?: number } = {},
      ) =>
        runMemberMergeLateSweep(
          {
            memberMergeModel: models.merges,
            models: {
              users: models.users,
              conversions: overrides.conversions ?? models.conversions,
              walletAdjustments: models.walletAdjustments,
            },
            adminActivity: new AdminActivityService(
              new MongoAdminActivityAdapter(models.activity),
            ),
            batchSize: overrides.batchSize,
          },
          now,
        );
      const record = (mergeId: string) =>
        models.merges.collection.findOne({ merge_id: mergeId });

      /** Holds the merge open while a late conversion lands on the closed account. */
      async function mergeWithLateRow(
        mergeId: string,
        late: Record<string, unknown>,
        overrides: Partial<MemberMergeMoverModels> = {},
        movers?: readonly MemberMergeMover[],
      ) {
        const hold = held();
        const merge = runMemberMerge(
          deps(hold.stub, overrides, movers),
          input({ mergeId }),
        );
        await hold.paused;
        await models.conversions.collection.insertOne(late);
        hold.open();
        return merge;
      }

      /** A conversions model whose reads outside a transaction throw. */
      function failingSweepReads() {
        const real = models.conversions.collection;
        const collection = new Proxy(real, {
          get(target, prop) {
            if (prop === 'find') {
              return (filter: unknown, options?: { session?: unknown }) => {
                if (!options?.session) throw new Error('store down');
                return target.find(filter as never, options as never);
              };
            }
            const value = Reflect.get(target, prop, target) as unknown;
            return typeof value === 'function' ? value.bind(target) : value;
          },
        });
        return { collection } as unknown as Model<never>;
      }

      it('a merge writes the marker in its transaction; a clean sweep after the settle time clears it', async () => {
        await runMemberMerge(deps(), input({ mergeId: 'm-clean' }));
        expect((await record('m-clean'))?.late_sweep_due).toBe(true);

        const early = await sweep(new Date(NOW.getTime() + 30_000));
        expect(early.swept).toBe(0);
        expect((await record('m-clean'))?.late_sweep_due).toBe(true);

        const result = await sweep(LATER);
        expect(result).toMatchObject({ swept: 1, cleared: 1, moved: 0 });
        expect(await record('m-clean')).toMatchObject({
          late_sweep_due: false,
          late_sweep_cleared_at: LATER,
          late_sweep_lease_until: null,
          late_sweep_attempts: 1,
        });
        // A cleared record is not swept again.
        expect((await sweep(LATER)).swept).toBe(0);
      }, 30_000);

      it('the after-commit pass throws: the sweep moves the late row to the kept account and clears the marker', async () => {
        const late = conversionRow('late-throw', { user_id: CLOSED }, 4);
        const answer = await mergeWithLateRow('m-throw', late, {
          conversions: failingSweepReads(),
        });
        expect(answer.duplicate).toBe(false);
        expect((await raw(models.conversions, late._id))?.user_id).toEqual(
          CLOSED,
        );
        expect((await record('m-throw'))?.late_sweep_due).toBe(true);

        const result = await sweep(LATER);
        expect(result).toMatchObject({ swept: 1, cleared: 1, moved: 1 });
        expect(await raw(models.conversions, late._id)).toMatchObject({
          user_id: KEPT,
          merged_from_user_id: CLOSED,
        });
        expect(await record('m-throw')).toMatchObject({
          late_sweep_due: false,
          late_sweep_moved: 1,
        });
        // The sweep's move is on the same record, with a system entry.
        expect((await record('m-throw'))?.moved_ids?.conversions).toContain(
          String(late._id),
        );
        expect(
          await models.activity.collection.findOne({
            action: 'member.accounts_merged_late_rows',
          }),
        ).toMatchObject({
          actor_type: 'system',
          metadata: {
            source: 'late_sweep',
            moved: { conversions: 1 },
            moved_ids: { conversions: [String(late._id)] },
          },
        });
      }, 30_000);

      it('the process stops after the commit (no after-commit pass): the sweep finishes the move', async () => {
        const late = conversionRow(
          'late-restart',
          { aff_sub1: tag(CLOSED) },
          5,
        );
        const noPass = MEMBER_MERGE_RECORD_MOVERS.map((mover) => ({
          fields: mover.fields,
          move: mover.move,
        }));
        await mergeWithLateRow('m-restart', late, {}, noPass);
        expect((await raw(models.conversions, late._id))?.aff_sub1).toBe(
          tag(CLOSED),
        );

        await sweep(LATER);
        expect(await raw(models.conversions, late._id)).toMatchObject({
          user_id: KEPT,
          aff_sub1: tag(KEPT),
        });
        expect((await record('m-restart'))?.late_sweep_due).toBe(false);
        expect(await conversionTotal(CLOSED, 'THB')).toBe(0);
      }, 30_000);

      /** A partner take-back line (#3107 D3-B): written outside any member lock. */
      const takeBackLine = (owner: unknown, key: string) => ({
        _id: new Types.ObjectId(),
        user_id: owner,
        type: 'debit',
        amount: 12.5,
        currency: 'THB',
        reason: 'Lazada notice: Order was cancelled or returned',
        admin_id: 'system:partner-reversal',
        admin_name: 'Partner notice (automatic)',
        idempotency_key: key,
        idempotency_effect_hash: 'a'.repeat(64),
      });

      /** Holds the merge open while a take-back line lands on the closed account. */
      async function mergeWithLateLine(
        mergeId: string,
        line: Record<string, unknown>,
        movers?: readonly MemberMergeMover[],
      ) {
        const hold = held();
        const merge = runMemberMerge(
          deps(hold.stub, {}, movers),
          input({ mergeId }),
        );
        await hold.paused;
        await models.walletAdjustments.collection.insertOne(line);
        hold.open();
        return merge;
      }

      it('#5862 X2: a take-back line written for the closed account while the merge ran moves to the kept account right after the commit', async () => {
        const line = takeBackLine(CLOSED, 'partner-reversal:late:1:take_back');
        await mergeWithLateLine('m-line', line);

        expect(await raw(models.walletAdjustments, line._id)).toMatchObject({
          user_id: KEPT,
          amount: 12.5,
          idempotency_key: 'partner-reversal:late:1:take_back',
        });
        expect(
          await models.walletAdjustments.collection.countDocuments({
            user_id: { $in: [CLOSED, CLOSED.toHexString()] },
          }),
        ).toBe(0);
        expect(
          (await record('m-line'))?.moved_ids?.walletadjustments,
        ).toContain(String(line._id));
      }, 30_000);

      it('#5862 X2: the process stops after the commit: the sweep moves the late line (its stored id form kept) and clears the marker', async () => {
        const line = takeBackLine(
          CLOSED.toHexString(),
          'partner-reversal:late:2:take_back',
        );
        const noPass = MEMBER_MERGE_RECORD_MOVERS.map((mover) => ({
          fields: mover.fields,
          move: mover.move,
        }));
        await mergeWithLateLine('m-line-restart', line, noPass);
        expect((await raw(models.walletAdjustments, line._id))?.user_id).toBe(
          CLOSED.toHexString(),
        );

        const result = await sweep(LATER);

        expect(result).toMatchObject({ swept: 1, cleared: 1, moved: 1 });
        expect((await raw(models.walletAdjustments, line._id))?.user_id).toBe(
          KEPT.toHexString(),
        );
        expect((await record('m-line-restart'))?.late_sweep_due).toBe(false);
      }, 30_000);

      it('the after-commit pass loses a race to a lifecycle change: the row is left, then swept with the new hash (review L1)', async () => {
        const base = conversionRow('late-race', { user_id: CLOSED }, 6);
        const late = {
          ...base,
          lifecycle_transition_version: 1,
          lifecycle_payload_hash: conversionLifecyclePayloadHash(base),
        };
        const real = models.conversions.collection;
        let raced = false;
        const racing = new Proxy(real, {
          get(target, prop) {
            // After the commit the pass writes one row at a time.
            if (prop === 'updateOne') {
              return async (
                filter: never,
                update: never,
                options?: { session?: unknown },
              ) => {
                if (!options?.session && !raced) {
                  raced = true;
                  // A lifecycle transition commits between the sweep's read
                  // and its write: a new status, version and hash.
                  const next = { ...base, conversion_status: 'paid' };
                  await target.updateOne(
                    { _id: late._id },
                    {
                      $set: {
                        conversion_status: 'paid',
                        lifecycle_transition_version: 2,
                        lifecycle_payload_hash:
                          conversionLifecyclePayloadHash(next),
                      },
                    },
                  );
                }
                return target.updateOne(filter, update, options as never);
              };
            }
            const value = Reflect.get(target, prop, target) as unknown;
            return typeof value === 'function' ? value.bind(target) : value;
          },
        });
        await mergeWithLateRow('m-race', late, {
          conversions: { collection: racing } as unknown as Model<never>,
        });
        expect(raced).toBe(true);
        // The stale write missed: the row is as the transition left it.
        expect(await raw(models.conversions, late._id)).toMatchObject({
          user_id: CLOSED,
          conversion_status: 'paid',
          lifecycle_transition_version: 2,
        });

        await sweep(LATER);
        const swept = await raw(models.conversions, late._id);
        expect(swept).toMatchObject({
          user_id: KEPT,
          conversion_status: 'paid',
        });
        expect(swept?.lifecycle_payload_hash).toBe(
          conversionLifecyclePayloadHash(swept as Record<string, unknown>),
        );
        expect((await record('m-race'))?.late_sweep_due).toBe(false);
      }, 30_000);

      it('a sweep pass whose write loses a race runs again, and clears the marker only after a pass finds nothing', async () => {
        const base = conversionRow('late-repass', { user_id: CLOSED }, 9);
        const late = {
          ...base,
          lifecycle_transition_version: 1,
          lifecycle_payload_hash: conversionLifecyclePayloadHash(base),
        };
        const noPass = MEMBER_MERGE_RECORD_MOVERS.map((mover) => ({
          fields: mover.fields,
          move: mover.move,
        }));
        await mergeWithLateRow('m-repass', late, {}, noPass);
        const real = models.conversions.collection;
        let raced = false;
        const racing = new Proxy(real, {
          get(target, prop) {
            if (prop === 'updateOne') {
              return async (
                filter: never,
                update: never,
                options?: unknown,
              ) => {
                if (!raced) {
                  raced = true;
                  const next = { ...base, conversion_status: 'paid' };
                  await target.updateOne(
                    { _id: late._id },
                    {
                      $set: {
                        conversion_status: 'paid',
                        lifecycle_transition_version: 2,
                        lifecycle_payload_hash:
                          conversionLifecyclePayloadHash(next),
                      },
                    },
                  );
                }
                return target.updateOne(filter, update, options as never);
              };
            }
            const value = Reflect.get(target, prop, target) as unknown;
            return typeof value === 'function' ? value.bind(target) : value;
          },
        });

        // Pass 1 finds the row and loses the race, pass 2 moves it, pass 3
        // finds nothing and clears the marker, all in one run.
        const result = await sweep(LATER, {
          conversions: { collection: racing } as unknown as Model<never>,
        });
        expect(raced).toBe(true);
        expect(result).toMatchObject({ swept: 1, cleared: 1, moved: 2 });
        expect(await raw(models.conversions, late._id)).toMatchObject({
          user_id: KEPT,
          conversion_status: 'paid',
        });
        expect((await record('m-repass'))?.late_sweep_due).toBe(false);
      }, 30_000);

      it('a sweep that fails keeps the marker, counts the attempt, frees the lease and reports it; the next one clears it', async () => {
        const late = conversionRow('late-fail', { user_id: CLOSED }, 7);
        await mergeWithLateRow('m-fail', late, {
          conversions: failingSweepReads(),
        });

        const failed = await sweep(LATER, { conversions: failingSweepReads() });
        expect(failed.failures).toEqual([
          { mergeId: 'm-fail', attempts: 1, error: 'Error' },
        ]);
        expect(await record('m-fail')).toMatchObject({
          late_sweep_due: true,
          late_sweep_attempts: 1,
          late_sweep_last_error: 'Error',
          late_sweep_lease_until: null,
        });

        const next = await sweep(LATER);
        expect(next).toMatchObject({ swept: 1, cleared: 1, moved: 1 });
        expect(await record('m-fail')).toMatchObject({
          late_sweep_due: false,
          late_sweep_attempts: 2,
          late_sweep_last_error: null,
        });
        expect((await raw(models.conversions, late._id))?.user_id).toEqual(
          KEPT,
        );
      }, 30_000);

      it('a record another runner holds is skipped until its lease ends', async () => {
        await runMemberMerge(deps(), input({ mergeId: 'm-lease' }));
        await models.merges.collection.updateOne(
          { merge_id: 'm-lease' },
          {
            $set: {
              late_sweep_lease_until: new Date(LATER.getTime() + 60_000),
              late_sweep_lease_token: 'other-runner',
            },
          },
        );
        expect((await sweep(LATER)).swept).toBe(0);
        const after = new Date(LATER.getTime() + 2 * 60_000);
        expect(await sweep(after)).toMatchObject({ swept: 1, cleared: 1 });
      }, 30_000);

      it('is bounded: one run sweeps at most its batch, oldest merge first', async () => {
        await runMemberMerge(deps(), input({ mergeId: 'm-first' }));
        await runMemberMerge(
          deps(),
          input({
            mergeId: 'm-second',
            keptUserId: OTHER.toHexString(),
            closedUserId: THIRD.toHexString(),
            now: new Date(NOW.getTime() + 1_000),
          }),
        );
        expect(await sweep(LATER, { batchSize: 1 })).toMatchObject({
          swept: 1,
          cleared: 1,
        });
        expect((await record('m-first'))?.late_sweep_due).toBe(false);
        expect((await record('m-second'))?.late_sweep_due).toBe(true);
        await sweep(LATER, { batchSize: 1 });
        expect((await record('m-second'))?.late_sweep_due).toBe(false);
      }, 30_000);

      it('a kept account whose merge chain cannot be followed fails the sweep and keeps the marker (never moves to a guess)', async () => {
        await runMemberMerge(deps(), input({ mergeId: 'm-broken' }));
        const late = conversionRow('late-broken', { user_id: CLOSED }, 8);
        await models.conversions.collection.insertOne(late);
        await models.users.collection.updateOne(
          { _id: KEPT },
          { $set: { merged_into_user_id: 'not-an-id' } },
        );
        const result = await sweep(LATER);
        expect(result.failures).toHaveLength(1);
        expect((await record('m-broken'))?.late_sweep_due).toBe(true);
        expect((await raw(models.conversions, late._id))?.user_id).toEqual(
          CLOSED,
        );
      }, 30_000);
    });

    it('#5862 X3 (founder decision #5376): a disabled account is refused from the locked row, and nothing moves', async () => {
      await models.users.collection.updateOne(
        { _id: CLOSED },
        { $set: { disabled: true } },
      );
      const before = await snapshot();

      const refused = await settle(
        runMemberMerge(deps(), input({ mergeId: 'm-x3' })),
      );

      expect(refused).toEqual(
        new ConflictException(adminV2MemberMergeDisabledMessage('Closed Chai')),
      );
      expect(await snapshot()).toEqual(before);
    }, 30_000);

    describe('a GoGoPass waiver slot both accounts used (#5862 X4)', () => {
      const benefitRow = (user: Types.ObjectId, slot: number) => ({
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
      const slotsOf = async (user: Types.ObjectId) =>
        (
          await models.gogopassBenefitRedemptions.collection
            .find({ user_id: user, period_start: PERIOD })
            .toArray()
        )
          .map((row) => row.slot as number)
          .sort();

      it('the clashing waiver takes the free slot of the same month, so the kept account has no extra free withdrawal', async () => {
        await models.gogopassBenefitRedemptions.collection.deleteMany({});
        const closedRow = benefitRow(CLOSED, 1);
        await models.gogopassBenefitRedemptions.collection.insertMany([
          closedRow,
          benefitRow(KEPT, 1),
        ]);

        await runMemberMerge(deps(), input({ mergeId: 'm-x4' }));

        // Both waivers the member used this month count on the kept
        // account: its month is full (2 of 2), the existing slot kept its
        // number, and nothing stays behind.
        expect(await slotsOf(KEPT)).toEqual([1, 2]);
        expect(await slotsOf(CLOSED)).toEqual([]);
        const moved =
          await models.gogopassBenefitRedemptions.collection.findOne({
            withdraw_id: closedRow.withdraw_id,
          });
        expect(moved).toMatchObject({
          user_id: KEPT,
          slot: 2,
          withdraw_id: closedRow.withdraw_id,
          discount_amount: 20,
        });
        const record = await models.merges.collection.findOne({
          merge_id: 'm-x4',
        });
        expect(record?.audit?.moved?.gogopass_benefit_redemptions).toBe(1);
        expect(record?.audit?.left?.gogopass_benefit_redemptions).toBe(0);
      }, 30_000);

      it('control: a kept month already full keeps the clashing waiver on the closed account, as before', async () => {
        await models.gogopassBenefitRedemptions.collection.deleteMany({});
        await models.gogopassBenefitRedemptions.collection.insertMany([
          benefitRow(CLOSED, 1),
          benefitRow(KEPT, 1),
          benefitRow(KEPT, 2),
        ]);

        await runMemberMerge(deps(), input({ mergeId: 'm-x4-full' }));

        expect(await slotsOf(KEPT)).toEqual([1, 2]);
        expect(await slotsOf(CLOSED)).toEqual([1]);
        const record = await models.merges.collection.findOne({
          merge_id: 'm-x4-full',
        });
        expect(record?.audit?.left?.gogopass_benefit_redemptions).toBe(1);
      }, 30_000);
    });

    describe('a friend whose move would close a referral loop (#5862 X5)', () => {
      it('the kept account invited by a friend of the closed one: that friend loses the inviter link instead of looping, and the merge records it', async () => {
        // K was invited by F1, and F1 by the closed account: moving F1 to K
        // would make K and F1 each other's inviter.
        await models.users.collection.updateOne(
          { _id: KEPT },
          { $set: { referred_by: FRIEND_HEX.toHexString() } },
        );

        const answer = await runMemberMerge(deps(), input({ mergeId: 'm-x5' }));

        expect(await raw(models.users, FRIEND_HEX)).not.toHaveProperty(
          'referred_by',
        );
        expect((await raw(models.users, FRIEND_OID))?.referred_by).toEqual(
          KEPT,
        );
        expect((await raw(models.users, KEPT))?.referred_by).toBe(
          FRIEND_HEX.toHexString(),
        );
        expect(answer.moved.friendsInvited).toBe(1);
        const record = await models.merges.collection.findOne({
          merge_id: 'm-x5',
        });
        expect(record?.audit?.removed?.friends).toBe(1);
        expect(record?.removed_ids?.friends).toEqual([
          FRIEND_HEX.toHexString(),
        ]);
        expect(record?.moved_ids?.friends).toEqual([FRIEND_OID.toHexString()]);
        const entry = await models.activity.collection.findOne({
          action: 'member.accounts_merged',
        });
        expect(entry?.metadata?.audit?.removed?.friends).toBe(1);
      }, 30_000);

      it('the walk reads the closed account as merged: its own old inviter chain drops nobody', async () => {
        // K was invited by the closed account, which (a legacy loop) was
        // invited by F1. Once merged, the closed account is K, so K's chain
        // stops at K and F1 moves; read raw, the closed account's own
        // inviter would have dropped F1's link for a loop that is gone.
        await models.users.collection.updateOne(
          { _id: CLOSED },
          { $set: { referred_by: FRIEND_HEX.toHexString() } },
        );

        await runMemberMerge(deps(), input({ mergeId: 'm-x5-legacy' }));

        expect((await raw(models.users, FRIEND_HEX))?.referred_by).toBe(
          KEPT.toHexString(),
        );
        expect((await raw(models.users, FRIEND_OID))?.referred_by).toEqual(
          KEPT,
        );
      }, 30_000);

      it('a loop through people in between is found too (K, then Third, then F1)', async () => {
        await models.users.collection.updateOne(
          { _id: KEPT },
          { $set: { referred_by: THIRD.toHexString() } },
        );
        await models.users.collection.updateOne(
          { _id: THIRD },
          { $set: { referred_by: FRIEND_HEX.toHexString() } },
        );

        await runMemberMerge(deps(), input({ mergeId: 'm-x5-deep' }));

        expect(await raw(models.users, FRIEND_HEX)).not.toHaveProperty(
          'referred_by',
        );
        expect((await raw(models.users, FRIEND_OID))?.referred_by).toEqual(
          KEPT,
        );
      }, 30_000);

      it('reads in the merge run: an inviter link the merge wrote before the friends move is seen (#9101)', async () => {
        // A mover ahead of the record movers records, inside the merge's
        // session, that F1 invited K. The loop check must read it in the
        // run: a read outside it would let F1 move and close a loop.
        const writesKeptInviter: MemberMergeMover = {
          fields: [],
          move: async (context) => {
            await models.users.collection.updateOne(
              { _id: KEPT },
              { $set: { referred_by: FRIEND_HEX.toHexString() } },
              { session: context.session },
            );
            return {};
          },
        };

        await runMemberMerge(
          deps(undefined, {}, [
            writesKeptInviter,
            ...MEMBER_MERGE_RECORD_MOVERS,
          ]),
          input({ mergeId: 'm-x5-in-run' }),
        );

        expect(await raw(models.users, FRIEND_HEX)).not.toHaveProperty(
          'referred_by',
        );
        expect((await raw(models.users, FRIEND_OID))?.referred_by).toEqual(
          KEPT,
        );
        expect((await raw(models.users, KEPT))?.referred_by).toBe(
          FRIEND_HEX.toHexString(),
        );
      }, 30_000);
    });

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
