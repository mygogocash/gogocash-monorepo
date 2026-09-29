import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { resolveMarketAvailability } from '@gogocash/contracts';
import { randomUUID } from 'node:crypto';
import mongoose, { Types } from 'mongoose';
import type { Model } from 'mongoose';

import { AdminActivityService } from '../src/admin/activity/admin-activity.service';
import {
  MembershipTier,
  MembershipTierSchema,
} from '../src/admin/membership/schemas/membership-tier.schema';
import {
  Membership,
  MembershipSchema,
} from '../src/admin/membership/schemas/membership.schema';
import { WalletAdjustment } from '../src/admin/wallets/schemas/wallet-adjustment.schema';
import { CustomerEntitlementService } from '../src/customer-billing/customer-entitlement.service';
import { GOGOPASS_BILLING_LEDGER_COLLECTION } from '../src/customer-billing/gogopass-billing-ledger.contract';
import { GoGoPassIndexReadinessService } from '../src/customer-billing/gogopass-index-readiness.service';
import { GOGOPASS_TRIAL_WAIVER_CLAIMS_COLLECTION } from '../src/customer-billing/gogopass-trial-benefit.policy';
import type { RevenueCatEntitlementSnapshot } from '../src/customer-billing/revenuecat-entitlement.mapper';
import {
  REVENUECAT_OPTIONS,
  type RevenueCatOptions,
} from '../src/customer-billing/revenuecat.types';
import {
  GoGoPassEnrollmentPermit,
  GoGoPassEnrollmentPermitSchema,
} from '../src/customer-billing/schemas/gogopass-enrollment-permit.schema';
import { InvolveService } from '../src/involve/involve.service';
import { MarketAvailabilityService } from '../src/market-availability/market-availability.service';
import { NotificationService } from '../src/notification/notification.service';
import { Offer } from '../src/offer/schemas/offer.schema';
import { OpsAlertService } from '../src/ops-alert/ops-alert.service';
import { PointService } from '../src/point/point.service';
import { Quest, QuestSchema } from '../src/point/schemas/quest.schema';
import { UserMyCashback } from '../src/user/schemas/user-my-cashback.schema';
import { User, UserSchema } from '../src/user/schemas/user.schema';
import { Conversion } from '../src/withdraw/schemas/conversion.schema';
import { FeeRate, FeeRateSchema } from '../src/withdraw/schemas/feeRate.schema';
import {
  GoGoPassBenefitRedemption,
  GoGoPassBenefitRedemptionSchema,
} from '../src/withdraw/schemas/gogopass-benefit-redemption.schema';
import { RewardList } from '../src/withdraw/schemas/rewardList.schema';
import { WithdrawFeeCouponRedemption } from '../src/withdraw/schemas/withdraw-fee-coupon-redemption.schema';
import { WithdrawFeeCoupon } from '../src/withdraw/schemas/withdraw-fee-coupon.schema';
import {
  Withdraw,
  WithdrawSchema,
} from '../src/withdraw/schemas/withdraw.schema';
import { WithdrawMethod } from '../src/withdraw/schemas/withdrawMethod.schema';
import { WithdrawService } from '../src/withdraw/withdraw.service';
import { WithdrawTelemetryService } from '../src/withdraw/withdraw-telemetry.service';

/**
 * The owner-approved GoGoPass free-trial waiver policy on the REAL withdraw
 * path and a real replica set: one ฿20 waiver during the trial, one trial
 * waiver per payout bank account ever (across GoGoCash accounts), none after
 * 2+ refunds, and exactly one winner when two accounts race on one bank
 * account. Trial memberships are written by the real projection, so the
 * chain `RevenueCat period -> Membership -> withdraw policy` is exercised
 * end to end. Balance aggregation is stubbed (covered by
 * withdraw-balance.e2e-spec.ts); the serialized transaction, membership read,
 * waiver math, redemption and trial claims are production code.
 *
 * Runs only when MONGO_URI is set, for example:
 *   MONGO_URI='mongodb://127.0.0.1:27017/gogopass_stress?replicaSet=rs0' \
 *     npm run test:e2e -w gogocash-api -- gogopass-entitlement-trial-waiver
 * Scoped collections are dropped afterwards; the fixed-name trial claim and
 * billing ledger collections are cleaned by this run's member ids only.
 */
