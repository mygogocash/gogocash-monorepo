import { ConflictException } from '@nestjs/common';
import { NOTIFICATION_ACTIVITY_CHANNEL } from '@gogocash/contracts';
import { randomUUID } from 'node:crypto';
import mongoose, { Types } from 'mongoose';
import type { Model } from 'mongoose';

import {
  MembershipTier,
  MembershipTierSchema,
} from '../src/admin/membership/schemas/membership-tier.schema';
import {
  Membership,
  MembershipSchema,
} from '../src/admin/membership/schemas/membership.schema';
import { CustomerEntitlementService } from '../src/customer-billing/customer-entitlement.service';
import { GOGOPASS_BILLING_LEDGER_COLLECTION } from '../src/customer-billing/gogopass-billing-ledger.contract';
import { GOGOPASS_TRIAL_WAIVER_CLAIMS_COLLECTION } from '../src/customer-billing/gogopass-trial-benefit.policy';
import { mapRevenueCatSubscriber } from '../src/customer-billing/revenuecat-entitlement.mapper';
import type { RevenueCatOptions } from '../src/customer-billing/revenuecat.types';
import {
  GoGoPassEnrollmentPermit,
  GoGoPassEnrollmentPermitSchema,
} from '../src/customer-billing/schemas/gogopass-enrollment-permit.schema';
import { GOGOPASS_TRIAL_REMINDER_EVENT } from '../src/notification/gogopass-trial-reminder.policy';
import { GoGoPassTrialReminderService } from '../src/notification/gogopass-trial-reminder.service';
import { notificationDeliveryIdempotencyKey } from '../src/notification/notification.service';
import {
  NotificationDelivery,
  NotificationDeliverySchema,
} from '../src/notification/schemas/notification-delivery.schema';
import { Quest, QuestSchema } from '../src/point/schemas/quest.schema';
import { User, UserSchema } from '../src/user/schemas/user.schema';

/**
 * GoGoPass entitlement wiring against a real replica set, end to end through
 * the REAL RevenueCat mapper, projection, status and trial reminder job. The
 * reminder reads the Membership row the projection wrote (never a hand-built
 * row), which is exactly the gap that let the reminder select nothing.
 *
 * RevenueCat itself is a fake at the provider boundary that serves v1
 * subscriber payloads; everything below it is production code.
 *
 * Runs only when MONGO_URI is set, for example:
 *   MONGO_URI='mongodb://127.0.0.1:27017/gogopass_stress?replicaSet=rs0' \
 *     npm run test:e2e -w gogocash-api -- gogopass-entitlement.e2e
 * Scoped collections are dropped afterwards. The fixed-name collections the
 * code owns (attempt locks, trial claims, billing ledger) are cleaned by this
 * run's member ids only.
 */
const MONGO_URI = process.env.MONGO_URI;
const suite = MONGO_URI ? describe : describe.skip;

const RUN = `${Date.now()}_${process.pid}`;
const scoped = (name: string) => `${name}_entitlement_e2e_${RUN}`;
const MINUTE = 60 * 1_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const BANGKOK_OFFSET = 7 * HOUR;
const MONTHLY = 'gogopass_monthly_thb_v2';
const ANNUAL = 'gogopass_annual_thb_v2';
const ATTEMPTS_COLLECTION = 'gogopass_purchase_attempts';

const trialEnv = {
  GOGOPASS_BILLING_LEDGER_ENABLED: 'true',
  // Test-only key: the trial policy fails closed without one.
  GOGOPASS_PAYOUT_FINGERPRINT_SECRET: `e2e-only-fingerprint-key-${'x'.repeat(16)}`,
  GOGOPASS_TRIAL_BENEFIT_POLICY: undefined,
};

const revenueCatOptions: RevenueCatOptions = {
  acceptedEnvironment: 'production',
  apiBaseUrl: 'https://api.revenuecat.com/v1',
  apiKey: 'e2e-only',
  enabled: true,
  entitlementId: 'gogopass',
  pilotUserIds: [],
  productIds: [ANNUAL, MONTHLY],
  purchaseOpensAt: null,
  restoreBehavior: 'keep_original',
  tierId: new Types.ObjectId().toHexString(),
  webhookAuthorization: 'Bearer e2e-only',
  webhookHmacSecret: 'e2e-only',
};

type Plan = {
  expiresAt: Date;
  originalPurchaseAt: Date;
  periodType: 'normal' | 'trial';
  productId: string;
  purchasedAt: Date;
};

/** Strictly increasing `request_date_ms`, so every pull passes the fence. */
let observations = 0;

