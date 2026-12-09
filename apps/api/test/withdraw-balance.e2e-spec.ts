import { HttpException, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  MongooseModule,
  getConnectionToken,
  getModelToken,
} from '@nestjs/mongoose';
import { Connection, Model, Types } from 'mongoose';
import { ethers } from 'ethers';
import { resolveMarketAvailability } from '@gogocash/contracts';

import { MarketAvailabilityService } from '../src/market-availability/market-availability.service';
import { WithdrawService } from '../src/withdraw/withdraw.service';
import { WITHDRAW_READ_PORT_PROVIDER } from '../src/withdraw/withdraw-read.mongo.adapter';
import { WITHDRAW_STORE_PORT_PROVIDER } from '../src/withdraw/withdraw-store.mongo.adapter';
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
import { resetFxRatesCacheForTests } from '../src/utils/helper';
import { configureFxRatePersistence } from '../src/fx/fx-rate-persistence';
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
        WITHDRAW_STORE_PORT_PROVIDER,
        WITHDRAW_READ_PORT_PROVIDER,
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

  // #5440: a spent Idempotency-Key answers before runSerializedWithdraw's
  // merged (409) and frozen (403) refusals, on the three member requests that
  // take one. Each case files the first request through the real service
  // while the account is open, then freezes or merges the account (or sets up
  // what the request checks before its lock), and sends the same request
  // again with the same key.
  describe('a spent Idempotency-Key replays before the merged and frozen refusals (#5440)', () => {
    const MINIPAY_SWITCH = 'MINIPAY_ENABLED';
    let previousMiniPaySwitch: string | undefined;

    beforeAll(() => {
      previousMiniPaySwitch = process.env[MINIPAY_SWITCH];
      process.env[MINIPAY_SWITCH] = 'true';
    });

    afterAll(() => {
      if (previousMiniPaySwitch === undefined)
        delete process.env[MINIPAY_SWITCH];
      else process.env[MINIPAY_SWITCH] = previousMiniPaySwitch;
    });

    const bankDto = {
      account_name: 'Replay Member',
      account_number: '0012345678',
      amount_net: 60,
      amount_total: 60,
      bank_name: 'KBANK',
      currency: 'THB',
    };
    const miniPayDto = {
      address: `0x${'a'.repeat(40)}`,
      amount: 20,
      currency: 'USDT',
    };
    const onChainDto = (conversionId: number) => ({
      amount_net: 60,
      amount_total: 60,
      currency: 'THB',
      chain: 137,
      conversion_ids: [conversionId],
      method: 'metamask',
    });
    const FROZEN_MESSAGE =
      'Your wallet is frozen. Contact support before withdrawing.';
    /** The Idempotency-Key a case sends: one per case. */
    const keyFor = (name: string) => `k5440-${name}`;

    /** An open member with about 99.75 THB to withdraw. */
    const openMember = async (firebaseId: string) => {
      const user = await userModel.create({
        id_firebase: firebaseId,
        email: `${firebaseId}@gogocash.co`,
      });
      const userId = user._id.toString();
      const [conversionId] = await seedApprovedThb(userId, 105, 1);
      return { userId, conversionId };
    };
    const freeze = (userId: string) =>
      userModel.updateOne(
        { _id: new Types.ObjectId(userId) },
        { $set: { wallet_frozen: true } },
      );
    /** Merges the member into a new kept account and returns its id. */
    const mergeIntoKeptAccount = async (userId: string, firebaseId: string) => {
      const kept = await userModel.create({
        id_firebase: firebaseId,
        email: `${firebaseId}@gogocash.co`,
      });
      await userModel.updateOne(
        { _id: new Types.ObjectId(userId) },
        { $set: { merged_into_user_id: kept._id } },
      );
      return kept._id;
    };
    const withdrawalsOf = (...userIds: Array<string | Types.ObjectId>) =>
      withdrawModel.countDocuments({
        user_id: { $in: userIds.map((id) => new Types.ObjectId(String(id))) },
      });
    /**
     * An expired signature reservation on a chain this server does not know:
     * the expired-reservation reconcile, which the bank transfer and the
     * MiniPay request run before their lock, answers 503 for it before it
     * locks anything.
     */
    const expiredSignatureReservation = (userId: string) =>
      withdrawModel.create({
        user_id: new Types.ObjectId(userId),
        status: 'pending',
        method: 'on_chain_signature',
        chain: '999999',
        currency: 'USD',
        amount_total: 1,
        amount_net: 1,
        percent_fee: 0,
        mycashback_id: [],
        conversion_id: [],
        authorization_expires_at: new Date(Date.now() - 60 * 60 * 1000),
      });
    /** The HTTP refusal a request ends in; fails the case when it resolves. */
    const refusalOf = async (request: Promise<unknown>) => {
      const error: unknown = await request.then(
        () => undefined,
        (reason: unknown) => reason,
      );
      expect(error).toBeInstanceOf(HttpException);
      const http = error as HttpException;
      return {
        status: http.getStatus(),
        body: http.getResponse() as Record<string, unknown>,
      };
    };
    type EarlyRead = {
      findSpentWithdrawCommand: (...args: unknown[]) => Promise<unknown>;
    };
    /** Makes the early read miss, so the read inside the lock answers. */
    const missTheEarlyRead = () =>
      jest
        .spyOn(service as unknown as EarlyRead, 'findSpentWithdrawCommand')
        .mockResolvedValue(null);
    /**
     * Holds each send at the early read until `count` sends have read it, so
     * they all miss it and the read inside the lock decides between them.
     */
    const holdAtTheEarlyRead = (count: number) => {
      const target = service as unknown as EarlyRead;
      const read = target.findSpentWithdrawCommand.bind(service);
      let arrived = 0;
      let releaseAll = () => {};
      const allArrived = new Promise<void>((resolve) => {
        releaseAll = resolve;
      });
      return jest
        .spyOn(target, 'findSpentWithdrawCommand')
        .mockImplementation(async (...args: unknown[]) => {
          const found = await read(...args);
          arrived += 1;
          if (arrived === count) releaseAll();
          await allArrived;
          return found;
        });
    };
    /** One row for the member, and the two answers carry it once each way. */
    const expectOneRowTwoAnswers = async (
      userId: string,
      answers: Array<{ data: { _id: unknown }; reused: boolean }>,
    ) => {
      expect(String(answers[0].data._id)).toBe(String(answers[1].data._id));
      expect(answers.map((answer) => answer.reused).sort()).toEqual([
        false,
        true,
      ]);
      expect(await withdrawalsOf(userId)).toBe(1);
    };

    describe('the bank transfer', () => {
      rsOnly(
        'retried after a freeze > answers its first request, the same answer an open account gets',
        async () => {
          const { userId } = await openMember('int-fb-5440-bank-frozen');
          const key = keyFor('bank-frozen');
          const first = await service.createBankTransfer(
            bankDto as never,
            userId,
            key,
          );
          expect(first.reused).toBe(false);
          const openReplay = await service.createBankTransfer(
            bankDto as never,
            userId,
            key,
          );
          await freeze(userId);

          const retry = await service.createBankTransfer(
            bankDto as never,
            userId,
            key,
          );

          expect(retry).toMatchObject({
            message: 'Withdraw request created',
            status: 'success',
            reused: true,
          });
          expect(String(retry.data._id)).toBe(String(first.data._id));
          expect(JSON.stringify(retry)).toBe(JSON.stringify(openReplay));
          expect(await withdrawalsOf(userId)).toBe(1);
        },
      );

      rsOnly(
        'retried after a freeze, on a row stored before its defaulted fields > answers what an open account gets, defaults included',
        async () => {
          const { userId } = await openMember('int-fb-5440-bank-old-row');
          const key = keyFor('bank-old-row');
          const first = await service.createBankTransfer(
            bankDto as never,
            userId,
            key,
          );
          // A row stored before these fields existed. Written through the
          // driver, so mongoose writes no default back.
          await withdrawModel.collection.updateOne(
            { _id: first.data._id },
            {
              $unset: {
                withdraw_mode: '',
                flagged: '',
                mycashback_voided_at: '',
                mycashback_void_reason: '',
              },
            },
          );
          const openReplay = await service.createBankTransfer(
            bankDto as never,
            userId,
            key,
          );
          await freeze(userId);

          const retry = await service.createBankTransfer(
            bankDto as never,
            userId,
            key,
          );

          expect(retry.data.withdraw_mode).toBe('auto');
          expect(JSON.stringify(retry)).toBe(JSON.stringify(openReplay));
        },
      );

      rsOnly(
        'on a frozen wallet > a new key is still refused with the frozen 403, and nothing is written',
        async () => {
          const { userId } = await openMember('int-fb-5440-bank-new-key');
          await service.createBankTransfer(bankDto as never, userId, 'k5440-a');
          await freeze(userId);

          const refused = await refusalOf(
            service.createBankTransfer(
              { ...bankDto, amount_net: 10, amount_total: 10 } as never,
              userId,
              'k5440-b',
            ),
          );

          expect(refused.status).toBe(403);
          expect(refused.body).toMatchObject({ message: FROZEN_MESSAGE });
          expect(await withdrawalsOf(userId)).toBe(1);
        },
      );

      rsOnly(
        'on a frozen wallet > the same key with another amount answers the key conflict, not the frozen 403',
        async () => {
          const { userId } = await openMember('int-fb-5440-bank-mismatch');
          const key = keyFor('bank-mismatch');
          await service.createBankTransfer(bankDto as never, userId, key);
          await freeze(userId);

          const refused = await refusalOf(
            service.createBankTransfer(
              { ...bankDto, amount_net: 61, amount_total: 61 } as never,
              userId,
              key,
            ),
          );

          expect(refused.status).toBe(409);
          expect(refused.body).toMatchObject({
            code: 'IDEMPOTENCY_KEY_EFFECT_MISMATCH',
          });
          expect(await withdrawalsOf(userId)).toBe(1);
        },
      );

      rsOnly(
        'on a frozen wallet > a key whose payout was already paid answers the settled conflict, as on an open account',
        async () => {
          const { userId } = await openMember('int-fb-5440-bank-settled');
          const key = keyFor('bank-settled');
          const first = await service.createBankTransfer(
            bankDto as never,
            userId,
            key,
          );
          await withdrawModel.updateOne(
            { _id: first.data._id },
            { $set: { status: 'paid' } },
          );
          await freeze(userId);

          const refused = await refusalOf(
            service.createBankTransfer(bankDto as never, userId, key),
          );

          expect(refused.status).toBe(409);
          expect(refused.body).toMatchObject({
            code: 'IDEMPOTENCY_KEY_ALREADY_SETTLED',
          });
          expect(await withdrawalsOf(userId)).toBe(1);
        },
      );

      rsOnly(
        'retried after a merge > answers its first request, not the merged 409',
        async () => {
          const { userId } = await openMember('int-fb-5440-bank-merged');
          const key = keyFor('bank-merged');
          const first = await service.createBankTransfer(
            bankDto as never,
            userId,
            key,
          );
          const keptId = await mergeIntoKeptAccount(
            userId,
            'int-fb-5440-bank-merged-kept',
          );

          const retry = await service.createBankTransfer(
            bankDto as never,
            userId,
            key,
          );

          expect(retry).toMatchObject({ status: 'success', reused: true });
          expect(String(retry.data._id)).toBe(String(first.data._id));
          expect(await withdrawalsOf(userId, keptId)).toBe(1);
        },
      );

      rsOnly(
        'retried after a merge moved it to the kept account > answers it from the kept account',
        async () => {
          const { userId } = await openMember('int-fb-5440-bank-moved');
          const key = keyFor('bank-moved');
          const first = await service.createBankTransfer(
            bankDto as never,
            userId,
            key,
          );
          const keptId = await mergeIntoKeptAccount(
            userId,
            'int-fb-5440-bank-moved-kept',
          );
          // What merge slice B2 does with the closed account's withdrawals.
          await withdrawModel.updateOne(
            { _id: first.data._id },
            { $set: { user_id: keptId } },
          );

          const retry = await service.createBankTransfer(
            bankDto as never,
            userId,
            key,
          );

          expect(retry).toMatchObject({ status: 'success', reused: true });
          expect(String(retry.data._id)).toBe(String(first.data._id));
          expect(String(retry.data.user_id)).toBe(String(keptId));
          expect(await withdrawalsOf(userId, keptId)).toBe(1);
        },
      );

      rsOnly(
        'on a merged account > a new key is still refused with the merged 409, and nothing is written',
        async () => {
          const { userId } = await openMember('int-fb-5440-bank-merged-new');
          await service.createBankTransfer(bankDto as never, userId, 'k5440-c');
          const keptId = await mergeIntoKeptAccount(
            userId,
            'int-fb-5440-bank-merged-new-kept',
          );

          const refused = await refusalOf(
            service.createBankTransfer(
              { ...bankDto, amount_net: 10, amount_total: 10 } as never,
              userId,
              'k5440-d',
            ),
          );

          expect(refused.status).toBe(409);
          expect(refused.body).toMatchObject({ code: 'MEMBER_ACCOUNT_MERGED' });
          expect(await withdrawalsOf(userId, keptId)).toBe(1);
        },
      );

      rsOnly(
        'with an expired signature reservation waiting for review > answers its first request before the reconcile refuses',
        async () => {
          const { userId } = await openMember('int-fb-5440-bank-expired');
          const key = keyFor('bank-expired');
          const first = await service.createBankTransfer(
            bankDto as never,
            userId,
            key,
          );
          await expiredSignatureReservation(userId);

          const retry = await service.createBankTransfer(
            bankDto as never,
            userId,
            key,
          );

          expect(retry).toMatchObject({ status: 'success', reused: true });
          expect(String(retry.data._id)).toBe(String(first.data._id));
        },
      );
    });

    describe('the MiniPay request', () => {
      rsOnly(
        'retried after a freeze > answers its first request, the same answer an open account gets',
        async () => {
          const { userId } = await openMember('int-fb-5440-minipay-frozen');
          const key = keyFor('minipay-frozen');
          const first = await service.createManualWithdrawRequest(
            miniPayDto as never,
            userId,
            key,
          );
          expect(first.reused).toBe(false);
          const openReplay = await service.createManualWithdrawRequest(
            miniPayDto as never,
            userId,
            key,
          );
          await freeze(userId);

          const retry = await service.createManualWithdrawRequest(
            miniPayDto as never,
            userId,
            key,
          );

          expect(retry).toMatchObject({ success: true, reused: true });
          expect(String(retry.data._id)).toBe(String(first.data._id));
          expect(JSON.stringify(retry)).toBe(JSON.stringify(openReplay));
          expect(await withdrawalsOf(userId)).toBe(1);
        },
      );

      rsOnly(
        'on a frozen wallet > the same key with another amount answers the key conflict, not the frozen 403',
        async () => {
          const { userId } = await openMember('int-fb-5440-minipay-mismatch');
          const key = keyFor('minipay-mismatch');
          await service.createManualWithdrawRequest(
            miniPayDto as never,
            userId,
            key,
          );
          await freeze(userId);

          const refused = await refusalOf(
            service.createManualWithdrawRequest(
              { ...miniPayDto, amount: 21 } as never,
              userId,
              key,
            ),
          );

          expect(refused.status).toBe(409);
          expect(refused.body).toMatchObject({
            message:
              'This Idempotency-Key is already bound to a different withdrawal.',
          });
          expect(await withdrawalsOf(userId)).toBe(1);
        },
      );

      rsOnly(
        'retried after a merge moved it to the kept account > answers it from the kept account',
        async () => {
          const { userId } = await openMember('int-fb-5440-minipay-moved');
          const key = keyFor('minipay-moved');
          const first = await service.createManualWithdrawRequest(
            miniPayDto as never,
            userId,
            key,
          );
          const keptId = await mergeIntoKeptAccount(
            userId,
            'int-fb-5440-minipay-moved-kept',
          );
          await withdrawModel.updateOne(
            { _id: first.data._id },
            { $set: { user_id: keptId } },
          );

          const retry = await service.createManualWithdrawRequest(
            miniPayDto as never,
            userId,
            key,
          );

          expect(retry).toMatchObject({ success: true, reused: true });
          expect(String(retry.data._id)).toBe(String(first.data._id));
          expect(await withdrawalsOf(userId, keptId)).toBe(1);
        },
      );

      rsOnly(
        'with an expired signature reservation waiting for review > answers its first request before the reconcile refuses',
        async () => {
          const { userId } = await openMember('int-fb-5440-minipay-expired');
          const key = keyFor('minipay-expired');
          const first = await service.createManualWithdrawRequest(
            miniPayDto as never,
            userId,
            key,
          );
          await expiredSignatureReservation(userId);

          const retry = await service.createManualWithdrawRequest(
            miniPayDto as never,
            userId,
            key,
          );

          expect(retry).toMatchObject({ success: true, reused: true });
          expect(String(retry.data._id)).toBe(String(first.data._id));
        },
      );
    });

    describe('the on-chain request', () => {
      rsOnly(
        'recorded on chain, retried after a freeze > answers its first request',
        async () => {
          jest
            .spyOn(service, 'createRecordOnChain')
            .mockResolvedValue('0xonchainhash');
          const { userId, conversionId } = await openMember(
            'int-fb-5440-onchain-frozen',
          );
          const key = keyFor('onchain-frozen');
          const first = await service.create(
            onChainDto(conversionId) as never,
            userId,
            key,
          );
          expect(first).toMatchObject({ status: 'success', reused: false });
          await freeze(userId);

          const retry = await service.create(
            onChainDto(conversionId) as never,
            userId,
            key,
          );

          expect(retry).toMatchObject({
            message: 'Withdraw request created',
            status: 'success',
            reused: true,
          });
          expect(String(retry.data._id)).toBe(String(first.data._id));
          expect(await withdrawalsOf(userId)).toBe(1);
        },
      );

      rsOnly(
        'on a frozen wallet > the same key with another amount answers the key conflict, not the frozen 403',
        async () => {
          jest
            .spyOn(service, 'createRecordOnChain')
            .mockResolvedValue('0xonchainhash');
          const { userId, conversionId } = await openMember(
            'int-fb-5440-onchain-mismatch',
          );
          const key = keyFor('onchain-mismatch');
          await service.create(onChainDto(conversionId) as never, userId, key);
          await freeze(userId);

          const refused = await refusalOf(
            service.create(
              {
                ...onChainDto(conversionId),
                amount_net: 61,
                amount_total: 61,
              } as never,
              userId,
              key,
            ),
          );

          expect(refused.status).toBe(409);
          expect(refused.body).toMatchObject({
            message:
              'This Idempotency-Key is already bound to a different withdrawal.',
          });
          expect(await withdrawalsOf(userId)).toBe(1);
        },
      );

      rsOnly(
        'failed on chain, retried after a freeze > answers its failure, as on an open account',
        async () => {
          jest
            .spyOn(service, 'createRecordOnChain')
            .mockResolvedValue('0xonchainhash');
          const { userId, conversionId } = await openMember(
            'int-fb-5440-onchain-failed',
          );
          const key = keyFor('onchain-failed');
          const first = await service.create(
            onChainDto(conversionId) as never,
            userId,
            key,
          );
          await withdrawModel.updateOne(
            { _id: first.data._id },
            { $set: { chain_record_state: 'failed' } },
          );
          await freeze(userId);

          const refused = await refusalOf(
            service.create(onChainDto(conversionId) as never, userId, key),
          );

          expect(refused.status).toBe(409);
          expect(refused.body).toMatchObject({
            message:
              'This withdrawal command previously failed. Start a new withdrawal to retry.',
          });
        },
      );

      rsOnly(
        'still recording on chain, retried after a freeze > keeps the frozen 403: finishing the record sends a chain transaction',
        async () => {
          jest
            .spyOn(service, 'createRecordOnChain')
            .mockResolvedValue('0xonchainhash');
          const { userId, conversionId } = await openMember(
            'int-fb-5440-onchain-recording',
          );
          const key = keyFor('onchain-recording');
          const first = await service.create(
            onChainDto(conversionId) as never,
            userId,
            key,
          );
          await withdrawModel.updateOne(
            { _id: first.data._id },
            {
              $set: { chain_record_state: 'processing' },
              $unset: { tx_hash_record: 1 },
            },
          );
          await freeze(userId);
          const recordOnChain = jest.mocked(service.createRecordOnChain);
          recordOnChain.mockClear();

          const refused = await refusalOf(
            service.create(onChainDto(conversionId) as never, userId, key),
          );

          expect(refused.status).toBe(403);
          expect(refused.body).toMatchObject({ message: FROZEN_MESSAGE });
          expect(recordOnChain).not.toHaveBeenCalled();
        },
      );
    });

    // #6346: the process dies around the on-chain record
    // (`recordConversionId`), on real MongoDB and through the real claim. The
    // "send" is that record, not a payment. `createRecordOnChain` is the only
    // thing replaced, with a stand-in that fails where a crash would; the two
    // chain reads the retry makes are answered by hand.
    describe('a crash around the on-chain record (#6346)', () => {
      const BROADCAST_HASH = `0x${'c'.repeat(64)}`;
      let receiptRead: jest.SpiedFunction<
        WithdrawService['getChainRecordReceiptState']
      >;
      let recordedIdsRead: jest.SpiedFunction<
        WithdrawService['getConversionIdsWithdrawedByUserId']
      >;

      beforeEach(() => {
        receiptRead = jest
          .spyOn(service, 'getChainRecordReceiptState')
          .mockResolvedValue('pending');
        recordedIdsRead = jest
          .spyOn(service, 'getConversionIdsWithdrawedByUserId')
          .mockResolvedValue([]);
      });

      afterEach(() => {
        receiptRead.mockRestore();
        recordedIdsRead.mockRestore();
        // The cases after this block expect the stand-in the cases before it
        // left in place.
        jest
          .spyOn(service, 'createRecordOnChain')
          .mockReset()
          .mockResolvedValue('0xonchainhash');
      });

      const rowOf = async (userId: string) => {
        const row = await withdrawModel
          .findOne({ user_id: new Types.ObjectId(userId) })
          .lean();
        expect(row).not.toBeNull();
        return row!;
      };

      rsOnly(
        'crash after the send > the retry never sends again, and the receipt finishes the record',
        async () => {
          const send = jest
            .spyOn(service, 'createRecordOnChain')
            .mockReset()
            .mockImplementation(async (_user, _chain, _ids, onBroadcast) => {
              await onBroadcast?.(BROADCAST_HASH);
              throw new Error('the process died after the send');
            });
          const { userId, conversionId } = await openMember(
            'int-fb-6346-after-send',
          );
          const key = keyFor('6346-after-send');

          const crashed = await refusalOf(
            service.create(onChainDto(conversionId) as never, userId, key),
          );

          expect(crashed.status).toBe(503);
          expect(await rowOf(userId)).toMatchObject({
            status: 'pending',
            chain_record_state: 'broadcast',
            chain_record_broadcast_hash: BROADCAST_HASH,
          });
          expect(send).toHaveBeenCalledTimes(1);

          // The chain does not know yet: no receipt, nothing recorded.
          const waiting = await service.create(
            onChainDto(conversionId) as never,
            userId,
            key,
          );

          expect(waiting).toMatchObject({ status: 'processing', reused: true });
          expect(send).toHaveBeenCalledTimes(1);
          expect(receiptRead).toHaveBeenCalledWith(137, BROADCAST_HASH);
          expect(await rowOf(userId)).toMatchObject({
            chain_record_state: 'broadcast',
            flagged: true,
            flag_reason: 'chain_record_receipt_pending',
          });

          // The receipt arrives: the same request finishes, with no send.
          receiptRead.mockResolvedValue('recorded');
          const finished = await service.create(
            onChainDto(conversionId) as never,
            userId,
            key,
          );

          expect(finished).toMatchObject({ status: 'success', reused: true });
          expect(send).toHaveBeenCalledTimes(1);
          expect(await rowOf(userId)).toMatchObject({
            chain_record_state: 'recorded',
            tx_hash_record: BROADCAST_HASH,
          });
          expect(await withdrawalsOf(userId)).toBe(1);
        },
      );

      rsOnly(
        'crash before the send > an expired claim is never sent again, and the row is marked unknown',
        async () => {
          const send = jest
            .spyOn(service, 'createRecordOnChain')
            .mockReset()
            .mockImplementation(async () => {
              throw new Error('the process died before the send');
            });
          const { userId, conversionId } = await openMember(
            'int-fb-6346-before-send',
          );
          const key = keyFor('6346-before-send');

          const crashed = await refusalOf(
            service.create(onChainDto(conversionId) as never, userId, key),
          );

          expect(crashed.status).toBe(503);
          const claimed = await rowOf(userId);
          expect(claimed).toMatchObject({
            status: 'pending',
            chain_record_state: 'processing',
            chain_record_attempts: 1,
          });
          expect(claimed.chain_record_broadcast_hash).toBeFalsy();
          expect(send).toHaveBeenCalledTimes(1);

          // The claim's time runs out. Nobody knows whether a send went out.
          await withdrawModel.updateOne(
            { _id: claimed._id },
            {
              $set: { chain_record_lease_until: new Date(Date.now() - 60_000) },
            },
          );

          const retry = await service.create(
            onChainDto(conversionId) as never,
            userId,
            key,
          );

          expect(retry).toMatchObject({ status: 'processing', reused: true });
          expect(send).toHaveBeenCalledTimes(1);
          expect(receiptRead).not.toHaveBeenCalled();
          expect(recordedIdsRead).toHaveBeenCalled();
          const after = await rowOf(userId);
          expect(after).toMatchObject({
            chain_record_state: 'processing',
            chain_record_attempts: 1,
            flagged: true,
            flag_reason: 'chain_record_broadcast_unknown',
          });
          expect(after.tx_hash_record ?? '').toBe('');
          expect(await withdrawalsOf(userId)).toBe(1);
        },
      );
    });

    // The early read answers every retry sent after its first request
    // finished, so these cases reach the read inside the lock, which still
    // decides every write.
    describe('the read inside the lock', () => {
      rsOnly(
        'one key sent twice at once, both past the early read > one row, and both answers carry it',
        async () => {
          const bank = await openMember('int-fb-5440-race-bank');
          const legacy = await openMember('int-fb-5440-race-legacy');
          const miniPay = await openMember('int-fb-5440-race-minipay');
          const sendTwice = async <T>(send: () => Promise<T>) => {
            const held = holdAtTheEarlyRead(2);
            try {
              return await Promise.all([send(), send()]);
            } finally {
              held.mockRestore();
            }
          };

          await expectOneRowTwoAnswers(
            bank.userId,
            await sendTwice(() =>
              service.createBankTransfer(
                bankDto as never,
                bank.userId,
                keyFor('race-bank'),
              ),
            ),
          );
          // A legacy request (no key) is matched by its effect.
          await expectOneRowTwoAnswers(
            legacy.userId,
            await sendTwice(() =>
              service.createBankTransfer(
                bankDto as never,
                legacy.userId,
                undefined,
              ),
            ),
          );
          await expectOneRowTwoAnswers(
            miniPay.userId,
            await sendTwice(() =>
              service.createManualWithdrawRequest(
                miniPayDto as never,
                miniPay.userId,
                keyFor('race-minipay'),
              ),
            ),
          );
        },
      );

      rsOnly(
        'with the early read missed > it still replays, and still refuses a key conflict and a settled key',
        async () => {
          jest
            .spyOn(service, 'createRecordOnChain')
            .mockResolvedValue('0xonchainhash');
          const bank = await openMember('int-fb-5440-inlock-bank');
          const miniPay = await openMember('int-fb-5440-inlock-minipay');
          const onChain = await openMember('int-fb-5440-inlock-onchain');
          const bankFirst = await service.createBankTransfer(
            bankDto as never,
            bank.userId,
            keyFor('inlock-bank'),
          );
          await service.createManualWithdrawRequest(
            miniPayDto as never,
            miniPay.userId,
            keyFor('inlock-minipay'),
          );
          await service.create(
            onChainDto(onChain.conversionId) as never,
            onChain.userId,
            keyFor('inlock-onchain'),
          );
          const missed = missTheEarlyRead();
          try {
            const replay = await service.createBankTransfer(
              bankDto as never,
              bank.userId,
              keyFor('inlock-bank'),
            );
            expect(replay).toMatchObject({ status: 'success', reused: true });
            expect(String(replay.data._id)).toBe(String(bankFirst.data._id));
            expect(
              await refusalOf(
                service.createBankTransfer(
                  { ...bankDto, amount_net: 61, amount_total: 61 } as never,
                  bank.userId,
                  keyFor('inlock-bank'),
                ),
              ),
            ).toMatchObject({
              status: 409,
              body: { code: 'IDEMPOTENCY_KEY_EFFECT_MISMATCH' },
            });
            expect(
              await refusalOf(
                service.createManualWithdrawRequest(
                  { ...miniPayDto, amount: 21 } as never,
                  miniPay.userId,
                  keyFor('inlock-minipay'),
                ),
              ),
            ).toMatchObject({
              status: 409,
              body: {
                message:
                  'This Idempotency-Key is already bound to a different withdrawal.',
              },
            });
            expect(
              await refusalOf(
                service.create(
                  {
                    ...onChainDto(onChain.conversionId),
                    amount_net: 61,
                    amount_total: 61,
                  } as never,
                  onChain.userId,
                  keyFor('inlock-onchain'),
                ),
              ),
            ).toMatchObject({
              status: 409,
              body: {
                message:
                  'This Idempotency-Key is already bound to a different withdrawal.',
              },
            });
            await withdrawModel.updateOne(
              { _id: bankFirst.data._id },
              { $set: { status: 'paid' } },
            );
            expect(
              await refusalOf(
                service.createBankTransfer(
                  bankDto as never,
                  bank.userId,
                  keyFor('inlock-bank'),
                ),
              ),
            ).toMatchObject({
              status: 409,
              body: { code: 'IDEMPOTENCY_KEY_ALREADY_SETTLED' },
            });
          } finally {
            missed.mockRestore();
          }
          expect(
            await withdrawalsOf(bank.userId, miniPay.userId, onChain.userId),
          ).toBe(3);
        },
      );
    });

    // The early read looks only at the requesting member's rows (and its
    // merge chain): a key or a legacy effect another member spent is not
    // this member's command.
    describe("another member's key", () => {
      rsOnly(
        'on the bank transfer > files the requester its own request, or answers its own frozen 403',
        async () => {
          const legacyDto = { ...bankDto, amount_net: 10, amount_total: 10 };
          const spender = await openMember('int-fb-5440-other-bank-spender');
          await service.createBankTransfer(
            bankDto as never,
            spender.userId,
            keyFor('other-bank'),
          );
          await service.createBankTransfer(
            legacyDto as never,
            spender.userId,
            undefined,
          );
          const open = await openMember('int-fb-5440-other-bank-open');
          const frozen = await openMember('int-fb-5440-other-bank-frozen');
          await freeze(frozen.userId);

          const keyed = await service.createBankTransfer(
            bankDto as never,
            open.userId,
            keyFor('other-bank'),
          );
          const legacy = await service.createBankTransfer(
            legacyDto as never,
            open.userId,
            undefined,
          );

          for (const answer of [keyed, legacy]) {
            expect(answer.reused).toBe(false);
            expect(String(answer.data.user_id)).toBe(open.userId);
          }
          for (const [dto, key] of [
            [bankDto, keyFor('other-bank')],
            [legacyDto, undefined],
          ] as const) {
            expect(
              await refusalOf(
                service.createBankTransfer(dto as never, frozen.userId, key),
              ),
            ).toMatchObject({ status: 403, body: { message: FROZEN_MESSAGE } });
          }
          expect(await withdrawalsOf(spender.userId)).toBe(2);
          expect(await withdrawalsOf(open.userId)).toBe(2);
          expect(await withdrawalsOf(frozen.userId)).toBe(0);
        },
      );

      rsOnly(
        'on the MiniPay and on-chain requests > files the requester its own request, or answers its own frozen 403',
        async () => {
          jest
            .spyOn(service, 'createRecordOnChain')
            .mockResolvedValue('0xonchainhash');
          const spender = await openMember('int-fb-5440-other-mc-spender');
          await service.createManualWithdrawRequest(
            miniPayDto as never,
            spender.userId,
            keyFor('other-minipay'),
          );
          await service.create(
            onChainDto(spender.conversionId) as never,
            spender.userId,
            keyFor('other-onchain'),
          );
          const open = await openMember('int-fb-5440-other-mc-open');
          const frozen = await openMember('int-fb-5440-other-mc-frozen');
          await freeze(frozen.userId);

          const own = await service.createManualWithdrawRequest(
            miniPayDto as never,
            open.userId,
            keyFor('other-minipay'),
          );

          expect(own.reused).toBe(false);
          expect(String(own.data.user_id)).toBe(open.userId);
          expect(
            await refusalOf(
              service.createManualWithdrawRequest(
                miniPayDto as never,
                frozen.userId,
                keyFor('other-minipay'),
              ),
            ),
          ).toMatchObject({ status: 403, body: { message: FROZEN_MESSAGE } });
          expect(
            await refusalOf(
              service.create(
                onChainDto(frozen.conversionId) as never,
                frozen.userId,
                keyFor('other-onchain'),
              ),
            ),
          ).toMatchObject({ status: 403, body: { message: FROZEN_MESSAGE } });
          expect(await withdrawalsOf(spender.userId)).toBe(2);
          expect(await withdrawalsOf(frozen.userId)).toBe(0);
        },
      );

      rsOnly(
        'sent by a merged member whose chain never spent it > gets the merged 409',
        async () => {
          const spender = await openMember('int-fb-5440-other-merged-spender');
          await service.createBankTransfer(
            bankDto as never,
            spender.userId,
            keyFor('other-merged'),
          );
          const closed = await openMember('int-fb-5440-other-merged-closed');
          const keptId = await mergeIntoKeptAccount(
            closed.userId,
            'int-fb-5440-other-merged-kept',
          );

          expect(
            await refusalOf(
              service.createBankTransfer(
                bankDto as never,
                closed.userId,
                keyFor('other-merged'),
              ),
            ),
          ).toMatchObject({
            status: 409,
            body: { code: 'MEMBER_ACCOUNT_MERGED' },
          });
          expect(await withdrawalsOf(closed.userId, keptId)).toBe(0);
        },
      );
    });

    describe('the MiniPay re-auth proof', () => {
      const STEP_UP_SWITCH = 'ADD_SIGN_IN_STEP_UP_ENABLED';
      let previousStepUpSwitch: string | undefined;
      let previousProofs: unknown;

      beforeEach(() => {
        previousStepUpSwitch = process.env[STEP_UP_SWITCH];
        previousProofs = (service as unknown as { reauthProofs?: unknown })
          .reauthProofs;
      });

      afterEach(() => {
        (service as unknown as { reauthProofs?: unknown }).reauthProofs =
          previousProofs;
        if (previousStepUpSwitch === undefined)
          delete process.env[STEP_UP_SWITCH];
        else process.env[STEP_UP_SWITCH] = previousStepUpSwitch;
      });

      rsOnly(
        'retried to a wallet other than the sign-in wallet > answers before its spent proof is checked again',
        async () => {
          // The proof is spent once: a second check of it fails.
          const consume = jest
            .fn()
            .mockResolvedValueOnce({ ok: true, method: 'email_code' })
            .mockResolvedValue({ ok: false, reason: 'already_consumed' });
          process.env[STEP_UP_SWITCH] = '1';
          (service as unknown as { reauthProofs?: unknown }).reauthProofs = {
            consume,
          };
          const signInWallet = `0x${'c'.repeat(40)}`;
          const user = await userModel.create({
            id_firebase: `minipay:${signInWallet}`,
            address: signInWallet,
            email: 'int-fb-5440-minipay-proof@gogocash.co',
          });
          const userId = user._id.toString();
          await seedApprovedThb(userId, 105, 1);
          const key = keyFor('minipay-proof');
          // miniPayDto pays a wallet that is not the sign-in wallet.
          const dto = { ...miniPayDto, reauth_proof: 'proof-1' };
          const first = await service.createManualWithdrawRequest(
            dto as never,
            userId,
            key,
          );
          expect(first.reused).toBe(false);

          const retry = await service.createManualWithdrawRequest(
            dto as never,
            userId,
            key,
          );

          expect(retry).toMatchObject({ success: true, reused: true });
          expect(String(retry.data._id)).toBe(String(first.data._id));
          expect(consume).toHaveBeenCalledTimes(1);
        },
      );
    });
  });

  // #6458: nothing reaches another system while a withdrawal transaction is
  // open. Every transaction this connection runs is wrapped, so a stand-in
  // for an outbound call can note whether one was open when it was called.
  describe('#6458: no outbound call while the withdrawal transaction is open', () => {
    let transactionsOpen = 0;
    let transactionsRun = 0;
    /** Runs as each transaction attempt opens, before its work. */
    let onTransactionOpen: () => void | Promise<void> = () => undefined;
    /** Spies and environment changes a case made, undone after it. */
    let undo: Array<() => void> = [];

    beforeEach(() => {
      transactionsOpen = 0;
      transactionsRun = 0;
      onTransactionOpen = () => undefined;
      const startSession = connection.startSession.bind(connection);
      const spy = jest
        .spyOn(connection, 'startSession')
        .mockImplementation(async (...args: unknown[]) => {
          const session = await startSession(...args);
          const withTransaction = session.withTransaction.bind(session);
          session.withTransaction = ((
            fn: (inner: unknown) => Promise<unknown>,
            options?: unknown,
          ) =>
            withTransaction(async (inner: unknown) => {
              transactionsOpen += 1;
              transactionsRun += 1;
              try {
                await onTransactionOpen();
                return await fn(inner);
              } finally {
                transactionsOpen -= 1;
              }
            }, options)) as typeof session.withTransaction;
          return session;
        });
      undo = [() => spy.mockRestore()];
    });

    afterEach(() => {
      for (const step of undo.reverse()) step();
      undo = [];
    });

    /** Sets environment variables for one case. */
    const withEnv = (values: Record<string, string>) => {
      const before = Object.fromEntries(
        Object.keys(values).map((key) => [key, process.env[key]]),
      );
      Object.assign(process.env, values);
      undo.push(() => {
        for (const [key, value] of Object.entries(before)) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      });
    };
    /** The HTTP refusal a request ends in; fails the case when it resolves. */
    const refusalOf = async (request: Promise<unknown>) => {
      const error: unknown = await request.then(
        () => undefined,
        (reason: unknown) => reason,
      );
      expect(error).toBeInstanceOf(HttpException);
      const http = error as HttpException;
      return {
        status: http.getStatus(),
        body: http.getResponse() as Record<string, unknown>,
      };
    };
    const lockSeqOf = async (userId: string) =>
      (
        await userModel
          .findById(userId)
          .select('withdraw_lock_seq')
          .lean<{ withdraw_lock_seq?: number }>()
      )?.withdraw_lock_seq ?? 0;
    const rowsOf = (userId: string) =>
      withdrawModel.countDocuments({ user_id: new Types.ObjectId(userId) });

    const SIGN_CHAIN_ID = 137;
    type SigningMember = {
      userId: string;
      wallet: string;
      conversionId: number;
      amount: string;
    };
    let usdConversionSeq = 0;
    /** One approved USD order for the member; 99.75 after the 5% fee. */
    const seedApprovedUsd = async (userId: string, payout: number) => {
      usdConversionSeq += 1;
      const conversionId = 9_000_000_000_000 + usdConversionSeq;
      await conversionModel.create({
        conversion_id: conversionId,
        offer_id: 1,
        offer_name: 'shopee',
        merchant_id: 1,
        aff_sub1: `user_id:${userId}`,
        conversion_status: 'approved',
        currency: 'USD',
        payout,
        sale_amount: payout * 10,
        datetime_conversion: new Date(),
      });
      return conversionId;
    };
    /**
     * A member who signs in with its MiniPay wallet (the only wallet a
     * signature pays, #4655) and has one approved order of 105 in `currency`.
     * The amount it asks for is the balance the server reports.
     */
    const signingMember = async (
      name: string,
      currency: 'THB' | 'USD' = 'THB',
    ): Promise<SigningMember> => {
      const wallet = ethers.Wallet.createRandom().address.toLowerCase();
      const user = await userModel.create({
        id_firebase: `minipay:${wallet}`,
        address: wallet,
        email: `int-fb-6458-${name}@gogocash.co`,
      });
      const userId = user._id.toString();
      const [conversionId] =
        currency === 'THB'
          ? await seedApprovedThb(userId, 105, 1)
          : [await seedApprovedUsd(userId, 105)];
      const balance = await service.checkWithdraw(userId);
      return {
        userId,
        wallet,
        conversionId,
        amount: String(balance.netAmount),
      };
    };
    const signRequest = (member: SigningMember) => ({
      userid: member.userId,
      userAddress: member.wallet,
      chain: SIGN_CHAIN_ID,
      expireAt: String(Math.floor(Date.now() / 1000) + 300),
      conversionIdHashes: [String(member.conversionId)],
      totalCashbackAmount: member.amount,
    });
    /** The signature the server's key gives this request, worked out here. */
    const expectedSignature = (
      member: SigningMember,
      request: ReturnType<typeof signRequest>,
    ) => {
      let conversionIdsHash = ethers.ZeroHash;
      for (const id of request.conversionIdHashes) {
        conversionIdsHash = ethers.keccak256(
          ethers.solidityPacked(
            ['bytes32', 'uint256'],
            [conversionIdsHash, id],
          ),
        );
      }
      return new ethers.Wallet(chainEnv.PRIVATE_KEY_WITHDRAW).signTypedData(
        {
          name: 'CashbackLedger',
          version: '1',
          chainId: SIGN_CHAIN_ID,
          verifyingContract: chainEnv.CONTRACT_WITHDRAW_ADDRESS_POLYGON,
        },
        {
          WithdrawAuthBatch: [
            { name: 'userid', type: 'string' },
            { name: 'userAddress', type: 'address' },
            { name: 'amount', type: 'uint256' },
            { name: 'expireAt', type: 'uint64' },
            { name: 'conversionIdsHash', type: 'bytes32' },
          ],
        },
        {
          userid: member.userId,
          userAddress: ethers.getAddress(member.wallet),
          amount: ethers.parseUnits(member.amount, 6).toString(),
          expireAt: BigInt(request.expireAt),
          conversionIdsHash,
        },
      );
    };

    type ChainRead = { chainId: number; inTransaction: boolean };
    /**
     * Stands in for every chain read (the real one calls an RPC) and notes
     * whether a transaction was open when it was made.
     */
    const standInChainRead = (
      answer: (
        chainId: number,
        userId: string,
        failClosed: boolean,
      ) => string[] | Promise<string[]>,
    ) => {
      const reads: ChainRead[] = [];
      const spy = jest
        .spyOn(service, 'getConversionIdsWithdrawedByUserId')
        .mockImplementation(async (userId, chainId, failClosed = false) => {
          reads.push({ chainId, inTransaction: transactionsOpen > 0 });
          return answer(chainId, userId, failClosed);
        });
      undo.push(() => spy.mockRestore());
      return reads;
    };

    describe('the signature reservation reads the chain first (Part 1)', () => {
      const CHAIN_UNAVAILABLE =
        'Withdrawal authorization is temporarily unavailable while chain state is being verified.';
      const CONVERSIONS_CHANGED =
        'The requested conversions no longer match your available cashback.';
      const ALREADY_ACTIVE =
        'A withdrawal authorization is already active for this account.';

      /** A signature reservation still in force, as getSign stores one. */
      const activeSignatureRow = (member: SigningMember, key: string) =>
        withdrawModel.create({
          user_id: new Types.ObjectId(member.userId),
          status: 'pending',
          method: 'on_chain_signature',
          currency: 'USD',
          address: ethers.getAddress(member.wallet),
          amount_total: 1,
          amount_net: 1,
          percent_fee: 0,
          mycashback_id: [],
          conversion_id: [member.conversionId],
          chain: String(SIGN_CHAIN_ID),
          idempotency_key: key,
          authorization_state: 'issued',
          authorization_slot_active: true,
          authorization_expires_at: new Date(Date.now() + 5 * 60 * 1000),
        });

      rsOnly(
        'issues the same signature as before, and reads the chain before the transaction opens',
        async () => {
          const member = await signingMember('sign-order');
          const request = signRequest(member);
          const reads = standInChainRead(() => []);

          const signature = await service.getSign(
            request as never,
            member.userId,
          );

          expect(signature).toBe(await expectedSignature(member, request));
          expect(reads.map((read) => read.chainId)).toContain(SIGN_CHAIN_ID);
          expect(reads.filter((read) => read.inTransaction)).toEqual([]);
          expect(transactionsRun).toBeGreaterThan(0);
          const row = await withdrawModel
            .findOne({ user_id: new Types.ObjectId(member.userId) })
            .lean();
          expect(row).toMatchObject({
            method: 'on_chain_signature',
            status: 'pending',
            authorization_slot_active: true,
            authorization_signature: signature,
            authorization_amount_atomic: ethers
              .parseUnits(member.amount, 6)
              .toString(),
            conversion_id: [member.conversionId],
          });
          expect(await lockSeqOf(member.userId)).toBe(1);
        },
      );

      rsOnly(
        'a chain that cannot be read > the same 503 before the transaction opens, with no lock bump and no row',
        async () => {
          const member = await signingMember('sign-chain-down');
          const realRead =
            service.getConversionIdsWithdrawedByUserId.bind(service);
          // A second configured chain with no RPC: its real read fails closed.
          withEnv({
            CHAIN_ID_WITHDRAW_BNB: '56',
            RPC_URL_BNB: '',
            CONTRACT_WITHDRAW_ADDRESS_BNB: '',
          });
          const reads = standInChainRead((chainId, userId, failClosed) =>
            chainId === 56 ? realRead(userId, chainId, failClosed) : [],
          );

          const refused = await refusalOf(
            service.getSign(signRequest(member) as never, member.userId),
          );

          expect(refused).toMatchObject({
            status: 503,
            body: { message: CHAIN_UNAVAILABLE },
          });
          expect(reads.map((read) => read.chainId)).toContain(56);
          expect(reads.filter((read) => read.inTransaction)).toEqual([]);
          expect(await lockSeqOf(member.userId)).toBe(0);
          expect(await rowsOf(member.userId)).toBe(0);
        },
      );

      rsOnly(
        'an id already recorded on chain > the same 409, read before the transaction opens, with no lock bump and no row',
        async () => {
          const member = await signingMember('sign-on-chain');
          const reads = standInChainRead((chainId) =>
            chainId === SIGN_CHAIN_ID ? [String(member.conversionId)] : [],
          );

          const refused = await refusalOf(
            service.getSign(signRequest(member) as never, member.userId),
          );

          expect(refused).toMatchObject({
            status: 409,
            body: { message: CONVERSIONS_CHANGED },
          });
          expect(reads.filter((read) => read.inTransaction)).toEqual([]);
          expect(await lockSeqOf(member.userId)).toBe(0);
          expect(await rowsOf(member.userId)).toBe(0);
        },
      );

      // Every chain record this server makes, or signs for, is preceded by a
      // row committed under the same member lock: the server's record
      // (`create`) by its reservation, a member's own record by the signature
      // reservation. So a record that lands after the early read still meets
      // that row inside the lock.
      rsOnly(
        'a conversion recorded on chain after the early read > still refused inside the lock',
        async () => {
          const byServer = await signingMember('sign-race-server');
          const byMember = await signingMember('sign-race-member');
          const recorded = new Set<string>();
          standInChainRead(async (_chainId, userId) => {
            if (recorded.has(userId)) return [];
            recorded.add(userId);
            if (userId === byServer.userId) {
              // The server's on-chain request, reserved and recorded.
              await withdrawModel.create({
                user_id: new Types.ObjectId(byServer.userId),
                status: 'pending',
                method: 'metamask',
                currency: 'THB',
                amount_total: 60,
                amount_net: 60,
                percent_fee: 0,
                mycashback_id: [],
                conversion_id: [byServer.conversionId],
                idempotency_key: 'k6458-race-server',
                chain_record_state: 'recorded',
                chain_record_chain_id: SIGN_CHAIN_ID,
                tx_hash_record: `0x${'e'.repeat(64)}`,
              });
            } else {
              // Another signature for the member, issued and then executed.
              await activeSignatureRow(byMember, 'k6458-race-member');
            }
            return [];
          });

          expect(
            await refusalOf(
              service.getSign(signRequest(byServer) as never, byServer.userId),
            ),
          ).toMatchObject({
            status: 409,
            body: { message: CONVERSIONS_CHANGED },
          });
          // Refused by the active authorization; main, which read the chain
          // after that check, met the row in the reserved rows instead.
          expect(
            await refusalOf(
              service.getSign(signRequest(byMember) as never, byMember.userId),
            ),
          ).toMatchObject({ status: 409 });
          // Only the row the other request wrote: no signature, no lock bump.
          for (const member of [byServer, byMember]) {
            expect(await rowsOf(member.userId)).toBe(1);
            expect(await lockSeqOf(member.userId)).toBe(0);
          }
        },
      );

      rsOnly(
        'an exact retry of an issued signature > answers it without reading the chain, as before',
        async () => {
          const member = await signingMember('sign-replay');
          const request = signRequest(member);
          const firstReads = standInChainRead(() => []);
          const signature = await service.getSign(
            request as never,
            member.userId,
          );
          expect(firstReads.length).toBeGreaterThan(0);
          undo.pop()?.();
          const retryReads = standInChainRead(() => {
            throw new Error('a retry must not need the chain');
          });

          const retry = await service.getSign(request as never, member.userId);

          expect(retry).toBe(signature);
          expect(retryReads).toEqual([]);
          expect(await rowsOf(member.userId)).toBe(1);
        },
      );

      // The read before the lock found the issued command, so the chain was
      // not read. If that command is gone by the lock (here: given another
      // key and its slot released), the work reaches the point that needs
      // chain state with none, and fails closed with the same 503.
      rsOnly(
        'an issued signature that is gone by the lock > the same 503, no new row and no lock bump',
        async () => {
          const member = await signingMember('sign-replay-gone');
          const request = signRequest(member);
          standInChainRead(() => []);
          await service.getSign(request as never, member.userId);
          undo.pop()?.();
          const retryReads = standInChainRead(() => {
            throw new Error('a retry must not need the chain');
          });
          const issued = await withdrawModel
            .findOne({ user_id: new Types.ObjectId(member.userId) })
            .lean();
          expect(issued).not.toBeNull();
          onTransactionOpen = async () => {
            onTransactionOpen = () => undefined;
            await withdrawModel.collection.updateOne(
              { _id: issued!._id },
              {
                $set: {
                  idempotency_key: 'k6458-sign-replay-gone-rekeyed',
                  authorization_slot_active: false,
                },
              },
            );
          };

          const refused = await refusalOf(
            service.getSign(request as never, member.userId),
          );

          expect(refused).toMatchObject({
            status: 503,
            body: { message: CHAIN_UNAVAILABLE },
          });
          expect(retryReads).toEqual([]);
          expect(await rowsOf(member.userId)).toBe(1);
          expect(await lockSeqOf(member.userId)).toBe(1);
        },
      );

      rsOnly(
        'with the chain unreadable > a refusal decided before the chain read still answers first, as before',
        async () => {
          const member = await signingMember('sign-active-chain-down');
          await activeSignatureRow(member, 'k6458-active-chain-down');
          standInChainRead(() => {
            throw new HttpException({ message: CHAIN_UNAVAILABLE }, 503);
          });

          const refused = await refusalOf(
            service.getSign(signRequest(member) as never, member.userId),
          );

          expect(refused).toMatchObject({
            status: 409,
            body: { message: ALREADY_ACTIVE },
          });
          expect(await rowsOf(member.userId)).toBe(1);
        },
      );
    });

    // The conversion is real here (the cases above stub it), so every rate
    // comes from the shared table in utils/helper, and `fetch` (what that
    // table calls) is the stand-in.
    describe('the exchange rates are fetched before the lock (Part 3)', () => {
      const RATES: Record<string, Record<string, number>> = {
        THB: { THB: 1, USD: 0.028 },
        USD: { USD: 1, THB: 36 },
      };
      const THB_UNAVAILABLE =
        'Currency conversion temporarily unavailable (THB)';
      const ELEVEN_MINUTES = 11 * 60 * 1000;
      type FetchCall = { base: string; inTransaction: boolean };
      let fetches: FetchCall[] = [];
      const okRates = (base: string) => ({
        ok: true,
        json: async () => ({ rates: RATES[base] }),
      });
      /** What a fetch answers: by default its base's table, at once. */
      let answerFetch: (base: string) => Promise<unknown> = async (base) =>
        okRates(base);
      const identityConversion = () => {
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
      };

      beforeEach(() => {
        jest.mocked(service.convertCurrencyUsd).mockRestore();
        jest.mocked(service.convertCurrencyThb).mockRestore();
        undo.push(identityConversion);
        withEnv({ BOT_FX_ENABLED: '', MINIPAY_ENABLED: 'true' });
        resetFxRatesCacheForTests();
        undo.push(() => resetFxRatesCacheForTests());
        fetches = [];
        answerFetch = async (base) => okRates(base);
        const fetchSpy = jest
          .spyOn(globalThis, 'fetch')
          .mockImplementation((async (input: unknown) => {
            const base = String(input).split('/').pop() ?? '';
            fetches.push({ base, inTransaction: transactionsOpen > 0 });
            return answerFetch(base);
          }) as typeof fetch);
        undo.push(() => fetchSpy.mockRestore());
        jest
          .spyOn(service, 'createRecordOnChain')
          .mockResolvedValue('0xonchainhash');
      });

      /**
       * A member with one approved order of 105 THB (99.75 after the fee) and,
       * when asked, a linked MyCashback account holding 40 THB.
       */
      const thbMember = async (name: string, withMyCashback = false) => {
        const myCashbackId = new Types.ObjectId();
        if (withMyCashback) {
          await connection.model(UserMyCashback.name).create({
            _id: myCashbackId,
            buyerId: `int-6458-${name}`,
            buyerToken: 'token',
            balance: [{ amount: 40, currency: 'THB' }],
          });
        }
        const user = await userModel.create({
          id_firebase: `int-fb-6458-${name}`,
          email: `int-fb-6458-${name}@gogocash.co`,
          ...(withMyCashback ? { mycashback_linked_ids: [myCashbackId] } : {}),
        });
        const userId = user._id.toString();
        const [conversionId] = await seedApprovedThb(userId, 105, 1);
        return { userId, conversionId, myCashbackId };
      };
      const bankDto = (includeMyCashback = false) => ({
        account_name: 'Rates Member',
        account_number: '0012345678',
        amount_net: 60,
        amount_total: 60,
        bank_name: 'KBANK',
        currency: 'THB',
        ...(includeMyCashback ? { include_mycashback: true } : {}),
      });
      /** Empties the rate table and the fetch log before the request. */
      const coldRates = () => {
        resetFxRatesCacheForTests();
        fetches = [];
      };
      /** Every fetch was made with no transaction open, and one was made. */
      const expectFetchesOutsideTransactions = () => {
        expect(fetches.length).toBeGreaterThan(0);
        expect(fetches.filter((call) => call.inTransaction)).toEqual([]);
        expect(transactionsRun).toBeGreaterThan(0);
      };
      const rowOf = (userId: string, extra: Record<string, unknown> = {}) =>
        withdrawModel
          .findOne({
            user_id: new Types.ObjectId(userId),
            parent_withdraw_id: null,
            ...extra,
          })
          .lean();
      /**
       * The last good tables an earlier fetch stored (#3097), an hour old,
       * priced apart from RATES so a request shows which table priced it:
       * 99.75 THB is 3.192 USD here and 2.793 USD at RATES.
       */
      const OUTAGE_RATES: Record<string, Record<string, number>> = {
        THB: { THB: 1, USD: 0.032 },
        USD: { USD: 1, THB: 31.25 },
      };
      type StoreLoad = { base: string; inTransaction: boolean };
      const storedOutageTables = () => {
        const loads: StoreLoad[] = [];
        configureFxRatePersistence({
          loadLastGood: async (base) => {
            loads.push({ base, inTransaction: transactionsOpen > 0 });
            const rates = OUTAGE_RATES[base];
            return rates
              ? { rates, fetchedAt: new Date(Date.now() - 60 * 60 * 1000) }
              : null;
          },
          saveLastGood: async () => undefined,
          onColdFetchFailure: () => undefined,
        });
        undo.push(() => configureFxRatePersistence(null));
        return loads;
      };
      const siteDown = () => {
        answerFetch = async () => {
          throw new Error('the exchange-rate site is down');
        };
      };

      rsOnly(
        'the bank transfer and its MyCashback half > the same rows, with every rate fetched before the transaction opens',
        async () => {
          const member = await thbMember('rates-bank', true);
          coldRates();

          const answer = await service.createBankTransfer(
            bankDto(true) as never,
            member.userId,
            'k6458-rates-bank',
          );

          expect(answer).toMatchObject({ status: 'success', reused: false });
          expect(await rowOf(member.userId)).toMatchObject({
            method: 'bank_transfer',
            currency: 'THB',
            amount_total: 60,
            amount_net: 60,
            withdraw_fee_final: 0,
            mycashback_companion_amount: 40,
          });
          expect(
            await withdrawModel
              .findOne({ parent_withdraw_id: answer.data._id })
              .lean(),
          ).toMatchObject({
            currency: 'THB',
            amount_total: 40,
            amount_net: 40,
            mycashback_id: [member.myCashbackId],
          });
          expect(new Set(fetches.map((call) => call.base))).toEqual(
            new Set(['THB', 'USD']),
          );
          expectFetchesOutsideTransactions();
        },
      );

      rsOnly(
        'the on-chain request and its MyCashback half > the same rows, with every rate fetched before the transaction opens',
        async () => {
          const member = await thbMember('rates-onchain', true);
          coldRates();

          const answer = await service.create(
            {
              amount_net: 60,
              amount_total: 60,
              currency: 'THB',
              chain: SIGN_CHAIN_ID,
              conversion_ids: [member.conversionId],
              method: 'metamask',
              include_mycashback: true,
            } as never,
            member.userId,
            'k6458-rates-onchain',
          );

          expect(answer).toMatchObject({ status: 'success', reused: false });
          expect(await rowOf(member.userId)).toMatchObject({
            method: 'metamask',
            amount_total: 60,
            amount_net: 60,
            conversion_id: [member.conversionId],
            chain_record_state: 'recorded',
            tx_hash_record: '0xonchainhash',
            mycashback_companion_amount: 40,
          });
          expectFetchesOutsideTransactions();
        },
      );

      rsOnly(
        'the MiniPay request > the same row, with every rate fetched before the transaction opens',
        async () => {
          const user = await userModel.create({
            id_firebase: 'int-fb-6458-rates-minipay',
            email: 'int-fb-6458-rates-minipay@gogocash.co',
          });
          const userId = user._id.toString();
          await seedApprovedUsd(userId, 105);
          coldRates();

          const answer = await service.createManualWithdrawRequest(
            {
              address: `0x${'a'.repeat(40)}`,
              amount: 20,
              currency: 'USDT',
            } as never,
            userId,
            'k6458-rates-minipay',
          );

          expect(answer).toMatchObject({ success: true, reused: false });
          expect(await rowOf(userId)).toMatchObject({
            method: 'minipay_manual',
            currency: 'USDT',
            amount_total: 20,
            amount_net: 20,
          });
          expect(fetches.map((call) => call.base)).toContain('USD');
          expectFetchesOutsideTransactions();
        },
      );

      rsOnly(
        'the signature reservation > the same signature, with every rate fetched before the transaction opens',
        async () => {
          const member = await signingMember('rates-sign', 'USD');
          const request = signRequest(member);
          standInChainRead(() => []);
          coldRates();

          const signature = await service.getSign(
            request as never,
            member.userId,
          );

          expect(member.amount).toBe('99.75');
          expect(signature).toBe(await expectedSignature(member, request));
          expect(fetches.map((call) => call.base)).toContain('USD');
          expectFetchesOutsideTransactions();
        },
      );

      rsOnly(
        'a slow exchange-rate site > holds no write to the member row',
        async () => {
          const member = await thbMember('rates-slow');
          coldRates();
          let release = () => {};
          const released = new Promise<void>((resolve) => {
            release = resolve;
          });
          let reached = () => {};
          const fetchReached = new Promise<void>((resolve) => {
            reached = resolve;
          });
          answerFetch = async (base) => {
            reached();
            await released;
            return okRates(base);
          };

          const request = service.createBankTransfer(
            bankDto() as never,
            member.userId,
            'k6458-rates-slow',
          );
          await fetchReached;
          // Another writer of the member row while the site is still slow:
          // a freeze, a merge or another withdrawal would wait here.
          const write = userModel.collection
            .updateOne(
              { _id: new Types.ObjectId(member.userId) },
              { $set: { probe_6458: new Date() } },
            )
            .then(
              () => 'written',
              (error: { code?: number }) => `failed ${error.code}`,
            );
          const outcome = await Promise.race([
            write,
            new Promise<string>((resolve) =>
              setTimeout(() => resolve('still waiting'), 1500),
            ),
          ]);
          release();
          const answer = await request;
          await write;

          expect(outcome).toBe('written');
          expect(answer).toMatchObject({ status: 'success', reused: false });
          expectFetchesOutsideTransactions();
        },
      );

      rsOnly(
        'a failed fetch with no recent table > the same 503, with the fetch made before the transaction opens, no lock bump and no row',
        async () => {
          const member = await thbMember('rates-down');
          coldRates();
          answerFetch = async () => {
            throw new Error('the exchange-rate site is down');
          };

          const refused = await refusalOf(
            service.createBankTransfer(
              bankDto() as never,
              member.userId,
              'k6458-rates-down',
            ),
          );

          expect(refused).toMatchObject({
            status: 503,
            body: { message: THB_UNAVAILABLE },
          });
          expect(await lockSeqOf(member.userId)).toBe(0);
          expect(await rowsOf(member.userId)).toBe(0);
          expectFetchesOutsideTransactions();
        },
      );

      // Founder decision, 15 Nov 2026 ("Refuse and retry"): a table that was
      // fresh at the warm-up and ran out before the lock prices nothing, not
      // even from the last good table an outage would use.
      rsOnly(
        'rates that run out between the warm-up and the lock > a retryable 503, nothing fetched inside and nothing written',
        async () => {
          const member = await thbMember('rates-expired');
          coldRates();
          const loads = storedOutageTables();
          const realNow = Date.now.bind(Date);
          onTransactionOpen = () => {
            const clock = jest
              .spyOn(Date, 'now')
              .mockImplementation(() => realNow() + ELEVEN_MINUTES);
            undo.push(() => clock.mockRestore());
            onTransactionOpen = () => undefined;
          };

          const refused = await refusalOf(
            service.createBankTransfer(
              bankDto() as never,
              member.userId,
              'k6458-rates-expired',
            ),
          );

          expect(refused).toMatchObject({
            status: 503,
            body: { message: THB_UNAVAILABLE },
          });
          expect(await lockSeqOf(member.userId)).toBe(0);
          expect(await rowsOf(member.userId)).toBe(0);
          expect(loads.filter((load) => load.inTransaction)).toEqual([]);
          expectFetchesOutsideTransactions();
        },
      );

      // Founder decision, 15 Nov 2026 ("Keep outage table"): when the fetch
      // fails before the lock, the last good table the outage path serves
      // today prices the request inside the lock, as it does on main.
      rsOnly(
        'the rate site down with a stored table under a day old > all four requests go through, priced from it, with nothing fetched or loaded inside the lock',
        async () => {
          const bank = await thbMember('rates-outage-bank', true);
          const onChain = await thbMember('rates-outage-onchain', true);
          const miniPayUser = await userModel.create({
            id_firebase: 'int-fb-6458-rates-outage-minipay',
            email: 'int-fb-6458-rates-outage-minipay@gogocash.co',
          });
          const miniPayId = miniPayUser._id.toString();
          await seedApprovedUsd(miniPayId, 105);
          const loads = storedOutageTables();
          siteDown();
          // Its amount is the balance the server reports in the outage.
          const signer = await signingMember('rates-outage-sign');
          standInChainRead(() => []);
          coldRates();

          const bankAnswer = await service.createBankTransfer(
            bankDto(true) as never,
            bank.userId,
            'k6458-rates-outage-bank',
          );
          const onChainAnswer = await service.create(
            {
              amount_net: 60,
              amount_total: 60,
              currency: 'THB',
              chain: SIGN_CHAIN_ID,
              conversion_ids: [onChain.conversionId],
              method: 'metamask',
              include_mycashback: true,
            } as never,
            onChain.userId,
            'k6458-rates-outage-onchain',
          );
          const miniPayAnswer = await service.createManualWithdrawRequest(
            {
              address: `0x${'a'.repeat(40)}`,
              amount: 20,
              currency: 'USDT',
            } as never,
            miniPayId,
            'k6458-rates-outage-minipay',
          );
          const request = signRequest(signer);
          const signature = await service.getSign(
            request as never,
            signer.userId,
          );

          expect(bankAnswer).toMatchObject({ status: 'success' });
          expect(await rowOf(bank.userId)).toMatchObject({
            amount_total: 60,
            amount_net: 60,
            mycashback_companion_amount: 40,
          });
          expect(onChainAnswer).toMatchObject({ status: 'success' });
          expect(await rowOf(onChain.userId)).toMatchObject({
            amount_total: 60,
            chain_record_state: 'recorded',
            mycashback_companion_amount: 40,
          });
          expect(miniPayAnswer).toMatchObject({ success: true });
          expect(await rowOf(miniPayId)).toMatchObject({
            currency: 'USDT',
            amount_total: 20,
            amount_net: 20,
          });
          // 99.75 THB at the stored 0.032, not at RATES.
          expect(signer.amount).toBe('3.192');
          expect(signature).toBe(await expectedSignature(signer, request));
          expect(loads.map((load) => load.base)).toEqual(
            expect.arrayContaining(['THB', 'USD']),
          );
          expect(loads.filter((load) => load.inTransaction)).toEqual([]);
          expectFetchesOutsideTransactions();
        },
      );

      rsOnly(
        'the rate site down after the table in memory passed its 10 minutes > the request goes through on that table, with nothing fetched inside the lock',
        async () => {
          const member = await thbMember('rates-outage-memory');
          coldRates();
          // A fresh table, then the site goes down and the table ages.
          await service.checkWithdraw(member.userId);
          const realNow = Date.now.bind(Date);
          const clock = jest
            .spyOn(Date, 'now')
            .mockImplementation(() => realNow() + ELEVEN_MINUTES);
          undo.push(() => clock.mockRestore());
          siteDown();
          fetches = [];

          const answer = await service.createBankTransfer(
            bankDto() as never,
            member.userId,
            'k6458-rates-outage-memory',
          );

          expect(answer).toMatchObject({ status: 'success', reused: false });
          expect(await rowOf(member.userId)).toMatchObject({
            amount_total: 60,
            amount_net: 60,
          });
          expectFetchesOutsideTransactions();
        },
      );

      // The tables are handed in, not read from the shared table: another
      // request emptying it as each lock opens changes nothing. Any read
      // inside a lock that took the shared table instead (the default read)
      // would fetch here, inside the transaction, so this case guards every
      // read the inventory scan leaves to it (#6458 Part 3 review): the
      // MyCashback halves of the bank transfer and the on-chain request
      // included.
      rsOnly(
        'the shared rate table emptied as each lock opens > all four requests, MyCashback halves included, go through on what their warm-ups read',
        async () => {
          const bank = await thbMember('rates-shared-bank', true);
          const onChain = await thbMember('rates-shared-onchain', true);
          const miniPayUser = await userModel.create({
            id_firebase: 'int-fb-6458-rates-shared-minipay',
            email: 'int-fb-6458-rates-shared-minipay@gogocash.co',
          });
          const miniPayId = miniPayUser._id.toString();
          await seedApprovedUsd(miniPayId, 105);
          const signer = await signingMember('rates-shared-sign', 'USD');
          standInChainRead(() => []);
          coldRates();
          onTransactionOpen = () => resetFxRatesCacheForTests();

          const bankAnswer = await service.createBankTransfer(
            bankDto(true) as never,
            bank.userId,
            'k6458-rates-shared-bank',
          );
          const onChainAnswer = await service.create(
            {
              amount_net: 60,
              amount_total: 60,
              currency: 'THB',
              chain: SIGN_CHAIN_ID,
              conversion_ids: [onChain.conversionId],
              method: 'metamask',
              include_mycashback: true,
            } as never,
            onChain.userId,
            'k6458-rates-shared-onchain',
          );
          const miniPayAnswer = await service.createManualWithdrawRequest(
            {
              address: `0x${'a'.repeat(40)}`,
              amount: 20,
              currency: 'USDT',
            } as never,
            miniPayId,
            'k6458-rates-shared-minipay',
          );
          const request = signRequest(signer);
          const signature = await service.getSign(
            request as never,
            signer.userId,
          );

          expect(bankAnswer).toMatchObject({ status: 'success' });
          expect(await rowOf(bank.userId)).toMatchObject({
            amount_total: 60,
            mycashback_companion_amount: 40,
          });
          expect(onChainAnswer).toMatchObject({ status: 'success' });
          expect(await rowOf(onChain.userId)).toMatchObject({
            amount_total: 60,
            mycashback_companion_amount: 40,
          });
          expect(miniPayAnswer).toMatchObject({ success: true });
          expect(await rowOf(miniPayId)).toMatchObject({ amount_total: 20 });
          expect(signature).toBe(await expectedSignature(signer, request));
          expectFetchesOutsideTransactions();
        },
      );
    });
  });
});
