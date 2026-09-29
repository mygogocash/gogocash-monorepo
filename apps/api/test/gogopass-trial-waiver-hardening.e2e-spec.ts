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
import {
  migrateGoGoPassBillingLedger,
  type GoGoPassBillingLedgerMigrationDatabase,
} from '../src/customer-billing/gogopass-billing-ledger.migration';
import { GoGoPassBillingLedgerService } from '../src/customer-billing/gogopass-billing-ledger.service';
import { GoGoPassIndexReadinessService } from '../src/customer-billing/gogopass-index-readiness.service';
import { GOGOPASS_TRIAL_WAIVER_CLAIMS_COLLECTION } from '../src/customer-billing/gogopass-trial-benefit.policy';
import type { RevenueCatEntitlementSnapshot } from '../src/customer-billing/revenuecat-entitlement.mapper';
import {
  REVENUECAT_OPTIONS,
  type RevenueCatOptions,
} from '../src/customer-billing/revenuecat.types';
import {
  GoGoPassBillingEvent,
  GoGoPassBillingEventSchema,
} from '../src/customer-billing/schemas/gogopass-billing-ledger.schema';
import {
  GoGoPassEnrollmentPermit,
  GoGoPassEnrollmentPermitSchema,
} from '../src/customer-billing/schemas/gogopass-enrollment-permit.schema';
import { InvolveService } from '../src/involve/involve.service';
import { MarketAvailabilityService } from '../src/market-availability/market-availability.service';
import { NotificationService } from '../src/notification/notification.service';
import { Offer } from '../src/offer/schemas/offer.schema';
import { OpsAlertService } from '../src/ops-alert/ops-alert.service';
import {
  OpsAlertDelivery,
  OpsAlertDeliverySchema,
} from '../src/ops-alert/schemas/ops-alert-delivery.schema';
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
import { AWAITING_PAYOUT_DETAILS } from '../src/withdraw/withdraw-status';
import { WithdrawService } from '../src/withdraw/withdraw.service';
import { WithdrawTelemetryService } from '../src/withdraw/withdraw-telemetry.service';

/**
 * Round 3 hardening of the owner-approved GoGoPass free-trial rules, on the
 * REAL withdraw path, ledger writer and ops-alert ledger against a real
 * replica set:
 *
 * - one trial waiver per payout bank account, however the account is typed
 *   (any bank name, alias or branch suffix, dots, full-width digits, a
 *   PromptPay mobile in any format);
 * - correcting the payout details of a trial-waived withdrawal re-checks the
 *   new account's trial claim in the same transaction: the claim moves when
 *   the new account is free, and the waiver is removed (normal fee, slot and
 *   claims freed) when it is not;
 * - the second net refund on the billing ledger raises exactly one ops review
 *   alert per account, however many refunds or redeliveries follow.
 *
 * Loopback only, in a database of its own that is dropped afterwards:
 *   MONGO_URI='mongodb://127.0.0.1:27017/gogopass_r3?replicaSet=rs0' \
 *     npm run test:e2e -w gogocash-api -- gogopass-trial-waiver-hardening
 */
const MONGO_URI = process.env.MONGO_URI;
const suite = MONGO_URI ? describe : describe.skip;

const RUN = `${Date.now()}_${process.pid}`;
const DAY = 24 * 60 * 60 * 1_000;
const MONTHLY = 'gogopass_monthly_thb_v2';
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

/** Refuses any MONGO_URI that could reach a shared or remote database. */
function assertLoopbackMongo(uri: string): void {
  const match = /^mongodb:\/\/(?:[^@/]*@)?([^/?]+)/.exec(uri);
  const hosts = (match?.[1] ?? '')
    .split(',')
    .map((host) => host.replace(/:\d+$/, '').toLowerCase());
  if (!match || hosts.some((host) => !LOOPBACK_HOSTS.has(host))) {
    throw new Error(
      'gogopass-trial-waiver-hardening runs only against a loopback mongodb:// URI.',
    );
  }
}