/** A RevenueCat v1 `GET /subscribers` body for one plan, or none. */
function subscriberPayload(appUserId: string, plan: Plan | null) {
  const observedAt = Date.now() + ++observations;
  if (!plan) {
    return {
      request_date_ms: observedAt,
      subscriber: {
        entitlements: {},
        original_app_user_id: appUserId,
        subscriptions: {},
      },
    };
  }
  return {
    request_date_ms: observedAt,
    subscriber: {
      entitlements: {
        gogopass: {
          expires_date: plan.expiresAt.toISOString(),
          product_identifier: plan.productId,
          purchase_date: plan.purchasedAt.toISOString(),
        },
      },
      management_url: 'https://apps.apple.com/account/subscriptions',
      original_app_user_id: appUserId,
      subscriptions: {
        [plan.productId]: {
          billing_issues_detected_at: null,
          expires_date: plan.expiresAt.toISOString(),
          is_sandbox: false,
          original_purchase_date: plan.originalPurchaseAt.toISOString(),
          // RevenueCat's raw spelling; the mapper normalizes it.
          period_type: plan.periodType,
          purchase_date: plan.purchasedAt.toISOString(),
          store: 'app_store',
          unsubscribe_detected_at: null,
        },
      },
    },
  };
}
/**
 * A reminder tick inside the 09:00-21:00 Bangkok sending hours and less than
 * 24 hours after the projection (the reminder refuses a stale row).
 */
function reminderTickAfter(from: Date): Date {
  const bangkok = from.getTime() + BANGKOK_OFFSET;
  const hour = Math.floor((bangkok % DAY) / HOUR);
  if (hour >= 9 && hour < 20) return new Date(from.getTime() + MINUTE);
  const nextMorning =
    Math.floor(bangkok / DAY) * DAY + (hour >= 20 ? DAY : 0) + 9.5 * HOUR;
  return new Date(nextMorning - BANGKOK_OFFSET);
}

