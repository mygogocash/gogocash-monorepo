import { SELF_APPROVAL_FORBIDDEN_MESSAGE } from 'src/admin/two-person-approval';
import { MERGED_ACCOUNT_REFUSED_MESSAGE } from 'src/user/merged-account-lock';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import {
  PAYOUT_PARITY_CASES,
  PAYOUT_PARITY_FEE,
  payoutNewOf,
} from 'src/test-support/payout-new-evaluator';
import { createHash } from 'node:crypto';
import { inspect } from 'node:util';
import { ethers } from 'ethers';
import { Test, TestingModule } from '@nestjs/testing';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { fakePayoutRecordsDb } from '../test-support/payout-records-fake-db';
import { WithdrawService } from './withdraw.service';
import { hashAnalyticsId } from 'src/analytics/actor-key';
import { User } from 'src/user/schemas/user.schema';
import { Withdraw } from './schemas/withdraw.schema';
import { FeeRate } from './schemas/feeRate.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { Conversion } from './schemas/conversion.schema';
import { RewardList } from './schemas/rewardList.schema';
import { Quest } from 'src/point/schemas/quest.schema';
import { WithdrawMethod } from './schemas/withdrawMethod.schema';
import { UserMyCashback } from 'src/user/schemas/user-my-cashback.schema';
import { WithdrawFeeCoupon } from './schemas/withdraw-fee-coupon.schema';
import { WithdrawFeeCouponRedemption } from './schemas/withdraw-fee-coupon-redemption.schema';
import {
  GOGOPASS_WITHDRAW_FEE_BENEFIT_KEY,
  GoGoPassBenefitRedemption,
} from './schemas/gogopass-benefit-redemption.schema';
import { Membership } from 'src/admin/membership/schemas/membership.schema';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { WalletAdjustment } from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import { InvolveService } from 'src/involve/involve.service';
import { NotificationService } from 'src/notification/notification.service';
import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import { PointService } from 'src/point/point.service';
import { AnalyticsService } from 'src/analytics/analytics.service';
import {
  FX_LAST_GOOD_MAX_AGE_MS,
  resetFxRatesCacheForTests,
  thaiBanks,
  type FxReadOptions,
} from 'src/utils/helper';
import { configureFxRatePersistence } from 'src/fx/fx-rate-persistence';
import {
  legacyQuestPayoutConfigChecksum,
  legacyRewardManifestHash,
  legacyRewardManifestKey,
} from 'src/tasks/legacy-reward-manifest';
import { legacyRankPayoutKey } from 'src/tasks/legacy-reward-identity';
import { ChainRecordRejectedError } from './withdraw-chain';
import { WITHDRAW_MCB_HALF_INCOMPLETE } from './withdraw-dual-payout';
import {
  REVENUECAT_OPTIONS,
  type RevenueCatOptions,
} from 'src/customer-billing/revenuecat.types';
import { GoGoPassIndexReadinessService } from 'src/customer-billing/gogopass-index-readiness.service';
import { resolveMarketAvailability } from '@gogocash/contracts';
import { MarketAvailabilityService } from 'src/market-availability/market-availability.service';
import { ReauthProofService } from 'src/auth/reauth-proof.service';
import { MongoReauthProofAdapter } from 'src/auth/reauth-proof.mongo.adapter';
import { QuestPrizeConfirmationService } from 'src/quest-provisional-score/quest-prize-confirmation.service';
import {
  RewardKeyRefusal,
  RewardKeyRelease,
} from 'src/admin/rewards/schemas/reward-key.schema';
import { fakeRewardKeyStore } from 'src/test-support/reward-key-store';
import { standInWithdrawReadPort } from './testing/stand-in-withdraw-reads';
import { WithdrawReadPort } from './withdraw-read.port';
import { WITHDRAW_STORE_PORT_PROVIDER } from './withdraw-store.mongo.adapter';

const revenueCatOptions = {
  acceptedEnvironment: 'production',
  apiBaseUrl: 'https://api.revenuecat.com/v1',
  apiKey: 'secret',
  enabled: true,
  entitlementId: 'gogopass',
  pilotUserIds: [],
  productIds: ['gogopass_annual_thb', 'gogopass_monthly_thb'],
  purchaseOpensAt: null,
  restoreBehavior: 'keep_original',
  tierId: '65f0c0ffee1234567890abce',
  webhookAuthorization: 'authorization',
  webhookHmacSecret: 'a'.repeat(64),
} as const;

/**
 * Partial mongoose-model mock shape. Every method the SUT touches is a
 * jest.fn() so a single test can stub the exact return it needs without a
 * real DB (FIRST: fast + repeatable + no open handles).
 */
type ModelMock = Record<string, any>;

const makeModelMock = (): ModelMock => ({
  findOne: jest.fn(),
  findById: jest.fn(),
  findByIdAndUpdate: jest.fn(),
  findByIdAndDelete: jest.fn(),
  findOneAndUpdate: jest.fn(),
  findOneAndDelete: jest.fn(),
  find: jest.fn(),
  create: jest.fn(),
  updateOne: jest.fn(),
  updateMany: jest.fn(),
  countDocuments: jest.fn(),
  deleteOne: jest.fn(),
  aggregate: jest.fn(),
  exec: jest.fn(),
});

const queryResult = <T>(value: T) => {
  const query: Record<string, jest.Mock> = {};
  query.session = jest.fn().mockReturnValue(query);
  query.exec = jest.fn().mockResolvedValue(value);
  query.lean = jest.fn().mockResolvedValue(value);
  return query;
};

type ProofRow = Record<string, unknown>;

/** #4661: evaluates a ReauthProofService.consume filter the way Mongo would, for the fields it uses. */
function proofRowMatches(row: ProofRow, filter: ProofRow): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    const value = row[key];
    if (condition instanceof Types.ObjectId) {
      return value instanceof Types.ObjectId && value.equals(condition);
    }
    if (condition && typeof condition === 'object') {
      const time = value instanceof Date ? value.getTime() : undefined;
      if (time === undefined) return false;
      if ('$gt' in condition) {
        return time > (condition as { $gt: Date }).$gt.getTime();
      }
      if ('$gte' in condition) {
        return time >= (condition as { $gte: Date }).$gte.getTime();
      }
      return false;
    }
    return value === condition;
  });
}

/** #4661: an in-memory `reauth_proofs` store behind the real ReauthProofService. */
function makeReauthProofModel() {
  const rows: ProofRow[] = [];
  return {
    rows,
    create: jest.fn(async (doc: ProofRow) => {
      const row = { ...doc, user_id: new Types.ObjectId(String(doc.user_id)) };
      rows.push(row);
      return row;
    }),
    findOneAndUpdate: jest.fn(
      (filter: ProofRow, update: { $set: ProofRow }, options?: ProofRow) => ({
        exec: async () => {
          const row = rows.find((candidate) =>
            proofRowMatches(candidate, filter),
          );
          if (!row) return null;
          Object.assign(row, update.$set);
          return options?.returnDocument === 'after' ? { ...row } : null;
        },
      }),
    ),
  };
}

interface Mocks {
  service: WithdrawService;
  userModel: ModelMock;
  withdrawModel: ModelMock;
  feeRateModel: ModelMock;
  offerModel: ModelMock;
  conversionModel: ModelMock;
  rewardListModel: ModelMock;
  questModel: ModelMock;
  withdrawMethodModel: ModelMock;
  userMyCashbackModel: ModelMock;
  withdrawFeeCouponModel: ModelMock;
  withdrawFeeCouponRedemptionModel: ModelMock;
  gogopassBenefitRedemptionModel: ModelMock;
  membershipModel: ModelMock;
  walletAdjustmentModel: ModelMock;
  adminActivity: {
    append: jest.Mock;
    appendRequired: jest.Mock;
  };
  involveService: { getConversionAll: jest.Mock };
  pointService: {
    getQuestRankListOfPoint: jest.Mock;
    getQuestAdminLeaderboard: jest.Mock;
  };
  notifications: { dispatch: jest.Mock };
  opsAlerts: { dispatch: jest.Mock };
  analytics: { capture: jest.Mock };
  gogopassIndexReadiness: { assertReady: jest.Mock };
  marketAvailability: { getAvailability: jest.Mock };
  legacyManifestCollection: { findOne: jest.Mock; updateOne: jest.Mock };
  reauthProofModel: ReturnType<typeof makeReauthProofModel>;
  reauthProofs: ReauthProofService;
  prizeConfirmation: { check: jest.Mock };
  connection: { startSession: jest.Mock; db?: unknown };
}

async function buildService(): Promise<Mocks> {
  const userModel = makeModelMock();
  // resolveUserMarket (M0.3) projects {market: 1} on every fee preview and
  // bank-transfer create. Default that exact call to "no market" (legacy
  // account) so market-agnostic tests keep passing; any other findById call
  // keeps the bare-mock default and per-test stubs still override.
  userModel.findById.mockImplementation((_id: unknown, projection?: unknown) =>
    projection &&
    typeof projection === 'object' &&
    'market' in (projection as Record<string, unknown>)
      ? queryResult(null)
      : undefined,
  );
  const withdrawModel = makeModelMock();
  // Dual-payout settlement reads companions via find().session().lean() and
  // stamps the parent snapshot with updateOne. Default to GGC-only so tests
  // that never book a companion stay green.
  withdrawModel.find.mockReturnValue(queryResult([]));
  withdrawModel.updateOne.mockResolvedValue({
    matchedCount: 1,
    modifiedCount: 1,
  });
  withdrawModel.updateMany.mockResolvedValue({
    matchedCount: 0,
    modifiedCount: 0,
  });
  const feeRateModel = makeModelMock();
  // MiniPay intake now resolves the same withdraw fee preview as bank transfer
  // (#2185 Phase 1a). Default a USD-lane scalar so happy-path tests outside the
  // fee-focused describe do not crash on findOne().exec().
  feeRateModel.findOne.mockReturnValue({
    exec: jest.fn().mockResolvedValue({
      fee_withdraw_usd: 1,
      minimum_withdraw_usd: 5,
      fee_withdraw_thb: 20,
      minimum_withdraw_thb: 100,
    }),
  });
  const offerModel = makeModelMock();
  const conversionModel = makeModelMock();
  const rewardListModel = makeModelMock();
  const questModel = makeModelMock();
  /*
    The rank payout now reads every DUE quest rather than one, so it calls
    `find`. Delegating to `findOne` keeps the existing payout tests — which are
    about what happens to one quest's winners, not about selection — reading
    exactly as they did. Selection itself is asserted directly against `find`.
  */
  questModel.find = jest.fn(async (...args: unknown[]) => {
    const one = await questModel.findOne(...(args as []));
    return one ? [one] : [];
  }) as never;
  const legacyManifestCollection = {
    findOne: jest.fn().mockResolvedValue(null),
    updateOne: jest
      .fn()
      .mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
  };
  questModel.db = {
    collection: jest.fn().mockReturnValue(legacyManifestCollection),
  };
  const withdrawMethodModel = makeModelMock();
  // listCheckWithdrawNew reads saved payout methods via find().sort().lean();
  // default to an empty list so tests that don't care get a resolvable chain.
  withdrawMethodModel.find.mockReturnValue({
    sort: jest.fn().mockReturnValue({
      lean: jest.fn().mockResolvedValue([]),
    }),
    // correctPayoutDetails reads the member's saved methods inside its
    // transaction (#3113): none unless a test arranges some.
    session: jest.fn().mockReturnValue({
      exec: jest.fn().mockResolvedValue([]),
    }),
  });
  const userMyCashbackModel = makeModelMock();
  const withdrawFeeCouponModel = makeModelMock();
  const withdrawFeeCouponRedemptionModel = makeModelMock();
  const gogopassBenefitRedemptionModel = makeModelMock();
  const membershipModel = makeModelMock();
  membershipModel.findOne.mockReturnValue(queryResult(null));
  gogopassBenefitRedemptionModel.find.mockReturnValue(queryResult([]));
  gogopassBenefitRedemptionModel.create.mockResolvedValue([]);
  const walletAdjustmentModel = makeModelMock();
  walletAdjustmentModel.find.mockReturnValue({
    lean: jest.fn().mockResolvedValue([]),
  });
  const involveService = { getConversionAll: jest.fn() };
  const pointService = {
    getQuestRankListOfPoint: jest.fn(),
    getQuestAdminLeaderboard: jest.fn(),
  };
  const adminActivity = {
    append: jest.fn().mockResolvedValue(undefined),
    appendRequired: jest.fn().mockResolvedValue(undefined),
  };
  const notifications = {
    dispatch: jest.fn().mockResolvedValue({ status: 'sent' }),
  };
  const opsAlerts = {
    dispatch: jest.fn().mockResolvedValue({ status: 'sent' }),
  };
  const analytics = {
    capture: jest.fn().mockResolvedValue(undefined),
  };
  const gogopassIndexReadiness = {
    assertReady: jest.fn().mockResolvedValue(undefined),
  };
  // #1953: the per-market launch/brake state moved out of the environment into
  // `market_availability`. PH and VN are open here for the same reason the old
  // `LAUNCHED_MARKETS: 'PH,VN'` fixture existed — the non-TH scenarios below
  // (e.g. stamping a PH requester's market on the row) need those markets
  // reachable at all. Launch gating itself is asserted in withdraw-gate.spec.ts.
  const marketAvailability = {
    getAvailability: jest.fn().mockResolvedValue(
      resolveMarketAvailability([
        { market: 'PH', launched: true },
        { market: 'VN', launched: true },
      ]),
    ),
  };
  // Fake mongoose connection: withTransaction just runs the callback (the real
  // concurrency/serialization is proven in the replica-set integration test).
  const connection = {
    startSession: jest.fn().mockResolvedValue({
      withTransaction: async (cb: () => Promise<unknown>) => {
        await cb();
      },
      endSession: jest.fn().mockResolvedValue(undefined),
    }),
  };

  // #4661: the real proof service over an in-memory store, so the manual
  // route's proof checks run as they do in production.
  const rewardKeys = fakeRewardKeyStore();
  const reauthProofModel = makeReauthProofModel();
  const reauthProofs = new ReauthProofService(
    new MongoReauthProofAdapter(reauthProofModel as never),
  );
  const prizeConfirmation = {
    check: jest.fn().mockResolvedValue({ confirmed: true }),
  };

  const moduleRef: TestingModule = await Test.createTestingModule({
    providers: [
      WithdrawService,
      WITHDRAW_STORE_PORT_PROVIDER,
      // #6405 Part 25a: the balance gate reads through the port, over the
      // stand-in models below.
      {
        provide: WithdrawReadPort,
        useValue: standInWithdrawReadPort({
          userModel,
          feeRateModel,
          conversionModel,
          withdrawModel,
          walletAdjustmentModel,
          userMyCashbackModel,
        }),
      },
      { provide: getModelToken(User.name), useValue: userModel },
      { provide: getModelToken(Withdraw.name), useValue: withdrawModel },
      { provide: getModelToken(FeeRate.name), useValue: feeRateModel },
      { provide: getModelToken(Offer.name), useValue: offerModel },
      { provide: getModelToken(Conversion.name), useValue: conversionModel },
      { provide: getModelToken(RewardList.name), useValue: rewardListModel },
      { provide: getModelToken(Quest.name), useValue: questModel },
      {
        provide: getModelToken(WithdrawMethod.name),
        useValue: withdrawMethodModel,
      },
      {
        provide: getModelToken(UserMyCashback.name),
        useValue: userMyCashbackModel,
      },
      {
        provide: getModelToken(WithdrawFeeCoupon.name),
        useValue: withdrawFeeCouponModel,
      },
      {
        provide: getModelToken(WithdrawFeeCouponRedemption.name),
        useValue: withdrawFeeCouponRedemptionModel,
      },
      {
        provide: getModelToken(GoGoPassBenefitRedemption.name),
        useValue: gogopassBenefitRedemptionModel,
      },
      {
        provide: getModelToken(Membership.name),
        useValue: membershipModel,
      },
      {
        provide: getModelToken(WalletAdjustment.name),
        useValue: walletAdjustmentModel,
      },
      // #5484: the reward key store; empty, so no key is released.
      {
        provide: getModelToken(RewardKeyRefusal.name),
        useValue: rewardKeys.refusalModel,
      },
      {
        provide: getModelToken(RewardKeyRelease.name),
        useValue: rewardKeys.releaseModel,
      },
      { provide: InvolveService, useValue: involveService },
      { provide: PointService, useValue: pointService },
      { provide: getConnectionToken(), useValue: connection },
      {
        provide: AdminActivityService,
        useValue: adminActivity,
      },
      { provide: NotificationService, useValue: notifications },
      { provide: OpsAlertService, useValue: opsAlerts },
      { provide: AnalyticsService, useValue: analytics },
      { provide: REVENUECAT_OPTIONS, useValue: revenueCatOptions },
      {
        provide: GoGoPassIndexReadinessService,
        useValue: gogopassIndexReadiness,
      },
      {
        provide: MarketAvailabilityService,
        useValue: marketAvailability,
      },
      { provide: ReauthProofService, useValue: reauthProofs },
      { provide: QuestPrizeConfirmationService, useValue: prizeConfirmation },
    ],
  }).compile();

  return {
    service: moduleRef.get<WithdrawService>(WithdrawService),
    userModel,
    withdrawModel,
    feeRateModel,
    offerModel,
    conversionModel,
    rewardListModel,
    questModel,
    withdrawMethodModel,
    userMyCashbackModel,
    withdrawFeeCouponModel,
    withdrawFeeCouponRedemptionModel,
    gogopassBenefitRedemptionModel,
    membershipModel,
    walletAdjustmentModel,
    adminActivity,
    involveService,
    pointService,
    notifications,
    opsAlerts,
    analytics,
    gogopassIndexReadiness,
    marketAvailability,
    legacyManifestCollection,
    reauthProofModel,
    reauthProofs,
    prizeConfirmation,
    connection,
  };
}

const VALID_USER_ID = new Types.ObjectId().toString();
const VALID_WITHDRAW_ID = new Types.ObjectId().toString();
const VALID_ADDRESS = '0x' + 'a'.repeat(40);
const SIGN_IN_WALLET_ID = 'minipay:' + VALID_ADDRESS;
const VALID_TX_HASH = '0x' + 'b'.repeat(64);
const adminActor = (id: string) => ({ id, label: `${id}@gogocash.co` });
const effectHash = (value: Record<string, unknown>) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');
const manualPaidDto = (
  overrides: Partial<{
    tx_hash: string;
    acknowledged_chain: 'CELO';
    acknowledged_currency: 'USDT' | 'USDC' | 'cUSD';
    acknowledged_amount: number;
    acknowledged_recipient: string;
  }> = {},
) => ({
  tx_hash: VALID_TX_HASH,
  acknowledged_chain: 'CELO' as const,
  acknowledged_currency: 'USDT' as const,
  acknowledged_amount: 50,
  acknowledged_recipient: VALID_ADDRESS,
  ...overrides,
});

describe('WithdrawService', () => {
  let mocks: Mocks;
  const chainEnv = {
    CHAIN_ID_WITHDRAW_POLYGON: '137',
    CONTRACT_WITHDRAW_ADDRESS_POLYGON: `0x${'1'.repeat(40)}`,
    PRIVATE_KEY_WITHDRAW: `0x${'2'.repeat(64)}`,
    RPC_URL_POLYGON: 'https://polygon.invalid',
    CHAIN_ID_WITHDRAW_CELO: '42220',
    CONTRACT_WITHDRAW_ADDRESS_CELO: `0x${'4'.repeat(40)}`,
    RPC_URL_CELO: 'https://celo.invalid',
    MINIPAY_ENABLED: 'true',
  };
  const originalChainEnv = Object.fromEntries(
    Object.keys(chainEnv).map((key) => [key, process.env[key]]),
  );

  beforeAll(() => {
    Object.assign(process.env, chainEnv);
  });

  afterAll(() => {
    for (const [key, value] of Object.entries(originalChainEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  beforeEach(async () => {
    mocks = await buildService();
    // Most unit tests isolate their specific money-path contract. Expired
    // signature reconciliation has dedicated tests and is otherwise stubbed so
    // unrelated fixtures do not need to emulate chain reads.
    jest
      .spyOn(mocks.service, 'reconcileExpiredSignatureReservations')
      .mockResolvedValue(undefined);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('should be defined', () => {
    expect(mocks.service).toBeDefined();
  });

  it('findAll > given a search with regex characters > then it matches them literally and caps the page size', async () => {
    const userId = new Types.ObjectId();
    mocks.userModel.findOne.mockResolvedValue({ _id: userId });
    const chain: Record<string, jest.Mock> = {};
    for (const method of ['skip', 'limit', 'sort']) {
      chain[method] = jest.fn().mockReturnValue(chain);
    }
    chain.lean = jest.fn().mockResolvedValue([]);
    mocks.withdrawModel.find.mockReturnValue(chain);
    mocks.withdrawModel.countDocuments.mockResolvedValue(0);

    await mocks.service.findAll(
      { page: 1, limit: 500, search: 'a.*(' },
      userId.toHexString(),
    );

    const filter = mocks.withdrawModel.find.mock.calls[0][0];
    expect(filter.$or[0].address.$regex).toBe('a\\.\\*\\(');
    expect(chain.limit).toHaveBeenCalledWith(50);
  });

  it('previewWithdrawFee > given unsupported THB precision > then rejects before producing a quote', async () => {
    await expect(
      mocks.service.previewWithdrawFee(
        {
          amount: 88.394,
          currency: 'THB',
          method: 'bank_transfer',
        },
        VALID_USER_ID,
      ),
    ).rejects.toMatchObject({
      response: {
        message: 'THB withdrawal amounts must use at most 2 decimal places.',
      },
      status: 400,
    });
    expect(mocks.feeRateModel.findOne).not.toHaveBeenCalled();
  });

  it('previewWithdrawFee > given an active GoGoPass slot > then quotes the capped waiver without consuming it', async () => {
    mocks.feeRateModel.findOne.mockReturnValue(
      queryResult({
        minimum_withdraw_thb: 100,
        minimum_withdraw_usd: 5,
        fee_withdraw_thb: 30,
        fee_withdraw_usd: 1,
      }),
    );
    jest
      .spyOn(mocks.service, 'checkWithdraw')
      .mockResolvedValue({ netAmount: 1_000, netAmountTHB: 35_000 } as never);
    mocks.membershipModel.findOne.mockReturnValue(
      queryResult({
        _id: new Types.ObjectId(),
        original_purchase_at: new Date('2026-01-15T04:00:00.000Z'),
        start_date: new Date('2026-01-15T04:00:00.000Z'),
        end_date: new Date('2027-01-15T04:00:00.000Z'),
        last_verified_at: new Date(),
        provider_entitlement_id: 'gogopass',
        provider_environment: 'production',
        provider_product_id: 'gogopass_monthly_thb',
        source: 'revenuecat',
        status: 'active',
        tier_id: revenueCatOptions.tierId,
      }),
    );
    mocks.gogopassBenefitRedemptionModel.find.mockReturnValue(queryResult([]));

    await expect(
      mocks.service.previewWithdrawFee(
        { amount: 500, currency: 'THB', method: 'bank_transfer' },
        VALID_USER_ID,
      ),
    ).resolves.toEqual(
      expect.objectContaining({
        base_fee: 30,
        discount: 20,
        final_fee: 10,
        you_will_receive: 490,
        gogopass_waiver: expect.objectContaining({
          discount: 20,
          remainingAfterClaim: 1,
          slot: 1,
        }),
      }),
    );
    expect(mocks.membershipModel.findOne).toHaveBeenCalledWith(
      expect.objectContaining({
        last_verified_at: { $gte: expect.any(Date) },
        provider_entitlement_id: 'gogopass',
        provider_environment: 'production',
        provider_product_id: {
          $in: ['gogopass_annual_thb', 'gogopass_monthly_thb'],
        },
        tier_id: revenueCatOptions.tierId,
      }),
    );
    expect(mocks.gogopassBenefitRedemptionModel.create).not.toHaveBeenCalled();
  });

  it('previewWithdrawFee > given a resubscribed RevenueCat member > then anchors the benefit month to the original paid purchase', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-08-10T12:00:00.000Z'));
    mocks.feeRateModel.findOne.mockReturnValue(
      queryResult({
        minimum_withdraw_thb: 100,
        minimum_withdraw_usd: 5,
        fee_withdraw_thb: 30,
        fee_withdraw_usd: 1,
      }),
    );
    jest
      .spyOn(mocks.service, 'checkWithdraw')
      .mockResolvedValue({ netAmount: 1_000, netAmountTHB: 35_000 } as never);
    mocks.membershipModel.findOne.mockReturnValue(
      queryResult({
        _id: new Types.ObjectId(),
        original_purchase_at: new Date('2026-01-15T04:00:00.000Z'),
        start_date: new Date('2026-08-01T04:00:00.000Z'),
        end_date: new Date('2026-09-01T04:00:00.000Z'),
        last_verified_at: new Date('2026-08-10T12:00:00.000Z'),
        provider_entitlement_id: 'gogopass',
        provider_environment: 'production',
        provider_product_id: 'gogopass_monthly_thb',
        source: 'revenuecat',
        status: 'active',
        tier_id: revenueCatOptions.tierId,
      }),
    );
    mocks.gogopassBenefitRedemptionModel.find.mockReturnValue(queryResult([]));

    await expect(
      mocks.service.previewWithdrawFee(
        { amount: 500, currency: 'THB', method: 'bank_transfer' },
        VALID_USER_ID,
      ),
    ).resolves.toMatchObject({
      gogopass_waiver: {
        discount: 20,
        periodEnd: '2026-08-15T04:00:00.000Z',
        periodStart: '2026-07-15T04:00:00.000Z',
        remainingAfterClaim: 1,
        slot: 1,
      },
    });
    expect(mocks.gogopassBenefitRedemptionModel.find).toHaveBeenCalledWith(
      expect.objectContaining({
        period_start: new Date('2026-07-15T04:00:00.000Z'),
      }),
    );
  });

  it('previewWithdrawFee > given a malformed RevenueCat original purchase anchor > then fails closed without counting a waiver slot', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-08-10T12:00:00.000Z'));
    mocks.feeRateModel.findOne.mockReturnValue(
      queryResult({
        minimum_withdraw_thb: 100,
        minimum_withdraw_usd: 5,
        fee_withdraw_thb: 30,
        fee_withdraw_usd: 1,
      }),
    );
    jest
      .spyOn(mocks.service, 'checkWithdraw')
      .mockResolvedValue({ netAmount: 1_000, netAmountTHB: 35_000 } as never);
    mocks.membershipModel.findOne.mockReturnValue(
      queryResult({
        _id: new Types.ObjectId(),
        original_purchase_at: new Date(Number.NaN),
        start_date: new Date('2026-08-01T04:00:00.000Z'),
        end_date: new Date('2026-09-01T04:00:00.000Z'),
        last_verified_at: new Date('2026-08-10T12:00:00.000Z'),
        provider_entitlement_id: 'gogopass',
        provider_environment: 'production',
        provider_product_id: 'gogopass_monthly_thb',
        source: 'revenuecat',
        status: 'active',
        tier_id: revenueCatOptions.tierId,
      }),
    );

    await expect(
      mocks.service.previewWithdrawFee(
        { amount: 500, currency: 'THB', method: 'bank_transfer' },
        VALID_USER_ID,
      ),
    ).resolves.toMatchObject({
      base_fee: 30,
      discount: 0,
      final_fee: 30,
      you_will_receive: 470,
    });
    expect(mocks.gogopassBenefitRedemptionModel.find).not.toHaveBeenCalled();
  });

  it('previewWithdrawFee > given no GoGoPass projection > then legacy quoting does not require GoGoPass indexes', async () => {
    (
      mocks.service as unknown as {
        revenueCatOptions: RevenueCatOptions;
      }
    ).revenueCatOptions = {
      ...revenueCatOptions,
      enabled: false,
      productIds: [...revenueCatOptions.productIds],
    };
    mocks.feeRateModel.findOne.mockReturnValue(
      queryResult({
        minimum_withdraw_thb: 100,
        minimum_withdraw_usd: 5,
        fee_withdraw_thb: 30,
        fee_withdraw_usd: 1,
      }),
    );
    jest
      .spyOn(mocks.service, 'checkWithdraw')
      .mockResolvedValue({ netAmount: 1_000, netAmountTHB: 35_000 } as never);

    await expect(
      mocks.service.previewWithdrawFee(
        { amount: 500, currency: 'THB', method: 'bank_transfer' },
        VALID_USER_ID,
      ),
    ).resolves.toMatchObject({ discount: 0, final_fee: 30 });
    expect(mocks.gogopassIndexReadiness.assertReady).not.toHaveBeenCalled();
  });

  it('previewWithdrawFee > given a 33.334% coupon on a 30 THB fee > then the quote charges the fee cut, 19.99 (#3106 owner call 1)', async () => {
    mocks.feeRateModel.findOne.mockReturnValue(
      queryResult({
        minimum_withdraw_thb: 100,
        minimum_withdraw_usd: 5,
        fee_withdraw_thb: 30,
        fee_withdraw_usd: 1,
      }),
    );
    jest
      .spyOn(mocks.service, 'checkWithdraw')
      .mockResolvedValue({ netAmount: 1_000, netAmountTHB: 35_000 } as never);
    mocks.withdrawFeeCouponModel.findOne.mockReturnValue(
      queryResult({
        _id: new Types.ObjectId(),
        applies_to: ['bank_transfer'],
        code: 'CUT33334',
        currency: 'THB',
        disabled: false,
        discount_mode: 'percent',
        discount_value: 33.334,
        end_at: new Date(Date.now() + 86_400_000),
        name: 'Cut test',
        quantity_used: 0,
        start_at: new Date(Date.now() - 86_400_000),
        unlimited_quantity: true,
        usage_per_user: 5,
      }),
    );
    mocks.withdrawFeeCouponRedemptionModel.countDocuments.mockReturnValue(
      queryResult(0),
    );

    await expect(
      mocks.service.previewWithdrawFee(
        {
          amount: 500,
          currency: 'THB',
          method: 'bank_transfer',
          coupon_code: 'cut33334',
        },
        VALID_USER_ID,
      ),
    ).resolves.toMatchObject({
      base_fee: 30,
      discount: 10.01,
      final_fee: 19.99,
      you_will_receive: 480.01,
    });
  });

  describe('lookupWithdrawFeeCoupon', () => {
    const couponId = new Types.ObjectId();
    const now = Date.now();
    const couponDoc = {
      _id: couponId,
      applies_to: ['bank_transfer'],
      code: 'FREEWD12',
      currency: 'THB',
      disabled: false,
      discount_mode: 'waive' as const,
      discount_value: 0,
      end_at: new Date(now + 86400000),
      name: '12 free withdrawals',
      quantity_used: 0,
      start_at: new Date(now - 86400000),
      unlimited_quantity: true,
      usage_per_user: 12,
    };

    it('lookupWithdrawFeeCoupon > given a 12-use waiver with 1 redemption > then remaining_uses is 11 and quantity is not incremented', async () => {
      mocks.withdrawFeeCouponModel.findOne.mockReturnValue(
        queryResult(couponDoc),
      );
      mocks.withdrawFeeCouponRedemptionModel.countDocuments.mockReturnValue(
        queryResult(1),
      );

      await expect(
        mocks.service.lookupWithdrawFeeCoupon('freewd12', VALID_USER_ID),
      ).resolves.toMatchObject({
        code: 'FREEWD12',
        discount_mode: 'waive',
        name: '12 free withdrawals',
        remaining_uses: 11,
        usage_per_user: 12,
      });
      expect(mocks.withdrawFeeCouponModel.updateOne).not.toHaveBeenCalled();
      expect(
        mocks.withdrawFeeCouponModel.findOneAndUpdate,
      ).not.toHaveBeenCalled();
      expect(
        mocks.withdrawFeeCouponRedemptionModel.create,
      ).not.toHaveBeenCalled();
    });

    it('lookupWithdrawFeeCoupon > given a missing code > then rejects without counting redemptions', async () => {
      mocks.withdrawFeeCouponModel.findOne.mockReturnValue(queryResult(null));

      await expect(
        mocks.service.lookupWithdrawFeeCoupon('NOPE', VALID_USER_ID),
      ).rejects.toMatchObject({
        response: { message: 'Coupon code not found.' },
        status: 400,
      });
      expect(
        mocks.withdrawFeeCouponRedemptionModel.countDocuments,
      ).not.toHaveBeenCalled();
    });

    it('lookupWithdrawFeeCoupon > given the user has used every allowance > then rejects with user limit', async () => {
      mocks.withdrawFeeCouponModel.findOne.mockReturnValue(
        queryResult({ ...couponDoc, usage_per_user: 1 }),
      );
      mocks.withdrawFeeCouponRedemptionModel.countDocuments.mockReturnValue(
        queryResult(1),
      );

      await expect(
        mocks.service.lookupWithdrawFeeCoupon('FREEWD12', VALID_USER_ID),
      ).rejects.toMatchObject({
        response: { message: 'You have already used this coupon.' },
        status: 400,
      });
    });
  });

  describe('withdrawals kill-switch (WITHDRAWALS_ENABLED)', () => {
    const originalFlag = process.env.WITHDRAWALS_ENABLED;
    const originalRequestsFlag = process.env.WITHDRAWAL_REQUESTS_ENABLED;
    const originalSettlementsFlag = process.env.WITHDRAWAL_SETTLEMENTS_ENABLED;

    afterEach(() => {
      if (originalFlag === undefined) delete process.env.WITHDRAWALS_ENABLED;
      else process.env.WITHDRAWALS_ENABLED = originalFlag;
      if (originalRequestsFlag === undefined)
        delete process.env.WITHDRAWAL_REQUESTS_ENABLED;
      else process.env.WITHDRAWAL_REQUESTS_ENABLED = originalRequestsFlag;
      if (originalSettlementsFlag === undefined)
        delete process.env.WITHDRAWAL_SETTLEMENTS_ENABLED;
      else process.env.WITHDRAWAL_SETTLEMENTS_ENABLED = originalSettlementsFlag;
    });

    const signDto = () => ({
      userid: VALID_USER_ID,
      userAddress: VALID_ADDRESS,
      totalCashbackAmount: '12.500000',
      conversionIdHashes: ['9', '7'],
      expireAt: String(Math.floor(Date.now() / 1000) + 300),
      chain: 137,
    });

    it('getSign > given WITHDRAWALS_ENABLED=false > then 503s before any user or ledger work', async () => {
      process.env.WITHDRAWALS_ENABLED = 'false';

      await expect(
        mocks.service.getSign(signDto(), VALID_USER_ID),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);

      expect(mocks.userModel.findById).not.toHaveBeenCalled();
      expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
    });

    it('createRecordOnChain > given WITHDRAWALS_ENABLED=false > then 503s before touching the chain', async () => {
      process.env.WITHDRAWALS_ENABLED = 'false';

      await expect(
        mocks.service.createRecordOnChain(VALID_USER_ID, 137, [9, 7]),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
    });

    it('createManualWithdrawRequest > given WITHDRAWALS_ENABLED=false > then 503s before any user or insert work', async () => {
      // MiniPay manual payouts must share the same emergency brake as on-chain
      // withdraw — otherwise WITHDRAWALS_ENABLED=false leaves a money path open.
      process.env.WITHDRAWALS_ENABLED = 'false';

      await expect(
        mocks.service.createManualWithdrawRequest(
          { address: VALID_ADDRESS, currency: 'USDT', amount: 50 },
          VALID_USER_ID,
          'manual-idem-kill-switch',
        ),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);

      expect(mocks.userModel.findOne).not.toHaveBeenCalled();
      expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
    });

    it('createBankTransfer > given request intake is paused > then 503s before any user or ledger work', async () => {
      process.env.WITHDRAWAL_REQUESTS_ENABLED = 'false';

      await expect(
        mocks.service.createBankTransfer({} as never, VALID_USER_ID),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);

      expect(mocks.userModel.findOne).not.toHaveBeenCalled();
      expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
    });

    it('createManualWithdrawRequest > given request intake is paused > then 503s before MiniPay or ledger work', async () => {
      process.env.WITHDRAWAL_REQUESTS_ENABLED = 'false';

      await expect(
        mocks.service.createManualWithdrawRequest(
          { address: VALID_ADDRESS, currency: 'USDT', amount: 50 },
          VALID_USER_ID,
          'manual-idem-request-switch',
        ),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);

      expect(mocks.userModel.findOne).not.toHaveBeenCalled();
      expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
    });

    it('getSign and createRecordOnChain > given settlement is paused > then 503 before chain work', async () => {
      process.env.WITHDRAWAL_SETTLEMENTS_ENABLED = 'false';

      await expect(
        mocks.service.getSign(signDto(), VALID_USER_ID),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
      await expect(
        mocks.service.createRecordOnChain(VALID_USER_ID, 137, [9, 7]),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);

      expect(mocks.userModel.findById).not.toHaveBeenCalled();
      expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
    });

    it('legacy on-chain create > given request or settlement is paused > then 503 before reservation or broadcast', async () => {
      process.env.WITHDRAWAL_REQUESTS_ENABLED = 'false';
      await expect(
        mocks.service.create({} as never, VALID_USER_ID),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);

      delete process.env.WITHDRAWAL_REQUESTS_ENABLED;
      process.env.WITHDRAWAL_SETTLEMENTS_ENABLED = 'false';
      await expect(
        mocks.service.create({} as never, VALID_USER_ID),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);

      expect(mocks.userModel.findOne).not.toHaveBeenCalled();
      expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
    });

    it('admin approval paths > given settlement is paused > then 503 before withdrawal lookup or mutation', async () => {
      process.env.WITHDRAWAL_SETTLEMENTS_ENABLED = 'false';

      await expect(
        mocks.service.approveWithdrawRequest(new Types.ObjectId().toString(), {
          id: 'admin-1',
          label: 'Admin One',
        }),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
      await expect(
        mocks.service.markWithdrawPaid(
          new Types.ObjectId().toString(),
          {
            acknowledged_amount: 50,
            acknowledged_chain: 'CELO',
            acknowledged_currency: 'USDT',
            acknowledged_recipient: VALID_ADDRESS,
            tx_hash: `0x${'1'.repeat(64)}`,
          },
          { id: 'admin-1', label: 'Admin One' },
        ),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);

      expect(mocks.withdrawModel.findById).not.toHaveBeenCalled();
      expect(mocks.withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('getSign > given the flag is unset > then proceeds past the gate (default enabled)', async () => {
      delete process.env.WITHDRAWALS_ENABLED;

      // Mismatched caller identity: reaching ForbiddenException proves the
      // request travelled PAST the kill-switch into the real authorization
      // boundary rather than being 503'd.
      await expect(
        mocks.service.getSign(
          { ...signDto(), userid: new Types.ObjectId().toString() },
          VALID_USER_ID,
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  describe('getSign authorization boundary', () => {
    const signingEnv = {
      CHAIN_ID_WITHDRAW_POLYGON: '137',
      CONTRACT_WITHDRAW_ADDRESS_POLYGON: `0x${'1'.repeat(40)}`,
      PRIVATE_KEY_WITHDRAW: `0x${'2'.repeat(64)}`,
      RPC_URL_POLYGON: 'https://polygon.invalid',
    };
    const previousEnv: Record<string, string | undefined> = {};

    beforeEach(() => {
      for (const [key, value] of Object.entries(signingEnv)) {
        previousEnv[key] = process.env[key];
        process.env[key] = value;
      }
      mocks.userModel.findOneAndUpdate.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
        address: VALID_ADDRESS,
      });
      mocks.withdrawModel.findOne.mockReturnValue(queryResult(null));
      mocks.withdrawModel.find.mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue([]),
        }),
      });
      mocks.withdrawModel.create.mockImplementation(
        async ([record]: [Record<string, unknown>]) => [
          { ...record, _id: new Types.ObjectId() },
        ],
      );
    });

    afterEach(() => {
      jest.useRealTimers();
      for (const [key, value] of Object.entries(previousEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });

    const signDto = () => ({
      userid: VALID_USER_ID,
      userAddress: VALID_ADDRESS,
      totalCashbackAmount: '12.500000',
      conversionIdHashes: ['9', '7'],
      expireAt: String(Math.floor(Date.now() / 1000) + 300),
      chain: 137,
    });

    it('rejects a caller asking the service to sign for another user', async () => {
      await expect(
        mocks.service.getSign(
          { ...signDto(), userid: new Types.ObjectId().toString() },
          VALID_USER_ID,
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);

      expect(mocks.userModel.findById).not.toHaveBeenCalled();
    });

    it('rejects an address that is not linked to the authenticated account', async () => {
      mocks.userModel.findById.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
        address: `0x${'3'.repeat(40)}`,
      });

      await expect(
        mocks.service.getSign(signDto(), VALID_USER_ID),
      ).rejects.toBeInstanceOf(ForbiddenException);

      expect(mocks.conversionModel.find).not.toHaveBeenCalled();
    });

    describe('the payout wallet is the MiniPay sign-in wallet (#4655)', () => {
      const OTHER_WALLET = `0x${'b'.repeat(40)}`;
      const entitled = () => {
        jest.spyOn(mocks.service, 'checkWithdraw').mockResolvedValue({
          netAmount: '12.50',
          data: [{ conversion_id: 7 }, { conversion_id: 9 }],
        } as never);
        jest
          .spyOn(mocks.service, 'getConversionIdsWithdrawedByUserId')
          .mockResolvedValue([]);
      };
      const member = (fields: Record<string, unknown>) => {
        mocks.userModel.findById.mockResolvedValue({
          _id: new Types.ObjectId(VALID_USER_ID),
          wallet_frozen: false,
          ...fields,
        });
        mocks.userModel.findOneAndUpdate.mockResolvedValue({
          _id: new Types.ObjectId(VALID_USER_ID),
          ...fields,
        });
      };

      it('getSign > given an address the session wrote on a Firebase account > then it refuses and reserves or signs nothing', async () => {
        // The redirect on main: PUT /user/profile (or a POST /auth/log-in
        // body) stored this wallet, and getSign signed a payout to it.
        member({ id_firebase: 'firebase-uid-1', address: OTHER_WALLET });
        entitled();

        await expect(
          mocks.service.getSign(
            { ...signDto(), userAddress: OTHER_WALLET },
            VALID_USER_ID,
          ),
        ).rejects.toBeInstanceOf(ForbiddenException);
        expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
      });

      it('getSign > given a MiniPay sign-up whose stored address now names another wallet > then it refuses', async () => {
        member({ id_firebase: SIGN_IN_WALLET_ID, address: OTHER_WALLET });
        entitled();

        await expect(
          mocks.service.getSign(
            { ...signDto(), userAddress: OTHER_WALLET },
            VALID_USER_ID,
          ),
        ).rejects.toBeInstanceOf(ForbiddenException);
        expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
      });

      it('getSign > given a wallet linked from Profile on a Firebase account > then it refuses (only the sign-in wallet is paid)', async () => {
        member({ id_firebase: 'firebase-uid-1', address: VALID_ADDRESS });
        entitled();

        await expect(
          mocks.service.getSign(signDto(), VALID_USER_ID),
        ).rejects.toBeInstanceOf(ForbiddenException);
        expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
      });

      it('PIN: getSign > given the MiniPay sign-in wallet stored in checksum case > then it signs for that wallet', async () => {
        const checksummed = ethers.getAddress(VALID_ADDRESS);
        member({ id_firebase: SIGN_IN_WALLET_ID, address: checksummed });
        entitled();

        await expect(
          mocks.service.getSign(
            { ...signDto(), userAddress: checksummed },
            VALID_USER_ID,
          ),
        ).resolves.toMatch(/^0x[0-9a-f]+$/i);
        expect(mocks.withdrawModel.create).toHaveBeenCalledWith(
          [expect.objectContaining({ address: checksummed })],
          expect.anything(),
        );
      });

      it('PIN: getSign > given a MiniPay sign-up asking for its sign-in wallet while the stored address names another > then it refuses', async () => {
        member({ id_firebase: SIGN_IN_WALLET_ID, address: OTHER_WALLET });
        entitled();

        await expect(
          mocks.service.getSign(signDto(), VALID_USER_ID),
        ).rejects.toBeInstanceOf(ForbiddenException);
      });

      it('PIN: getSign > given the sign-in wallet that a sign-in or erasure clears before the lock > then it answers 409 and reserves nothing', async () => {
        member({ id_firebase: SIGN_IN_WALLET_ID, address: VALID_ADDRESS });
        // The locked read sees the write that landed in between: a Firebase
        // sign-in or an erasure blanks `address` in the same update that moves
        // `id_firebase` off the sign-in wallet.
        mocks.userModel.findOneAndUpdate.mockResolvedValue({
          _id: new Types.ObjectId(VALID_USER_ID),
          id_firebase: 'firebase-uid-1',
          address: '',
        });
        entitled();

        await expect(
          mocks.service.getSign(signDto(), VALID_USER_ID),
        ).rejects.toBeInstanceOf(ConflictException);
        expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
      });

      it('PIN: getSign > given the sign-in wallet but a request for another wallet > then it refuses and reserves nothing', async () => {
        member({ id_firebase: SIGN_IN_WALLET_ID, address: VALID_ADDRESS });
        entitled();

        await expect(
          mocks.service.getSign(
            { ...signDto(), userAddress: `0x${'3'.repeat(40)}` },
            VALID_USER_ID,
          ),
        ).rejects.toBeInstanceOf(ForbiddenException);
        expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
      });
    });

    it('signs only the server-derived amount and conversion set', async () => {
      mocks.userModel.findById.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
        address: VALID_ADDRESS,
        id_firebase: SIGN_IN_WALLET_ID,
        wallet_frozen: false,
      });
      const entitlement = jest
        .spyOn(mocks.service, 'checkWithdraw')
        .mockResolvedValue({
          netAmount: '12.50',
          data: [{ conversion_id: 7 }, { conversion_id: 9 }],
        } as never);
      jest
        .spyOn(mocks.service, 'getConversionIdsWithdrawedByUserId')
        .mockResolvedValue([]);
      mocks.withdrawModel.find.mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue([]),
        }),
      });

      const signature = await mocks.service.getSign(signDto(), VALID_USER_ID);

      expect(signature).toMatch(/^0x[0-9a-f]+$/i);
      // #6458 Part 3: the member's entitlement is read before the lock, which
      // reads its exchange rates, and inside the lock on only those rates.
      expect(entitlement).toHaveBeenCalledTimes(2);
      expect(entitlement).toHaveBeenNthCalledWith(
        1,
        VALID_USER_ID,
        expect.anything(),
        { warmInto: expect.anything() },
      );
      expect(entitlement).toHaveBeenNthCalledWith(
        2,
        VALID_USER_ID,
        expect.anything(),
        { cacheOnly: expect.anything() },
      );
    });

    // #6458 Part 3 (re-review M13): a failed warm-up stops waiting for its
    // other reads. One that records after the lock opened must not reach the
    // tables the lock reads, which are sealed when the warm-up returns.
    it('warmWithdrawRates > a read that records after a failed warm-up does not reach the lock', async () => {
      let recordLate = () => {};
      jest.spyOn(mocks.service, 'checkWithdraw').mockImplementation((async (
        _id: string,
        _access: unknown,
        fx: FxReadOptions,
      ) => {
        recordLate = () =>
          fx.warmInto?.tables.set('THB', {
            rates: { USD: 0.028 },
            fetchedAt: Date.now(),
            mode: 'fresh',
          });
        throw new ServiceUnavailableException(
          'Currency conversion temporarily unavailable (USD)',
        );
      }) as never);
      const warm = mocks.service as unknown as {
        warmWithdrawRates(userId: string): Promise<FxReadOptions>;
      };

      const lockedFx = await warm.warmWithdrawRates(VALID_USER_ID);
      recordLate();

      expect(lockedFx.cacheOnly?.tables.has('THB')).toBe(false);
    });

    // The per-market launch and brake state governs this USD/stablecoin lane
    // like every other intake: create(), createManualWithdrawRequest and
    // createBankTransfer all refuse a closed or braked market, and getSign
    // reserved and signed for one anyway.
    describe('per-market launch and brake', () => {
      const signableVnMember = () => {
        mocks.userModel.findById.mockResolvedValue({
          _id: new Types.ObjectId(VALID_USER_ID),
          address: VALID_ADDRESS,
          id_firebase: SIGN_IN_WALLET_ID,
          wallet_frozen: false,
          market: 'VN',
        });
        const entitlement = jest
          .spyOn(mocks.service, 'checkWithdraw')
          .mockResolvedValue({
            netAmount: '12.50',
            data: [{ conversion_id: 7 }, { conversion_id: 9 }],
          } as never);
        jest
          .spyOn(mocks.service, 'getConversionIdsWithdrawedByUserId')
          .mockResolvedValue([]);
        return entitlement;
      };

      it.each([
        ['not launched', { market: 'VN', launched: false }],
        [
          'braked',
          { market: 'VN', launched: true, withdrawals_enabled: false },
        ],
      ])(
        'getSign > given the member market is %s > then nothing is reserved or signed',
        async (_state, row) => {
          const entitlement = signableVnMember();
          mocks.marketAvailability.getAvailability.mockResolvedValue(
            resolveMarketAvailability([row]),
          );

          await expect(
            mocks.service.getSign(signDto(), VALID_USER_ID),
          ).rejects.toBeInstanceOf(ServiceUnavailableException);

          expect(entitlement).not.toHaveBeenCalled();
          expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
        },
      );

      it('getSign > given the market_availability read fails > then nothing is reserved or signed', async () => {
        const entitlement = signableVnMember();
        mocks.marketAvailability.getAvailability.mockRejectedValue(
          new Error('market_availability read failed'),
        );

        await expect(
          mocks.service.getSign(signDto(), VALID_USER_ID),
        ).rejects.toThrow('market_availability read failed');

        expect(entitlement).not.toHaveBeenCalled();
        expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
      });

      it('getSign > given WITHDRAWAL_REQUESTS_ENABLED=false in an open market > then it still signs', async () => {
        // The runbook puts signature issuance under the settlement switch, not
        // the request switch, so only the market's own state is added here.
        const previous = process.env.WITHDRAWAL_REQUESTS_ENABLED;
        process.env.WITHDRAWAL_REQUESTS_ENABLED = 'false';
        try {
          signableVnMember();

          await expect(
            mocks.service.getSign(signDto(), VALID_USER_ID),
          ).resolves.toMatch(/^0x[0-9a-f]+$/i);
        } finally {
          if (previous === undefined) {
            delete process.env.WITHDRAWAL_REQUESTS_ENABLED;
          } else {
            process.env.WITHDRAWAL_REQUESTS_ENABLED = previous;
          }
        }
      });
    });

    it('rejects stale caller amount or conversion claims instead of signing them', async () => {
      mocks.userModel.findById.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
        address: VALID_ADDRESS,
        id_firebase: SIGN_IN_WALLET_ID,
        wallet_frozen: false,
      });
      jest.spyOn(mocks.service, 'checkWithdraw').mockResolvedValue({
        netAmount: '12.50',
        data: [{ conversion_id: 7 }, { conversion_id: 9 }],
      } as never);
      jest
        .spyOn(mocks.service, 'getConversionIdsWithdrawedByUserId')
        .mockResolvedValue([]);
      mocks.withdrawModel.find.mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue([]),
        }),
      });

      await expect(
        mocks.service.getSign(
          { ...signDto(), totalCashbackAmount: '99' },
          VALID_USER_ID,
        ),
      ).rejects.toMatchObject({ status: 409 });
      await expect(
        mocks.service.getSign(
          { ...signDto(), conversionIdHashes: ['7', '10'] },
          VALID_USER_ID,
        ),
      ).rejects.toMatchObject({ status: 409 });
    });

    it('uses the post-reservation, post-adjustment ledger amount rather than legacy conversion total', async () => {
      mocks.userModel.findById.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
        address: VALID_ADDRESS,
        id_firebase: SIGN_IN_WALLET_ID,
        wallet_frozen: false,
      });
      const authoritativeLedger = jest
        .spyOn(mocks.service, 'checkWithdraw')
        .mockResolvedValue({
          // Represents 100 earned minus a 60 bank reservation and a 15 admin
          // debit. Signature issuance must expose only the remaining 25.
          netAmount: 25,
          data: [{ conversion_id: 7 }, { conversion_id: 9 }],
        } as never);
      const legacyLedger = jest.spyOn(mocks.service, 'checkWithdraw2');
      jest
        .spyOn(mocks.service, 'getConversionIdsWithdrawedByUserId')
        .mockResolvedValue([]);
      mocks.withdrawModel.find.mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue([]),
        }),
      });

      await expect(
        mocks.service.getSign(
          { ...signDto(), totalCashbackAmount: '100' },
          VALID_USER_ID,
        ),
      ).rejects.toMatchObject({ status: 409 });

      await expect(
        mocks.service.getSign(
          { ...signDto(), totalCashbackAmount: '25' },
          VALID_USER_ID,
        ),
      ).resolves.toMatch(/^0x[0-9a-f]+$/i);
      expect(authoritativeLedger).toHaveBeenCalled();
      expect(legacyLedger).not.toHaveBeenCalled();
    });

    it('atomically reserves the signed amount and conversions before returning a spendable signature', async () => {
      mocks.userModel.findById.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
        address: VALID_ADDRESS,
        id_firebase: SIGN_IN_WALLET_ID,
        wallet_frozen: false,
      });
      mocks.userModel.findOneAndUpdate.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
        address: VALID_ADDRESS,
      });
      jest.spyOn(mocks.service, 'checkWithdraw').mockResolvedValue({
        netAmount: '12.50',
        data: [{ conversion_id: 7 }, { conversion_id: 9 }],
      } as never);
      jest
        .spyOn(mocks.service, 'getConversionIdsWithdrawedByUserId')
        .mockResolvedValue([]);
      mocks.withdrawModel.findOne.mockReturnValue(queryResult(null));
      mocks.withdrawModel.find.mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue([]),
        }),
      });
      mocks.withdrawModel.create.mockImplementation(
        async ([record]: [Record<string, unknown>]) => [
          { ...record, _id: new Types.ObjectId() },
        ],
      );

      await expect(
        mocks.service.getSign(signDto(), VALID_USER_ID),
      ).resolves.toMatch(/^0x[0-9a-f]+$/i);

      expect(mocks.userModel.findOneAndUpdate).toHaveBeenCalledWith(
        {
          _id: new Types.ObjectId(VALID_USER_ID),
          wallet_frozen: { $ne: true },
          merged_into_user_id: null,
        },
        { $inc: { withdraw_lock_seq: 1 } },
        { session: expect.anything() },
      );
      expect(mocks.withdrawModel.create).toHaveBeenCalledWith(
        [
          expect.objectContaining({
            amount_net: 12.5,
            amount_total: 12.5,
            authorization_expires_at: expect.any(Date),
            chain: '137',
            conversion_id: [7, 9],
            currency: 'USD',
            method: 'on_chain_signature',
            status: 'pending',
          }),
        ],
        { session: expect.anything() },
      );
    });

    it('returns the byte-identical stored signature when an exact lost-response retry has under 30 seconds remaining', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-07-18T12:00:00.000Z'));
      mocks.userModel.findById.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
        address: VALID_ADDRESS,
        id_firebase: SIGN_IN_WALLET_ID,
        wallet_frozen: false,
      });
      const storedSignature = `0x${'3'.repeat(130)}`;
      const dto = signDto();
      jest.advanceTimersByTime(275_000);
      const amount = ethers.parseUnits(dto.totalCashbackAmount, 6);
      const requestHash = effectHash({
        address: VALID_ADDRESS.toLowerCase(),
        amount: amount.toString(),
        chain: 137,
        conversion_ids: ['7', '9'],
        expire_at: dto.expireAt,
      });
      mocks.withdrawModel.findOne.mockReturnValue(
        queryResult({
          _id: new Types.ObjectId(),
          authorization_expires_at: new Date(Number(dto.expireAt) * 1000),
          authorization_signature: storedSignature,
          authorization_slot_active: true,
          authorization_state: 'issued',
          idempotency_effect_hash: requestHash,
          method: 'on_chain_signature',
          status: 'pending',
        }),
      );
      const ledger = jest.spyOn(mocks.service, 'checkWithdraw');

      await expect(mocks.service.getSign(dto, VALID_USER_ID)).resolves.toBe(
        storedSignature,
      );
      expect(ledger).not.toHaveBeenCalled();
      expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
    });

    it('rejects an exact lost-response retry after the stored authorization actually expired', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-07-18T12:00:00.000Z'));
      mocks.userModel.findById.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
        address: VALID_ADDRESS,
        id_firebase: SIGN_IN_WALLET_ID,
        wallet_frozen: false,
      });
      const dto = { ...signDto(), expireAt: String(1_784_376_060) };
      const amount = ethers.parseUnits(dto.totalCashbackAmount, 6);
      const requestHash = effectHash({
        address: VALID_ADDRESS.toLowerCase(),
        amount: amount.toString(),
        chain: 137,
        conversion_ids: ['7', '9'],
        expire_at: dto.expireAt,
      });
      mocks.withdrawModel.findOne.mockReturnValue(
        queryResult({
          _id: new Types.ObjectId(),
          authorization_expires_at: new Date(Number(dto.expireAt) * 1000),
          authorization_signature: `0x${'3'.repeat(130)}`,
          authorization_slot_active: true,
          authorization_state: 'issued',
          idempotency_effect_hash: requestHash,
          method: 'on_chain_signature',
          status: 'pending',
        }),
      );
      const ledger = jest.spyOn(mocks.service, 'checkWithdraw');
      jest.advanceTimersByTime(61_000);

      await expect(
        mocks.service.getSign(dto, VALID_USER_ID),
      ).rejects.toMatchObject({ status: 409 });

      expect(mocks.withdrawModel.findOne).toHaveBeenCalledWith({
        idempotency_key: `signature:${requestHash}`,
        user_id: new Types.ObjectId(VALID_USER_ID),
      });
      expect(ledger).not.toHaveBeenCalled();
      expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
    });
  });

  describe('expired signature reconciliation', () => {
    it('keeps an unconfirmed expired authorization reserved instead of treating absence as proof of non-use', async () => {
      jest
        .mocked(mocks.service.reconcileExpiredSignatureReservations)
        .mockRestore();
      const expired = {
        _id: new Types.ObjectId(),
        authorization_expires_at: new Date(Date.now() - 30 * 60_000),
        authorization_slot_active: true,
        authorization_state: 'issued',
        chain: '137',
        conversion_id: [1],
        method: 'on_chain_signature',
        status: 'pending',
      };
      mocks.withdrawModel.find.mockReturnValue({
        lean: jest.fn().mockResolvedValue([expired]),
      });
      mocks.userModel.findOneAndUpdate.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
      });
      jest
        .spyOn(mocks.service, 'getConversionIdsWithdrawedByUserId')
        .mockResolvedValue([]);
      mocks.withdrawModel.findOneAndUpdate.mockResolvedValue(expired);

      await expect(
        mocks.service.reconcileExpiredSignatureReservations(VALID_USER_ID),
      ).rejects.toMatchObject({ status: 503 });

      expect(mocks.withdrawModel.findOneAndUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          _id: expired._id,
          authorization_slot_active: true,
          status: 'pending',
        }),
        expect.objectContaining({
          $set: expect.objectContaining({
            authorization_state: 'expired_unverified',
            flagged: true,
            flag_reason: 'signature_expired_chain_unconfirmed',
            // #5305: the system's own flag says so, so an admin cannot
            // remove it as their own.
            flag_source: 'system',
          }),
        }),
        { session: expect.anything() },
      );
      const update = mocks.withdrawModel.findOneAndUpdate.mock.calls[0][1];
      expect(update.$set.status).toBeUndefined();
      expect(update.$set.chain_record_state).toBeUndefined();
    });

    it('#5305: an expired authorization the chain recorded is flagged as the system flag it is', async () => {
      jest
        .mocked(mocks.service.reconcileExpiredSignatureReservations)
        .mockRestore();
      const expired = {
        _id: new Types.ObjectId(),
        authorization_expires_at: new Date(Date.now() - 30 * 60_000),
        authorization_slot_active: true,
        authorization_state: 'issued',
        chain: '137',
        conversion_id: [1],
        method: 'on_chain_signature',
        status: 'pending',
      };
      mocks.withdrawModel.find.mockReturnValue({
        lean: jest.fn().mockResolvedValue([expired]),
      });
      mocks.userModel.findOneAndUpdate.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
      });
      jest
        .spyOn(mocks.service, 'getConversionIdsWithdrawedByUserId')
        .mockResolvedValue(['1']);
      mocks.withdrawModel.findOneAndUpdate.mockResolvedValue(expired);

      await expect(
        mocks.service.reconcileExpiredSignatureReservations(VALID_USER_ID),
      ).rejects.toMatchObject({ status: 503 });

      expect(mocks.withdrawModel.findOneAndUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ _id: expired._id }),
        {
          $set: {
            authorization_state: 'executed_unclaimed',
            chain_record_confirmed_at: expect.any(Date),
            flagged: true,
            flag_reason: 'signature_executed_unclaimed',
            flag_source: 'system',
          },
        },
        { session: expect.anything() },
      );
    });
  });

  describe('createConversionReward idempotency', () => {
    const originalReadiness =
      process.env.REWARD_CONVERSION_IDEMPOTENCY_INDEX_READY;
    const commandKey = 'reward-command-2026-08-09-001';
    const actor = adminActor('admin-reward-operator');
    const rewardUserId = new Types.ObjectId();
    const body = {
      reward_type: '  Manual quest grant  ',
      reward_amount: 75,
      reward_currency: 'THB',
      user: rewardUserId.toString(),
    } as const;

    beforeEach(() => {
      process.env.REWARD_CONVERSION_IDEMPOTENCY_INDEX_READY = 'true';
      // #3483: the conversion path first checks the key was not already
      // spent on a reward record.
      mocks.walletAdjustmentModel.findOne.mockReturnValue(queryResult(null));
      // #5124: the grant locks the member row in its transaction and reads
      // the frozen flag from it. Not frozen here.
      mocks.userModel.findOneAndUpdate.mockReturnValue({
        lean: () => ({ exec: async () => ({ _id: rewardUserId }) }),
      });
    });

    afterAll(() => {
      if (originalReadiness === undefined) {
        delete process.env.REWARD_CONVERSION_IDEMPOTENCY_INDEX_READY;
      } else {
        process.env.REWARD_CONVERSION_IDEMPOTENCY_INDEX_READY =
          originalReadiness;
      }
    });

    it.each([undefined, 'false', 'TRUE', '1'])(
      'fails closed for readiness value %p before parsing or database work',
      async (readiness) => {
        if (readiness === undefined) {
          delete process.env.REWARD_CONVERSION_IDEMPOTENCY_INDEX_READY;
        } else {
          process.env.REWARD_CONVERSION_IDEMPOTENCY_INDEX_READY = readiness;
        }

        await expect(
          mocks.service.createConversionReward(body, commandKey, actor),
        ).rejects.toMatchObject({
          status: 503,
          response: {
            code: 'REWARD_CONVERSION_IDEMPOTENCY_INDEX_NOT_READY',
          },
        });

        expect(mocks.userModel.findById).not.toHaveBeenCalled();
        expect(mocks.conversionModel.findOne).not.toHaveBeenCalled();
        expect(mocks.conversionModel.create).not.toHaveBeenCalled();
      },
    );

    // #5862 R-M1: Create Reward refuses the acting admin's own member
    // account, read from the member row its transaction locks, after the
    // replay and before the conversion is written.
    it('#5862: given the member row carries the admin email > 403 ADMIN_SELF_CREDIT_REFUSED, and no conversion and no activity row is written', async () => {
      mocks.userModel.findById.mockResolvedValue({ _id: rewardUserId });
      mocks.conversionModel.findOne.mockReturnValue(queryResult(null));
      mocks.userModel.findOneAndUpdate.mockReturnValue({
        lean: () => ({
          exec: async () => ({
            _id: rewardUserId,
            email: 'Admin-Reward-Operator@gogocash.co',
          }),
        }),
      });

      await expect(
        mocks.service.createConversionReward(body, commandKey, {
          ...actor,
          email: 'admin-reward-operator@gogocash.co',
        }),
      ).rejects.toMatchObject({
        status: 403,
        response: { code: 'ADMIN_SELF_CREDIT_REFUSED' },
      });
      expect(mocks.conversionModel.create).not.toHaveBeenCalled();
      expect(mocks.adminActivity.appendRequired).not.toHaveBeenCalled();
      expect(mocks.userModel.findOneAndUpdate).toHaveBeenCalledWith(
        expect.anything(),
        { $inc: { withdraw_lock_seq: 1 } },
        expect.objectContaining({
          projection: expect.objectContaining({ email: 1 }),
        }),
      );
    });

    it('#5862: given another member > the reward is granted as before', async () => {
      mocks.userModel.findById.mockResolvedValue({ _id: rewardUserId });
      mocks.conversionModel.findOne.mockReturnValue(queryResult(null));
      mocks.userModel.findOneAndUpdate.mockReturnValue({
        lean: () => ({
          exec: async () => ({
            _id: rewardUserId,
            email: 'member@example.com',
          }),
        }),
      });
      mocks.conversionModel.create.mockImplementation(
        async ([value]: [Record<string, unknown>]) => [
          { _id: new Types.ObjectId(), ...value },
        ],
      );

      await mocks.service.createConversionReward(body, commandKey, {
        ...actor,
        email: 'admin-reward-operator@gogocash.co',
      });

      expect(mocks.conversionModel.create).toHaveBeenCalledTimes(1);
      expect(mocks.adminActivity.appendRequired).toHaveBeenCalledTimes(1);
    });

    it('requires a stable Idempotency-Key before resolving a user', async () => {
      await expect(
        mocks.service.createConversionReward(body, undefined, actor),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(mocks.userModel.findById).not.toHaveBeenCalled();
      expect(mocks.conversionModel.create).not.toHaveBeenCalled();
    });

    it.each([100_000_000.000001, 0.0000001, Number.POSITIVE_INFINITY])(
      'rejects unsafe reward amount %s before resolving a user',
      async (rewardAmount) => {
        await expect(
          mocks.service.createConversionReward(
            { ...body, reward_amount: rewardAmount },
            commandKey,
            actor,
          ),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(mocks.userModel.findById).not.toHaveBeenCalled();
        expect(mocks.conversionModel.create).not.toHaveBeenCalled();
      },
    );

    it('persists one approved synthetic conversion, its effect binding, and its audit atomically', async () => {
      const userId = rewardUserId;
      const created = { _id: new Types.ObjectId() };
      mocks.userModel.findById.mockResolvedValue({ _id: userId });
      mocks.conversionModel.findOne.mockReturnValue(queryResult(null));
      mocks.conversionModel.create.mockImplementation(
        async ([value]: [Record<string, unknown>]) => [
          Object.assign(created, value),
        ],
      );

      const result = await mocks.service.createConversionReward(
        body,
        commandKey,
        actor,
      );
      expect(mocks.userModel.findById).toHaveBeenCalledWith(
        rewardUserId.toString(),
      );

      const expectedHash = effectHash({
        version: 2,
        actor_id: actor.id,
        user_id: userId.toString(),
        reward_type: 'Manual quest grant',
        reward_amount: 75,
        reward_currency: 'THB',
      });
      expect(result).toBe(created);
      expect(mocks.conversionModel.create).toHaveBeenCalledWith(
        [
          expect.objectContaining({
            offer_id: 0,
            offer_name: 'reward_conversion_quest',
            source: 'involve',
            provider_account: 'admin-reward',
            provider_conversion_id: expect.stringMatching(
              /^admin-reward:[a-f0-9]{64}$/,
            ),
            quest_synthetic_reward: true,
            conversion_status: 'approved',
            payout: 75,
            currency: 'THB',
            user_id: userId,
            reward_idempotency_key: commandKey,
            reward_idempotency_effect_hash: expectedHash,
            reward_idempotency_actor_id: actor.id,
          }),
        ],
        { session: expect.anything() },
      );
      expect(mocks.adminActivity.appendRequired).toHaveBeenCalledWith(
        expect.objectContaining({
          actor_type: 'admin',
          actor_id: actor.id,
          action: 'conversion.reward_granted',
          entity_type: 'conversion',
          entity_id: created._id.toString(),
          metadata: expect.objectContaining({
            user_id: userId.toString(),
            amount: 75,
            currency: 'THB',
            idempotency_effect_hash: expectedHash,
          }),
        }),
        expect.anything(),
      );
    });

    it('returns the first committed conversion when the response was lost and the command is retried', async () => {
      const userId = rewardUserId;
      let persisted: Record<string, unknown> | null = null;
      mocks.userModel.findById.mockResolvedValue({ _id: userId });
      mocks.conversionModel.findOne.mockImplementation(() =>
        queryResult(persisted),
      );
      mocks.conversionModel.create.mockImplementation(
        async ([value]: [Record<string, unknown>]) => {
          persisted = { _id: new Types.ObjectId(), ...value };
          return [persisted];
        },
      );

      const first = await mocks.service.createConversionReward(
        body,
        commandKey,
        actor,
      );
      // Simulate a committed response that never reached the admin client.
      const retry = await mocks.service.createConversionReward(
        {
          ...body,
          reward_type: 'Manual quest grant',
          user: ` ${rewardUserId.toString()} `,
        },
        commandKey,
        actor,
      );

      expect(retry).toBe(first);
      expect(mocks.conversionModel.create).toHaveBeenCalledTimes(1);
      expect(mocks.adminActivity.appendRequired).toHaveBeenCalledTimes(1);
      expect((retry as Record<string, unknown>).conversion_status).toBe(
        'approved',
      );
      expect((retry as Record<string, unknown>).payout).toBe(75);
    });

    it('returns the unique-index winner when two identical commands race', async () => {
      const userId = rewardUserId;
      const providerConversionId = `admin-reward:${createHash('sha256')
        .update(commandKey)
        .digest('hex')}`;
      const idempotencyEffectHash = effectHash({
        version: 2,
        actor_id: actor.id,
        user_id: userId.toString(),
        reward_type: 'Manual quest grant',
        reward_amount: 75,
        reward_currency: 'THB',
      });
      const winner = {
        _id: new Types.ObjectId(),
        user_id: userId,
        offer_name: 'reward_conversion_quest',
        quest_synthetic_reward: true,
        conversion_status: 'approved',
        source: 'involve',
        provider_account: 'admin-reward',
        provider_conversion_id: providerConversionId,
        adv_sub1: 'Manual quest grant',
        payout: 75,
        currency: 'THB',
        reward_idempotency_key: commandKey,
        reward_idempotency_effect_hash: idempotencyEffectHash,
        reward_idempotency_actor_id: actor.id,
      };
      mocks.userModel.findById.mockResolvedValue({ _id: userId });
      mocks.conversionModel.findOne
        .mockReturnValueOnce(queryResult(null))
        .mockReturnValueOnce(queryResult(winner));
      mocks.conversionModel.create.mockRejectedValue(
        Object.assign(new Error('duplicate command'), { code: 11000 }),
      );

      await expect(
        mocks.service.createConversionReward(body, commandKey, actor),
      ).resolves.toBe(winner);

      expect(mocks.conversionModel.create).toHaveBeenCalledTimes(1);
      expect(mocks.adminActivity.appendRequired).not.toHaveBeenCalled();
    });

    it('rejects the same key when it is rebound to a different reward effect', async () => {
      const userId = rewardUserId;
      mocks.userModel.findById.mockResolvedValue({ _id: userId });
      mocks.conversionModel.findOne.mockReturnValue(
        queryResult({
          _id: new Types.ObjectId(),
          reward_idempotency_key: commandKey,
          reward_idempotency_effect_hash: effectHash({
            version: 2,
            actor_id: actor.id,
            user_id: userId.toString(),
            reward_type: 'Manual quest grant',
            reward_amount: 75,
            reward_currency: 'THB',
          }),
        }),
      );

      await expect(
        mocks.service.createConversionReward(
          { ...body, reward_amount: 750 },
          commandKey,
          actor,
        ),
      ).rejects.toBeInstanceOf(ConflictException);

      expect(mocks.conversionModel.create).not.toHaveBeenCalled();
      expect(mocks.adminActivity.appendRequired).not.toHaveBeenCalled();
    });

    it('rejects a durable reward key owned by a different admin', async () => {
      const userId = rewardUserId;
      let persisted: Record<string, unknown> | null = null;
      mocks.userModel.findById.mockResolvedValue({ _id: userId });
      mocks.conversionModel.findOne.mockImplementation(() =>
        queryResult(persisted),
      );
      mocks.conversionModel.create.mockImplementation(
        async ([value]: [Record<string, unknown>]) => {
          persisted = { _id: new Types.ObjectId(), ...value };
          return [persisted];
        },
      );

      await mocks.service.createConversionReward(body, commandKey, actor);

      await expect(
        mocks.service.createConversionReward(body, commandKey, {
          ...actor,
          id: 'different-admin',
        }),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(mocks.conversionModel.create).toHaveBeenCalledTimes(1);
      expect(mocks.adminActivity.appendRequired).toHaveBeenCalledTimes(1);
    });
  });

  describe('distributeQuestRank', () => {
    const originalReadiness =
      process.env.REWARD_CONVERSION_IDEMPOTENCY_INDEX_READY;
    const actor = adminActor('admin-reward-operator');
    const questId = new Types.ObjectId().toString();
    const winnerId = new Types.ObjectId();
    const body = {
      quest_id: questId,
      rank: 1,
      user: winnerId.toString(),
      expected_amount: 1200,
      expected_currency: 'THB',
      reason: 'Paid by hand after the board fix',
    };
    const commandKey = `legacy:quest:${questId}:rank:1:user:${winnerId.toString()}`;

    const closedQuest = {
      _id: questId,
      start_date: new Date('2026-08-01T00:00:00.000Z'),
      end_date: new Date('2026-08-31T17:00:00.000Z'),
      reward_distribution_mode: 'manual',
      reward_distribution_delay_days: 7,
      reward_distribution_scheduled_at: '2026-09-07T17:00:00.000Z',
      reward_status: false,
      rewards: [{ rank: 1, reward: 1200, currency: 'THB' }],
    };

    beforeEach(() => {
      process.env.REWARD_CONVERSION_IDEMPOTENCY_INDEX_READY = 'true';
      jest.useFakeTimers({ now: new Date('2026-09-09T12:00:00.000Z') });
      mocks.questModel.findById.mockReturnValue(queryResult(closedQuest));
      mocks.pointService.getQuestAdminLeaderboard.mockResolvedValue({
        data: [
          {
            rank: 1,
            user_id: winnerId.toString(),
            reward: 1200,
            currency: 'THB',
            payout_status: 'unpaid',
          },
        ],
      });
      mocks.userModel.findById.mockResolvedValue({ _id: winnerId });
      // #5199 round 2 (F1): the prize locks the winner's member row.
      mocks.userModel.findOneAndUpdate.mockReturnValue({
        lean: () => ({ exec: async () => ({ _id: winnerId }) }),
      });
      mocks.conversionModel.findOne.mockReturnValue(queryResult(null));
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    afterAll(() => {
      if (originalReadiness === undefined) {
        delete process.env.REWARD_CONVERSION_IDEMPOTENCY_INDEX_READY;
      } else {
        process.env.REWARD_CONVERSION_IDEMPOTENCY_INDEX_READY =
          originalReadiness;
      }
    });

    it('fails closed when the reward idempotency index is not ready', async () => {
      delete process.env.REWARD_CONVERSION_IDEMPOTENCY_INDEX_READY;
      await expect(
        mocks.service.distributeQuestRank(body, commandKey, actor),
      ).rejects.toMatchObject({
        status: 503,
        response: { code: 'REWARD_CONVERSION_IDEMPOTENCY_INDEX_NOT_READY' },
      });
      expect(mocks.conversionModel.create).not.toHaveBeenCalled();
    });

    it('refuses while the winner list is still settling', async () => {
      jest.setSystemTime(new Date('2026-09-03T12:00:00.000Z'));
      await expect(
        mocks.service.distributeQuestRank(body, commandKey, actor),
      ).rejects.toMatchObject({
        response: { code: 'QUEST_WINNERS_NOT_FINAL' },
      });
      expect(mocks.conversionModel.create).not.toHaveBeenCalled();
    });

    it('refuses when the rank holder no longer matches the reviewed user', async () => {
      mocks.pointService.getQuestAdminLeaderboard.mockResolvedValue({
        data: [
          {
            rank: 1,
            user_id: new Types.ObjectId().toString(),
            reward: 1200,
            currency: 'THB',
            payout_status: 'unpaid',
          },
        ],
      });
      await expect(
        mocks.service.distributeQuestRank(body, commandKey, actor),
      ).rejects.toMatchObject({
        response: { code: 'QUEST_RANK_HOLDER_CHANGED' },
      });
      expect(mocks.conversionModel.create).not.toHaveBeenCalled();
    });

    it('refuses when that rank was already paid to a different member', async () => {
      const other = new Types.ObjectId();
      mocks.conversionModel.findOne.mockReturnValue(
        queryResult({
          _id: new Types.ObjectId(),
          user_id: other,
          payout: 1200,
          currency: 'THB',
          adv_sub3: questId,
          adv_sub5: '1',
          offer_name: 'reward_conversion_quest',
        }),
      );
      await expect(
        mocks.service.distributeQuestRank(body, commandKey, actor),
      ).rejects.toMatchObject({
        response: { code: 'QUEST_RANK_ALREADY_PAID' },
      });
      expect(mocks.conversionModel.create).not.toHaveBeenCalled();
    });

    it('refuses when the same member was already paid for another rank in the same quest (#3501)', async () => {
      mocks.conversionModel.findOne.mockReturnValue(
        queryResult({
          _id: new Types.ObjectId(),
          user_id: winnerId,
          payout: 800,
          currency: 'THB',
          adv_sub3: questId,
          adv_sub5: '2',
          offer_name: 'reward_conversion_quest',
        }),
      );
      await expect(
        mocks.service.distributeQuestRank(body, commandKey, actor),
      ).rejects.toMatchObject({
        response: { code: 'QUEST_USER_ALREADY_PAID' },
      });
      expect(mocks.conversionModel.create).not.toHaveBeenCalled();
    });

    it('refuses when provisional_scoring.arrival_grace_end_at has not passed even if delay_days is 0 (#3501)', async () => {
      mocks.questModel.findById.mockReturnValue(
        queryResult({
          ...closedQuest,
          reward_distribution_delay_days: 0,
          reward_distribution_scheduled_at: null,
          provisional_scoring: {
            arrival_grace_end_at: new Date('2026-09-10T17:00:00.000Z'),
          },
        }),
      );
      await expect(
        mocks.service.distributeQuestRank(body, commandKey, actor),
      ).rejects.toMatchObject({
        response: { code: 'QUEST_WINNERS_NOT_FINAL' },
      });
      expect(mocks.conversionModel.create).not.toHaveBeenCalled();
    });

    describe('on a provisional-score quest, the prize waits for confirmed orders', () => {
      const provisionalQuest = {
        ...closedQuest,
        provisional_scoring: {
          policy: 'tracked_pending_v1',
          state: 'frozen',
          projection_version: 1,
          arrival_grace_end_at: new Date('2026-09-05T17:00:00.000Z'),
        },
      };

      beforeEach(() => {
        mocks.questModel.findById.mockReturnValue(
          queryResult(provisionalQuest),
        );
        mocks.conversionModel.create.mockImplementation(
          async ([value]: [Record<string, unknown>]) => [
            { _id: new Types.ObjectId(), ...value },
          ],
        );
        mocks.questModel.findOneAndUpdate.mockReturnValue(
          queryResult({ ...provisionalQuest, reward_status: true }),
        );
      });

      it('given an order behind the rank is still pending > then 409 QUEST_PRIZE_ORDERS_NOT_CONFIRMED and nothing is minted', async () => {
        mocks.prizeConfirmation.check.mockResolvedValue({
          confirmed: false,
          reason: 'orders_not_confirmed',
          unconfirmedOrders: 3,
        });
        await expect(
          mocks.service.distributeQuestRank(body, commandKey, actor),
        ).rejects.toMatchObject({
          status: 409,
          response: {
            code: 'QUEST_PRIZE_ORDERS_NOT_CONFIRMED',
            unconfirmed_orders: 3,
          },
        });
        expect(mocks.prizeConfirmation.check).toHaveBeenCalledWith(
          expect.objectContaining({ _id: questId }),
          1,
          body.user,
        );
        expect(mocks.conversionModel.create).not.toHaveBeenCalled();
      });

      it('given the board moved between the holder read and the order check > then 409 QUEST_RANK_HOLDER_CHANGED and nothing is minted', async () => {
        mocks.prizeConfirmation.check.mockResolvedValue({
          confirmed: false,
          reason: 'holder_changed',
        });
        await expect(
          mocks.service.distributeQuestRank(body, commandKey, actor),
        ).rejects.toMatchObject({
          status: 409,
          response: { code: 'QUEST_RANK_HOLDER_CHANGED' },
        });
        expect(mocks.conversionModel.create).not.toHaveBeenCalled();
      });

      it('given the board is not served from the projection > then 409 QUEST_PRIZE_BOARD_NOT_AUTHORITATIVE and nothing is minted', async () => {
        mocks.prizeConfirmation.check.mockResolvedValue({
          confirmed: false,
          reason: 'projection_not_served',
        });
        await expect(
          mocks.service.distributeQuestRank(body, commandKey, actor),
        ).rejects.toMatchObject({
          status: 409,
          response: { code: 'QUEST_PRIZE_BOARD_NOT_AUTHORITATIVE' },
        });
        expect(mocks.conversionModel.create).not.toHaveBeenCalled();
      });

      it('given the board is served but not yet frozen > then 409 QUEST_PRIZE_BOARD_NOT_FROZEN and nothing is minted', async () => {
        mocks.prizeConfirmation.check.mockResolvedValue({
          confirmed: false,
          reason: 'board_not_frozen',
        });
        await expect(
          mocks.service.distributeQuestRank(body, commandKey, actor),
        ).rejects.toMatchObject({
          status: 409,
          response: { code: 'QUEST_PRIZE_BOARD_NOT_FROZEN' },
        });
        expect(mocks.conversionModel.create).not.toHaveBeenCalled();
      });

      it('given every order is confirmed > then the prize is paid as before', async () => {
        mocks.prizeConfirmation.check.mockResolvedValue({ confirmed: true });
        await expect(
          mocks.service.distributeQuestRank(body, commandKey, actor),
        ).resolves.toEqual(
          expect.objectContaining({ conversion_status: 'approved' }),
        );
        expect(mocks.conversionModel.create).toHaveBeenCalled();
      });

      it('given the rank was already paid > then the existing prize replays without a new check', async () => {
        const existing = {
          _id: new Types.ObjectId(),
          user_id: winnerId,
          payout: 1200,
          currency: 'THB',
          adv_sub3: questId,
          adv_sub5: '1',
          offer_name: 'reward_conversion_quest',
        };
        mocks.conversionModel.findOne.mockReturnValue(queryResult(existing));
        await expect(
          mocks.service.distributeQuestRank(body, commandKey, actor),
        ).resolves.toBe(existing);
        expect(mocks.prizeConfirmation.check).not.toHaveBeenCalled();
      });

      it('given the confirmation service is not wired > then it fails closed and nothing is minted', async () => {
        (
          mocks.service as unknown as { prizeConfirmation?: unknown }
        ).prizeConfirmation = undefined;
        await expect(
          mocks.service.distributeQuestRank(body, commandKey, actor),
        ).rejects.toMatchObject({
          status: 409,
          response: { code: 'QUEST_PRIZE_CHECK_UNAVAILABLE' },
        });
        expect(mocks.conversionModel.create).not.toHaveBeenCalled();
      });
    });

    it('given a quest without provisional scoring > then the confirmation check is not consulted', async () => {
      mocks.conversionModel.create.mockImplementation(
        async ([value]: [Record<string, unknown>]) => [
          { _id: new Types.ObjectId(), ...value },
        ],
      );
      mocks.questModel.findOneAndUpdate.mockReturnValue(
        queryResult({ ...closedQuest, reward_status: true }),
      );
      await mocks.service.distributeQuestRank(body, commandKey, actor);
      expect(mocks.prizeConfirmation.check).not.toHaveBeenCalled();
      expect(mocks.conversionModel.create).toHaveBeenCalled();
    });

    it('credits an approved fee-exempt quest conversion into the winner wallet', async () => {
      const created = { _id: new Types.ObjectId() };
      mocks.conversionModel.create.mockImplementation(
        async ([value]: [Record<string, unknown>]) => [
          Object.assign(created, value),
        ],
      );
      mocks.questModel.findOneAndUpdate.mockReturnValue(
        queryResult({ ...closedQuest, reward_status: true }),
      );

      const result = await mocks.service.distributeQuestRank(
        body,
        commandKey,
        actor,
      );

      expect(result).toEqual(
        expect.objectContaining({
          offer_name: 'reward_conversion_quest',
          conversion_status: 'approved',
          quest_synthetic_reward: true,
          payout: 1200,
          currency: 'THB',
          user_id: winnerId,
          adv_sub3: questId,
          adv_sub5: '1',
          quest_payout_key: commandKey,
        }),
      );
      expect(mocks.conversionModel.create).toHaveBeenCalled();
    });

    // #5862 R-M1: the admin who picks the winner may not pay a rank prize to
    // their own member account; another admin can pay it.
    it('#5862: refuses a rank prize to the paying admin own member account: 403 ADMIN_SELF_CREDIT_REFUSED, nothing written', async () => {
      mocks.userModel.findOneAndUpdate.mockReturnValue({
        lean: () => ({
          exec: async () => ({
            _id: winnerId,
            email: 'quest-admin@gogocash.co',
          }),
        }),
      });

      await expect(
        mocks.service.distributeQuestRank(body, commandKey, {
          ...actor,
          email: 'quest-admin@gogocash.co',
        }),
      ).rejects.toMatchObject({
        status: 403,
        response: { code: 'ADMIN_SELF_CREDIT_REFUSED' },
      });
      expect(mocks.conversionModel.create).not.toHaveBeenCalled();
      expect(mocks.adminActivity.appendRequired).not.toHaveBeenCalled();
    });

    // #5124: Create Reward now refuses a frozen wallet, but quest rank prizes
    // stay as they are until the founder answers batch question 5.
    it('pays a winner whose wallet is frozen exactly as before (#5124, pending founder batch question 5)', async () => {
      mocks.userModel.findById.mockResolvedValue({
        _id: winnerId,
        wallet_frozen: true,
      });
      mocks.userModel.findOneAndUpdate.mockReturnValue({
        lean: () => ({
          exec: async () => ({ _id: winnerId, wallet_frozen: true }),
        }),
      });
      const created = { _id: new Types.ObjectId() };
      mocks.conversionModel.create.mockImplementation(
        async ([value]: [Record<string, unknown>]) => [
          Object.assign(created, value),
        ],
      );

      const result = await mocks.service.distributeQuestRank(
        body,
        commandKey,
        actor,
      );

      expect(result).toEqual(
        expect.objectContaining({
          offer_name: 'reward_conversion_quest',
          conversion_status: 'approved',
          quest_synthetic_reward: true,
          payout: 1200,
          currency: 'THB',
          user_id: winnerId,
          adv_sub3: questId,
          adv_sub5: '1',
          quest_payout_key: commandKey,
        }),
      );
      expect(mocks.conversionModel.create).toHaveBeenCalledTimes(1);
      expect(mocks.adminActivity.appendRequired).toHaveBeenCalledTimes(1);
      // No frozen-wallet refusal on the quest path. Since #5199 round 2 (F1)
      // it takes the member lock, which refuses only a merged account.
      expect(mocks.userModel.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: winnerId, merged_into_user_id: null },
        { $inc: { withdraw_lock_seq: 1 } },
        expect.objectContaining({ session: expect.anything() }),
      );
    });

    // #4336 (#5199 review round 2, F1): a rank paid after its holder's
    // account was merged into another is refused with the merged 409 and
    // nothing is written. It is not forwarded to the kept account (a founder
    // decision). A malformed pointer is refused the same way.
    it.each([
      ['an id', () => new Types.ObjectId()],
      ['a malformed value', () => 'not-an-id'],
    ])(
      'refuses to pay a winner whose account was merged into another (pointer: %s): 409, nothing written',
      async (_label, pointer) => {
        mocks.userModel.findOneAndUpdate.mockReturnValue({
          lean: () => ({ exec: async () => null }),
        });
        mocks.userModel.findOne.mockResolvedValue({
          _id: winnerId,
          merged_into_user_id: pointer(),
        });

        await expect(
          mocks.service.distributeQuestRank(body, commandKey, actor),
        ).rejects.toEqual(
          new ConflictException(MERGED_ACCOUNT_REFUSED_MESSAGE),
        );
        expect(mocks.userModel.findOneAndUpdate).toHaveBeenCalledWith(
          { _id: winnerId, merged_into_user_id: null },
          { $inc: { withdraw_lock_seq: 1 } },
          expect.objectContaining({ session: expect.anything() }),
        );
        expect(mocks.conversionModel.create).not.toHaveBeenCalled();
        expect(mocks.adminActivity.appendRequired).not.toHaveBeenCalled();
      },
    );

    // #4368: the reason. The pipe refuses a body without one first
    // (distribute-quest-rank.dto.spec.ts); the service checks it again, as it
    // does every other field, before it reads the quest.
    it.each([
      ['missing', undefined],
      ['only spaces', '   '],
      ['longer than 500 characters', 'x'.repeat(501)],
      ['251 emoji, 502 UTF-16 code units', '\u{1F600}'.repeat(251)],
    ])(
      'refuses a reason that is %s before it reads the quest (#4368)',
      async (_label, reason) => {
        // Were the reason not checked, this credit would go through.
        mocks.conversionModel.create.mockImplementation(
          async ([value]: [Record<string, unknown>]) => [
            { _id: new Types.ObjectId(), ...value },
          ],
        );
        await expect(
          mocks.service.distributeQuestRank(
            { ...body, reason },
            commandKey,
            actor,
          ),
        ).rejects.toMatchObject({
          status: 400,
          message: 'The reason you provided is not valid.',
        });
        expect(mocks.questModel.findById).not.toHaveBeenCalled();
        expect(mocks.conversionModel.create).not.toHaveBeenCalled();
        expect(mocks.adminActivity.appendRequired).not.toHaveBeenCalled();
      },
    );

    it('writes exactly one conversion.reward_granted event, with the trimmed reason, in the transaction that writes the credit (#4368)', async () => {
      const created = { _id: new Types.ObjectId() };
      mocks.conversionModel.create.mockImplementation(
        async ([value]: [Record<string, unknown>]) => [
          Object.assign(created, value),
        ],
      );

      await mocks.service.distributeQuestRank(
        { ...body, reason: '  Paid by hand after the board fix  ' },
        commandKey,
        actor,
      );

      expect(mocks.conversionModel.create).toHaveBeenCalledTimes(1);
      expect(mocks.adminActivity.appendRequired).toHaveBeenCalledTimes(1);
      const [event, eventSession] =
        mocks.adminActivity.appendRequired.mock.calls[0];
      expect(event).toEqual(
        expect.objectContaining({
          actor_id: actor.id,
          action: 'conversion.reward_granted',
          entity_type: 'conversion',
          entity_id: created._id.toString(),
          metadata: expect.objectContaining({
            quest_id: questId,
            rank: 1,
            reason: 'Paid by hand after the board fix',
          }),
        }),
      );
      // The event is written with the credit's own session, so it commits or
      // aborts with the credit.
      const [[row], options] = mocks.conversionModel.create.mock.calls[0];
      expect(eventSession).toBeDefined();
      expect(eventSession).toBe(options.session);
      // The reason is kept on the event only, never on the money row, under
      // any key.
      expect(row).not.toHaveProperty('reason');
      expect(JSON.stringify(row)).not.toContain(
        'Paid by hand after the board fix',
      );
    });

    it('credits a reason of 250 emoji, 500 UTF-16 code units, and keeps it whole on the event (#4368)', async () => {
      const reason = '\u{1F600}'.repeat(250);
      mocks.conversionModel.create.mockImplementation(
        async ([value]: [Record<string, unknown>]) => [
          { _id: new Types.ObjectId(), ...value },
        ],
      );

      await mocks.service.distributeQuestRank(
        { ...body, reason },
        commandKey,
        actor,
      );

      expect(mocks.adminActivity.appendRequired).toHaveBeenCalledTimes(1);
      expect(
        mocks.adminActivity.appendRequired.mock.calls[0][0].metadata.reason,
      ).toBe(reason);
    });

    it.each([
      ['the same key', commandKey],
      ['a new key, the same rank and member', 'quest-prize-retry-4368'],
    ])(
      'a retry (%s) with another reason answers the first credit, keeps the first reason and writes no second event (#4368)',
      async (_label, retryKey) => {
        let persisted: Record<string, unknown> | null = null;
        // A stored row matches a lookup when every field of one $or branch
        // (or of the filter itself) equals the row's, as Mongo would answer.
        mocks.conversionModel.findOne.mockImplementation(
          (filter: Record<string, unknown>) => {
            const row = persisted;
            const or = filter.$or as Record<string, unknown>[] | undefined;
            const branches = or ?? [filter];
            const hit =
              row !== null &&
              branches.some((branch) =>
                Object.entries(branch).every(
                  ([key, value]) => String(row[key]) === String(value),
                ),
              );
            return queryResult(hit ? row : null);
          },
        );
        mocks.conversionModel.create.mockImplementation(
          async ([value]: [Record<string, unknown>]) => {
            persisted = { _id: new Types.ObjectId(), ...value };
            return [persisted];
          },
        );

        const first = await mocks.service.distributeQuestRank(
          { ...body, reason: 'First reason' },
          commandKey,
          actor,
        );
        const retry = await mocks.service.distributeQuestRank(
          { ...body, reason: 'A different reason' },
          retryKey,
          actor,
        );

        expect(retry).toBe(first);
        expect(mocks.conversionModel.create).toHaveBeenCalledTimes(1);
        expect(mocks.adminActivity.appendRequired).toHaveBeenCalledTimes(1);
        expect(
          mocks.adminActivity.appendRequired.mock.calls[0][0].metadata,
        ).toEqual(expect.objectContaining({ reason: 'First reason' }));
        // The reason is not part of the money effect.
        expect(
          mocks.conversionModel.create.mock.calls[0][0][0]
            .reward_idempotency_effect_hash,
        ).toBe(
          effectHash({
            version: 2,
            actor_id: actor.id,
            user_id: winnerId.toString(),
            reward_type: 'GoGoQuest rank 1',
            reward_amount: 1200,
            reward_currency: 'THB',
          }),
        );
      },
    );

    it('keeps the reason out of every log line, on a credit and on its retry (#4368)', async () => {
      const reason = 'Reason 4368 that must never reach a log line';
      const said: unknown[][] = [];
      const hear = (...args: unknown[]) => {
        said.push(args);
      };
      jest.spyOn(Logger.prototype, 'log').mockImplementation(hear);
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(hear);
      jest.spyOn(Logger.prototype, 'error').mockImplementation(hear);
      jest.spyOn(Logger.prototype, 'debug').mockImplementation(hear);
      jest.spyOn(Logger.prototype, 'verbose').mockImplementation(hear);
      jest.spyOn(Logger.prototype, 'fatal').mockImplementation(hear);
      jest.spyOn(console, 'log').mockImplementation(hear);
      jest.spyOn(console, 'info').mockImplementation(hear);
      jest.spyOn(console, 'warn').mockImplementation(hear);
      jest.spyOn(console, 'error').mockImplementation(hear);
      const created = { _id: new Types.ObjectId() };
      mocks.conversionModel.create.mockImplementation(
        async ([value]: [Record<string, unknown>]) => [
          Object.assign(created, value),
        ],
      );

      await mocks.service.distributeQuestRank(
        { ...body, reason },
        commandKey,
        actor,
      );
      mocks.conversionModel.findOne.mockReturnValue(queryResult(created));
      await mocks.service.distributeQuestRank(
        { ...body, reason },
        commandKey,
        actor,
      );

      expect(mocks.adminActivity.appendRequired).toHaveBeenCalledTimes(1);
      expect(inspect(said, { depth: 8 })).not.toContain(reason);
    });
  });

  // ---------------------------------------------------------------------------
  // createManualWithdrawRequest — the core money + balance-gate path.
  // ---------------------------------------------------------------------------
  describe('createManualWithdrawRequest', () => {
    const dto = {
      address: VALID_ADDRESS,
      currency: 'USDT' as const,
      amount: 50,
    };

    const usdLaneFeeRate = {
      fee_withdraw_usd: 1,
      minimum_withdraw_usd: 5,
      withdraw_regions: [
        {
          countryCode: 'VN',
          currency: 'USD',
          feeWithdraw: 1,
          minimumWithdraw: 5,
        },
      ],
    };

    beforeEach(() => {
      mocks.withdrawModel.findOne.mockReturnValue(queryResult(null));
      mocks.feeRateModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue(usdLaneFeeRate),
      });
      // GoGoPass benefit lookup is market-agnostic here; keep default null membership.
      mocks.membershipModel.findOne.mockReturnValue(queryResult(null));
    });

    it('createManualWithdrawRequest > given MiniPay is disabled > then it fails closed before any user or insert work', async () => {
      process.env.MINIPAY_ENABLED = 'false';
      try {
        await expect(
          mocks.service.createManualWithdrawRequest(
            dto,
            VALID_USER_ID,
            'manual-idem-disabled',
          ),
        ).rejects.toBeInstanceOf(ServiceUnavailableException);
        expect(mocks.userModel.findOne).not.toHaveBeenCalled();
        expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
      } finally {
        process.env.MINIPAY_ENABLED = 'true';
      }
    });

    it('createManualWithdrawRequest > given no Idempotency-Key > then it rejects before user or balance work', async () => {
      await expect(
        mocks.service.createManualWithdrawRequest(dto, VALID_USER_ID),
      ).rejects.toMatchObject({ status: 400 });
      expect(mocks.userModel.findOne).not.toHaveBeenCalled();
      expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
    });

    it('createManualWithdrawRequest > given an identical retry > then it returns the original record without a second reservation or notification', async () => {
      const existing = {
        _id: 'manual-existing',
        user_id: new Types.ObjectId(VALID_USER_ID),
        amount_net: 50,
        currency: 'USDT',
        method: 'minipay_manual',
        idempotency_effect_hash: effectHash({
          address: VALID_ADDRESS.toLowerCase(),
          amount: 50,
          currency: 'USDT',
          method: 'minipay_manual',
        }),
      };
      mocks.userModel.findOne.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
        email: 'member@gogocash.co',
      });
      mocks.userModel.findOneAndUpdate.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
      });
      mocks.withdrawModel.findOne.mockReturnValue(queryResult(existing));

      await expect(
        mocks.service.createManualWithdrawRequest(
          dto,
          VALID_USER_ID,
          'manual-idem-retry',
        ),
      ).resolves.toEqual({
        success: true,
        data: existing,
        reused: true,
      });
      expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
      expect(mocks.notifications.dispatch).not.toHaveBeenCalled();
      expect(mocks.analytics.capture).not.toHaveBeenCalledWith(
        'withdraw_requested',
        expect.anything(),
        expect.anything(),
      );
    });

    it('createManualWithdrawRequest > given key reuse with changed payout inputs > then it returns 409', async () => {
      mocks.userModel.findOne.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
        email: 'member@gogocash.co',
      });
      mocks.userModel.findOneAndUpdate.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
      });
      mocks.withdrawModel.findOne.mockReturnValue(
        queryResult({
          _id: 'manual-existing',
          idempotency_effect_hash: effectHash({
            address: VALID_ADDRESS.toLowerCase(),
            amount: 50,
            currency: 'USDT',
            method: 'minipay_manual',
          }),
        }),
      );

      await expect(
        mocks.service.createManualWithdrawRequest(
          { ...dto, amount: 51 },
          VALID_USER_ID,
          'manual-idem-retry',
        ),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
    });

    it.each([
      ['an id', () => new Types.ObjectId()],
      ['a malformed value', () => ''],
    ])(
      'createManualWithdrawRequest > given an account merged into another (pointer: %s) > then refuses 409 before reservation or insert (#4336, #5199 M2)',
      async (_label, pointer) => {
        mocks.userModel.findOne.mockResolvedValue({
          _id: new Types.ObjectId(VALID_USER_ID),
          email: 'member@gogocash.co',
          wallet_frozen: true,
          merged_into_user_id: pointer(),
        });
        mocks.userModel.findOneAndUpdate.mockResolvedValue(null);

        await expect(
          mocks.service.createManualWithdrawRequest(
            dto,
            VALID_USER_ID,
            'manual-idem-merged',
          ),
        ).rejects.toEqual(
          new ConflictException(MERGED_ACCOUNT_REFUSED_MESSAGE),
        );
        expect(mocks.userModel.findOneAndUpdate).toHaveBeenCalledWith(
          expect.objectContaining({ merged_into_user_id: null }),
          { $inc: { withdraw_lock_seq: 1 } },
          { session: expect.anything() },
        );
        expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
      },
    );

    it('createManualWithdrawRequest > given a frozen wallet > then rejects before balance reservation or insert', async () => {
      const frozenUser = {
        _id: new Types.ObjectId(VALID_USER_ID),
        email: 'member@gogocash.co',
        wallet_frozen: true,
      };
      mocks.userModel.findOne.mockResolvedValue(frozenUser);
      mocks.userModel.findOneAndUpdate.mockResolvedValue(null);

      await expect(
        mocks.service.createManualWithdrawRequest(
          dto,
          VALID_USER_ID,
          'manual-idem-frozen',
        ),
      ).rejects.toMatchObject({ status: 403 });

      expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
      expect(mocks.analytics.capture).toHaveBeenCalledWith(
        'withdraw_blocked',
        expect.objectContaining({ userId: VALID_USER_ID }),
        expect.objectContaining({ block_reason: 'risk' }),
      );
    });

    it('createManualWithdrawRequest > given an unknown user id > then throws UnauthorizedException and never writes a record', async () => {
      // An unresolved session must never be able to create a payout record.
      mocks.userModel.findOne.mockResolvedValue(null);

      await expect(
        mocks.service.createManualWithdrawRequest(
          dto,
          VALID_USER_ID,
          'manual-idem-unknown',
        ),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
    });

    it('createManualWithdrawRequest > given a user without an email > then rejects with HTTP 400 before any balance check', async () => {
      // The MiniPay flow couples to a blocking email modal; the server enforces
      // the same "email required" contract so a record is never created blind.
      mocks.userModel.findOne.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
        email: '   ',
      });
      mocks.userModel.findOneAndUpdate.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
      });

      await expect(
        mocks.service.createManualWithdrawRequest(
          dto,
          VALID_USER_ID,
          'manual-idem-email',
        ),
      ).rejects.toMatchObject({
        response: { message: 'Email required before requesting a withdrawal' },
        status: 400,
      });
      expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
    });

    it('createManualWithdrawRequest > given amount above available balance > then rejects with HTTP 400 and does not create a record', async () => {
      // Hard balance gate: requesting more than the reconciled available USD
      // payout must be refused — this is the line between solvent and overdrawn.
      mocks.userModel.findOne.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
        email: 'member@gogocash.co',
      });
      mocks.userModel.findOneAndUpdate.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
      });
      jest
        .spyOn(mocks.service, 'checkWithdraw')
        .mockResolvedValue({ netAmount: 10 } as never);

      await expect(
        mocks.service.createManualWithdrawRequest(
          { ...dto, amount: 50 },
          VALID_USER_ID,
          'manual-idem-balance',
        ),
      ).rejects.toMatchObject({ status: 400 });
      expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
    });

    it('createManualWithdrawRequest > given one token micro-unit above balance > then rejects without an epsilon overdraft', async () => {
      mocks.userModel.findOne.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
        email: 'member@gogocash.co',
      });
      mocks.userModel.findOneAndUpdate.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
      });
      jest
        .spyOn(mocks.service, 'checkWithdraw')
        .mockResolvedValue({ netAmount: 1 } as never);

      await expect(
        mocks.service.createManualWithdrawRequest(
          { ...dto, currency: 'USDC', amount: 1.000001 },
          VALID_USER_ID,
          'manual-idem-micro-unit',
        ),
      ).rejects.toMatchObject({ status: 400 });
      expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
    });

    it('createManualWithdrawRequest > given amount below USD-lane minimum > then refuses before insert', async () => {
      mocks.userModel.findOne.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
        email: 'member@gogocash.co',
        market: 'VN',
      });
      mocks.userModel.findOneAndUpdate.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
      });
      jest
        .spyOn(mocks.service, 'checkWithdraw')
        .mockResolvedValue({ netAmount: 100 } as never);

      await expect(
        mocks.service.createManualWithdrawRequest(
          { ...dto, amount: 3 },
          VALID_USER_ID,
          'manual-idem-below-min',
        ),
      ).rejects.toMatchObject({
        blockCause: 'below_minimum',
      });
      expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
    });

    it('createManualWithdrawRequest > given 10 USD on the USD lane > then nets 9 after the $1 fee', async () => {
      mocks.userModel.findOne.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
        email: 'member@gogocash.co',
        username: 'alice',
        market: 'VN',
      });
      mocks.userModel.findOneAndUpdate.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
      });
      jest
        .spyOn(mocks.service, 'checkWithdraw')
        .mockResolvedValue({ netAmount: 100 } as never);
      const created = {
        _id: 'w1',
        amount_net: 9,
        amount_total: 10,
        withdraw_fee_final: 1,
      };
      mocks.withdrawModel.create.mockResolvedValue([created]);

      const result = await mocks.service.createManualWithdrawRequest(
        { ...dto, amount: 10 },
        VALID_USER_ID,
        'manual-idem-fee-net',
      );

      expect(result).toEqual({
        success: true,
        data: created,
        reused: false,
      });
      const persisted = mocks.withdrawModel.create.mock.calls[0][0][0];
      expect(persisted).toMatchObject({
        amount_total: 10,
        amount_net: 9,
        withdraw_fee_base: 1,
        withdraw_fee_discount: 0,
        withdraw_fee_final: 1,
        percent_fee: 0,
      });
    });

    it.each(['USDT', 'USDC', 'cUSD'] as const)(
      'createManualWithdrawRequest > given %s within balance > then persists a CELO manual-mode pending record',
      async (currency) => {
        // Happy path: chain is locked to CELO and mode to manual server-side.
        // amount_total reserves the requested gross; amount_net is what ops
        // acknowledge on-chain after the USD-lane withdraw fee.
        // cUSD is MiniPay-native and treated as $1-pegged like USDT/USDC.
        mocks.userModel.findOne.mockResolvedValue({
          _id: new Types.ObjectId(VALID_USER_ID),
          email: 'member@gogocash.co',
          username: 'alice',
        });
        mocks.userModel.findOneAndUpdate.mockResolvedValue({
          _id: new Types.ObjectId(VALID_USER_ID),
        });
        jest
          .spyOn(mocks.service, 'checkWithdraw')
          .mockResolvedValue({ netAmount: 100 } as never);
        const created = { _id: 'w1', amount_net: 49 };
        mocks.withdrawModel.create.mockResolvedValue([created]);

        const result = await mocks.service.createManualWithdrawRequest(
          { ...dto, currency, amount: 50 },
          VALID_USER_ID,
          `manual-idem-${currency}`,
        );

        expect(result).toEqual({
          success: true,
          data: created,
          reused: false,
        });
        expect(mocks.withdrawModel.create).toHaveBeenCalledTimes(1);
        const persisted = mocks.withdrawModel.create.mock.calls[0][0][0];
        expect(persisted).toMatchObject({
          status: 'pending',
          method: 'minipay_manual',
          chain: 'CELO',
          withdraw_mode: 'manual',
          amount_total: 50,
          amount_net: 49,
          withdraw_fee_final: 1,
          // Persisted UPPERCASE. The wire DTO takes MiniPay's "cUSD" branding,
          // but every downstream comparison — including the per-currency
          // reporting reducers — tests the raw stored value against 'CUSD'.
          // Storing "cUSD" verbatim made those branches unreachable and routed
          // the row into the fiat FX converter, which 503s on a crypto ticker.
          currency: currency.toUpperCase(),
          address: VALID_ADDRESS,
          idempotency_key: `manual-idem-${currency}`,
          idempotency_effect_hash: expect.stringMatching(/^[0-9a-f]{64}$/),
        });
        expect(mocks.userModel.findOneAndUpdate).toHaveBeenCalledWith(
          {
            _id: new Types.ObjectId(VALID_USER_ID),
            wallet_frozen: { $ne: true },
            merged_into_user_id: null,
          },
          { $inc: { withdraw_lock_seq: 1 } },
          { session: expect.anything() },
        );
      },
    );

    it('createManualWithdrawRequest > given a concurrent duplicate (Mongo 11000) > then surfaces HTTP 409 one-at-a-time error', async () => {
      // The partial unique index rejects a second pending manual request; the
      // service must translate the raw 11000 into a user-facing 409, not 500.
      mocks.userModel.findOne.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
        email: 'member@gogocash.co',
      });
      mocks.userModel.findOneAndUpdate.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
      });
      jest
        .spyOn(mocks.service, 'checkWithdraw')
        .mockResolvedValue({ netAmount: 100 } as never);
      mocks.withdrawModel.create.mockRejectedValue({ code: 11000 });

      await expect(
        mocks.service.createManualWithdrawRequest(
          { ...dto, amount: 50 },
          VALID_USER_ID,
          'manual-idem-concurrent',
        ),
      ).rejects.toMatchObject({ status: 409 });
    });
  });

  // ---------------------------------------------------------------------------
  // #4661: the manual MiniPay payout wallet. A MiniPay sign-up is paid only to
  // its MiniPay sign-in wallet unless it just proved it is them (#4417); such a
  // payout waits out a cool-down before an admin may mark it paid.
  // ---------------------------------------------------------------------------
  describe('#4661 manual payout wallet', () => {
    const STEP_UP_ENV = 'ADD_SIGN_IN_STEP_UP_ENABLED';
    const OTHER_WALLET = '0x' + 'c'.repeat(40);
    const DRIFTED_ADDRESS = '0x' + 'd'.repeat(40);
    // The founder's 72 hours (PAYOUT_WALLET_COOLDOWN_MS).
    const COOLDOWN_MS = 72 * 60 * 60 * 1000;
    const usdLane = {
      fee_withdraw_usd: 1,
      minimum_withdraw_usd: 5,
      withdraw_regions: [
        {
          countryCode: 'VN',
          currency: 'USD',
          feeWithdraw: 1,
          minimumWithdraw: 5,
        },
      ],
    };
    let savedStepUp: string | undefined;

    beforeEach(() => {
      savedStepUp = process.env[STEP_UP_ENV];
      delete process.env[STEP_UP_ENV];
      mocks.feeRateModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue(usdLane),
      });
    });

    afterEach(() => {
      if (savedStepUp === undefined) delete process.env[STEP_UP_ENV];
      else process.env[STEP_UP_ENV] = savedStepUp;
    });

    const stepUpOn = () => {
      process.env[STEP_UP_ENV] = '1';
    };

    /** A MiniPay sign-up: id_firebase names its wallet, and address still does. */
    const miniPayMember = (extra: Record<string, unknown> = {}) => ({
      _id: new Types.ObjectId(VALID_USER_ID),
      email: 'member@gogocash.co',
      username: 'MiniPay 0xaaaa',
      id_firebase: SIGN_IN_WALLET_ID,
      address: VALID_ADDRESS,
      ...extra,
    });

    /** A LINE sign-up on the stablecoin lane: no MiniPay sign-in wallet. */
    const lineMember = () => ({
      _id: new Types.ObjectId(VALID_USER_ID),
      email: 'member@gogocash.co',
      username: 'line member',
      id_firebase: 'line_U123',
      provider: 'line',
      address: '',
    });

    const arrangeManual = (user: Record<string, unknown>) => {
      mocks.userModel.findOne.mockResolvedValue(user);
      mocks.userModel.findOneAndUpdate.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
      });
      mocks.withdrawModel.findOne.mockReturnValue(queryResult(null));
      jest
        .spyOn(mocks.service, 'checkWithdraw')
        .mockResolvedValue({ netAmount: 100 } as never);
      mocks.withdrawModel.create.mockImplementation(
        async (rows: Array<Record<string, unknown>>) => [
          { _id: new Types.ObjectId(VALID_WITHDRAW_ID), ...rows[0] },
        ],
      );
    };

    const requestManual = (
      address: string,
      key: string,
      reauthProof?: string,
    ) =>
      mocks.service.createManualWithdrawRequest(
        {
          address,
          currency: 'USDT',
          amount: 50,
          ...(reauthProof ? { reauth_proof: reauthProof } : {}),
        } as never,
        VALID_USER_ID,
        key,
      );

    const persistedRow = () =>
      mocks.withdrawModel.create.mock.calls[0][0][0] as Record<string, unknown>;

    const issueProof = async (
      options: { userId?: string; purpose?: string; now?: Date } = {},
    ) => {
      const userId = options.userId ?? VALID_USER_ID;
      const { proof } = await mocks.reauthProofs.issue({
        userId,
        purpose: (options.purpose ?? 'payout_wallet') as never,
        method: 'password',
        subject: userId,
        now: options.now,
      });
      return proof;
    };

    const proofStatuses = () =>
      mocks.reauthProofModel.rows.map((row) => row.status);

    const refusedWith = (status: number, code: string) => ({
      status,
      response: expect.objectContaining({ code }),
    });

    it('PIN (#4661): createManualWithdrawRequest > given a MiniPay sign-up paid to its sign-in wallet with step-up off > then it is created as before and no proof is read', async () => {
      arrangeManual(miniPayMember());

      await expect(
        requestManual(VALID_ADDRESS, 'wallet-pin-off'),
      ).resolves.toMatchObject({ success: true, reused: false });

      expect(mocks.withdrawModel.create).toHaveBeenCalledTimes(1);
      expect(persistedRow().address).toBe(VALID_ADDRESS);
      expect(mocks.reauthProofModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('PIN (#4661): createManualWithdrawRequest > given its sign-in wallet in another letter case with step-up on and no proof > then it is created as before', async () => {
      stepUpOn();
      arrangeManual(miniPayMember());

      await expect(
        requestManual('0x' + 'A'.repeat(40), 'wallet-pin-on'),
      ).resolves.toMatchObject({ success: true, reused: false });

      expect(mocks.withdrawModel.create).toHaveBeenCalledTimes(1);
      expect(mocks.reauthProofModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('#4661: createManualWithdrawRequest > given the sign-in wallet > then the row records payout_address_differs_from_signin_wallet false and no step-up fields', async () => {
      arrangeManual(miniPayMember());

      await requestManual(VALID_ADDRESS, 'wallet-flag-false');

      expect(persistedRow()).toMatchObject({
        payout_address_differs_from_signin_wallet: false,
      });
      expect(persistedRow()).not.toHaveProperty('payout_wallet_step_up_method');
      expect(persistedRow()).not.toHaveProperty(
        'payout_wallet_cooldown_ends_at',
      );
    });

    it('#4661: createManualWithdrawRequest > given another wallet with step-up off > then 403 PAYOUT_WALLET_NOT_SIGN_IN_WALLET before the lock, and nothing is reserved or notified', async () => {
      arrangeManual(miniPayMember());

      await expect(
        requestManual(OTHER_WALLET, 'wallet-other-off'),
      ).rejects.toMatchObject(
        refusedWith(403, 'PAYOUT_WALLET_NOT_SIGN_IN_WALLET'),
      );
      expect(mocks.userModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
      expect(mocks.notifications.dispatch).not.toHaveBeenCalled();
    });

    it('#4661: createManualWithdrawRequest > given another wallet and a valid proof with step-up off > then it is refused and the proof is not spent', async () => {
      arrangeManual(miniPayMember());
      const proof = await issueProof();

      await expect(
        requestManual(OTHER_WALLET, 'wallet-other-off-proof', proof),
      ).rejects.toMatchObject(
        refusedWith(403, 'PAYOUT_WALLET_NOT_SIGN_IN_WALLET'),
      );
      expect(proofStatuses()).toEqual(['issued']);
      expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
    });

    it('#4661: createManualWithdrawRequest > given another wallet with step-up on and no proof > then 400 PAYOUT_WALLET_PROOF_REQUIRED before the lock', async () => {
      stepUpOn();
      arrangeManual(miniPayMember());

      await expect(
        requestManual(OTHER_WALLET, 'wallet-no-proof'),
      ).rejects.toMatchObject(refusedWith(400, 'PAYOUT_WALLET_PROOF_REQUIRED'));
      expect(mocks.userModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
    });

    it('#4661: createManualWithdrawRequest > given another wallet with step-up on and a stale proof > then 400 PAYOUT_WALLET_PROOF_REQUIRED and the proof stays unspent', async () => {
      stepUpOn();
      arrangeManual(miniPayMember());
      // Issued 11 minutes ago: past the 10-minute proof life (REAUTH_PROOF_TTL_MS).
      const proof = await issueProof({
        now: new Date(Date.now() - 11 * 60_000),
      });

      await expect(
        requestManual(OTHER_WALLET, 'wallet-stale-proof', proof),
      ).rejects.toMatchObject(refusedWith(400, 'PAYOUT_WALLET_PROOF_REQUIRED'));
      expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
      expect(proofStatuses()).toEqual(['issued']);
    });

    // #5862 P-L3: the refusal's log line names the member by the last 6
    // characters of the id (`userRef`), never the full ObjectId, since the
    // log export forwards it.
    it('#5862: createManualWithdrawRequest > given a refused proof > then the warning carries userRef and never the full member id', async () => {
      stepUpOn();
      arrangeManual(miniPayMember());
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      try {
        const proof = await issueProof({
          now: new Date(Date.now() - 11 * 60_000),
        });
        await expect(
          requestManual(OTHER_WALLET, 'wallet-log-ref', proof),
        ).rejects.toMatchObject(
          refusedWith(400, 'PAYOUT_WALLET_PROOF_REQUIRED'),
        );
        const lines = warn.mock.calls.map((call) => String(call[0]));
        const refusal = lines.find((line) =>
          line.startsWith('Manual payout to another wallet refused'),
        );
        expect(refusal).toContain(`userRef=${VALID_USER_ID.slice(-6)}`);
        expect(lines.join('\n')).not.toContain(VALID_USER_ID);
      } finally {
        warn.mockRestore();
      }
    });

    it.each([
      ['another purpose', { purpose: 'social_link' }],
      ['another member', { userId: new Types.ObjectId().toString() }],
    ] as const)(
      '#4661: createManualWithdrawRequest > given another wallet with step-up on and a proof for %s > then it is refused and that proof is not spent',
      async (_what, options) => {
        stepUpOn();
        arrangeManual(miniPayMember());
        const proof = await issueProof(options);

        await expect(
          requestManual(OTHER_WALLET, 'wallet-wrong-proof', proof),
        ).rejects.toMatchObject(
          refusedWith(400, 'PAYOUT_WALLET_PROOF_REQUIRED'),
        );
        expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
        expect(proofStatuses()).toEqual(['issued']);
      },
    );

    it('#4661: createManualWithdrawRequest > given another wallet with step-up on and a proof issued before the last sign-out everywhere > then it is refused', async () => {
      stepUpOn();
      arrangeManual(
        miniPayMember({ sessions_revoked_at: new Date(Date.now() - 60_000) }),
      );
      const proof = await issueProof({
        now: new Date(Date.now() - 5 * 60_000),
      });

      await expect(
        requestManual(OTHER_WALLET, 'wallet-revoked-proof', proof),
      ).rejects.toMatchObject(refusedWith(400, 'PAYOUT_WALLET_PROOF_REQUIRED'));
      expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
    });

    it('#4661: createManualWithdrawRequest > given another wallet with step-up on and a fresh payout_wallet proof > then it is created, flagged, starts the cool-down and spends the proof once', async () => {
      stepUpOn();
      arrangeManual(miniPayMember());
      const proof = await issueProof();
      const before = Date.now();

      await expect(
        requestManual(OTHER_WALLET, 'wallet-proven', proof),
      ).resolves.toMatchObject({ success: true, reused: false });
      const after = Date.now();

      const row = persistedRow();
      expect(row).toMatchObject({
        address: OTHER_WALLET,
        payout_address_differs_from_signin_wallet: true,
        payout_wallet_step_up_method: 'password',
      });
      const endsAt = (row.payout_wallet_cooldown_ends_at as Date).getTime();
      expect(endsAt).toBeGreaterThanOrEqual(before + COOLDOWN_MS);
      expect(endsAt).toBeLessThanOrEqual(after + COOLDOWN_MS);
      expect(proofStatuses()).toEqual(['consumed']);

      // Single use: the same proof cannot name the wallet again.
      await expect(
        requestManual(OTHER_WALLET, 'wallet-proven-again', proof),
      ).rejects.toMatchObject(refusedWith(400, 'PAYOUT_WALLET_PROOF_REQUIRED'));
      expect(mocks.withdrawModel.create).toHaveBeenCalledTimes(1);
    });

    it('#4661: createManualWithdrawRequest > given a MiniPay sign-up whose stored address names another wallet > then even its sign-in wallet is refused while step-up is off (the #4655 rule)', async () => {
      arrangeManual(miniPayMember({ address: DRIFTED_ADDRESS }));

      await expect(
        requestManual(VALID_ADDRESS, 'wallet-drifted'),
      ).rejects.toMatchObject(
        refusedWith(403, 'PAYOUT_WALLET_NOT_SIGN_IN_WALLET'),
      );
      expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
    });

    it('#4661: createManualWithdrawRequest > given an account that does not sign in with a MiniPay wallet > then it is created as before, flagged for the admin, with no cool-down and no proof read', async () => {
      arrangeManual(lineMember());

      await expect(
        requestManual(OTHER_WALLET, 'wallet-line'),
      ).resolves.toMatchObject({ success: true, reused: false });

      expect(persistedRow()).toMatchObject({
        address: OTHER_WALLET,
        payout_address_differs_from_signin_wallet: true,
      });
      expect(persistedRow()).not.toHaveProperty(
        'payout_wallet_cooldown_ends_at',
      );
      expect(mocks.reauthProofModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    const manualRow = (extra: Record<string, unknown> = {}) => ({
      _id: VALID_WITHDRAW_ID,
      user_id: new Types.ObjectId(VALID_USER_ID),
      address: VALID_ADDRESS,
      amount_net: 50,
      chain: 'CELO',
      currency: 'USDT',
      method: 'minipay_manual',
      withdraw_mode: 'manual',
      status: 'pending',
      ...extra,
    });
    const arrangePayable = () => {
      const evidence = jest
        .spyOn(mocks.service, 'assertManualPayoutEvidence')
        .mockResolvedValue(undefined);
      mocks.userModel.findOneAndUpdate.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
      });
      mocks.withdrawModel.findOne.mockReturnValue(queryResult(null));
      mocks.withdrawModel.findOneAndUpdate.mockResolvedValue(
        manualRow({
          status: 'paid',
          tx_hash: VALID_TX_HASH,
          paid_at: new Date(),
        }),
      );
      return evidence;
    };
    const pay = () =>
      mocks.service.markWithdrawPaid(
        VALID_WITHDRAW_ID,
        manualPaidDto(),
        adminActor('admin-99'),
      );

    it('#4661: markWithdrawPaid > given a payout to another wallet inside its cool-down > then 409 PAYOUT_WALLET_COOLDOWN before the receipt check or any write', async () => {
      const evidence = arrangePayable();
      mocks.withdrawModel.findById.mockResolvedValue(
        manualRow({
          payout_address_differs_from_signin_wallet: true,
          payout_wallet_step_up_method: 'password',
          payout_wallet_cooldown_ends_at: new Date(Date.now() + 60 * 60_000),
        }),
      );

      await expect(pay()).rejects.toMatchObject(
        refusedWith(409, 'PAYOUT_WALLET_COOLDOWN'),
      );
      expect(evidence).not.toHaveBeenCalled();
      expect(mocks.withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(mocks.adminActivity.appendRequired).not.toHaveBeenCalled();
    });

    it('#4661: markWithdrawPaid > given a cool-down end that is not a date > then it is refused the same way (fail closed)', async () => {
      const evidence = arrangePayable();
      mocks.withdrawModel.findById.mockResolvedValue(
        manualRow({ payout_wallet_cooldown_ends_at: 'not-a-date' }),
      );

      await expect(pay()).rejects.toMatchObject(
        refusedWith(409, 'PAYOUT_WALLET_COOLDOWN'),
      );
      expect(evidence).not.toHaveBeenCalled();
    });

    it('PIN (#4661): markWithdrawPaid > given a payout to another wallet after its cool-down > then it is marked paid', async () => {
      arrangePayable();
      mocks.withdrawModel.findById.mockResolvedValue(
        manualRow({
          payout_address_differs_from_signin_wallet: true,
          payout_wallet_step_up_method: 'password',
          payout_wallet_cooldown_ends_at: new Date(Date.now() - 1_000),
        }),
      );

      await expect(pay()).resolves.toMatchObject({ success: true });
    });

    const arrangeLegacy = (user: Record<string, unknown>) => {
      mocks.userModel.findOne.mockResolvedValue(user);
      mocks.userModel.findOneAndUpdate.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
      });
      jest.spyOn(mocks.service, 'checkWithdraw').mockResolvedValue({
        data: [{ conversion_id: 1 }],
        netAmount: 1000,
        netAmountTHB: 1000,
      } as never);
      jest
        .spyOn(mocks.service, 'checkWithdrawMyCashback')
        .mockResolvedValue({ availableTHB: 0, availableUSD: 0 } as never);
      mocks.withdrawModel.create.mockResolvedValue([{ _id: 'w1' }]);
      mocks.withdrawModel.findOne.mockReturnValue(queryResult(null));
      mocks.withdrawModel.findOneAndUpdate.mockResolvedValue({
        _id: 'w1',
        status: 'pending',
        tx_hash_record: '0xrecord',
      });
      return jest
        .spyOn(mocks.service, 'createRecordOnChain')
        .mockResolvedValue('0xrecord' as never);
    };
    const legacyWithdraw = (address: string, key: string) =>
      mocks.service.create(
        {
          address,
          amount_net: 10,
          amount_total: 10,
          currency: 'USD',
          chain: 137,
          conversion_ids: [1],
        } as never,
        VALID_USER_ID,
        key,
      );

    it.each([
      ['a MiniPay sign-up naming another wallet', () => miniPayMember()],
      ['an account with no MiniPay sign-in wallet', () => lineMember()],
    ] as const)(
      '#4661: create (legacy POST /withdraw) > given %s and no active authorization > then 403 PAYOUT_WALLET_NOT_SIGN_IN_WALLET and nothing is reserved or recorded on chain',
      async (_what, user) => {
        const onChain = arrangeLegacy(user());

        await expect(
          legacyWithdraw(OTHER_WALLET, 'legacy-other'),
        ).rejects.toMatchObject(
          refusedWith(403, 'PAYOUT_WALLET_NOT_SIGN_IN_WALLET'),
        );
        expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
        expect(onChain).not.toHaveBeenCalled();
      },
    );

    it('PIN (#4661): create (legacy POST /withdraw) > given a MiniPay sign-up naming its own sign-in wallet > then the reservation is created as before', async () => {
      arrangeLegacy(miniPayMember());

      await legacyWithdraw(VALID_ADDRESS, 'legacy-own');

      expect(mocks.withdrawModel.create).toHaveBeenCalledTimes(1);
      expect(mocks.withdrawModel.create.mock.calls[0][0][0].address).toBe(
        VALID_ADDRESS,
      );
    });

    it('PIN (#4661): createBankTransfer > given a MiniPay sign-up with step-up off > then the bank withdrawal is created as before, with none of the payout-wallet fields', async () => {
      mocks.userModel.findOne.mockResolvedValue(
        miniPayMember({ username: 'alice' }),
      );
      mocks.userModel.findOneAndUpdate.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
      });
      mocks.feeRateModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue({
          minimum_withdraw_thb: 50,
          minimum_withdraw_usd: 5,
          fee_withdraw_thb: 20,
          fee_withdraw_usd: 1,
        }),
      });
      jest
        .spyOn(mocks.service, 'checkWithdraw')
        .mockResolvedValue({ netAmount: 40, netAmountTHB: 1234.567 } as never);
      mocks.withdrawModel.findOne.mockReturnValue(queryResult(null));
      mocks.withdrawModel.find.mockReturnValue(queryResult([]));
      mocks.withdrawModel.create.mockImplementation(
        async (rows: Array<Record<string, unknown>>) => [
          { _id: new Types.ObjectId(VALID_WITHDRAW_ID), ...rows[0] },
        ],
      );

      await mocks.service.createBankTransfer(
        {
          account_name: 'Alice',
          account_number: '0012345678',
          bank_name: 'KBANK',
          amount_net: 1234.56,
          amount_total: 1234.56,
          currency: 'THB',
        } as never,
        VALID_USER_ID,
        'idem-bank-minipay-member',
      );

      const row = mocks.withdrawModel.create.mock.calls[0][0][0];
      expect(row).toMatchObject({ method: 'bank_transfer' });
      expect(row).not.toHaveProperty(
        'payout_address_differs_from_signin_wallet',
      );
      expect(row).not.toHaveProperty('payout_wallet_cooldown_ends_at');
    });
  });

  // ---------------------------------------------------------------------------
  // create / createBankTransfer — server-side balance gate (V-2).
  //
  // Both endpoints persisted `amount_net` straight from the client with NO
  // balance check (the manual path above is the reference gate). A user could
  // request a payout larger than their reconciled balance, forging a withdrawal
  // record that the admin-paid bank-transfer/manual flows treat as owed funds.
  // The gate re-derives the available balance server-side via checkWithdraw
  // (currency-aware: THB -> netAmountTHB, USD/USDT/USDC -> netAmount) and
  // refuses anything above it, before any on-chain call or DB write.
  // ---------------------------------------------------------------------------
  // Regression: the per-currency reporting reducers in listCheckWithdrawNew key
  // off the RAW stored `withdraw.currency` and branch on 'USD' | 'USDT' | 'USDC'
  // | 'CUSD'. Anything that misses those branches falls through to
  // convertCurrencyThb -> fetchRate, which asks exchangerate-api for a fiat base.
  // "cUSD" is not a fiat code, so the lookup throws 503 and takes the whole
  // withdraw summary down — for every currency, not just cUSD. That endpoint
  // backs both the customer withdraw screen and the admin per-user ledger, so a
  // single mixed-case row was enough to break them.
  // Owner, 2026-10-23: wallet history rows show each brand's logo. The list
  // already joins the conversion's offer for its display name, so it hands the
  // app that offer's card logo as well, picked by the same rule as brand cards.
  describe('listCheckWithdrawNew brand logos (wallet history)', () => {
    beforeEach(() => {
      resetFxRatesCacheForTests();
      jest.spyOn(global, 'fetch' as never).mockResolvedValue({
        ok: true,
        json: async () => ({ rates: { THB: 36.5, USD: 0.0274 } }),
      } as never);
    });

    it('listCheckWithdrawNew > given a shop purchase, a minted payout and a banner-only shop > then only the shop row carries a logo and no raw media leaks', async () => {
      mocks.userModel.findOne.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
        email: 'member@gogocash.co',
      });
      mocks.feeRateModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue({ max_cap: 5, system: 30 }),
      });
      mocks.conversionModel.aggregate.mockReturnValue({
        exec: jest.fn().mockResolvedValue([
          {
            _id: 'shop',
            conversion_status: 'approved',
            currency: 'THB',
            payoutNew: 10,
            offer_name: 'Lazada',
            offer_media: {
              logo_desktop: ' https://cdn.example/lazada-square.png ',
              banner: 'https://cdn.example/lazada-cover.png',
            },
          },
          {
            _id: 'quest',
            conversion_status: 'approved',
            currency: 'THB',
            payoutNew: 5,
            offer_name: 'reward_conversion_quest',
            merchant_id: 0,
          },
          {
            _id: 'cover-only',
            conversion_status: 'pending',
            currency: 'THB',
            payoutNew: 3,
            offer_name: "Lotus's",
            offer_media: {
              logo_desktop: 'https://cdn.example/lotus-cover.png?v=2',
              banner: 'https://cdn.example/lotus-cover.png',
            },
          },
        ]),
      });
      mocks.userMyCashbackModel.findById.mockReturnValue({
        lean: jest.fn().mockResolvedValue(null),
      });
      mocks.withdrawModel.find.mockReturnValue({
        sort: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue([]),
        }),
      });

      const result = await mocks.service.listCheckWithdrawNew(VALID_USER_ID);

      const items = Object.values(
        result.data as Record<string, { items: Record<string, unknown>[] }>,
      ).flatMap((group) => group.items);
      const byId = Object.fromEntries(
        items.map((item) => [String(item._id), item]),
      );
      expect(byId.shop.offer_logo).toBe(
        'https://cdn.example/lazada-square.png',
      );
      expect(byId.quest.offer_logo).toBeNull();
      // Its only "logo" is a copy of the cover art, which is not a brand mark.
      expect(byId['cover-only'].offer_logo).toBeNull();
      expect(items.some((item) => 'offer_media' in item)).toBe(false);

      const listPipeline = mocks.conversionModel.aggregate.mock.calls
        .map((call: unknown[]) => call[0] as Record<string, any>[])
        .find((pipeline: Record<string, any>[]) =>
          pipeline.some((stage) => stage.$project?.offer_name_display),
        );
      const project = listPipeline!.find(
        (stage) => stage.$project?.offer_name_display,
      )!.$project;
      expect(project.offer_media).toEqual({
        logo_desktop: '$offer.logo_desktop',
        logo_mobile: '$offer.logo_mobile',
        logo_circle: '$offer.logo_circle',
        logo: '$offer.logo',
        banner: '$offer.banner',
        banner_mobile: '$offer.banner_mobile',
      });
    });
  });

  describe('CUSD reporting currency normalisation', () => {
    // These tests prove the peg is resolved locally; the USD -> THB step that
    // follows must not depend on the live FX provider, or a provider outage
    // fails CI on every PR. A fixed rate keeps them offline and deterministic.
    beforeEach(() => {
      resetFxRatesCacheForTests();
      jest.spyOn(global, 'fetch' as never).mockResolvedValue({
        ok: true,
        json: async () => ({ rates: { THB: 36.5, USD: 0.0274 } }),
      } as never);
    });

    it('listCheckWithdrawNew > given a cUSD withdrawal row > then the summary still resolves instead of 503ing', async () => {
      mocks.userModel.findOne.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
        email: 'member@gogocash.co',
      });
      mocks.feeRateModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue({ max_cap: 5, system: 30 }),
      });
      mocks.conversionModel.aggregate.mockReturnValue({
        exec: jest.fn().mockResolvedValue([]),
      });
      mocks.userMyCashbackModel.findById.mockReturnValue({
        lean: jest.fn().mockResolvedValue(null),
      });
      // Mixed-case row, as written before currencies were normalised on write.
      mocks.withdrawModel.find.mockReturnValue({
        sort: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue([
            {
              _id: new Types.ObjectId(),
              status: 'pending',
              currency: 'cUSD',
              amount_net: 25,
              amount_total: 25,
              method: 'minipay_manual',
              chain: 'CELO',
              withdraw_mode: 'manual',
            },
          ]),
        }),
      });

      // Must RESOLVE. Asserting only "the FX converter was never called with
      // CUSD" is a false green: if the method rejects before the reducers, the
      // spy is empty and the assertion passes vacuously. This test did exactly
      // that on the first attempt.
      // Before the peg fix this rejected with
      // "Currency conversion temporarily unavailable (CUSD)" — a 503 that took
      // the whole summary down, for every currency on the account, not just cUSD.
      await expect(
        mocks.service.listCheckWithdrawNew(VALID_USER_ID),
      ).resolves.toBeDefined();
    });

    it.each(['USDT', 'USDC', 'CUSD', 'cUSD'] as const)(
      'convertCurrencyThb > given USD-pegged %s > then resolves the peg locally, never as an upstream FX base',
      async (currency) => {
        // Verified against the live provider 2026-07-28: /latest/USDT and
        // /latest/USDC silently answer with base USD, but /latest/CUSD is a 404
        // -> fetchRate throws -> 503. Do not rely on that aliasing.
        const fetchSpy = jest.spyOn(global, 'fetch');

        const result = await mocks.service.convertCurrencyThb(currency, 10);

        expect(result.amount).not.toBeNull();
        for (const call of fetchSpy.mock.calls) {
          expect(String(call[0])).not.toMatch(/latest\/(USDT|USDC|CUSD)$/i);
        }
      },
    );
  });

  /*
   * #3113 slice D, founder decision Q2 (2026-10-03). A returned transfer gives
   * the money back and asks the member to fix the payout method. Until they
   * do, the account the bank refused cannot receive a new bank withdrawal; the
   * member's correction marks the return fixed without touching the money.
   */
  describe('returned bank transfer (#3113)', () => {
    const RETURNED_METHOD_ID = new Types.ObjectId().toString();
    const bankBody = {
      account_name: 'Alice',
      account_number: '0012345678',
      amount_net: 500,
      amount_total: 0,
      bank_name: 'KBANK',
      currency: 'USD',
    };

    const arrangeBankCreate = () => {
      const userId = new Types.ObjectId(VALID_USER_ID);
      mocks.userModel.findOne.mockResolvedValue({
        _id: userId,
        username: 'alice',
        market: 'TH',
      });
      mocks.userModel.findOneAndUpdate.mockResolvedValue({ _id: userId });
      mocks.feeRateModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue({
          minimum_withdraw_thb: 100,
          minimum_withdraw_usd: 5,
          fee_withdraw_thb: 20,
          fee_withdraw_usd: 1,
        }),
      });
      jest
        .spyOn(mocks.service, 'checkWithdraw')
        .mockResolvedValue({ netAmount: 1_000, netAmountTHB: 35_000 } as never);
      jest
        .spyOn(mocks.service, 'checkWithdrawMyCashback')
        .mockResolvedValue({ availableTHB: 0, availableUSD: 0 } as never);
      mocks.withdrawModel.findOne.mockReturnValue(queryResult(null));
      mocks.withdrawModel.create.mockResolvedValue([
        { _id: new Types.ObjectId(), amount_net: 500, withdraw_fee_final: 1 },
      ]);
    };

    // Reads a stored withdraw row the way Mongo would for the filters these
    // lookups use: exact status, `parent_withdraw_id: null` (null or absent)
    // and an exact `account_number` `$in`.
    const mongoMatches = (
      row: Record<string, unknown>,
      filter: Record<string, unknown> = {},
    ) => {
      if (filter.status !== undefined && row.status !== filter.status) {
        return false;
      }
      if (
        filter.parent_withdraw_id === null &&
        row.parent_withdraw_id != null
      ) {
        return false;
      }
      const accountIn = (filter.account_number as { $in?: unknown[] })?.$in;
      if (accountIn && !accountIn.includes(row.account_number)) return false;
      return true;
    };
    const storeRows = (rows: Array<Record<string, unknown>>) => {
      mocks.withdrawModel.find.mockImplementation(
        (filter: Record<string, unknown>) =>
          queryResult(rows.filter((row) => mongoMatches(row, filter))),
      );
    };
    const returnedParent = (accountNumber: string) => ({
      _id: new Types.ObjectId(),
      user_id: new Types.ObjectId(VALID_USER_ID),
      method: 'bank_transfer',
      status: 'returned',
      account_number: accountNumber,
      account_name: 'Alice',
      bank_name: 'KBANK',
      payout_correction_fields: ['account_number'],
      return_fixed_at: null,
    });

    it('createBankTransfer > given an unfixed returned transfer to the same account > then it is refused before anything is reserved', async () => {
      arrangeBankCreate();
      storeRows([returnedParent('0012345678')]);

      await expect(
        mocks.service.createBankTransfer(
          bankBody as never,
          VALID_USER_ID,
          'idem-returned-1',
        ),
      ).rejects.toMatchObject({
        status: 409,
        response: expect.objectContaining({
          code: 'PAYOUT_ACCOUNT_RETURNED',
        }),
      });

      expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
      const [filter] = mocks.withdrawModel.find.mock.calls.find(
        ([candidate]: [Record<string, unknown>]) =>
          candidate?.status === 'returned',
      );
      expect(filter.user_id.toString()).toBe(VALID_USER_ID);
      expect(filter).toMatchObject({
        method: 'bank_transfer',
        status: 'returned',
        return_fixed_at: null,
        parent_withdraw_id: null,
      });
    });

    // The snapshot keeps what the member typed, so the same account can be
    // stored with separators and requested without them, or the reverse.
    it.each([
      ['stored with separators and requested without', '001-234-5678'],
      ['stored with spaces and requested without', '001 234 5678'],
      ['stored with dots and requested without', '001.234.5678'],
      ['stored with en dashes and requested without', '001\u2013234\u20135678'],
      [
        'stored in full-width digits and requested in ASCII',
        '\uFF10\uFF10\uFF11\uFF12\uFF13\uFF14\uFF15\uFF16\uFF17\uFF18',
      ],
      // Fail closed: a Thai digit is a digit, not a separator to drop.
      ['stored with a Thai digit and requested in ASCII', '001234567\u0E58'],
      [
        'stored in Thai digits and requested in ASCII',
        '\u0E50\u0E50\u0E51\u0E52\u0E53\u0E54\u0E55\u0E56\u0E57\u0E58',
      ],
      [
        'stored in Arabic-Indic digits and requested in ASCII',
        '\u0660\u0660\u0661\u0662\u0663\u0664\u0665\u0666\u0667\u0668',
      ],
    ])(
      'createBankTransfer > given the returned account %s > then it is still refused',
      async (_label, storedNumber) => {
        arrangeBankCreate();
        storeRows([returnedParent(storedNumber)]);

        await expect(
          mocks.service.createBankTransfer(
            bankBody as never,
            VALID_USER_ID,
            'idem-returned-digits',
          ),
        ).rejects.toMatchObject({
          status: 409,
          response: expect.objectContaining({
            code: 'PAYOUT_ACCOUNT_RETURNED',
          }),
        });

        expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
      },
    );

    it('createBankTransfer > given the returned account stored plainly and requested with separators > then it is refused', async () => {
      arrangeBankCreate();
      storeRows([returnedParent('0012345678')]);

      await expect(
        mocks.service.createBankTransfer(
          { ...bankBody, account_number: '001-234-5678' } as never,
          VALID_USER_ID,
          'idem-returned-typed',
        ),
      ).rejects.toMatchObject({ status: 409 });

      expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
    });

    it('createBankTransfer > given the returned account stored in ASCII and requested with a Thai digit > then it is refused', async () => {
      arrangeBankCreate();
      storeRows([returnedParent('0012345678')]);

      await expect(
        mocks.service.createBankTransfer(
          { ...bankBody, account_number: '001234567\u0E58' } as never,
          VALID_USER_ID,
          'idem-returned-thai',
        ),
      ).rejects.toMatchObject({
        status: 409,
        response: expect.objectContaining({
          code: 'PAYOUT_ACCOUNT_RETURNED',
        }),
      });

      expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
    });

    // PromptPay phone ids: the app saves the 9-digit code a member types, so
    // the returned snapshot and the new request can hold the same phone with
    // and without the leading 0.
    it.each([
      [
        'stored as the 9-digit code and requested as the mobile',
        '812345678',
        '0812345678',
      ],
      [
        'stored as the mobile and requested as the 9-digit code',
        '0812345678',
        '812345678',
      ],
      [
        'stored as the mobile and requested with +66',
        '0812345678',
        '+66812345678',
      ],
      [
        'stored with +66 and requested as the mobile',
        '+66 81 234 5678',
        '0812345678',
      ],
      [
        'stored as the 9-digit code and requested with +66',
        '812345678',
        '+66 81-234-5678',
      ],
    ])(
      'createBankTransfer > given a returned PromptPay phone %s > then it is refused',
      async (_label, stored, requested) => {
        arrangeBankCreate();
        storeRows([
          { ...returnedParent(stored), bank_name: 'PromptPay (Phone)' },
        ]);

        await expect(
          mocks.service.createBankTransfer(
            {
              ...bankBody,
              account_number: requested,
              bank_name: 'PromptPay (Phone)',
            } as never,
            VALID_USER_ID,
            'idem-returned-promptpay',
          ),
        ).rejects.toMatchObject({
          status: 409,
          response: expect.objectContaining({
            code: 'PAYOUT_ACCOUNT_RETURNED',
          }),
        });

        expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
      },
    );

    // Fail closed (#3113): the account key drops every non-digit, so a letter
    // that looks like a digit ('O' for 0, 'l' for 1) would key the returned
    // account as a different one. With a return outstanding, an account
    // number holding anything but digits and typed separators is refused.
    it.each([
      ['a capital O for the zero', '0012345678', 'O012345678'],
      ['a lower-case l for the one', '1234567890', 'l234567890'],
      ['a plus that is not a leading +66', '0012345678', '001+2345678'],
      ['an unrelated return and a capital O', '5555555555', 'O012345678'],
    ])(
      'createBankTransfer > given an unfixed return and an account number with %s > then it is refused',
      async (_label, returned, requested) => {
        arrangeBankCreate();
        storeRows([returnedParent(returned)]);

        await expect(
          mocks.service.createBankTransfer(
            { ...bankBody, account_number: requested } as never,
            VALID_USER_ID,
            'idem-returned-lookalike',
          ),
        ).rejects.toMatchObject({
          status: 409,
          response: expect.objectContaining({
            code: 'PAYOUT_ACCOUNT_RETURNED',
          }),
        });

        expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
      },
    );

    it('createBankTransfer > given an unfixed return to another account and a PromptPay phone written with +66 > then the withdrawal is created', async () => {
      arrangeBankCreate();
      storeRows([returnedParent('5555555555')]);

      await mocks.service.createBankTransfer(
        {
          ...bankBody,
          account_number: '+66 81 234 5678',
          bank_name: 'PromptPay (Phone)',
        } as never,
        VALID_USER_ID,
        'idem-returned-plus66',
      );

      expect(mocks.withdrawModel.create).toHaveBeenCalledTimes(1);
    });

    it('createBankTransfer > given a returned bank account and a request to a PromptPay phone with the same digits but the leading 0 > then it is refused', async () => {
      arrangeBankCreate();
      storeRows([returnedParent('812345678')]);

      await expect(
        mocks.service.createBankTransfer(
          {
            ...bankBody,
            account_number: '0812345678',
            bank_name: 'PromptPay (Phone)',
          } as never,
          VALID_USER_ID,
          'idem-returned-mixed',
        ),
      ).rejects.toMatchObject({ status: 409 });

      expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
    });

    it('createBankTransfer > given a returned bank account and another bank account missing only its leading 0 > then they are different accounts and the withdrawal is created', async () => {
      arrangeBankCreate();
      storeRows([returnedParent('812345678')]);

      await mocks.service.createBankTransfer(
        { ...bankBody, account_number: '0812345678' } as never,
        VALID_USER_ID,
        'idem-returned-bank-9',
      );

      expect(mocks.withdrawModel.create).toHaveBeenCalledTimes(1);
    });

    // The parent carries the member's ask; its MyCashback companion is fixed
    // with it. A companion left unfixed must never hold the block on its own.
    it('createBankTransfer > given the only unfixed returned row is a MyCashback companion > then the withdrawal is created', async () => {
      arrangeBankCreate();
      storeRows([
        {
          ...returnedParent('0012345678'),
          parent_withdraw_id: new Types.ObjectId(),
          payout_correction_fields: undefined,
        },
      ]);

      await mocks.service.createBankTransfer(
        bankBody as never,
        VALID_USER_ID,
        'idem-returned-companion',
      );

      expect(mocks.withdrawModel.create).toHaveBeenCalledTimes(1);
    });

    it('createBankTransfer > given an unfixed return to a different account > then the withdrawal is created as before', async () => {
      arrangeBankCreate();
      storeRows([returnedParent('5555555555')]);

      await mocks.service.createBankTransfer(
        bankBody as never,
        VALID_USER_ID,
        'idem-returned-2',
      );

      expect(mocks.withdrawModel.create).toHaveBeenCalledTimes(1);
    });

    describe('correctPayoutDetails on a returned transfer', () => {
      const RETURNED_ID = new Types.ObjectId().toString();
      const returnedRow = {
        _id: new Types.ObjectId(RETURNED_ID),
        user_id: new Types.ObjectId(VALID_USER_ID),
        method: 'bank_transfer',
        status: 'returned',
        account_number: '0000000001',
        account_name: 'Kanapuchr',
        bank_name: 'Krungthai',
        amount_net: 97.87,
        amount_total: 100,
        payout_correction_fields: ['account_number'],
        return_fixed_at: null,
      };
      const correctionBody = {
        account_number: '1234567890',
        account_name: 'Kanapuchr',
        bank_name: 'Krungthai',
      };
      const savedMethods = (methods: Array<Record<string, unknown>>) => {
        mocks.withdrawMethodModel.find.mockReturnValue({
          session: jest.fn().mockReturnValue({
            exec: jest.fn().mockResolvedValue(methods),
          }),
        });
      };
      // Every conditional write succeeds and echoes the row it matched.
      const writesSucceed = () => {
        mocks.withdrawModel.findOneAndUpdate.mockImplementation(
          (filter: { _id: unknown }) => ({
            exec: jest.fn().mockResolvedValue({
              _id: filter._id,
              return_fixed_at: new Date(),
            }),
          }),
        );
        mocks.withdrawMethodModel.updateMany.mockResolvedValue({
          modifiedCount: 1,
        });
      };
      const fixedIds = () =>
        mocks.withdrawModel.findOneAndUpdate.mock.calls.map(
          ([filter]: [{ _id: unknown }]) => String(filter._id),
        );

      it('given a returned row waiting for a fix > then it is marked fixed with no status, amount or snapshot change, and the saved method is updated and unflagged', async () => {
        storeRows([returnedRow]);
        writesSucceed();
        const methodId = new Types.ObjectId();
        savedMethods([
          { _id: methodId, account_no: '0000000001' },
          { _id: new Types.ObjectId(), account_no: '7777777777' },
        ]);

        const result = await mocks.service.correctPayoutDetails(
          VALID_USER_ID,
          correctionBody as never,
        );

        expect(result.data).toMatchObject({
          updated: 0,
          returned_fixed: 1,
          method_updated: true,
        });
        expect(mocks.withdrawModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
        const [filter, update] =
          mocks.withdrawModel.findOneAndUpdate.mock.calls[0];
        expect(filter).toMatchObject({
          status: 'returned',
          method: 'bank_transfer',
          return_fixed_at: null,
        });
        expect(filter.user_id.toString()).toBe(VALID_USER_ID);
        expect(update).toEqual({ $set: { return_fixed_at: expect.any(Date) } });
        const [methodFilter, methodUpdate] =
          mocks.withdrawMethodModel.updateMany.mock.calls[0];
        expect(methodFilter._id.$in).toEqual([methodId]);
        expect(methodFilter.user_id.toString()).toBe(VALID_USER_ID);
        expect(methodUpdate.$set).toMatchObject({
          account_no: '1234567890',
          needs_update_at: null,
          needs_update_reason: null,
        });
      });

      it('given the same flagged account number > then it is refused and nothing is marked fixed', async () => {
        storeRows([returnedRow]);

        await expect(
          mocks.service.correctPayoutDetails(VALID_USER_ID, {
            ...correctionBody,
            account_number: '0000000001',
          } as never),
        ).rejects.toBeInstanceOf(BadRequestException);

        expect(mocks.withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
      });

      it('given the return was fixed concurrently > then the loser is told to refresh', async () => {
        storeRows([returnedRow]);
        mocks.withdrawModel.findOneAndUpdate.mockReturnValue({
          exec: jest.fn().mockResolvedValue(null),
        });

        await expect(
          mocks.service.correctPayoutDetails(
            VALID_USER_ID,
            correctionBody as never,
          ),
        ).rejects.toMatchObject({ status: 409 });
      });

      // Dual payout end to end: the admin returned the parent (only the
      // account name flagged) and its MyCashback half moved with it. The half
      // carries no ask of its own; it must not hold the member to an account
      // number change, and it is marked fixed with its parent.
      it('given a dual payout returned with only the account name flagged > then a new name fixes it and the MyCashback half is marked fixed with its parent', async () => {
        const parent = {
          ...returnedRow,
          payout_correction_fields: ['account_name'],
        };
        const companion = {
          ...returnedRow,
          _id: new Types.ObjectId(),
          parent_withdraw_id: parent._id,
          payout_correction_fields: undefined,
          amount_net: 40,
          amount_total: 40,
        };
        storeRows([parent, companion]);
        writesSucceed();

        const result = await mocks.service.correctPayoutDetails(VALID_USER_ID, {
          ...correctionBody,
          account_number: '0000000001',
          account_name: 'Kanapuchr Srisuk',
        } as never);

        expect(result.data).toMatchObject({ returned_fixed: 1 });
        expect(fixedIds()).toEqual([RETURNED_ID]);
        expect(mocks.withdrawModel.updateMany).toHaveBeenCalledWith(
          {
            user_id: expect.any(Types.ObjectId),
            status: 'returned',
            return_fixed_at: null,
            parent_withdraw_id: { $in: [parent._id] },
          },
          { $set: { return_fixed_at: expect.any(Date) } },
          expect.objectContaining({ session: expect.anything() }),
        );
      });

      // M4: one correction is for one account. A return to another account
      // keeps its own block and its saved method keeps its number.
      it('given a hold and an unrelated returned account > then only the hold is corrected; the other return stays unfixed and its method is not rewritten', async () => {
        const hold = {
          ...returnedRow,
          _id: new Types.ObjectId(),
          status: 'awaiting_payout_details',
          account_number: '0000000001',
        };
        const unrelated = {
          ...returnedRow,
          account_number: '5555555555',
        };
        storeRows([hold, unrelated]);
        writesSucceed();
        const holdMethod = new Types.ObjectId();
        savedMethods([
          { _id: holdMethod, account_no: '0000000001' },
          { _id: new Types.ObjectId(), account_no: '5555555555' },
        ]);

        const result = await mocks.service.correctPayoutDetails(
          VALID_USER_ID,
          correctionBody as never,
        );

        expect(result.data).toMatchObject({ updated: 1, returned_fixed: 0 });
        expect(fixedIds()).toEqual([String(hold._id)]);
        const [methodFilter] =
          mocks.withdrawMethodModel.updateMany.mock.calls[0];
        expect(methodFilter._id.$in).toEqual([holdMethod]);
      });

      // The createBankTransfer block by another door: a held withdrawal moved
      // onto an account whose returned transfer is still unfixed would be paid
      // to the account the bank refused.
      it.each([
        ['written the same way', '5555555555', '5555555555', 'Krungthai'],
        ['written with separators', '555-555-5555', '5555555555', 'Krungthai'],
        [
          'a PromptPay phone returned as the 9-digit code',
          '812345678',
          '0812345678',
          'PromptPay (Phone)',
        ],
      ])(
        'given a hold on one account and an unfixed return to the account it is corrected to, %s > then it is refused with PAYOUT_ACCOUNT_RETURNED and nothing is written',
        async (_label, returnedNumber, correctedNumber, bankName) => {
          const hold = {
            ...returnedRow,
            _id: new Types.ObjectId(),
            status: 'awaiting_payout_details',
            account_number: '1111111111',
          };
          storeRows([
            hold,
            {
              ...returnedRow,
              account_number: returnedNumber,
              bank_name: bankName,
            },
          ]);
          writesSucceed();
          savedMethods([
            { _id: new Types.ObjectId(), account_no: '1111111111' },
            {
              _id: new Types.ObjectId(),
              account_no: returnedNumber,
              bank_name: bankName,
            },
          ]);

          await expect(
            mocks.service.correctPayoutDetails(VALID_USER_ID, {
              account_number: correctedNumber,
              account_name: 'Kanapuchr',
              bank_name: bankName,
            } as never),
          ).rejects.toMatchObject({
            status: 409,
            response: expect.objectContaining({
              code: 'PAYOUT_ACCOUNT_RETURNED',
            }),
          });

          expect(mocks.withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
          expect(mocks.withdrawModel.updateMany).not.toHaveBeenCalled();
          expect(mocks.withdrawMethodModel.updateMany).not.toHaveBeenCalled();
          expect(
            mocks.withdrawMethodModel.findOneAndUpdate,
          ).not.toHaveBeenCalled();
        },
      );

      it('given a named saved method and a return to another account > then only the return to that method account is fixed', async () => {
        const methodId = new Types.ObjectId();
        const sameAccount = {
          ...returnedRow,
          account_number: '000-000-0001',
        };
        const otherAccount = {
          ...returnedRow,
          _id: new Types.ObjectId(),
          account_number: '5555555555',
        };
        storeRows([sameAccount, otherAccount]);
        writesSucceed();
        mocks.withdrawMethodModel.findOne.mockReturnValue(
          queryResult({ _id: methodId, account_no: '0000000001' }),
        );
        mocks.withdrawMethodModel.findOneAndUpdate.mockResolvedValue({
          _id: methodId,
        });

        const result = await mocks.service.correctPayoutDetails(VALID_USER_ID, {
          ...correctionBody,
          method_id: String(methodId),
        } as never);

        expect(result.data).toMatchObject({
          returned_fixed: 1,
          method_updated: true,
        });
        expect(fixedIds()).toEqual([RETURNED_ID]);
        const [methodFilter] =
          mocks.withdrawMethodModel.findOneAndUpdate.mock.calls[0];
        expect(String(methodFilter._id)).toBe(String(methodId));
      });

      it('given returns to two different accounts and nothing naming one > then it is refused and nothing is written', async () => {
        storeRows([
          returnedRow,
          {
            ...returnedRow,
            _id: new Types.ObjectId(),
            account_number: '5555555555',
          },
        ]);
        writesSucceed();

        await expect(
          mocks.service.correctPayoutDetails(
            VALID_USER_ID,
            correctionBody as never,
          ),
        ).rejects.toMatchObject({
          status: 409,
          response: expect.objectContaining({
            code: 'PAYOUT_CORRECTION_ACCOUNT_AMBIGUOUS',
          }),
        });

        expect(mocks.withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
        expect(mocks.withdrawModel.updateMany).not.toHaveBeenCalled();
        expect(mocks.withdrawMethodModel.updateMany).not.toHaveBeenCalled();
      });

      // The admin flagged the saved method by account digits; the
      // correction must rewrite and unflag the same method.
      it('given the returned number stored with separators > then the saved method for that account is rewritten and unflagged', async () => {
        storeRows([{ ...returnedRow, account_number: '000-000-0001' }]);
        writesSucceed();
        const methodId = new Types.ObjectId();
        savedMethods([{ _id: methodId, account_no: '0000000001' }]);

        await mocks.service.correctPayoutDetails(
          VALID_USER_ID,
          correctionBody as never,
        );

        const [methodFilter, methodUpdate] =
          mocks.withdrawMethodModel.updateMany.mock.calls[0];
        expect(methodFilter._id.$in).toEqual([methodId]);
        expect(methodUpdate.$set).toMatchObject({ needs_update_at: null });
      });

      // Saved methods held the way Mongo holds them, behind the unique
      // {user_id, account_no} index: an updateMany that would leave two
      // methods with the same account_no throws E11000 and writes nothing.
      const storeSavedMethods = (methods: Array<Record<string, unknown>>) => {
        const store = methods.map((method): Record<string, unknown> => ({
          user_id: new Types.ObjectId(VALID_USER_ID),
          needs_update_at: new Date('2026-10-01T00:00:00Z'),
          needs_update_reason: 'transfer_returned',
          ...method,
        }));
        mocks.withdrawMethodModel.find.mockReturnValue({
          session: jest.fn().mockReturnValue({
            exec: jest
              .fn()
              .mockImplementation(async () =>
                store.map((method) => ({ ...method })),
              ),
          }),
        });
        mocks.withdrawMethodModel.updateMany.mockImplementation(
          async (
            filter: { _id: { $in: unknown[] } },
            update: { $set: Record<string, unknown> },
          ) => {
            const ids = new Set(filter._id.$in.map(String));
            const next = store.map((method) =>
              ids.has(String(method._id))
                ? { ...method, ...update.$set }
                : method,
            );
            const seen = new Set<string>();
            for (const method of next) {
              const accountNo = method.account_no;
              if (typeof accountNo !== 'string' || accountNo === '') continue;
              if (seen.has(accountNo)) {
                throw Object.assign(new Error('E11000 duplicate key error'), {
                  code: 11000,
                });
              }
              seen.add(accountNo);
            }
            let modifiedCount = 0;
            next.forEach((method, index) => {
              if (method !== store[index]) {
                store[index] = method;
                modifiedCount += 1;
              }
            });
            return {
              acknowledged: true,
              matchedCount: ids.size,
              modifiedCount,
            };
          },
        );
        const byId = (id: Types.ObjectId) =>
          store.find((method) => String(method._id) === String(id));
        return { byId };
      };
      const writesSucceedOnRows = () => {
        mocks.withdrawModel.findOneAndUpdate.mockImplementation(
          (filter: { _id: unknown }) => ({
            exec: jest.fn().mockResolvedValue({
              _id: filter._id,
              return_fixed_at: new Date(),
            }),
          }),
        );
      };

      // #1939's digits migration skips a member who saved the same account
      // twice (skip_collision), so '7777777777' and '777-777-7777' can both
      // be live. Rewriting both to the new number would break the unique
      // index and fail the member's only way to fix the return.
      it.each([
        [
          'the separated copy, which equals the snapshot',
          '777-777-7777',
          'dashed',
        ],
        [
          'the digits-only copy, which equals the snapshot',
          '7777777777',
          'plain',
        ],
        [
          'the digits-only copy when neither equals the snapshot',
          '777 777 7777',
          'plain',
        ],
      ] as const)(
        'given the returned account saved twice > then only %s takes the new number and the other keeps its number and flag',
        async (_label, snapshot, rewritten) => {
          storeRows([{ ...returnedRow, account_number: snapshot }]);
          writesSucceedOnRows();
          const plain = new Types.ObjectId();
          const dashed = new Types.ObjectId();
          const unrelated = new Types.ObjectId();
          const { byId } = storeSavedMethods([
            { _id: plain, account_no: '7777777777', account_name: 'Old' },
            { _id: dashed, account_no: '777-777-7777', account_name: 'Old' },
            { _id: unrelated, account_no: '5555555555', account_name: 'Old' },
          ]);

          const result = await mocks.service.correctPayoutDetails(
            VALID_USER_ID,
            correctionBody as never,
          );

          expect(result.data).toMatchObject({
            returned_fixed: 1,
            method_updated: true,
          });
          const [target, duplicate] =
            rewritten === 'plain' ? [plain, dashed] : [dashed, plain];
          expect(byId(target)).toMatchObject({
            account_no: '1234567890',
            account_name: 'Kanapuchr',
            bank_name: 'Krungthai',
            needs_update_at: null,
            needs_update_reason: null,
          });
          // The copy keeps the refused number, so it is left exactly as it
          // was: the corrected name and bank never go onto a number the
          // correction replaced, and it stays flagged until the member fixes
          // it.
          expect(byId(duplicate)).toMatchObject({
            account_no: rewritten === 'plain' ? '777-777-7777' : '7777777777',
            account_name: 'Old',
            needs_update_reason: 'transfer_returned',
          });
          expect(byId(duplicate)).not.toHaveProperty('bank_name');
          expect(byId(duplicate)?.needs_update_at).toBeInstanceOf(Date);
          expect(byId(unrelated)).toMatchObject({
            account_no: '5555555555',
            needs_update_reason: 'transfer_returned',
          });
        },
      );

      // A name-only fix keeps the number. The copy that already holds it is
      // the one rewritten, or the other copy would be moved onto it.
      it('given the account saved twice and only the name flagged > then the copy already holding the number keeps it and nothing collides', async () => {
        storeRows([
          {
            ...returnedRow,
            account_number: '777-777-7777',
            payout_correction_fields: ['account_name'],
          },
        ]);
        writesSucceedOnRows();
        const plain = new Types.ObjectId();
        const dashed = new Types.ObjectId();
        const { byId } = storeSavedMethods([
          { _id: plain, account_no: '7777777777', account_name: 'Old' },
          { _id: dashed, account_no: '777-777-7777', account_name: 'Old' },
        ]);

        await mocks.service.correctPayoutDetails(VALID_USER_ID, {
          ...correctionBody,
          account_number: '777-777-7777',
          account_name: 'Kanapuchr Srisuk',
        } as never);

        expect(byId(plain)).toMatchObject({
          account_no: '7777777777',
          account_name: 'Kanapuchr Srisuk',
          needs_update_at: null,
        });
        // Same number, so the copy is fixed too: corrected name, no flag.
        expect(byId(dashed)).toMatchObject({
          account_no: '777-777-7777',
          account_name: 'Kanapuchr Srisuk',
          needs_update_at: null,
        });
      });

      // The fallback to "the one account the bank refused" is for a
      // correction with nothing else naming an account. A held row whose
      // stored number has no digits still names the hold being corrected.
      it('given a held row whose account number has no digits and returns to two accounts > then the hold is corrected normally and both returns stay unfixed', async () => {
        const hold = {
          ...returnedRow,
          _id: new Types.ObjectId(),
          status: 'awaiting_payout_details',
          account_number: 'n/a',
        };
        storeRows([
          hold,
          returnedRow,
          {
            ...returnedRow,
            _id: new Types.ObjectId(),
            account_number: '5555555555',
          },
        ]);
        writesSucceedOnRows();
        storeSavedMethods([
          { _id: new Types.ObjectId(), account_no: '0000000001' },
          { _id: new Types.ObjectId(), account_no: '5555555555' },
        ]);

        const result = await mocks.service.correctPayoutDetails(
          VALID_USER_ID,
          correctionBody as never,
        );

        expect(result.data).toMatchObject({ updated: 1, returned_fixed: 0 });
        expect(fixedIds()).toEqual([String(hold._id)]);
        expect(mocks.withdrawModel.updateMany).not.toHaveBeenCalled();
        expect(mocks.withdrawMethodModel.updateMany).not.toHaveBeenCalled();
      });

      // PromptPay phone ids: the app saves the 9-digit code a member types,
      // and a withdrawal can carry the 10-digit mobile. Same phone.
      it('given a returned PromptPay phone and the named method saved as the 9-digit code > then that return is fixed', async () => {
        const promptPayReturn = {
          ...returnedRow,
          account_number: '0812345678',
          bank_name: 'PromptPay (Phone)',
        };
        storeRows([promptPayReturn]);
        writesSucceed();
        const methodId = new Types.ObjectId();
        mocks.withdrawMethodModel.findOne.mockReturnValue(
          queryResult({
            _id: methodId,
            account_no: '812345678',
            bank_name: 'PromptPay (Phone)',
          }),
        );
        mocks.withdrawMethodModel.findOneAndUpdate.mockResolvedValue({
          _id: methodId,
        });

        const result = await mocks.service.correctPayoutDetails(VALID_USER_ID, {
          account_number: '0898765432',
          account_name: 'Kanapuchr',
          bank_name: 'PromptPay (Phone)',
          method_id: String(methodId),
        } as never);

        expect(result.data).toMatchObject({
          returned_fixed: 1,
          method_updated: true,
        });
        expect(fixedIds()).toEqual([RETURNED_ID]);
      });

      it('given a returned PromptPay phone and its method saved as the 9-digit code > then that saved method takes the corrected phone', async () => {
        storeRows([
          {
            ...returnedRow,
            account_number: '0812345678',
            bank_name: 'PromptPay (Phone)',
          },
        ]);
        writesSucceedOnRows();
        const promptPay = new Types.ObjectId();
        const bankWithSameDigits = new Types.ObjectId();
        const { byId } = storeSavedMethods([
          {
            _id: promptPay,
            account_no: '812345678',
            bank_name: 'PromptPay (Phone)',
          },
          {
            _id: bankWithSameDigits,
            account_no: '0812345679',
            bank_name: 'KBANK',
          },
        ]);

        const result = await mocks.service.correctPayoutDetails(VALID_USER_ID, {
          account_number: '0898765432',
          account_name: 'Kanapuchr',
          bank_name: 'PromptPay (Phone)',
        } as never);

        expect(result.data).toMatchObject({
          returned_fixed: 1,
          method_updated: true,
        });
        expect(byId(promptPay)).toMatchObject({
          account_no: '0898765432',
          needs_update_at: null,
        });
        expect(byId(bankWithSameDigits)).toMatchObject({
          account_no: '0812345679',
          bank_name: 'KBANK',
          needs_update_reason: 'transfer_returned',
        });
      });

      // At most ONE saved method takes the new number in total. Two methods
      // rewritten to the same number break the unique {user_id, account_no}
      // index (E11000) and fail the member's only way to fix the hold.
      it('given a held row whose account is saved twice > then one copy takes the new number; the other is left as it was and stays flagged', async () => {
        storeRows([
          {
            ...returnedRow,
            _id: new Types.ObjectId(),
            status: 'awaiting_payout_details',
            account_number: '7777777777',
          },
        ]);
        writesSucceedOnRows();
        const plain = new Types.ObjectId();
        const dashed = new Types.ObjectId();
        const { byId } = storeSavedMethods([
          {
            _id: plain,
            account_no: '7777777777',
            account_name: 'Old',
            bank_name: 'Old Bank',
          },
          {
            _id: dashed,
            account_no: '777-777-7777',
            account_name: 'Old',
            bank_name: 'Old Bank',
          },
        ]);

        const result = await mocks.service.correctPayoutDetails(VALID_USER_ID, {
          ...correctionBody,
          bank_code: '006',
        } as never);

        expect(result.data).toMatchObject({ updated: 1, method_updated: true });
        expect(byId(plain)).toMatchObject({
          account_no: '1234567890',
          account_name: 'Kanapuchr',
          bank_name: 'Krungthai',
          bank_code: '006',
          needs_update_at: null,
        });
        expect(byId(dashed)).toMatchObject({
          account_no: '777-777-7777',
          account_name: 'Old',
          bank_name: 'Old Bank',
          needs_update_reason: 'transfer_returned',
        });
        expect(byId(dashed)).not.toHaveProperty('bank_code');
        expect(byId(dashed)?.needs_update_at).toBeInstanceOf(Date);
      });

      it('given two held rows for different accounts > then only the first row account takes the new number and nothing collides', async () => {
        const holdA = {
          ...returnedRow,
          _id: new Types.ObjectId(),
          status: 'awaiting_payout_details',
          account_number: '1111111111',
        };
        const holdB = {
          ...holdA,
          _id: new Types.ObjectId(),
          account_number: '2222222222',
        };
        storeRows([holdA, holdB]);
        writesSucceedOnRows();
        const methodA = new Types.ObjectId();
        const methodB = new Types.ObjectId();
        const { byId } = storeSavedMethods([
          { _id: methodB, account_no: '2222222222', account_name: 'Old' },
          { _id: methodA, account_no: '1111111111', account_name: 'Old' },
        ]);

        const result = await mocks.service.correctPayoutDetails(
          VALID_USER_ID,
          correctionBody as never,
        );

        expect(result.data).toMatchObject({ updated: 2, method_updated: true });
        expect(byId(methodA)).toMatchObject({
          account_no: '1234567890',
          account_name: 'Kanapuchr',
          needs_update_at: null,
        });
        expect(byId(methodB)).toMatchObject({
          account_no: '2222222222',
          account_name: 'Old',
          needs_update_reason: 'transfer_returned',
        });
        expect(byId(methodB)).not.toHaveProperty('bank_name');
      });

      // A held row for the new number itself: that account's copy is the
      // one rewritten, whatever order the rows were read in.
      it('given two held rows and the new number is one of their accounts > then that account takes the correction', async () => {
        const holdA = {
          ...returnedRow,
          _id: new Types.ObjectId(),
          status: 'awaiting_payout_details',
          account_number: '1111111111',
          payout_correction_fields: ['account_name'],
        };
        const holdB = {
          ...holdA,
          _id: new Types.ObjectId(),
          account_number: '222-222-2222',
        };
        storeRows([holdA, holdB]);
        writesSucceedOnRows();
        const methodA = new Types.ObjectId();
        const methodB = new Types.ObjectId();
        const { byId } = storeSavedMethods([
          { _id: methodA, account_no: '1111111111', account_name: 'Old' },
          { _id: methodB, account_no: '2222222222', account_name: 'Old' },
        ]);

        await mocks.service.correctPayoutDetails(VALID_USER_ID, {
          ...correctionBody,
          account_number: '2222222222',
          account_name: 'Kanapuchr Srisuk',
        } as never);

        expect(byId(methodB)).toMatchObject({
          account_no: '2222222222',
          account_name: 'Kanapuchr Srisuk',
          needs_update_at: null,
        });
        expect(byId(methodA)).toMatchObject({
          account_no: '1111111111',
          account_name: 'Old',
          needs_update_reason: 'transfer_returned',
        });
      });

      // The member already saved the corrected account as another method.
      // `{user_id, account_no}` is unique, so moving the returned copy onto
      // it fails (WITHDRAW_METHOD_DUPLICATE) and blocks the only fix. Nothing
      // moves: the method already holding the account takes the corrected
      // name and bank and loses its flag.
      it.each([
        ['written the same way', '1234567890'],
        ['written with dashes', '123-456-7890'],
      ])(
        'given the corrected number is already saved as another method, %s > then no number is rewritten; that method is fixed and the returned copy is left as it was',
        async (_label, savedNumber) => {
          storeRows([{ ...returnedRow, account_number: '7777777777' }]);
          writesSucceedOnRows();
          const returnedCopy = new Types.ObjectId();
          const alreadySaved = new Types.ObjectId();
          const { byId } = storeSavedMethods([
            {
              _id: returnedCopy,
              account_no: '7777777777',
              account_name: 'Old',
              bank_name: 'Old Bank',
            },
            {
              _id: alreadySaved,
              account_no: savedNumber,
              account_name: 'Old',
              bank_name: 'Old Bank',
            },
          ]);

          const result = await mocks.service.correctPayoutDetails(
            VALID_USER_ID,
            { ...correctionBody, bank_code: '006' } as never,
          );

          expect(result.data).toMatchObject({
            returned_fixed: 1,
            method_updated: true,
          });
          expect(byId(alreadySaved)).toMatchObject({
            account_no: savedNumber,
            account_name: 'Kanapuchr',
            bank_name: 'Krungthai',
            bank_code: '006',
            needs_update_at: null,
            needs_update_reason: null,
          });
          expect(byId(returnedCopy)).toMatchObject({
            account_no: '7777777777',
            account_name: 'Old',
            bank_name: 'Old Bank',
            needs_update_reason: 'transfer_returned',
          });
          expect(byId(returnedCopy)).not.toHaveProperty('bank_code');
          expect(byId(returnedCopy)?.needs_update_at).toBeInstanceOf(Date);
        },
      );

      it('given the returned account saved once > then that method takes every corrected field and is unflagged, as before', async () => {
        storeRows([{ ...returnedRow, account_number: '7777777777' }]);
        writesSucceedOnRows();
        const only = new Types.ObjectId();
        const { byId } = storeSavedMethods([
          { _id: only, account_no: '7777777777', account_name: 'Old' },
        ]);

        const result = await mocks.service.correctPayoutDetails(VALID_USER_ID, {
          ...correctionBody,
          bank_code: '004',
        } as never);

        expect(result.data).toMatchObject({ method_updated: true });
        expect(mocks.withdrawMethodModel.updateMany).toHaveBeenCalledTimes(1);
        const [methodFilter, methodUpdate] =
          mocks.withdrawMethodModel.updateMany.mock.calls[0];
        expect(methodFilter._id.$in).toEqual([only]);
        expect(methodFilter.user_id.toString()).toBe(VALID_USER_ID);
        expect(methodUpdate).toEqual({
          $set: {
            account_no: '1234567890',
            account_name: 'Kanapuchr',
            bank_name: 'Krungthai',
            bank_code: '004',
            needs_update_at: null,
            needs_update_reason: null,
          },
        });
        expect(byId(only)).toMatchObject({ account_no: '1234567890' });
      });
    });

    it('updateMethodData > given a corrected account number > then the returned-transfer flag is cleared', async () => {
      mocks.withdrawMethodModel.findOneAndUpdate.mockResolvedValue({
        _id: new Types.ObjectId(RETURNED_METHOD_ID),
      });

      await mocks.service.updateMethodData(RETURNED_METHOD_ID, VALID_USER_ID, {
        account_no: '00123456',
      } as never);

      const [, update] =
        mocks.withdrawMethodModel.findOneAndUpdate.mock.calls[0];
      expect(update.$set).toMatchObject({
        account_no: '00123456',
        needs_update_at: null,
        needs_update_reason: null,
      });
    });

    it('updateMethodData > given only the default toggle > then the flag is left alone', async () => {
      mocks.withdrawMethodModel.findOneAndUpdate.mockResolvedValue({
        _id: new Types.ObjectId(RETURNED_METHOD_ID),
      });

      await mocks.service.updateMethodData(RETURNED_METHOD_ID, VALID_USER_ID, {
        is_default: true,
      } as never);

      const [, update] =
        mocks.withdrawMethodModel.findOneAndUpdate.mock.calls[0];
      expect(update.$set).not.toHaveProperty('needs_update_at');
    });

    it('findAll > given the member history counters > then a returned transfer is counted with the rejected, never as pending or approved', async () => {
      mocks.userModel.findOne.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
      });
      const listQuery: Record<string, jest.Mock> = {};
      listQuery.skip = jest.fn().mockReturnValue(listQuery);
      listQuery.limit = jest.fn().mockReturnValue(listQuery);
      listQuery.sort = jest.fn().mockReturnValue(listQuery);
      listQuery.lean = jest.fn().mockResolvedValue([]);
      mocks.withdrawModel.find.mockReturnValue(listQuery);
      mocks.withdrawModel.countDocuments.mockResolvedValue(0);

      await mocks.service.findAll({} as never, VALID_USER_ID);

      const counters = mocks.withdrawModel.countDocuments.mock.calls
        .map(([filter]) => filter as { status?: unknown })
        .filter((filter) => filter.status !== undefined);
      const released = counters.find(
        (filter) =>
          JSON.stringify(filter.status).includes('rejected') &&
          !JSON.stringify(filter.status).includes('pending'),
      );
      expect(released?.status).toEqual({ $in: ['rejected', 'returned'] });
      for (const filter of counters) {
        if (filter === released) continue;
        expect(JSON.stringify(filter.status)).not.toContain('returned');
      }
    });

    // The payout-method editor is the other way a member fixes the account a
    // returned transfer flagged. It must lift the createBankTransfer block the
    // same way the correction panel does, and only when the flagged fields
    // really changed, or the flag and the block disagree.
    describe('updateMethodData on a method a returned transfer flagged', () => {
      const RETURNED_ROW_ID = new Types.ObjectId();
      const flaggedMethod = {
        _id: new Types.ObjectId(RETURNED_METHOD_ID),
        user_id: new Types.ObjectId(VALID_USER_ID),
        account_no: '0000000001',
        account_name: 'Kanapuchr',
        bank_name: 'Krungthai',
        needs_update_at: new Date('2026-10-02T03:00:00.000Z'),
        needs_update_reason: 'transfer_returned',
      };
      const returnedTo = (fields: string[]) => ({
        _id: RETURNED_ROW_ID,
        user_id: new Types.ObjectId(VALID_USER_ID),
        method: 'bank_transfer',
        status: 'returned',
        account_number: '0000000001',
        account_name: 'Kanapuchr',
        bank_name: 'Krungthai',
        payout_correction_fields: fields,
        return_fixed_at: null,
      });
      const arrangeRows = (rows: Array<Record<string, unknown>>) => {
        mocks.withdrawMethodModel.findOne.mockResolvedValue(flaggedMethod);
        storeRows(rows);
        mocks.withdrawMethodModel.findOneAndUpdate.mockResolvedValue({
          ...flaggedMethod,
        });
        mocks.withdrawModel.updateMany.mockResolvedValue({ modifiedCount: 1 });
      };
      const arrange = (fields: string[]) => arrangeRows([returnedTo(fields)]);

      it('given the flagged account number is corrected > then the method is unflagged and the return is marked fixed after the method is saved', async () => {
        arrange(['account_number']);

        await mocks.service.updateMethodData(
          RETURNED_METHOD_ID,
          VALID_USER_ID,
          { account_no: '1234567890' } as never,
        );

        const [findFilter] = mocks.withdrawModel.find.mock.calls[0];
        expect(findFilter.user_id.toString()).toBe(VALID_USER_ID);
        expect(findFilter).toMatchObject({
          method: 'bank_transfer',
          status: 'returned',
          return_fixed_at: null,
          parent_withdraw_id: null,
        });
        const [, methodUpdate] =
          mocks.withdrawMethodModel.findOneAndUpdate.mock.calls[0];
        expect(methodUpdate.$set).toMatchObject({
          account_no: '1234567890',
          needs_update_at: null,
          needs_update_reason: null,
        });
        expect(mocks.withdrawModel.updateMany).toHaveBeenCalledTimes(1);
        const [fixFilter, fixUpdate] =
          mocks.withdrawModel.updateMany.mock.calls[0];
        expect(fixFilter.user_id.toString()).toBe(VALID_USER_ID);
        expect(fixFilter).toMatchObject({
          status: 'returned',
          return_fixed_at: null,
        });
        // The fixed return and its MyCashback half, in one write.
        expect(fixFilter.$or).toEqual([
          { _id: { $in: [RETURNED_ROW_ID] } },
          { parent_withdraw_id: { $in: [RETURNED_ROW_ID] } },
        ]);
        expect(fixUpdate).toEqual({
          $set: { return_fixed_at: expect.any(Date) },
        });
        // Fail closed: the block lifts only after the method write succeeded.
        expect(
          mocks.withdrawMethodModel.findOneAndUpdate.mock
            .invocationCallOrder[0],
        ).toBeLessThan(
          mocks.withdrawModel.updateMany.mock.invocationCallOrder[0],
        );
      });

      it('given only an unflagged field changed > then the flag stays and the return stays unfixed', async () => {
        arrange(['account_name']);

        await mocks.service.updateMethodData(
          RETURNED_METHOD_ID,
          VALID_USER_ID,
          { bank_name: 'KBank' } as never,
        );

        const [, methodUpdate] =
          mocks.withdrawMethodModel.findOneAndUpdate.mock.calls[0];
        expect(methodUpdate.$set).toMatchObject({ bank_name: 'KBank' });
        expect(methodUpdate.$set).not.toHaveProperty('needs_update_at');
        expect(mocks.withdrawModel.updateMany).not.toHaveBeenCalled();
      });

      it('given the same number typed with separators > then it is not a fix', async () => {
        arrange(['account_number']);

        await mocks.service.updateMethodData(
          RETURNED_METHOD_ID,
          VALID_USER_ID,
          { account_no: '000-000-0001' } as never,
        );

        const [, methodUpdate] =
          mocks.withdrawMethodModel.findOneAndUpdate.mock.calls[0];
        expect(methodUpdate.$set).not.toHaveProperty('needs_update_at');
        expect(mocks.withdrawModel.updateMany).not.toHaveBeenCalled();
      });

      it('given the method save fails > then no return is marked fixed', async () => {
        arrange(['account_number']);
        mocks.withdrawMethodModel.findOneAndUpdate.mockResolvedValue(null);

        await expect(
          mocks.service.updateMethodData(RETURNED_METHOD_ID, VALID_USER_ID, {
            account_no: '1234567890',
          } as never),
        ).rejects.toBeInstanceOf(NotFoundException);

        expect(mocks.withdrawModel.updateMany).not.toHaveBeenCalled();
      });

      // The admin flagged this method by account digits; the returned
      // snapshot kept the separators the member typed. Same account.
      it('given the returned row stored the number with separators > then correcting the method fixes it', async () => {
        arrangeRows([
          { ...returnedTo(['account_number']), account_number: '000-000-0001' },
        ]);

        await mocks.service.updateMethodData(
          RETURNED_METHOD_ID,
          VALID_USER_ID,
          { account_no: '1234567890' } as never,
        );

        const [, methodUpdate] =
          mocks.withdrawMethodModel.findOneAndUpdate.mock.calls[0];
        expect(methodUpdate.$set).toMatchObject({ needs_update_at: null });
        expect(mocks.withdrawModel.updateMany).toHaveBeenCalledTimes(1);
        const [fixFilter] = mocks.withdrawModel.updateMany.mock.calls[0];
        expect(fixFilter.$or[0]._id.$in).toEqual([RETURNED_ROW_ID]);
      });

      // PromptPay phone ids: the method was saved as the 9-digit code and the
      // returned withdrawal carried the 10-digit mobile. Same phone.
      it('given a PromptPay method saved as the 9-digit code and the return to the 10-digit mobile > then correcting the method fixes it', async () => {
        mocks.withdrawMethodModel.findOne.mockResolvedValue({
          ...flaggedMethod,
          account_no: '812345678',
          bank_name: 'PromptPay (Phone)',
        });
        storeRows([
          {
            ...returnedTo(['account_number']),
            account_number: '0812345678',
            bank_name: 'PromptPay (Phone)',
          },
        ]);
        mocks.withdrawMethodModel.findOneAndUpdate.mockResolvedValue({
          ...flaggedMethod,
        });
        mocks.withdrawModel.updateMany.mockResolvedValue({ modifiedCount: 1 });

        await mocks.service.updateMethodData(
          RETURNED_METHOD_ID,
          VALID_USER_ID,
          { account_no: '0898765432' } as never,
        );

        const [, methodUpdate] =
          mocks.withdrawMethodModel.findOneAndUpdate.mock.calls[0];
        expect(methodUpdate.$set).toMatchObject({ needs_update_at: null });
        expect(mocks.withdrawModel.updateMany).toHaveBeenCalledTimes(1);
        const [fixFilter] = mocks.withdrawModel.updateMany.mock.calls[0];
        expect(fixFilter.$or[0]._id.$in).toEqual([RETURNED_ROW_ID]);
      });

      it('given a return to another account > then that return is neither read as fixed nor keeps this flag', async () => {
        arrangeRows([
          returnedTo(['account_number']),
          {
            ...returnedTo(['account_number']),
            _id: new Types.ObjectId(),
            account_number: '5555555555',
          },
        ]);

        await mocks.service.updateMethodData(
          RETURNED_METHOD_ID,
          VALID_USER_ID,
          { account_no: '1234567890' } as never,
        );

        const [, methodUpdate] =
          mocks.withdrawMethodModel.findOneAndUpdate.mock.calls[0];
        expect(methodUpdate.$set).toMatchObject({ needs_update_at: null });
        const [fixFilter] = mocks.withdrawModel.updateMany.mock.calls[0];
        expect(fixFilter.$or[0]._id.$in).toEqual([RETURNED_ROW_ID]);
      });

      // Dual payout: the MyCashback half carries no ask of its own. Fixing
      // the parent's flagged field clears the flag and fixes both rows.
      it('given a dual payout returned with only the account name flagged > then a new name clears the flag and fixes the parent with its MyCashback half', async () => {
        arrangeRows([
          returnedTo(['account_name']),
          {
            ...returnedTo([]),
            _id: new Types.ObjectId(),
            parent_withdraw_id: RETURNED_ROW_ID,
            payout_correction_fields: undefined,
          },
        ]);

        await mocks.service.updateMethodData(
          RETURNED_METHOD_ID,
          VALID_USER_ID,
          { account_name: 'Kanapuchr Srisuk' } as never,
        );

        const [, methodUpdate] =
          mocks.withdrawMethodModel.findOneAndUpdate.mock.calls[0];
        expect(methodUpdate.$set).toMatchObject({
          account_name: 'Kanapuchr Srisuk',
          needs_update_at: null,
          needs_update_reason: null,
        });
        const [fixFilter] = mocks.withdrawModel.updateMany.mock.calls[0];
        expect(fixFilter.$or).toEqual([
          { _id: { $in: [RETURNED_ROW_ID] } },
          { parent_withdraw_id: { $in: [RETURNED_ROW_ID] } },
        ]);
      });

      it('given a method that was never flagged > then no withdrawal is read or written', async () => {
        mocks.withdrawMethodModel.findOne.mockResolvedValue({
          ...flaggedMethod,
          needs_update_at: null,
          needs_update_reason: null,
        });
        mocks.withdrawMethodModel.findOneAndUpdate.mockResolvedValue({
          ...flaggedMethod,
        });

        await mocks.service.updateMethodData(
          RETURNED_METHOD_ID,
          VALID_USER_ID,
          { account_no: '1234567890' } as never,
        );

        expect(mocks.withdrawModel.find).not.toHaveBeenCalled();
        expect(mocks.withdrawModel.updateMany).not.toHaveBeenCalled();
      });
    });
  });

  // #3113 decision 17 (founder, 30 Oct 2026): the account-closure payout is a
  // normal bank withdrawal with no fee. These pin what the closure option
  // changes in createBankTransfer and what it leaves alone.
  describe('account closure payout (#3113 decision 17)', () => {
    const closureDto = {
      account_name: 'Alice',
      account_number: '0012345678',
      bank_name: 'KBANK',
      amount_net: 1234.56,
      amount_total: 1234.56,
      currency: 'THB',
    };

    function arrangeBankTransfer() {
      const userId = new Types.ObjectId(VALID_USER_ID);
      // A deletion is pending, as the closure payout requires (#5862 R-L6).
      mocks.userModel.findOne.mockResolvedValue({
        _id: userId,
        username: 'alice',
        email: 'alice@example.com',
        deletion_requested_at: new Date('2026-10-30T03:00:00Z'),
      });
      mocks.userModel.findOneAndUpdate.mockResolvedValue({ _id: userId });
      mocks.feeRateModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue({
          minimum_withdraw_thb: 50,
          minimum_withdraw_usd: 5,
          fee_withdraw_thb: 20,
          fee_withdraw_usd: 1,
        }),
      });
      jest
        .spyOn(mocks.service, 'checkWithdraw')
        .mockResolvedValue({ netAmount: 40, netAmountTHB: 1234.567 } as never);
      mocks.withdrawModel.findOne.mockReturnValue(queryResult(null));
      mocks.withdrawModel.find.mockReturnValue(queryResult([]));
      mocks.withdrawModel.create.mockImplementation(
        async (rows: Array<Record<string, unknown>>) => [
          { _id: new Types.ObjectId(VALID_WITHDRAW_ID), ...rows[0] },
        ],
      );
    }

    it('createBankTransfer > given the account-closure option > then files the whole amount with no fee, marked, and labelled by id only', async () => {
      arrangeBankTransfer();

      const result = await mocks.service.createBankTransfer(
        closureDto as never,
        VALID_USER_ID,
        'account-closure:v1',
        { accountClosure: true },
      );

      const persisted = mocks.withdrawModel.create.mock.calls[0][0][0];
      expect(persisted).toMatchObject({
        status: 'pending',
        method: 'bank_transfer',
        currency: 'THB',
        account_name: 'Alice',
        account_number: '0012345678',
        bank_name: 'KBANK',
        amount_net: 1234.56,
        amount_total: 1234.56,
        idempotency_key: 'account-closure:v1',
        withdraw_fee_base: 20,
        withdraw_fee_discount: 20,
        withdraw_fee_final: 0,
        account_closure_payout: true,
      });
      expect(persisted).not.toHaveProperty('gogopass_fee_waiver');
      expect(persisted).not.toHaveProperty('coupon_id');
      // No GoGoPass waiver slot is spent on a payout that is already free.
      expect(mocks.membershipModel.findOne).not.toHaveBeenCalled();
      expect(mocks.adminActivity.appendRequired).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'withdraw.created',
          actor_label: VALID_USER_ID,
          summary: 'Account closure payout 1234.56 THB, no fee',
          metadata: expect.objectContaining({
            account_closure_payout: true,
            withdraw_fee_final: 0,
          }),
        }),
        expect.anything(),
      );
      // The accountant's alert shows the full amount: nothing is deducted.
      expect(mocks.opsAlerts.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'ops.withdrawal.requested',
          vars: expect.objectContaining({ amount: '1234.56', currency: 'THB' }),
        }),
      );
      expect(result.reused).toBe(false);
    });

    // #5862 R-L6: a cancel that lands between the closure plan and the write
    // clears the deletion on the member row the write locks, so the write
    // files nothing; a normal request ignores the deletion state.
    it.each([
      ['cleared', { deletion_requested_at: null }],
      ['never set', {}],
    ])(
      '#5862: createBankTransfer > given the account-closure option and a deletion %s on the locked member row > then 409 ACCOUNT_CLOSURE_NOT_PENDING and nothing is filed',
      async (_label, fields) => {
        arrangeBankTransfer();
        // The member as the closure write reads it after its lock.
        mocks.userModel.findOne.mockResolvedValue({
          _id: new Types.ObjectId(VALID_USER_ID),
          username: 'alice',
          email: 'alice@example.com',
          ...fields,
        });

        await expect(
          mocks.service.createBankTransfer(
            closureDto as never,
            VALID_USER_ID,
            'account-closure:v1',
            { accountClosure: true },
          ),
        ).rejects.toMatchObject({
          status: 409,
          response: { code: 'ACCOUNT_CLOSURE_NOT_PENDING' },
        });
        expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
        expect(mocks.opsAlerts.dispatch).not.toHaveBeenCalled();
      },
    );

    it('#5862: createBankTransfer > given no closure option and no deletion pending > then a normal request files as before', async () => {
      arrangeBankTransfer();
      mocks.userModel.findOne.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
        username: 'alice',
        email: 'alice@example.com',
        deletion_requested_at: null,
      });

      await mocks.service.createBankTransfer(
        closureDto as never,
        VALID_USER_ID,
        'idem-normal-no-deletion',
      );

      expect(mocks.withdrawModel.create).toHaveBeenCalledTimes(1);
    });

    it('createBankTransfer > given the account-closure option and a coupon code > then the coupon is not looked up or spent', async () => {
      arrangeBankTransfer();
      mocks.withdrawFeeCouponModel.findOne.mockReturnValue(queryResult(null));

      await mocks.service.createBankTransfer(
        { ...closureDto, coupon_code: 'FREEWD12' } as never,
        VALID_USER_ID,
        'account-closure:v1',
        { accountClosure: true },
      );

      expect(mocks.withdrawFeeCouponModel.findOne).not.toHaveBeenCalled();
      expect(
        mocks.withdrawFeeCouponRedemptionModel.create,
      ).not.toHaveBeenCalled();
      expect(mocks.withdrawModel.create.mock.calls[0][0][0]).toMatchObject({
        withdraw_fee_final: 0,
        account_closure_payout: true,
      });
    });

    it('createBankTransfer > given no closure option (every route) > then the normal 20 THB fee applies and the row is not marked', async () => {
      arrangeBankTransfer();

      await mocks.service.createBankTransfer(
        closureDto as never,
        VALID_USER_ID,
        'idem-normal-bank-transfer',
      );

      const persisted = mocks.withdrawModel.create.mock.calls[0][0][0];
      expect(persisted).toMatchObject({
        withdraw_fee_base: 20,
        withdraw_fee_discount: 0,
        withdraw_fee_final: 20,
      });
      expect(persisted).not.toHaveProperty('account_closure_payout');
      expect(mocks.adminActivity.appendRequired).toHaveBeenCalledWith(
        expect.objectContaining({
          actor_label: 'alice',
          summary: 'Bank transfer withdraw 1234.56 THB',
        }),
        expect.anything(),
      );
    });

    it('createBankTransfer > given the closure command was already filed with the same effect > then it replays that row and writes nothing (a double tap files one payout)', async () => {
      arrangeBankTransfer();
      mocks.withdrawModel.findOne.mockReturnValue(
        queryResult({
          _id: new Types.ObjectId(VALID_WITHDRAW_ID),
          status: 'pending',
          idempotency_effect_hash: effectHash({
            account_name: 'Alice',
            account_number: '0012345678',
            amount_net: 1234.56,
            bank_name: 'KBANK',
            coupon_code: null,
            currency: 'THB',
          }),
        }),
      );

      const result = await mocks.service.createBankTransfer(
        closureDto as never,
        VALID_USER_ID,
        'account-closure:v1',
        { accountClosure: true },
      );

      expect(result.reused).toBe(true);
      expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
      expect(mocks.opsAlerts.dispatch).not.toHaveBeenCalled();
    });

    it.each(['rejected', 'returned'])(
      '#3113 Call 4: createBankTransfer > given a re-file key account-closure:v1:2 and only a %s prior closure payout > then files fee-free under account-closure:v1:2',
      async (priorStatus) => {
        arrangeBankTransfer();
        mocks.withdrawModel.find.mockImplementation(
          (filter: Record<string, unknown>) =>
            '$or' in filter
              ? queryResult([
                  {
                    _id: new Types.ObjectId(),
                    status: priorStatus,
                  },
                ])
              : queryResult([]),
        );

        const result = await mocks.service.createBankTransfer(
          closureDto as never,
          VALID_USER_ID,
          'account-closure:v1:2',
          { accountClosure: true },
        );

        expect(result.reused).toBe(false);
        expect(mocks.withdrawModel.create).toHaveBeenCalledTimes(1);
        expect(mocks.withdrawModel.create.mock.calls[0][0][0]).toMatchObject({
          idempotency_key: 'account-closure:v1:2',
          withdraw_fee_final: 0,
          account_closure_payout: true,
        });
      },
    );

    it.each([
      'pending',
      'awaiting_payout_details',
      'approved',
      'paid',
      'completed',
      undefined,
      'unknown',
    ])(
      '#3113 Call 4: createBankTransfer > given accountClosure and a prior closure payout in %p under the member lock > then 409 ACCOUNT_CLOSURE_ALREADY_FILED and nothing is created',
      async (blockingStatus) => {
        arrangeBankTransfer();
        mocks.withdrawModel.find.mockImplementation(
          (filter: Record<string, unknown>) =>
            '$or' in filter
              ? queryResult([
                  { _id: new Types.ObjectId(), status: 'rejected' },
                  { _id: new Types.ObjectId(), status: blockingStatus },
                ])
              : queryResult([]),
        );

        await expect(
          mocks.service.createBankTransfer(
            closureDto as never,
            VALID_USER_ID,
            'account-closure:v1:2',
            { accountClosure: true },
          ),
        ).rejects.toMatchObject({
          status: 409,
          response: { code: 'ACCOUNT_CLOSURE_ALREADY_FILED' },
        });
        expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
        expect(mocks.opsAlerts.dispatch).not.toHaveBeenCalled();
      },
    );

    it('#3113 Call 4: createBankTransfer > given accountClosure with a non-closure idempotency key > then 400 and nothing is created', async () => {
      arrangeBankTransfer();

      await expect(
        mocks.service.createBankTransfer(
          closureDto as never,
          VALID_USER_ID,
          'idem-not-a-closure-key',
          { accountClosure: true },
        ),
      ).rejects.toMatchObject({ status: 400 });
      expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
    });

    it('#3113 Call 4: createBankTransfer > given accountClosure replay on pending account-closure:v1:2 > replays before the blocking-closure check', async () => {
      arrangeBankTransfer();
      mocks.withdrawModel.findOne.mockReturnValue(
        queryResult({
          _id: new Types.ObjectId(VALID_WITHDRAW_ID),
          status: 'pending',
          idempotency_key: 'account-closure:v1:2',
          idempotency_effect_hash: effectHash({
            account_name: 'Alice',
            account_number: '0012345678',
            amount_net: 1234.56,
            bank_name: 'KBANK',
            coupon_code: null,
            currency: 'THB',
          }),
        }),
      );
      mocks.withdrawModel.find.mockReturnValue(
        queryResult([
          { _id: new Types.ObjectId(VALID_WITHDRAW_ID), status: 'pending' },
        ]),
      );

      const result = await mocks.service.createBankTransfer(
        closureDto as never,
        VALID_USER_ID,
        'account-closure:v1:2',
        { accountClosure: true },
      );

      expect(result.reused).toBe(true);
      expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
    });

    it.each([
      'account-closure:v1:',
      'account-closure:v1:0',
      'account-closure:v1:1',
      // Past the key parse bound. No attempt limit applies below it (#3113
      // founder decision 1C, 11 Dec 2026).
      'account-closure:v1:1000001',
      'account-closure:v1:foo',
    ])(
      '#3113 Call 4 M2/M3: createBankTransfer > given malformed or out-of-range accountClosure key %p > refuses 400 before lock',
      async (badKey) => {
        arrangeBankTransfer();
        await expect(
          mocks.service.createBankTransfer(
            closureDto as never,
            VALID_USER_ID,
            badKey,
            { accountClosure: true },
          ),
        ).rejects.toMatchObject({ status: 400 });
        expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
      },
    );

    it('#3113 Call 4 H1: createBankTransfer > given accountClosure with include_mycashback: true > skips MCB companion and excludes include_mycashback from effect hash', async () => {
      arrangeBankTransfer();
      mocks.withdrawModel.find.mockReturnValue(queryResult([]));
      const createCompanionSpy = jest.spyOn(
        mocks.service as unknown as {
          createGatedMyCashbackCompanion: (...args: unknown[]) => unknown;
        },
        'createGatedMyCashbackCompanion',
      );

      await mocks.service.createBankTransfer(
        { ...closureDto, include_mycashback: true } as never,
        VALID_USER_ID,
        'account-closure:v1:2',
        { accountClosure: true },
      );

      expect(createCompanionSpy).not.toHaveBeenCalled();
      const created = mocks.withdrawModel.create.mock.calls[0]?.[0]?.[0];
      expect(created?.idempotency_effect_hash).toBe(
        effectHash({
          account_name: 'Alice',
          account_number: '0012345678',
          amount_net: 1234.56,
          bank_name: 'KBANK',
          coupon_code: null,
          currency: 'THB',
        }),
      );
    });

    it('#3113 Call 4 H1: createBankTransfer > given released closure parent with a live paid MCB companion > blocks 409 ACCOUNT_CLOSURE_ALREADY_FILED', async () => {
      arrangeBankTransfer();
      const parentId = new Types.ObjectId(VALID_WITHDRAW_ID);
      mocks.withdrawModel.find
        .mockReturnValueOnce(
          queryResult([{ _id: parentId, status: 'rejected' }]),
        )
        .mockReturnValueOnce(
          queryResult([{ _id: new Types.ObjectId(), status: 'paid' }]),
        );

      await expect(
        mocks.service.createBankTransfer(
          closureDto as never,
          VALID_USER_ID,
          'account-closure:v1:2',
          { accountClosure: true },
        ),
      ).rejects.toMatchObject({
        status: 409,
        response: expect.objectContaining({
          code: 'ACCOUNT_CLOSURE_ALREADY_FILED',
        }),
      });
      expect(mocks.withdrawModel.find).toHaveBeenNthCalledWith(
        2,
        {
          user_id: new Types.ObjectId(VALID_USER_ID),
          parent_withdraw_id: { $in: [parentId] },
          mycashback_voided_at: null,
        },
        { _id: 1, status: 1 },
      );
      expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
    });

    it.each([
      ['increased (200 -> 500)', 200, 500],
      ['decreased (500 -> 200)', 500, 200],
    ])(
      '#3113 Call 4: createBankTransfer > given accountClosure when locked full balance %s differs from planned amount > throws 409 ACCOUNT_CLOSURE_BALANCE_CHANGED and writes nothing',
      async (_label, plannedAmount, lockedBalance) => {
        arrangeBankTransfer();
        jest.spyOn(mocks.service, 'checkWithdraw').mockResolvedValue({
          netAmount: 15,
          netAmountTHB: lockedBalance,
        } as never);

        await expect(
          mocks.service.createBankTransfer(
            {
              ...closureDto,
              amount_net: plannedAmount,
              amount_total: plannedAmount,
            } as never,
            VALID_USER_ID,
            'account-closure:v1:2',
            { accountClosure: true },
          ),
        ).rejects.toMatchObject({
          status: 409,
          response: expect.objectContaining({
            code: 'ACCOUNT_CLOSURE_BALANCE_CHANGED',
          }),
        });
        expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
      },
    );

    it('#3113 Call 4: createBankTransfer > given accountClosure when a conversion is approved between the two locked balance reads (200 -> 500) > throws 409 ACCOUNT_CLOSURE_BALANCE_CHANGED and writes nothing', async () => {
      arrangeBankTransfer();
      // The warm-up before the lock passes `warmInto` and its answer is
      // dropped. The first locked read still equals the 200 THB plan; the
      // approval lands before the second locked read, the one the filing
      // uses, which sees 500 THB. Filing 200 would leave 300 THB in a
      // closing account.
      let lockedReads = 0;
      jest
        .spyOn(mocks.service, 'checkWithdraw')
        .mockImplementation(async (_id, _access, fx) => {
          if ((fx as { warmInto?: unknown } | undefined)?.warmInto) {
            return { netAmount: 15, netAmountTHB: 200 } as never;
          }
          lockedReads += 1;
          return {
            netAmount: 15,
            netAmountTHB: lockedReads === 1 ? 200 : 500,
          } as never;
        });

      await expect(
        mocks.service.createBankTransfer(
          { ...closureDto, amount_net: 200, amount_total: 200 } as never,
          VALID_USER_ID,
          'account-closure:v1:2',
          { accountClosure: true },
        ),
      ).rejects.toMatchObject({
        status: 409,
        response: expect.objectContaining({
          code: 'ACCOUNT_CLOSURE_BALANCE_CHANGED',
        }),
      });
      expect(lockedReads).toBe(2);
      expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
    });

    it('#3113 Call 4: createBankTransfer > given accountClosure when a conversion is reversed between the two locked balance reads (500 -> 200) > throws 409 ACCOUNT_CLOSURE_BALANCE_CHANGED, not insufficient_balance, and writes nothing', async () => {
      arrangeBankTransfer();
      // The mirror of the case above. The first locked read equals the
      // 500 THB plan; the reversal lands before the second locked read, which
      // sees 200 THB. The plan comparison must run on that read before the
      // generic upper-bound refusal, so `fileForDeletion` gets its one
      // re-plan instead of a skipped closure.
      let lockedReads = 0;
      jest
        .spyOn(mocks.service, 'checkWithdraw')
        .mockImplementation(async (_id, _access, fx) => {
          if ((fx as { warmInto?: unknown } | undefined)?.warmInto) {
            return { netAmount: 15, netAmountTHB: 500 } as never;
          }
          lockedReads += 1;
          return {
            netAmount: 15,
            netAmountTHB: lockedReads === 1 ? 500 : 200,
          } as never;
        });

      await expect(
        mocks.service.createBankTransfer(
          { ...closureDto, amount_net: 500, amount_total: 500 } as never,
          VALID_USER_ID,
          'account-closure:v1:2',
          { accountClosure: true },
        ),
      ).rejects.toMatchObject({
        status: 409,
        response: expect.objectContaining({
          code: 'ACCOUNT_CLOSURE_BALANCE_CHANGED',
        }),
      });
      expect(lockedReads).toBe(2);
      expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
    });

    it('#3113 Call 4: createBankTransfer > given accountClosure same-key replay after balance later changed > replays without throwing ACCOUNT_CLOSURE_BALANCE_CHANGED', async () => {
      arrangeBankTransfer();
      mocks.withdrawModel.findOne.mockReturnValue(
        queryResult({
          _id: new Types.ObjectId(VALID_WITHDRAW_ID),
          status: 'pending',
          idempotency_key: 'account-closure:v1:2',
          idempotency_effect_hash: effectHash({
            account_name: 'Alice',
            account_number: '0012345678',
            amount_net: 200,
            bank_name: 'KBANK',
            coupon_code: null,
            currency: 'THB',
          }),
        }),
      );
      jest
        .spyOn(mocks.service, 'checkWithdraw')
        .mockResolvedValue({ netAmount: 15, netAmountTHB: 500 } as never);

      const result = await mocks.service.createBankTransfer(
        { ...closureDto, amount_net: 200, amount_total: 200 } as never,
        VALID_USER_ID,
        'account-closure:v1:2',
        { accountClosure: true },
      );

      expect(result.reused).toBe(true);
      expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
    });

    it('#3113 Call 4: createBankTransfer > given accountClosure with non-THB currency > refuses 400 before lock', async () => {
      arrangeBankTransfer();
      await expect(
        mocks.service.createBankTransfer(
          { ...closureDto, currency: 'USD' } as never,
          VALID_USER_ID,
          'account-closure:v1:2',
          { accountClosure: true },
        ),
      ).rejects.toMatchObject({ status: 400 });
      expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
    });

    // #3113 founder decision 1C (11 Dec 2026): no limit on closure payout
    // attempts. Replaces the Call 4 H2 cap of 10.
    // https://github.com/mygogocash/gogocash-monorepo/issues/3113#issuecomment-7620313302
    it('#3113 founder decision 1C: createBankTransfer > given 10 prior released closure rows > files attempt 11 under lock (no attempt limit)', async () => {
      arrangeBankTransfer();
      // The locked guard's closure-row read sees 10 released attempts; its
      // companion read and any later read see none.
      mocks.withdrawModel.find.mockReturnValue(queryResult([]));
      mocks.withdrawModel.find.mockReturnValueOnce(
        queryResult(
          Array.from({ length: 10 }, (_, i) => ({
            _id: new Types.ObjectId(),
            status: i % 2 === 0 ? 'rejected' : 'returned',
          })),
        ),
      );

      const result = await mocks.service.createBankTransfer(
        closureDto as never,
        VALID_USER_ID,
        'account-closure:v1:11',
        { accountClosure: true },
      );

      expect(result.reused).toBe(false);
      expect(mocks.withdrawModel.create).toHaveBeenCalledTimes(1);
      const created = mocks.withdrawModel.create.mock.calls[0]?.[0]?.[0];
      expect(created?.idempotency_key).toBe('account-closure:v1:11');
    });

    // #3113 slice 2 (slice 1 review LOW 2): the account-closure: key space is
    // the server's. A member key there would file an ordinary, fee-paying row
    // under the closure key and use up the member's one closure payout.
    it.each([
      'account-closure:v1',
      'account-closure:v2',
      'ACCOUNT-CLOSURE:v1',
      '  account-closure:v1  ',
    ])(
      'createBankTransfer > given the member key %p > then 400 IDEMPOTENCY_KEY_RESERVED, before the balance read, and no row',
      async (key) => {
        arrangeBankTransfer();

        await expect(
          mocks.service.createBankTransfer(
            closureDto as never,
            VALID_USER_ID,
            key,
          ),
        ).rejects.toMatchObject({
          status: 400,
          response: { code: 'IDEMPOTENCY_KEY_RESERVED' },
        });
        expect(mocks.service.checkWithdraw).not.toHaveBeenCalled();
        expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
      },
    );

    it('createManualWithdrawRequest > given the member key account-closure:v1 > then 400 IDEMPOTENCY_KEY_RESERVED before user or balance work', async () => {
      await expect(
        mocks.service.createManualWithdrawRequest(
          { address: VALID_ADDRESS, currency: 'USDT', amount: 50 } as never,
          VALID_USER_ID,
          'account-closure:v1',
        ),
      ).rejects.toMatchObject({
        status: 400,
        response: { code: 'IDEMPOTENCY_KEY_RESERVED' },
      });
      expect(mocks.userModel.findOne).not.toHaveBeenCalled();
      expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
    });

    it('create > given the member key account-closure:v1 > then 400 IDEMPOTENCY_KEY_RESERVED before any balance or chain work', async () => {
      mocks.userModel.findOne.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
      });
      const balance = jest
        .spyOn(mocks.service, 'checkWithdraw')
        .mockResolvedValue({ netAmount: 1000, netAmountTHB: 30000 } as never);
      const onChain = jest
        .spyOn(mocks.service, 'createRecordOnChain')
        .mockResolvedValue('0xrecord' as never);

      await expect(
        mocks.service.create(
          { amount_net: 10, currency: 'USD', chain: 137 } as never,
          VALID_USER_ID,
          'account-closure:v1',
        ),
      ).rejects.toMatchObject({
        status: 400,
        response: { code: 'IDEMPOTENCY_KEY_RESERVED' },
      });
      expect(balance).not.toHaveBeenCalled();
      expect(onChain).not.toHaveBeenCalled();
      expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
    });

    // The #4740 review N2: every route judges the trimmed key. On the MiniPay
    // lane a padded reserved key would otherwise be stored trimmed.
    it('createManualWithdrawRequest > given the padded member key "  account-closure:v1  " > then 400 IDEMPOTENCY_KEY_RESERVED before user or balance work', async () => {
      await expect(
        mocks.service.createManualWithdrawRequest(
          { address: VALID_ADDRESS, currency: 'USDT', amount: 50 } as never,
          VALID_USER_ID,
          '  account-closure:v1  ',
        ),
      ).rejects.toMatchObject({
        status: 400,
        response: { code: 'IDEMPOTENCY_KEY_RESERVED' },
      });
      expect(mocks.userModel.findOne).not.toHaveBeenCalled();
      expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
    });

    it('create > given the padded member key "  account-closure:v1  " > then 400 IDEMPOTENCY_KEY_RESERVED before any balance or chain work', async () => {
      mocks.userModel.findOne.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
      });
      const balance = jest
        .spyOn(mocks.service, 'checkWithdraw')
        .mockResolvedValue({ netAmount: 1000, netAmountTHB: 30000 } as never);
      const onChain = jest
        .spyOn(mocks.service, 'createRecordOnChain')
        .mockResolvedValue('0xrecord' as never);

      await expect(
        mocks.service.create(
          { amount_net: 10, currency: 'USD', chain: 137 } as never,
          VALID_USER_ID,
          '  account-closure:v1  ',
        ),
      ).rejects.toMatchObject({
        status: 400,
        response: { code: 'IDEMPOTENCY_KEY_RESERVED' },
      });
      expect(balance).not.toHaveBeenCalled();
      expect(onChain).not.toHaveBeenCalled();
      expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
    });
  });

  // #1890 / #1912 item 5 — every intake lane must stamp the requester's launch
  // market onto the row it writes. A lane that forgets does not fail loudly: it
  // writes an unmarked row that the admin market filter then buckets as TH, so
  // a VN payout silently shows up in the Thai queue.
  describe('market denormalisation on withdrawal creation', () => {
    function feeRate() {
      mocks.feeRateModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue({
          minimum_withdraw_thb: 100,
          minimum_withdraw_usd: 5,
          fee_withdraw_thb: 20,
          fee_withdraw_usd: 1,
        }),
      });
    }

    // TH rather than VN on purpose: the per-market payout-rail gate
    // (`withdraw-gate.ts`) refuses bank transfer outside TH, so VN can never
    // reach a create on this lane. TH still proves the stamp — an unstamped row
    // reads back `undefined`, not 'TH'.
    it('createBankTransfer > stamps the requester market on the persisted row', async () => {
      const userId = new Types.ObjectId(VALID_USER_ID);
      mocks.userModel.findOne.mockResolvedValue({
        _id: userId,
        username: 'alice',
        market: 'TH',
      });
      mocks.userModel.findOneAndUpdate.mockResolvedValue({ _id: userId });
      feeRate();
      jest
        .spyOn(mocks.service, 'checkWithdraw')
        .mockResolvedValue({ netAmount: 1_000, netAmountTHB: 35_000 } as never);
      jest
        .spyOn(mocks.service, 'checkWithdrawMyCashback')
        .mockResolvedValue({ availableTHB: 0, availableUSD: 0 } as never);
      mocks.withdrawModel.findOne.mockReturnValue(queryResult(null));
      mocks.withdrawModel.create.mockResolvedValue([
        { _id: new Types.ObjectId(), amount_net: 500, withdraw_fee_final: 1 },
      ]);

      await mocks.service.createBankTransfer(
        {
          account_name: 'Alice',
          account_number: '0012345678',
          amount_net: 500,
          amount_total: 0,
          bank_name: 'KBANK',
          currency: 'USD',
        } as never,
        VALID_USER_ID,
        'idem-market-vn',
      );

      expect(mocks.withdrawModel.create.mock.calls[0][0][0].market).toBe('TH');
    });

    /**
     * #1953 — the invariant the whole cutover rests on.
     *
     * The per-market launch and brake state now lives in Mongo, so a failed read
     * means the state is UNKNOWN. Unknown is not the same as open. If this ever
     * degrades to a permissive default, a database blip becomes an unbraked
     * payout window — including releasing a brake an operator deliberately
     * pulled. TH is used here on purpose: even the home market, which can never
     * be unlaunched, must not transact on a state nobody could read.
     *
     * The read is intentionally left to propagate rather than being wrapped in a
     * catch that maps it to a friendlier 503. Every other Mongo failure on this
     * path surfaces the same way, and a catch here is the exact shape a future
     * edit would turn into a default.
     */
    it('createBankTransfer > given the recorded market state cannot be read > then intake is refused and nothing is written', async () => {
      const userId = new Types.ObjectId(VALID_USER_ID);
      mocks.userModel.findOne.mockResolvedValue({
        _id: userId,
        username: 'alice',
        market: 'TH',
      });
      mocks.userModel.findOneAndUpdate.mockResolvedValue({ _id: userId });
      feeRate();
      jest
        .spyOn(mocks.service, 'checkWithdraw')
        .mockResolvedValue({ netAmount: 1_000, netAmountTHB: 35_000 } as never);
      jest
        .spyOn(mocks.service, 'checkWithdrawMyCashback')
        .mockResolvedValue({ availableTHB: 0, availableUSD: 0 } as never);
      mocks.withdrawModel.findOne.mockReturnValue(queryResult(null));
      // Deliberately leave the write path fully mocked and satisfiable. If the
      // gate ever degrades to a permissive default this request SUCCEEDS rather
      // than crashing on a missing stub, so the failure below is the invariant
      // breaking and not a fixture gap.
      mocks.withdrawModel.create.mockResolvedValue([
        { _id: new Types.ObjectId(), amount_net: 500, withdraw_fee_final: 1 },
      ]);
      mocks.marketAvailability.getAvailability.mockRejectedValue(
        new Error('market_availability read failed'),
      );

      await expect(
        mocks.service.createBankTransfer(
          {
            account_name: 'Alice',
            account_number: '0012345678',
            amount_net: 500,
            amount_total: 0,
            bank_name: 'KBANK',
            currency: 'USD',
          } as never,
          VALID_USER_ID,
          'idem-availability-unreadable',
        ),
      ).rejects.toThrow('market_availability read failed');

      expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
    });

    // A legacy account with no market must NOT be stamped 'TH' at write time —
    // that would assert a fact the account never carried. It stays unmarked and
    // the read filter folds it into the TH view.
    it('createBankTransfer > given a requester with no market > then the row is left unmarked', async () => {
      const userId = new Types.ObjectId(VALID_USER_ID);
      mocks.userModel.findOne.mockResolvedValue({
        _id: userId,
        username: 'alice',
      });
      mocks.userModel.findOneAndUpdate.mockResolvedValue({ _id: userId });
      feeRate();
      jest
        .spyOn(mocks.service, 'checkWithdraw')
        .mockResolvedValue({ netAmount: 1_000, netAmountTHB: 35_000 } as never);
      jest
        .spyOn(mocks.service, 'checkWithdrawMyCashback')
        .mockResolvedValue({ availableTHB: 0, availableUSD: 0 } as never);
      mocks.withdrawModel.findOne.mockReturnValue(queryResult(null));
      mocks.withdrawModel.create.mockResolvedValue([
        { _id: new Types.ObjectId(), amount_net: 500, withdraw_fee_final: 1 },
      ]);

      await mocks.service.createBankTransfer(
        {
          account_name: 'Alice',
          account_number: '0012345678',
          amount_net: 500,
          amount_total: 0,
          bank_name: 'KBANK',
          currency: 'USD',
        } as never,
        VALID_USER_ID,
        'idem-market-none',
      );

      expect(
        mocks.withdrawModel.create.mock.calls[0][0][0].market,
      ).toBeUndefined();
    });

    it('createManualWithdrawRequest > stamps the requester market on the persisted row', async () => {
      mocks.userModel.findOne.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
        email: 'member@gogocash.co',
        username: 'alice',
        market: 'PH',
      });
      mocks.userModel.findOneAndUpdate.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
      });
      jest
        .spyOn(mocks.service, 'checkWithdraw')
        .mockResolvedValue({ netAmount: 100 } as never);
      mocks.withdrawModel.findOne.mockReturnValue(queryResult(null));
      mocks.withdrawModel.create.mockResolvedValue([
        { _id: 'w1', amount_net: 50 },
      ]);

      await mocks.service.createManualWithdrawRequest(
        {
          address: VALID_ADDRESS,
          amount: 50,
          currency: 'USDT',
        } as never,
        VALID_USER_ID,
        'manual-idem-market',
      );

      expect(mocks.withdrawModel.create.mock.calls[0][0][0].market).toBe('PH');
    });
  });

  describe('create / createBankTransfer balance gate (V-2)', () => {
    it('create > given requested amount exceeds available USD balance > then rejects with HTTP 400, no on-chain call, no record', async () => {
      mocks.userModel.findOne.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
      });
      mocks.userModel.findOneAndUpdate.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
      });
      mocks.withdrawModel.findOne.mockReturnValue(queryResult(null));
      jest
        .spyOn(mocks.service, 'checkWithdraw')
        .mockResolvedValue({ netAmount: 10, netAmountTHB: 300 } as never);
      const onChain = jest
        .spyOn(mocks.service, 'createRecordOnChain')
        .mockResolvedValue('0xrecord' as never);

      await expect(
        mocks.service.create(
          { amount_net: 100, currency: 'USD' } as never,
          VALID_USER_ID,
          'idem-over-usd',
        ),
      ).rejects.toMatchObject({ status: 400 });
      expect(onChain).not.toHaveBeenCalled();
      expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
    });

    it('create > given requested THB amount exceeds available THB balance > then rejects with HTTP 400', async () => {
      mocks.userModel.findOne.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
      });
      mocks.userModel.findOneAndUpdate.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
      });
      mocks.withdrawModel.findOne.mockReturnValue(queryResult(null));
      jest
        .spyOn(mocks.service, 'checkWithdraw')
        .mockResolvedValue({ netAmount: 1000, netAmountTHB: 50 } as never);
      jest
        .spyOn(mocks.service, 'createRecordOnChain')
        .mockResolvedValue('0xrecord' as never);

      await expect(
        mocks.service.create(
          { amount_net: 200, currency: 'THB' } as never,
          VALID_USER_ID,
          'idem-over-thb',
        ),
      ).rejects.toMatchObject({ status: 400 });
      expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
    });

    it('createBankTransfer > given requested amount exceeds available balance > then rejects with HTTP 400 and does not create a record', async () => {
      mocks.userModel.findOne.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
      });
      mocks.userModel.findOneAndUpdate.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
      });
      mocks.withdrawModel.findOne.mockReturnValue(queryResult(null));
      // Fee mock so the minimum-amount check passes and the only thing standing
      // between the request and a DB write is the balance gate under test.
      mocks.feeRateModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue({
          minimum_withdraw_thb: 100,
          minimum_withdraw_usd: 5,
          fee_withdraw_thb: 20,
          fee_withdraw_usd: 1,
        }),
      });
      mocks.withdrawFeeCouponRedemptionModel.countDocuments.mockReturnValue({
        exec: jest.fn().mockResolvedValue(0),
      });
      jest
        .spyOn(mocks.service, 'checkWithdraw')
        .mockResolvedValue({ netAmount: 10, netAmountTHB: 300 } as never);

      await expect(
        mocks.service.createBankTransfer(
          {
            account_name: 'Alice',
            account_number: '0012345678',
            amount_net: 100,
            amount_total: 100,
            bank_name: 'KBANK',
            currency: 'USD',
          } as never,
          VALID_USER_ID,
          'idem-over-balance',
        ),
      ).rejects.toMatchObject({ status: 400 });
      expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
      expect(mocks.analytics.capture).toHaveBeenCalledWith(
        'withdraw_blocked',
        expect.objectContaining({ userId: VALID_USER_ID }),
        expect.objectContaining({
          block_reason: 'risk',
          amount_band: '100-500',
        }),
      );
      expect(mocks.analytics.capture).not.toHaveBeenCalledWith(
        'withdraw_requested',
        expect.anything(),
        expect.anything(),
      );
    });

    it('createBankTransfer > given client amount_total is zero > then reserves the validated amount_net server-side', async () => {
      const userId = new Types.ObjectId(VALID_USER_ID);
      mocks.userModel.findOne.mockResolvedValue({
        _id: userId,
        username: 'alice',
      });
      mocks.userModel.findOneAndUpdate.mockResolvedValue({ _id: userId });
      mocks.feeRateModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue({
          minimum_withdraw_thb: 100,
          minimum_withdraw_usd: 5,
          fee_withdraw_thb: 20,
          fee_withdraw_usd: 1,
        }),
      });
      jest
        .spyOn(mocks.service, 'checkWithdraw')
        .mockResolvedValue({ netAmount: 1_000, netAmountTHB: 35_000 } as never);
      jest
        .spyOn(mocks.service, 'checkWithdrawMyCashback')
        .mockResolvedValue({ availableTHB: 0, availableUSD: 0 } as never);
      mocks.withdrawModel.findOne.mockReturnValue(queryResult(null));
      const createdWithdrawId = new Types.ObjectId();
      mocks.withdrawModel.create.mockResolvedValue([
        {
          _id: createdWithdrawId,
          amount_net: 500,
          withdraw_fee_final: 1,
        },
      ]);

      await mocks.service.createBankTransfer(
        {
          account_name: 'Alice',
          account_number: '0012345678',
          amount_net: 500,
          amount_total: 0,
          bank_name: 'KBANK',
          currency: 'USD',
        } as never,
        VALID_USER_ID,
        'idem-server-amount',
      );

      const persisted = mocks.withdrawModel.create.mock.calls[0][0][0];
      expect(persisted.amount_net).toBe(500);
      expect(persisted.amount_total).toBe(500);
      expect(mocks.analytics.capture).toHaveBeenCalledWith(
        'withdraw_requested',
        expect.objectContaining({ userId: VALID_USER_ID }),
        expect.objectContaining({
          withdraw_method: 'bank_transfer',
          amount_band: '500-1000',
          currency: 'USD',
          withdrawal_id_hash: hashAnalyticsId(
            'withdrawal',
            createdWithdrawId.toString(),
          ),
        }),
      );
      const props = mocks.analytics.capture.mock.calls[0]?.[2] ?? {};
      for (const banned of [
        'account_name',
        'account_number',
        'bank_name',
        'address',
      ]) {
        expect(props).not.toHaveProperty(banned);
      }
      expect(mocks.adminActivity.appendRequired).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'withdraw.created',
          actor_type: 'customer',
          actor_id: VALID_USER_ID,
          actor_label: 'alice',
          metadata: expect.objectContaining({
            amount_net: 500,
            currency: 'USD',
            method: 'bank_transfer',
          }),
        }),
        expect.anything(),
      );
      expect(mocks.adminActivity.append).not.toHaveBeenCalled();
    });

    it('createBankTransfer > given slot one was released while slot two remains > then reuses slot one transactionally', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-08-10T12:00:00.000Z'));
      const userId = new Types.ObjectId(VALID_USER_ID);
      const membershipId = new Types.ObjectId();
      const createdWithdrawId = new Types.ObjectId();
      const originalPurchaseAt = new Date('2026-07-15T04:00:00.000Z');
      mocks.userModel.findOne.mockResolvedValue({
        _id: userId,
        username: 'member',
      });
      mocks.userModel.findOneAndUpdate.mockResolvedValue({ _id: userId });
      mocks.withdrawModel.findOne.mockReturnValue(queryResult(null));
      mocks.feeRateModel.findOne.mockReturnValue(
        queryResult({
          minimum_withdraw_thb: 100,
          minimum_withdraw_usd: 5,
          fee_withdraw_thb: 30,
          fee_withdraw_usd: 1,
        }),
      );
      jest
        .spyOn(mocks.service, 'checkWithdraw')
        .mockResolvedValue({ netAmount: 1_000, netAmountTHB: 35_000 } as never);
      mocks.membershipModel.findOne.mockReturnValue(
        queryResult({
          _id: membershipId,
          original_purchase_at: originalPurchaseAt,
          start_date: new Date('2026-08-01T04:00:00.000Z'),
          end_date: new Date('2027-07-15T04:00:00.000Z'),
          last_verified_at: new Date(),
          provider_entitlement_id: 'gogopass',
          provider_environment: 'production',
          provider_product_id: 'gogopass_monthly_thb',
          source: 'revenuecat',
          status: 'active',
          tier_id: revenueCatOptions.tierId,
        }),
      );
      mocks.gogopassBenefitRedemptionModel.find.mockReturnValue(
        queryResult([{ slot: 2 }]),
      );
      mocks.withdrawModel.create.mockResolvedValue([
        {
          _id: createdWithdrawId,
          withdraw_fee_base: 30,
          withdraw_fee_discount: 20,
          withdraw_fee_final: 10,
        },
      ]);

      await mocks.service.createBankTransfer(
        {
          account_name: 'Member',
          account_number: '0012345678',
          amount_net: 500,
          bank_name: 'KBANK',
          currency: 'THB',
        } as never,
        VALID_USER_ID,
        'idem-gogopass-waiver',
      );

      const persisted = mocks.withdrawModel.create.mock.calls[0][0][0];
      expect(persisted).toEqual(
        expect.objectContaining({
          gogopass_fee_waiver: 20,
          gogopass_benefit_slot: 1,
          withdraw_fee_base: 30,
          withdraw_fee_discount: 20,
          withdraw_fee_final: 10,
        }),
      );
      expect(mocks.gogopassBenefitRedemptionModel.create).toHaveBeenCalledWith(
        [
          expect.objectContaining({
            benefit_key: 'withdraw_fee_waiver_v1',
            discount_amount: 20,
            final_fee: 10,
            membership_id: membershipId,
            period_end: new Date('2026-08-15T04:00:00.000Z'),
            period_start: new Date('2026-07-15T04:00:00.000Z'),
            slot: 1,
            user_id: userId,
            withdraw_id: createdWithdrawId,
          }),
        ],
        expect.objectContaining({ session: expect.anything() }),
      );
    });

    it('createBankTransfer > given displayed full THB balance with fractional satang > then reserves the cent-denominated amount', async () => {
      const userId = new Types.ObjectId(VALID_USER_ID);
      mocks.userModel.findOne.mockResolvedValue({
        _id: userId,
        username: 'nattinan',
      });
      mocks.userModel.findOneAndUpdate.mockResolvedValue({ _id: userId });
      mocks.feeRateModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue({
          minimum_withdraw_thb: 50,
          minimum_withdraw_usd: 5,
          fee_withdraw_thb: 20,
          fee_withdraw_usd: 1,
        }),
      });
      jest.spyOn(mocks.service, 'checkWithdraw').mockResolvedValue({
        netAmount: 2.5,
        netAmountTHB: 88.386,
      } as never);
      mocks.withdrawModel.findOne.mockReturnValue(queryResult(null));
      mocks.withdrawModel.create.mockResolvedValue([
        {
          _id: new Types.ObjectId(),
          amount_net: 88.38,
          withdraw_fee_final: 20,
        },
      ]);

      // #3106: 88.386 is displayed cut, as 88.38, and that is the full balance.
      await expect(
        mocks.service.createBankTransfer(
          {
            account_name: 'Nattinan',
            account_number: '3244343886',
            amount_net: 88.38,
            amount_total: 88.38,
            bank_name: 'Siam Commercial Bank',
            currency: 'THB',
          } as never,
          VALID_USER_ID,
          'idem-thb-full-balance',
        ),
      ).resolves.toMatchObject({
        data: expect.objectContaining({ amount_net: 88.38 }),
      });

      const persisted = mocks.withdrawModel.create.mock.calls[0][0][0];
      expect(persisted.amount_net).toBe(88.38);
      expect(persisted.amount_total).toBe(88.38);
    });

    it('createBankTransfer > given a balance with fractional satang > then refuses the rounded-up satang before persistence (#3106)', async () => {
      const userId = new Types.ObjectId(VALID_USER_ID);
      mocks.userModel.findOne.mockResolvedValue({
        _id: userId,
        username: 'nattinan',
      });
      mocks.userModel.findOneAndUpdate.mockResolvedValue({ _id: userId });
      mocks.feeRateModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue({
          minimum_withdraw_thb: 50,
          minimum_withdraw_usd: 5,
          fee_withdraw_thb: 20,
          fee_withdraw_usd: 1,
        }),
      });
      jest.spyOn(mocks.service, 'checkWithdraw').mockResolvedValue({
        netAmount: 2.5,
        netAmountTHB: 88.386,
      } as never);
      mocks.withdrawModel.findOne.mockReturnValue(queryResult(null));
      mocks.withdrawModel.create.mockResolvedValue([
        {
          _id: new Types.ObjectId(),
          amount_net: 88.39,
          withdraw_fee_final: 20,
        },
      ]);

      await expect(
        mocks.service.createBankTransfer(
          {
            account_name: 'Nattinan',
            account_number: '3244343886',
            amount_net: 88.39,
            amount_total: 88.39,
            bank_name: 'Siam Commercial Bank',
            currency: 'THB',
          } as never,
          VALID_USER_ID,
          'idem-thb-rounded-up-satang',
        ),
      ).rejects.toMatchObject({
        status: 400,
        response: {
          message: 'Requested amount exceeds available balance (88.38 THB)',
        },
      });
      expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
    });

    it('createBankTransfer > given a fractional-satang THB request > then rejects before balance or persistence', async () => {
      mocks.userModel.findOne.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
        username: 'nattinan',
      });

      await expect(
        mocks.service.createBankTransfer(
          {
            account_name: 'Nattinan',
            account_number: '3244343886',
            amount_net: 88.394,
            amount_total: 88.394,
            bank_name: 'Siam Commercial Bank',
            currency: 'THB',
          } as never,
          VALID_USER_ID,
          'idem-thb-fractional-satang',
        ),
      ).rejects.toMatchObject({
        response: {
          message: 'THB withdrawal amounts must use at most 2 decimal places.',
        },
        status: 400,
      });
      expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
    });

    it('createBankTransfer > given server MyCashback > then companion is linked and classified as bank transfer', async () => {
      const userId = new Types.ObjectId(VALID_USER_ID);
      const myCashbackId = new Types.ObjectId();
      mocks.userModel.findOne.mockResolvedValue({ _id: userId });
      mocks.userModel.findOneAndUpdate.mockResolvedValue({ _id: userId });
      mocks.withdrawModel.findOne.mockReturnValue(queryResult(null));
      mocks.feeRateModel.findOne.mockReturnValue(
        queryResult({
          minimum_withdraw_thb: 1,
          minimum_withdraw_usd: 1,
          fee_withdraw_thb: 0,
          fee_withdraw_usd: 0,
        }),
      );
      jest
        .spyOn(mocks.service, 'checkWithdraw')
        .mockResolvedValue({ netAmount: 100, netAmountTHB: 3_500 } as never);
      jest.spyOn(mocks.service, 'checkWithdrawMyCashback').mockResolvedValue({
        availableTHB: 50,
        availableUSD: 0,
        conversionIdMyCashback: [myCashbackId],
      } as never);
      const primaryId = new Types.ObjectId();
      mocks.withdrawModel.create
        .mockResolvedValueOnce([{ _id: primaryId }])
        .mockResolvedValueOnce([{ _id: new Types.ObjectId() }]);

      await mocks.service.createBankTransfer(
        {
          account_name: 'Alice',
          account_number: '0012345678',
          amount_net: 500,
          bank_name: 'KBANK',
          currency: 'THB',
          include_mycashback: true,
        } as never,
        VALID_USER_ID,
        'idem-bank-mcb',
      );

      const companion = mocks.withdrawModel.create.mock.calls[1][0][0];
      expect(companion).toMatchObject({
        amount_net: 50,
        amount_total: 50,
        method: 'bank_transfer',
        status: 'pending',
      });
      expect(String(companion.parent_withdraw_id)).toBe(String(primaryId));
      expect(companion.mycashback_id.map(String)).toEqual([
        String(myCashbackId),
      ]);
      expect(mocks.withdrawModel.updateOne).toHaveBeenCalledWith(
        { _id: primaryId },
        { $set: { mycashback_companion_amount: 50 } },
        { session: expect.anything() },
      );
    });

    it('createBankTransfer > given include_mycashback and MCB ≥ X (#2766) > then books X on both legs', async () => {
      const userId = new Types.ObjectId(VALID_USER_ID);
      const myCashbackId = new Types.ObjectId();
      mocks.userModel.findOne.mockResolvedValue({ _id: userId });
      mocks.userModel.findOneAndUpdate.mockResolvedValue({ _id: userId });
      mocks.withdrawModel.findOne.mockReturnValue(queryResult(null));
      mocks.feeRateModel.findOne.mockReturnValue(
        queryResult({
          minimum_withdraw_thb: 1,
          minimum_withdraw_usd: 1,
          fee_withdraw_thb: 20,
          fee_withdraw_usd: 0,
        }),
      );
      jest
        .spyOn(mocks.service, 'checkWithdraw')
        .mockResolvedValue({ netAmount: 200, netAmountTHB: 200 } as never);
      jest.spyOn(mocks.service, 'checkWithdrawMyCashback').mockResolvedValue({
        availableTHB: 130,
        availableUSD: 0,
        conversionIdMyCashback: [myCashbackId],
      } as never);
      const primaryId = new Types.ObjectId();
      mocks.withdrawModel.create
        .mockResolvedValueOnce([
          { _id: primaryId, withdraw_fee_final: 20, amount_net: 88 },
        ])
        .mockResolvedValueOnce([{ _id: new Types.ObjectId() }]);

      await mocks.service.createBankTransfer(
        {
          account_name: 'Alice',
          account_number: '0012345678',
          amount_net: 88,
          bank_name: 'KBANK',
          currency: 'THB',
          include_mycashback: true,
        } as never,
        VALID_USER_ID,
        'idem-bank-mcb-ge-x',
      );

      const companion = mocks.withdrawModel.create.mock.calls[1][0][0];
      expect(companion.amount_net).toBe(88);
      expect(mocks.withdrawModel.updateOne).toHaveBeenCalledWith(
        { _id: primaryId },
        { $set: { mycashback_companion_amount: 88 } },
        { session: expect.anything() },
      );
      expect(mocks.opsAlerts.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'ops.withdrawal.requested',
          vars: expect.objectContaining({ amount: '156.00' }),
        }),
      );
    });

    it('createBankTransfer > given include_mycashback and MCB < X (#2766) > then books X GGC and the full MCB balance', async () => {
      const userId = new Types.ObjectId(VALID_USER_ID);
      const myCashbackId = new Types.ObjectId();
      mocks.userModel.findOne.mockResolvedValue({ _id: userId });
      mocks.userModel.findOneAndUpdate.mockResolvedValue({ _id: userId });
      mocks.withdrawModel.findOne.mockReturnValue(queryResult(null));
      mocks.feeRateModel.findOne.mockReturnValue(
        queryResult({
          minimum_withdraw_thb: 1,
          minimum_withdraw_usd: 1,
          fee_withdraw_thb: 20,
          fee_withdraw_usd: 0,
        }),
      );
      jest
        .spyOn(mocks.service, 'checkWithdraw')
        .mockResolvedValue({ netAmount: 200, netAmountTHB: 200 } as never);
      jest.spyOn(mocks.service, 'checkWithdrawMyCashback').mockResolvedValue({
        availableTHB: 40,
        availableUSD: 0,
        conversionIdMyCashback: [myCashbackId],
      } as never);
      const primaryId = new Types.ObjectId();
      mocks.withdrawModel.create
        .mockResolvedValueOnce([
          { _id: primaryId, withdraw_fee_final: 20, amount_net: 88 },
        ])
        .mockResolvedValueOnce([{ _id: new Types.ObjectId() }]);

      await mocks.service.createBankTransfer(
        {
          account_name: 'Alice',
          account_number: '0012345678',
          amount_net: 88,
          bank_name: 'KBANK',
          currency: 'THB',
          include_mycashback: true,
        } as never,
        VALID_USER_ID,
        'idem-bank-mcb-lt-x',
      );

      const companion = mocks.withdrawModel.create.mock.calls[1][0][0];
      expect(companion.amount_net).toBe(40);
      expect(mocks.withdrawModel.updateOne).toHaveBeenCalledWith(
        { _id: primaryId },
        { $set: { mycashback_companion_amount: 40 } },
        { session: expect.anything() },
      );
      expect(mocks.opsAlerts.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          vars: expect.objectContaining({ amount: '108.00' }),
        }),
      );
    });

    it('createBankTransfer > given include_mycashback and no MCB (#2766) > then rejects instead of booking GGC only', async () => {
      const userId = new Types.ObjectId(VALID_USER_ID);
      mocks.userModel.findOne.mockResolvedValue({ _id: userId });
      mocks.userModel.findOneAndUpdate.mockResolvedValue({ _id: userId });
      mocks.withdrawModel.findOne.mockReturnValue(queryResult(null));
      mocks.feeRateModel.findOne.mockReturnValue(
        queryResult({
          minimum_withdraw_thb: 1,
          minimum_withdraw_usd: 1,
          fee_withdraw_thb: 20,
          fee_withdraw_usd: 0,
        }),
      );
      jest
        .spyOn(mocks.service, 'checkWithdraw')
        .mockResolvedValue({ netAmount: 200, netAmountTHB: 200 } as never);
      jest.spyOn(mocks.service, 'checkWithdrawMyCashback').mockResolvedValue({
        availableTHB: 0,
        availableUSD: 0,
        conversionIdMyCashback: [],
      } as never);
      mocks.withdrawModel.create.mockResolvedValueOnce([
        { _id: new Types.ObjectId(), withdraw_fee_final: 20, amount_net: 88 },
      ]);

      await expect(
        mocks.service.createBankTransfer(
          {
            account_name: 'Alice',
            account_number: '0012345678',
            amount_net: 88,
            bank_name: 'KBANK',
            currency: 'THB',
            include_mycashback: true,
          } as never,
          VALID_USER_ID,
          'idem-bank-mcb-zero',
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('createBankTransfer > given an exact command replay > then returns the original before fee or balance work', async () => {
      const userId = new Types.ObjectId(VALID_USER_ID);
      const existing = {
        _id: new Types.ObjectId(),
        idempotency_effect_hash: effectHash({
          account_name: 'Alice',
          account_number: '0012345678',
          amount_net: 500,
          bank_name: 'KBANK',
          coupon_code: null,
          currency: 'THB',
        }),
        status: 'pending',
      };
      mocks.userModel.findOne.mockResolvedValue({ _id: userId });
      mocks.userModel.findOneAndUpdate.mockResolvedValue({ _id: userId });
      mocks.withdrawModel.findOne.mockReturnValue(queryResult(existing));
      const balance = jest.spyOn(mocks.service, 'checkWithdraw');

      const result = await mocks.service.createBankTransfer(
        {
          account_name: 'Alice',
          account_number: '0012345678',
          amount_net: 500,
          bank_name: 'KBANK',
          currency: 'THB',
        } as never,
        VALID_USER_ID,
        'idem-bank-replay',
      );

      expect(result).toMatchObject({ data: existing, reused: true });
      expect(mocks.feeRateModel.findOne).not.toHaveBeenCalled();
      expect(balance).not.toHaveBeenCalled();
      expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
      expect(mocks.adminActivity.appendRequired).not.toHaveBeenCalled();
      expect(mocks.adminActivity.append).not.toHaveBeenCalled();
      // Idempotent replay must not re-emit the funnel event.
      expect(mocks.analytics.capture).not.toHaveBeenCalled();
    });

    it('createBankTransfer > given a reused key with a different effect > then rejects without a write', async () => {
      const userId = new Types.ObjectId(VALID_USER_ID);
      mocks.userModel.findOne.mockResolvedValue({ _id: userId });
      mocks.userModel.findOneAndUpdate.mockResolvedValue({ _id: userId });
      mocks.withdrawModel.findOne.mockReturnValue(
        queryResult({ idempotency_effect_hash: 'different' }),
      );

      await expect(
        mocks.service.createBankTransfer(
          {
            account_name: 'Alice',
            account_number: '0012345678',
            amount_net: 500,
            bank_name: 'KBANK',
            currency: 'THB',
          } as never,
          VALID_USER_ID,
          'idem-bank-conflict',
        ),
      ).rejects.toMatchObject({ status: 409 });
      expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
    });

    it('createBankTransfer > given a settled command replayed under its key > then refuses with the settled code (#4558)', async () => {
      const userId = new Types.ObjectId(VALID_USER_ID);
      mocks.userModel.findOne.mockResolvedValue({ _id: userId });
      mocks.userModel.findOneAndUpdate.mockResolvedValue({ _id: userId });
      mocks.withdrawModel.findOne.mockReturnValue(
        queryResult({
          _id: new Types.ObjectId(),
          idempotency_effect_hash: effectHash({
            account_name: 'Alice',
            account_number: '0012345678',
            amount_net: 500,
            bank_name: 'KBANK',
            coupon_code: null,
            currency: 'THB',
          }),
          status: 'completed',
        }),
      );

      const refusal: unknown = await mocks.service
        .createBankTransfer(
          {
            account_name: 'Alice',
            account_number: '0012345678',
            amount_net: 500,
            bank_name: 'KBANK',
            currency: 'THB',
          } as never,
          VALID_USER_ID,
          'idem-bank-settled',
        )
        .catch((caught: unknown) => caught);

      expect(refusal).toBeInstanceOf(ConflictException);
      expect(refusal).toMatchObject({
        status: 409,
        response: { code: 'IDEMPOTENCY_KEY_ALREADY_SETTLED' },
      });
      expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
    });

    it('createBankTransfer > given a legacy client without a command header > then assigns an isolated compatibility key', async () => {
      const userId = new Types.ObjectId(VALID_USER_ID);
      mocks.userModel.findOne.mockResolvedValue({ _id: userId });
      mocks.userModel.findOneAndUpdate.mockResolvedValue({ _id: userId });
      mocks.withdrawModel.findOne.mockReturnValue(queryResult(null));
      mocks.feeRateModel.findOne.mockReturnValue(
        queryResult({
          minimum_withdraw_thb: 1,
          minimum_withdraw_usd: 1,
          fee_withdraw_thb: 0,
          fee_withdraw_usd: 0,
        }),
      );
      jest
        .spyOn(mocks.service, 'checkWithdraw')
        .mockResolvedValue({ netAmount: 100, netAmountTHB: 3_500 } as never);
      jest
        .spyOn(mocks.service, 'checkWithdrawMyCashback')
        .mockResolvedValue({ availableTHB: 0, availableUSD: 0 } as never);
      mocks.withdrawModel.create.mockResolvedValue([
        { _id: new Types.ObjectId() },
      ]);

      await mocks.service.createBankTransfer(
        {
          account_name: 'Alice',
          account_number: '0012345678',
          amount_net: 500,
          bank_name: 'KBANK',
          currency: 'THB',
        } as never,
        VALID_USER_ID,
      );

      const persisted = mocks.withdrawModel.create.mock.calls[0][0][0];
      expect(persisted.idempotency_key).toMatch(/^legacy:/);
    });

    it('createBankTransfer > given a no-header retry after a lost response > then reconciles the prior legacy effect', async () => {
      const userId = new Types.ObjectId(VALID_USER_ID);
      const existing = {
        _id: new Types.ObjectId(),
        idempotency_effect_hash: effectHash({
          account_name: 'Alice',
          account_number: '0012345678',
          amount_net: 500,
          bank_name: 'KBANK',
          coupon_code: null,
          currency: 'THB',
        }),
        idempotency_key: 'legacy:original-command',
        status: 'pending',
      };
      mocks.userModel.findOne.mockResolvedValue({ _id: userId });
      mocks.userModel.findOneAndUpdate.mockResolvedValue({ _id: userId });
      mocks.withdrawModel.findOne.mockReturnValue(queryResult(existing));

      const result = await mocks.service.createBankTransfer(
        {
          account_name: 'Alice',
          account_number: '0012345678',
          amount_net: 500,
          bank_name: 'KBANK',
          currency: 'THB',
        } as never,
        VALID_USER_ID,
      );

      expect(result).toMatchObject({ data: existing, reused: true });
      expect(mocks.feeRateModel.findOne).not.toHaveBeenCalled();
      expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
      expect(mocks.withdrawModel.findOne).toHaveBeenCalledWith(
        expect.objectContaining({
          idempotency_effect_hash: existing.idempotency_effect_hash,
          idempotency_key: /^legacy:/,
          // #3113: a returned transfer released its money like a rejection,
          // so it is not a command a fresh request can be reconciled to.
          status: { $nin: ['rejected', 'returned'] },
        }),
      );
    });
  });

  // ---------------------------------------------------------------------------
  // create status (V-2b) — on-chain withdrawals are created 'pending'; the
  // server no longer self-approves from a client-supplied tx_hash. An admin
  // confirms settlement via approveWithdrawRequest.
  // ---------------------------------------------------------------------------
  describe('create status + approveWithdrawRequest (V-2b)', () => {
    const setupCreate = () => {
      mocks.userModel.findOne.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
      });
      mocks.userModel.findOneAndUpdate.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
      });
      jest.spyOn(mocks.service, 'checkWithdraw').mockResolvedValue({
        data: [{ conversion_id: 1 }],
        netAmount: 1000,
        netAmountTHB: 1000,
      } as never);
      jest
        .spyOn(mocks.service, 'createRecordOnChain')
        .mockResolvedValue('0xrecord' as never);
      jest
        .spyOn(mocks.service, 'checkWithdrawMyCashback')
        .mockResolvedValue({ availableTHB: 0, availableUSD: 0 } as never);
      mocks.withdrawModel.create.mockResolvedValue([{ _id: 'w1' }]);
      mocks.withdrawModel.findOne.mockReturnValue(queryResult(null));
      mocks.withdrawModel.findOneAndUpdate.mockResolvedValue({
        _id: 'w1',
        status: 'pending',
        tx_hash_record: '0xrecord',
      });
    };

    it('create > given a client tx_hash > then persists status "pending" (no client self-approval)', async () => {
      setupCreate();
      mocks.withdrawModel.findOne.mockReturnValue(queryResult(null));

      await mocks.service.create(
        {
          amount_net: 10,
          amount_total: 10,
          chain: 137,
          conversion_ids: [1],
          currency: 'USD',
          tx_hash: `0x${'A'.repeat(64)}`,
        } as never,
        VALID_USER_ID,
      );

      const persisted = mocks.withdrawModel.create.mock.calls[0][0][0];
      expect(persisted.status).toBe('pending');
      expect(persisted.tx_hash).toBe(`0x${'a'.repeat(64)}`);
    });

    it('approveWithdrawRequest > given a malformed id > then rejects with HTTP 400 without a lookup', async () => {
      await expect(
        mocks.service.approveWithdrawRequest(
          'not-an-id',
          adminActor('admin-1'),
        ),
      ).rejects.toMatchObject({ status: 400 });
      expect(mocks.withdrawModel.findById).not.toHaveBeenCalled();
    });

    it('approveWithdrawRequest > given a missing withdrawal > then rejects with HTTP 404', async () => {
      mocks.withdrawModel.findById.mockResolvedValue(null);
      await expect(
        mocks.service.approveWithdrawRequest(
          VALID_WITHDRAW_ID,
          adminActor('admin-1'),
        ),
      ).rejects.toMatchObject({ status: 404 });
    });

    it('approveWithdrawRequest > given an already-approved record > then returns it unchanged (idempotent, no second write)', async () => {
      const existing = { _id: VALID_WITHDRAW_ID, status: 'approved' };
      mocks.withdrawModel.findById.mockResolvedValue(existing);
      const result = await mocks.service.approveWithdrawRequest(
        VALID_WITHDRAW_ID,
        adminActor('admin-1'),
      );
      expect(result).toEqual({ success: true, data: existing });
      expect(mocks.withdrawModel.findByIdAndUpdate).not.toHaveBeenCalled();
    });

    it('approveWithdrawRequest > given a paid (non-pending terminal) record > then rejects with HTTP 409 and does not write', async () => {
      mocks.withdrawModel.findById.mockResolvedValue({
        _id: VALID_WITHDRAW_ID,
        status: 'paid',
      });
      await expect(
        mocks.service.approveWithdrawRequest(
          VALID_WITHDRAW_ID,
          adminActor('admin-1'),
        ),
      ).rejects.toMatchObject({ status: 409 });
      expect(mocks.withdrawModel.findByIdAndUpdate).not.toHaveBeenCalled();
    });

    it('approveWithdrawRequest > given a bank transfer > then requires the evidence-verified workflow', async () => {
      mocks.withdrawModel.findById.mockResolvedValue({
        _id: VALID_WITHDRAW_ID,
        method: 'bank_transfer',
        status: 'pending',
      });

      await expect(
        mocks.service.approveWithdrawRequest(
          VALID_WITHDRAW_ID,
          adminActor('admin-1'),
        ),
      ).rejects.toMatchObject({ status: 409 });
      expect(mocks.withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('approveWithdrawRequest > given semantically verified payout evidence > then sets status approved and writes the audit in the same transaction', async () => {
      jest
        .spyOn(mocks.service, 'assertAutoPayoutEvidence')
        .mockResolvedValue(undefined);
      mocks.withdrawModel.findById.mockResolvedValue({
        address: VALID_ADDRESS,
        amount_net: 10,
        authorization_contract: `0x${'1'.repeat(40)}`,
        chain_record_chain_id: 137,
        _id: VALID_WITHDRAW_ID,
        status: 'pending',
        tx_hash: VALID_TX_HASH,
        user_id: new Types.ObjectId(VALID_USER_ID),
      });
      mocks.userModel.findOneAndUpdate.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
      });
      mocks.withdrawModel.findOneAndUpdate.mockResolvedValue({
        _id: VALID_WITHDRAW_ID,
        status: 'approved',
      });
      mocks.withdrawModel.updateMany.mockResolvedValue({ modifiedCount: 1 });

      const result = await mocks.service.approveWithdrawRequest(
        VALID_WITHDRAW_ID,
        adminActor('admin-7'),
      );

      expect(result).toMatchObject({ success: true });
      const [, update] = mocks.withdrawModel.findOneAndUpdate.mock.calls[0];
      expect(update.$set).toMatchObject({
        status: 'approved',
        approved_by: 'admin-7',
      });
      expect(update.$set.approved_at).toBeInstanceOf(Date);
      expect(mocks.withdrawModel.updateMany).toHaveBeenCalledWith(
        {
          parent_withdraw_id: new Types.ObjectId(VALID_WITHDRAW_ID),
          mycashback_voided_at: null,
          status: 'pending',
        },
        { $set: { status: 'approved' } },
        { session: expect.anything() },
      );
      expect(mocks.adminActivity.appendRequired).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'withdraw.approved',
          actor_id: 'admin-7',
          entity_id: VALID_WITHDRAW_ID,
        }),
        expect.anything(),
      );
      expect(mocks.adminActivity.append).not.toHaveBeenCalled();
    });

    it('approveWithdrawRequest > given expected MCB half and no companion (#2766) > then refuses and does not mark complete', async () => {
      jest
        .spyOn(mocks.service, 'assertAutoPayoutEvidence')
        .mockResolvedValue(undefined);
      mocks.withdrawModel.findById.mockResolvedValue({
        address: VALID_ADDRESS,
        amount_net: 88,
        authorization_contract: `0x${'1'.repeat(40)}`,
        chain_record_chain_id: 137,
        _id: VALID_WITHDRAW_ID,
        mycashback_companion_amount: 88,
        status: 'pending',
        tx_hash: VALID_TX_HASH,
        user_id: new Types.ObjectId(VALID_USER_ID),
      });
      mocks.userModel.findOneAndUpdate.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
      });
      mocks.withdrawModel.find.mockReturnValue(queryResult([]));

      await expect(
        mocks.service.approveWithdrawRequest(
          VALID_WITHDRAW_ID,
          adminActor('admin-7'),
        ),
      ).rejects.toMatchObject({
        status: 409,
        response: expect.objectContaining({
          code: WITHDRAW_MCB_HALF_INCOMPLETE,
          expected_mcb: 88,
          actual_mcb: 0,
        }),
      });
      expect(mocks.withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('approveWithdrawRequest > given the companion update matches nothing (#2766) > then refuses to mark complete', async () => {
      jest
        .spyOn(mocks.service, 'assertAutoPayoutEvidence')
        .mockResolvedValue(undefined);
      mocks.withdrawModel.findById.mockResolvedValue({
        address: VALID_ADDRESS,
        amount_net: 88,
        authorization_contract: `0x${'1'.repeat(40)}`,
        chain_record_chain_id: 137,
        _id: VALID_WITHDRAW_ID,
        mycashback_companion_amount: 88,
        status: 'pending',
        tx_hash: VALID_TX_HASH,
        user_id: new Types.ObjectId(VALID_USER_ID),
      });
      mocks.userModel.findOneAndUpdate.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
      });
      mocks.withdrawModel.find.mockReturnValue(
        queryResult([
          {
            amount_net: 88,
            status: 'pending',
            mycashback_voided_at: null,
          },
        ]),
      );
      mocks.withdrawModel.findOneAndUpdate.mockResolvedValue({
        _id: VALID_WITHDRAW_ID,
        status: 'approved',
      });
      mocks.withdrawModel.updateMany.mockResolvedValue({
        matchedCount: 0,
        modifiedCount: 0,
      });

      await expect(
        mocks.service.approveWithdrawRequest(
          VALID_WITHDRAW_ID,
          adminActor('admin-7'),
        ),
      ).rejects.toMatchObject({
        status: 409,
        response: expect.objectContaining({
          code: WITHDRAW_MCB_HALF_INCOMPLETE,
          reason: 'partial_update',
        }),
      });
    });

    it('approveWithdrawRequest > given booked MCB ≥ X companion (#2766) > then settles both legs', async () => {
      jest
        .spyOn(mocks.service, 'assertAutoPayoutEvidence')
        .mockResolvedValue(undefined);
      mocks.withdrawModel.findById.mockResolvedValue({
        address: VALID_ADDRESS,
        amount_net: 88,
        authorization_contract: `0x${'1'.repeat(40)}`,
        chain_record_chain_id: 137,
        _id: VALID_WITHDRAW_ID,
        mycashback_companion_amount: 88,
        status: 'pending',
        tx_hash: VALID_TX_HASH,
        user_id: new Types.ObjectId(VALID_USER_ID),
      });
      mocks.userModel.findOneAndUpdate.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
      });
      mocks.withdrawModel.find.mockReturnValue(
        queryResult([
          {
            amount_net: 88,
            status: 'pending',
            mycashback_voided_at: null,
          },
        ]),
      );
      mocks.withdrawModel.findOneAndUpdate.mockResolvedValue({
        _id: VALID_WITHDRAW_ID,
        status: 'approved',
      });
      mocks.withdrawModel.updateMany.mockResolvedValue({
        matchedCount: 1,
        modifiedCount: 1,
      });

      const result = await mocks.service.approveWithdrawRequest(
        VALID_WITHDRAW_ID,
        adminActor('admin-7'),
      );

      expect(result).toMatchObject({ success: true });
      expect(mocks.withdrawModel.updateMany).toHaveBeenCalledWith(
        {
          parent_withdraw_id: new Types.ObjectId(VALID_WITHDRAW_ID),
          mycashback_voided_at: null,
          status: 'pending',
        },
        { $set: { status: 'approved' } },
        { session: expect.anything() },
      );
    });

    it('approveWithdrawRequest > given already-approved parent with pending companion (#2766) > then refuses replay', async () => {
      mocks.withdrawModel.findById.mockResolvedValue({
        _id: VALID_WITHDRAW_ID,
        mycashback_companion_amount: 88,
        status: 'approved',
      });
      mocks.withdrawModel.find.mockReturnValue(
        queryResult([
          {
            amount_net: 88,
            status: 'pending',
            mycashback_voided_at: null,
          },
        ]),
      );

      await expect(
        mocks.service.approveWithdrawRequest(
          VALID_WITHDRAW_ID,
          adminActor('admin-7'),
        ),
      ).rejects.toMatchObject({
        status: 409,
        response: expect.objectContaining({
          code: WITHDRAW_MCB_HALF_INCOMPLETE,
        }),
      });
      expect(mocks.withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(mocks.withdrawModel.updateMany).not.toHaveBeenCalled();
    });

    it('approveWithdrawRequest > given only the server recordConversionId receipt > then rejects because it is not payout settlement evidence', async () => {
      mocks.withdrawModel.findById.mockResolvedValue({
        _id: VALID_WITHDRAW_ID,
        status: 'pending',
        user_id: new Types.ObjectId(VALID_USER_ID),
        tx_hash: '',
        tx_hash_record: VALID_TX_HASH,
        chain_record_state: 'recorded',
      });

      await expect(
        mocks.service.approveWithdrawRequest(
          VALID_WITHDRAW_ID,
          adminActor('admin-7'),
        ),
      ).rejects.toMatchObject({ status: 409 });
      expect(mocks.withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('approveWithdrawRequest > given a successful contract receipt but no authoritative payout ABI or event semantics > then keeps the balance reserved for manual review', async () => {
      const receipt = jest
        .spyOn(mocks.service, 'requireSuccessfulPayoutReceipt')
        .mockResolvedValue({
          hash: VALID_TX_HASH,
          status: 1,
          to: `0x${'1'.repeat(40)}`,
        });
      mocks.withdrawModel.findById.mockResolvedValue({
        address: VALID_ADDRESS,
        amount_net: 10,
        authorization_amount_atomic: ethers.parseUnits('10', 6).toString(),
        authorization_contract: `0x${'1'.repeat(40)}`,
        authorization_chain_id: 137,
        _id: VALID_WITHDRAW_ID,
        status: 'pending',
        tx_hash: VALID_TX_HASH,
        user_id: new Types.ObjectId(VALID_USER_ID),
        withdraw_mode: 'auto',
      });

      await expect(
        mocks.service.approveWithdrawRequest(
          VALID_WITHDRAW_ID,
          adminActor('admin-7'),
        ),
      ).rejects.toMatchObject({ status: 503 });

      expect(receipt).toHaveBeenCalledWith(
        137,
        VALID_TX_HASH,
        `0x${'1'.repeat(40)}`,
      );
      expect(mocks.withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(mocks.adminActivity.appendRequired).not.toHaveBeenCalled();
    });

    it('approveWithdrawRequest > given a required audit write failure > then aborts the privileged transition', async () => {
      jest
        .spyOn(mocks.service, 'assertAutoPayoutEvidence')
        .mockResolvedValue(undefined);
      mocks.withdrawModel.findById.mockResolvedValue({
        _id: VALID_WITHDRAW_ID,
        status: 'pending',
        tx_hash: VALID_TX_HASH,
        user_id: new Types.ObjectId(VALID_USER_ID),
        withdraw_mode: 'auto',
      });
      mocks.userModel.findOneAndUpdate.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
      });
      mocks.withdrawModel.findOneAndUpdate.mockResolvedValue({
        _id: VALID_WITHDRAW_ID,
        status: 'approved',
      });
      mocks.withdrawModel.updateMany.mockResolvedValue({ modifiedCount: 0 });
      mocks.adminActivity.appendRequired.mockRejectedValue(
        new Error('audit unavailable'),
      );

      await expect(
        mocks.service.approveWithdrawRequest(
          VALID_WITHDRAW_ID,
          adminActor('admin-7'),
        ),
      ).rejects.toThrow('audit unavailable');
      expect(mocks.adminActivity.append).not.toHaveBeenCalled();
    });
  });

  // ---------------------------------------------------------------------------
  // Auto MyCashback withdrawal tagging — server-owned mycashback_id so repeat
  // conversion-only withdraws cannot mint untracked MCB payouts (#8).
  // ---------------------------------------------------------------------------
  describe('auto MyCashback withdrawal tagging (#8)', () => {
    const MCB_DOC_ID = new Types.ObjectId().toString();

    const setupCreateWithMcb = () => {
      mocks.userModel.findOne.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
      });
      mocks.userModel.findOneAndUpdate.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
      });
      mocks.feeRateModel.findOne.mockReturnValue(
        queryResult({
          fee_withdraw_thb: 20,
          fee_withdraw_usd: 0,
          minimum_withdraw_thb: 25,
        }),
      );
      jest.spyOn(mocks.service, 'checkWithdraw').mockResolvedValue({
        data: [{ conversion_id: 1 }],
        netAmount: 1000,
        netAmountTHB: 1000,
      } as never);
      jest
        .spyOn(mocks.service, 'createRecordOnChain')
        .mockResolvedValue('0xrecord' as never);
      jest.spyOn(mocks.service, 'checkWithdrawMyCashback').mockResolvedValue({
        availableTHB: 40,
        availableUSD: 0,
        conversionIdMyCashback: [MCB_DOC_ID],
      } as never);
      mocks.withdrawModel.create
        .mockResolvedValueOnce([{ _id: 'w-main' }])
        .mockResolvedValueOnce([{ _id: 'w-mcb' }]);
      mocks.withdrawModel.findOne.mockReturnValue(queryResult(null));
      mocks.withdrawModel.findOneAndUpdate.mockResolvedValue({
        _id: 'w-main',
        status: 'pending',
        tx_hash_record: '0xrecord',
      });
    };

    it('create > given include_mycashback true and THB earn-to-unlock passes > then auto MCB record uses server ids', async () => {
      setupCreateWithMcb();

      await mocks.service.create(
        {
          amount_net: 25,
          currency: 'THB',
          chain: 137,
          conversion_ids: [1],
          include_mycashback: true,
        } as never,
        VALID_USER_ID,
        'idem-mcb',
      );

      expect(mocks.withdrawModel.create).toHaveBeenCalledTimes(2);
      const autoRecord = mocks.withdrawModel.create.mock.calls[1][0][0];
      // The companion may reserve at most the server-validated command amount,
      // even when the account has more MyCashback available.
      expect(autoRecord.amount_net).toBe(25);
      expect(autoRecord.percent_fee).toBe(0);
      expect(autoRecord.method).toBe('on_chain');
      expect(String(autoRecord.parent_withdraw_id)).toBe('w-main');
      expect(autoRecord.mycashback_id.map(String)).toEqual([MCB_DOC_ID]);
      expect(autoRecord.mycashback_id).not.toBeUndefined();
    });

    it('create > given include_mycashback true and available GGC below 50 > then rejects', async () => {
      setupCreateWithMcb();
      jest.spyOn(mocks.service, 'checkWithdraw').mockResolvedValue({
        data: [{ conversion_id: 1 }],
        netAmount: 40,
        netAmountTHB: 40,
      } as never);

      await expect(
        mocks.service.create(
          {
            amount_net: 25,
            currency: 'THB',
            chain: 137,
            conversion_ids: [1],
            include_mycashback: true,
          } as never,
          VALID_USER_ID,
          'idem-mcb-blocked',
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('create > given include_mycashback omitted > then does not book MyCashback companion (#1159)', async () => {
      setupCreateWithMcb();
      const mcbSpy = jest.spyOn(mocks.service, 'checkWithdrawMyCashback');

      await mocks.service.create(
        {
          amount_net: 25,
          currency: 'THB',
          chain: 137,
          conversion_ids: [1],
        } as never,
        VALID_USER_ID,
        'idem-mcb-off',
      );

      expect(mocks.withdrawModel.create).toHaveBeenCalledTimes(1);
      expect(mcbSpy).not.toHaveBeenCalled();
    });
  });

  // ---------------------------------------------------------------------------
  // create reserve-then-settle (#41) — balance reserved in serialized txn
  // before any on-chain call; on-chain failure marks the record rejected so
  // the reserved balance is released (checkWithdraw excludes rejected).
  // ---------------------------------------------------------------------------
  describe('create reserve-then-settle (#41)', () => {
    const setupCreate = () => {
      mocks.userModel.findOne.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
      });
      mocks.userModel.findOneAndUpdate.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
      });
      jest.spyOn(mocks.service, 'checkWithdraw').mockResolvedValue({
        data: [{ conversion_id: 1 }],
        netAmount: 1000,
        netAmountTHB: 1000,
      } as never);
      jest
        .spyOn(mocks.service, 'checkWithdrawMyCashback')
        .mockResolvedValue({ availableTHB: 0, availableUSD: 0 } as never);
      mocks.withdrawModel.create.mockResolvedValue([{ _id: 'w1' }]);
      mocks.withdrawModel.findOne.mockReturnValue(queryResult(null));
      mocks.withdrawModel.findOneAndUpdate.mockResolvedValue({
        _id: 'w1',
        status: 'pending',
        tx_hash_record: '0xrecord',
      });
    };

    it('promotes a matching signed reservation instead of creating and deducting a second primary', async () => {
      const authorizationId = new Types.ObjectId();
      const authorization = {
        _id: authorizationId,
        address: VALID_ADDRESS,
        amount_net: 10,
        authorization_amount_atomic: ethers.parseUnits('10', 6).toString(),
        authorization_chain_id: 137,
        authorization_contract: `0x${'1'.repeat(40)}`,
        authorization_slot_active: true,
        authorization_state: 'executed_unclaimed',
        conversion_id: [1],
        status: 'pending',
      };
      const promoted = {
        ...authorization,
        authorization_slot_active: false,
        authorization_state: 'submitted',
        chain_record_state: 'recorded',
        idempotency_key: 'idem-promote-signature',
        method: 'metamask',
        tx_hash: VALID_TX_HASH,
      };
      mocks.userModel.findOne.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
      });
      mocks.userModel.findOneAndUpdate.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
      });
      mocks.withdrawModel.findOne.mockImplementation((filter) => {
        if (filter?.authorization_slot_active === true) {
          return queryResult(authorization);
        }
        return queryResult(null);
      });
      mocks.withdrawModel.findOneAndUpdate.mockResolvedValue(promoted);
      jest
        .spyOn(mocks.service, 'checkWithdrawMyCashback')
        .mockResolvedValue({ availableTHB: 0, availableUSD: 0 } as never);
      const balance = jest.spyOn(mocks.service, 'checkWithdraw');
      const onChain = jest.spyOn(mocks.service, 'createRecordOnChain');

      const result = await mocks.service.create(
        {
          address: VALID_ADDRESS,
          amount_net: 10,
          chain: 137,
          conversion_ids: [1],
          currency: 'USD',
          method: 'metamask',
          tx_hash: VALID_TX_HASH,
        } as never,
        VALID_USER_ID,
        'idem-promote-signature',
      );

      expect(result).toMatchObject({ status: 'success', data: promoted });
      expect(balance).not.toHaveBeenCalled();
      expect(onChain).not.toHaveBeenCalled();
      expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
      expect(mocks.withdrawModel.findOneAndUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          _id: authorizationId,
          authorization_slot_active: true,
        }),
        expect.objectContaining({
          $set: expect.objectContaining({
            authorization_slot_active: false,
            authorization_state: 'submitted',
            idempotency_key: 'idem-promote-signature',
          }),
        }),
        { returnDocument: 'after', session: expect.anything() },
      );
    });

    it('create > given valid balance > then persists pending record before on-chain call', async () => {
      setupCreate();
      const callOrder: string[] = [];
      mocks.withdrawModel.create.mockImplementation(async () => {
        callOrder.push('create');
        return [{ _id: 'w1' }];
      });
      jest
        .spyOn(mocks.service, 'createRecordOnChain')
        .mockImplementation(async () => {
          callOrder.push('onChain');
          return '0xrecord';
        });

      await mocks.service.create(
        {
          amount_net: 10,
          amount_total: 10,
          currency: 'USD',
          chain: 137,
          conversion_ids: [1],
        } as never,
        VALID_USER_ID,
        'idem-reserve-success',
      );

      expect(callOrder).toEqual(['create', 'onChain']);
      const persisted = mocks.withdrawModel.create.mock.calls[0][0][0];
      expect(persisted.tx_hash_record).toBe('');
      expect(persisted.chain_record_state).toBe('reserved');
      expect(persisted.chain_record_chain_id).toBe(137);
      expect(persisted.chain_record_attempts).toBe(0);
      expect(persisted.chain_record_lease_until).toBeUndefined();
      expect(mocks.withdrawModel.findOneAndUpdate).toHaveBeenCalledWith(
        {
          _id: 'w1',
          chain_record_state: { $in: ['processing', 'broadcast'] },
          status: 'pending',
          tx_hash_record: { $in: ['', null] },
        },
        {
          $set: {
            chain_record_confirmed_at: expect.any(Date),
            chain_record_state: 'recorded',
            tx_hash_record: '0xrecord',
          },
          $unset: {
            chain_record_lease_until: 1,
            chain_record_lease_owner: 1,
          },
        },
        { returnDocument: 'after' },
      );
    });

    it('persists the canonical broadcast hash before awaiting final chain evidence', async () => {
      setupCreate();
      const claimed = {
        _id: 'w1',
        chain_record_state: 'processing',
        status: 'pending',
      };
      const broadcast = {
        ...claimed,
        chain_record_broadcast_hash: VALID_TX_HASH,
        chain_record_state: 'broadcast',
      };
      mocks.withdrawModel.findOneAndUpdate
        .mockResolvedValueOnce(claimed)
        .mockResolvedValueOnce(broadcast)
        .mockResolvedValueOnce({
          ...broadcast,
          chain_record_state: 'recorded',
          tx_hash_record: VALID_TX_HASH,
        });
      const observedStates: string[] = [];
      jest
        .spyOn(mocks.service, 'createRecordOnChain')
        .mockImplementation(async (_userId, _chainId, _ids, onBroadcast) => {
          observedStates.push('submitted');
          await onBroadcast?.(VALID_TX_HASH);
          observedStates.push('hash-persisted');
          return VALID_TX_HASH;
        });

      await mocks.service.create(
        {
          amount_net: 10,
          currency: 'USD',
          chain: 137,
          conversion_ids: [1],
        } as never,
        VALID_USER_ID,
        'idem-broadcast-evidence',
      );

      expect(observedStates).toEqual(['submitted', 'hash-persisted']);
      expect(mocks.withdrawModel.findOneAndUpdate).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          _id: 'w1',
          chain_record_state: 'processing',
          chain_record_lease_owner: expect.any(String),
        }),
        expect.objectContaining({
          $set: expect.objectContaining({
            chain_record_broadcast_hash: VALID_TX_HASH,
            chain_record_state: 'broadcast',
          }),
        }),
        { returnDocument: 'after' },
      );
    });

    it('create > given an ambiguous RPC failure > then keeps the durable reservation for reconciliation', async () => {
      setupCreate();
      jest
        .spyOn(mocks.service, 'createRecordOnChain')
        .mockRejectedValue(new Error('rpc down') as never);

      await expect(
        mocks.service.create(
          {
            amount_net: 10,
            amount_total: 10,
            currency: 'USD',
            chain: 137,
            conversion_ids: [1],
          } as never,
          VALID_USER_ID,
          'idem-reserve-failure',
        ),
      ).rejects.toMatchObject({ status: 503 });

      expect(mocks.withdrawModel.updateMany).not.toHaveBeenCalled();
    });

    it('create > given a mined reverted receipt > then rejects primary and companions atomically', async () => {
      setupCreate();
      jest
        .spyOn(mocks.service, 'createRecordOnChain')
        .mockRejectedValue(
          new ChainRecordRejectedError('transaction reverted') as never,
        );
      mocks.withdrawModel.findOneAndUpdate.mockResolvedValue({
        _id: 'w1',
        status: 'rejected',
        user_id: new Types.ObjectId(VALID_USER_ID),
        amount_net: 10,
      });
      mocks.withdrawModel.updateMany.mockResolvedValue({ modifiedCount: 1 });
      const releasedBenefitId = new Types.ObjectId();
      mocks.gogopassBenefitRedemptionModel.findOneAndDelete.mockResolvedValue({
        _id: releasedBenefitId,
        benefit_key: GOGOPASS_WITHDRAW_FEE_BENEFIT_KEY,
        withdraw_id: 'w1',
      });

      await expect(
        mocks.service.create(
          {
            amount_net: 10,
            currency: 'USD',
            chain: 137,
            conversion_ids: [1],
          } as never,
          VALID_USER_ID,
          'idem-reserve-reverted',
        ),
      ).rejects.toMatchObject({ status: 502 });

      expect(mocks.withdrawModel.updateMany).toHaveBeenCalledWith(
        {
          parent_withdraw_id: 'w1',
          status: 'pending',
        },
        {
          $set: {
            flag_reason: 'on_chain_record_failed',
            status: 'rejected',
          },
        },
        { session: expect.anything() },
      );
      expect(
        mocks.gogopassBenefitRedemptionModel.findOneAndDelete,
      ).toHaveBeenCalledWith(
        {
          benefit_key: GOGOPASS_WITHDRAW_FEE_BENEFIT_KEY,
          withdraw_id: 'w1',
        },
        { session: expect.anything() },
      );
      expect(mocks.adminActivity.appendRequired).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'withdraw.gogopass_benefit.released',
          actor_type: 'system',
          entity_id: releasedBenefitId.toHexString(),
          metadata: expect.objectContaining({
            reason: 'on_chain_record_failed',
            withdraw_id: 'w1',
          }),
        }),
        expect.anything(),
      );
      expect(mocks.analytics.capture).toHaveBeenCalledWith(
        'withdraw_failed',
        { userId: VALID_USER_ID, platform: 'api' },
        expect.objectContaining({
          failure_reason: 'on_chain_record_failed',
          amount_band: expect.any(String),
          withdrawal_id_hash: hashAnalyticsId('withdrawal', 'w1'),
        }),
      );
    });

    it('create > given external payout evidence and a reverted chain record > then preserves the reservation for review', async () => {
      setupCreate();
      jest
        .spyOn(mocks.service, 'createRecordOnChain')
        .mockRejectedValue(
          new ChainRecordRejectedError('transaction reverted') as never,
        );
      mocks.withdrawModel.findOneAndUpdate.mockResolvedValue({
        _id: 'w1',
        chain_record_state: 'processing',
        status: 'pending',
        tx_hash: VALID_TX_HASH,
      });

      await expect(
        mocks.service.create(
          {
            amount_net: 10,
            currency: 'USD',
            chain: 137,
            conversion_ids: [1],
            tx_hash: VALID_TX_HASH,
          } as never,
          VALID_USER_ID,
          'idem-external-payout-record-reverted',
        ),
      ).rejects.toMatchObject({ status: 502 });

      expect(mocks.withdrawModel.findOneAndUpdate).toHaveBeenCalledWith(
        {
          _id: 'w1',
          chain_record_state: { $in: ['processing', 'broadcast'] },
          status: 'pending',
          tx_hash: VALID_TX_HASH,
        },
        {
          $set: {
            chain_record_state: 'failed',
            flagged: true,
            flag_reason: 'chain_record_failed_after_external_submission',
            // #5305: the system's own flag.
            flag_source: 'system',
          },
          $unset: {
            chain_record_lease_owner: 1,
            chain_record_lease_until: 1,
          },
        },
        { returnDocument: 'after' },
      );
      expect(mocks.withdrawModel.updateMany).not.toHaveBeenCalled();
    });

    it('create > given no tx hash or command key > then rejects before reserving funds', async () => {
      mocks.userModel.findOne.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
      });

      await expect(
        mocks.service.create(
          {
            amount_net: 10,
            currency: 'USD',
            chain: 137,
            conversion_ids: [1],
          } as never,
          VALID_USER_ID,
        ),
      ).rejects.toMatchObject({ status: 400 });

      expect(mocks.userModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
    });

    it('create > given an exact retry after reservation commit > then never records on-chain twice', async () => {
      const existing = {
        chain_record_lease_until: new Date(Date.now() + 60_000),
        chain_record_state: 'processing',
        _id: 'w-existing',
        status: 'pending',
        tx_hash_record: '',
        idempotency_effect_hash: effectHash({
          address: '',
          amount_net: 10,
          chain: 137,
          conversion_ids: [1],
          currency: 'USD',
          method: 'on_chain',
          tx_hash: '',
        }),
      };
      mocks.userModel.findOne.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
      });
      mocks.userModel.findOneAndUpdate.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
      });
      mocks.withdrawModel.findOne.mockReturnValue(queryResult(existing));
      const onChain = jest.spyOn(mocks.service, 'createRecordOnChain');

      const result = await mocks.service.create(
        {
          amount_net: 10,
          currency: 'USD',
          chain: 137,
          conversion_ids: [1],
        } as never,
        VALID_USER_ID,
        'idem-onchain-replay',
      );

      expect(result).toMatchObject({
        data: existing,
        reused: true,
        status: 'processing',
      });
      expect(onChain).not.toHaveBeenCalled();
      expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
    });

    it('create > given a reused key with a changed amount > then rejects without network work', async () => {
      mocks.userModel.findOne.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
      });
      mocks.userModel.findOneAndUpdate.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
      });
      mocks.withdrawModel.findOne.mockReturnValue(
        queryResult({ idempotency_effect_hash: 'different' }),
      );
      const onChain = jest.spyOn(mocks.service, 'createRecordOnChain');

      await expect(
        mocks.service.create(
          {
            amount_net: 11,
            currency: 'USD',
            chain: 137,
            conversion_ids: [1],
          } as never,
          VALID_USER_ID,
          'idem-onchain-conflict',
        ),
      ).rejects.toMatchObject({ status: 409 });
      expect(onChain).not.toHaveBeenCalled();
      expect(mocks.withdrawModel.create).not.toHaveBeenCalled();
    });

    it('create > given chain failure after another actor changed status > then refuses an unsafe rollback', async () => {
      setupCreate();
      jest
        .spyOn(mocks.service, 'createRecordOnChain')
        .mockRejectedValue(
          new ChainRecordRejectedError('transaction reverted') as never,
        );
      mocks.withdrawModel.findOneAndUpdate
        .mockResolvedValueOnce({
          _id: 'w1',
          chain_record_state: 'processing',
          status: 'pending',
        })
        .mockResolvedValueOnce(null);

      await expect(
        mocks.service.create(
          {
            amount_net: 10,
            currency: 'USD',
            chain: 137,
            conversion_ids: [1],
          } as never,
          VALID_USER_ID,
          'idem-onchain-cas-lost',
        ),
      ).rejects.toMatchObject({ status: 409 });
    });

    it('create > given a stale crashed lease without broadcast evidence > then never risks a second broadcast', async () => {
      const existing = {
        _id: 'w-stale',
        chain_record_lease_until: new Date(Date.now() - 60_000),
        chain_record_state: 'processing',
        idempotency_effect_hash: effectHash({
          address: '',
          amount_net: 10,
          chain: 137,
          conversion_ids: [1],
          currency: 'USD',
          method: 'on_chain',
          tx_hash: '',
        }),
        status: 'pending',
        tx_hash_record: '',
      };
      mocks.userModel.findOne.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
      });
      mocks.userModel.findOneAndUpdate.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
      });
      mocks.withdrawModel.findOne.mockReturnValue(queryResult(existing));
      jest
        .spyOn(mocks.service, 'getConversionIdsWithdrawedByUserId')
        .mockResolvedValue([]);
      mocks.withdrawModel.findOneAndUpdate.mockResolvedValue({
        ...existing,
        chain_record_lease_until: new Date(Date.now() + 60_000),
      });
      const onChain = jest.spyOn(mocks.service, 'createRecordOnChain');

      const result = await mocks.service.create(
        {
          amount_net: 10,
          currency: 'USD',
          chain: 137,
          conversion_ids: [1],
        } as never,
        VALID_USER_ID,
        'idem-stale-recovery',
      );

      expect(onChain).not.toHaveBeenCalled();
      expect(result).toMatchObject({ reused: true, status: 'processing' });
    });

    it('create > given a broadcast still pending after the lease > then reconciles that hash and never rebroadcasts', async () => {
      const existing = {
        _id: 'w-slow-pending',
        chain_record_broadcast_hash: VALID_TX_HASH,
        chain_record_lease_until: new Date(Date.now() - 60_000),
        chain_record_state: 'processing',
        idempotency_effect_hash: effectHash({
          address: '',
          amount_net: 10,
          chain: 137,
          conversion_ids: [1],
          currency: 'USD',
          method: 'on_chain',
          tx_hash: '',
        }),
        status: 'pending',
        tx_hash_record: '',
      };
      mocks.userModel.findOne.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
      });
      mocks.userModel.findOneAndUpdate.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
      });
      mocks.withdrawModel.findOne.mockReturnValue(queryResult(existing));
      jest
        .spyOn(mocks.service, 'getChainRecordReceiptState')
        .mockResolvedValue('pending');
      jest
        .spyOn(mocks.service, 'getConversionIdsWithdrawedByUserId')
        .mockResolvedValue([]);
      mocks.withdrawModel.findOneAndUpdate.mockResolvedValue({
        ...existing,
        chain_record_lease_until: new Date(Date.now() + 60_000),
      });
      const onChain = jest.spyOn(mocks.service, 'createRecordOnChain');

      const result = await mocks.service.create(
        {
          amount_net: 10,
          currency: 'USD',
          chain: 137,
          conversion_ids: [1],
        } as never,
        VALID_USER_ID,
        'idem-slow-pending',
      );

      expect(onChain).not.toHaveBeenCalled();
      expect(mocks.withdrawModel.updateMany).not.toHaveBeenCalled();
      expect(result).toMatchObject({ reused: true, status: 'processing' });
      // #5305: the hold it leaves is the system's own flag.
      expect(mocks.withdrawModel.findOneAndUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ _id: 'w-slow-pending' }),
        {
          $set: {
            flagged: true,
            flag_reason: 'chain_record_receipt_pending',
            flag_source: 'system',
            chain_record_lease_until: expect.any(Date),
          },
        },
        { returnDocument: 'after' },
      );
    });

    it('create > given a replayed broadcast with a reverted receipt > then rejects without rebroadcasting', async () => {
      const existing = {
        _id: 'w-reverted-broadcast',
        chain_record_broadcast_hash: VALID_TX_HASH,
        chain_record_state: 'broadcast',
        idempotency_effect_hash: effectHash({
          address: '',
          amount_net: 10,
          chain: 137,
          conversion_ids: [1],
          currency: 'USD',
          method: 'on_chain',
          tx_hash: '',
        }),
        status: 'pending',
        tx_hash: '',
        tx_hash_record: '',
      };
      mocks.userModel.findOne.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
      });
      mocks.userModel.findOneAndUpdate.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
      });
      mocks.withdrawModel.findOne.mockReturnValue(queryResult(existing));
      mocks.withdrawModel.findOneAndUpdate.mockResolvedValue({
        ...existing,
        chain_record_state: 'failed',
        status: 'rejected',
      });
      mocks.withdrawModel.updateMany.mockResolvedValue({ modifiedCount: 1 });
      jest
        .spyOn(mocks.service, 'getChainRecordReceiptState')
        .mockResolvedValue('rejected');
      const onChain = jest.spyOn(mocks.service, 'createRecordOnChain');

      await expect(
        mocks.service.create(
          {
            amount_net: 10,
            currency: 'USD',
            chain: 137,
            conversion_ids: [1],
          } as never,
          VALID_USER_ID,
          'idem-reverted-broadcast',
        ),
      ).rejects.toMatchObject({ status: 502 });

      expect(onChain).not.toHaveBeenCalled();
      expect(mocks.withdrawModel.updateMany).toHaveBeenCalledWith(
        { parent_withdraw_id: 'w-reverted-broadcast', status: 'pending' },
        {
          $set: {
            flag_reason: 'on_chain_record_failed',
            status: 'rejected',
          },
        },
        { session: expect.anything() },
      );
    });

    it('create > given stale lease but conversions already on-chain > then reconciles without a second broadcast', async () => {
      const existing = {
        _id: 'w-reconciled',
        chain_record_lease_until: new Date(Date.now() - 60_000),
        chain_record_state: 'processing',
        idempotency_effect_hash: effectHash({
          address: '',
          amount_net: 10,
          chain: 137,
          conversion_ids: [1],
          currency: 'USD',
          method: 'on_chain',
          tx_hash: '',
        }),
        status: 'pending',
        tx_hash_record: '',
      };
      mocks.userModel.findOne.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
      });
      mocks.userModel.findOneAndUpdate.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
      });
      mocks.withdrawModel.findOne.mockReturnValue(queryResult(existing));
      jest
        .spyOn(mocks.service, 'getConversionIdsWithdrawedByUserId')
        .mockResolvedValue(['1']);
      mocks.withdrawModel.findOneAndUpdate.mockResolvedValue({
        ...existing,
        chain_record_state: 'recorded',
      });
      const onChain = jest.spyOn(mocks.service, 'createRecordOnChain');

      const result = await mocks.service.create(
        {
          amount_net: 10,
          currency: 'USD',
          chain: 137,
          conversion_ids: [1],
        } as never,
        VALID_USER_ID,
        'idem-chain-reconciled',
      );

      expect(onChain).not.toHaveBeenCalled();
      expect(result).toMatchObject({ reused: true, status: 'success' });
    });
  });

  // ---------------------------------------------------------------------------
  // markWithdrawPaid — admin settlement, idempotency, terminal-state guards.
  // ---------------------------------------------------------------------------
  /*
   * #3113, owner decision 2 Oct 2026: "requested by" and "approved by" must be
   * two different people. An admin whose sign-in email is the member's email
   * may not approve or mark paid that member's withdrawal.
   */
  describe('two-person approval (#3113)', () => {
    const member = { market: 'TH', email: 'Owner@GoGoCash.co' };
    const self = {
      id: 'admin-1',
      label: 'Owner',
      email: 'owner@gogocash.co',
    };
    const requesterLookup = () =>
      mocks.userModel.findById.mockImplementation(
        (_id: unknown, projection?: unknown) =>
          projection &&
          typeof projection === 'object' &&
          ('email' in (projection as Record<string, unknown>) ||
            'market' in (projection as Record<string, unknown>))
            ? queryResult(member)
            : undefined,
      );

    it('approveWithdrawRequest > given the requesting member is the approving admin > then 403 before any evidence check or write', async () => {
      requesterLookup();
      mocks.withdrawModel.findById.mockResolvedValue({
        _id: VALID_WITHDRAW_ID,
        user_id: new Types.ObjectId(VALID_USER_ID),
        status: 'pending',
        method: 'on_chain',
        withdraw_mode: 'auto',
        tx_hash: VALID_TX_HASH,
      });

      await expect(
        mocks.service.approveWithdrawRequest(VALID_WITHDRAW_ID, self),
      ).rejects.toMatchObject({
        status: 403,
        message: SELF_APPROVAL_FORBIDDEN_MESSAGE,
      });
      expect(mocks.withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(mocks.withdrawModel.findByIdAndUpdate).not.toHaveBeenCalled();
    });

    it('markWithdrawPaid > given the requesting member is the paying admin > then 403 before any write', async () => {
      requesterLookup();
      mocks.withdrawModel.findById.mockResolvedValue({
        _id: VALID_WITHDRAW_ID,
        user_id: new Types.ObjectId(VALID_USER_ID),
        status: 'pending',
        withdraw_mode: 'manual',
        chain: 'CELO',
        currency: 'USDT',
        address: VALID_ADDRESS,
        amount_net: 50,
      });

      await expect(
        mocks.service.markWithdrawPaid(
          VALID_WITHDRAW_ID,
          manualPaidDto(),
          self,
        ),
      ).rejects.toMatchObject({
        status: 403,
        message: SELF_APPROVAL_FORBIDDEN_MESSAGE,
      });
      expect(mocks.withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(mocks.withdrawModel.findByIdAndUpdate).not.toHaveBeenCalled();
    });

    it('approveWithdrawRequest > given another admin > then the two-person rule does not refuse', async () => {
      requesterLookup();
      const existing = { _id: VALID_WITHDRAW_ID, status: 'approved' };
      mocks.withdrawModel.findById.mockResolvedValue(existing);

      await expect(
        mocks.service.approveWithdrawRequest(VALID_WITHDRAW_ID, {
          id: 'admin-2',
          label: 'Accountant',
          email: 'accounts@gogocash.co',
        }),
      ).resolves.toEqual({ success: true, data: existing });
    });
  });

  describe('markWithdrawPaid', () => {
    const paidDto = manualPaidDto();

    it('markWithdrawPaid > given a malformed withdraw id > then rejects with HTTP 400 without a lookup', async () => {
      await expect(
        mocks.service.markWithdrawPaid(
          'not-an-objectid',
          paidDto,
          adminActor('admin-1'),
        ),
      ).rejects.toMatchObject({ status: 400 });
      expect(mocks.withdrawModel.findById).not.toHaveBeenCalled();
    });

    it('markWithdrawPaid > given a missing withdrawal > then rejects with HTTP 404', async () => {
      mocks.withdrawModel.findById.mockResolvedValue(null);

      await expect(
        mocks.service.markWithdrawPaid(
          VALID_WITHDRAW_ID,
          paidDto,
          adminActor('admin-1'),
        ),
      ).rejects.toMatchObject({ status: 404 });
    });

    it('markWithdrawPaid > given a non-manual withdrawal > then rejects with HTTP 400', async () => {
      // Only the manual MiniPay flow is settled by an admin; auto on-chain
      // withdrawals must not be flippable to paid through this endpoint.
      mocks.withdrawModel.findById.mockResolvedValue({
        withdraw_mode: 'auto',
        status: 'pending',
      });

      await expect(
        mocks.service.markWithdrawPaid(
          VALID_WITHDRAW_ID,
          paidDto,
          adminActor('admin-1'),
        ),
      ).rejects.toMatchObject({ status: 400 });
      expect(mocks.withdrawModel.findByIdAndUpdate).not.toHaveBeenCalled();
    });

    it('markWithdrawPaid > given an already-paid record > then returns it unchanged without a second write (idempotent, no double-pay)', async () => {
      // Idempotency is a money-safety contract: re-running mark-paid on a paid
      // row must NOT issue another update or fire a second payout event.
      const existing = {
        withdraw_mode: 'manual',
        status: 'paid',
        _id: VALID_WITHDRAW_ID,
        tx_hash: VALID_TX_HASH,
      };
      mocks.withdrawModel.findOneAndUpdate.mockResolvedValue(null);
      mocks.withdrawModel.findById.mockResolvedValue(existing);

      const result = await mocks.service.markWithdrawPaid(
        VALID_WITHDRAW_ID,
        paidDto,
        adminActor('admin-1'),
      );

      expect(result).toEqual({ success: true, data: existing });
      expect(mocks.withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('markWithdrawPaid > given a concurrent different tx hash already won > then rejects instead of overwriting payout proof', async () => {
      mocks.withdrawModel.findOneAndUpdate.mockResolvedValue(null);
      mocks.withdrawModel.findById.mockResolvedValue({
        withdraw_mode: 'manual',
        status: 'paid',
        tx_hash: '0x' + 'c'.repeat(64),
      });

      await expect(
        mocks.service.markWithdrawPaid(
          VALID_WITHDRAW_ID,
          paidDto,
          adminActor('admin-1'),
        ),
      ).rejects.toMatchObject({ status: 409 });
    });

    it('markWithdrawPaid > given a rejected (non-pending terminal) record > then rejects with HTTP 409 and does not write', async () => {
      // A rejected/approved row must not be silently resurrected to paid.
      mocks.withdrawModel.findById.mockResolvedValue({
        withdraw_mode: 'manual',
        status: 'rejected',
      });

      await expect(
        mocks.service.markWithdrawPaid(
          VALID_WITHDRAW_ID,
          paidDto,
          adminActor('admin-1'),
        ),
      ).rejects.toMatchObject({ status: 409 });
      expect(mocks.withdrawModel.findByIdAndUpdate).not.toHaveBeenCalled();
    });

    it('markWithdrawPaid > given an acknowledgement that does not match the stored payout tuple > then it fails before receipt or write', async () => {
      const evidence = jest.spyOn(mocks.service, 'assertManualPayoutEvidence');
      mocks.withdrawModel.findById.mockResolvedValue({
        _id: VALID_WITHDRAW_ID,
        user_id: new Types.ObjectId(VALID_USER_ID),
        address: VALID_ADDRESS,
        amount_net: 50,
        chain: 'CELO',
        currency: 'USDT',
        status: 'pending',
        withdraw_mode: 'manual',
      });

      await expect(
        mocks.service.markWithdrawPaid(
          VALID_WITHDRAW_ID,
          manualPaidDto({ acknowledged_amount: 51 }),
          adminActor('admin-1'),
        ),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(evidence).not.toHaveBeenCalled();
      expect(mocks.withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it.each(['USDT', 'USDC', 'cUSD'] as const)(
      'markWithdrawPaid > given a successful Celo receipt for %s > then settles (admin TXID + receipt is the trust model)',
      async (currency) => {
        // Manual MiniPay payouts are admin-sent treasury transfers. After a
        // successful Celo receipt for a complete record, settle — do not 503
        // on missing ERC-20 contract binding (that gate blocked mark-paid forever).
        const userId = new Types.ObjectId(VALID_USER_ID);
        const receipt = jest
          .spyOn(mocks.service, 'requireSuccessfulPayoutReceipt')
          .mockResolvedValue({
            hash: VALID_TX_HASH,
            status: 1,
            to: `0x${'5'.repeat(40)}`,
          });
        mocks.withdrawModel.findById.mockResolvedValue({
          _id: VALID_WITHDRAW_ID,
          address: VALID_ADDRESS,
          amount_net: 50,
          chain: 'CELO',
          currency,
          status: 'pending',
          user_id: userId,
          withdraw_mode: 'manual',
        });
        mocks.userModel.findOneAndUpdate.mockResolvedValue({ _id: userId });
        const updated = {
          _id: VALID_WITHDRAW_ID,
          user_id: userId,
          amount_net: 50,
          currency,
          status: 'paid',
          tx_hash: VALID_TX_HASH,
        };
        mocks.withdrawModel.findOne.mockReturnValue(queryResult(null));
        mocks.withdrawModel.findOneAndUpdate.mockResolvedValue(updated);

        const result = await mocks.service.markWithdrawPaid(
          VALID_WITHDRAW_ID,
          manualPaidDto({
            acknowledged_currency: currency === 'cUSD' ? 'cUSD' : currency,
          }),
          adminActor('admin-99'),
        );

        expect(receipt).toHaveBeenCalledWith(42220, VALID_TX_HASH);
        expect(result).toEqual({ success: true, data: updated });
        expect(mocks.adminActivity.appendRequired).toHaveBeenCalled();
      },
    );

    it('markWithdrawPaid > given semantically verified payout evidence > then sets status paid and writes the audit in the same transaction', async () => {
      const userId = new Types.ObjectId();
      jest
        .spyOn(mocks.service, 'assertManualPayoutEvidence')
        .mockResolvedValue(undefined);
      const updated = {
        _id: VALID_WITHDRAW_ID,
        user_id: userId,
        address: VALID_ADDRESS,
        amount_net: 50,
        chain: 'CELO',
        currency: 'USDT',
        method: 'minipay_manual',
        paid_at: new Date(),
      };
      mocks.withdrawModel.findById.mockResolvedValue({
        _id: VALID_WITHDRAW_ID,
        user_id: userId,
        address: VALID_ADDRESS,
        amount_net: 50,
        chain: 'CELO',
        currency: 'USDT',
        withdraw_mode: 'manual',
        status: 'pending',
      });
      mocks.userModel.findOneAndUpdate.mockResolvedValue({ _id: userId });
      mocks.withdrawModel.findOne.mockReturnValue(queryResult(null));
      mocks.withdrawModel.findOneAndUpdate.mockResolvedValue(updated);

      const result = await mocks.service.markWithdrawPaid(
        VALID_WITHDRAW_ID,
        paidDto,
        adminActor('admin-99'),
      );

      expect(result).toEqual({ success: true, data: updated });
      const [filter, update] =
        mocks.withdrawModel.findOneAndUpdate.mock.calls[0];
      expect(filter).toMatchObject({
        address: VALID_ADDRESS,
        amount_net: 50,
        chain: 'CELO',
        currency: 'USDT',
        status: 'pending',
        withdraw_mode: 'manual',
      });
      expect(update.$set).toMatchObject({
        status: 'paid',
        tx_hash: VALID_TX_HASH,
        paid_by: 'admin-99',
      });
      expect(update.$set.paid_at).toBeInstanceOf(Date);
      expect(mocks.adminActivity.appendRequired).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'withdraw.marked_paid',
          actor_id: 'admin-99',
          entity_id: VALID_WITHDRAW_ID,
          metadata: expect.objectContaining({
            tx_hash: VALID_TX_HASH,
            chain: 'CELO',
            currency: 'USDT',
            amount_net: 50,
            recipient: VALID_ADDRESS,
            payout_recorded_at: updated.paid_at,
          }),
        }),
        expect.anything(),
      );
      expect(mocks.adminActivity.append).not.toHaveBeenCalled();
    });

    it('markWithdrawPaid > given expected MCB half and no companion (#2766) > then refuses and does not mark paid', async () => {
      const userId = new Types.ObjectId();
      jest
        .spyOn(mocks.service, 'assertManualPayoutEvidence')
        .mockResolvedValue(undefined);
      mocks.withdrawModel.findById.mockResolvedValue({
        _id: VALID_WITHDRAW_ID,
        user_id: userId,
        address: VALID_ADDRESS,
        amount_net: 50,
        chain: 'CELO',
        currency: 'USDT',
        withdraw_mode: 'manual',
        status: 'pending',
        mycashback_companion_amount: 50,
      });
      mocks.userModel.findOneAndUpdate.mockResolvedValue({ _id: userId });
      mocks.withdrawModel.findOne.mockReturnValue(queryResult(null));
      mocks.withdrawModel.find.mockReturnValue(queryResult([]));

      await expect(
        mocks.service.markWithdrawPaid(
          VALID_WITHDRAW_ID,
          paidDto,
          adminActor('admin-99'),
        ),
      ).rejects.toMatchObject({
        status: 409,
        response: expect.objectContaining({
          code: WITHDRAW_MCB_HALF_INCOMPLETE,
          reason: 'missing_companion',
        }),
      });
      expect(mocks.withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('markWithdrawPaid > given booked companion and a matching settle (#2766) > then marks both legs paid', async () => {
      const userId = new Types.ObjectId();
      jest
        .spyOn(mocks.service, 'assertManualPayoutEvidence')
        .mockResolvedValue(undefined);
      const updated = {
        _id: VALID_WITHDRAW_ID,
        user_id: userId,
        address: VALID_ADDRESS,
        amount_net: 50,
        chain: 'CELO',
        currency: 'USDT',
        method: 'minipay_manual',
        paid_at: new Date(),
      };
      mocks.withdrawModel.findById.mockResolvedValue({
        _id: VALID_WITHDRAW_ID,
        user_id: userId,
        address: VALID_ADDRESS,
        amount_net: 50,
        chain: 'CELO',
        currency: 'USDT',
        withdraw_mode: 'manual',
        status: 'pending',
        mycashback_companion_amount: 50,
      });
      mocks.userModel.findOneAndUpdate.mockResolvedValue({ _id: userId });
      mocks.withdrawModel.findOne.mockReturnValue(queryResult(null));
      mocks.withdrawModel.find.mockReturnValue(
        queryResult([
          {
            amount_net: 50,
            status: 'pending',
            mycashback_voided_at: null,
          },
        ]),
      );
      mocks.withdrawModel.findOneAndUpdate.mockResolvedValue(updated);
      mocks.withdrawModel.updateMany.mockResolvedValue({
        matchedCount: 1,
        modifiedCount: 1,
      });

      const result = await mocks.service.markWithdrawPaid(
        VALID_WITHDRAW_ID,
        paidDto,
        adminActor('admin-99'),
      );

      expect(result).toEqual({ success: true, data: updated });
      expect(mocks.withdrawModel.updateMany).toHaveBeenCalledWith(
        {
          parent_withdraw_id: new Types.ObjectId(VALID_WITHDRAW_ID),
          mycashback_voided_at: null,
          status: 'pending',
        },
        { $set: { status: 'paid' } },
        { session: expect.anything() },
      );
    });

    it('markWithdrawPaid > given the payout tuple changes while receipt verification is in flight > then the tuple-bound CAS refuses settlement', async () => {
      const userId = new Types.ObjectId();
      const before = {
        _id: VALID_WITHDRAW_ID,
        user_id: userId,
        address: VALID_ADDRESS,
        amount_net: 50,
        chain: 'CELO',
        currency: 'USDT',
        withdraw_mode: 'manual',
        status: 'pending',
      };
      jest
        .spyOn(mocks.service, 'assertManualPayoutEvidence')
        .mockResolvedValue(undefined);
      mocks.withdrawModel.findById
        .mockResolvedValueOnce(before)
        .mockResolvedValueOnce({
          ...before,
          address: `0x${'b'.repeat(40)}`,
        });
      mocks.userModel.findOneAndUpdate.mockResolvedValue({ _id: userId });
      mocks.withdrawModel.findOne.mockReturnValue(queryResult(null));
      mocks.withdrawModel.findOneAndUpdate.mockResolvedValue(null);

      await expect(
        mocks.service.markWithdrawPaid(
          VALID_WITHDRAW_ID,
          paidDto,
          adminActor('admin-99'),
        ),
      ).rejects.toMatchObject({
        message:
          'The acknowledged payout details no longer match this withdrawal. Refresh and verify the full payout tuple before continuing.',
        status: 409,
      });

      expect(mocks.withdrawModel.findOneAndUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          address: VALID_ADDRESS,
          amount_net: 50,
          chain: 'CELO',
          currency: 'USDT',
        }),
        expect.anything(),
        expect.anything(),
      );
      expect(mocks.adminActivity.appendRequired).not.toHaveBeenCalled();
    });

    it('markWithdrawPaid > given a duplicate tx_hash (Mongo 11000) on update > then rejects with HTTP 409', async () => {
      // The same on-chain tx_hash must not be reusable across two withdrawals.
      const userId = new Types.ObjectId();
      jest
        .spyOn(mocks.service, 'assertManualPayoutEvidence')
        .mockResolvedValue(undefined);
      mocks.withdrawModel.findById.mockResolvedValue({
        _id: VALID_WITHDRAW_ID,
        user_id: userId,
        address: VALID_ADDRESS,
        amount_net: 50,
        chain: 'CELO',
        currency: 'USDT',
        withdraw_mode: 'manual',
        status: 'pending',
      });
      mocks.userModel.findOneAndUpdate.mockResolvedValue({ _id: userId });
      mocks.withdrawModel.findOne.mockReturnValue(queryResult(null));
      mocks.withdrawModel.findOneAndUpdate.mockRejectedValue({ code: 11000 });

      await expect(
        mocks.service.markWithdrawPaid(
          VALID_WITHDRAW_ID,
          paidDto,
          adminActor('admin-1'),
        ),
      ).rejects.toMatchObject({ status: 409 });
    });

    it('markWithdrawPaid > given a required audit write failure > then aborts the privileged transition', async () => {
      const userId = new Types.ObjectId();
      jest
        .spyOn(mocks.service, 'assertManualPayoutEvidence')
        .mockResolvedValue(undefined);
      mocks.withdrawModel.findById.mockResolvedValue({
        _id: VALID_WITHDRAW_ID,
        user_id: userId,
        address: VALID_ADDRESS,
        amount_net: 50,
        chain: 'CELO',
        currency: 'USDT',
        withdraw_mode: 'manual',
        status: 'pending',
      });
      mocks.userModel.findOneAndUpdate.mockResolvedValue({ _id: userId });
      mocks.withdrawModel.findOne.mockReturnValue(queryResult(null));
      mocks.withdrawModel.findOneAndUpdate.mockResolvedValue({
        _id: VALID_WITHDRAW_ID,
        address: VALID_ADDRESS,
        amount_net: 50,
        chain: 'CELO',
        currency: 'USDT',
        paid_at: new Date(),
      });
      mocks.adminActivity.appendRequired.mockRejectedValue(
        new Error('audit unavailable'),
      );

      await expect(
        mocks.service.markWithdrawPaid(
          VALID_WITHDRAW_ID,
          paidDto,
          adminActor('admin-1'),
        ),
      ).rejects.toThrow('audit unavailable');
      expect(mocks.adminActivity.append).not.toHaveBeenCalled();
    });
  });

  // ---------------------------------------------------------------------------
  // createWithdrawMethod — duplicate-account guard + ownership stamping.
  // ---------------------------------------------------------------------------
  describe('a row whose own MyCashback void stamp is set (#4809)', () => {
    const VOIDED_AT = new Date('2026-08-01T00:00:00.000Z');
    const ADMIN_REFUSAL =
      'This MyCashback withdrawal was voided, so it cannot be moved toward payment. Nothing was changed.';
    const MEMBER_REFUSAL =
      'Our team is reviewing this withdrawal, so its bank details cannot be updated here. Contact support if you have questions.';
    const unvoided: Array<[string, Record<string, unknown>]> = [
      ['null', { mycashback_voided_at: null }],
      ['missing', {}],
    ];

    const manualRow = (extra: Record<string, unknown> = {}) => ({
      _id: VALID_WITHDRAW_ID,
      user_id: new Types.ObjectId(VALID_USER_ID),
      address: VALID_ADDRESS,
      amount_net: 50,
      chain: 'CELO',
      currency: 'USDT',
      method: 'minipay_manual',
      withdraw_mode: 'manual',
      status: 'pending',
      ...extra,
    });
    const arrangePayable = () => {
      const evidence = jest
        .spyOn(mocks.service, 'assertManualPayoutEvidence')
        .mockResolvedValue(undefined);
      mocks.userModel.findOneAndUpdate.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
      });
      mocks.withdrawModel.findOne.mockReturnValue(queryResult(null));
      mocks.withdrawModel.findOneAndUpdate.mockResolvedValue(
        manualRow({
          status: 'paid',
          tx_hash: VALID_TX_HASH,
          paid_at: new Date(),
        }),
      );
      return evidence;
    };
    const pay = () =>
      mocks.service.markWithdrawPaid(
        VALID_WITHDRAW_ID,
        manualPaidDto(),
        adminActor('admin-99'),
      );

    const autoRow = (extra: Record<string, unknown> = {}) => ({
      _id: VALID_WITHDRAW_ID,
      user_id: new Types.ObjectId(VALID_USER_ID),
      address: VALID_ADDRESS,
      amount_net: 10,
      authorization_contract: `0x${'1'.repeat(40)}`,
      chain_record_chain_id: 137,
      method: 'metamask',
      status: 'pending',
      tx_hash: VALID_TX_HASH,
      ...extra,
    });
    const arrangeApprovable = () => {
      const evidence = jest
        .spyOn(mocks.service, 'assertAutoPayoutEvidence')
        .mockResolvedValue(undefined);
      mocks.userModel.findOneAndUpdate.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
      });
      mocks.withdrawModel.find.mockReturnValue(queryResult([]));
      mocks.withdrawModel.findOneAndUpdate.mockResolvedValue(
        autoRow({ status: 'approved' }),
      );
      return evidence;
    };
    const approve = () =>
      mocks.service.approveWithdrawRequest(
        VALID_WITHDRAW_ID,
        adminActor('admin-7'),
      );

    const heldRow = (extra: Record<string, unknown> = {}) => ({
      _id: new Types.ObjectId(),
      user_id: new Types.ObjectId(VALID_USER_ID),
      method: 'bank_transfer',
      status: 'awaiting_payout_details',
      account_number: '0000000001',
      account_name: 'mr.kanapuchr',
      bank_name: 'Krungthai',
      amount_net: 97.87,
      amount_total: 97.87,
      payout_correction_fields: ['account_number'],
      mycashback_id: [new Types.ObjectId()],
      ...extra,
    });
    const correctionBody = {
      account_number: '1234567890',
      account_name: 'Kanapuchr',
      bank_name: 'Krungthai',
    };
    // Withdraw finds in the correction answer only the rows Mongo would:
    // exact status, and `parent_withdraw_id: null` (null or absent).
    const chainFind = (rows: unknown[]) => {
      mocks.withdrawModel.find.mockImplementation(
        (filter: Record<string, unknown> = {}) => {
          const matched = (rows as Record<string, unknown>[]).filter((row) => {
            if (filter.status !== undefined && row.status !== filter.status) {
              return false;
            }
            if (
              filter.parent_withdraw_id === null &&
              row.parent_withdraw_id != null
            ) {
              return false;
            }
            return true;
          });
          const query: Record<string, jest.Mock> = {};
          query.session = jest.fn().mockReturnValue(query);
          query.exec = jest.fn().mockResolvedValue(matched);
          return query;
        },
      );
    };
    const arrangeCorrection = (writtenRow: Record<string, unknown>) => {
      mocks.withdrawModel.findOneAndUpdate.mockReturnValue({
        exec: jest.fn().mockResolvedValue({
          ...writtenRow,
          status: 'pending',
          account_number: '1234567890',
        }),
      });
      mocks.withdrawMethodModel.updateMany.mockResolvedValue({
        modifiedCount: 1,
      });
    };
    const writesEchoFilter = () => {
      mocks.withdrawModel.findOneAndUpdate.mockImplementation(
        (filter: { _id: unknown; status?: unknown }) => ({
          exec: jest.fn().mockResolvedValue({
            _id: filter._id,
            status: filter.status === 'returned' ? 'returned' : 'pending',
            account_number: '1234567890',
            ...(filter.status === 'returned'
              ? { return_fixed_at: new Date() }
              : {}),
          }),
        }),
      );
      mocks.withdrawMethodModel.updateMany.mockResolvedValue({
        modifiedCount: 1,
      });
    };
    const writtenIds = () =>
      mocks.withdrawModel.findOneAndUpdate.mock.calls.map(
        ([filter]: [{ _id: unknown }]) => String(filter._id),
      );
    const returnedParent = (extra: Record<string, unknown> = {}) => ({
      _id: new Types.ObjectId(),
      user_id: new Types.ObjectId(VALID_USER_ID),
      method: 'bank_transfer',
      status: 'returned',
      account_number: '0000000001',
      account_name: 'mr.kanapuchr',
      bank_name: 'Krungthai',
      amount_net: 97.87,
      amount_total: 97.87,
      payout_correction_fields: ['account_number'],
      return_fixed_at: null,
      parent_withdraw_id: null,
      ...extra,
    });
    const correct = () =>
      mocks.service.correctPayoutDetails(
        VALID_USER_ID,
        correctionBody as never,
      );

    it('markWithdrawPaid > given a pending manual row > then it is refused before the receipt check or any write', async () => {
      const evidence = arrangePayable();
      mocks.withdrawModel.findById.mockResolvedValue(
        manualRow({ mycashback_voided_at: VOIDED_AT }),
      );

      await expect(pay()).rejects.toMatchObject({
        status: 409,
        response: expect.objectContaining({
          code: 'WITHDRAW_MCB_ROW_VOIDED',
          message: ADMIN_REFUSAL,
        }),
      });
      expect(evidence).not.toHaveBeenCalled();
      expect(mocks.withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(mocks.adminActivity.appendRequired).not.toHaveBeenCalled();
    });

    it('markWithdrawPaid > given the row is voided while the receipt is verified > then the CAS refuses it with the same code', async () => {
      arrangePayable();
      mocks.withdrawModel.findById
        .mockResolvedValueOnce(manualRow())
        .mockResolvedValueOnce(manualRow({ mycashback_voided_at: VOIDED_AT }));
      mocks.withdrawModel.findOneAndUpdate.mockResolvedValue(null);

      await expect(pay()).rejects.toMatchObject({
        status: 409,
        response: expect.objectContaining({ code: 'WITHDRAW_MCB_ROW_VOIDED' }),
      });
      expect(mocks.withdrawModel.findOneAndUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          status: 'pending',
          mycashback_voided_at: null,
        }),
        expect.anything(),
        expect.anything(),
      );
      expect(mocks.adminActivity.appendRequired).not.toHaveBeenCalled();
    });

    it.each(unvoided)(
      'markWithdrawPaid > given the same row with the stamp %s > then it is still marked paid',
      async (_label, stamp) => {
        arrangePayable();
        mocks.withdrawModel.findById.mockResolvedValue(manualRow({ ...stamp }));

        await expect(pay()).resolves.toMatchObject({ success: true });
        expect(mocks.withdrawModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
      },
    );

    it('markWithdrawPaid > given a voided row already paid with the same hash > then the replay returns it unchanged', async () => {
      const paid = manualRow({
        status: 'paid',
        tx_hash: VALID_TX_HASH,
        mycashback_voided_at: VOIDED_AT,
      });
      mocks.withdrawModel.findById.mockResolvedValue(paid);

      await expect(pay()).resolves.toEqual({ success: true, data: paid });
      expect(mocks.withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('approveWithdrawRequest > given a pending on-chain row > then it is refused before the evidence check or any write', async () => {
      const evidence = arrangeApprovable();
      mocks.withdrawModel.findById.mockResolvedValue(
        autoRow({ mycashback_voided_at: VOIDED_AT }),
      );

      await expect(approve()).rejects.toMatchObject({
        status: 409,
        response: expect.objectContaining({
          code: 'WITHDRAW_MCB_ROW_VOIDED',
          message: ADMIN_REFUSAL,
        }),
      });
      expect(evidence).not.toHaveBeenCalled();
      expect(mocks.withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(mocks.adminActivity.appendRequired).not.toHaveBeenCalled();
    });

    it('approveWithdrawRequest > given the row is voided while the evidence is verified > then the CAS refuses it with the same code', async () => {
      arrangeApprovable();
      mocks.withdrawModel.findById
        .mockResolvedValueOnce(autoRow())
        .mockResolvedValueOnce(autoRow({ mycashback_voided_at: VOIDED_AT }));
      mocks.withdrawModel.findOneAndUpdate.mockResolvedValue(null);

      await expect(approve()).rejects.toMatchObject({
        status: 409,
        response: expect.objectContaining({ code: 'WITHDRAW_MCB_ROW_VOIDED' }),
      });
      expect(mocks.withdrawModel.findOneAndUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          status: 'pending',
          mycashback_voided_at: null,
        }),
        expect.anything(),
        expect.anything(),
      );
      expect(mocks.adminActivity.appendRequired).not.toHaveBeenCalled();
    });

    it.each(unvoided)(
      'approveWithdrawRequest > given the same row with the stamp %s > then it is still approved',
      async (_label, stamp) => {
        arrangeApprovable();
        mocks.withdrawModel.findById.mockResolvedValue(autoRow({ ...stamp }));

        await expect(approve()).resolves.toMatchObject({ success: true });
        expect(mocks.withdrawModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
      },
    );

    it('approveWithdrawRequest > given a voided row already approved > then the replay returns it unchanged', async () => {
      const approved = autoRow({
        status: 'approved',
        mycashback_voided_at: VOIDED_AT,
      });
      mocks.withdrawModel.findById.mockResolvedValue(approved);

      await expect(approve()).resolves.toEqual({
        success: true,
        data: approved,
      });
      expect(mocks.withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('correctPayoutDetails > given the only waiting row is voided > then it is refused with WITHDRAW_MCB_ROW_VOIDED and nothing is written', async () => {
      const voided = heldRow({ mycashback_voided_at: VOIDED_AT });
      chainFind([voided]);
      arrangeCorrection(voided);

      await expect(correct()).rejects.toMatchObject({
        status: 409,
        response: expect.objectContaining({
          code: 'WITHDRAW_MCB_ROW_VOIDED',
          message: MEMBER_REFUSAL,
        }),
      });
      expect(mocks.withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(mocks.withdrawModel.updateMany).not.toHaveBeenCalled();
      expect(mocks.withdrawMethodModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(mocks.withdrawMethodModel.updateMany).not.toHaveBeenCalled();
    });

    it('correctPayoutDetails > given a voided row and a live row > then only the live row returns to pending', async () => {
      const voided = heldRow({ mycashback_voided_at: VOIDED_AT });
      const live = heldRow({ mycashback_voided_at: null });
      chainFind([voided, live]);
      arrangeCorrection(live);

      const result = await correct();

      expect(result.data.updated).toBe(1);
      expect(mocks.withdrawModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
      const [filter, update] =
        mocks.withdrawModel.findOneAndUpdate.mock.calls[0];
      expect(String(filter._id)).toBe(String(live._id));
      expect(update.$set.status).toBe('pending');
    });

    it('correctPayoutDetails > given a voided waiting row, a live waiting row on another account, and a return on the voided account > then target accounts come from the live row and the return is not marked fixed (#4809 LOW 2)', async () => {
      const voided = heldRow({ mycashback_voided_at: VOIDED_AT });
      const live = heldRow({
        mycashback_voided_at: null,
        account_number: '1111111111',
      });
      const returned = returnedParent();
      chainFind([voided, live, returned]);
      writesEchoFilter();

      const result = await correct();

      expect(result.data).toMatchObject({ updated: 1, returned_fixed: 0 });
      expect(writtenIds()).toEqual([String(live._id)]);
      const [, update] = mocks.withdrawModel.findOneAndUpdate.mock.calls[0];
      expect(update.$set.status).toBe('pending');
    });

    it('correctPayoutDetails > given only voided waiting rows and one fixable returned transfer > then the return is still corrected (#4809 LOW 2)', async () => {
      const voided = heldRow({ mycashback_voided_at: VOIDED_AT });
      const returned = returnedParent();
      chainFind([voided, returned]);
      writesEchoFilter();

      const result = await correct();

      expect(result.data).toMatchObject({ updated: 0, returned_fixed: 1 });
      expect(writtenIds()).toEqual([String(returned._id)]);
      const [, update] = mocks.withdrawModel.findOneAndUpdate.mock.calls[0];
      expect(update.$set).toEqual({ return_fixed_at: expect.any(Date) });
      expect(mocks.withdrawModel.findOneAndUpdate).not.toHaveBeenCalledWith(
        expect.objectContaining({ _id: voided._id }),
        expect.anything(),
        expect.anything(),
      );
    });

    it.each(unvoided)(
      'correctPayoutDetails > given the waiting row with the stamp %s > then it still returns to pending',
      async (_label, stamp) => {
        const row = heldRow({ ...stamp });
        chainFind([row]);
        arrangeCorrection(row);

        const result = await correct();

        expect(result.data.updated).toBe(1);
        const [, update] = mocks.withdrawModel.findOneAndUpdate.mock.calls[0];
        expect(update.$set.status).toBe('pending');
      },
    );
  });

  describe('createWithdrawMethod', () => {
    it.each([
      ['object', { $ne: null }],
      ['array', ['00123999']],
    ])(
      'createWithdrawMethod > given an %s account number > then rejects before any database query',
      async (_kind, accountNo) => {
        await expect(
          mocks.service.createWithdrawMethod(
            { account_no: accountNo } as never,
            VALID_USER_ID,
          ),
        ).rejects.toMatchObject({ status: 400 });

        expect(mocks.userModel.findOne).not.toHaveBeenCalled();
        expect(mocks.withdrawMethodModel.findOne).not.toHaveBeenCalled();
        expect(mocks.withdrawMethodModel.create).not.toHaveBeenCalled();
      },
    );

    it.each([
      ['object', { $ne: null }],
      ['array', [VALID_USER_ID]],
    ])(
      'createWithdrawMethod > given an %s authenticated user id > then rejects before any database query',
      async (_kind, userId) => {
        await expect(
          mocks.service.createWithdrawMethod(
            { account_no: '00123999' } as never,
            userId as never,
          ),
        ).rejects.toMatchObject({ status: 400 });

        expect(mocks.userModel.findOne).not.toHaveBeenCalled();
        expect(mocks.withdrawMethodModel.findOne).not.toHaveBeenCalled();
        expect(mocks.withdrawMethodModel.create).not.toHaveBeenCalled();
      },
    );

    it('createWithdrawMethod > given an unknown user > then throws UnauthorizedException', async () => {
      mocks.userModel.findOne.mockResolvedValue(null);

      await expect(
        mocks.service.createWithdrawMethod(
          { account_no: '123' } as never,
          VALID_USER_ID,
        ),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });

    /**
     * #4336 slice B2, privacy review L-P2: a closed (merged) account's token
     * can still pass the guard for up to 60 s after the merge. A bank account
     * saved then would sit on an account nobody can open, so it is refused
     * with the merged-account 409, from a raw read of the pointer.
     */
    it.each([
      ['an id', new Types.ObjectId()],
      ['a malformed pointer', 'not-an-id'],
    ])(
      'createWithdrawMethod > given a merged account (%s) > then 409 MEMBER_ACCOUNT_MERGED and nothing is saved',
      async (_label, pointer) => {
        const userOid = new Types.ObjectId(VALID_USER_ID);
        mocks.userModel.findOne.mockResolvedValue({
          _id: userOid,
          merged_into_user_id: pointer,
        });

        await expect(
          mocks.service.createWithdrawMethod(
            { account_no: '00123999' } as never,
            VALID_USER_ID,
          ),
        ).rejects.toMatchObject({
          status: 409,
          response: { code: 'MEMBER_ACCOUNT_MERGED' },
        });
        expect(mocks.userModel.findOne).toHaveBeenCalledWith(
          { _id: userOid },
          { _id: 1, merged_into_user_id: 1 },
          { lean: true },
        );
        expect(mocks.withdrawMethodModel.findOne).not.toHaveBeenCalled();
        expect(mocks.withdrawMethodModel.create).not.toHaveBeenCalled();
      },
    );

    it('createWithdrawMethod > given an account number already on file > then returns the stable duplicate conflict and does not create', async () => {
      mocks.userModel.findOne.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
      });
      mocks.withdrawMethodModel.findOne.mockResolvedValue({ _id: 'dup' });

      const result = mocks.service.createWithdrawMethod(
        { account_no: '123' } as never,
        VALID_USER_ID,
      );

      await expect(result).rejects.toMatchObject({
        status: 409,
        response: {
          code: 'WITHDRAW_METHOD_DUPLICATE',
          message: 'This payout method is already saved.',
        },
      });
      expect(mocks.withdrawMethodModel.create).not.toHaveBeenCalled();
    });

    it('createWithdrawMethod > given a concurrent duplicate-key insert > then returns the same stable conflict without leaking Mongo details', async () => {
      mocks.userModel.findOne.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
      });
      mocks.withdrawMethodModel.findOne.mockResolvedValue(null);
      mocks.withdrawMethodModel.create.mockRejectedValue(
        Object.assign(
          new Error(
            'E11000 duplicate key collection: production.withdrawmethods account_no: 00123999',
          ),
          { code: 11000 },
        ),
      );

      await expect(
        mocks.service.createWithdrawMethod(
          { account_no: '00123999' } as never,
          VALID_USER_ID,
        ),
      ).rejects.toMatchObject({
        status: 409,
        response: {
          code: 'WITHDRAW_METHOD_DUPLICATE',
          message: 'This payout method is already saved.',
        },
      });
    });

    it('createWithdrawMethod > given a non-duplicate persistence failure > then preserves the original failure for server logging', async () => {
      const failure = new Error('database unavailable');
      mocks.userModel.findOne.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
      });
      mocks.withdrawMethodModel.findOne.mockResolvedValue(null);
      mocks.withdrawMethodModel.create.mockRejectedValue(failure);

      await expect(
        mocks.service.createWithdrawMethod(
          { account_no: '00123999' } as never,
          VALID_USER_ID,
        ),
      ).rejects.toBe(failure);
    });

    it('createWithdrawMethod > given a new leading-zero account number > then preserves it while stamping the owner user_id', async () => {
      // Ownership must be derived from the session, never trusted from the body,
      // so the method can't be created on behalf of another account.
      const userOid = new Types.ObjectId(VALID_USER_ID);
      mocks.userModel.findOne.mockResolvedValue({ _id: userOid });
      mocks.withdrawMethodModel.findOne.mockResolvedValue(null);
      mocks.withdrawMethodModel.create.mockResolvedValue({ _id: 'm1' });

      const input = { account_no: '00123999' } as never;
      const result = await mocks.service.createWithdrawMethod(
        input,
        VALID_USER_ID,
      );

      expect(result).toMatchObject({ status: 'success' });
      expect(mocks.withdrawMethodModel.findOne).toHaveBeenCalledWith({
        account_no: { $eq: '00123999' },
        user_id: userOid,
      });
      const persisted = mocks.withdrawMethodModel.create.mock.calls[0][0];
      expect(persisted.account_no).toBe('00123999');
      expect(persisted.user_id.toString()).toBe(userOid.toString());
      expect(input).not.toHaveProperty('user_id');
    });
  });

  // ---------------------------------------------------------------------------
  // withdraw-method ownership scope — IDOR guard (V-3). get/update/delete a
  // saved bank/withdraw method by raw _id was unscoped, so any authenticated
  // user could read or overwrite another member's payout account (redirect
  // funds). Queries must be constrained to {_id, user_id} like getMethodList.
  // ---------------------------------------------------------------------------
  describe('withdraw-method ownership scope (V-3 IDOR)', () => {
    const METHOD_ID = new Types.ObjectId().toString();

    it('getMethodId > given a method id + caller > then scopes findOne by owner user_id (not unscoped findById)', async () => {
      mocks.withdrawMethodModel.findOne.mockResolvedValue(null);

      await mocks.service.getMethodId(METHOD_ID, VALID_USER_ID);

      expect(mocks.withdrawMethodModel.findById).not.toHaveBeenCalled();
      expect(mocks.withdrawMethodModel.findOne).toHaveBeenCalledTimes(1);
      const filter = mocks.withdrawMethodModel.findOne.mock.calls[0][0];
      expect(filter.user_id.toString()).toBe(VALID_USER_ID);
      expect(filter._id.toString()).toBe(METHOD_ID);
    });

    it('deleteMethodData > given a method id + caller > then deletes only the caller-owned row (scoped findOneAndDelete, not findByIdAndDelete)', async () => {
      mocks.withdrawMethodModel.findOneAndDelete.mockResolvedValue(null);

      await mocks.service.deleteMethodData(METHOD_ID, VALID_USER_ID);

      expect(
        mocks.withdrawMethodModel.findByIdAndDelete,
      ).not.toHaveBeenCalled();
      expect(mocks.withdrawMethodModel.findOneAndDelete).toHaveBeenCalledTimes(
        1,
      );
      const filter =
        mocks.withdrawMethodModel.findOneAndDelete.mock.calls[0][0];
      expect(filter.user_id.toString()).toBe(VALID_USER_ID);
      expect(filter._id.toString()).toBe(METHOD_ID);
    });

    it('updateMethodData > given a method id + caller > then updates only the caller-owned row (scoped findOneAndUpdate, not findByIdAndUpdate)', async () => {
      mocks.withdrawMethodModel.findOneAndUpdate.mockResolvedValue({
        _id: METHOD_ID,
        account_no: '00123',
      });

      await mocks.service.updateMethodData(METHOD_ID, VALID_USER_ID, {
        account_no: '00123',
      } as never);

      expect(
        mocks.withdrawMethodModel.findByIdAndUpdate,
      ).not.toHaveBeenCalled();
      expect(mocks.withdrawMethodModel.findOneAndUpdate).toHaveBeenCalledTimes(
        1,
      );
      const filter =
        mocks.withdrawMethodModel.findOneAndUpdate.mock.calls[0][0];
      expect(filter.user_id.toString()).toBe(VALID_USER_ID);
      expect(
        mocks.withdrawMethodModel.findOneAndUpdate.mock.calls[0][1].$set
          .account_no,
      ).toBe('00123');
    });

    it('updateMethodData > given a successful update > then wraps the record in the same { message, data, status } envelope as create', async () => {
      // Contract parity with createWithdrawMethod: the client reads
      // `response.data`, so edit must not return the bare Mongoose document.
      const updatedDoc = {
        _id: METHOD_ID,
        account_no: '00123',
        account_name: 'Demo',
        bank_name: 'SCB',
      };
      mocks.withdrawMethodModel.findOneAndUpdate.mockResolvedValue(updatedDoc);

      const result = await mocks.service.updateMethodData(
        METHOD_ID,
        VALID_USER_ID,
        { account_no: '00123' } as never,
      );

      expect(result).toEqual({
        message: 'Withdraw method updated',
        data: updatedDoc,
        status: 'success',
      });
    });

    it('updateMethodData > given a malformed method id > then throws NotFoundException without a query', async () => {
      await expect(
        mocks.service.updateMethodData('not-an-objectid', VALID_USER_ID, {
          account_no: '00123',
        } as never),
      ).rejects.toBeInstanceOf(NotFoundException);

      expect(mocks.withdrawMethodModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('updateMethodData > given no matching owned row > then throws NotFoundException instead of returning null', async () => {
      // A silent null looked like a lost save to the client even though the
      // method simply did not exist / was not owned by the caller.
      mocks.withdrawMethodModel.findOneAndUpdate.mockResolvedValue(null);

      await expect(
        mocks.service.updateMethodData(METHOD_ID, VALID_USER_ID, {
          account_no: '00123',
        } as never),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    describe('correctPayoutDetails', () => {
      const AWAITING_ID = new Types.ObjectId().toString();
      const awaitingRow = {
        _id: new Types.ObjectId(AWAITING_ID),
        user_id: new Types.ObjectId(VALID_USER_ID),
        method: 'bank_transfer',
        status: 'awaiting_payout_details',
        account_number: '0000000001',
        account_name: 'mr.kanapuchr',
        bank_name: 'Krungthai',
        amount_net: 97.87,
        amount_total: 100,
        payout_correction_fields: ['account_number'],
      };

      const correctionBody = {
        account_number: '1234567890',
        account_name: 'Kanapuchr',
        bank_name: 'Krungthai',
      };

      const chainFind = (rows: unknown[]) => {
        const query: Record<string, jest.Mock> = {};
        query.session = jest.fn().mockReturnValue(query);
        query.exec = jest.fn().mockResolvedValue(rows);
        mocks.withdrawModel.find.mockReturnValue(query);
      };

      it('correctPayoutDetails > given awaiting rows > then rewrites the snapshot, keeps amounts, and returns to pending', async () => {
        chainFind([awaitingRow]);
        mocks.withdrawModel.findOneAndUpdate.mockReturnValue({
          exec: jest.fn().mockResolvedValue({
            ...awaitingRow,
            status: 'pending',
            account_number: '1234567890',
          }),
        });
        mocks.withdrawMethodModel.updateMany.mockResolvedValue({
          modifiedCount: 1,
        });

        const result = await mocks.service.correctPayoutDetails(
          VALID_USER_ID,
          correctionBody as never,
        );

        expect(result.data.updated).toBe(1);
        const [filter, update] =
          mocks.withdrawModel.findOneAndUpdate.mock.calls[0];
        expect(filter.status).toBe('awaiting_payout_details');
        expect(filter.amount_net).toBe(97.87);
        expect(filter.amount_total).toBe(100);
        expect(filter.user_id.toString()).toBe(VALID_USER_ID);
        expect(update.$set.status).toBe('pending');
        expect(update.$set.account_number).toBe('1234567890');
        expect(update.$set).not.toHaveProperty('amount_net');
        expect(update.$set).not.toHaveProperty('amount_total');
        expect(update.$set.payout_correction_previous_account_number).toBe(
          '0000000001',
        );
      });

      it('correctPayoutDetails > given a different caller > then the query is scoped to that caller', async () => {
        chainFind([]);

        await expect(
          mocks.service.correctPayoutDetails(
            VALID_USER_ID,
            correctionBody as never,
          ),
        ).rejects.toBeInstanceOf(NotFoundException);

        expect(mocks.withdrawModel.find).toHaveBeenCalledWith(
          expect.objectContaining({
            user_id: expect.any(Types.ObjectId),
            status: 'awaiting_payout_details',
            method: 'bank_transfer',
          }),
        );
        expect(
          mocks.withdrawModel.find.mock.calls[0][0].user_id.toString(),
        ).toBe(VALID_USER_ID);
      });

      it('correctPayoutDetails > given the same flagged account number > then it is refused', async () => {
        chainFind([awaitingRow]);

        await expect(
          mocks.service.correctPayoutDetails(VALID_USER_ID, {
            ...correctionBody,
            account_number: '0000000001',
          } as never),
        ).rejects.toBeInstanceOf(BadRequestException);

        expect(mocks.withdrawModel.findOneAndUpdate).not.toHaveBeenCalled();
      });

      it('correctPayoutDetails > given no awaiting rows > then it is not found rather than a silent no-op', async () => {
        chainFind([]);

        await expect(
          mocks.service.correctPayoutDetails(
            VALID_USER_ID,
            correctionBody as never,
          ),
        ).rejects.toBeInstanceOf(NotFoundException);
      });

      describe('SLA clock pause (#3113)', () => {
        beforeEach(() => {
          jest.useFakeTimers({ now: new Date('2026-09-10T03:00:00.000Z') });
        });

        afterEach(() => {
          jest.useRealTimers();
        });

        it('correctPayoutDetails > given a waiting row with a pause date > then the fix ends the pause and keeps its days', async () => {
          chainFind([
            {
              ...awaitingRow,
              sla_paused_at: new Date('2026-09-07T03:00:00.000Z'),
              sla_paused_bank_days: 2,
            },
          ]);
          mocks.withdrawModel.findOneAndUpdate.mockReturnValue({
            exec: jest
              .fn()
              .mockResolvedValue({ ...awaitingRow, status: 'pending' }),
          });
          mocks.withdrawMethodModel.updateMany.mockResolvedValue({
            modifiedCount: 1,
          });

          const result = await mocks.service.correctPayoutDetails(
            VALID_USER_ID,
            correctionBody as never,
          );

          expect(result.data.updated).toBe(1);
          const [filter, update] =
            mocks.withdrawModel.findOneAndUpdate.mock.calls[0];
          expect(filter.status).toBe('awaiting_payout_details');
          expect(filter.amount_net).toBe(97.87);
          expect(filter.amount_total).toBe(100);
          expect(filter.user_id.toString()).toBe(VALID_USER_ID);
          expect(update.$set.status).toBe('pending');
          expect(update.$set.account_number).toBe('1234567890');
          expect(update.$set).not.toHaveProperty('amount_net');
          expect(update.$set).not.toHaveProperty('amount_total');
          expect(update.$set.payout_correction_previous_account_number).toBe(
            '0000000001',
          );
          expect(update.$set.sla_paused_at).toBeNull();
          expect(update.$set.sla_paused_bank_days).toBe(5);
        });

        it('correctPayoutDetails > given a row that began waiting before #3113 > then counts its wait from the ask', async () => {
          chainFind([
            {
              ...awaitingRow,
              payout_correction_requested_at: new Date(
                '2026-09-07T03:00:00.000Z',
              ),
            },
          ]);
          mocks.withdrawModel.findOneAndUpdate.mockReturnValue({
            exec: jest
              .fn()
              .mockResolvedValue({ ...awaitingRow, status: 'pending' }),
          });
          mocks.withdrawMethodModel.updateMany.mockResolvedValue({
            modifiedCount: 1,
          });

          await mocks.service.correctPayoutDetails(
            VALID_USER_ID,
            correctionBody as never,
          );

          const [, update] = mocks.withdrawModel.findOneAndUpdate.mock.calls[0];
          expect(update.$set.sla_paused_at).toBeNull();
          expect(update.$set.sla_paused_bank_days).toBe(3);
        });

        it('correctPayoutDetails > given a main row and its MyCashback half both waiting > then the half gets no SLA field', async () => {
          const half = {
            ...awaitingRow,
            _id: new Types.ObjectId(),
            parent_withdraw_id: awaitingRow._id,
            amount_net: 40,
            amount_total: 40,
          };
          chainFind([awaitingRow, half]);
          mocks.withdrawModel.findOneAndUpdate.mockReturnValue({
            exec: jest
              .fn()
              .mockResolvedValue({ ...awaitingRow, status: 'pending' }),
          });
          mocks.withdrawMethodModel.updateMany.mockResolvedValue({
            modifiedCount: 1,
          });

          await mocks.service.correctPayoutDetails(
            VALID_USER_ID,
            correctionBody as never,
          );

          expect(mocks.withdrawModel.findOneAndUpdate).toHaveBeenCalledTimes(2);
          const [, halfUpdate] =
            mocks.withdrawModel.findOneAndUpdate.mock.calls[1];
          expect(halfUpdate.$set).not.toHaveProperty('sla_paused_at');
          expect(halfUpdate.$set).not.toHaveProperty('sla_paused_bank_days');
        });
      });
    });

    it('updateMethodData > given a duplicate-key race > then returns the stable duplicate conflict', async () => {
      mocks.withdrawMethodModel.findOneAndUpdate.mockRejectedValue({
        code: 11000,
      });

      await expect(
        mocks.service.updateMethodData(METHOD_ID, VALID_USER_ID, {
          account_no: '00123',
        } as never),
      ).rejects.toMatchObject({
        status: 409,
        response: { code: 'WITHDRAW_METHOD_DUPLICATE' },
      });
    });

    it('getMethodId > given a malformed method id > then returns null without a query (no CastError / no unscoped read)', async () => {
      const res = await mocks.service.getMethodId(
        'not-an-objectid',
        VALID_USER_ID,
      );

      expect(res).toBeNull();
      expect(mocks.withdrawMethodModel.findOne).not.toHaveBeenCalled();
      expect(mocks.withdrawMethodModel.findById).not.toHaveBeenCalled();
    });
  });

  // ---------------------------------------------------------------------------
  // detailWithdraw — ObjectId-enumeration guard for the customer route.
  // ---------------------------------------------------------------------------
  describe('detailWithdraw', () => {
    const makeChain = (value: unknown) => {
      const lean = jest.fn().mockResolvedValue(value);
      const populate = jest.fn().mockReturnValue({ lean });
      mocks.withdrawModel.findOne.mockReturnValue({ populate });
      return { populate, lean };
    };

    it('detailWithdraw > given a requesterId > then constrains the query to that owner (no cross-user enumeration)', async () => {
      // Supplying requesterId must scope by user_id so a customer cannot read
      // another member's withdrawal by guessing its ObjectId.
      makeChain({ _id: VALID_WITHDRAW_ID });

      await mocks.service.detailWithdraw(VALID_WITHDRAW_ID, VALID_USER_ID);

      const filter = mocks.withdrawModel.findOne.mock.calls[0][0];
      expect(filter).toHaveProperty('user_id');
      expect(filter.user_id.toString()).toBe(VALID_USER_ID);
    });

    it('detailWithdraw > given no requesterId (admin route) > then does not constrain by user_id', async () => {
      makeChain({ _id: VALID_WITHDRAW_ID });

      await mocks.service.detailWithdraw(VALID_WITHDRAW_ID);

      const filter = mocks.withdrawModel.findOne.mock.calls[0][0];
      expect(filter).not.toHaveProperty('user_id');
    });
  });

  // ---------------------------------------------------------------------------
  // Currency conversion — same-currency shortcut + network-failure fallback.
  // ---------------------------------------------------------------------------
  describe('currency conversion', () => {
    // The shared helper's table is process-wide: start every case cold so a
    // rate another test fetched cannot stand in for the stored snapshot.
    beforeEach(() => {
      resetFxRatesCacheForTests();
      configureFxRatePersistence(null);
    });
    afterEach(() => {
      configureFxRatePersistence(null);
      resetFxRatesCacheForTests();
    });

    it('convertCurrencyUsd > given USD input > then returns the amount untouched at rate 1 with no network call', async () => {
      const fetchSpy = jest.spyOn(global, 'fetch' as never);

      const result = await mocks.service.convertCurrencyUsd('USD', 123.45);

      expect(result).toEqual({ usdAmount: 123.45, exchangeRate: 1 });
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('convertCurrencyThb > given an upstream failure and a cold cache > then throws (fail-closed)', async () => {
      // P1-FX: a flaky FX upstream must NOT degrade to null — the callers do
      // `amount || 0`, so a null silently zeroes a foreign-currency withdrawal
      // and inflates the available balance. With no cached rate to fall back on,
      // fail loud instead.
      jest
        .spyOn(global, 'fetch' as never)
        .mockResolvedValue({ ok: false } as never);

      await expect(
        mocks.service.convertCurrencyThb('USD', 100),
      ).rejects.toBeDefined();
    });

    it('convertCurrencyUsd > given a successful rate > then caches it (a second call within TTL does not refetch)', async () => {
      // P1-FX: checkWithdraw converts the same currency ~20x per request; without
      // a cache that is 20 external calls on the hot money path.
      const fetchSpy = jest.spyOn(global, 'fetch' as never).mockResolvedValue({
        ok: true,
        json: async () => ({ rates: { USD: 0.03 } }),
      } as never);

      const first = await mocks.service.convertCurrencyUsd('THB', 100);
      const second = await mocks.service.convertCurrencyUsd('THB', 200);

      expect(first).toEqual({ usdAmount: 3, exchangeRate: 0.03 });
      expect(second).toEqual({ usdAmount: 6, exchangeRate: 0.03 });
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    it('convertCurrencyUsd > given an upstream failure AFTER a cached success > then serves the stale rate (resilient, no throw)', async () => {
      const fetchSpy = jest
        .spyOn(global, 'fetch' as never)
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ rates: { USD: 0.03 } }),
        } as never)
        .mockResolvedValue({ ok: false } as never);

      // First call populates the cache; move the clock past the 10-minute TTL
      // so the next call refreshes.
      await mocks.service.convertCurrencyUsd('THB', 100);
      jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 11 * 60 * 1000);

      const stale = await mocks.service.convertCurrencyUsd('THB', 100);

      expect(stale).toEqual({ usdAmount: 3, exchangeRate: 0.03 });
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    });

    it('convertCurrencyUsd > given a cold process, the upstream down and a stored rate under a day old > then prices from the stored rate (#3097)', async () => {
      jest
        .spyOn(global, 'fetch' as never)
        .mockRejectedValue(new Error('upstream down') as never);
      configureFxRatePersistence({
        loadLastGood: async () => ({
          rates: { USD: 0.22 },
          fetchedAt: new Date(Date.now() - 60 * 60 * 1000),
        }),
        saveLastGood: async () => undefined,
      });

      const result = await mocks.service.convertCurrencyUsd('MYR', 10);

      expect(result.exchangeRate).toBe(0.22);
      expect(result.usdAmount).toBeCloseTo(2.2);
    });

    it('convertCurrencyUsd > given a cold process, the upstream down and only a stored rate over a day old > then still fails closed (#3097)', async () => {
      jest
        .spyOn(global, 'fetch' as never)
        .mockRejectedValue(new Error('upstream down') as never);
      configureFxRatePersistence({
        loadLastGood: async () => ({
          rates: { USD: 0.22 },
          fetchedAt: new Date(Date.now() - FX_LAST_GOOD_MAX_AGE_MS - 60_000),
        }),
        saveLastGood: async () => undefined,
      });

      await expect(
        mocks.service.convertCurrencyUsd('MYR', 10),
      ).rejects.toBeDefined();
    });
  });

  // ---------------------------------------------------------------------------
  // checkWithdrawMyCashback — the "no MyCashback record" zero-balance path.
  // ---------------------------------------------------------------------------
  describe('checkWithdrawMyCashback', () => {
    it('checkWithdrawMyCashback > given an unknown user > then throws NotFoundException (not 401)', async () => {
      mocks.userModel.findOne.mockResolvedValue(null);
      mocks.userMyCashbackModel.findById.mockReturnValue({
        lean: jest.fn().mockResolvedValue(null),
      });

      await expect(
        mocks.service.checkWithdrawMyCashback(VALID_USER_ID),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('checkWithdrawMyCashback > given a phone-OTP user with no email and no MyCashback rows > then returns an all-zero balance (no $regex undefined crash)', async () => {
      // Fresh phone-OTP users carry no email; the service must not feed
      // `$regex: undefined` to Mongo and 500 — it returns a safe zero balance.
      mocks.userModel.findOne.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
        mobile: '+66812345678',
        email: undefined,
      });
      mocks.userMyCashbackModel.findById.mockReturnValue({
        lean: jest.fn().mockResolvedValue(null),
      });
      mocks.userMyCashbackModel.find.mockReturnValue({
        lean: jest.fn().mockResolvedValue([]),
      });

      const result = await mocks.service.checkWithdrawMyCashback(VALID_USER_ID);

      expect(result).toEqual({
        totalMyCashbackTHB: 0,
        totalMyCashbackUSD: 0,
        availableUSD: 0,
        availableTHB: 0,
        withdrawnTHB: 0,
        withdrawnUSD: 0,
        pendingTHB: 0,
        pendingUSD: 0,
        conversionIdMyCashback: [],
        // #1468 — this fixture holds no mycashback_linked_ids, so the zero
        // above means "nothing is linked", not "nothing is left". The flag
        // makes the two legible to an operator instead of identical.
        myCashbackUserUnlinked: true,
      });
    });
  });

  describe('checkWithdraw user lookup', () => {
    it('checkWithdraw > given an invalid user id > then throws UnauthorizedException', async () => {
      await expect(
        mocks.service.checkWithdraw(undefined as never),
      ).rejects.toMatchObject({
        response: { message: 'User not found' },
      });
      expect(mocks.userModel.findOne).not.toHaveBeenCalled();
    });

    it('checkWithdraw > given a loaded user > then passes the user doc into checkWithdrawMyCashback', async () => {
      const userDoc = {
        _id: new Types.ObjectId(VALID_USER_ID),
        mobile: '+66812345678',
      };
      mocks.userModel.findOne.mockResolvedValue(userDoc);
      mocks.feeRateModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue({ system: 30, max_cap: 1000 }),
      });
      // F7: checkWithdraw now loads conversions via aggregate (offer max_cap join).
      mocks.conversionModel.aggregate.mockResolvedValue([]);
      mocks.withdrawModel.find.mockReturnValue({
        lean: jest.fn().mockResolvedValue([]),
      });
      const mcbSpy = jest
        .spyOn(mocks.service, 'checkWithdrawMyCashback')
        .mockResolvedValue({
          totalMyCashbackTHB: 0,
          totalMyCashbackUSD: 0,
          availableUSD: 0,
          availableTHB: 0,
          withdrawnTHB: 0,
          withdrawnUSD: 0,
          pendingTHB: 0,
          pendingUSD: 0,
          conversionIdMyCashback: [],
        });

      await mocks.service.checkWithdraw(VALID_USER_ID);

      expect(mcbSpy).toHaveBeenCalledWith(
        VALID_USER_ID,
        userDoc,
        undefined,
        {},
      );
      expect(mocks.userModel.findOne).toHaveBeenCalledTimes(1);
    });

    it('checkWithdraw > given wallet credits and debits > then they change authoritative spendable balance', async () => {
      const userDoc = { _id: new Types.ObjectId(VALID_USER_ID) };
      mocks.userModel.findOne.mockResolvedValue(userDoc);
      mocks.feeRateModel.findOne.mockReturnValue(
        queryResult({ system: 0, max_cap: 1000 }),
      );
      // F7: checkWithdraw now loads conversions via aggregate (offer max_cap join).
      mocks.conversionModel.aggregate.mockResolvedValue([]);
      mocks.withdrawModel.find.mockReturnValue({
        lean: jest.fn().mockResolvedValue([]),
      });
      mocks.walletAdjustmentModel.find.mockReturnValue({
        lean: jest.fn().mockResolvedValue([
          { amount: 100, currency: 'USD', type: 'credit' },
          { amount: 25, currency: 'USD', type: 'debit' },
        ]),
      });
      jest
        .spyOn(mocks.service, 'convertCurrencyThb')
        .mockImplementation(async (_currency, amount) => ({
          amount: amount * 35,
          exchangeRate: 35,
        }));
      jest.spyOn(mocks.service, 'checkWithdrawMyCashback').mockResolvedValue({
        availableTHB: 0,
        availableUSD: 0,
        conversionIdMyCashback: [],
        totalMyCashbackTHB: 0,
        totalMyCashbackUSD: 0,
        withdrawnTHB: 0,
        withdrawnUSD: 0,
        pendingTHB: 0,
        pendingUSD: 0,
      });

      const result = await mocks.service.checkWithdraw(VALID_USER_ID);

      expect(result.walletAdjustmentUSD).toBe(75);
      expect(result.walletAdjustmentTHB).toBe(2_625);
      expect(result.netAmount).toBe(75);
      expect(result.netAmountTHB).toBe(2_625);
    });

    it('checkWithdraw > given an offer max_cap below the global cap > then the balance uses the per-offer cap (F7)', async () => {
      const userDoc = { _id: new Types.ObjectId(VALID_USER_ID) };
      mocks.userModel.findOne.mockResolvedValue(userDoc);
      mocks.feeRateModel.findOne.mockReturnValue(
        queryResult({ system: 10, max_cap: 1000 }),
      );
      // Post-#955 disclosure: Max cap applies. Two USD conversions: one from an
      // offer whose max_cap (10) is far below the global cap (1000), one falling
      // back to the global cap.
      const postDisclosure = new Date('2026-07-27T00:00:00.000Z');
      mocks.conversionModel.aggregate.mockResolvedValue([
        {
          currency: 'USD',
          payout: 500,
          offer_name: 'merchant',
          max_cap: 10,
          datetime_conversion: postDisclosure,
        },
        {
          currency: 'USD',
          payout: 500,
          offer_name: 'merchant',
          max_cap: 1000,
          datetime_conversion: postDisclosure,
        },
      ]);
      mocks.withdrawModel.find.mockReturnValue({
        lean: jest.fn().mockResolvedValue([]),
      });
      jest
        .spyOn(mocks.service, 'convertCurrencyThb')
        .mockImplementation(async (_currency, amount) => ({
          amount: amount * 35,
          exchangeRate: 35,
        }));
      jest.spyOn(mocks.service, 'checkWithdrawMyCashback').mockResolvedValue({
        availableTHB: 0,
        availableUSD: 0,
        conversionIdMyCashback: [],
        totalMyCashbackTHB: 0,
        totalMyCashbackUSD: 0,
        withdrawnTHB: 0,
        withdrawnUSD: 0,
        pendingTHB: 0,
        pendingUSD: 0,
      });

      const result = await mocks.service.checkWithdraw(VALID_USER_ID);

      // Per-offer-capped: min(500 - 10%, 10) = 10. Global fallback:
      // min(500 - 10%, 1000) = 450. Total USD = 460. (The old global-cap-only,
      // cap-before-fee gate would have credited 450 + 450 = 900.)
      expect(result.netAmount).toBe(460);
    });

    it('checkWithdraw > given an offer Max cap of 0 after the cutoff > then the global limit applies, so that purchase pays min(450, 1000) (#2837 / D1)', async () => {
      // #2837 / D1: a shop Max cap of 0 is Off.
      const userDoc = { _id: new Types.ObjectId(VALID_USER_ID) };
      mocks.userModel.findOne.mockResolvedValue(userDoc);
      mocks.feeRateModel.findOne.mockReturnValue(
        queryResult({ system: 10, max_cap: 1000 }),
      );
      const postDisclosure = new Date('2026-08-01T00:00:00.000Z');
      mocks.conversionModel.aggregate.mockResolvedValue([
        {
          currency: 'USD',
          payout: 500,
          offer_name: 'zero-cap merchant',
          max_cap: 0,
          datetime_conversion: postDisclosure,
        },
        {
          currency: 'USD',
          payout: 500,
          offer_name: 'uncapped merchant',
          max_cap: null,
          datetime_conversion: postDisclosure,
        },
      ]);
      mocks.withdrawModel.find.mockReturnValue({
        lean: jest.fn().mockResolvedValue([]),
      });
      jest
        .spyOn(mocks.service, 'convertCurrencyThb')
        .mockImplementation(async (_currency, amount) => ({
          amount: amount * 35,
          exchangeRate: 35,
        }));
      jest.spyOn(mocks.service, 'checkWithdrawMyCashback').mockResolvedValue({
        availableTHB: 0,
        availableUSD: 0,
        conversionIdMyCashback: [],
        totalMyCashbackTHB: 0,
        totalMyCashbackUSD: 0,
        withdrawnTHB: 0,
        withdrawnUSD: 0,
        pendingTHB: 0,
        pendingUSD: 0,
      });

      const result = await mocks.service.checkWithdraw(VALID_USER_ID);

      // Cap 0 is Off: min(450, 1000) = 450. No cap: min(450, 1000) = 450.
      expect(result.netAmount).toBe(900);
    });

    it('checkWithdraw > given an approved manual conversion with unresolved policy > then blocks the wallet gate', async () => {
      const userDoc = { _id: new Types.ObjectId(VALID_USER_ID) };
      mocks.userModel.findOne.mockResolvedValue(userDoc);
      mocks.feeRateModel.findOne.mockReturnValue(
        queryResult({ system: 10, max_cap: 1000 }),
      );
      mocks.conversionModel.aggregate.mockResolvedValue([
        {
          currency: 'THB',
          payout: 500,
          offer_name: 'manual merchant',
          catalog_offer_source: 'manual',
          catalog_policy_resolved: false,
          max_cap: null,
          datetime_conversion: new Date('2026-07-30T00:00:00.000Z'),
        },
      ]);
      mocks.withdrawModel.find.mockReturnValue({
        lean: jest.fn().mockResolvedValue([]),
      });

      await expect(
        mocks.service.checkWithdraw(VALID_USER_ID),
      ).rejects.toMatchObject({
        response: { code: 'MANUAL_CASHBACK_POLICY_UNRESOLVED' },
        status: 503,
      });
    });

    it('checkWithdraw > given a legacy manual-attributed conversion without a catalogue snapshot > then blocks global-cap fallback', async () => {
      const userDoc = { _id: new Types.ObjectId(VALID_USER_ID) };
      mocks.userModel.findOne.mockResolvedValue(userDoc);
      mocks.feeRateModel.findOne.mockReturnValue(
        queryResult({ system: 10, max_cap: 1000 }),
      );
      mocks.conversionModel.aggregate.mockResolvedValue([
        {
          currency: 'THB',
          payout: 500,
          offer_name: 'legacy manual merchant',
          attribution_source: 'shop_detail_manual',
          catalog_policy_resolved: false,
          max_cap: null,
          datetime_conversion: new Date('2026-07-30T00:00:00.000Z'),
        },
      ]);
      mocks.withdrawModel.find.mockReturnValue({
        lean: jest.fn().mockResolvedValue([]),
      });

      await expect(
        mocks.service.checkWithdraw(VALID_USER_ID),
      ).rejects.toMatchObject({
        response: { code: 'MANUAL_CASHBACK_POLICY_UNRESOLVED' },
        status: 503,
      });
    });

    it('checkWithdraw > #998 > given pre-disclosure conversion with low max_cap > then balance is fee-only (no Max cap)', async () => {
      const userDoc = { _id: new Types.ObjectId(VALID_USER_ID) };
      mocks.userModel.findOne.mockResolvedValue(userDoc);
      // system 30 → user 70% of affiliate payout (admin Fee Structure knob).
      mocks.feeRateModel.findOne.mockReturnValue(
        queryResult({ system: 30, max_cap: 1000 }),
      );
      mocks.conversionModel.aggregate.mockResolvedValue([
        {
          currency: 'USD',
          payout: 100,
          offer_name: 'Shopee',
          max_cap: 50,
          datetime_conversion: new Date('2026-01-22T00:00:00.000Z'),
        },
      ]);
      mocks.withdrawModel.find.mockReturnValue({
        lean: jest.fn().mockResolvedValue([]),
      });
      jest
        .spyOn(mocks.service, 'convertCurrencyThb')
        .mockImplementation(async (_currency, amount) => ({
          amount: amount * 35,
          exchangeRate: 35,
        }));
      jest.spyOn(mocks.service, 'checkWithdrawMyCashback').mockResolvedValue({
        availableTHB: 0,
        availableUSD: 0,
        conversionIdMyCashback: [],
        totalMyCashbackTHB: 0,
        totalMyCashbackUSD: 0,
        withdrawnTHB: 0,
        withdrawnUSD: 0,
        pendingTHB: 0,
        pendingUSD: 0,
      });

      const result = await mocks.service.checkWithdraw(VALID_USER_ID);

      // Fee only: 100 - 30% = 70. Must NOT be capped to max_cap 50.
      expect(result.netAmount).toBe(70);
    });

    /*
     * SEC-9 — an undated row used to read as pre-disclosure and escape Max
     * cap. It now falls back to when we first stored it.
     */
    const undatedBalance = async (createdAt: Date | undefined) => {
      const userDoc = { _id: new Types.ObjectId(VALID_USER_ID) };
      mocks.userModel.findOne.mockResolvedValue(userDoc);
      mocks.feeRateModel.findOne.mockReturnValue(
        queryResult({ system: 30, max_cap: 1000 }),
      );
      mocks.conversionModel.aggregate.mockResolvedValue([
        {
          currency: 'USD',
          payout: 100,
          offer_name: 'Shopee',
          max_cap: 50,
          ...(createdAt ? { createdAt } : {}),
        },
      ]);
      mocks.withdrawModel.find.mockReturnValue({
        lean: jest.fn().mockResolvedValue([]),
      });
      jest
        .spyOn(mocks.service, 'convertCurrencyThb')
        .mockImplementation(async (_currency, amount) => ({
          amount: amount * 35,
          exchangeRate: 35,
        }));
      jest.spyOn(mocks.service, 'checkWithdrawMyCashback').mockResolvedValue({
        availableTHB: 0,
        availableUSD: 0,
        conversionIdMyCashback: [],
        totalMyCashbackTHB: 0,
        totalMyCashbackUSD: 0,
        withdrawnTHB: 0,
        withdrawnUSD: 0,
        pendingTHB: 0,
        pendingUSD: 0,
      });
      return (await mocks.service.checkWithdraw(VALID_USER_ID)).netAmount;
    };

    it('checkWithdraw > given an undated conversion first stored after the cutoff > then Max cap applies (SEC-9)', async () => {
      await expect(
        undatedBalance(new Date('2026-10-01T00:00:00.000Z')),
      ).resolves.toBe(50);
    });

    it('checkWithdraw > given an undated conversion with no stored time either > then Max cap applies (SEC-9)', async () => {
      await expect(undatedBalance(undefined)).resolves.toBe(50);
    });

    it('checkWithdraw > given an undated legacy conversion stored before the cutoff > then it stays fee-only', async () => {
      await expect(
        undatedBalance(new Date('2026-06-01T00:00:00.000Z')),
      ).resolves.toBe(70);
    });

    /*
     * #3106 — a purchase stored with its brand terms is paid on them, cut to 2
     * decimals per line; a purchase without them keeps the live terms, uncut.
     */
    const balanceOf = async (rows: Record<string, unknown>[]) => {
      const userDoc = { _id: new Types.ObjectId(VALID_USER_ID) };
      mocks.userModel.findOne.mockResolvedValue(userDoc);
      // Live Fee Structure after an admin edit: 40%, and a 10 cap.
      mocks.feeRateModel.findOne.mockReturnValue(
        queryResult({ system: 40, max_cap: 1000 }),
      );
      mocks.conversionModel.aggregate.mockResolvedValue(rows);
      mocks.withdrawModel.find.mockReturnValue({
        lean: jest.fn().mockResolvedValue([]),
      });
      jest
        .spyOn(mocks.service, 'convertCurrencyThb')
        .mockImplementation(async (_currency, amount) => ({
          amount: amount * 35,
          exchangeRate: 35,
        }));
      jest.spyOn(mocks.service, 'checkWithdrawMyCashback').mockResolvedValue({
        availableTHB: 0,
        availableUSD: 0,
        conversionIdMyCashback: [],
        totalMyCashbackTHB: 0,
        totalMyCashbackUSD: 0,
        withdrawnTHB: 0,
        withdrawnUSD: 0,
        pendingTHB: 0,
        pendingUSD: 0,
      });
      return (await mocks.service.checkWithdraw(VALID_USER_ID)).netAmount;
    };
    const capped = {
      currency: 'USD',
      offer_name: 'Shopee',
      max_cap: 10,
      datetime_conversion: new Date('2026-09-01T00:00:00.000Z'),
    };

    it('checkWithdraw > #3106 > given saved terms > then the line is paid on them, cut, not on the live fee or cap', async () => {
      // Saved 30%, no cap: cut(50.935 x 0.7) = 35.65. Live (40%, cap 10) = 10.
      await expect(
        balanceOf([{ ...capped, payout: 50.935, terms_fee_percent: 30 }]),
      ).resolves.toBe(35.65);
      // Saved cap of 0 is Off (#2837 / D1): cut(50 x 0.7) = 35, under the 1000 limit.
      await expect(
        balanceOf([
          { ...capped, payout: 50, terms_fee_percent: 30, terms_max_cap: 0 },
        ]),
      ).resolves.toBe(35);
    });

    it('checkWithdraw > #3106 > given no saved terms > then the amount is exactly what main paid (live terms, uncut)', async () => {
      const preDisclosure = {
        ...capped,
        datetime_conversion: new Date('2026-06-01T00:00:00.000Z'),
      };
      // 50.935 x 0.6 = 30.561, never cut for a purchase without saved terms.
      await expect(
        balanceOf([{ ...preDisclosure, payout: 50.935 }]),
      ).resolves.toBe(50.935 - (50.935 * 40) / 100);
    });

    it('checkWithdraw > #3106 > given both kinds > then the balance is the sum of the lines, never cut again', async () => {
      await expect(
        balanceOf([
          { ...capped, payout: 50.935, terms_fee_percent: 30 },
          { ...capped, payout: 0.0145, terms_fee_percent: 30 },
          { ...capped, payout: 100, offer_name: 'reward_conversion_quest' },
        ]),
      ).resolves.toBeCloseTo(35.65 + 0.01 + 100, 10);
    });

    describe('#3106 lock at Confirmed', () => {
      const previous = process.env.CASHBACK_LOCK_ENABLED;
      afterEach(() => {
        if (previous === undefined) delete process.env.CASHBACK_LOCK_ENABLED;
        else process.env.CASHBACK_LOCK_ENABLED = previous;
      });
      // Saved 30%: the partner's later 30 pays 21; the lock says 28 (from 40).
      const lockedRow = {
        ...capped,
        payout: 30,
        terms_fee_percent: 30,
        locked_cashback: 28,
        locked_payout: 40,
      };

      it("checkWithdraw > #3106 lock > given a locked order and the switch on > then the line pays the lock, not the partner's later amount", async () => {
        process.env.CASHBACK_LOCK_ENABLED = '1';
        await expect(balanceOf([lockedRow])).resolves.toBe(28);
      });

      it('checkWithdraw > #3106 lock > given the switch off > then the line is paid on its saved terms exactly as before', async () => {
        delete process.env.CASHBACK_LOCK_ENABLED;
        await expect(balanceOf([lockedRow])).resolves.toBe(21);
      });

      it('checkWithdraw > #3106 lock > given a minted payout carrying a lock > then it is still paid in full', async () => {
        process.env.CASHBACK_LOCK_ENABLED = '1';
        await expect(
          balanceOf([
            {
              ...capped,
              payout: 100,
              offer_name: 'reward_conversion_quest',
              locked_cashback: 5,
            },
          ]),
        ).resolves.toBe(100);
      });
    });
  });

  describe('checkWithdraw2 on-chain reconciliation', () => {
    it('excludes canonical string ids already recorded on-chain', async () => {
      mocks.userModel.findOne.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
      });
      mocks.feeRateModel.findOne.mockReturnValue(
        queryResult({
          fee_withdraw_thb: 0,
          fee_withdraw_usd: 0,
          minimum_withdraw_thb: 0,
          system: 0,
        }),
      );
      jest
        .spyOn(mocks.service, 'getConversionIdsWithdrawedByUserId')
        .mockResolvedValueOnce(['7'])
        .mockResolvedValue([]);
      mocks.conversionModel.find.mockReturnValue({
        lean: jest.fn().mockResolvedValue([
          {
            conversion_id: 7,
            currency: 'USD',
            offer_name: 'merchant',
            payout: 10,
          },
          {
            conversion_id: 9,
            currency: 'USD',
            offer_name: 'merchant',
            payout: 20,
          },
        ]),
      });
      mocks.withdrawModel.find.mockReturnValue({
        lean: jest.fn().mockResolvedValue([]),
      });
      jest
        .spyOn(mocks.service, 'convertCurrencyThb')
        .mockImplementation(async (_currency, amount) => ({
          amount: amount * 35,
          exchangeRate: 35,
        }));

      const result = await mocks.service.checkWithdraw2(VALID_USER_ID);

      expect(result.data.map((item) => item.conversion_id)).toEqual([9]);
      expect(result.netAmount).toBe('20.00');
    });
  });

  describe('adminAddRewardConversionForQuest', () => {
    function reconciledRankQuest(
      questId: Types.ObjectId,
      rewards: Array<{ rank: number; reward: number; currency?: string }>,
      overrides: Record<string, unknown> = {},
    ) {
      const quest = {
        _id: questId,
        status: 'close',
        reward_status: false,
        reward_model: 'legacy_v1',
        legacy_payout_reconciliation_status: 'ready',
        legacy_payout_reconciliation_version: 1,
        start_date: new Date('2026-06-01T00:00:00.000Z'),
        end_date: new Date('2026-06-30T00:00:00.000Z'),
        rewards,
        facebook_page: '',
        facebook_post: '',
        line: '',
        legacy_payout_config_checksum: '',
        ...overrides,
      };
      quest.legacy_payout_config_checksum =
        legacyQuestPayoutConfigChecksum(quest);
      return quest;
    }

    function setRankManifest(
      questId: Types.ObjectId,
      recipients: Array<{
        user_id: string;
        rank: number;
        amount: number;
        currency?: string;
        excluded?: boolean;
        exclusion_reason?: string;
      }>,
      questOverrides: Record<string, unknown> = {},
    ) {
      const entries = recipients.map((recipient) => ({
        ...recipient,
        currency: recipient.currency || 'THB',
        payout_key: legacyRankPayoutKey(
          questId,
          recipient.user_id,
          recipient.rank,
        ),
      }));
      const noRecipientReason =
        entries.length === 0
          ? 'Reviewed evidence found no rank recipients'
          : undefined;
      const quest = reconciledRankQuest(
        questId,
        entries.map((entry) => ({
          rank: entry.rank,
          reward: entry.amount,
          currency: entry.currency,
        })),
        questOverrides,
      );
      mocks.legacyManifestCollection.findOne.mockResolvedValue({
        manifest_key: legacyRewardManifestKey(questId, 'rank'),
        quest_id: questId.toString(),
        reward_type: 'rank',
        reconciliation_version: 1,
        status: 'ready',
        recipients: entries,
        quest_config_checksum: quest.legacy_payout_config_checksum,
        ...(noRecipientReason
          ? { no_recipient_reason: noRecipientReason }
          : {}),
        manifest_hash: legacyRewardManifestHash(
          questId,
          'rank',
          1,
          entries,
          noRecipientReason,
          quest.legacy_payout_config_checksum,
        ),
      });
    }

    /**
     * A sponsor quest is paid by exactly the same machinery as the monthly
     * campaign, from its own prize table and its own frozen winner list.
     *
     * It scores on task_v2 — that is the only model that can give a quest a
     * leaderboard of its own when two run over the same days — and it used to
     * be refused here twice over: once for its kind, once for its scoring.
     */
    it('adminAddRewardConversionForQuest > given a sponsor quest on the per-quest scoring > then its prize is paid the same way', async () => {
      const questId = new Types.ObjectId();
      const winnerId = new Types.ObjectId().toHexString();
      mocks.questModel.findOne.mockResolvedValue(
        reconciledRankQuest(questId, [{ rank: 1, reward: 5000 }], {
          quest_type: 'sponsor',
          reward_model: 'task_v2',
        }),
      );
      setRankManifest(questId, [{ user_id: winnerId, rank: 1, amount: 5000 }], {
        quest_type: 'sponsor',
        reward_model: 'task_v2',
      });
      mocks.conversionModel.updateOne.mockResolvedValue({ upsertedCount: 1 });

      await mocks.service.adminAddRewardConversionForQuest();

      // Paid under an identity that names the quest and the rank, so two
      // quests running over the same month cannot collide or double-pay.
      const payoutKeys = mocks.conversionModel.updateOne.mock.calls.map(
        (call: unknown[]) =>
          String((call[0] as Record<string, unknown>).quest_payout_key),
      );
      expect(payoutKeys).toContain(legacyRankPayoutKey(questId, winnerId, 1));
    });

    it('adminAddRewardConversionForQuest > given the payout record switch at 1 > then each prize is recorded by its payout key after its write (#3114 S2b)', async () => {
      const questId = new Types.ObjectId();
      const winnerId = new Types.ObjectId().toHexString();
      mocks.questModel.findOne.mockResolvedValue(
        reconciledRankQuest(questId, [{ rank: 1, reward: 5000 }]),
      );
      setRankManifest(questId, [{ user_id: winnerId, rank: 1, amount: 5000 }]);
      const rows: Array<Record<string, unknown>> = [];
      mocks.conversionModel.updateOne.mockImplementation(
        async (
          _filter: unknown,
          update: { $setOnInsert: Record<string, unknown> },
        ) => {
          rows.push({ _id: new Types.ObjectId(), ...update.$setOnInsert });
          return { upsertedCount: 1, matchedCount: 0 };
        },
      );
      const fake = fakePayoutRecordsDb({ conversions: rows });
      (mocks.connection as unknown as { db?: unknown }).db = fake.db;
      process.env.PAYOUT_RECORD_DUAL_WRITE_ENABLED = '1';
      try {
        await mocks.service.adminAddRewardConversionForQuest();
      } finally {
        delete process.env.PAYOUT_RECORD_DUAL_WRITE_ENABLED;
      }

      expect(fake.records).toEqual([
        expect.objectContaining({
          record_type: 'payout_point_cash',
          kind: 'quest_rank_prize',
          status: 'approved',
          origin_id: rows[0]._id,
          origin_key: legacyRankPayoutKey(questId, winnerId, 1),
        }),
      ]);
    });

    it('adminAddRewardConversionForQuest > given a payout record write that fails > then the prize is still paid and the quest completed (#3114 S2b)', async () => {
      const questId = new Types.ObjectId();
      const winnerId = new Types.ObjectId().toHexString();
      mocks.questModel.findOne.mockResolvedValue(
        reconciledRankQuest(questId, [{ rank: 1, reward: 5000 }]),
      );
      setRankManifest(questId, [{ user_id: winnerId, rank: 1, amount: 5000 }]);
      const rows: Array<Record<string, unknown>> = [];
      mocks.conversionModel.updateOne.mockImplementation(
        async (
          _filter: unknown,
          update: { $setOnInsert: Record<string, unknown> },
        ) => {
          rows.push({ _id: new Types.ObjectId(), ...update.$setOnInsert });
          return { upsertedCount: 1, matchedCount: 0 };
        },
      );
      const fake = fakePayoutRecordsDb({ conversions: rows, failWrites: true });
      (mocks.connection as unknown as { db?: unknown }).db = fake.db;
      process.env.PAYOUT_RECORD_DUAL_WRITE_ENABLED = '1';
      let paid: unknown;
      try {
        paid = await mocks.service.adminAddRewardConversionForQuest();
      } finally {
        delete process.env.PAYOUT_RECORD_DUAL_WRITE_ENABLED;
      }

      expect(paid).toBeTruthy();
      expect(rows).toHaveLength(1);
      expect(fake.records).toEqual([]);
      expect(mocks.legacyManifestCollection.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({ status: { $in: ['ready', 'completed'] } }),
        { $set: { status: 'completed', completed_at: expect.any(Date) } },
      );
    });

    it('adminAddRewardConversionForQuest > given quest-level rewards > then it uses them instead of the legacy global reward list', async () => {
      const questId = new Types.ObjectId();
      mocks.questModel.findOne.mockResolvedValue(
        reconciledRankQuest(questId, [
          { rank: 1, reward: 1200, currency: 'THB' },
          { rank: 2, reward: 800, currency: 'THB' },
        ]),
      );
      mocks.rewardListModel.findOne.mockResolvedValue({
        name: 'quest',
        data: [{ rank: 1, reward: 1, currency: 'THB' }],
      });
      setRankManifest(questId, [
        {
          user_id: new Types.ObjectId().toHexString(),
          rank: 1,
          amount: 1200,
        },
        {
          user_id: new Types.ObjectId().toHexString(),
          rank: 2,
          amount: 800,
        },
      ]);
      mocks.conversionModel.updateOne.mockResolvedValue({ upsertedCount: 1 });
      mocks.questModel.findOneAndUpdate.mockResolvedValue({});

      await mocks.service.adminAddRewardConversionForQuest();

      expect(mocks.rewardListModel.findOne).not.toHaveBeenCalled();
      expect(mocks.pointService.getQuestRankListOfPoint).not.toHaveBeenCalled();
      expect(mocks.conversionModel.updateOne).toHaveBeenCalledTimes(2);
      expect(mocks.conversionModel.updateOne).toHaveBeenNthCalledWith(
        1,
        {
          quest_payout_key: expect.stringMatching(
            /^legacy:quest:.+:rank:1:user:/,
          ),
        },
        {
          $setOnInsert: expect.objectContaining({
            payout: 1200,
            currency: 'THB',
            quest_payout_key: expect.stringMatching(
              /^legacy:quest:.+:rank:1:user:/,
            ),
            conversion_id: expect.any(Number),
          }),
        },
        { upsert: true },
      );
      expect(mocks.conversionModel.updateOne).toHaveBeenNthCalledWith(
        2,
        {
          quest_payout_key: expect.stringMatching(
            /^legacy:quest:.+:rank:2:user:/,
          ),
        },
        {
          $setOnInsert: expect.objectContaining({
            payout: 800,
            currency: 'THB',
            quest_payout_key: expect.stringMatching(
              /^legacy:quest:.+:rank:2:user:/,
            ),
          }),
        },
        { upsert: true },
      );
      expect(mocks.questModel.findOneAndUpdate).toHaveBeenCalledWith(
        {
          _id: questId,
          legacy_payout_reconciliation_status: 'ready',
          legacy_payout_reconciliation_version: 1,
          legacy_payout_config_checksum: reconciledRankQuest(questId, [
            { rank: 1, reward: 1200, currency: 'THB' },
            { rank: 2, reward: 800, currency: 'THB' },
          ]).legacy_payout_config_checksum,
          legacy_rank_payout_completed_at: { $exists: false },
        },
        {
          $set: {
            legacy_rank_payout_completed_at: expect.any(Date),
            reward_status: true,
          },
        },
        { returnDocument: 'after' },
      );
    });

    /**
     * Selection is about the STATE of a quest, never its kind or its scoring.
     *
     * This used to pin the query to GoGoQuest and to legacy_v1, which was the
     * right fence while prize machinery existed only for the monthly campaign.
     * The prize itself is a table of positions and amounts that every quest has
     * in the same shape, so it is now paid for any quest, on that quest's own
     * numbers (founder call 2026-09-02).
     *
     * What keeps it safe is unchanged and asserted here: the quest must be
     * closed, reconciled at the current version, and not already paid. The
     * caller then checks the config checksum and pays only from that quest's
     * frozen, human-attested winner list, with idempotency keys carrying the
     * quest id and rank.
     */
    /**
     * The prize is due N days after the quest's OWN end (founder call
     * 2026-09-02) -- the same N days the points need to finish arriving.
     *
     * Before this the delay could only withhold a payment past a fixed monthly
     * run; it could never bring one to the day the operator chose. A quest
     * whose day has not arrived must be left alone.
     */
    it('given a quest whose delay has not run out > then it is not paid yet', async () => {
      const questId = new Types.ObjectId();
      const notDueYet = reconciledRankQuest(
        questId,
        [{ rank: 1, reward: 100 }],
        {
          end_date: new Date(Date.now() - 24 * 60 * 60 * 1000),
          reward_distribution_mode: 'after_days',
          reward_distribution_delay_days: 30,
        },
      );
      mocks.questModel.find.mockResolvedValue([notDueYet]);

      await mocks.service.adminAddRewardConversionForQuest();

      expect(mocks.conversionModel.updateOne).not.toHaveBeenCalled();
    });

    it('given the delay has run out > then it pays, counted from the quest end', async () => {
      const questId = new Types.ObjectId();
      const winnerId = new Types.ObjectId().toHexString();
      const due = reconciledRankQuest(questId, [{ rank: 1, reward: 100 }], {
        end_date: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000),
        reward_distribution_mode: 'after_days',
        reward_distribution_delay_days: 7,
      });
      mocks.questModel.find.mockResolvedValue([due]);
      setRankManifest(questId, [{ user_id: winnerId, rank: 1, amount: 100 }], {
        end_date: due.end_date,
        reward_distribution_mode: 'after_days',
        reward_distribution_delay_days: 7,
      });
      mocks.conversionModel.updateOne.mockResolvedValue({ upsertedCount: 1 });

      await mocks.service.adminAddRewardConversionForQuest();

      const payoutKeys = mocks.conversionModel.updateOne.mock.calls.map(
        (call: unknown[]) =>
          String((call[0] as Record<string, unknown>).quest_payout_key),
      );
      expect(payoutKeys).toContain(legacyRankPayoutKey(questId, winnerId, 1));
    });

    it('given a quest paid by hand > then the schedule never picks it up', async () => {
      const questId = new Types.ObjectId();
      mocks.questModel.find.mockResolvedValue([
        reconciledRankQuest(questId, [{ rank: 1, reward: 100 }], {
          end_date: new Date(Date.now() - 400 * 24 * 60 * 60 * 1000),
          reward_distribution_mode: 'manual',
        }),
      ]);

      await mocks.service.adminAddRewardConversionForQuest();

      expect(mocks.conversionModel.updateOne).not.toHaveBeenCalled();
    });

    it('selects on quest state alone, so any quest pays by the same rules', async () => {
      mocks.questModel.findOne.mockResolvedValue(null);

      await mocks.service.adminAddRewardConversionForQuest();

      const query = mocks.questModel.find.mock.calls[0][0];
      expect(query).toMatchObject({
        status: 'close',
        legacy_payout_reconciliation_status: 'ready',
        legacy_payout_reconciliation_version: 1,
        legacy_rank_payout_completed_at: { $exists: false },
      });
      // No kind and no scoring model in the selection — a sponsor quest and the
      // monthly campaign reach the payout by exactly the same door.
      expect(JSON.stringify(query)).not.toContain('quest_type');
      expect(JSON.stringify(query)).not.toContain('reward_model');
    });

    it('completes an explicitly reviewed empty rank manifest without inventing an unpaid recipient', async () => {
      const questId = new Types.ObjectId();
      mocks.questModel.findOne.mockResolvedValue(
        reconciledRankQuest(questId, []),
      );
      setRankManifest(questId, []);
      mocks.questModel.findOneAndUpdate.mockResolvedValue({});

      // Truthy because this run DID handle a quest -- the daily schedule uses
      // that to decide whether to look for another due one. Nothing was minted,
      // which is the point of the assertion below.
      await expect(
        mocks.service.adminAddRewardConversionForQuest(),
      ).resolves.toBeTruthy();

      expect(mocks.conversionModel.updateOne).not.toHaveBeenCalled();
      expect(mocks.legacyManifestCollection.updateOne).toHaveBeenCalledTimes(1);
      expect(mocks.questModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
    });

    it('retries the same recipients after a crash without marking the round complete early', async () => {
      const questId = new Types.ObjectId();
      const userA = new Types.ObjectId().toHexString();
      const userB = new Types.ObjectId().toHexString();
      mocks.questModel.findOne.mockResolvedValue(
        reconciledRankQuest(questId, [
          { rank: 1, reward: 1200, currency: 'THB' },
          { rank: 2, reward: 800, currency: 'THB' },
        ]),
      );
      setRankManifest(questId, [
        { user_id: userA, rank: 1, amount: 1200 },
        { user_id: userB, rank: 2, amount: 800 },
      ]);
      mocks.conversionModel.updateOne
        .mockResolvedValueOnce({ upsertedCount: 1 })
        .mockRejectedValueOnce(new Error('crash after recipient one'))
        .mockResolvedValue({ matchedCount: 1 });
      mocks.conversionModel.findOne.mockImplementation(
        ({ quest_payout_key }: { quest_payout_key: string }) => {
          const rank = quest_payout_key.includes(':rank:1:') ? 1 : 2;
          const userId = rank === 1 ? userA : userB;
          return {
            lean: jest.fn().mockResolvedValue({
              quest_payout_key,
              user_id: new Types.ObjectId(userId),
              aff_sub1: `user_id:${userId}`,
              offer_name: 'reward_conversion_quest',
              adv_sub3: questId.toString(),
              adv_sub5: String(rank),
              payout: rank === 1 ? 1200 : 800,
              currency: 'THB',
              source: 'involve',
              provider_account: 'legacy-quest',
              provider_conversion_id: quest_payout_key,
              quest_synthetic_reward: true,
            }),
          };
        },
      );
      mocks.questModel.findOneAndUpdate.mockResolvedValue({});

      await expect(
        mocks.service.adminAddRewardConversionForQuest(),
      ).rejects.toThrow('crash after recipient one');
      expect(mocks.questModel.findOneAndUpdate).not.toHaveBeenCalled();
      await expect(
        mocks.service.adminAddRewardConversionForQuest(),
      ).resolves.toBeDefined();

      const firstAttemptKeys = mocks.conversionModel.updateOne.mock.calls
        .slice(0, 2)
        .map((call) => call[0].quest_payout_key);
      const retryKeys = mocks.conversionModel.updateOne.mock.calls
        .slice(2)
        .map((call) => call[0].quest_payout_key);
      expect(retryKeys).toEqual(firstAttemptKeys);
      expect(mocks.questModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
    });

    it('fails closed when an existing payout key names a different effect', async () => {
      const questId = new Types.ObjectId();
      const userId = new Types.ObjectId().toHexString();
      mocks.questModel.findOne.mockResolvedValue(
        reconciledRankQuest(questId, [
          { rank: 1, reward: 1200, currency: 'THB' },
        ]),
      );
      setRankManifest(questId, [{ user_id: userId, rank: 1, amount: 1200 }]);
      mocks.conversionModel.updateOne.mockResolvedValue({ matchedCount: 1 });
      mocks.conversionModel.findOne.mockReturnValue({
        lean: jest.fn().mockResolvedValue({
          user_id: new Types.ObjectId(userId),
          aff_sub1: `user_id:${userId}`,
          offer_name: 'reward_conversion_quest',
          adv_sub3: questId.toString(),
          adv_sub5: '1',
          payout: 999,
          currency: 'THB',
          source: 'involve',
          provider_account: 'legacy-quest',
          provider_conversion_id: legacyRankPayoutKey(questId, userId, 1),
          quest_synthetic_reward: true,
        }),
      });

      await expect(
        mocks.service.adminAddRewardConversionForQuest(),
      ).rejects.toMatchObject({ status: 409 });
      expect(mocks.legacyManifestCollection.updateOne).not.toHaveBeenCalled();
      expect(mocks.questModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('does not mark the quest paid when the manifest completion hash fence is lost', async () => {
      const questId = new Types.ObjectId();
      const userId = new Types.ObjectId().toHexString();
      mocks.questModel.findOne.mockResolvedValue(
        reconciledRankQuest(questId, [
          { rank: 1, reward: 1200, currency: 'THB' },
        ]),
      );
      setRankManifest(questId, [{ user_id: userId, rank: 1, amount: 1200 }]);
      mocks.conversionModel.updateOne.mockResolvedValue({ upsertedCount: 1 });
      mocks.legacyManifestCollection.updateOne.mockResolvedValue({
        matchedCount: 0,
      });

      await expect(
        mocks.service.adminAddRewardConversionForQuest(),
      ).rejects.toMatchObject({ status: 409 });
      expect(mocks.questModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('fails closed before any rank payout when the immutable manifest was tampered with', async () => {
      const questId = new Types.ObjectId();
      const userId = new Types.ObjectId().toHexString();
      const quest = reconciledRankQuest(questId, [
        { rank: 1, reward: 1200, currency: 'THB' },
      ]);
      mocks.questModel.findOne.mockResolvedValue(quest);
      const originalRecipients = [
        {
          user_id: userId,
          rank: 1,
          amount: 1200,
          currency: 'THB',
          payout_key: legacyRankPayoutKey(questId, userId, 1),
        },
      ];
      mocks.legacyManifestCollection.findOne.mockResolvedValue({
        manifest_key: legacyRewardManifestKey(questId, 'rank'),
        quest_id: questId.toString(),
        reward_type: 'rank',
        reconciliation_version: 1,
        status: 'ready',
        recipients: [{ ...originalRecipients[0], amount: 120_000 }],
        quest_config_checksum: quest.legacy_payout_config_checksum,
        manifest_hash: legacyRewardManifestHash(
          questId,
          'rank',
          1,
          originalRecipients,
          undefined,
          quest.legacy_payout_config_checksum,
        ),
      });

      await expect(
        mocks.service.adminAddRewardConversionForQuest(),
      ).rejects.toThrow(/manifest hash mismatch/i);
      expect(mocks.conversionModel.updateOne).not.toHaveBeenCalled();
      expect(mocks.legacyManifestCollection.updateOne).not.toHaveBeenCalled();
      expect(mocks.questModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('ignores a changed retry-time leaderboard and pays only the reconciliation manifest', async () => {
      const questId = new Types.ObjectId();
      const frozenUser = new Types.ObjectId().toHexString();
      mocks.questModel.findOne.mockResolvedValue(
        reconciledRankQuest(questId, [
          { rank: 1, reward: 1200, currency: 'THB' },
        ]),
      );
      setRankManifest(questId, [
        { user_id: frozenUser, rank: 1, amount: 1200 },
      ]);
      mocks.pointService.getQuestRankListOfPoint.mockResolvedValue([
        { user_id: new Types.ObjectId().toHexString(), point: 9999 },
      ]);
      mocks.conversionModel.updateOne.mockResolvedValue({ upsertedCount: 1 });
      mocks.questModel.findOneAndUpdate.mockResolvedValue({});

      await mocks.service.adminAddRewardConversionForQuest();

      expect(mocks.pointService.getQuestRankListOfPoint).not.toHaveBeenCalled();
      expect(mocks.conversionModel.updateOne).toHaveBeenCalledWith(
        {
          quest_payout_key: legacyRankPayoutKey(questId, frozenUser, 1),
        },
        expect.any(Object),
        { upsert: true },
      );
    });
  });

  // #1222 — Support triages bank details from SAVED payout methods
  // (withdrawMethodModel), not from past withdraw REQUESTS (withdrawList). A
  // member who saved a method but never completed a withdrawal has an empty
  // withdrawList yet still has real methods here. Omitting this field (or
  // swapping the sources) makes admin show "No bank accounts" and blocks
  // payout verification.
  describe('listCheckWithdrawNew saved payout methods (#1222)', () => {
    it('listCheckWithdrawNew > given saved methods and empty withdraw history > then returns withdrawMethods sorted defaults-first', async () => {
      const userId = new Types.ObjectId(VALID_USER_ID);
      const savedMethods = [
        {
          _id: new Types.ObjectId(),
          user_id: userId,
          account_no: '1234567890',
          account_name: 'Alice Smith',
          bank_name: 'Kasikorn Bank',
          bank_code: '004',
          is_default: true,
          method: 'bank_transfer',
        },
        {
          _id: new Types.ObjectId(),
          user_id: userId,
          account_no: '9876543210',
          account_name: 'Alice Smith',
          bank_name: 'Bangkok Bank',
          bank_code: '002',
          is_default: false,
          method: 'bank_transfer',
        },
      ];
      const sort = jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue(savedMethods),
      });
      mocks.withdrawMethodModel.find.mockReturnValue({ sort });
      mocks.userModel.findOne.mockResolvedValue({
        _id: userId,
        email: 'member@gogocash.co',
      });
      mocks.feeRateModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue({ max_cap: 5, system: 30 }),
      });
      mocks.conversionModel.aggregate.mockReturnValue({
        exec: jest.fn().mockResolvedValue([]),
      });
      mocks.userMyCashbackModel.findById.mockReturnValue({
        lean: jest.fn().mockResolvedValue(null),
      });
      // Empty withdraw REQUEST history — the pre-fix failure mode for admin.
      mocks.withdrawModel.find.mockReturnValue({
        sort: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue([]),
        }),
      });

      const result = await mocks.service.listCheckWithdrawNew(VALID_USER_ID);

      expect(result.withdrawList).toEqual([]);
      expect(result.withdrawMethods).toEqual(savedMethods);
      expect(mocks.withdrawMethodModel.find).toHaveBeenCalledWith({
        user_id: userId,
      });
      expect(sort).toHaveBeenCalledWith({ is_default: -1, createdAt: -1 });
    });
  });

  // #3113: a returned transfer is back in Available. The wallet's "Already
  // withdrawn" and "pending withdrawal" tiles must treat it like a rejection:
  // in neither total.
  describe('listCheckWithdrawNew returned transfers (#3113)', () => {
    // The summary converts each currency to USD; keep that offline with a
    // fixed rate so a live FX provider outage cannot fail this test.
    beforeEach(() => {
      resetFxRatesCacheForTests();
      jest.spyOn(global, 'fetch' as never).mockResolvedValue({
        ok: true,
        json: async () => ({ rates: { USD: 0.0274, THB: 36.5 } }),
      } as never);
    });

    it('listCheckWithdrawNew > given a returned THB transfer > then it is in neither the withdrawn nor the pending total', async () => {
      const userId = new Types.ObjectId(VALID_USER_ID);
      mocks.userModel.findOne.mockResolvedValue({
        _id: userId,
        email: 'member@gogocash.co',
      });
      mocks.feeRateModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue({ max_cap: 5, system: 30 }),
      });
      mocks.conversionModel.aggregate.mockReturnValue({
        exec: jest.fn().mockResolvedValue([]),
      });
      mocks.userMyCashbackModel.findById.mockReturnValue({
        lean: jest.fn().mockResolvedValue(null),
      });
      const row = (status: string, amount: number) => ({
        _id: new Types.ObjectId(),
        status,
        currency: 'THB',
        amount_net: amount,
        amount_total: amount,
        method: 'bank_transfer',
      });
      mocks.withdrawModel.find.mockReturnValue({
        sort: jest.fn().mockReturnValue({
          lean: jest
            .fn()
            .mockResolvedValue([
              row('approved', 100),
              row('pending', 50),
              row('returned', 80),
              row('rejected', 30),
            ]),
        }),
      });

      const result = await mocks.service.listCheckWithdrawNew(VALID_USER_ID);

      expect(result.withdrawSumThbApproved).toEqual({
        netAmount: 100,
        count: 1,
      });
      expect(result.withdrawSumThbPending).toEqual({
        netAmount: 50,
        count: 1,
      });
    });
  });

  describe('listCheckWithdrawNew MyCashback-only admin subject', () => {
    it('listCheckWithdrawNew > given a MyCashback id with no linked User > then returns an empty shell (not 401)', async () => {
      const mcbId = new Types.ObjectId().toString();
      mocks.userModel.findOne
        .mockResolvedValueOnce(null)
        .mockReturnValueOnce(queryResult(null));
      mocks.userMyCashbackModel.findById.mockReturnValue({
        lean: jest.fn().mockResolvedValue({
          _id: new Types.ObjectId(mcbId),
          email: 'mcb@example.com',
          phoneNumber: '0811111111',
          firstName: 'A',
          lastName: 'B',
        }),
      });
      mocks.feeRateModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue({ max_cap: 5, system: 30 }),
      });

      const result = await mocks.service.listCheckWithdrawNew(mcbId);

      expect(result).toMatchObject({
        myCashbackOnly: true,
        withdrawList: [],
        withdrawMethods: [],
        allConversions: [],
        user: {
          email: 'mcb@example.com',
          mobile: '0811111111',
        },
      });
    });

    // #810 — the admin ledger page is keyed on the MyCashback account id, so the
    // user it renders (identity, conversions, withdrawal history) is whoever this
    // resolves. It used to resolve by matching the account's `email` and
    // `phoneNumber` (both Thai formats) against `users`, first hit wins. Thai
    // mobiles are recycled, so an account belonging to one customer rendered a
    // DIFFERENT customer's ledger — the figure an operator then acts on, and a
    // disclosure of that customer's data to an admin who never asked about them.
    it('listCheckWithdrawNew > given a MyCashback account whose recycled phone matches another user > then that user is not resolved', async () => {
      const mcbId = new Types.ObjectId().toString();
      const stranger = {
        _id: new Types.ObjectId(),
        email: 'mcb@example.com',
        mobile: '+66811111111',
      };
      mocks.userModel.findOne.mockImplementation(
        (query: Record<string, unknown>) => {
          // Nobody holds a link to this account.
          if ('mycashback_linked_ids' in query) return queryResult(null);
          // No app User carries a UserMyCashback `_id`.
          if ('_id' in query) return Promise.resolve(null);
          // Any other predicate is a contact-detail match. Answering with a user
          // means a reinstated heuristic resolves the WRONG person and renders
          // their ledger, which the assertions below catch.
          return queryResult(stranger);
        },
      );
      mocks.userMyCashbackModel.findById.mockReturnValue({
        lean: jest.fn().mockResolvedValue({
          _id: new Types.ObjectId(mcbId),
          email: 'mcb@example.com',
          phoneNumber: '0811111111',
        }),
      });
      mocks.feeRateModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue({ max_cap: 5, system: 30 }),
      });

      const result = await mocks.service.listCheckWithdrawNew(mcbId);

      // The unclaimed shell, with the account's own contact details and an empty
      // ledger — never the stranger's.
      expect(result).toMatchObject({
        myCashbackOnly: true,
        withdrawList: [],
        allConversions: [],
        user: { email: 'mcb@example.com', mobile: '0811111111' },
      });
      expect(mocks.userModel.findOne).toHaveBeenCalledWith({
        mycashback_linked_ids: new Types.ObjectId(mcbId),
      });
      const contactQueries = mocks.userModel.findOne.mock.calls
        .map(([query]: [unknown]) => JSON.stringify(query))
        .filter(
          (query: string) =>
            query.includes('mobile') ||
            query.includes('email') ||
            query.includes('$or'),
        );
      expect(contactQueries).toEqual([]);
      // The stranger's ledger must not have been queried at all.
      expect(mocks.withdrawModel.find).not.toHaveBeenCalled();
      expect(mocks.conversionModel.aggregate).not.toHaveBeenCalled();
    });

    it('listCheckWithdrawNew > given an unknown id > then throws NotFoundException (not 401)', async () => {
      mocks.userModel.findOne.mockResolvedValue(null);
      mocks.userMyCashbackModel.findById.mockReturnValue({
        lean: jest.fn().mockResolvedValue(null),
      });

      await expect(
        mocks.service.listCheckWithdrawNew(VALID_USER_ID),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  // ---------------------------------------------------------------------------
  // listCheckWithdrawNew — source-scoped offer join (H1).
  //
  // offer_id is only unique WITHIN a source (Involve vs Optimise/Accesstrade can
  // share a numeric offer_id). The old join was a naive localField/foreignField
  // on offer_id + $unwind: with two offers sharing an id, $unwind fans the
  // conversion into multiple rows and the displayed cashback DOUBLES. The fix
  // mirrors getConversationAllPage: a source-constrained sub-pipeline that pins
  // offer.source to the conversion's source ($ifNull -> 'involve' for legacy
  // rows) and offer.offer_id, taking a single match.
  // ---------------------------------------------------------------------------
  describe('listCheckWithdrawNew source-scoped offer join (H1)', () => {
    function primeListCheckWithdrawNew(mocks: Mocks) {
      mocks.userModel.findOne.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
        email: 'u@example.com',
        mobile: '0800000000',
      });
      mocks.feeRateModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue({ max_cap: 5, system: 30 }),
      });
      mocks.withdrawModel.find.mockReturnValue({
        sort: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue([]),
        }),
      });
      mocks.conversionModel.aggregate.mockReturnValue({
        exec: jest.fn().mockResolvedValue([]),
      });
    }

    function captureOfferLookup(mocks: Mocks) {
      const pipeline = mocks.conversionModel.aggregate.mock
        .calls[0][0] as Array<Record<string, any>>;
      const lookupStage = pipeline.find(
        (stage) => stage.$lookup && stage.$lookup.from === 'offers',
      );
      return lookupStage?.$lookup as Record<string, any> | undefined;
    }

    it('listCheckWithdrawNew > given the offers join > then it is a source-constrained sub-pipeline, not a naive localField/foreignField join', async () => {
      primeListCheckWithdrawNew(mocks);

      await mocks.service.listCheckWithdrawNew(VALID_USER_ID);

      const lookup = captureOfferLookup(mocks);
      expect(lookup).toBeDefined();
      // Naive join fields are what caused the double-count — they must be gone.
      expect(lookup?.localField).toBeUndefined();
      expect(lookup?.foreignField).toBeUndefined();
      // Source of truth is the conversion's source, defaulting to 'involve'.
      expect(lookup?.let).toMatchObject({
        oid: { $ifNull: ['$catalog_offer_id', '$offer_id'] },
        src: {
          $ifNull: [
            '$catalog_offer_source',
            { $ifNull: ['$source', 'involve'] },
          ],
        },
      });
    });

    it('listCheckWithdrawNew > given the offers join sub-pipeline > then it matches offer.source to $$src and offer.offer_id to $$oid and limits to 1', async () => {
      primeListCheckWithdrawNew(mocks);

      await mocks.service.listCheckWithdrawNew(VALID_USER_ID);

      const lookup = captureOfferLookup(mocks);
      const subPipeline = lookup?.pipeline as Array<Record<string, any>>;
      expect(Array.isArray(subPipeline)).toBe(true);
      const andClauses =
        subPipeline.find((s) => s.$match)?.$match.$expr.$and ?? [];
      expect(andClauses).toEqual(
        expect.arrayContaining([
          { $eq: [{ $ifNull: ['$source', 'involve'] }, '$$src'] },
          { $eq: ['$offer_id', '$$oid'] },
        ]),
      );
      expect(subPipeline).toEqual(expect.arrayContaining([{ $limit: 1 }]));
    });

    it('listCheckWithdrawNew > given the offers join > then it keeps $unwind with preserveNullAndEmptyArrays (missing-offer rows survive)', async () => {
      primeListCheckWithdrawNew(mocks);

      await mocks.service.listCheckWithdrawNew(VALID_USER_ID);

      const pipeline = mocks.conversionModel.aggregate.mock
        .calls[0][0] as Array<Record<string, any>>;
      const unwind = pipeline.find((s) => s.$unwind);
      expect(unwind?.$unwind).toEqual({
        path: '$offer',
        preserveNullAndEmptyArrays: true,
      });
    });

    it('listCheckWithdrawNew > given $project > then it exposes admin offer_name_display for wallet brand label', async () => {
      primeListCheckWithdrawNew(mocks);

      await mocks.service.listCheckWithdrawNew(VALID_USER_ID);

      const pipeline = mocks.conversionModel.aggregate.mock
        .calls[0][0] as Array<Record<string, any>>;
      const project = pipeline.find((s) => s.$project)?.$project as
        Record<string, unknown> | undefined;
      expect(project).toBeDefined();
      expect(project?.offer_name_display).toEqual({
        $ifNull: [
          '$offer.offer_name_display',
          { $ifNull: ['$offer.offer_name', null] },
        ],
      });
      // Involve network name stays available as fallback for unjoined rows.
      expect(project?.offer_name).toBe(1);
    });

    /*
     * #2848: the wallet's payoutNew is the rule the admin list and the customer
     * purchase list now share. This pins the exact stages the wallet sends —
     * key order included, via JSON — so moving them into one shared builder
     * cannot change what a member is shown or can withdraw by a single byte.
     */
    it('listCheckWithdrawNew > given the cap and payoutNew stages > then they are byte-for-byte the pinned wallet rule', async () => {
      primeListCheckWithdrawNew(mocks);

      await mocks.service.listCheckWithdrawNew(VALID_USER_ID);

      const pipeline = mocks.conversionModel.aggregate.mock
        .calls[0][0] as Array<Record<string, any>>;
      const capIndex = pipeline.findIndex(
        (s) => s.$addFields && 'max_cap' in s.$addFields,
      );
      const cutoff = new Date(
        process.env.MAX_CAP_ENFORCE_FROM?.trim() || '2026-07-26T16:02:40.000Z',
      );
      const pinned = [
        {
          $addFields: {
            max_cap: {
              $cond: [
                {
                  $or: [
                    { $eq: ['$catalog_offer_source', 'manual'] },
                    { $eq: ['$attribution_source', 'shop_detail_manual'] },
                  ],
                },
                // #2837 / D1: a snapshot of 0 or below is Off (the global limit).
                {
                  $cond: [
                    { $isNumber: '$catalog_max_cap' },
                    {
                      $cond: [
                        { $gt: ['$catalog_max_cap', 0] },
                        '$catalog_max_cap',
                        5,
                      ],
                    },
                    null,
                  ],
                },
                // #2837 / D1: a numeric shop cap at or below 0 is Off (offCap 5).
                {
                  $cond: [
                    { $isNumber: '$offer.max_cap' },
                    {
                      $cond: [
                        { $gt: ['$offer.max_cap', 0] },
                        '$offer.max_cap',
                        5,
                      ],
                    },
                    5,
                  ],
                },
              ],
            },
            catalog_policy_resolved: {
              $cond: [
                {
                  $or: [
                    { $eq: ['$catalog_offer_source', 'manual'] },
                    { $eq: ['$attribution_source', 'shop_detail_manual'] },
                  ],
                },
                {
                  $and: [
                    { $isNumber: '$catalog_max_cap' },
                    { $gte: ['$catalog_max_cap', 0] },
                    { $gt: ['$catalog_policy_version', 0] },
                    {
                      $eq: [
                        '$catalog_currency',
                        {
                          $toUpper: {
                            $ifNull: [
                              '$original_currency',
                              { $ifNull: ['$currency', 'THB'] },
                            ],
                          },
                        },
                      ],
                    },
                  ],
                },
                true,
              ],
            },
          },
        },
        {
          $addFields: {
            payoutNew: {
              $cond: [
                {
                  $or: [
                    {
                      $in: [
                        '$offer_name',
                        [
                          'reward_conversion_quest',
                          'referral_bonus_conversion',
                        ],
                      ],
                    },
                    { $eq: ['$quest_synthetic_reward', true] },
                  ],
                },
                '$payout',
                {
                  // #3106: a purchase with saved brand terms pays on them,
                  // cut to 2 decimals; every other purchase keeps the rule
                  // below, unchanged and uncut.
                  $cond: [
                    { $isNumber: '$terms_fee_percent' },
                    {
                      $divide: [
                        {
                          $trunc: {
                            $round: [
                              {
                                $multiply: [
                                  {
                                    $let: {
                                      vars: {
                                        payoutAfterFee: {
                                          $subtract: [
                                            '$payout',
                                            {
                                              $divide: [
                                                {
                                                  $multiply: [
                                                    '$payout',
                                                    '$terms_fee_percent',
                                                  ],
                                                },
                                                100,
                                              ],
                                            },
                                          ],
                                        },
                                      },
                                      in: {
                                        $cond: [
                                          { $isNumber: '$terms_max_cap' },
                                          {
                                            // #2837 / D1: a saved cap above 0 caps; 0 or below is Off.
                                            $let: {
                                              vars: {
                                                cap: {
                                                  $cond: [
                                                    {
                                                      $gt: [
                                                        '$terms_max_cap',
                                                        0,
                                                      ],
                                                    },
                                                    '$terms_max_cap',
                                                    5,
                                                  ],
                                                },
                                              },
                                              in: {
                                                $cond: [
                                                  {
                                                    $gt: [
                                                      '$$payoutAfterFee',
                                                      '$$cap',
                                                    ],
                                                  },
                                                  '$$cap',
                                                  '$$payoutAfterFee',
                                                ],
                                              },
                                            },
                                          },
                                          '$$payoutAfterFee',
                                        ],
                                      },
                                    },
                                  },
                                  100,
                                ],
                              },
                              6,
                            ],
                          },
                        },
                        100,
                      ],
                    },
                    {
                      $let: {
                        vars: {
                          payoutAfterFee: {
                            $subtract: [
                              '$payout',
                              {
                                $divide: [{ $multiply: ['$payout', 30] }, 100],
                              },
                            ],
                          },
                          // SEC-9: purchase time, else first stored, else now.
                          conversionAt: {
                            $ifNull: [
                              {
                                $convert: {
                                  input: '$datetime_conversion',
                                  to: 'date',
                                  onError: null,
                                  onNull: null,
                                },
                              },
                              {
                                $ifNull: [
                                  {
                                    $convert: {
                                      input: '$createdAt',
                                      to: 'date',
                                      onError: null,
                                      onNull: null,
                                    },
                                  },
                                  '$$NOW',
                                ],
                              },
                            ],
                          },
                        },
                        in: {
                          $cond: [
                            { $lt: ['$$conversionAt', cutoff] },
                            '$$payoutAfterFee',
                            {
                              $cond: [
                                { $gt: ['$$payoutAfterFee', '$max_cap'] },
                                '$max_cap',
                                '$$payoutAfterFee',
                              ],
                            },
                          ],
                        },
                      },
                    },
                  ],
                },
              ],
            },
          },
        },
      ];

      const actual = pipeline.slice(capIndex, capIndex + 2);
      expect(actual).toStrictEqual(pinned);
      expect(JSON.stringify(actual)).toBe(JSON.stringify(pinned));
    });

    // #2848: the amounts behind the pinned rule. The admin conversion list and
    // the customer purchase list assert the same table in their own specs.
    it('listCheckWithdrawNew > given the shared parity conversions > then it pays each the table amount', async () => {
      primeListCheckWithdrawNew(mocks);
      mocks.feeRateModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue({ ...PAYOUT_PARITY_FEE }),
      });

      await mocks.service.listCheckWithdrawNew(VALID_USER_ID);

      const pipeline = mocks.conversionModel.aggregate.mock.calls[0][0];
      expect(
        PAYOUT_PARITY_CASES.map(({ name, conversion }) => [
          name,
          payoutNewOf(pipeline, conversion),
        ]),
      ).toEqual(PAYOUT_PARITY_CASES.map(({ name, wallet }) => [name, wallet]));
    });

    it('listCheckWithdrawNew > given $project > then it exposes original_conversion_status and never flag_reason', async () => {
      primeListCheckWithdrawNew(mocks);

      await mocks.service.listCheckWithdrawNew(VALID_USER_ID);

      const pipeline = mocks.conversionModel.aggregate.mock
        .calls[0][0] as Array<Record<string, any>>;
      const project = pipeline.find((s) => s.$project)?.$project as
        Record<string, unknown> | undefined;
      expect(project?.original_conversion_status).toBe(
        '$raw.original_conversion_status',
      );
      expect(project?.flag_reason).toBeUndefined();
      expect(project?.raw).toBeUndefined();
    });
  });

  // ---------------------------------------------------------------------------
  // getBankList — deterministic static reference.
  // ---------------------------------------------------------------------------
  describe('getBankList', () => {
    it('getBankList > when called > then returns the Thai bank reference list', () => {
      expect(mocks.service.getBankList()).toBe(thaiBanks);
    });
  });
});

// -----------------------------------------------------------------------------
// Email notifications on the withdrawal lifecycle.
//
// The withdrawal state machine is the money path: notification dispatch is a
// side channel that must fire on the successful transition and must never be
// able to change the transition's outcome.
// -----------------------------------------------------------------------------
describe('WithdrawService notification dispatch', () => {
  let mocks: Mocks;
  const paidDto = manualPaidDto();
  // The main suite installs these in its own beforeAll and restores them in
  // afterAll, so by the time this sibling suite runs, chain 137 is unconfigured
  // again. The rejection case below drives create() through resolveWithdrawChainConfig,
  // so it needs the chain env too or it 400s on "Unsupported withdrawal chain".
  const chainEnv = {
    CHAIN_ID_WITHDRAW_POLYGON: '137',
    CONTRACT_WITHDRAW_ADDRESS_POLYGON: `0x${'1'.repeat(40)}`,
    PRIVATE_KEY_WITHDRAW: `0x${'2'.repeat(64)}`,
    RPC_URL_POLYGON: 'https://polygon.invalid',
    MINIPAY_ENABLED: 'true',
  };
  const originalChainEnv = Object.fromEntries(
    Object.keys(chainEnv).map((key) => [key, process.env[key]]),
  );

  beforeAll(() => {
    Object.assign(process.env, chainEnv);
  });

  afterAll(() => {
    for (const [key, value] of Object.entries(originalChainEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  beforeEach(async () => {
    mocks = await buildService();
    mocks.withdrawModel.findOne.mockReturnValue(queryResult(null));
    mocks.userModel.findOneAndUpdate.mockResolvedValue({
      _id: new Types.ObjectId(VALID_USER_ID),
    });
    // Same stub as the main suite: expired-signature reconciliation has its own
    // tests and otherwise needs chain-read fixtures these cases do not care about.
    jest
      .spyOn(mocks.service, 'reconcileExpiredSignatureReservations')
      .mockResolvedValue(undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('createManualWithdrawRequest > given a persisted request > then dispatches withdrawal.requested keyed on the new record', async () => {
    mocks.userModel.findOne.mockResolvedValue({
      _id: new Types.ObjectId(VALID_USER_ID),
      email: 'member@gogocash.co',
      username: 'alice',
    });
    jest
      .spyOn(mocks.service, 'checkWithdraw')
      .mockResolvedValue({ netAmount: 100 } as never);
    mocks.withdrawModel.create.mockResolvedValue([
      {
        _id: VALID_WITHDRAW_ID,
        amount_net: 50,
        currency: 'USDT',
        method: 'minipay_manual',
      },
    ]);

    await mocks.service.createManualWithdrawRequest(
      { address: VALID_ADDRESS, amount: 50, currency: 'USDT' } as never,
      VALID_USER_ID,
      'manual-idem-notification',
    );

    expect(mocks.notifications.dispatch).toHaveBeenCalledWith({
      userId: VALID_USER_ID,
      event: 'withdrawal.requested',
      occurrenceId: VALID_WITHDRAW_ID,
      vars: {
        amount: '50.00',
        currency: 'USDT',
        method: 'minipay_manual',
        reference: VALID_WITHDRAW_ID,
      },
    });
  });

  /**
   * Ops alerts to the internal mailbox. These are R0 additions on a money path,
   * so the assertions cover both halves: the alert fires exactly once per real
   * request, and a broken mail transport cannot fail the withdrawal.
   */
  describe('ops alert on new withdrawal requests', () => {
    it('createManualWithdrawRequest > given a persisted request > then alerts ops with a masked member ref', async () => {
      mocks.userModel.findOne.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
        email: 'member@gogocash.co',
        username: 'alice',
      });
      jest
        .spyOn(mocks.service, 'checkWithdraw')
        .mockResolvedValue({ netAmount: 100 } as never);
      mocks.withdrawModel.create.mockResolvedValue([
        {
          _id: VALID_WITHDRAW_ID,
          amount_net: 50,
          currency: 'USDT',
          method: 'minipay_manual',
        },
      ]);

      await mocks.service.createManualWithdrawRequest(
        { address: VALID_ADDRESS, amount: 50, currency: 'USDT' } as never,
        VALID_USER_ID,
        'ops-alert-idem-1',
      );

      expect(mocks.opsAlerts.dispatch).toHaveBeenCalledTimes(1);
      const alert = mocks.opsAlerts.dispatch.mock.calls[0][0];
      expect(alert.event).toBe('ops.withdrawal.requested');
      // The withdrawal id is the occurrence identity, so a retry cannot re-alert.
      expect(alert.occurrenceId).toBe(VALID_WITHDRAW_ID);
      expect(alert.vars).toMatchObject({
        amount: '50.00',
        currency: 'USDT',
        method: 'minipay_manual',
        userRef: VALID_USER_ID.slice(-6),
      });
      // PDPA: an ops distribution mailbox must never receive member contact data.
      const serialised = JSON.stringify(alert);
      expect(serialised).not.toContain('member@gogocash.co');
      expect(serialised).not.toContain('alice');
      expect(serialised).not.toContain(VALID_ADDRESS);
      // The full user id is not a contact detail, but it is not needed either.
      expect(serialised).not.toContain(VALID_USER_ID);
    });

    it('createBankTransfer > given a persisted request > then alerts ops once', async () => {
      const userId = new Types.ObjectId(VALID_USER_ID);
      mocks.userModel.findOne.mockResolvedValue({
        _id: userId,
        username: 'alice',
      });
      mocks.feeRateModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue({
          minimum_withdraw_thb: 100,
          minimum_withdraw_usd: 5,
          fee_withdraw_thb: 20,
          fee_withdraw_usd: 1,
        }),
      });
      jest
        .spyOn(mocks.service, 'checkWithdraw')
        .mockResolvedValue({ netAmount: 1_000, netAmountTHB: 35_000 } as never);
      jest
        .spyOn(mocks.service, 'checkWithdrawMyCashback')
        .mockResolvedValue({ availableTHB: 0, availableUSD: 0 } as never);
      mocks.withdrawModel.findOne.mockReturnValue(queryResult(null));
      const createdWithdrawId = new Types.ObjectId();
      mocks.withdrawModel.create.mockResolvedValue([
        { _id: createdWithdrawId, amount_net: 500, withdraw_fee_final: 1 },
      ]);

      await mocks.service.createBankTransfer(
        {
          account_name: 'Alice',
          account_number: '0012345678',
          amount_net: 500,
          amount_total: 500,
          bank_name: 'KBANK',
          currency: 'USD',
        } as never,
        VALID_USER_ID,
        'idem-ops-alert-bank',
      );

      expect(mocks.opsAlerts.dispatch).toHaveBeenCalledTimes(1);
      const alert = mocks.opsAlerts.dispatch.mock.calls[0][0];
      expect(alert.event).toBe('ops.withdrawal.requested');
      expect(alert.occurrenceId).toBe(createdWithdrawId.toString());
      expect(alert.vars).toMatchObject({
        method: 'bank_transfer',
        currency: 'USD',
      });
      // Bank details are the highest-sensitivity field on this path.
      const serialised = JSON.stringify(alert);
      for (const banned of ['0012345678', 'KBANK', 'Alice']) {
        expect(serialised).not.toContain(banned);
      }
    });

    it('given the balance gate rejects > then no ops alert is sent', async () => {
      mocks.userModel.findOne.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
        email: 'member@gogocash.co',
      });
      jest
        .spyOn(mocks.service, 'checkWithdraw')
        .mockResolvedValue({ netAmount: 1 } as never);

      await expect(
        mocks.service.createManualWithdrawRequest(
          { address: VALID_ADDRESS, amount: 50, currency: 'USDT' } as never,
          VALID_USER_ID,
          'ops-alert-idem-2',
        ),
      ).rejects.toMatchObject({ status: 400 });

      expect(mocks.opsAlerts.dispatch).not.toHaveBeenCalled();
    });

    /**
     * The load-bearing R0 assertion: this is a new call on the money path, and
     * the withdrawal must still succeed if the ops mailbox is broken.
     */
    it('given the ops alert reports failure > then the withdrawal still succeeds', async () => {
      mocks.opsAlerts.dispatch.mockResolvedValue({ status: 'failed' });
      mocks.userModel.findOne.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
        email: 'member@gogocash.co',
        username: 'alice',
      });
      jest
        .spyOn(mocks.service, 'checkWithdraw')
        .mockResolvedValue({ netAmount: 100 } as never);
      mocks.withdrawModel.create.mockResolvedValue([
        {
          _id: VALID_WITHDRAW_ID,
          amount_net: 50,
          currency: 'USDT',
          method: 'minipay_manual',
        },
      ]);

      await expect(
        mocks.service.createManualWithdrawRequest(
          { address: VALID_ADDRESS, amount: 50, currency: 'USDT' } as never,
          VALID_USER_ID,
          'ops-alert-idem-3',
        ),
      ).resolves.toMatchObject({ success: true });
    });

    /**
     * Analytics is fire-and-forget on the money path. A bare `void` on a
     * rejecting promise is an unhandled rejection, and on Node 26 that terminates
     * the process — so this asserts both that the withdrawal survives AND that no
     * unhandled rejection escapes. Without the guard the second assertion crashes
     * the jest worker rather than failing.
     */
    it('given the analytics capture rejects > then the withdrawal still succeeds and nothing crashes', async () => {
      mocks.analytics.capture.mockRejectedValue(new Error('posthog exploded'));
      mocks.userModel.findOne.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
        email: 'member@gogocash.co',
        username: 'alice',
      });
      jest
        .spyOn(mocks.service, 'checkWithdraw')
        .mockResolvedValue({ netAmount: 100 } as never);
      mocks.withdrawModel.create.mockResolvedValue([
        {
          _id: VALID_WITHDRAW_ID,
          amount_net: 50,
          currency: 'USDT',
          method: 'minipay_manual',
        },
      ]);

      const unhandled: unknown[] = [];
      const onUnhandled = (reason: unknown) => unhandled.push(reason);
      process.on('unhandledRejection', onUnhandled);

      try {
        await expect(
          mocks.service.createManualWithdrawRequest(
            { address: VALID_ADDRESS, amount: 50, currency: 'USDT' } as never,
            VALID_USER_ID,
            'ops-alert-idem-4',
          ),
        ).resolves.toMatchObject({ success: true });

        // Let the rejected fire-and-forget promise settle.
        await new Promise((resolve) => setImmediate(resolve));
        await new Promise((resolve) => setImmediate(resolve));
      } finally {
        process.off('unhandledRejection', onUnhandled);
      }

      expect(mocks.analytics.capture).toHaveBeenCalled();
      expect(unhandled).toEqual([]);
    });

    it('given the analytics capture rejects on a BLOCKED withdrawal > then the 400 is preserved', async () => {
      // The blocked path emits too, and it is reached via a thrown domain error —
      // a stray unhandled rejection there would mask a legitimate 400.
      mocks.analytics.capture.mockRejectedValue(new Error('posthog exploded'));
      mocks.userModel.findOne.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
        email: 'member@gogocash.co',
      });
      jest
        .spyOn(mocks.service, 'checkWithdraw')
        .mockResolvedValue({ netAmount: 1 } as never);

      const unhandled: unknown[] = [];
      const onUnhandled = (reason: unknown) => unhandled.push(reason);
      process.on('unhandledRejection', onUnhandled);

      try {
        await expect(
          mocks.service.createManualWithdrawRequest(
            { address: VALID_ADDRESS, amount: 50, currency: 'USDT' } as never,
            VALID_USER_ID,
            'ops-alert-idem-5',
          ),
        ).rejects.toMatchObject({ status: 400 });
        await new Promise((resolve) => setImmediate(resolve));
        await new Promise((resolve) => setImmediate(resolve));
      } finally {
        process.off('unhandledRejection', onUnhandled);
      }

      expect(unhandled).toEqual([]);
    });

    it('given the ops alert rejects outright > then the withdrawal still succeeds', async () => {
      // OpsAlertService is documented never to throw, but this asserts the call
      // site does not depend on that promise — the `void` is the contract.
      mocks.opsAlerts.dispatch.mockRejectedValue(new Error('mailer exploded'));
      mocks.userModel.findOne.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
        email: 'member@gogocash.co',
        username: 'alice',
      });
      jest
        .spyOn(mocks.service, 'checkWithdraw')
        .mockResolvedValue({ netAmount: 100 } as never);
      mocks.withdrawModel.create.mockResolvedValue([
        {
          _id: VALID_WITHDRAW_ID,
          amount_net: 50,
          currency: 'USDT',
          method: 'minipay_manual',
        },
      ]);

      await expect(
        mocks.service.createManualWithdrawRequest(
          { address: VALID_ADDRESS, amount: 50, currency: 'USDT' } as never,
          VALID_USER_ID,
          'ops-alert-idem-6',
        ),
      ).resolves.toMatchObject({ success: true });
    });
  });

  /*
   * #3106: amounts printed in alerts and error text are cut to 2 decimals,
   * never rounded. Only the text changes: the balance gate itself still
   * compares exactly as before.
   */
  describe('display amounts are cut, never rounded (#3106)', () => {
    const messageOf = (error: unknown) =>
      (error as { getResponse: () => unknown }).getResponse();

    it('alertOpsWithdrawRequested / alertOpsWithdrawPaid > given amounts past 2 decimals > then the alert prints them cut', () => {
      const service = mocks.service as unknown as {
        alertOpsWithdrawRequested: (input: Record<string, unknown>) => void;
        alertOpsWithdrawPaid: (input: Record<string, unknown>) => void;
      };
      const base = {
        userId: VALID_USER_ID,
        withdrawMethod: 'bank_transfer',
        currency: 'THB',
        withdrawalId: 'wd-cut',
      };

      service.alertOpsWithdrawRequested({ ...base, amount: 24.958 });
      service.alertOpsWithdrawPaid({ ...base, amount: 0.1 + 0.2 });
      service.alertOpsWithdrawPaid({ ...base, amount: 97.87000000000012 });

      const amounts = (
        mocks.opsAlerts.dispatch.mock.calls as [{ vars: { amount: string } }][]
      ).map(([alert]) => alert.vars.amount);
      expect(amounts).toEqual(['24.95', '0.30', '97.87']);
    });

    it('assertWithinBalance (create / bank transfer) > given a request above a balance past 2 decimals > then THB prints cut and a token lane prints its six-decimal maximum (#3106 owner call 3)', async () => {
      jest.spyOn(mocks.service, 'checkWithdraw').mockResolvedValue({
        netAmount: 10.559,
        netAmountTHB: 24.958,
      } as never);
      const gate = mocks.service as unknown as {
        assertWithinBalance: (
          userId: string,
          amount: number,
          currency: string,
        ) => Promise<unknown>;
      };

      const thb: unknown = await gate
        .assertWithinBalance(VALID_USER_ID, 200, 'THB')
        .catch((caught: unknown) => caught);
      const usd: unknown = await gate
        .assertWithinBalance(VALID_USER_ID, 200, 'USD')
        .catch((caught: unknown) => caught);

      expect(messageOf(thb)).toEqual({
        message: 'Requested amount exceeds available balance (24.95 THB)',
      });
      expect(messageOf(usd)).toEqual({
        message: 'Requested amount exceeds available balance (10.559 USD)',
      });
    });

    it('assertWithinBalance > given a THB balance of 10.555 > then allows at most the 10.55 it prints (founder approval 2026-10-21)', async () => {
      jest.spyOn(mocks.service, 'checkWithdraw').mockResolvedValue({
        netAmount: 0,
        netAmountTHB: 10.555,
      } as never);
      const gate = mocks.service as unknown as {
        assertWithinBalance: (
          userId: string,
          amount: number,
          currency: string,
        ) => Promise<unknown>;
      };

      await expect(
        gate.assertWithinBalance(VALID_USER_ID, 10.55, 'THB'),
      ).resolves.toBeDefined();
      const refused: unknown = await gate
        .assertWithinBalance(VALID_USER_ID, 10.56, 'THB')
        .then(
          () => 'allowed',
          (caught: unknown) => caught,
        );
      expect(refused).not.toBe('allowed');
      expect(messageOf(refused)).toEqual({
        message: 'Requested amount exceeds available balance (10.55 THB)',
      });
    });

    it('createManualWithdrawRequest > given a request above a USD balance past 2 decimals > then the error prints the six-decimal maximum (#3106 owner call 3)', async () => {
      mocks.userModel.findOne.mockResolvedValue({
        _id: new Types.ObjectId(VALID_USER_ID),
        email: 'member@gogocash.co',
      });
      jest
        .spyOn(mocks.service, 'checkWithdraw')
        .mockResolvedValue({ netAmount: 10.559 } as never);

      const error: unknown = await mocks.service
        .createManualWithdrawRequest(
          { address: VALID_ADDRESS, amount: 50, currency: 'USDT' } as never,
          VALID_USER_ID,
          'manual-idem-cut-text',
        )
        .catch((caught: unknown) => caught);

      expect(messageOf(error)).toEqual({
        message: 'Requested amount exceeds available balance (10.559 USD)',
      });
    });
  });

  it('createManualWithdrawRequest > given the balance gate rejects > then no notification is dispatched', async () => {
    mocks.userModel.findOne.mockResolvedValue({
      _id: new Types.ObjectId(VALID_USER_ID),
      email: 'member@gogocash.co',
    });
    jest
      .spyOn(mocks.service, 'checkWithdraw')
      .mockResolvedValue({ netAmount: 1 } as never);

    await expect(
      mocks.service.createManualWithdrawRequest(
        { address: VALID_ADDRESS, amount: 50, currency: 'USDT' } as never,
        VALID_USER_ID,
        'manual-idem-blocked-notification',
      ),
    ).rejects.toMatchObject({ status: 400 });
    expect(mocks.notifications.dispatch).not.toHaveBeenCalled();
  });

  it('approveWithdrawRequest > given the approval wins > then dispatches withdrawal.paid', async () => {
    jest
      .spyOn(mocks.service, 'assertAutoPayoutEvidence')
      .mockResolvedValue(undefined);
    mocks.withdrawModel.findById.mockResolvedValue({
      _id: VALID_WITHDRAW_ID,
      status: 'pending',
      tx_hash: VALID_TX_HASH,
      user_id: new Types.ObjectId(VALID_USER_ID),
    });
    mocks.withdrawModel.findOneAndUpdate.mockResolvedValue({
      _id: VALID_WITHDRAW_ID,
      status: 'approved',
      amount_net: 10,
      currency: 'USDT',
      method: 'minipay_auto',
      user_id: new Types.ObjectId(VALID_USER_ID),
    });
    mocks.withdrawModel.updateMany.mockResolvedValue({ modifiedCount: 0 });

    await mocks.service.approveWithdrawRequest(
      VALID_WITHDRAW_ID,
      adminActor('admin-7'),
    );

    expect(mocks.notifications.dispatch).toHaveBeenCalledWith({
      userId: VALID_USER_ID,
      event: 'withdrawal.paid',
      occurrenceId: VALID_WITHDRAW_ID,
      vars: {
        amount: '10.00',
        currency: 'USDT',
        method: 'minipay_auto',
        reference: VALID_WITHDRAW_ID,
      },
    });
    expect(mocks.opsAlerts.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'ops.withdrawal.paid',
        occurrenceId: VALID_WITHDRAW_ID,
        vars: expect.objectContaining({
          amount: '10.00',
          currency: 'USDT',
          method: 'minipay_auto',
          userRef: VALID_USER_ID.slice(-6),
        }),
      }),
    );
    const serialised = JSON.stringify(
      mocks.opsAlerts.dispatch.mock.calls[0][0],
    );
    expect(serialised).not.toContain(VALID_USER_ID);
  });

  it('approveWithdrawRequest > given an ALREADY-approved record > then no second notification (idempotent replay)', async () => {
    mocks.withdrawModel.findById.mockResolvedValue({
      _id: VALID_WITHDRAW_ID,
      status: 'approved',
      user_id: new Types.ObjectId(VALID_USER_ID),
    });
    mocks.withdrawModel.updateMany.mockResolvedValue({ modifiedCount: 0 });

    await mocks.service.approveWithdrawRequest(
      VALID_WITHDRAW_ID,
      adminActor('admin-7'),
    );

    expect(mocks.notifications.dispatch).not.toHaveBeenCalled();
    expect(mocks.opsAlerts.dispatch).not.toHaveBeenCalled();
  });

  it('approveWithdrawRequest > given the on-chain approval wins > then emits cashback_withdraw_success once', async () => {
    jest
      .spyOn(mocks.service, 'assertAutoPayoutEvidence')
      .mockResolvedValue(undefined);
    mocks.withdrawModel.findById.mockResolvedValue({
      _id: VALID_WITHDRAW_ID,
      status: 'pending',
      tx_hash: VALID_TX_HASH,
      user_id: new Types.ObjectId(VALID_USER_ID),
    });
    mocks.withdrawModel.findOneAndUpdate.mockResolvedValue({
      _id: VALID_WITHDRAW_ID,
      status: 'approved',
      amount_net: 10,
      currency: 'USDT',
      method: 'minipay_auto',
      user_id: new Types.ObjectId(VALID_USER_ID),
      createdAt: new Date(),
    });
    mocks.withdrawModel.updateMany.mockResolvedValue({ modifiedCount: 0 });

    await mocks.service.approveWithdrawRequest(
      VALID_WITHDRAW_ID,
      adminActor('admin-7'),
    );

    expect(mocks.analytics.capture).toHaveBeenCalledWith(
      'cashback_withdraw_success',
      { userId: VALID_USER_ID, platform: 'api' },
      expect.objectContaining({
        withdraw_method: 'minipay_auto',
        amount_band: expect.any(String),
        withdrawal_id_hash: hashAnalyticsId('withdrawal', VALID_WITHDRAW_ID),
      }),
    );
    expect(mocks.analytics.capture).toHaveBeenCalledTimes(1);
  });

  it('approveWithdrawRequest > given an ALREADY-approved record > then does not re-emit cashback_withdraw_success (idempotent replay)', async () => {
    mocks.withdrawModel.findById.mockResolvedValue({
      _id: VALID_WITHDRAW_ID,
      status: 'approved',
      user_id: new Types.ObjectId(VALID_USER_ID),
    });
    mocks.withdrawModel.updateMany.mockResolvedValue({ modifiedCount: 0 });

    await mocks.service.approveWithdrawRequest(
      VALID_WITHDRAW_ID,
      adminActor('admin-7'),
    );

    expect(mocks.analytics.capture).not.toHaveBeenCalledWith(
      'cashback_withdraw_success',
      expect.anything(),
      expect.anything(),
    );
  });

  it('markWithdrawPaid > given the payout is recorded > then dispatches withdrawal.paid', async () => {
    const userId = new Types.ObjectId(VALID_USER_ID);
    jest
      .spyOn(mocks.service, 'assertManualPayoutEvidence')
      .mockResolvedValue(undefined);
    mocks.withdrawModel.findById.mockResolvedValue({
      _id: VALID_WITHDRAW_ID,
      user_id: userId,
      address: VALID_ADDRESS,
      amount_net: 50,
      chain: 'CELO',
      currency: 'USDT',
      withdraw_mode: 'manual',
      status: 'pending',
    });
    mocks.withdrawModel.findOne.mockReturnValue(queryResult(null));
    mocks.withdrawModel.findOneAndUpdate.mockResolvedValue({
      _id: VALID_WITHDRAW_ID,
      user_id: userId,
      address: VALID_ADDRESS,
      amount_net: 50,
      chain: 'CELO',
      currency: 'USDT',
      method: 'minipay_manual',
      paid_at: new Date(),
    });

    await mocks.service.markWithdrawPaid(
      VALID_WITHDRAW_ID,
      paidDto,
      adminActor('admin-99'),
    );

    expect(mocks.notifications.dispatch).toHaveBeenCalledWith({
      userId: VALID_USER_ID,
      event: 'withdrawal.paid',
      occurrenceId: VALID_WITHDRAW_ID,
      vars: {
        amount: '50.00',
        currency: 'USDT',
        method: 'minipay_manual',
        reference: VALID_WITHDRAW_ID,
      },
    });
    expect(mocks.opsAlerts.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'ops.withdrawal.paid',
        occurrenceId: VALID_WITHDRAW_ID,
        vars: expect.objectContaining({
          amount: '50.00',
          currency: 'USDT',
          method: 'minipay_manual',
          userRef: VALID_USER_ID.slice(-6),
        }),
      }),
    );
  });

  it('markWithdrawPaid > given notification dispatch rejects > then the payout still succeeds', async () => {
    // Blast-radius guard: a mail outage must not turn a completed payout into an
    // HTTP error the admin will retry.
    const userId = new Types.ObjectId(VALID_USER_ID);
    jest
      .spyOn(mocks.service, 'assertManualPayoutEvidence')
      .mockResolvedValue(undefined);
    mocks.withdrawModel.findById.mockResolvedValue({
      _id: VALID_WITHDRAW_ID,
      user_id: userId,
      address: VALID_ADDRESS,
      amount_net: 50,
      chain: 'CELO',
      currency: 'USDT',
      withdraw_mode: 'manual',
      status: 'pending',
    });
    mocks.withdrawModel.findOne.mockReturnValue(queryResult(null));
    const updated = {
      _id: VALID_WITHDRAW_ID,
      user_id: userId,
      address: VALID_ADDRESS,
      amount_net: 50,
      chain: 'CELO',
      currency: 'USDT',
      method: 'minipay_manual',
      paid_at: new Date(),
    };
    mocks.withdrawModel.findOneAndUpdate.mockResolvedValue(updated);
    mocks.notifications.dispatch.mockRejectedValue(new Error('mail exploded'));
    mocks.opsAlerts.dispatch.mockRejectedValue(new Error('ops mail exploded'));

    await expect(
      mocks.service.markWithdrawPaid(
        VALID_WITHDRAW_ID,
        paidDto,
        adminActor('admin-99'),
      ),
    ).resolves.toEqual({ success: true, data: updated });
  });

  it('create > given the chain record definitively failed > then dispatches withdrawal.rejected with the reason', async () => {
    // The only path that writes status:'rejected' is the chain-record rollback.
    // The member is owed an explanation here more than anywhere else in the
    // lifecycle: they asked for money, the request died, and the copy has to say
    // their balance was NOT reduced so they do not think the funds vanished.
    const userId = new Types.ObjectId(VALID_USER_ID);
    mocks.userModel.findOne.mockResolvedValue({ _id: userId });
    mocks.userModel.findOneAndUpdate.mockResolvedValue({ _id: userId });
    jest.spyOn(mocks.service, 'checkWithdraw').mockResolvedValue({
      data: [{ conversion_id: 1 }],
      netAmount: 1000,
      netAmountTHB: 1000,
    } as never);
    jest
      .spyOn(mocks.service, 'checkWithdrawMyCashback')
      .mockResolvedValue({ availableTHB: 0, availableUSD: 0 } as never);
    jest
      .spyOn(mocks.service, 'createRecordOnChain')
      .mockRejectedValue(
        new ChainRecordRejectedError('transaction reverted') as never,
      );
    mocks.withdrawModel.create.mockResolvedValue([{ _id: 'w1' }]);
    mocks.withdrawModel.findOne.mockReturnValue(queryResult(null));
    mocks.withdrawModel.findOneAndUpdate.mockResolvedValue({
      _id: VALID_WITHDRAW_ID,
      user_id: userId,
      status: 'rejected',
      amount_net: 50,
      currency: 'USDT',
      method: 'minipay',
    });
    mocks.withdrawModel.updateMany.mockResolvedValue({ modifiedCount: 1 });

    await expect(
      mocks.service.create(
        {
          amount_net: 50,
          currency: 'USDT',
          chain: 137,
          conversion_ids: [1],
        } as never,
        VALID_USER_ID,
        'idem-rejected-notify',
      ),
    ).rejects.toMatchObject({ status: 502 });

    expect(mocks.notifications.dispatch).toHaveBeenCalledWith({
      userId: VALID_USER_ID,
      event: 'withdrawal.rejected',
      occurrenceId: VALID_WITHDRAW_ID,
      vars: {
        amount: '50.00',
        currency: 'USDT',
        method: 'minipay',
        reference: VALID_WITHDRAW_ID,
        reason: 'the payout could not be recorded on-chain',
      },
    });
  });

  it('create > given the rollback CAS was lost > then no rejection notification is dispatched', async () => {
    // Fails closed: if this pass did not win the rollback, another one did (or the
    // row moved on). Emailing here would tell the member their withdrawal was
    // rejected on the strength of a transition this request never made.
    const userId = new Types.ObjectId(VALID_USER_ID);
    mocks.userModel.findOne.mockResolvedValue({ _id: userId });
    mocks.userModel.findOneAndUpdate.mockResolvedValue({ _id: userId });
    jest.spyOn(mocks.service, 'checkWithdraw').mockResolvedValue({
      data: [{ conversion_id: 1 }],
      netAmount: 1000,
      netAmountTHB: 1000,
    } as never);
    jest
      .spyOn(mocks.service, 'checkWithdrawMyCashback')
      .mockResolvedValue({ availableTHB: 0, availableUSD: 0 } as never);
    jest
      .spyOn(mocks.service, 'createRecordOnChain')
      .mockRejectedValue(
        new ChainRecordRejectedError('transaction reverted') as never,
      );
    mocks.withdrawModel.create.mockResolvedValue([{ _id: 'w1' }]);
    mocks.withdrawModel.findOne.mockReturnValue(queryResult(null));
    // Only the rollback CAS finds nothing to flip. Every other findOneAndUpdate
    // in this flow (the lease claim) must still win, or create() short-circuits
    // long before the rollback and the test proves nothing.
    mocks.withdrawModel.findOneAndUpdate.mockImplementation(
      (_filter: unknown, update: { $set?: { status?: string } }) =>
        update?.$set?.status === 'rejected'
          ? Promise.resolve(null)
          : Promise.resolve({
              _id: VALID_WITHDRAW_ID,
              user_id: userId,
              status: 'pending',
            }),
    );

    await expect(
      mocks.service.create(
        {
          amount_net: 50,
          currency: 'USDT',
          chain: 137,
          conversion_ids: [1],
        } as never,
        VALID_USER_ID,
        'idem-rejected-lost-cas',
      ),
    ).rejects.toMatchObject({ status: 409 });

    expect(mocks.notifications.dispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ event: 'withdrawal.rejected' }),
    );
  });
});
