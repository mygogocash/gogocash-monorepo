import {
  ConflictException,
  ForbiddenException,
  ServiceUnavailableException,
} from '@nestjs/common';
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
import type { GoGoPassAdmissionOptions } from '../src/customer-billing/gogopass-admission';
import {
  GOGOPASS_BILLING_LEDGER_COLLECTION,
  GOGOPASS_BILLING_LEDGER_REQUIRED_INDEXES,
} from '../src/customer-billing/gogopass-billing-ledger.contract';
import { GoGoPassBillingLedgerService } from '../src/customer-billing/gogopass-billing-ledger.service';
import { GOGOPASS_REQUIRED_INDEXES } from '../src/customer-billing/gogopass-index.contract';
import { revenueCatBenefitMembershipFilter } from '../src/customer-billing/revenuecat-benefit-eligibility';
import { RevenueCatWebhookService } from '../src/customer-billing/revenuecat-webhook.service';
import type { RevenueCatOptions } from '../src/customer-billing/revenuecat.types';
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
import { Quest, QuestSchema } from '../src/point/schemas/quest.schema';
import { User, UserSchema } from '../src/user/schemas/user.schema';
import {
  ANNUAL,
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
 * GoGoPass entitlement under stress on a REAL replica set: signed RevenueCat
 * webhooks through the real inbox, lease, ledger writer and projection, with
 * the production unique and partial indexes built by the real migration, so
 * every fence production relies on (one membership per user, one inbox row
 * per event, one ledger row per store transaction and event) is live.
 * RevenueCat is a fake only at the network boundary (see the fixtures).
 *
 * Runs only when MONGO_URI is set:
 *   MONGO_URI='mongodb://127.0.0.1:27017/gogopass_stress?replicaSet=rs0' \
 *     npm run test:e2e -w gogocash-api -- gogopass-stress-entitlement
 * Scoped collections (the ledger included) are dropped afterwards; the
 * fixed-name attempt-lock collection is cleaned by this run's ids only.
 */
const MONGO_URI = process.env.MONGO_URI;
const suite = MONGO_URI ? describe : describe.skip;

const RUN = `${Date.now()}_${process.pid}`;
const scoped = (name: string) => `${name}_stress_ent_${RUN}`;
const ATTEMPTS_COLLECTION = 'gogopass_purchase_attempts';
const MINUTE = 60 * 1_000;
const SCOPED_COLLECTIONS = [
  'users',
  'memberships',
  'membershiptiers',
  'gogopass_enrollment_permits',
  'quests',
  'revenuecat_webhook_inbox',
  'gogopass_benefit_redemptions',
  GOGOPASS_BILLING_LEDGER_COLLECTION,
];

const ledgerEnv = {
  GOGOPASS_BILLING_LEDGER_ENABLED: 'true',
  GOGOPASS_PAYOUT_FINGERPRINT_SECRET: `stress-only-fingerprint-key-${'z'.repeat(16)}`,
  GOGOPASS_TRIAL_BENEFIT_POLICY: undefined,
};

function plan(overrides: Partial<StressPlan> & { productId: string }) {
  const now = Date.now();
  return {
    expiresAt: new Date(now + 25 * DAY),
    originalPurchaseAt: new Date(now - 5 * DAY),
    periodType: 'normal' as const,
    purchasedAt: new Date(now - 5 * DAY),
    ...overrides,
  };
}

suite('GoGoPass entitlement stress — real Mongo', () => {
  let connection: mongoose.Connection;
  let userModel: Model<User>;
  let membershipModel: Model<Membership>;
  let tierModel: Model<MembershipTier>;
  let permitModel: Model<GoGoPassEnrollmentPermit>;
  let questModel: Model<Quest>;
  let inboxModel: Model<RevenueCatWebhookInbox>;
  let ledgerModel: Model<GoGoPassBillingEvent>;
  const savedEnv: Record<string, string | undefined> = {};
  const members: Types.ObjectId[] = [];
  const readiness = { assertReady: jest.fn().mockResolvedValue(undefined) };
  const options = stressRevenueCatOptions();
  const rc = new FakeRevenueCat(options.entitlementId, 12);
  const publicAdmission: GoGoPassAdmissionOptions = {
    publicAdmissionEnabled: true,
    salesOpen: true,
  };

  function entitlementService(
    overrides: {
      admission?: GoGoPassAdmissionOptions;
      options?: RevenueCatOptions;
      questTransactions?: unknown;
    } = {},
  ) {
    return new CustomerEntitlementService(
      userModel,
      tierModel,
      membershipModel,
      permitModel,
      questModel,
      (overrides.questTransactions ?? { enabled: false }) as never,
      rc,
      overrides.options ?? options,
      readiness as never,
      overrides.admission ?? publicAdmission,
    );
  }

  function webhookService(
    entitlements: CustomerEntitlementService,
    ledgerMode: 'off' | 'shadow' = 'shadow',
    webhookOptions: RevenueCatOptions = options,
  ) {
    return new RevenueCatWebhookService(
      inboxModel,
      entitlements,
      webhookOptions,
      readiness as never,
      new GoGoPassBillingLedgerService(ledgerModel, userModel, {
        ledgerMode,
        reconciliationEnabled: false,
      }),
    );
  }

  async function member(
    id = new Types.ObjectId(),
    market = 'TH',
  ): Promise<{ appUserId: string; id: string }> {
    const appUserId = randomUUID();
    members.push(id);
    await userModel.collection.insertOne({
      _id: id,
      market,
      revenuecat_app_user_id: appUserId,
      username: `gogopass-stress-${RUN}`,
    });
    return { appUserId, id: id.toHexString() };
  }

  function membershipsOf(id: string) {
    return membershipModel
      .find({ user_id: new Types.ObjectId(id) })
      .lean()
      .exec();
  }

  function ledgerRowsFor(transactionIds: string[]) {
    return ledgerModel.collection
      .find({ store_transaction_id: { $in: transactionIds } })
      .toArray();
  }

  beforeAll(async () => {
    for (const [key, value] of Object.entries(ledgerEnv)) {
      savedEnv[key] = process.env[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    connection = await mongoose
      .createConnection(MONGO_URI as string, { autoIndex: false })
      .asPromise();
    await applyRequiredIndexes(connection, GOGOPASS_REQUIRED_INDEXES, scoped);
    await applyRequiredIndexes(
      connection,
      GOGOPASS_BILLING_LEDGER_REQUIRED_INDEXES,
      scoped,
    );
    userModel = connection.model(User.name, UserSchema, scoped('users'));
    membershipModel = connection.model(
      Membership.name,
      MembershipSchema,
      scoped('memberships'),
    );
    tierModel = connection.model(
      MembershipTier.name,
      MembershipTierSchema,
      scoped('membershiptiers'),
    );
    permitModel = connection.model(
      GoGoPassEnrollmentPermit.name,
      GoGoPassEnrollmentPermitSchema,
      scoped('gogopass_enrollment_permits'),
    );
    questModel = connection.model(Quest.name, QuestSchema, scoped('quests'));
    inboxModel = connection.model(
      RevenueCatWebhookInbox.name,
      RevenueCatWebhookInboxSchema,
      scoped('revenuecat_webhook_inbox'),
    );
    ledgerModel = connection.model(
      GoGoPassBillingEvent.name,
      GoGoPassBillingEventSchema,
      scoped(GOGOPASS_BILLING_LEDGER_COLLECTION),
    );
    await tierModel.collection.insertOne({
      _id: new Types.ObjectId(options.tierId),
      is_active: true,
      name: 'GoGoPass',
    });
  });

  afterAll(async () => {
    if (connection) {
      const db = connection.db!;
      for (const name of SCOPED_COLLECTIONS) {
        await db
          .collection(scoped(name))
          .drop()
          .catch(() => undefined);
      }
      await db
        .collection(ATTEMPTS_COLLECTION)
        .deleteMany({ _id: { $in: members } } as never);
      await connection.close();
    }
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('given 50 concurrent, shuffled deliveries of one lifecycle racing 20 client pulls while RevenueCat flips to expired > then one membership that matches the newest pull, one ledger row per (store, transaction, event) in integer satang, and every event processed exactly once', async () => {
    const entitlements = entitlementService();
    const webhooks = webhookService(entitlements);
    const { appUserId, id } = await member();
    const now = Date.now();
    rc.set(appUserId, plan({ productId: MONTHLY }));
    await entitlements.sync(id);

    const tx = (n: number) => `stress-${RUN}-storm-${n}`;
    const at = (offset: number) => now + offset;
    const lifecycle = [
      rcEvent(appUserId, 'INITIAL_PURCHASE', {
        expiration_at_ms: at(25 * DAY),
        price_in_purchased_currency: 49,
        product_id: MONTHLY,
        purchased_at_ms: at(-35 * DAY),
        transaction_id: tx(1),
      }),
      rcEvent(appUserId, 'RENEWAL', {
        expiration_at_ms: at(25 * DAY),
        price_in_purchased_currency: 49,
        product_id: MONTHLY,
        purchased_at_ms: at(-5 * DAY),
        transaction_id: tx(2),
      }),
      rcEvent(appUserId, 'PRODUCT_CHANGE', {
        new_product_id: ANNUAL,
        price_in_purchased_currency: 490,
        product_id: MONTHLY,
        transaction_id: tx(3),
      }),
      rcEvent(appUserId, 'CANCELLATION', {
        cancel_reason: 'UNSUBSCRIBE',
        price_in_purchased_currency: 490,
        product_id: ANNUAL,
        transaction_id: tx(3),
      }),
      rcEvent(appUserId, 'BILLING_ISSUE', {
        price_in_purchased_currency: 490,
        product_id: ANNUAL,
        transaction_id: tx(3),
      }),
      rcEvent(appUserId, 'EXPIRATION', {
        expiration_reason: 'BILLING_ERROR',
        price_in_purchased_currency: 490,
        product_id: ANNUAL,
        transaction_id: tx(3),
      }),
      rcEvent(appUserId, 'CANCELLATION', {
        cancel_reason: 'CUSTOMER_SUPPORT',
        price_in_purchased_currency: -49,
        product_id: MONTHLY,
        transaction_id: tx(2),
      }),
    ];
    // RevenueCat's truth during the storm: upgraded to annual and cancelled,
    // then (after a dozen more pulls) expired.
    rc.set(
      appUserId,
      plan({
        expiresAt: new Date(now + 365 * DAY),
        originalPurchaseAt: new Date(now - 35 * DAY),
        productId: ANNUAL,
        purchasedAt: new Date(now - MINUTE),
        unsubscribedAt: new Date(now),
      }),
    );
    rc.flipAfter(
      appUserId,
      12,
      plan({
        expiresAt: new Date(now - MINUTE),
        originalPurchaseAt: new Date(now - 35 * DAY),
        productId: ANNUAL,
        purchasedAt: new Date(now - 366 * DAY),
      }),
    );

    const deliveries = Array.from({ length: 50 }, (_, index) => ({
      event: lifecycle[index % lifecycle.length],
      order: Math.random(),
    })).sort((left, right) => left.order - right.order);
    const [webhookOutcomes, pullOutcomes] = await Promise.all([
      Promise.allSettled(
        deliveries.map(({ event }) =>
          webhooks.handle(signedDelivery(options, event)),
        ),
      ),
      Promise.allSettled(
        Array.from({ length: 20 }, () => entitlements.sync(id)),
      ),
    ]);

    for (const outcome of [...webhookOutcomes, ...pullOutcomes]) {
      if (outcome.status === 'rejected') {
        // The only refusal allowed is RevenueCat's "retry later" for a copy
        // that arrived while its twin held the processing lease.
        expect(outcome.reason).toBeInstanceOf(ServiceUnavailableException);
        expect((outcome.reason as Error).message).toMatch(
          /already in progress/,
        );
      }
    }
    // Every event is processed by exactly one delivery.
    for (const event of lifecycle) {
      const firstTimeProcessed = webhookOutcomes.filter(
        (outcome, index) =>
          deliveries[index].event === event &&
          outcome.status === 'fulfilled' &&
          outcome.value.duplicate === false,
      );
      expect(firstTimeProcessed).toHaveLength(1);
    }
    const inbox = await inboxModel
      .find({
        event_id: { $in: lifecycle.map((event) => String(event.id)) },
      })
      .lean()
      .exec();
    expect(inbox).toHaveLength(lifecycle.length);
    expect(inbox.map((row) => row.status)).toEqual(
      lifecycle.map(() => 'processed'),
    );

    // Exactly one membership, carrying the newest RevenueCat observation and
    // the truth RevenueCat had at that observation (expired).
    const rows = await membershipsOf(id);
    expect(rows).toHaveLength(1);
    const newest = Math.max(
      ...rc.pulls
        .filter((pull) => pull.appUserId === appUserId)
        .map((pull) => pull.observedAt),
    );
    expect(new Date(rows[0].provider_observed_at).getTime()).toBe(newest);
    expect(rows[0]).toMatchObject({
      provider_product_id: ANNUAL,
      status: 'expired',
    });
    await expect(entitlements.getSubscriptionStatus(id)).resolves.toMatchObject(
      { isActive: false },
    );

    // RevenueCat retries everything once more: all duplicates, nothing new.
    const pullsBefore = rc.pullsOf(appUserId);
    for (const event of lifecycle) {
      await expect(
        webhooks.handle(signedDelivery(options, event)),
      ).resolves.toMatchObject({ duplicate: true, status: 'processed' });
    }
    expect(rc.pullsOf(appUserId)).toBe(pullsBefore);

    const ledger = await ledgerRowsFor([tx(1), tx(2), tx(3)]);
    expect(ledger).toHaveLength(lifecycle.length);
    const byKey = new Map(
      ledger.map((row) => [
        `${row.store}|${row.store_transaction_id}|${row.event_type}`,
        row,
      ]),
    );
    expect(byKey.size).toBe(lifecycle.length);
    expect(
      Object.fromEntries(
        [...byKey].map(([key, row]) => [key, row.price_minor]),
      ),
    ).toEqual({
      [`app_store|${tx(1)}|initial`]: 4_900,
      [`app_store|${tx(2)}|renewal`]: 4_900,
      [`app_store|${tx(3)}|product_change`]: 0,
      [`app_store|${tx(3)}|cancel`]: 0,
      [`app_store|${tx(3)}|billing_issue`]: 0,
      [`app_store|${tx(3)}|expiration`]: 0,
      [`app_store|${tx(2)}|refund`]: -4_900,
    });
    expect(ledger.every((row) => Number.isSafeInteger(row.price_minor))).toBe(
      true,
    );
    expect(ledger.every((row) => String(row.user_id) === id)).toBe(true);
  }, 90_000);

  it('given the purchase has cleared at RevenueCat and 10 client pulls race 10 copies of INITIAL_PURCHASE and 10 status reads > then one membership row, every pull reports the member active, and nobody is activated twice', async () => {
    const entitlements = entitlementService();
    const webhooks = webhookService(entitlements);
    const { appUserId, id } = await member();
    const now = Date.now();
    rc.set(
      appUserId,
      plan({
        expiresAt: new Date(now + 30 * DAY),
        originalPurchaseAt: new Date(now),
        productId: MONTHLY,
        purchasedAt: new Date(now),
      }),
    );
    const purchase = rcEvent(appUserId, 'INITIAL_PURCHASE', {
      expiration_at_ms: now + 30 * DAY,
      price_in_purchased_currency: 49,
      product_id: MONTHLY,
      purchased_at_ms: now,
      transaction_id: `stress-${RUN}-race-1`,
    });

    const [syncs, deliveries] = await Promise.all([
      Promise.allSettled(
        Array.from({ length: 10 }, () => entitlements.sync(id)),
      ),
      Promise.allSettled(
        Array.from({ length: 10 }, () =>
          webhooks.handle(signedDelivery(options, purchase)),
        ),
      ),
      Promise.allSettled(
        Array.from({ length: 10 }, () =>
          entitlements.getSubscriptionStatus(id),
        ),
      ),
    ]);

    expect(syncs.map((outcome) => outcome.status)).toEqual(
      syncs.map(() => 'fulfilled'),
    );
    for (const outcome of syncs) {
      expect(
        (outcome as PromiseFulfilledResult<{ isActive: boolean }>).value,
      ).toMatchObject({ isActive: true });
    }
    for (const outcome of deliveries) {
      if (outcome.status === 'rejected') {
        expect(outcome.reason).toBeInstanceOf(ServiceUnavailableException);
      }
    }
    expect(
      deliveries.filter(
        (outcome) =>
          outcome.status === 'fulfilled' && outcome.value.duplicate === false,
      ),
    ).toHaveLength(1);
    await expect(membershipsOf(id)).resolves.toHaveLength(1);
    await expect(
      userModel.findById(id).select('membership_tier').lean(),
    ).resolves.toMatchObject({ membership_tier: 'gogopass' });
    await expect(ledgerRowsFor([`stress-${RUN}-race-1`])).resolves.toHaveLength(
      1,
    );
  }, 60_000);

  it('given RevenueCat flips from no purchase to active in the middle of 30 concurrent pulls > then exactly one membership row ends active on the newest observation', async () => {
    const entitlements = entitlementService();
    const { appUserId, id } = await member();
    const now = Date.now();
    rc.set(appUserId, null);
    rc.flipAfter(
      appUserId,
      8,
      plan({
        expiresAt: new Date(now + 30 * DAY),
        originalPurchaseAt: new Date(now),
        productId: MONTHLY,
        purchasedAt: new Date(now),
      }),
    );

    const outcomes = await Promise.allSettled(
      Array.from({ length: 30 }, () => entitlements.sync(id)),
    );

    expect(outcomes.every((outcome) => outcome.status === 'fulfilled')).toBe(
      true,
    );
    const rows = await membershipsOf(id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'active' });
    const newest = Math.max(
      ...rc.pulls
        .filter((pull) => pull.appUserId === appUserId)
        .map((pull) => pull.observedAt),
    );
    expect(new Date(rows[0].provider_observed_at).getTime()).toBe(newest);
  }, 60_000);

  it('given 20 devices starting a purchase at once under public admission > then one attempt lock wins, 19 are refused, every device sees the pending charge, and the recorded purchase frees the lock and blocks a second purchase', async () => {
    const entitlements = entitlementService();
    const webhooks = webhookService(entitlements);
    const { appUserId, id } = await member();
    rc.set(appUserId, null);
    const devices = Array.from({ length: 20 }, () => randomUUID());

    const started = await Promise.allSettled(
      devices.map(async (attemptId) => {
        await entitlements.reserveEnrollment(id, attemptId);
        return entitlements.startEnrollmentPurchase(id, attemptId);
      }),
    );

    const winners = started.filter((outcome) => outcome.status === 'fulfilled');
    expect(winners).toHaveLength(1);
    for (const outcome of started) {
      if (outcome.status === 'rejected') {
        expect(outcome.reason).toBeInstanceOf(ConflictException);
        expect(
          (outcome.reason as ConflictException).getResponse(),
        ).toMatchObject({ code: 'GOGOPASS_PERMIT_CONFLICT' });
      }
    }
    await expect(
      connection
        .db!.collection(ATTEMPTS_COLLECTION)
        .countDocuments({ _id: new Types.ObjectId(id) } as never),
    ).resolves.toBe(1);
    const statuses = await Promise.all(
      devices.map(() => entitlements.getSubscriptionStatus(id)),
    );
    expect(
      statuses.every(
        (status) =>
          status.admissionReason === 'purchase_reconciliation_pending' &&
          status.isActive === false,
      ),
    ).toBe(true);

    const now = Date.now();
    rc.set(
      appUserId,
      plan({
        expiresAt: new Date(now + 30 * DAY),
        originalPurchaseAt: new Date(now),
        productId: MONTHLY,
        purchasedAt: new Date(now),
      }),
    );
    await webhooks.handle(
      signedDelivery(
        options,
        rcEvent(appUserId, 'INITIAL_PURCHASE', {
          expiration_at_ms: now + 30 * DAY,
          price_in_purchased_currency: 49,
          product_id: MONTHLY,
          purchased_at_ms: now,
          transaction_id: `stress-${RUN}-devices-1`,
        }),
      ),
    );

    await expect(
      connection
        .db!.collection(ATTEMPTS_COLLECTION)
        .countDocuments({ _id: new Types.ObjectId(id) } as never),
    ).resolves.toBe(0);
    const after = await entitlements.getSubscriptionStatus(id);
    expect(after).toMatchObject({ isActive: true });
    expect(after).not.toHaveProperty('admissionReason');
    const lateDevice = randomUUID();
    await expect(
      entitlements.reserveEnrollment(id, lateDevice),
    ).resolves.toEqual({ permit: { status: 'activated' } });
    await expect(
      entitlements.startEnrollmentPurchase(id, lateDevice),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'GOGOPASS_ALREADY_ACTIVE' }),
    });
  }, 60_000);

  it('given a verified PRODUCT_CHANGE (annual to monthly, deferred) whose RevenueCat pull is older than a client pull already written > then the deferred downgrade is still stored and shown', async () => {
    const entitlements = entitlementService();
    const webhooks = webhookService(entitlements);
    const { appUserId, id } = await member();
    const now = Date.now();
    const annualEnd = new Date(now + 200 * DAY);
    rc.set(
      appUserId,
      plan({
        expiresAt: annualEnd,
        originalPurchaseAt: new Date(now - 165 * DAY),
        productId: ANNUAL,
        purchasedAt: new Date(now - 165 * DAY),
      }),
    );
    await entitlements.sync(id);

    // The webhook's pull observes first but is slow; the app's own sync
    // after the store sheet closes observes later and is written first.
    const slow = rc.hold(appUserId);
    const webhook = webhooks.handle(
      signedDelivery(
        options,
        rcEvent(appUserId, 'PRODUCT_CHANGE', {
          new_product_id: MONTHLY,
          price_in_purchased_currency: 490,
          product_id: ANNUAL,
          transaction_id: `stress-${RUN}-downgrade-1`,
        }),
      ),
    );
    await slow.observedAt;
    await entitlements.sync(id);
    slow.release();
    await expect(webhook).resolves.toMatchObject({ status: 'processed' });

    await expect(
      membershipModel.findOne({ user_id: new Types.ObjectId(id) }).lean(),
    ).resolves.toMatchObject({
      provider_pending_change_at: annualEnd,
      provider_pending_product_id: MONTHLY,
    });
    await expect(entitlements.getSubscriptionStatus(id)).resolves.toMatchObject(
      {
        planChange: {
          allowed: false,
          effectiveAt: annualEnd.toISOString(),
          pendingProductId: MONTHLY,
        },
        productId: ANNUAL,
      },
    );
  }, 60_000);

  it('given a sandbox purchase by an account that is not allowlisted, on a production API > then it is never projected, the ledger records it as sandbox, and the inbox records the refusal', async () => {
    const entitlements = entitlementService();
    const webhooks = webhookService(entitlements);
    const { appUserId, id } = await member();
    const now = Date.now();
    rc.set(
      appUserId,
      plan({
        environment: 'sandbox',
        expiresAt: new Date(now + 5 * MINUTE),
        originalPurchaseAt: new Date(now),
        productId: MONTHLY,
        purchasedAt: new Date(now),
      }),
    );
    const purchase = rcEvent(appUserId, 'INITIAL_PURCHASE', {
      environment: 'SANDBOX',
      expiration_at_ms: now + 5 * MINUTE,
      price_in_purchased_currency: 49,
      product_id: MONTHLY,
      purchased_at_ms: now,
      transaction_id: `stress-${RUN}-sandbox-1`,
    });

    await expect(
      webhooks.handle(signedDelivery(options, purchase)),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(entitlements.sync(id)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );

    await expect(membershipsOf(id)).resolves.toEqual([]);
    await expect(entitlements.getSubscriptionStatus(id)).resolves.toMatchObject(
      { isActive: false },
    );
    await expect(
      inboxModel.findOne({ event_id: purchase.id }).lean(),
    ).resolves.toMatchObject({
      failure_code: 'ServiceUnavailableException',
      status: 'failed',
    });
    const [row, ...others] = await ledgerRowsFor([`stress-${RUN}-sandbox-1`]);
    expect(others).toEqual([]);
    expect(row).toMatchObject({
      environment: 'sandbox',
      event_type: 'initial',
      price_minor: 4_900,
    });
    await expect(
      userModel.findById(id).select('membership_tier').lean(),
    ).resolves.not.toHaveProperty('membership_tier');
  }, 60_000);

  it('given an allowlisted App Review account buying a sandbox trial on a production API > then it shows active, tagged sandbox, with no money benefit, no trial waiver, and a second purchase is refused', async () => {
    const reviewerId = new Types.ObjectId();
    const reviewerOptions = {
      ...options,
      reviewSandboxUserIds: [reviewerId.toHexString()],
    };
    const entitlements = entitlementService({ options: reviewerOptions });
    const { appUserId, id } = await member(reviewerId);
    const now = Date.now();
    rc.set(
      appUserId,
      plan({
        environment: 'sandbox',
        expiresAt: new Date(now + 3 * DAY),
        originalPurchaseAt: new Date(now),
        periodType: 'trial',
        productId: MONTHLY,
        purchasedAt: new Date(now),
      }),
    );

    const status = await entitlements.sync(id);

    expect(status).toMatchObject({
      benefits: { active: false },
      isActive: true,
      periodType: 'trial',
      trialFeeWaiverAllowance: 0,
    });
    await expect(
      membershipModel.findOne({ user_id: reviewerId }).lean(),
    ).resolves.toMatchObject({ provider_environment: 'sandbox' });
    // Every money path reads memberships through this filter.
    await expect(
      membershipModel
        .findOne({
          user_id: reviewerId,
          ...revenueCatBenefitMembershipFilter(reviewerOptions, new Date()),
        })
        .lean(),
    ).resolves.toBeNull();
    const attemptId = randomUUID();
    await expect(
      entitlements.reserveEnrollment(id, attemptId),
    ).resolves.toEqual({ permit: { status: 'activated' } });
    await expect(
      entitlements.startEnrollmentPurchase(id, attemptId),
    ).rejects.toBeInstanceOf(ConflictException);
  }, 60_000);

  it('given a monthly member upgrading to annual mid-month > then annual is in effect now, the monthly period closes at the switch, and the benefit month does not reset', async () => {
    const entitlements = entitlementService();
    const { appUserId, id } = await member();
    const now = Date.now();
    const originalPurchaseAt = new Date(now - 40 * DAY);
    rc.set(
      appUserId,
      plan({
        expiresAt: new Date(now + 20 * DAY),
        originalPurchaseAt,
        productId: MONTHLY,
        purchasedAt: new Date(now - 10 * DAY),
      }),
    );
    await entitlements.sync(id);
    const before = await membershipModel
      .findOne({ user_id: new Types.ObjectId(id) })
      .lean();

    const switchedAt = new Date(now);
    rc.set(
      appUserId,
      plan({
        expiresAt: new Date(now + 365 * DAY),
        // Play reports a new original purchase date on a product change.
        originalPurchaseAt: switchedAt,
        productId: ANNUAL,
        purchasedAt: switchedAt,
      }),
    );
    const status = await entitlements.sync(id);

    expect(status).toMatchObject({
      isActive: true,
      planChange: { allowed: true },
      productId: ANNUAL,
    });
    const after = await membershipModel
      .findOne({ user_id: new Types.ObjectId(id) })
      .lean();
    expect(after.original_purchase_at).toEqual(before.original_purchase_at);
    expect(after.start_date).toEqual(before.start_date);
    const periods = after.provider_entitlement_periods.map((period) => ({
      end: new Date(period.end_date).getTime(),
      product: period.product_id,
      start: new Date(period.start_date).getTime(),
    }));
    expect(periods).toEqual([
      {
        end: switchedAt.getTime(),
        product: MONTHLY,
        start: new Date(before.start_date).getTime(),
      },
      {
        end: now + 365 * DAY,
        product: ANNUAL,
        start: switchedAt.getTime(),
      },
    ]);
  }, 60_000);

  it('given an Apple 16-day grace and a Google 7-day grace followed by account hold and recovery > then grace is honoured with a billing issue, hold stops benefits, and recovery keeps the benefit anchor', async () => {
    const entitlements = entitlementService();
    const now = Date.now();
    const apple = await member();
    rc.set(
      apple.appUserId,
      plan({
        billingIssueAt: new Date(now - 2 * DAY),
        expiresAt: new Date(now - 2 * DAY),
        graceExpiresAt: new Date(now + 14 * DAY),
        originalPurchaseAt: new Date(now - 32 * DAY),
        productId: MONTHLY,
        purchasedAt: new Date(now - 32 * DAY),
      }),
    );

    await expect(entitlements.sync(apple.id)).resolves.toMatchObject({
      benefits: { active: true },
      billingIssue: true,
      currentPeriodEnd: new Date(now + 14 * DAY).toISOString(),
      isActive: true,
      planChange: { allowed: false },
      status: 'grace_period',
      willRenew: false,
    });
    await expect(
      membershipModel
        .findOne({
          user_id: new Types.ObjectId(apple.id),
          ...revenueCatBenefitMembershipFilter(options, new Date()),
        })
        .lean(),
    ).resolves.not.toBeNull();

    const google = await member();
    const originalPurchaseAt = new Date(now - 31 * DAY);
    const graceOnPlay = {
      billingIssueAt: new Date(now - DAY),
      expiresAt: new Date(now - DAY),
      originalPurchaseAt,
      productId: MONTHLY,
      purchasedAt: new Date(now - 31 * DAY),
      store: 'play_store',
    };
    rc.set(
      google.appUserId,
      plan({ ...graceOnPlay, graceExpiresAt: new Date(now + 6 * DAY) }),
    );
    await expect(entitlements.sync(google.id)).resolves.toMatchObject({
      billingIssue: true,
      isActive: true,
      status: 'grace_period',
    });

    // Account hold: grace is over and the renewal still has not cleared.
    rc.set(
      google.appUserId,
      plan({ ...graceOnPlay, graceExpiresAt: new Date(now - MINUTE) }),
    );
    await expect(entitlements.sync(google.id)).resolves.toMatchObject({
      benefits: { active: false },
      isActive: false,
    });
    await expect(
      userModel.findById(google.id).select('membership_tier').lean(),
    ).resolves.not.toHaveProperty('membership_tier');

    // Payment recovered during hold: a fresh paid period, same anchor.
    rc.set(
      google.appUserId,
      plan({
        expiresAt: new Date(now + 30 * DAY),
        originalPurchaseAt,
        productId: MONTHLY,
        purchasedAt: new Date(now),
        store: 'play_store',
      }),
    );
    await expect(entitlements.sync(google.id)).resolves.toMatchObject({
      benefits: { active: true },
      billingIssue: false,
      isActive: true,
    });
    await expect(
      membershipModel
        .findOne({ user_id: new Types.ObjectId(google.id) })
        .lean(),
    ).resolves.toMatchObject({ original_purchase_at: originalPurchaseAt });
    await expect(membershipsOf(google.id)).resolves.toHaveLength(1);
  }, 60_000);

  it('given every new flag off (pilot admission, sales flag unset, ledger off) > then the legacy pilot holds: invite gate, a seat permit is required for a first recording, the permit activates, and no ledger row is written', async () => {
    const invited = new Types.ObjectId();
    const invitedWithoutPermit = new Types.ObjectId();
    const pilotOptions = {
      ...options,
      pilotUserIds: [invited, invitedWithoutPermit].map((value) =>
        value.toHexString(),
      ),
    };
    const pilot = entitlementService({
      admission: { publicAdmissionEnabled: false, salesOpen: null },
      options: pilotOptions,
      questTransactions: {
        durableJournalRequired: async () => true,
        enabled: true,
      },
    });
    const webhooks = webhookService(pilot, 'off', pilotOptions);
    const outsider = await member();
    const seat = await member(invited);
    const noPermit = await member(invitedWithoutPermit);

    await expect(
      pilot.getSubscriptionStatus(outsider.id),
    ).resolves.toMatchObject({
      admissionReason: 'pilot_not_invited',
      enrollment: { enrollmentOpen: false, maxMembers: 100 },
    });
    await expect(
      pilot.reserveEnrollment(outsider.id, randomUUID()),
    ).rejects.toBeInstanceOf(ForbiddenException);
    const seatStatus = await pilot.getSubscriptionStatus(seat.id);
    expect(seatStatus).toMatchObject({
      enrollment: { enrollmentOpen: true, maxMembers: 100 },
      isActive: false,
    });
    expect(seatStatus).not.toHaveProperty('admissionReason');

    const attemptId = randomUUID();
    await expect(
      pilot.reserveEnrollment(seat.id, attemptId),
    ).resolves.toMatchObject({ permit: { attemptId, status: 'reserved' } });
    await expect(
      pilot.startEnrollmentPurchase(seat.id, attemptId),
    ).resolves.toMatchObject({ permit: { status: 'purchase_started' } });
    const now = Date.now();
    const bought = plan({
      expiresAt: new Date(now + 30 * DAY),
      originalPurchaseAt: new Date(now),
      productId: MONTHLY,
      purchasedAt: new Date(now),
    });
    rc.set(seat.appUserId, bought);
    rc.set(noPermit.appUserId, bought);
    const pilotEvent = (appUserId: string, n: number) =>
      rcEvent(appUserId, 'INITIAL_PURCHASE', {
        expiration_at_ms: now + 30 * DAY,
        price_in_purchased_currency: 49,
        product_id: MONTHLY,
        purchased_at_ms: now,
        transaction_id: `stress-${RUN}-pilot-${n}`,
      });

    await expect(
      webhooks.handle(
        signedDelivery(pilotOptions, pilotEvent(seat.appUserId, 1)),
      ),
    ).resolves.toMatchObject({ status: 'processed' });
    await expect(
      webhooks.handle(
        signedDelivery(pilotOptions, pilotEvent(noPermit.appUserId, 2)),
      ),
    ).rejects.toThrow('A valid GoGoPass pilot enrollment permit is required.');

    await expect(membershipsOf(seat.id)).resolves.toEqual([
      expect.objectContaining({ source: 'revenuecat', status: 'active' }),
    ]);
    await expect(
      permitModel.findOne({ user_id: invited }).lean(),
    ).resolves.toMatchObject({ status: 'activated' });
    await expect(membershipsOf(noPermit.id)).resolves.toEqual([]);
    await expect(
      ledgerRowsFor([`stress-${RUN}-pilot-1`, `stress-${RUN}-pilot-2`]),
    ).resolves.toEqual([]);
  }, 60_000);

  it('given the kill switches > then sales stop (explicitly closed, or unset under public admission) while a paid purchase is still recorded and honoured, and entitlements off refuses webhooks before any write', async () => {
    const closed = entitlementService({
      admission: { publicAdmissionEnabled: true, salesOpen: false },
    });
    const unset = entitlementService({
      admission: { publicAdmissionEnabled: true, salesOpen: null },
    });
    const prospect = await member();
    const payer = await member();
    rc.set(prospect.appUserId, null);

    for (const service of [closed, unset]) {
      await expect(
        service.getSubscriptionStatus(prospect.id),
      ).resolves.toMatchObject({
        admissionReason: 'sales_closed',
        enrollment: { enrollmentOpen: false },
      });
      await expect(
        service.reserveEnrollment(prospect.id, randomUUID()),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'GOGOPASS_SALES_CLOSED' }),
      });
    }

    const now = Date.now();
    rc.set(
      payer.appUserId,
      plan({
        expiresAt: new Date(now + 30 * DAY),
        originalPurchaseAt: new Date(now),
        productId: MONTHLY,
        purchasedAt: new Date(now),
      }),
    );
    await expect(
      webhookService(closed).handle(
        signedDelivery(
          options,
          rcEvent(payer.appUserId, 'INITIAL_PURCHASE', {
            expiration_at_ms: now + 30 * DAY,
            price_in_purchased_currency: 49,
            product_id: MONTHLY,
            purchased_at_ms: now,
            transaction_id: `stress-${RUN}-closed-1`,
          }),
        ),
      ),
    ).resolves.toMatchObject({ status: 'processed' });
    await expect(closed.getSubscriptionStatus(payer.id)).resolves.toMatchObject(
      { benefits: { active: true }, isActive: true },
    );

    const disabledOptions = { ...options, enabled: false };
    const disabled = entitlementService({ options: disabledOptions });
    const refused = rcEvent(payer.appUserId, 'RENEWAL', {
      transaction_id: `stress-${RUN}-disabled-1`,
    });
    await expect(
      webhookService(disabled, 'shadow', disabledOptions).handle(
        signedDelivery(disabledOptions, refused),
      ),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(
      inboxModel.countDocuments({ event_id: refused.id }),
    ).resolves.toBe(0);
    await expect(ledgerRowsFor([`stress-${RUN}-disabled-1`])).resolves.toEqual(
      [],
    );
    await expect(
      disabled.getSubscriptionStatus(payer.id),
    ).resolves.toMatchObject({ enabled: false, status: 'disabled' });
  }, 60_000);
});