suite('GoGoPass entitlement wiring — real Mongo', () => {
  let connection: mongoose.Connection;
  let userModel: Model<User>;
  let membershipModel: Model<Membership>;
  let deliveryModel: Model<NotificationDelivery>;
  let service: CustomerEntitlementService;
  let reminders: GoGoPassTrialReminderService;
  const savedEnv: Record<string, string | undefined> = {};
  const plans = new Map<string, Plan | null>();
  const provider = {
    getEntitlement: jest.fn(async (appUserId: string) =>
      mapRevenueCatSubscriber(
        subscriberPayload(appUserId, plans.get(appUserId) ?? null),
        revenueCatOptions.entitlementId,
      ),
    ),
  };
  const dispatched: Array<{ occurrenceId: string; userId: string }> = [];
  const notifications = {
    // Writes the member's in-app row the way NotificationService does, so the
    // job's "already reminded" check reads a real delivery row.
    dispatch: jest.fn(
      async (input: { occurrenceId: string; userId: string }) => {
        dispatched.push(input);
        await deliveryModel.collection.insertOne({
          channel: NOTIFICATION_ACTIVITY_CHANNEL,
          event_key: GOGOPASS_TRIAL_REMINDER_EVENT,
          idempotency_key: notificationDeliveryIdempotencyKey(
            GOGOPASS_TRIAL_REMINDER_EVENT,
            NOTIFICATION_ACTIVITY_CHANNEL,
            input.occurrenceId,
          ),
          user_id: new Types.ObjectId(input.userId),
        });
        return { status: 'sent' };
      },
    ),
  };
  const members: Types.ObjectId[] = [];

  async function member(): Promise<{ appUserId: string; id: string }> {
    const id = new Types.ObjectId();
    const appUserId = randomUUID();
    members.push(id);
    await userModel.collection.insertOne({
      _id: id,
      market: 'TH',
      revenuecat_app_user_id: appUserId,
      username: `gogopass-e2e-${RUN}`,
    });
    return { appUserId, id: id.toHexString() };
  }

  beforeAll(async () => {
    for (const [key, value] of Object.entries(trialEnv)) {
      savedEnv[key] = process.env[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    // Indexes stay off: production schemas are migration-owned, and the
    // attempt lock and trial claims rely only on the always-present `_id`.
    connection = await mongoose
      .createConnection(MONGO_URI as string, { autoIndex: false })
      .asPromise();
    userModel = connection.model(User.name, UserSchema, scoped('users'));
    membershipModel = connection.model(
      Membership.name,
      MembershipSchema,
      scoped('memberships'),
    );
    const tierModel = connection.model(
      MembershipTier.name,
      MembershipTierSchema,
      scoped('membershiptiers'),
    );
    const permitModel = connection.model(
      GoGoPassEnrollmentPermit.name,
      GoGoPassEnrollmentPermitSchema,
      scoped('gogopass_enrollment_permits'),
    );
    const questModel = connection.model(
      Quest.name,
      QuestSchema,
      scoped('quests'),
    );
    deliveryModel = connection.model(
      NotificationDelivery.name,
      NotificationDeliverySchema,
      scoped('notificationdeliveries'),
    );
    await tierModel.collection.insertOne({
      _id: new Types.ObjectId(revenueCatOptions.tierId),
      is_active: true,
      name: 'GoGoPass',
    });
    service = new CustomerEntitlementService(
      userModel,
      tierModel,
      membershipModel,
      permitModel,
      questModel,
      { enabled: false } as never,
      provider,
      revenueCatOptions,
      { assertReady: jest.fn().mockResolvedValue(undefined) } as never,
      { publicAdmissionEnabled: true, salesOpen: true },
    );
    reminders = new GoGoPassTrialReminderService(
      membershipModel,
      deliveryModel,
      notifications as never,
      revenueCatOptions,
    );
  });

  afterAll(async () => {
    if (connection) {
      const db = connection.db!;
      for (const name of [
        'users',
        'memberships',
        'membershiptiers',
        'gogopass_enrollment_permits',
        'quests',
        'notificationdeliveries',
      ]) {
        await db
          .collection(scoped(name))
          .drop()
          .catch(() => undefined);
      }
      await db.collection(ATTEMPTS_COLLECTION).deleteMany({
        _id: { $in: members } as never,
      });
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

  it('given a verified trial purchase > then the projection persists the trial, the status carries it with the trial waiver allowance, and the reminder job sends once per trial', async () => {
    const now = new Date();
    const tick = reminderTickAfter(now);
    const trialStart = new Date(now.getTime() - 27 * DAY);
    const { appUserId, id } = await member();
    plans.set(appUserId, {
      expiresAt: new Date(tick.getTime() + 2 * DAY),
      originalPurchaseAt: trialStart,
      periodType: 'trial',
      productId: MONTHLY,
      purchasedAt: trialStart,
    });

    const synced = await service.sync(id, now);

    const row = await membershipModel
      .findOne({ user_id: new Types.ObjectId(id) })
      .lean()
      .exec();
    expect(row).toMatchObject({
      original_purchase_at: trialStart,
      provider_period_type: 'trial',
      provider_product_id: MONTHLY,
      source: 'revenuecat',
      status: 'active',
      will_renew: true,
    });
    expect(synced).toMatchObject({
      isActive: true,
      periodType: 'trial',
      // Default limited policy, nothing claimed, no refunds: one waiver.
      trialFeeWaiverAllowance: 1,
    });
    await expect(service.getSubscriptionStatus(id, now)).resolves.toMatchObject(
      { periodType: 'trial', trialFeeWaiverAllowance: 1 },
    );

    const env = { GOGOPASS_TRIAL_REMINDER_ENABLED: 'true' };
    const first = await reminders.runReminders(tick, env);
    const occurrenceId = `gogopass-trial:${id}:${trialStart.getTime()}`;
    expect(first).toMatchObject({ dispatched: 1, eligible: 1, failed: 0 });
    expect(dispatched).toEqual([expect.objectContaining({ occurrenceId })]);

    // The hourly refresh re-projects the same trial: still one reminder.
    await service.sync(id, new Date(now.getTime() + MINUTE));
    const second = await reminders.runReminders(tick, env);
    expect(second).toMatchObject({ alreadyReminded: 1, dispatched: 0 });
    expect(dispatched).toHaveLength(1);
  });

  it('given a trial that converts to paid > then the stored period follows and the trial allowance disappears', async () => {
    const now = new Date();
    const trialStart = new Date(now.getTime() - 31 * DAY);
    const { appUserId, id } = await member();
    plans.set(appUserId, {
      expiresAt: new Date(now.getTime() + 2 * DAY),
      originalPurchaseAt: trialStart,
      periodType: 'trial',
      productId: MONTHLY,
      purchasedAt: trialStart,
    });
    await service.sync(id, now);

    plans.set(appUserId, {
      expiresAt: new Date(now.getTime() + 30 * DAY),
      originalPurchaseAt: trialStart,
      periodType: 'normal',
      productId: MONTHLY,
      purchasedAt: now,
    });
    const status = await service.sync(id, new Date(now.getTime() + MINUTE));

    expect(status).toMatchObject({ isActive: true, periodType: 'normal' });
    expect(status).not.toHaveProperty('trialFeeWaiverAllowance');
    await expect(
      membershipModel.findOne({ user_id: new Types.ObjectId(id) }).lean(),
    ).resolves.toMatchObject({ provider_period_type: 'normal' });
  });

  it('given a verified PRODUCT_CHANGE to monthly while annual is still in effect > then the deferred change is stored, blocks another change, and clears once monthly takes effect', async () => {
    const now = new Date();
    const annualStart = new Date(now.getTime() - 100 * DAY);
    const annualEnd = new Date(now.getTime() + 265 * DAY);
    const { appUserId, id } = await member();
    const annual: Plan = {
      expiresAt: annualEnd,
      originalPurchaseAt: annualStart,
      periodType: 'normal',
      productId: ANNUAL,
      purchasedAt: annualStart,
    };
    plans.set(appUserId, annual);
    await service.sync(id, now);

    const [hinted] = await service.syncByAppUserIds(
      [appUserId],
      new Date(now.getTime() + MINUTE),
      { productChange: { fromProductId: ANNUAL, toProductId: MONTHLY } },
    );

    expect(hinted.planChange).toEqual({
      allowed: false,
      effectiveAt: annualEnd.toISOString(),
      pendingProductId: MONTHLY,
    });
    await expect(
      membershipModel.findOne({ user_id: new Types.ObjectId(id) }).lean(),
    ).resolves.toMatchObject({
      provider_pending_change_at: annualEnd,
      provider_pending_product_id: MONTHLY,
    });

    // An unrelated refresh while annual still renews keeps the change.
    await service.sync(id, new Date(now.getTime() + 2 * MINUTE));
    await expect(
      membershipModel.findOne({ user_id: new Types.ObjectId(id) }).lean(),
    ).resolves.toMatchObject({ provider_pending_product_id: MONTHLY });

    plans.set(appUserId, {
      expiresAt: new Date(now.getTime() + 30 * DAY),
      originalPurchaseAt: annualStart,
      periodType: 'normal',
      productId: MONTHLY,
      purchasedAt: now,
    });
    const switched = await service.sync(
      id,
      new Date(now.getTime() + 3 * MINUTE),
    );

    expect(switched).toMatchObject({
      planChange: { allowed: true },
      productId: MONTHLY,
    });
    expect(switched.planChange).not.toHaveProperty('pendingProductId');
    const row = await membershipModel
      .findOne({ user_id: new Types.ObjectId(id) })
      .lean();
    expect(row).not.toHaveProperty('provider_pending_product_id');
    expect(row).not.toHaveProperty('provider_pending_change_at');
  });

  it('given public admission and two devices racing to buy > then one attempt lock wins, the other is refused, the status shows the pending purchase, and recording the purchase frees the lock', async () => {
    const now = new Date();
    const { appUserId, id } = await member();
    plans.set(appUserId, null);
    const phone = randomUUID();
    const laptop = randomUUID();

    const reserved = await Promise.allSettled([
      service.reserveEnrollment(id, phone, now),
      service.reserveEnrollment(id, laptop, now),
    ]);

    const winners = reserved.filter(
      (outcome) => outcome.status === 'fulfilled',
    );
    const losers = reserved.filter((outcome) => outcome.status === 'rejected');
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    const refusal = (losers[0] as PromiseRejectedResult).reason;
    expect(refusal).toBeInstanceOf(ConflictException);
    expect((refusal as ConflictException).getResponse()).toMatchObject({
      code: 'GOGOPASS_PERMIT_CONFLICT',
    });
    const winnerAttempt = reserved[0].status === 'fulfilled' ? phone : laptop;
    const loserAttempt = winnerAttempt === phone ? laptop : phone;

    await expect(
      service.startEnrollmentPurchase(id, winnerAttempt, now),
    ).resolves.toEqual({
      permit: { attemptId: winnerAttempt, status: 'purchase_started' },
    });
    await expect(
      service.startEnrollmentPurchase(id, loserAttempt, now),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(service.getSubscriptionStatus(id, now)).resolves.toMatchObject(
      {
        admissionReason: 'purchase_reconciliation_pending',
        isActive: false,
      },
    );

    plans.set(appUserId, {
      expiresAt: new Date(now.getTime() + 30 * DAY),
      originalPurchaseAt: now,
      periodType: 'normal',
      productId: MONTHLY,
      purchasedAt: now,
    });
    const recorded = await service.sync(id, new Date(now.getTime() + MINUTE));

    expect(recorded).toMatchObject({ isActive: true });
    expect(recorded).not.toHaveProperty('admissionReason');
    await expect(
      connection
        .db!.collection(ATTEMPTS_COLLECTION)
        .countDocuments({ _id: new Types.ObjectId(id) } as never),
    ).resolves.toBe(0);
    await expect(
      service.reserveEnrollment(id, randomUUID(), now),
    ).resolves.toEqual({ permit: { status: 'activated' } });
  });
});
