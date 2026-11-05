import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  MongooseModule,
  getConnectionToken,
  getModelToken,
} from '@nestjs/mongoose';
import { Connection, Model, Types } from 'mongoose';
import { resolveMarketAvailability } from '@gogocash/contracts';

import { MarketAvailabilityService } from '../src/market-availability/market-availability.service';
import { WithdrawService } from '../src/withdraw/withdraw.service';
import { User, UserSchema } from '../src/user/schemas/user.schema';
import {
  Withdraw,
  WithdrawSchema,
} from '../src/withdraw/schemas/withdraw.schema';
import { FeeRate, FeeRateSchema } from '../src/withdraw/schemas/feeRate.schema';
import { Offer, OfferSchema } from '../src/offer/schemas/offer.schema';
import {
  Conversion,
  ConversionSchema,
} from '../src/withdraw/schemas/conversion.schema';
import {
  RewardList,
  RewardListSchema,
} from '../src/withdraw/schemas/rewardList.schema';
import { Quest, QuestSchema } from '../src/point/schemas/quest.schema';
import {
  WithdrawMethod,
  WithdrawMethodSchema,
} from '../src/withdraw/schemas/withdrawMethod.schema';
import {
  UserMyCashback,
  UserMyCashbackSchema,
} from '../src/user/schemas/user-my-cashback.schema';
import { InvolveService } from '../src/involve/involve.service';
import { PointService } from '../src/point/point.service';
import { NotificationService } from 'src/notification/notification.service';
import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import {
  WithdrawFeeCoupon,
  WithdrawFeeCouponSchema,
} from '../src/withdraw/schemas/withdraw-fee-coupon.schema';
import {
  WithdrawFeeCouponRedemption,
  WithdrawFeeCouponRedemptionSchema,
} from '../src/withdraw/schemas/withdraw-fee-coupon-redemption.schema';
import {
  WalletAdjustment,
  WalletAdjustmentSchema,
} from '../src/admin/wallets/schemas/wallet-adjustment.schema';
import {
  RewardKeyRefusal,
  RewardKeyRefusalSchema,
  RewardKeyRelease,
  RewardKeyReleaseSchema,
} from '../src/admin/rewards/schemas/reward-key.schema';
import { AdminActivityService } from '../src/admin/activity/admin-activity.service';
import {
  GoGoPassBenefitRedemption,
  GoGoPassBenefitRedemptionSchema,
} from '../src/withdraw/schemas/gogopass-benefit-redemption.schema';
import {
  Membership,
  MembershipSchema,
} from '../src/admin/membership/schemas/membership.schema';
import { RevenueCatConfigurationModule } from '../src/customer-billing/revenuecat-configuration.module';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from '../src/test-support/local-mongo-uri';

/**
 * Integration test for the withdraw balance aggregation (checkWithdraw) against
 * a REAL Mongo 7 / mongoose 9 — closes the #36 gap that unit tests (model mocks)
 * can't cover: mongoose-9 flipped strictQuery/sanitizeFilter defaults and
 * reworked find/lean, exactly the surface this money path relies on.
 *
 * Opt-in, like the `*.mongo.spec.ts` suites in src: it runs only when
 * QA_LOCAL_MONGO_URI is a loopback mongodb:// URI, and is skipped otherwise
 * (CI has no Mongo). It never reads MONGO_URI, the API's own database
 * variable, and a remote or mongodb+srv:// value is refused with a warning.
 * Every run uses its own throwaway database on that server, checked before
 * the first write and dropped at the end: the cases rewrite the fee rate and
 * delete rows. Locally, from apps/api:
 *   QA_LOCAL_MONGO_URI='mongodb://127.0.0.1:27017/?directConnection=true' \
 *     npm run test:e2e -- withdraw-balance
 * FX is stubbed (separately covered by P1-FX) so the assertion stays
 * deterministic and offline.
 */
const LOCAL_MONGO_URI = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const suite = LOCAL_MONGO_URI ? describe : describe.skip;

