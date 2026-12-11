import { resolveMarketAvailability } from '@gogocash/contracts';
import mongoose, { type Connection, type Model, Types } from 'mongoose';

import { MongoAdminActivityAdapter } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from 'src/admin/activity/schemas/admin-activity-event.schema';
import {
  Membership,
  MembershipSchema,
} from 'src/admin/membership/schemas/membership.schema';
import {
  RewardKeyRefusal,
  RewardKeyRefusalSchema,
  RewardKeyRelease,
  RewardKeyReleaseSchema,
} from 'src/admin/rewards/schemas/reward-key.schema';
import {
  WalletAdjustment,
  WalletAdjustmentSchema,
} from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { Quest, QuestSchema } from 'src/point/schemas/quest.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  UserMyCashback,
  UserMyCashbackSchema,
} from 'src/user/schemas/user-my-cashback.schema';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import {
  ACCOUNT_CLOSURE_ALREADY_FILED,
  ACCOUNT_CLOSURE_BALANCE_CHANGED,
  ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY,
} from './account-closure-payout';
import { MongoAccountClosurePayoutAdapter } from './account-closure-payout.mongo.adapter';
import { AccountClosurePayoutService } from './account-closure-payout.service';
import { Conversion, ConversionSchema } from './schemas/conversion.schema';
import { FeeRate, FeeRateSchema } from './schemas/feeRate.schema';
import {
  GoGoPassBenefitRedemption,
  GoGoPassBenefitRedemptionSchema,
} from './schemas/gogopass-benefit-redemption.schema';
import { RewardList, RewardListSchema } from './schemas/rewardList.schema';
import {
  WithdrawFeeCouponRedemption,
  WithdrawFeeCouponRedemptionSchema,
} from './schemas/withdraw-fee-coupon-redemption.schema';
import {
  WithdrawFeeCoupon,
  WithdrawFeeCouponSchema,
} from './schemas/withdraw-fee-coupon.schema';
import { Withdraw, WithdrawSchema } from './schemas/withdraw.schema';
import {
  WithdrawMethod,
  WithdrawMethodSchema,
} from './schemas/withdrawMethod.schema';
import { MongoWithdrawStoreAdapter } from './withdraw-store.mongo.adapter';
import { WithdrawService } from './withdraw.service';