const trialEnv = {
  GOGOPASS_BILLING_LEDGER_ENABLED: 'true',
  // Test-only key: without one the per-account rule cannot be enforced and
  // the policy grants no trial waiver at all.
  GOGOPASS_PAYOUT_FINGERPRINT_SECRET: `e2e-only-fingerprint-key-${'h'.repeat(16)}`,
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

/** A fresh 10-digit bank account number per call. */
const ACCOUNT_BASE = Date.now() % 1e8;
let accounts = 0;
function accountNumber(): string {
  accounts += 1;
  return String(ACCOUNT_BASE * 100 + accounts).padStart(10, '0');
}

function fullWidth(digits: string): string {
  return [...digits]
    .map((digit) => String.fromCharCode(0xff10 + Number(digit)))
    .join('');
}

suite('GoGoPass trial waiver hardening — real Mongo', () => {
  let connection: mongoose.Connection;
  let userModel: Model<User>;
  let withdrawModel: Model<Withdraw>;
  let redemptionModel: Model<GoGoPassBenefitRedemption>;
  let withdraws: WithdrawService;
  let entitlements: CustomerEntitlementService;
  let ledger: GoGoPassBillingLedgerService;
  let opsAlertEmail: jest.Mock;
  const savedEnv: Record<string, string | undefined> = {};
  const appUserIds = new Map<string, string>();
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
          periodType: 'trial',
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

  /** A Thai trial member whose GoGoPass row comes from the real projection. */
  async function trialMember(): Promise<string> {
    const id = new Types.ObjectId();
    const appUserId = randomUUID();
    appUserIds.set(id.toHexString(), appUserId);
    await userModel.collection.insertOne({
      _id: id,
      market: 'TH',
      revenuecat_app_user_id: appUserId,
      username: `gogopass-hardening-e2e-${RUN}`,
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
      `gogopass-hardening-${randomUUID()}`,
    );
  }

  async function withdrawalsOf(userId: string) {
    return withdrawModel
      .find({ user_id: new Types.ObjectId(userId) })
      .sort({ _id: 1 })
      .lean()
      .exec();
  }

  async function claimsOf(userId: string) {
    return connection
      .db!.collection(GOGOPASS_TRIAL_WAIVER_CLAIMS_COLLECTION)
      .find({ user_id: new Types.ObjectId(userId) })
      .toArray();
  }

  /** Staff flag the account number for correction (the admin write). */
  async function requestCorrection(withdrawId: unknown) {
    await withdrawModel.collection.updateOne(
      { _id: withdrawId as Types.ObjectId },
      {
        $set: {
          status: AWAITING_PAYOUT_DETAILS,
          payout_correction_fields: ['account_number'],
        },
      },
    );
  }

  function correct(userId: string, account_number: string) {
    return withdraws.correctPayoutDetails(userId, {
      account_name: 'GoGoPass Member',
      account_number,
      bank_name: 'KBANK',
    } as never);
  }

  beforeAll(async () => {
    assertLoopbackMongo(MONGO_URI as string);
    for (const [key, value] of Object.entries(trialEnv)) {
      savedEnv[key] = process.env[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    connection = await mongoose
      .createConnection(MONGO_URI as string, {
        autoIndex: false,
        dbName: `gogopass_r3_hardening_${RUN}`,
      })
      .asPromise();
    const db = connection.db!;
    // The real ledger migration builds every GoGoPass index (the ledger
    // writer refuses to write without its unique index) in this run's
    // database, which also creates the collections the transactions use.
    const database: GoGoPassBillingLedgerMigrationDatabase = {
      collection: (name: string) =>
        db.collection(name) as unknown as ReturnType<
          GoGoPassBillingLedgerMigrationDatabase['collection']
        >,
    };
    const migration = await migrateGoGoPassBillingLedger(database, {
      apply: true,
    });
    expect(migration.ready).toBe(true);
    for (const name of [
      'users',
      'withdraws',
      'feerates',
      'gogopass_benefit_redemptions',
      'memberships',
      'membershiptiers',
      'gogopass_enrollment_permits',
      'quests',
      'ops_alert_deliveries',
      GOGOPASS_TRIAL_WAIVER_CLAIMS_COLLECTION,
    ]) {
      await db.createCollection(name).catch((error: { codeName?: string }) => {
        if (error?.codeName !== 'NamespaceExists') throw error;
      });
    }

    userModel = connection.model(User.name, UserSchema, 'users');
    withdrawModel = connection.model(
      Withdraw.name,
      WithdrawSchema,
      'withdraws',
    );
    const feeRateModel = connection.model(
      FeeRate.name,
      FeeRateSchema,
      'feerates',
    );
    redemptionModel = connection.model(
      GoGoPassBenefitRedemption.name,
      GoGoPassBenefitRedemptionSchema,
      'gogopass_benefit_redemptions',
    );
    const membershipModel = connection.model(
      Membership.name,
      MembershipSchema,
      'memberships',
    );
    const tierModel = connection.model(
      MembershipTier.name,
      MembershipTierSchema,
      'membershiptiers',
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
        'gogopass_enrollment_permits',
      ),
      connection.model(Quest.name, QuestSchema, 'quests'),
      { enabled: false } as never,
      provider,
      revenueCatOptions,
      readiness as never,
      { publicAdmissionEnabled: true, salesOpen: true },
    );

    // The real ops-alert ledger (claim-before-send on its unique index);
    // only the mail transport, renderer and recipients are faked.
    const deliveryModel = connection.model(
      OpsAlertDelivery.name,
      OpsAlertDeliverySchema,
      'ops_alert_deliveries',
    );
    await deliveryModel.createIndexes();
    opsAlertEmail = jest
      .fn()
      .mockResolvedValue({ providerMessageId: 'e2e-message' });
    const opsAlerts = new OpsAlertService(
      deliveryModel,
      { sendEmail: opsAlertEmail } as never,
      { renderOpsAlert: jest.fn().mockResolvedValue('<p>alert</p>') } as never,
      {
        recipientsFor: jest.fn().mockResolvedValue(['ops@example.test']),
      } as never,
      { get: () => 'ops@example.test' } as never,
    );
    ledger = new GoGoPassBillingLedgerService(
      connection.model(
        GoGoPassBillingEvent.name,
        GoGoPassBillingEventSchema,
        'gogopass_billing_events',
      ),
      userModel,
      { ledgerMode: 'shadow', reconciliationEnabled: false },
      opsAlerts,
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
        {
          // The correction also re-points saved payout methods; none exist.
          provide: getModelToken(WithdrawMethod.name),
          useValue: {
            findOneAndUpdate: jest.fn().mockResolvedValue(null),
            updateMany: jest.fn().mockResolvedValue({ modifiedCount: 0 }),
          },
        },
        ...[
          Offer.name,
          Conversion.name,
          RewardList.name,
          Quest.name,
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
      await connection.db!.dropDatabase();
      await connection.close();
    }
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('given other accounts paying out to the same Kasikorn account typed differently > then only the first gets a trial waiver', async () => {
    const [first, second, third, fourth] = [
      await trialMember(),
      await trialMember(),
      await trialMember(),
      await trialMember(),
    ];
    const number = accountNumber();

    await bankTransfer(first, {
      account_number: number,
      bank_name: 'Kasikorn Bank',
    });
    await bankTransfer(second, {
      account_number: `${number.slice(0, 3)}.${number.slice(3, 6)}.${number.slice(6)}`,
      bank_name: 'KBank',
    });
    await bankTransfer(third, {
      account_number: fullWidth(number),
      bank_name: 'ธนาคารกสิกรไทย',
    });
    await bankTransfer(fourth, {
      account_number: `${number.slice(0, 3)}/${number.slice(3)}`,
      bank_name: 'Kasikorn Bank.',
    });

    const [firstRow] = await withdrawalsOf(first);
    expect(firstRow).toMatchObject({
      gogopass_fee_waiver: 20,
      withdraw_fee_final: 10,
    });
    for (const retyped of [second, third, fourth]) {
      const [row] = await withdrawalsOf(retyped);
      expect(row).toMatchObject({ withdraw_fee_final: 30 });
      expect(row).not.toHaveProperty('gogopass_fee_waiver');
      await expect(claimsOf(retyped)).resolves.toEqual([]);
    }
  });

  /*
   * Round 4: the bank alias table read 'BKK Bank' as Kasikorn ('bkkbank'
   * contains 'kbank') and a branch suffix changed the match, so one real
   * account earned a waiver per spelling. The identity is now the digits
   * alone, whatever bank name travels with them.
   */
  it('given the same digits under different bank names, aliases and a branch suffix > then that payout bank account gets one trial waiver', async () => {
    const number = accountNumber();
    const spellings = [
      'Bangkok Bank',
      'BKK Bank',
      'Bangkok Bank - Silom branch',
      'ธนาคารกรุงเทพ สาขาสีลม',
      'Kasikorn Bank',
    ];
    const members: string[] = [];
    for (const bank_name of spellings) {
      const member = await trialMember();
      members.push(member);
      await bankTransfer(member, { account_number: number, bank_name });
    }

    const [first, ...others] = members;
    const [firstRow] = await withdrawalsOf(first);
    expect(firstRow).toMatchObject({
      bank_name: 'Bangkok Bank',
      gogopass_fee_waiver: 20,
      withdraw_fee_final: 10,
    });
    for (const [index, retyped] of others.entries()) {
      const [row] = await withdrawalsOf(retyped);
      expect({
        bank: spellings[index + 1],
        fee: row.withdraw_fee_final,
      }).toEqual({ bank: spellings[index + 1], fee: 30 });
      expect(row).not.toHaveProperty('gogopass_fee_waiver');
      await expect(claimsOf(retyped)).resolves.toEqual([]);
    }
    const accountClaims = (await claimsOf(first)).filter(
      (claim) => claim.kind === 'payout_account',
    );
    expect(accountClaims).toHaveLength(1);
    expect(JSON.stringify(accountClaims)).not.toContain(number);
  });

  it('given a PromptPay mobile and the same mobile typed as a bank account > then they share one trial waiver', async () => {
    const mobile = `08${accountNumber().slice(2)}`;
    const onPromptPay = await trialMember();
    const onBank = await trialMember();
    await bankTransfer(onPromptPay, {
      account_number: mobile.slice(1),
      bank_name: 'PromptPay (Phone)',
    });
    await bankTransfer(onBank, {
      account_number: `66${mobile.slice(1)}`,
      bank_name: 'KBank',
    });

    const [promptPayRow] = await withdrawalsOf(onPromptPay);
    const [bankRow] = await withdrawalsOf(onBank);
    expect(promptPayRow).toMatchObject({ gogopass_fee_waiver: 20 });
    expect(bankRow).toMatchObject({ withdraw_fee_final: 30 });
    expect(bankRow).not.toHaveProperty('gogopass_fee_waiver');
  });

  it('given a trial-waived withdrawal corrected to an account with no trial claim > then the waiver stays and the account claim moves to the new account', async () => {
    const member = await trialMember();
    const original = accountNumber();
    const corrected = accountNumber();
    await bankTransfer(member, {
      account_number: original,
      bank_name: 'KBANK',
    });
    const [row] = await withdrawalsOf(member);
    const before = (await claimsOf(member)).find(
      (claim) => claim.kind === 'payout_account',
    );
    await requestCorrection(row._id);

    await correct(member, corrected);

    const [after] = await withdrawalsOf(member);
    expect(after).toMatchObject({
      account_number: corrected,
      gogopass_fee_waiver: 20,
      status: 'pending',
      withdraw_fee_final: 10,
    });
    const claims = await claimsOf(member);
    expect(claims.map((claim) => claim.kind).sort()).toEqual([
      'member',
      'payout_account',
    ]);
    const moved = claims.find((claim) => claim.kind === 'payout_account');
    expect(moved?._id).not.toBe(before?._id);
    expect(String(moved?.withdraw_id)).toBe(String(row._id));
    expect(JSON.stringify(claims)).not.toContain(corrected);

    // The original account is free again; the corrected one is taken.
    const onOriginal = await trialMember();
    const onCorrected = await trialMember();
    await bankTransfer(onOriginal, {
      account_number: original,
      bank_name: 'KBANK',
    });
    await bankTransfer(onCorrected, {
      account_number: corrected,
      bank_name: 'Kasikorn',
    });
    const [originalRow] = await withdrawalsOf(onOriginal);
    const [correctedRow] = await withdrawalsOf(onCorrected);
    expect(originalRow).toMatchObject({ gogopass_fee_waiver: 20 });
    expect(correctedRow).not.toHaveProperty('gogopass_fee_waiver');
  });

  it('given a trial-waived withdrawal corrected to an account that already had a trial waiver > then the waiver is removed, the normal fee is charged and the slot and claims are freed', async () => {
    const holder = await trialMember();
    const mover = await trialMember();
    const taken = accountNumber();
    const madeUp = accountNumber();
    await bankTransfer(holder, { account_number: taken, bank_name: 'KBANK' });
    await bankTransfer(mover, { account_number: madeUp, bank_name: 'KBANK' });
    const [row] = await withdrawalsOf(mover);
    expect(row).toMatchObject({ gogopass_fee_waiver: 20 });
    await requestCorrection(row._id);

    await correct(mover, taken);

    const [after] = await withdrawalsOf(mover);
    expect(after).toMatchObject({
      account_number: taken,
      status: 'pending',
      withdraw_fee_base: 30,
      withdraw_fee_discount: 0,
      withdraw_fee_final: 30,
    });
    for (const field of [
      'gogopass_fee_waiver',
      'gogopass_benefit_period_start',
      'gogopass_benefit_period_end',
      'gogopass_benefit_slot',
    ]) {
      expect(after).not.toHaveProperty(field);
    }
    await expect(
      redemptionModel.countDocuments({ withdraw_id: row._id }),
    ).resolves.toBe(0);
    await expect(claimsOf(mover)).resolves.toEqual([]);
    // The holder keeps its claim on the account it really used.
    expect((await claimsOf(holder)).map((claim) => claim.kind).sort()).toEqual([
      'member',
      'payout_account',
    ]);
    // The mover never used a waiver, so the one trial waiver is still theirs,
    // and the made-up account is no longer burned.
    await bankTransfer(mover, {
      account_number: accountNumber(),
      bank_name: 'SCB',
    });
    const [, fresh] = await withdrawalsOf(mover);
    expect(fresh).toMatchObject({ gogopass_fee_waiver: 20 });
    const other = await trialMember();
    await bankTransfer(other, { account_number: madeUp, bank_name: 'KBANK' });
    const [otherRow] = await withdrawalsOf(other);
    expect(otherRow).toMatchObject({ gogopass_fee_waiver: 20 });
  });

  it('given the fingerprint key is gone when the member corrects > then the new account cannot be checked and the waiver comes off (fail closed)', async () => {
    const member = await trialMember();
    await bankTransfer(member, {
      account_number: accountNumber(),
      bank_name: 'KBANK',
    });
    const [row] = await withdrawalsOf(member);
    await requestCorrection(row._id);
    const key = process.env.GOGOPASS_PAYOUT_FINGERPRINT_SECRET;
    delete process.env.GOGOPASS_PAYOUT_FINGERPRINT_SECRET;
    try {
      await correct(member, accountNumber());
    } finally {
      process.env.GOGOPASS_PAYOUT_FINGERPRINT_SECRET = key;
    }

    const [after] = await withdrawalsOf(member);
    expect(after).toMatchObject({
      status: 'pending',
      withdraw_fee_discount: 0,
      withdraw_fee_final: 30,
    });
    expect(after).not.toHaveProperty('gogopass_fee_waiver');
    await expect(claimsOf(member)).resolves.toEqual([]);
  });

  it('given a correction that keeps the same account under another spelling > then the waiver and the claim are unchanged', async () => {
    const member = await trialMember();
    const number = accountNumber();
    await bankTransfer(member, { account_number: number, bank_name: 'KBANK' });
    const [row] = await withdrawalsOf(member);
    const before = await claimsOf(member);
    await withdrawModel.collection.updateOne(
      { _id: row._id },
      {
        $set: {
          status: AWAITING_PAYOUT_DETAILS,
          payout_correction_fields: ['bank_name'],
        },
      },
    );

    await withdraws.correctPayoutDetails(member, {
      account_name: 'GoGoPass Member',
      account_number: number,
      bank_name: 'Kasikorn Bank',
    } as never);

    const [after] = await withdrawalsOf(member);
    expect(after).toMatchObject({
      bank_name: 'Kasikorn Bank',
      gogopass_fee_waiver: 20,
      withdraw_fee_final: 10,
    });
    const claims = await claimsOf(member);
    expect(claims.map((claim) => claim._id).sort()).toEqual(
      before.map((claim) => claim._id).sort(),
    );
  });

  it('given the ledger migration ran > then trial-claim lookups and releases by withdrawal walk the withdraw_id index', async () => {
    const db = connection.db!;
    const withdrawId = new Types.ObjectId();
    // The re-check on a payout correction, and the release on a rejection.
    const lookup = await db
      .collection(GOGOPASS_TRIAL_WAIVER_CLAIMS_COLLECTION)
      .find({ withdraw_id: withdrawId, kind: 'payout_account' })
      .explain('queryPlanner');
    const release = await db.command({
      explain: {
        delete: GOGOPASS_TRIAL_WAIVER_CLAIMS_COLLECTION,
        deletes: [{ q: { withdraw_id: withdrawId }, limit: 0 }],
      },
      verbosity: 'queryPlanner',
    });

    for (const explain of [lookup, release]) {
      const plan = JSON.stringify(explain.queryPlanner?.winningPlan);
      expect(plan).toContain('"stage":"IXSCAN"');
      expect(plan).toContain(
        '"indexName":"gogopass_trial_waiver_claims_withdraw"',
      );
      expect(plan).not.toContain('COLLSCAN');
    }
  });

  it('given a member whose net refunds reach 2 > then exactly one ops review alert, however many refunds or redeliveries follow', async () => {
    const member = await trialMember();
    const appUserId = appUserIds.get(member) as string;
    const refund = (n: number) => ({
      api_version: '1.0',
      event: {
        app_user_id: appUserId,
        cancel_reason: 'CUSTOMER_SUPPORT',
        currency: 'THB',
        environment: 'PRODUCTION',
        event_timestamp_ms: Date.now(),
        id: `e2e-refund-${RUN}-${n}`,
        original_transaction_id: `e2e-original-${RUN}`,
        period_type: 'NORMAL',
        price_in_purchased_currency: -49,
        product_id: MONTHLY,
        store: 'APP_STORE',
        transaction_id: `e2e-transaction-${RUN}-${n}`,
        type: 'CANCELLATION',
      },
    });
    const reviewAlerts = () =>
      connection
        .db!.collection('ops_alert_deliveries')
        .find({ event_key: 'ops.gogopass.refund_abuse_review' })
        .toArray();

    await expect(
      ledger.recordWebhookEvent(refund(1), new Date()),
    ).resolves.toBe('recorded');
    await expect(reviewAlerts()).resolves.toEqual([]);

    await expect(
      ledger.recordWebhookEvent(refund(2), new Date()),
    ).resolves.toBe('recorded');
    // A redelivered second refund, a third refund and concurrent retries.
    await Promise.all([
      ledger.recordWebhookEvent(refund(2), new Date()),
      ledger.recordWebhookEvent(refund(3), new Date()),
      ledger.recordWebhookEvent(refund(3), new Date()),
    ]);

    const alerts = await reviewAlerts();
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ status: 'sent' });
    expect(opsAlertEmail).toHaveBeenCalledTimes(1);
    const [email] = opsAlertEmail.mock.calls[0];
    expect(email.text).toContain(member);
    expect(email.text).not.toContain(appUserId);
    expect(email.text).not.toContain('e2e-transaction');
  });
});
