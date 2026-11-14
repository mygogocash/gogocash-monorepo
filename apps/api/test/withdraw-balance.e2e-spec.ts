import { HttpException, INestApplication } from '@nestjs/common';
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
});