/**
 * #3113 Call 4 real-Mongo replica-set spec:
 * 1. Concurrent re-filing race (`account-closure:v1:2`) when both callers miss
 *    the pre-lock early replay read -> serialized lock + in-transaction replay
 *    returns one payout `_id` and stores one row.
 * 2. Companion blocker filter (`parent_withdraw_id`, `mycashback_voided_at`):
 *    matching live paid companion blocks `409 ACCOUNT_CLOSURE_ALREADY_FILED`;
 *    unrelated, voided, and released companions permit re-filing.
 * 3. Non-string stored status (`['returned']`) fails closed (`409` / skip).
 * 4. Locked full-balance check (`409 ACCOUNT_CLOSURE_BALANCE_CHANGED`) refuses
 *    a stale partial amount and `fileForDeletion` re-plans once to file the
 *    full unlocked amount.
 * 5. No attempt limit (founder decision 1C, 11 Dec 2026): after 10 released
 *    closure payouts, `fileForDeletion` files attempt 11 through the plan, the
 *    key check and the locked guard.
 *
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback replica set URI (run with
 * `npm run test:mongo -w gogocash-api -- src/withdraw/account-closure-payout-refile.mongo.spec.ts`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type AnyModel = Model<any>;

describeLocalMongo(
  'closure payout re-filing on a real replica set (#3113 Call 4)',
  () => {
    jest.setTimeout(60_000);
    const database = `closure_payout_refile_${process.pid}_${Date.now()}`;
    const switchBefore = process.env.ACCOUNT_CLOSURE_PAYOUT_ENABLED;
    let connection: Connection;
    let userModel: AnyModel;
    let withdrawModel: AnyModel;
    let feeRateModel: AnyModel;
    let conversionModel: AnyModel;
    let withdrawMethodModel: AnyModel;
    let activityModel: AnyModel;
    let withdrawService: WithdrawService;
    let closureService: AccountClosurePayoutService;
    let nextConvId = 1;

    beforeAll(async () => {
      process.env.ACCOUNT_CLOSURE_PAYOUT_ENABLED = '1';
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

      userModel = connection.model(User.name, UserSchema) as AnyModel;
      withdrawModel = connection.model(
        Withdraw.name,
        WithdrawSchema,
      ) as AnyModel;
      feeRateModel = connection.model(FeeRate.name, FeeRateSchema) as AnyModel;
      const offerModel = connection.model(Offer.name, OfferSchema) as AnyModel;
      conversionModel = connection.model(
        Conversion.name,
        ConversionSchema,
      ) as AnyModel;
      const rewardListModel = connection.model(
        RewardList.name,
        RewardListSchema,
      ) as AnyModel;
      const questModel = connection.model(Quest.name, QuestSchema) as AnyModel;
      withdrawMethodModel = connection.model(
        WithdrawMethod.name,
        WithdrawMethodSchema,
      ) as AnyModel;
      const userMyCashbackModel = connection.model(
        UserMyCashback.name,
        UserMyCashbackSchema,
      ) as AnyModel;
      const couponModel = connection.model(
        WithdrawFeeCoupon.name,
        WithdrawFeeCouponSchema,
      ) as AnyModel;
      const couponRedemptionModel = connection.model(
        WithdrawFeeCouponRedemption.name,
        WithdrawFeeCouponRedemptionSchema,
      ) as AnyModel;
      const gogopassModel = connection.model(
        GoGoPassBenefitRedemption.name,
        GoGoPassBenefitRedemptionSchema,
      ) as AnyModel;
      const membershipModel = connection.model(
        Membership.name,
        MembershipSchema,
      ) as AnyModel;
      const walletAdjustmentModel = connection.model(
        WalletAdjustment.name,
        WalletAdjustmentSchema,
      ) as AnyModel;
      const rewardKeyRefusalModel = connection.model(
        RewardKeyRefusal.name,
        RewardKeyRefusalSchema,
      ) as AnyModel;
      const rewardKeyReleaseModel = connection.model(
        RewardKeyRelease.name,
        RewardKeyReleaseSchema,
      ) as AnyModel;
      activityModel = connection.model(
        AdminActivityEvent.name,
        AdminActivityEventSchema,
      ) as AnyModel;

      await Promise.all(
        Object.values(connection.models).map((model) => model.init()),
      );
      for (const model of Object.values(connection.models)) {
        await connection
          .createCollection(model.collection.collectionName)
          .catch(() => undefined);
      }

      const adminActivity = new AdminActivityService(
        new MongoAdminActivityAdapter(activityModel as never),
      );
      const marketAvailability = {
        getAvailability: jest
          .fn()
          .mockResolvedValue(resolveMarketAvailability([])),
      };

      withdrawService = new WithdrawService(
        userModel,
        withdrawModel,
        feeRateModel,
        offerModel,
        conversionModel,
        rewardListModel,
        questModel,
        withdrawMethodModel,
        userMyCashbackModel,
        couponModel,
        couponRedemptionModel,
        gogopassModel,
        membershipModel,
        walletAdjustmentModel,
        {} as never,
        {} as never,
        connection,
        adminActivity,
        { dispatch: jest.fn().mockResolvedValue(undefined) } as never,
        { dispatch: jest.fn().mockResolvedValue(undefined) } as never,
        {} as never,
        { ensureReady: jest.fn().mockResolvedValue(undefined) } as never,
        marketAvailability as never,
        undefined,
        undefined,
        undefined,
        rewardKeyRefusalModel,
        rewardKeyReleaseModel,
      );

      jest
        .spyOn(withdrawService, 'convertCurrencyUsd')
        .mockImplementation(async (_c: string, amount: number) => ({
          usdAmount: amount,
          exchangeRate: 1,
        }));
      jest
        .spyOn(withdrawService, 'convertCurrencyThb')
        .mockImplementation(async (_c: string, amount: number) => ({
          amount,
          exchangeRate: 1,
        }));

      const closureStore = new MongoAccountClosurePayoutAdapter(
        userModel as never,
        withdrawModel as never,
        withdrawMethodModel as never,
      );
      closureService = new AccountClosurePayoutService(
        closureStore,
        withdrawService,
        marketAvailability as never,
        {
          setAccountClosurePayout: jest.fn(),
          setAccountClosurePayoutCancel: jest.fn(),
          setAccountClosurePayoutSweep: jest.fn(),
        } as never,
      );
    });

    beforeEach(async () => {
      jest.restoreAllMocks();
      jest
        .spyOn(withdrawService, 'convertCurrencyUsd')
        .mockImplementation(async (_c: string, amount: number) => ({
          usdAmount: amount,
          exchangeRate: 1,
        }));
      jest
        .spyOn(withdrawService, 'convertCurrencyThb')
        .mockImplementation(async (_c: string, amount: number) => ({
          amount,
          exchangeRate: 1,
        }));
      await Promise.all([
        userModel.deleteMany({}),
        withdrawModel.deleteMany({}),
        feeRateModel.deleteMany({}),
        conversionModel.deleteMany({}),
        withdrawMethodModel.deleteMany({}),
        activityModel.deleteMany({}),
      ]);
      await feeRateModel.create({
        system: 0,
        store: 0,
        max_cap: 100_000,
        fee_withdraw_thb: 20,
        fee_withdraw_usd: 1,
        minimum_withdraw_thb: 50,
        minimum_withdraw_usd: 5,
      });
    });

    afterAll(async () => {
      if (switchBefore === undefined) {
        delete process.env.ACCOUNT_CLOSURE_PAYOUT_ENABLED;
      } else {
        process.env.ACCOUNT_CLOSURE_PAYOUT_ENABLED = switchBefore;
      }
      if (connection) {
        await Promise.allSettled(
          Object.values(connection.models).map((model) => model.init()),
        );
        try {
          await connection.dropDatabase();
        } finally {
          await connection.close();
        }
      }
    });

    async function seedPayableMember(amountThb: number) {
      const memberId = new Types.ObjectId();
      await userModel.collection.insertOne({
        _id: memberId,
        username: `closure-${memberId.toHexString().slice(-6)}`,
        email: `closure-${memberId.toHexString().slice(-6)}@example.test`,
        market: 'TH',
        wallet_frozen: false,
        anonymized_at: null,
        deletion_requested_at: new Date('2026-10-30T03:00:00.000Z'),
        withdraw_lock_seq: 0,
      });
      await withdrawMethodModel.collection.insertOne({
        _id: new Types.ObjectId(),
        user_id: memberId,
        account_no: '0012345678',
        account_name: 'Alice Closure',
        bank_name: 'KBANK',
        bank_code: '004',
        is_default: true,
        needs_update_at: null,
      });
      await conversionModel.collection.insertOne({
        _id: new Types.ObjectId(),
        conversion_id: Date.now() * 100 + nextConvId++,
        offer_id: 1,
        offer_name: 'shopee',
        merchant_id: 1,
        user_id: memberId,
        aff_sub1: `user_id:${memberId.toHexString()}`,
        conversion_status: 'approved',
        currency: 'THB',
        payout: amountThb,
        sale_amount: amountThb * 10,
        locked_cashback: amountThb,
        datetime_conversion: new Date('2026-10-01T00:00:00.000Z'),
      });
      return memberId;
    }

    const dtoFor = (amount: number) => ({
      account_name: 'Alice Closure',
      account_number: '0012345678',
      bank_name: 'KBANK',
      amount_net: amount,
      amount_total: amount,
      currency: 'THB',
    });

    it('concurrent re-filing misses pre-lock replay read -> serializes in transaction and stores one account-closure:v1:2 row', async () => {
      const memberId = await seedPayableMember(500);
      await withdrawModel.collection.insertOne({
        _id: new Types.ObjectId(),
        user_id: memberId,
        idempotency_key: ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY,
        status: 'rejected',
        method: 'bank_transfer',
        currency: 'THB',
        amount_net: 500,
        amount_total: 500,
        withdraw_fee_final: 0,
        account_closure_payout: true,
      });

      // Hold both pre-lock early replay reads until both callers have missed.
      const origEarlyRead =
        MongoWithdrawStoreAdapter.prototype.findSpentWithdrawCommand;
      let parked = 0;
      let releaseBarrier!: () => void;
      const bothMissed = new Promise<void>((resolve) => {
        releaseBarrier = resolve;
      });
      const earlySpy = jest
        .spyOn(MongoWithdrawStoreAdapter.prototype, 'findSpentWithdrawCommand')
        .mockImplementation(async function (
          this: MongoWithdrawStoreAdapter,
          userId,
          command,
        ) {
          const res = await origEarlyRead.call(this, userId, command);
          parked += 1;
          if (parked === 2) releaseBarrier();
          await bothMissed;
          return res;
        });

      try {
        const [first, second] = await Promise.all([
          withdrawService.createBankTransfer(
            dtoFor(500) as never,
            memberId.toHexString(),
            `${ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY}:2`,
            { accountClosure: true },
          ),
          withdrawService.createBankTransfer(
            dtoFor(500) as never,
            memberId.toHexString(),
            `${ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY}:2`,
            { accountClosure: true },
          ),
        ]);

        expect(String(first.data._id)).toBe(String(second.data._id));
        expect([first.reused, second.reused].sort()).toEqual([false, true]);
      } finally {
        earlySpy.mockRestore();
      }

      const attempt2Rows = await withdrawModel.collection
        .find({
          user_id: memberId,
          idempotency_key: `${ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY}:2`,
        })
        .toArray();
      expect(attempt2Rows).toHaveLength(1);
      expect(attempt2Rows[0]).toMatchObject({
        amount_net: 500,
        withdraw_fee_final: 0,
        account_closure_payout: true,
      });
    });

    it('companion blocker: matching live paid companion blocks 409, while unrelated/voided/released companions allow re-filing', async () => {
      // 1. Matching live paid companion blocks.
      const blockedMember = await seedPayableMember(500);
      const blockedParentId = new Types.ObjectId();
      await withdrawModel.collection.insertMany([
        {
          _id: blockedParentId,
          user_id: blockedMember,
          idempotency_key: ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY,
          status: 'rejected',
          method: 'bank_transfer',
          currency: 'THB',
          amount_net: 500,
          amount_total: 500,
        },
        {
          _id: new Types.ObjectId(),
          user_id: blockedMember,
          parent_withdraw_id: blockedParentId,
          mycashback_voided_at: null,
          status: 'paid',
          method: 'bank_transfer',
          currency: 'THB',
          amount_net: 50,
          amount_total: 50,
        },
      ]);

      await expect(
        withdrawService.createBankTransfer(
          dtoFor(500) as never,
          blockedMember.toHexString(),
          `${ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY}:2`,
          { accountClosure: true },
        ),
      ).rejects.toMatchObject({
        status: 409,
        response: expect.objectContaining({
          code: ACCOUNT_CLOSURE_ALREADY_FILED,
        }),
      });
      expect(
        await withdrawModel.collection.countDocuments({
          user_id: blockedMember,
        }),
      ).toBe(2);

      // 2. Unrelated + voided + released companions do not block.
      const allowedMember = await seedPayableMember(500);
      const allowedParentId = new Types.ObjectId();
      const otherParentId = new Types.ObjectId();
      await withdrawModel.collection.insertMany([
        {
          _id: allowedParentId,
          user_id: allowedMember,
          idempotency_key: ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY,
          status: 'rejected',
          method: 'bank_transfer',
          currency: 'THB',
          amount_net: 500,
          amount_total: 500,
        },
        {
          _id: new Types.ObjectId(),
          user_id: allowedMember,
          parent_withdraw_id: otherParentId,
          mycashback_voided_at: null,
          status: 'paid',
          method: 'bank_transfer',
          currency: 'THB',
          amount_net: 50,
          amount_total: 50,
        },
        {
          _id: new Types.ObjectId(),
          user_id: allowedMember,
          parent_withdraw_id: allowedParentId,
          mycashback_voided_at: new Date('2026-10-15T00:00:00.000Z'),
          status: 'pending',
          method: 'bank_transfer',
          currency: 'THB',
          amount_net: 50,
          amount_total: 50,
        },
        {
          _id: new Types.ObjectId(),
          user_id: allowedMember,
          parent_withdraw_id: allowedParentId,
          mycashback_voided_at: null,
          status: 'rejected',
          method: 'bank_transfer',
          currency: 'THB',
          amount_net: 50,
          amount_total: 50,
        },
      ]);

      const refiled = await withdrawService.createBankTransfer(
        dtoFor(500) as never,
        allowedMember.toHexString(),
        `${ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY}:2`,
        { accountClosure: true },
      );
      expect(refiled.reused).toBe(false);
      expect(
        await withdrawModel.collection.countDocuments({
          user_id: allowedMember,
          idempotency_key: `${ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY}:2`,
        }),
      ).toBe(1);
    });

    it('non-string stored status ["returned"] fails closed in both fileForDeletion and locked createBankTransfer', async () => {
      const memberId = await seedPayableMember(500);
      await withdrawModel.collection.insertOne({
        _id: new Types.ObjectId(),
        user_id: memberId,
        idempotency_key: ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY,
        status: ['returned'],
        method: 'bank_transfer',
        currency: 'THB',
        amount_net: 500,
        amount_total: 500,
      });

      await expect(
        closureService.fileForDeletion(memberId.toHexString()),
      ).resolves.toEqual({ kind: 'skipped', reason: 'already_filed' });

      await expect(
        withdrawService.createBankTransfer(
          dtoFor(500) as never,
          memberId.toHexString(),
          `${ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY}:2`,
          { accountClosure: true },
        ),
      ).rejects.toMatchObject({
        status: 409,
        response: expect.objectContaining({
          code: ACCOUNT_CLOSURE_ALREADY_FILED,
        }),
      });
    });

    // #3113 founder decision 1C (11 Dec 2026): no limit on closure payout
    // attempts. https://github.com/mygogocash/gogocash-monorepo/issues/3113#issuecomment-7620313302
    it('no attempt limit: after 10 rejected or returned closure payouts, fileForDeletion files attempt 11 for the whole 500 THB, fee-free', async () => {
      const memberId = await seedPayableMember(500);
      await withdrawModel.collection.insertMany(
        Array.from({ length: 10 }, (_, i) => ({
          _id: new Types.ObjectId(),
          user_id: memberId,
          idempotency_key:
            i === 0
              ? ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY
              : `${ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY}:${i + 1}`,
          status: i % 2 === 0 ? 'rejected' : 'returned',
          method: 'bank_transfer',
          currency: 'THB',
          amount_net: 500,
          amount_total: 500,
          withdraw_fee_final: 0,
          account_closure_payout: true,
        })),
      );

      const outcome = await closureService.fileForDeletion(
        memberId.toHexString(),
      );
      expect(outcome).toMatchObject({
        kind: 'filed',
        amount: 500,
        currency: 'THB',
        replayed: false,
      });
      const attempt11 = await withdrawModel.collection
        .find({
          user_id: memberId,
          idempotency_key: `${ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY}:11`,
        })
        .toArray();
      expect(attempt11).toHaveLength(1);
      expect(attempt11[0]).toMatchObject({
        amount_net: 500,
        withdraw_fee_final: 0,
        account_closure_payout: true,
      });
      expect(
        await withdrawModel.collection.countDocuments({ user_id: memberId }),
      ).toBe(11);
    });

    it('stale planned amount rejects 409 ACCOUNT_CLOSURE_BALANCE_CHANGED and fileForDeletion re-plans once to file the full 500 THB balance', async () => {
      const memberId = await seedPayableMember(200);
      await withdrawModel.collection.insertOne({
        _id: new Types.ObjectId(),
        user_id: memberId,
        idempotency_key: ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY,
        status: 'rejected',
        method: 'bank_transfer',
        currency: 'THB',
        amount_net: 200,
        amount_total: 200,
      });

      // Simulate 300 THB unlocking between the planner's balance read and the lock:
      const realCheckWithdraw =
        withdrawService.checkWithdraw.bind(withdrawService);
      let injected = false;
      const checkSpy = jest
        .spyOn(withdrawService, 'checkWithdraw')
        .mockImplementation(async (id, access, fx) => {
          const answer = await realCheckWithdraw(id, access, fx);
          if (!injected) {
            injected = true;
            await conversionModel.collection.insertOne({
              _id: new Types.ObjectId(),
              conversion_id: Date.now() * 100 + 999,
              offer_id: 1,
              offer_name: 'shopee',
              merchant_id: 1,
              user_id: memberId,
              aff_sub1: `user_id:${memberId.toHexString()}`,
              conversion_status: 'approved',
              currency: 'THB',
              payout: 300,
              sale_amount: 3000,
              locked_cashback: 300,
              datetime_conversion: new Date('2026-10-02T00:00:00.000Z'),
            });
          }
          return answer;
        });

      try {
        const outcome = await closureService.fileForDeletion(
          memberId.toHexString(),
        );
        expect(outcome).toMatchObject({
          kind: 'filed',
          amount: 500,
          currency: 'THB',
          replayed: false,
        });
      } finally {
        checkSpy.mockRestore();
      }

      // Direct stale-amount call against an untouched payable member refuses without inserting.
      const staleMemberId = await seedPayableMember(500);
      await expect(
        withdrawService.createBankTransfer(
          dtoFor(200) as never,
          staleMemberId.toHexString(),
          ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY,
          { accountClosure: true },
        ),
      ).rejects.toMatchObject({
        status: 409,
        response: expect.objectContaining({
          code: ACCOUNT_CLOSURE_BALANCE_CHANGED,
        }),
      });
      expect(
        await withdrawModel.collection.countDocuments({
          user_id: staleMemberId,
        }),
      ).toBe(0);

      const rows = await withdrawModel.collection
        .find({
          user_id: memberId,
          idempotency_key: `${ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY}:2`,
        })
        .toArray();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        amount_net: 500,
        withdraw_fee_final: 0,
        account_closure_payout: true,
      });

      // Decreasing-balance counterpart: 500 THB planned drops to 200 THB via concurrent withdrawal before lock.
      const droppedMemberId = await seedPayableMember(500);
      await withdrawModel.collection.insertOne({
        _id: new Types.ObjectId(),
        user_id: droppedMemberId,
        idempotency_key: ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY,
        status: 'rejected',
        method: 'bank_transfer',
        currency: 'THB',
        amount_net: 500,
        amount_total: 500,
      });
      const realCheckDropped =
        withdrawService.checkWithdraw.bind(withdrawService);
      let injectedDebit = false;
      const dropSpy = jest
        .spyOn(withdrawService, 'checkWithdraw')
        .mockImplementation(async (id, access, fx) => {
          const answer = await realCheckDropped(id, access, fx);
          if (!injectedDebit) {
            injectedDebit = true;
            // Stored as the model stores a withdrawal: the balance read counts
            // only rows whose mycashback_id is an empty array.
            await withdrawModel.collection.insertOne({
              _id: new Types.ObjectId(),
              user_id: droppedMemberId,
              idempotency_key: 'ordinary-debit-race',
              status: 'pending',
              method: 'bank_transfer',
              currency: 'THB',
              amount_net: 300,
              amount_total: 300,
              mycashback_id: [],
            });
          }
          return answer;
        });

      try {
        const outcome = await closureService.fileForDeletion(
          droppedMemberId.toHexString(),
        );
        expect(outcome).toMatchObject({
          kind: 'filed',
          amount: 200,
          currency: 'THB',
          replayed: false,
        });
      } finally {
        dropSpy.mockRestore();
      }
      const droppedRows = await withdrawModel.collection
        .find({
          user_id: droppedMemberId,
          idempotency_key: `${ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY}:2`,
        })
        .toArray();
      expect(droppedRows).toHaveLength(1);
      expect(droppedRows[0]).toMatchObject({
        amount_net: 200,
        withdraw_fee_final: 0,
        account_closure_payout: true,
      });
    });

    it('a conversion approved between the two locked balance reads refuses 409 ACCOUNT_CLOSURE_BALANCE_CHANGED with no row, and fileForDeletion then files the full 500 THB', async () => {
      const memberId = await seedPayableMember(200);
      const realCheckRace = withdrawService.checkWithdraw.bind(withdrawService);
      let lockedReads = 0;
      const raceSpy = jest
        .spyOn(withdrawService, 'checkWithdraw')
        .mockImplementation(async (id, access, fx) => {
          const answer = await realCheckRace(id, access, fx);
          // The FX warm-up before the lock passes `warmInto`; only the reads
          // under the member lock count here.
          if ((fx as { warmInto?: unknown } | undefined)?.warmInto) {
            return answer;
          }
          lockedReads += 1;
          if (lockedReads === 1) {
            // The first locked read saw 200 THB, equal to the plan. A 300 THB
            // conversion is approved before the second locked read: the
            // approval path does not take the member lock.
            await conversionModel.collection.insertOne({
              _id: new Types.ObjectId(),
              conversion_id: Date.now() * 100 + 997,
              offer_id: 1,
              offer_name: 'shopee',
              merchant_id: 1,
              user_id: memberId,
              aff_sub1: `user_id:${memberId.toHexString()}`,
              conversion_status: 'approved',
              currency: 'THB',
              payout: 300,
              sale_amount: 3000,
              locked_cashback: 300,
              datetime_conversion: new Date('2026-10-02T00:00:00.000Z'),
            });
          }
          return answer;
        });

      try {
        await expect(
          withdrawService.createBankTransfer(
            dtoFor(200) as never,
            memberId.toHexString(),
            ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY,
            { accountClosure: true },
          ),
        ).rejects.toMatchObject({
          status: 409,
          response: expect.objectContaining({
            code: ACCOUNT_CLOSURE_BALANCE_CHANGED,
          }),
        });
        expect(lockedReads).toBe(2);
      } finally {
        raceSpy.mockRestore();
      }
      expect(
        await withdrawModel.collection.countDocuments({ user_id: memberId }),
      ).toBe(0);

      const outcome = await closureService.fileForDeletion(
        memberId.toHexString(),
      );
      expect(outcome).toMatchObject({
        kind: 'filed',
        amount: 500,
        currency: 'THB',
        replayed: false,
      });
      const rows = await withdrawModel.collection
        .find({ user_id: memberId })
        .toArray();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        idempotency_key: ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY,
        amount_net: 500,
        withdraw_fee_final: 0,
        account_closure_payout: true,
      });
    });

    it('a conversion reversed between the two locked balance reads refuses 409 ACCOUNT_CLOSURE_BALANCE_CHANGED (not insufficient_balance) with no row, and fileForDeletion then files the 200 THB left', async () => {
      const memberId = await seedPayableMember(200);
      // A second approved conversion makes the plan 500 THB.
      const reversedId = new Types.ObjectId();
      await conversionModel.collection.insertOne({
        _id: reversedId,
        conversion_id: Date.now() * 100 + 996,
        offer_id: 1,
        offer_name: 'shopee',
        merchant_id: 1,
        user_id: memberId,
        aff_sub1: `user_id:${memberId.toHexString()}`,
        conversion_status: 'approved',
        currency: 'THB',
        payout: 300,
        sale_amount: 3000,
        locked_cashback: 300,
        datetime_conversion: new Date('2026-10-02T00:00:00.000Z'),
      });
      const realCheckDrop = withdrawService.checkWithdraw.bind(withdrawService);
      let lockedReads = 0;
      const dropSpy = jest
        .spyOn(withdrawService, 'checkWithdraw')
        .mockImplementation(async (id, access, fx) => {
          const answer = await realCheckDrop(id, access, fx);
          if ((fx as { warmInto?: unknown } | undefined)?.warmInto) {
            return answer;
          }
          lockedReads += 1;
          if (lockedReads === 1) {
            // The first locked read saw 500 THB, equal to the plan. The
            // 300 THB conversion is reversed before the second locked read:
            // like approval, the reversal does not take the member lock.
            await conversionModel.collection.updateOne(
              { _id: reversedId },
              { $set: { conversion_status: 'rejected' } },
            );
          }
          return answer;
        });

      try {
        await expect(
          withdrawService.createBankTransfer(
            dtoFor(500) as never,
            memberId.toHexString(),
            ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY,
            { accountClosure: true },
          ),
        ).rejects.toMatchObject({
          status: 409,
          response: expect.objectContaining({
            code: ACCOUNT_CLOSURE_BALANCE_CHANGED,
          }),
        });
        expect(lockedReads).toBe(2);
      } finally {
        dropSpy.mockRestore();
      }
      expect(
        await withdrawModel.collection.countDocuments({ user_id: memberId }),
      ).toBe(0);

      const outcome = await closureService.fileForDeletion(
        memberId.toHexString(),
      );
      expect(outcome).toMatchObject({
        kind: 'filed',
        amount: 200,
        currency: 'THB',
        replayed: false,
      });
      const rows = await withdrawModel.collection
        .find({ user_id: memberId })
        .toArray();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        idempotency_key: ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY,
        amount_net: 200,
        withdraw_fee_final: 0,
        account_closure_payout: true,
      });
    });
  },
);