const MONGO_URI = process.env.MONGO_URI;
const suite = MONGO_URI ? describe : describe.skip;

const RUN = `${Date.now()}_${process.pid}`;
const scoped = (name: string) => `${name}_trial_waiver_e2e_${RUN}`;
const DAY = 24 * 60 * 60 * 1_000;
const MONTHLY = 'gogopass_monthly_thb_v2';
const SCOPED_MODELS = [
  'users',
  'withdraws',
  'feerates',
  'gogopassbenefitredemptions',
  'memberships',
  'membershiptiers',
  'gogopass_enrollment_permits',
  'quests',
];

const trialEnv = {
  GOGOPASS_BILLING_LEDGER_ENABLED: 'true',
  // Test-only key: without one the per-account rule cannot be enforced and
  // the policy grants no trial waiver at all.
  GOGOPASS_PAYOUT_FINGERPRINT_SECRET: `e2e-only-fingerprint-key-${'y'.repeat(16)}`,
  GOGOPASS_TRIAL_BENEFIT_POLICY: undefined,
};

const revenueCatOptions: RevenueCatOptions = {
  acceptedEnvironment: 'production',
  apiBaseUrl: 'https://api.revenuecat.com/v1',
  apiKey: 'e2e-only',
  enabled: true,
  entitlementId: 'gogopass',
  pilotUserIds: [],
  productIds: [MONTHLY],
  purchaseOpensAt: null,
  restoreBehavior: 'keep_original',
  tierId: new Types.ObjectId().toHexString(),
  webhookAuthorization: 'Bearer e2e-only',
  webhookHmacSecret: 'e2e-only',
};

/** A fresh bank account number per call, unique within and across runs. */
const ACCOUNT_BASE = Date.now() % 1e8;
let accounts = 0;
function accountNumber(): string {
  accounts += 1;
  return String(ACCOUNT_BASE * 100 + accounts).padStart(10, '0');
}