suite('checkWithdraw — real Mongo aggregation (#36)', () => {
  let app: INestApplication;
  let service: WithdrawService;
  let userModel: Model<User>;
  let conversionModel: Model<Conversion>;
  let feeRateModel: Model<FeeRate>;
  let withdrawModel: Model<Withdraw>;
  let connection: Connection;
  // This run's own database on the local server, never the one the URI names.
  const database = `withdraw_balance_${process.pid}_${Date.now()}`;
  const mongoUri = LOCAL_MONGO_URI
    ? localMongoDatabaseUri(LOCAL_MONGO_URI, database)
    : '';
  const chainEnv = {
    CHAIN_ID_WITHDRAW_POLYGON: '137',
    CONTRACT_WITHDRAW_ADDRESS_POLYGON: `0x${'1'.repeat(40)}`,
    PRIVATE_KEY_WITHDRAW: `0x${'2'.repeat(64)}`,
    RPC_URL_POLYGON: 'https://polygon.invalid',
  };
  const originalChainEnv = Object.fromEntries(
    Object.keys(chainEnv).map((key) => [key, process.env[key]]),
  );

  beforeAll(async () => {
    Object.assign(process.env, chainEnv);
    const moduleRef = await Test.createTestingModule({
      imports: [
        MongooseModule.forRoot(mongoUri),
        MongooseModule.forFeature([
          { name: User.name, schema: UserSchema },
          { name: Withdraw.name, schema: WithdrawSchema },
          { name: FeeRate.name, schema: FeeRateSchema },
          { name: Offer.name, schema: OfferSchema },
          { name: Conversion.name, schema: ConversionSchema },
          { name: RewardList.name, schema: RewardListSchema },
          { name: Quest.name, schema: QuestSchema },
          { name: WithdrawMethod.name, schema: WithdrawMethodSchema },
          { name: UserMyCashback.name, schema: UserMyCashbackSchema },
          {
            name: WithdrawFeeCoupon.name,
            schema: WithdrawFeeCouponSchema,
          },
          {
            name: WithdrawFeeCouponRedemption.name,
            schema: WithdrawFeeCouponRedemptionSchema,
          },
          {
            name: WalletAdjustment.name,
            schema: WalletAdjustmentSchema,
          },
          // #5484: the reward key store WithdrawService injects, registered
          // as WithdrawModule registers it. This spec grants no reward.
          { name: RewardKeyRefusal.name, schema: RewardKeyRefusalSchema },
          { name: RewardKeyRelease.name, schema: RewardKeyReleaseSchema },
          // WithdrawService requires the GoGoPass fee waiver's two models,
          // registered as WithdrawModule registers them.
          {
            name: GoGoPassBenefitRedemption.name,
            schema: GoGoPassBenefitRedemptionSchema,
          },
          { name: Membership.name, schema: MembershipSchema },
        ]),
        // And REVENUECAT_OPTIONS and GoGoPassIndexReadinessService, from the
        // module WithdrawModule imports, not stand-ins: the options are read
        // from the environment, and the readiness check reads this database
        // (only when a fee waiver is claimed). Neither calls RevenueCat.
        RevenueCatConfigurationModule,
      ],
      providers: [
        WithdrawService,
        { provide: InvolveService, useValue: {} },
        { provide: PointService, useValue: {} },
        // WithdrawService now dispatches an email on approval
        // (withdraw.service.ts:165). Without this stub the testing module cannot
        // construct it and the whole spec dies with UnknownDependenciesException
        // on RootTestModule — which is what turned `api build + boot smoke` red.
        // Kept offline: this spec asserts balance aggregation, not delivery.
        {
          provide: NotificationService,
          useValue: { dispatch: jest.fn().mockResolvedValue(undefined) },
        },
        {
          provide: AdminActivityService,
          useValue: {
            append: jest.fn().mockResolvedValue(undefined),
            // Bank-transfer create audits inside the serialized txn via
            // appendRequired; a missing mock aborts both racers as TypeError.
            appendRequired: jest.fn().mockResolvedValue(undefined),
          },
        },
        // WithdrawService fires `ops.withdrawal.requested` on request
        // (withdraw.service.ts:305). The dependency was added after this spec
        // was written and never reached it, because the whole e2e tier could
        // not transform — so the fixture rotted invisibly. Kept offline: this
        // spec asserts balance aggregation, not alert delivery.
        {
          provide: OpsAlertService,
          useValue: { dispatch: jest.fn().mockResolvedValue(undefined) },
        },
        // #1953: the per-market launch and brake state moved out of environment
        // variables into `market_availability`, so the intake gate reads it
        // through this service. Same failure mode the two notes above record —
        // a dependency added after this spec was written, invisible until the
        // e2e tier actually runs. Empty rows resolve to "only the home market
        // is open", which is what this TH balance fixture wants.
        {
          provide: MarketAvailabilityService,
          useValue: {
            getAvailability: jest
              .fn()
              .mockResolvedValue(resolveMarketAvailability([])),
          },
        },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    await app.init();

    // Fail closed before the first write: only ever this run's own database.
    connection = moduleRef.get(getConnectionToken());
    if (connection.db?.databaseName !== database) {
      throw new Error(
        `withdraw-balance e2e: connected to "${connection.db?.databaseName}", not this run's database "${database}"; refusing to write`,
      );
    }
    // Mongoose builds each model's indexes in the background from the moment
    // the models compile. Wait for every build, so the cases run with the
    // indexes in place and no build is still running at the drop in afterAll;
    // a late build re-creates its collection and leaves the database behind.
    await Promise.all(
      Object.values(connection.models).map((model) => model.init()),
    );

    service = moduleRef.get(WithdrawService);
    userModel = moduleRef.get(getModelToken(User.name));
    conversionModel = moduleRef.get(getModelToken(Conversion.name));
    feeRateModel = moduleRef.get(getModelToken(FeeRate.name));
    withdrawModel = moduleRef.get(getModelToken(Withdraw.name));

    // Cross-currency conversion hits an external FX API (covered by P1-FX). Stub
    // it identity so this test stays offline + deterministic; THB->THB never
    // calls it anyway, which is what we assert on.
    jest
      .spyOn(service, 'convertCurrencyUsd')
      .mockImplementation(async (_c: string, amount: number) => ({
        usdAmount: amount,
        exchangeRate: 1,
      }));
    jest
      .spyOn(service, 'convertCurrencyThb')
      .mockImplementation(async (_c: string, amount: number) => ({
        amount,
        exchangeRate: 1,
      }));
  });

  const testUserFilter = { id_firebase: { $regex: '^int-fb-' } };

  async function cleanupWithdrawTestData(): Promise<void> {
    const testUsers = await userModel.find(testUserFilter).select('_id').lean();
    const testUserIds = testUsers.map((user) => user._id);
    if (testUserIds.length === 0) {
      return;
    }
    const affSubFilters = testUserIds.map(
      (userId) => `user_id:${userId.toString()}`,
    );
    await Promise.all([
      userModel.deleteMany({ _id: { $in: testUserIds } }),
      conversionModel.deleteMany({
        $or: [
          { user_id: { $in: testUserIds } },
          { aff_sub1: { $in: affSubFilters } },
        ],
      }),
      withdrawModel.deleteMany({ user_id: { $in: testUserIds } }),
    ]);
  }

  afterAll(async () => {
    // Drop this run's database, and only that one.
    if (connection?.db?.databaseName === database) {
      await connection.db.dropDatabase();
    }
    if (app) await app.close();
    for (const [key, value] of Object.entries(originalChainEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  beforeEach(async () => {
    await cleanupWithdrawTestData();
    await feeRateModel.findOneAndUpdate(
      {},
      {
        $set: {
          system: 5,
          store: 5,
          max_cap: 100_000,
          fee_withdraw_thb: 0,
          fee_withdraw_usd: 0,
          minimum_withdraw_thb: 1,
          minimum_withdraw_usd: 1,
        },
      },
      { upsert: true },
    );
  });

  const seedApprovedThb = async (
    userId: string,
    payout: number,
    n: number,
    withIndexedUserId = false,
  ) => {
    const docs = Array.from({ length: n }, (_, i) => ({
      conversion_id: Date.now() + i,
      offer_id: 1,
      offer_name: 'shopee',
      merchant_id: 1,
      aff_sub1: `user_id:${userId}`,
      ...(withIndexedUserId
        ? { user_id: new Types.ObjectId(userId) }
        : undefined),
      conversion_status: 'approved',
      currency: 'THB',
      payout,
      sale_amount: payout * 10,
      datetime_conversion: new Date(),
    }));
    await conversionModel.create(docs);
    return docs.map((doc) => doc.conversion_id);
  };

  it('reconciles approved THB conversions minus the system fee into netAmountTHB', async () => {
    const user = await userModel.create({
      id_firebase: 'int-fb-1',
      email: 'int1@gogocash.co',
    });
    const userId = user._id.toString();
    await seedApprovedThb(userId, 100, 2); // 2 × (100 − 5%) = 190

    const result = await service.checkWithdraw(userId);

    expect(result.netAmountTHB).toBeCloseTo(190, 5);
  });

  it('subtracts an outstanding pending withdrawal from the available balance', async () => {
    const user = await userModel.create({
      id_firebase: 'int-fb-2',
      email: 'int2@gogocash.co',
    });
    const userId = user._id.toString();
    await seedApprovedThb(userId, 100, 2); // 190 available
    await withdrawModel.create({
      user_id: new Types.ObjectId(userId),
      status: 'pending',
      currency: 'THB',
      amount_total: 50,
      amount_net: 50,
      method: 'bank_transfer',
      percent_fee: 0,
      mycashback_id: [],
      conversion_id: [],
    });

    const result = await service.checkWithdraw(userId);

    // 190 earned − 50 reserved by the pending withdrawal = 140.
    expect(result.netAmountTHB).toBeCloseTo(140, 5);
  });

  it('does not leak another user’s conversions into the balance (aff_sub1 scoping)', async () => {
    const me = await userModel.create({ id_firebase: 'int-fb-3a' });
    const other = await userModel.create({ id_firebase: 'int-fb-3b' });
    await seedApprovedThb(me._id.toString(), 100, 1); // 95 for me
    await seedApprovedThb(other._id.toString(), 100, 3); // 285 for the other

    const result = await service.checkWithdraw(me._id.toString());

    expect(result.netAmountTHB).toBeCloseTo(95, 5);
  });

  it('reconciles balances when conversions are indexed by user_id (P1-COLLSCAN read path)', async () => {
    const user = await userModel.create({
      id_firebase: 'int-fb-indexed',
      email: 'indexed@gogocash.co',
    });
    const userId = user._id.toString();
    await seedApprovedThb(userId, 100, 2, true);

    const result = await service.checkWithdraw(userId);

    expect(result.netAmountTHB).toBeCloseTo(190, 5);
  });

  // #3108 item 4: HELD_ORDERS_NOT_WITHDRAWABLE_ENABLED leaves a held order (an
  // approved order flagged true, with no open take-back line) out of the
  // balance the withdraw gate reads; unset, it counts as before. The switch is
  // read on every call, so each case sets it and the hook restores it.
  describe('held orders and the HELD_ORDERS_NOT_WITHDRAWABLE_ENABLED switch (#3108 item 4)', () => {
    const SWITCH = 'HELD_ORDERS_NOT_WITHDRAWABLE_ENABLED';
    let previousSwitch: string | undefined;

    beforeEach(() => {
      previousSwitch = process.env[SWITCH];
    });

    afterEach(() => {
      if (previousSwitch === undefined) delete process.env[SWITCH];
      else process.env[SWITCH] = previousSwitch;
    });

    // One approved THB order of 100 that is not held, and one that is.
    const seedClearAndHeld = async (firebaseId: string) => {
      const user = await userModel.create({ id_firebase: firebaseId });
      const userId = user._id.toString();
      await seedApprovedThb(userId, 100, 1);
      await conversionModel.create({
        conversion_id: Date.now() + 1000,
        offer_id: 1,
        offer_name: 'shopee',
        merchant_id: 1,
        // Both member keys, so either withdrawable branch would let it in.
        aff_sub1: `user_id:${userId}`,
        user_id: new Types.ObjectId(userId),
        conversion_status: 'approved',
        currency: 'THB',
        payout: 100,
        sale_amount: 1000,
        datetime_conversion: new Date(),
        // Held: flagged, and no partner_reversal_open_at (no open line).
        flagged: true,
      });
      return userId;
    };

    it('given the switch on > then a flagged approved order with no open take-back line is left out of the withdrawable amount', async () => {
      const userId = await seedClearAndHeld('int-fb-held-on');
      process.env[SWITCH] = '1';

      const result = await service.checkWithdraw(userId);

      // Only the order that is not held: 100 less the 5% fee.
      expect(result.netAmountTHB).toBeCloseTo(95, 5);
    });

    it('given the switch unset > then the same flagged order counts, as before', async () => {
      const userId = await seedClearAndHeld('int-fb-held-off');
      delete process.env[SWITCH];

      const result = await service.checkWithdraw(userId);

      // Both orders: 2 x (100 less the 5% fee).
      expect(result.netAmountTHB).toBeCloseTo(190, 5);
    });
  });

  // Transactions require a replica set. Gated on MONGO_REPLICA_SET so a
  // standalone Mongo skips it; run with a single-node RS:
  //   MONGO_REPLICA_SET=1 QA_LOCAL_MONGO_URI=mongodb://localhost:27019/...
  const rsOnly = process.env.MONGO_REPLICA_SET === '1' ? it : it.skip;

  rsOnly(
    'serializes two concurrent bank-transfers so only one passes the balance gate (P1-TX)',
    async () => {
      const user = await userModel.create({
        id_firebase: 'int-fb-tx',
        email: 'tx@gogocash.co',
      });
      const userId = user._id.toString();
      await seedApprovedThb(userId, 105, 1); // ~99.75 available after the 5% fee

      // Two simultaneous 60-THB requests: 60 fits, but 60+60=120 does not.
      const dto = {
        account_name: 'Integration User',
        account_number: '0012345678',
        amount_net: 60,
        amount_total: 60,
        bank_name: 'KBANK',
        currency: 'THB',
      };
      const results = await Promise.allSettled([
        service.createBankTransfer(dto as never, userId, 'bank-race-a'),
        service.createBankTransfer(dto as never, userId, 'bank-race-b'),
      ]);

      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter((r) => r.status === 'rejected');
      expect(fulfilled).toHaveLength(1); // exactly one wins
      expect(rejected).toHaveLength(1); // the other is refused (over balance)
      // Loser must be a balance/validation refusal — not a harness TypeError
      // (e.g. missing adminActivity.appendRequired) that aborts both racers.
      const loser = rejected[0] as PromiseRejectedResult;
      expect(loser.reason).toBeInstanceOf(Error);
      expect(String((loser.reason as Error).message)).not.toMatch(
        /is not a function/i,
      );

      const count = await withdrawModel.countDocuments({
        user_id: new Types.ObjectId(userId),
      });
      expect(count).toBe(1); // and only one record was actually written
    },
  );

  rsOnly(
    'serializes two concurrent on-chain withdrawals so only one passes the balance gate (#41)',
    async () => {
      jest
        .spyOn(service, 'createRecordOnChain')
        .mockResolvedValue('0xonchainhash');

      const user = await userModel.create({
        id_firebase: 'int-fb-onchain-tx',
        email: 'onchain-tx@gogocash.co',
      });
      const userId = user._id.toString();
      const [conversionId] = await seedApprovedThb(userId, 105, 1); // ~99.75 available after the 5% fee

      const dto = {
        amount_net: 60,
        amount_total: 60,
        currency: 'THB',
        chain: 137,
        conversion_ids: [conversionId],
        method: 'metamask',
      };
      const results = await Promise.allSettled([
        service.create(dto as never, userId, 'onchain-race-a'),
        service.create(dto as never, userId, 'onchain-race-b'),
      ]);

      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter((r) => r.status === 'rejected');
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);

      const count = await withdrawModel.countDocuments({
        user_id: new Types.ObjectId(userId),
        status: { $in: ['pending', 'approved', 'paid'] },
      });
      expect(count).toBe(1);
    },
  );
});
