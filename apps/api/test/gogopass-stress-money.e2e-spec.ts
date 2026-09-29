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
  GOGOPASS_BILLING_LEDGER_COLLECTION,
  GOGOPASS_BILLING_LEDGER_REQUIRED_INDEXES,
  GOGOPASS_BILLING_LEDGER_SUPPORT_INDEXES,
} from '../src/customer-billing/gogopass-billing-ledger.contract';
import { GoGoPassBillingLedgerService } from '../src/customer-billing/gogopass-billing-ledger.service';
import { GOGOPASS_REQUIRED_INDEXES } from '../src/customer-billing/gogopass-index.contract';
import { GoGoPassIndexReadinessService } from '../src/customer-billing/gogopass-index-readiness.service';
import { GoGoPassReconciliationService } from '../src/customer-billing/gogopass-reconciliation.service';
import { GOGOPASS_TRIAL_WAIVER_CLAIMS_COLLECTION } from '../src/customer-billing/gogopass-trial-benefit.policy';
import { RevenueCatEntitlementRefreshService } from '../src/customer-billing/revenuecat-entitlement-refresh.service';
import { RevenueCatWebhookService } from '../src/customer-billing/revenuecat-webhook.service';
import { REVENUECAT_OPTIONS } from '../src/customer-billing/revenuecat.types';
import {
  GoGoPassBillingEvent,
  GoGoPassBillingEventSchema,
} from '../src/customer-billing/schemas/gogopass-billing-ledger.schema';
import {
  GoGoPassEnrollmentPermit,
  GoGoPassEnrollmentPermitSchema,
} from '../src/customer-billing/schemas/gogopass-enrollment-permit.schema';
import {
  RevenueCatWebhookInbox,
  RevenueCatWebhookInboxSchema,
} from '../src/customer-billing/schemas/revenuecat-webhook-inbox.schema';
import { InvolveService } from '../src/involve/involve.service';
import { MarketAvailabilityService } from '../src/market-availability/market-availability.service';
import { NotificationService } from '../src/notification/notification.service';
import { GoGoPassTrialReminderService } from '../src/notification/gogopass-trial-reminder.service';
import {
  NotificationDelivery,
  NotificationDeliverySchema,
} from '../src/notification/schemas/notification-delivery.schema';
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
import {
  applyRequiredIndexes,
  DAY,
  FakeRevenueCat,
  MONTHLY,
  rcEvent,
  signedDelivery,
  stressRevenueCatOptions,
  type StressPlan,
} from './gogopass-stress.fixtures';

/**
 * GoGoPass money paths under stress on a REAL replica set: the real withdraw
 * transaction, trial waiver claims, signed refund webhooks through the real
 * ledger writer, the daily reconciliation over hundreds of members, and the
 * query plans of every per-request read, captured by the Mongo profiler from
 * the production code itself (not from hand-copied filters). Production
 * indexes are built by the real migrations.
 *
 * Runs only when MONGO_URI is set:
 *   MONGO_URI='mongodb://127.0.0.1:27017/gogopass_stress?replicaSet=rs0' \
 *     npm run test:e2e -w gogocash-api -- gogopass-stress-money
 */
const MONGO_URI = process.env.MONGO_URI;
const suite = MONGO_URI ? describe : describe.skip;

const RUN = `${Date.now()}_${process.pid}`;
const scoped = (name: string) => `${name}_stress_money_${RUN}`;
const MINUTE = 60 * 1_000;
const HOUR = 60 * MINUTE;
const ATTEMPTS_COLLECTION = 'gogopass_purchase_attempts';
const APP_NAME = `gogopass-stress-money-${RUN}`;
const SCOPED_COLLECTIONS = [
  'users',
  'withdraws',
  'feerates',
  'gogopass_benefit_redemptions',
  'memberships',
  'membershiptiers',
  'gogopass_enrollment_permits',
  'quests',
  'revenuecat_webhook_inbox',
  'gogopass_billing_events',
  'notificationdeliveries',
];