suite('GoGoPass free-trial withdraw waiver — real Mongo', () => {
  let connection: mongoose.Connection;
  let userModel: Model<User>;
  let withdrawModel: Model<Withdraw>;
  let redemptionModel: Model<GoGoPassBenefitRedemption>;
  let withdraws: WithdrawService;
  let entitlements: CustomerEntitlementService;
  const savedEnv: Record<string, string | undefined> = {};
  const periodByAppUserId = new Map<string, 'normal' | 'trial'>();
  const members: Types.ObjectId[] = [];
  const provider = {
    getEntitlement: jest.fn(
      async (appUserId: string): Promise<RevenueCatEntitlementSnapshot> => {
        const started = new Date(Date.now() - 5 * DAY);
        return {
          environment: 'production',
          expiresAt: new Date(Date.now() + 25 * DAY),
          isActive: true,
          managementUrl: 'https://apps.apple.com/account/subscriptions',
          originalAppUserId: appUserId,
          originalPurchaseAt: started,
          periodType: periodByAppUserId.get(appUserId) ?? 'trial',
          productId: MONTHLY,
          providerObservedAt: new Date(),
          purchasedAt: started,
          status: 'active',
          store: 'app_store',
          willRenew: true,
        };
      },
    ),
  };

  /** A Thai member whose GoGoPass row comes from the real projection. */
  async function projectedMember(
    periodType: 'normal' | 'trial' = 'trial',
  ): Promise<string> {
    const id = new Types.ObjectId();
    const appUserId = randomUUID();
    members.push(id);
    periodByAppUserId.set(appUserId, periodType);
    await userModel.collection.insertOne({
      _id: id,
      market: 'TH',
      revenuecat_app_user_id: appUserId,
      username: `gogopass-waiver-e2e-${RUN}`,
    });
    await entitlements.sync(id.toHexString());
    return id.toHexString();
  }

  function bankTransfer(
    userId: string,
    account: { bank_name: string; account_number: string },
  ) {
    return withdraws.createBankTransfer(
      {
        account_name: 'GoGoPass Member',
        amount_net: 500,
        currency: 'THB',
        ...account,
      } as never,
      userId,
      `gogopass-trial-${randomUUID()}`,
    );
  }

  async function withdrawalsOf(userId: string) {
    return withdrawModel
      .find({ user_id: new Types.ObjectId(userId) })
      .sort({ _id: 1 })
      .lean()
      .exec();
  }

  function claims() {
    return connection
      .db!.collection(GOGOPASS_TRIAL_WAIVER_CLAIMS_COLLECTION)
      .find({ user_id: { $in: members } })
      .toArray();
  }

  beforeAll(async () => {
    for (const [key, value] of Object.entries(trialEnv)) {
      savedEnv[key] = process.env[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    connection = await mongoose
      .createConnection(MONGO_URI as string, { autoIndex: false })
      .asPromise();
    // Transactions do not create collections reliably under contention, so
    // every collection the withdrawal writes exists first.
    for (const name of [
      ...SCOPED_MODELS.map(scoped),
      GOGOPASS_TRIAL_WAIVER_CLAIMS_COLLECTION,
      GOGOPASS_BILLING_LEDGER_COLLECTION,
    ]) {
      await connection
        .db!.createCollection(name)
        .catch((error: { codeName?: string }) => {
          if (error?.codeName !== 'NamespaceExists') throw error;
        });
    }
    userModel = connection.model(User.name, UserSchema, scoped('users'));
    withdrawModel = connection.model(
      Withdraw.name,
      WithdrawSchema,
      scoped('withdraws'),
    );
    const feeRateModel = connection.model(
      FeeRate.name,
      FeeRateSchema,
      scoped('feerates'),
    );
    redemptionModel = connection.model(
      GoGoPassBenefitRedemption.name,
      GoGoPassBenefitRedemptionSchema,
      scoped('gogopassbenefitredemptions'),
    );
    const membershipModel = connection.model(
      Membership.name,
      MembershipSchema,
      scoped('memberships'),
    );
    const tierModel = connection.model(
      MembershipTier.name,
      MembershipTierSchema,
      scoped('membershiptiers'),
    );
    await tierModel.collection.insertOne({
      _id: new Types.ObjectId(revenueCatOptions.tierId),
      is_active: true,
      name: 'GoGoPass',
    });
    await feeRateModel.collection.insertOne({
      fee_withdraw_thb: 30,
      fee_withdraw_usd: 1,
      minimum_withdraw_thb: 100,
      minimum_withdraw_usd: 5,
    });
    const readiness = { assertReady: jest.fn().mockResolvedValue(undefined) };
    entitlements = new CustomerEntitlementService(
      userModel,
      tierModel,
      membershipModel,
      connection.model(
        GoGoPassEnrollmentPermit.name,
        GoGoPassEnrollmentPermitSchema,
        scoped('gogopass_enrollment_permits'),
      ),
      connection.model(Quest.name, QuestSchema, scoped('quests')),
      { enabled: false } as never,
      provider,
      revenueCatOptions,
      readiness as never,
      { publicAdmissionEnabled: true, salesOpen: true },
    );

    const unused = {};
    const moduleRef = await Test.createTestingModule({
      providers: [
        WithdrawService,
        WithdrawTelemetryService,
        { provide: getConnectionToken(), useValue: connection },
        { provide: getModelToken(User.name), useValue: userModel },
        { provide: getModelToken(Withdraw.name), useValue: withdrawModel },
        { provide: getModelToken(FeeRate.name), useValue: feeRateModel },
        {
          provide: getModelToken(GoGoPassBenefitRedemption.name),
          useValue: redemptionModel,
        },
        { provide: getModelToken(Membership.name), useValue: membershipModel },
        ...[
          Offer.name,
          Conversion.name,
          RewardList.name,
          Quest.name,
          WithdrawMethod.name,
          UserMyCashback.name,
          WithdrawFeeCoupon.name,
          WithdrawFeeCouponRedemption.name,
          WalletAdjustment.name,
        ].map((name) => ({ provide: getModelToken(name), useValue: unused })),
        { provide: InvolveService, useValue: unused },
        { provide: PointService, useValue: unused },
        {
          provide: AdminActivityService,
          useValue: {
            append: jest.fn().mockResolvedValue(undefined),
            appendRequired: jest.fn().mockResolvedValue(undefined),
          },
        },
        {
          provide: NotificationService,
          useValue: { dispatch: jest.fn().mockResolvedValue(undefined) },
        },
        {
          provide: OpsAlertService,
          useValue: { dispatch: jest.fn().mockResolvedValue(undefined) },
        },
        { provide: REVENUECAT_OPTIONS, useValue: revenueCatOptions },
        { provide: GoGoPassIndexReadinessService, useValue: readiness },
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
    withdraws = moduleRef.get(WithdrawService);
    // Balance aggregation is out of scope here (its own e2e covers it).
    jest
      .spyOn(withdraws, 'checkWithdraw')
      .mockResolvedValue({ netAmount: 1_000, netAmountTHB: 35_000 } as never);
    jest
      .spyOn(
        withdraws as unknown as { assertWithinBalance: () => Promise<void> },
        'assertWithinBalance',
      )
      .mockResolvedValue(undefined);
    jest
      .spyOn(withdraws, 'reconcileExpiredSignatureReservations')
      .mockResolvedValue(undefined);
  });

  afterAll(async () => {
    if (connection) {
      const db = connection.db!;
      for (const name of SCOPED_MODELS) {
        await db
          .collection(scoped(name))
          .drop()
          .catch(() => undefined);
      }
      await db
        .collection(GOGOPASS_TRIAL_WAIVER_CLAIMS_COLLECTION)
        .deleteMany({ user_id: { $in: members } });
      await db
        .collection(GOGOPASS_BILLING_LEDGER_COLLECTION)
        .deleteMany({ user_id: { $in: members } });
      await connection.close();
    }
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('given a trial member > then the first bank withdrawal gets one ฿20 waiver and claims the member and the payout account, and a second one in the trial gets none', async () => {
    const userId = await projectedMember();
    const number = accountNumber();

    await expect(
      withdraws.previewWithdrawFee(
        { amount: 500, currency: 'THB', method: 'bank_transfer' } as never,
        userId,
      ),
    ).resolves.toMatchObject({
      final_fee: 10,
      gogopass_waiver: { discount: 20, remainingAfterClaim: 0, slot: 1 },
    });

    await bankTransfer(userId, { account_number: number, bank_name: 'KBANK' });
    await bankTransfer(userId, { account_number: number, bank_name: 'KBANK' });

    const [first, second] = await withdrawalsOf(userId);
    expect(first).toMatchObject({
      gogopass_benefit_slot: 1,
      gogopass_fee_waiver: 20,
      withdraw_fee_final: 10,
    });
    expect(second).toMatchObject({ withdraw_fee_final: 30 });
    expect(second).not.toHaveProperty('gogopass_fee_waiver');
    await expect(
      redemptionModel.countDocuments({ user_id: new Types.ObjectId(userId) }),
    ).resolves.toBe(1);
    const recorded = (await claims()).filter(
      (claim) => String(claim.user_id) === userId,
    );
    expect(recorded.map((claim) => claim.kind).sort()).toEqual([
      'member',
      'payout_account',
    ]);
    expect(
      recorded.every(
        (claim) => String(claim.withdraw_id) === String(first._id),
      ),
    ).toBe(true);
    // Only the keyed HMAC is stored, never the account number.
    expect(JSON.stringify(recorded)).not.toContain(number);
    await expect(
      entitlements.getSubscriptionStatus(userId),
    ).resolves.toMatchObject({
      periodType: 'trial',
      trialFeeWaiverAllowance: 0,
    });
  });

  it('given another account paying out to a bank account that already had a trial waiver (typed differently) > then no trial waiver and no claim', async () => {
    const first = await projectedMember();
    const second = await projectedMember();
    const number = accountNumber();
    await bankTransfer(first, { account_number: number, bank_name: 'KBANK' });

    await bankTransfer(second, {
      account_number: `${number.slice(0, 3)}-${number.slice(3, 6)}-${number.slice(6)}`,
      bank_name: '  kbank ',
    });

    const [paid] = await withdrawalsOf(second);
    expect(paid).toMatchObject({ withdraw_fee_final: 30 });
    expect(paid).not.toHaveProperty('gogopass_fee_waiver');
    expect(
      (await claims()).filter((claim) => String(claim.user_id) === second),
    ).toEqual([]);
  });

  it('given two trial accounts racing on one bank account > then exactly one gets the trial waiver', async () => {
    const racers = [await projectedMember(), await projectedMember()];
    const number = accountNumber();

    const outcomes = await Promise.allSettled(
      racers.map((userId) =>
        bankTransfer(userId, { account_number: number, bank_name: 'SCB' }),
      ),
    );

    expect(outcomes.map((outcome) => outcome.status)).toEqual([
      'fulfilled',
      'fulfilled',
    ]);
    const rows = (
      await Promise.all(racers.map((userId) => withdrawalsOf(userId)))
    ).flat();
    expect(rows).toHaveLength(2);
    expect(rows.filter((row) => row.gogopass_fee_waiver === 20)).toHaveLength(
      1,
    );
    expect(rows.map((row) => row.withdraw_fee_final).sort()).toEqual([10, 30]);
    const accountClaims = (await claims()).filter(
      (claim) =>
        claim.kind === 'payout_account' &&
        racers.includes(String(claim.user_id)),
    );
    expect(accountClaims).toHaveLength(1);
  });

  it('given two refunds on the billing ledger > then trial benefits are barred', async () => {
    const userId = await projectedMember();
    await connection
      .db!.collection(GOGOPASS_BILLING_LEDGER_COLLECTION)
      .insertMany(
        [1, 2].map((n) => ({
          event_type: 'refund',
          store: 'app_store',
          store_transaction_id: `e2e-refund-${RUN}-${userId}-${n}`,
          user_id: new Types.ObjectId(userId),
        })),
      );

    await bankTransfer(userId, {
      account_number: accountNumber(),
      bank_name: 'BBL',
    });

    const [row] = await withdrawalsOf(userId);
    expect(row).toMatchObject({ withdraw_fee_final: 30 });
    expect(row).not.toHaveProperty('gogopass_fee_waiver');
    await expect(
      entitlements.getSubscriptionStatus(userId),
    ).resolves.toMatchObject({ trialFeeWaiverAllowance: 0 });
  });

  it('given a paid member > then the paid allowance applies and no trial claim is written', async () => {
    const userId = await projectedMember('normal');

    await bankTransfer(userId, {
      account_number: accountNumber(),
      bank_name: 'KTB',
    });
    await bankTransfer(userId, {
      account_number: accountNumber(),
      bank_name: 'KTB',
    });

    const rows = await withdrawalsOf(userId);
    expect(rows.map((row) => row.gogopass_benefit_slot)).toEqual([1, 2]);
    expect(
      (await claims()).filter((claim) => String(claim.user_id) === userId),
    ).toEqual([]);
  });
});