const moneyEnv = {
  GOGOPASS_BILLING_LEDGER_ENABLED: 'true',
  GOGOPASS_PAYOUT_FINGERPRINT_SECRET: `stress-only-fingerprint-key-${'m'.repeat(16)}`,
  GOGOPASS_TRIAL_BENEFIT_POLICY: undefined,
};

/** A fresh bank account number per call, unique within and across runs. */
const ACCOUNT_BASE = Date.now() % 1e8;
let accounts = 0;
function accountNumber(): string {
  accounts += 1;
  return String(ACCOUNT_BASE * 100 + accounts).padStart(10, '0');
}

function activePlan(overrides: Partial<StressPlan> = {}): StressPlan {
  const now = Date.now();
  return {
    expiresAt: new Date(now + 25 * DAY),
    originalPurchaseAt: new Date(now - 5 * DAY),
    periodType: 'normal',
    productId: MONTHLY,
    purchasedAt: new Date(now - 5 * DAY),
    ...overrides,
  };
}

suite('GoGoPass money stress — real Mongo', () => {
  let connection: mongoose.Connection;
  let userModel: Model<User>;
  let membershipModel: Model<Membership>;
  let withdrawModel: Model<Withdraw>;
  let ledgerModel: Model<GoGoPassBillingEvent>;
  let reconLedgerModel: Model<GoGoPassBillingEvent>;
  let permitModel: Model<GoGoPassEnrollmentPermit>;
  let redemptionModel: Model<GoGoPassBenefitRedemption>;
  let entitlements: CustomerEntitlementService;
  let webhooks: RevenueCatWebhookService;
  let withdraws: WithdrawService;
  const savedEnv: Record<string, string | undefined> = {};
  const members: Types.ObjectId[] = [];
  const reviewerId = new Types.ObjectId();
  const options = stressRevenueCatOptions({
    reviewSandboxUserIds: [reviewerId.toHexString()],
  });
  const rc = new FakeRevenueCat(options.entitlementId);
  const readiness = { assertReady: jest.fn().mockResolvedValue(undefined) };
  const opsAlerts = { dispatch: jest.fn().mockResolvedValue(undefined) };

  async function member(
    plan: StressPlan | null,
    id = new Types.ObjectId(),
  ): Promise<{ appUserId: string; id: string }> {
    const appUserId = randomUUID();
    members.push(id);
    await userModel.collection.insertOne({
      _id: id,
      market: 'TH',
      revenuecat_app_user_id: appUserId,
      username: `gogopass-stress-money-${RUN}`,
    });
    rc.set(appUserId, plan);
    if (plan) await entitlements.sync(id.toHexString());
    return { appUserId, id: id.toHexString() };
  }

  function bankTransfer(
    userId: string,
    account: { account_number: string; bank_name: string },
  ) {
    return withdraws.createBankTransfer(
      {
        account_name: 'GoGoPass Member',
        amount_net: 500,
        currency: 'THB',
        ...account,
      } as never,
      userId,
      `gogopass-stress-${randomUUID()}`,
    );
  }

  function withdrawalsOf(userId: string) {
    return withdrawModel
      .find({ user_id: new Types.ObjectId(userId) })
      .sort({ _id: 1 })
      .lean()
      .exec();
  }

  function trialClaims(userIds: string[]) {
    return connection
      .db!.collection(GOGOPASS_TRIAL_WAIVER_CLAIMS_COLLECTION)
      .find({ user_id: { $in: userIds.map((id) => new Types.ObjectId(id)) } })
      .toArray();
  }

  beforeAll(async () => {
    for (const [key, value] of Object.entries(moneyEnv)) {
      savedEnv[key] = process.env[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    connection = await mongoose
      // The app name scopes the profiler reads below to this suite's own
      // operations, even while other suites share the database.
      .createConnection(MONGO_URI as string, {
        appName: APP_NAME,
        autoIndex: false,
      })
      .asPromise();
    // Transactions do not create collections reliably under contention.
    for (const name of [
      ...SCOPED_COLLECTIONS.map(scoped),
      GOGOPASS_TRIAL_WAIVER_CLAIMS_COLLECTION,
      GOGOPASS_BILLING_LEDGER_COLLECTION,
    ]) {
      await connection
        .db!.createCollection(name)
        .catch((error: { codeName?: string }) => {
          if (error?.codeName !== 'NamespaceExists') throw error;
        });
    }
    await applyRequiredIndexes(connection, GOGOPASS_REQUIRED_INDEXES, scoped);
    // Reconciliation reads a run-scoped ledger (so no other run's rows count);
    // the trial policy reads the ledger by its fixed name.
    await applyRequiredIndexes(
      connection,
      [
        ...GOGOPASS_BILLING_LEDGER_REQUIRED_INDEXES,
        ...GOGOPASS_BILLING_LEDGER_SUPPORT_INDEXES,
      ],
      scoped,
    );
    // The production ledger indexes stay on the shared collection afterwards:
    // dropping them would race any other suite using it.
    await applyRequiredIndexes(
      connection,
      GOGOPASS_BILLING_LEDGER_REQUIRED_INDEXES,
      (name) => name,
    );

    userModel = connection.model(User.name, UserSchema, scoped('users'));
    membershipModel = connection.model(
      Membership.name,
      MembershipSchema,
      scoped('memberships'),
    );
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
      scoped('gogopass_benefit_redemptions'),
    );
    const tierModel = connection.model(
      MembershipTier.name,
      MembershipTierSchema,
      scoped('membershiptiers'),
    );
    permitModel = connection.model(
      GoGoPassEnrollmentPermit.name,
      GoGoPassEnrollmentPermitSchema,
      scoped('gogopass_enrollment_permits'),
    );
    const inboxModel = connection.model(
      RevenueCatWebhookInbox.name,
      RevenueCatWebhookInboxSchema,
      scoped('revenuecat_webhook_inbox'),
    );
    ledgerModel = connection.model(
      GoGoPassBillingEvent.name,
      GoGoPassBillingEventSchema,
      GOGOPASS_BILLING_LEDGER_COLLECTION,
    );
    reconLedgerModel = connection.model(
      `${GoGoPassBillingEvent.name}Reconciliation`,
      GoGoPassBillingEventSchema,
      scoped('gogopass_billing_events'),
    );
    await tierModel.collection.insertOne({
      _id: new Types.ObjectId(options.tierId),
      is_active: true,
      name: 'GoGoPass',
    });
    await feeRateModel.collection.insertOne({
      fee_withdraw_thb: 30,
      fee_withdraw_usd: 1,
      minimum_withdraw_thb: 100,
      minimum_withdraw_usd: 5,
    });

    entitlements = new CustomerEntitlementService(
      userModel,
      tierModel,
      membershipModel,
      permitModel,
      connection.model(Quest.name, QuestSchema, scoped('quests')),
      { enabled: false } as never,
      rc,
      options,
      readiness as never,
      { publicAdmissionEnabled: true, salesOpen: true },
    );
    webhooks = new RevenueCatWebhookService(
      inboxModel,
      entitlements,
      options,
      readiness as never,
      new GoGoPassBillingLedgerService(ledgerModel, userModel, {
        ledgerMode: 'shadow',
        reconciliationEnabled: false,
      }),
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
        { provide: REVENUECAT_OPTIONS, useValue: options },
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
    // Balance aggregation is covered by withdraw-balance.e2e-spec.ts.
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
      await db.command({ profile: 0 }).catch(() => undefined);
      await db
        .collection('system.profile')
        .drop()
        .catch(() => undefined);
      for (const name of SCOPED_COLLECTIONS) {
        await db
          .collection(scoped(name))
          .drop()
          .catch(() => undefined);
      }
      await db
        .collection(ATTEMPTS_COLLECTION)
        .deleteMany({ _id: { $in: members } } as never);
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

  it('given 6 trial accounts racing withdrawals to one payout bank account > then exactly one gets the trial waiver and exactly one account claim exists', async () => {
    const racers = await Promise.all(
      Array.from({ length: 6 }, () =>
        member(activePlan({ periodType: 'trial' })),
      ),
    );
    const number = accountNumber();

    const outcomes = await Promise.allSettled(
      racers.map(({ id }) =>
        bankTransfer(id, { account_number: number, bank_name: 'SCB' }),
      ),
    );

    expect(outcomes.map((outcome) => outcome.status)).toEqual(
      racers.map(() => 'fulfilled'),
    );
    const rows = (
      await Promise.all(racers.map(({ id }) => withdrawalsOf(id)))
    ).flat();
    expect(rows).toHaveLength(racers.length);
    expect(rows.filter((row) => row.gogopass_fee_waiver === 20)).toHaveLength(
      1,
    );
    expect(
      rows.map((row) => row.withdraw_fee_final).sort((a, b) => a - b),
    ).toEqual([10, 30, 30, 30, 30, 30]);
    const claims = await trialClaims(racers.map(({ id }) => id));
    expect(
      claims.filter((claim) => claim.kind === 'payout_account'),
    ).toHaveLength(1);
    expect(claims.filter((claim) => claim.kind === 'member')).toHaveLength(1);
    expect(JSON.stringify(claims)).not.toContain(number);
    // The redemption carries exact integer satang beside the legacy floats.
    await expect(
      redemptionModel
        .find({
          user_id: { $in: racers.map(({ id }) => new Types.ObjectId(id)) },
        })
        .lean(),
    ).resolves.toEqual([
      expect.objectContaining({
        base_fee_minor: 3_000,
        discount_minor: 2_000,
        final_fee_minor: 1_000,
        slot: 1,
      }),
    ]);
  }, 90_000);

  it('given one trial member firing 4 withdrawals to 4 different bank accounts at once > then at most one trial waiver is granted and every refusal is a clean conflict', async () => {
    const trial = await member(activePlan({ periodType: 'trial' }));

    const outcomes = await Promise.allSettled(
      Array.from({ length: 4 }, () =>
        bankTransfer(trial.id, {
          account_number: accountNumber(),
          bank_name: 'KBANK',
        }),
      ),
    );

    for (const outcome of outcomes) {
      if (outcome.status === 'rejected') {
        expect(outcome.reason).toMatchObject({ status: 409 });
      }
    }
    const rows = await withdrawalsOf(trial.id);
    expect(rows.length).toBeGreaterThanOrEqual(1);
    expect(
      rows.filter((row) => row.gogopass_fee_waiver !== undefined),
    ).toHaveLength(1);
    await expect(
      redemptionModel.countDocuments({ user_id: new Types.ObjectId(trial.id) }),
    ).resolves.toBe(1);
  }, 90_000);

  it('given a paid member firing 5 withdrawals at once > then exactly the 2 monthly waivers are granted, in slots 1 and 2', async () => {
    const paid = await member(activePlan());

    const outcomes = await Promise.allSettled(
      Array.from({ length: 5 }, () =>
        bankTransfer(paid.id, {
          account_number: accountNumber(),
          bank_name: 'KTB',
        }),
      ),
    );

    for (const outcome of outcomes) {
      if (outcome.status === 'rejected') {
        expect(outcome.reason).toMatchObject({ status: 409 });
      }
    }
    const rows = await withdrawalsOf(paid.id);
    const waived = rows.filter((row) => row.gogopass_fee_waiver === 20);
    expect(waived.map((row) => row.gogopass_benefit_slot).sort()).toEqual([
      1, 2,
    ]);
    expect(
      rows
        .filter((row) => row.gogopass_fee_waiver === undefined)
        .every((row) => row.withdraw_fee_final === 30),
    ).toBe(true);
    await expect(
      redemptionModel.countDocuments({ user_id: new Types.ObjectId(paid.id) }),
    ).resolves.toBe(2);
  }, 90_000);

  it('given refunds arriving as signed webhooks > then one refund (even redelivered) keeps the trial waiver, the second refund bars it on the status and the withdrawal, and a reversal lifts the bar', async () => {
    const trial = await member(activePlan({ periodType: 'trial' }));
    const refund = (transaction: string, type = 'CANCELLATION') =>
      webhooks.handle(
        signedDelivery(
          options,
          rcEvent(trial.appUserId, type, {
            cancel_reason: 'CUSTOMER_SUPPORT',
            price_in_purchased_currency: type === 'CANCELLATION' ? -49 : 49,
            product_id: MONTHLY,
            transaction_id: `stress-${RUN}-${transaction}`,
          }),
        ),
      );
    const allowance = async () =>
      (await entitlements.getSubscriptionStatus(trial.id))
        .trialFeeWaiverAllowance;

    await expect(allowance()).resolves.toBe(1);
    await expect(refund('refund-a')).resolves.toMatchObject({
      status: 'processed',
    });
    // RevenueCat re-sends the same refund under a new event id.
    await expect(refund('refund-a')).resolves.toMatchObject({
      status: 'processed',
    });
    await expect(allowance()).resolves.toBe(1);

    await refund('refund-b');
    await expect(allowance()).resolves.toBe(0);
    await bankTransfer(trial.id, {
      account_number: accountNumber(),
      bank_name: 'BBL',
    });
    const [barred] = await withdrawalsOf(trial.id);
    expect(barred).toMatchObject({ withdraw_fee_final: 30 });
    expect(barred).not.toHaveProperty('gogopass_fee_waiver');

    await refund('refund-b', 'REFUND_REVERSED');
    await expect(allowance()).resolves.toBe(1);
    const ledger = await ledgerModel.collection
      .find({ user_id: new Types.ObjectId(trial.id) })
      .toArray();
    expect(
      ledger.map((row) => `${row.event_type}:${row.price_minor}`).sort(),
    ).toEqual(['refund:-4900', 'refund:-4900', 'refund_reversed:4900']);
  }, 90_000);

  it('given an allowlisted App Review account with an active sandbox purchase > then the withdrawal preview and the bank transfer grant no waiver', async () => {
    const reviewer = await member(
      activePlan({ environment: 'sandbox' }),
      reviewerId,
    );
    await expect(
      entitlements.getSubscriptionStatus(reviewer.id),
    ).resolves.toMatchObject({ benefits: { active: false }, isActive: true });

    const preview = await withdraws.previewWithdrawFee(
      { amount: 500, currency: 'THB', method: 'bank_transfer' } as never,
      reviewer.id,
    );
    expect(preview).not.toHaveProperty('gogopass_waiver');
    expect(preview).toMatchObject({ final_fee: 30 });
    await bankTransfer(reviewer.id, {
      account_number: accountNumber(),
      bank_name: 'KTB',
    });
    const [row] = await withdrawalsOf(reviewer.id);
    expect(row).toMatchObject({ withdraw_fee_final: 30 });
    expect(row).not.toHaveProperty('gogopass_fee_waiver');
  }, 60_000);

  it('given 250 healthy members and 3 mismatches > then the daily reconciliation finds all 3, alerts once per kind, and a second run the same day alerts nothing; the hourly refresh re-verifies stale members', async () => {
    const reconciliation = new GoGoPassReconciliationService(
      reconLedgerModel,
      membershipModel,
      userModel,
      entitlements,
      rc,
      options,
      { ledgerMode: 'shadow', reconciliationEnabled: true },
      opsAlerts as never,
    );
    const now = new Date();
    const settled = new Date(now.getTime() - 2 * HOUR);
    const ledgerRow = (appUserId: string, n: string, type = 'initial') => ({
      app_user_id: appUserId,
      currency: 'THB',
      environment: 'production',
      event_id: `stress-${RUN}-${n}`,
      event_type: type,
      expires_at: new Date(now.getTime() + 25 * DAY),
      observed_at: settled,
      price_minor: 4_900,
      product_id: MONTHLY,
      provider: 'revenuecat',
      provider_event_type: type === 'initial' ? 'INITIAL_PURCHASE' : 'RENEWAL',
      received_at: settled,
      store: 'app_store',
      store_transaction_id: `stress-${RUN}-tx-${n}`,
      verification: 'reported',
    });

    const healthy = Array.from({ length: 250 }, () => ({
      appUserId: randomUUID(),
      id: new Types.ObjectId(),
    }));
    members.push(...healthy.map(({ id }) => id));
    await userModel.collection.insertMany(
      healthy.map(({ appUserId, id }) => ({
        _id: id,
        market: 'TH',
        revenuecat_app_user_id: appUserId,
        username: `gogopass-stress-money-${RUN}`,
      })),
    );
    for (const { appUserId } of healthy) rc.set(appUserId, activePlan());
    for (let offset = 0; offset < healthy.length; offset += 25) {
      await Promise.all(
        healthy
          .slice(offset, offset + 25)
          .map(({ id }) => entitlements.sync(id.toHexString())),
      );
    }
    await reconLedgerModel.insertMany(
      healthy.map(({ appUserId }, index) =>
        ledgerRow(appUserId, `healthy-${index}`),
      ),
    );

    // 1. Paid at the store, never recorded.
    const unrecorded = await member(null);
    rc.set(unrecorded.appUserId, activePlan({ purchasedAt: settled }));
    await reconLedgerModel.create(
      ledgerRow(unrecorded.appUserId, 'unrecorded') as never,
    );
    // 2. Recorded once, expired, and the renewal was missed.
    const missedRenewal = await member(
      activePlan({ expiresAt: new Date(now.getTime() + DAY) }),
    );
    rc.set(
      missedRenewal.appUserId,
      activePlan({ expiresAt: new Date(now.getTime() - DAY) }),
    );
    await entitlements.sync(missedRenewal.id);
    rc.set(missedRenewal.appUserId, activePlan({ purchasedAt: settled }));
    await reconLedgerModel.create(
      ledgerRow(missedRenewal.appUserId, 'missed-renewal', 'renewal') as never,
    );
    // 3. A member RevenueCat no longer pays for, unverified for 30 hours.
    const unpaid = await member(activePlan());
    rc.set(unpaid.appUserId, null);
    await membershipModel.collection.updateOne(
      { user_id: new Types.ObjectId(unpaid.id) },
      { $set: { last_verified_at: new Date(now.getTime() - 30 * HOUR) } },
    );

    const first = await reconciliation.runReconciliation(now);

    expect(first).toMatchObject({
      memberNotPaid: { deferred: 0, expired: 1, scanned: 1, unresolved: 0 },
      paidNotMember: { checked: 2, deferred: 0, healed: 2, unresolved: 0 },
    });
    expect(opsAlerts.dispatch).toHaveBeenCalledTimes(2);
    expect(
      opsAlerts.dispatch.mock.calls.map(([input]) => [
        input.event,
        input.batchSize,
      ]),
    ).toEqual(
      expect.arrayContaining([
        ['ops.gogopass.paid_not_member', 2],
        ['ops.gogopass.member_not_paid', 1],
      ]),
    );
    for (const healed of [unrecorded, missedRenewal]) {
      await expect(
        entitlements.getSubscriptionStatus(healed.id),
      ).resolves.toMatchObject({ isActive: true });
    }
    await expect(
      entitlements.getSubscriptionStatus(unpaid.id),
    ).resolves.toMatchObject({ isActive: false });

    const second = await reconciliation.runReconciliation(
      new Date(now.getTime() + MINUTE),
    );
    expect(second).toMatchObject({
      memberNotPaid: { expired: 0, scanned: 0 },
      paidNotMember: { checked: 0, healed: 0 },
    });
    expect(opsAlerts.dispatch).toHaveBeenCalledTimes(2);

    // The hourly refresh re-verifies memberships older than 6 hours.
    const stale = healthy.slice(0, 30).map(({ id }) => id);
    await membershipModel.collection.updateMany(
      { user_id: { $in: stale } },
      { $set: { last_verified_at: new Date(now.getTime() - 7 * HOUR) } },
    );
    const refresh = new RevenueCatEntitlementRefreshService(
      membershipModel,
      permitModel,
      entitlements,
      options,
    );
    await expect(refresh.runRefresh(now)).resolves.toMatchObject({
      failed: 0,
      scanned: stale.length,
      succeeded: stale.length,
    });
    await expect(
      membershipModel.countDocuments({
        last_verified_at: { $lt: new Date(now.getTime() - 6 * HOUR) },
        user_id: { $in: stale },
      }),
    ).resolves.toBe(0);
  }, 150_000);

  it('given the batch jobs (hourly refresh, hourly trial reminder, daily reconciliation) > then the profiler shows every GoGoPass read index-served', async () => {
    const reminders = new GoGoPassTrialReminderService(
      membershipModel,
      connection.model(
        NotificationDelivery.name,
        NotificationDeliverySchema,
        scoped('notificationdeliveries'),
      ),
      { dispatch: jest.fn().mockResolvedValue({ status: 'sent' }) } as never,
      options,
    );
    const refresh = new RevenueCatEntitlementRefreshService(
      membershipModel,
      permitModel,
      entitlements,
      options,
    );
    const reconciliation = new GoGoPassReconciliationService(
      reconLedgerModel,
      membershipModel,
      userModel,
      entitlements,
      rc,
      options,
      { ledgerMode: 'shadow', reconciliationEnabled: true },
      { dispatch: jest.fn().mockResolvedValue(undefined) } as never,
    );
    const pipelines: Array<{ model: Model<unknown>; pipeline: unknown[] }> = [];
    const spies = (
      [reconLedgerModel, membershipModel] as Array<Model<unknown>>
    ).map((model) => {
      const aggregate = model.aggregate.bind(model);
      return jest.spyOn(model, 'aggregate').mockImplementation(((
        pipeline: unknown[],
      ) => {
        pipelines.push({ model, pipeline });
        return aggregate(pipeline as never);
      }) as never);
    });
    // A few members unverified for 30 hours, so the member-not-paid join runs
    // (again before the explain below: the run itself re-verifies them).
    const stale = await membershipModel
      .find({ source: 'revenuecat', status: 'active' })
      .select('_id')
      .limit(3)
      .lean();
    const markStale = () =>
      membershipModel.collection.updateMany(
        { _id: { $in: stale.map((row) => row._id) } },
        { $set: { last_verified_at: new Date(Date.now() - 30 * HOUR) } },
      );
    await markStale();
    // Noon in Bangkok today: inside the reminder's sending hours.
    const noon = new Date();
    noon.setUTCHours(5, 0, 0, 0);
    const db = connection.db!;
    await db.command({ profile: 0 });
    await db
      .collection('system.profile')
      .drop()
      .catch(() => undefined);
    await db.command({ profile: 2 });
    try {
      await reconciliation.runReconciliation(new Date());
      await refresh.runRefresh(new Date());
      await reminders.runReminders(noon, {
        GOGOPASS_TRIAL_REMINDER_ENABLED: 'true',
      });
    } finally {
      await db.command({ profile: 0 });
      for (const spy of spies) spy.mockRestore();
    }

    // Both reconciliation $lookups join through an index, never a scan per
    // candidate (which would be quadratic in the number of subscribers).
    expect(pipelines).toHaveLength(2);
    await markStale();
    for (const { model, pipeline } of pipelines) {
      const explain = (await model.collection
        .aggregate(pipeline as never[], { allowDiskUse: true })
        .explain('executionStats')) as {
        stages?: Array<Record<string, unknown>>;
      };
      const lookups = (explain.stages ?? []).filter(
        (stage) => '$lookup' in stage,
      );
      expect(lookups).toHaveLength(1);
      expect(lookups[0]).toMatchObject({ collectionScans: 0 });
      expect(lookups[0].indexesUsed).toEqual([expect.any(String)]);
    }

    // Per-member permit reads inside each re-sync hit a collection bounded at
    // 100 documents (see the per-request test); only the refresh's own
    // purchase-started scan over it is judged here.
    const permits = `${db.databaseName}.${scoped('gogopass_enrollment_permits')}`;
    const namespaces = [
      scoped('memberships'),
      scoped('gogopass_billing_events'),
    ].map((name) => `${db.databaseName}.${name}`);
    const plans = (
      await db
        .collection('system.profile')
        .find({
          appName: APP_NAME,
          ns: { $in: [...namespaces, permits] },
          planSummary: { $exists: true },
        })
        .project({ command: 1, ns: 1, planSummary: 1 })
        .toArray()
    )
      .filter(
        (entry) =>
          entry.ns !== permits ||
          JSON.stringify(entry.command).includes('purchase_started'),
      )
      .map((entry) => ({
        command: Object.keys(entry.command ?? {})[0],
        ns: String(entry.ns).split('.').slice(1).join('.'),
        plan: String(entry.planSummary),
      }));
    expect(plans.length).toBeGreaterThanOrEqual(3);
    expect(plans.filter((entry) => entry.plan.includes('COLLSCAN'))).toEqual(
      [],
    );
  }, 90_000);

  it('given the per-request GoGoPass reads (webhook, status, trial withdrawal) > then the Mongo profiler shows no collection scan on any growing collection', async () => {
    const buyer = await member(null);
    const trial = await member(activePlan({ periodType: 'trial' }));
    const db = connection.db!;
    await db.command({ profile: 0 });
    await db
      .collection('system.profile')
      .drop()
      .catch(() => undefined);
    await db.command({ profile: 2 });
    try {
      rc.set(buyer.appUserId, activePlan({ purchasedAt: new Date() }));
      await webhooks.handle(
        signedDelivery(
          options,
          rcEvent(buyer.appUserId, 'INITIAL_PURCHASE', {
            expiration_at_ms: Date.now() + 30 * DAY,
            price_in_purchased_currency: 49,
            product_id: MONTHLY,
            purchased_at_ms: Date.now(),
            transaction_id: `stress-${RUN}-profiled-1`,
          }),
        ),
      );
      await entitlements.getSubscriptionStatus(trial.id);
      await bankTransfer(trial.id, {
        account_number: accountNumber(),
        bank_name: 'KBANK',
      });
    } finally {
      await db.command({ profile: 0 });
    }

    // GoGoPass-owned reads only. The permit collection is bounded at 100
    // documents (one per pilot seat: `slot` is unique and capped at 100), so a
    // scan there cannot grow. Withdrawal-row reads belong to the withdraw
    // flow, whose indexes this suite does not build; on `users` only the
    // GoGoPass identity lookup is judged (the rest are primary-key reads).
    const namespace = (name: string) => `${db.databaseName}.${name}`;
    const gogopassOwned = [
      scoped('memberships'),
      scoped('gogopass_benefit_redemptions'),
      scoped('revenuecat_webhook_inbox'),
      GOGOPASS_BILLING_LEDGER_COLLECTION,
      GOGOPASS_TRIAL_WAIVER_CLAIMS_COLLECTION,
      ATTEMPTS_COLLECTION,
    ].map(namespace);
    const profiled = (
      await db
        .collection('system.profile')
        .find({
          appName: APP_NAME,
          ns: { $in: [...gogopassOwned, namespace(scoped('users'))] },
          planSummary: { $exists: true },
        })
        .project({ command: 1, ns: 1, op: 1, planSummary: 1 })
        .toArray()
    ).filter(
      (entry) =>
        gogopassOwned.includes(String(entry.ns)) ||
        JSON.stringify(entry.command).includes('revenuecat_app_user_id'),
    );
    expect(profiled.length).toBeGreaterThan(10);
    const described = profiled.map((entry) => {
      const filter = (entry.command?.filter ??
        entry.command?.query ??
        entry.command?.pipeline?.[0]?.$match ??
        {}) as Record<string, unknown>;
      return {
        filter,
        ns: String(entry.ns).split('.').slice(1).join('.'),
        op: String(entry.op),
        plan: String(entry.planSummary),
      };
    });
    // No collection scan on a growing collection...
    expect(
      described.filter((entry) => entry.plan.includes('COLLSCAN')),
    ).toEqual([]);
    // ...and a read scoped to one member walks a member-keyed index, never an
    // index that scans every member's rows of one type (refunds, say).
    const memberKeyed = /(IXSCAN|COUNT_SCAN) \{ user_id: 1/;
    expect(
      described.filter(
        (entry) => 'user_id' in entry.filter && !memberKeyed.test(entry.plan),
      ),
    ).toEqual([]);
  }, 60_000);
});
