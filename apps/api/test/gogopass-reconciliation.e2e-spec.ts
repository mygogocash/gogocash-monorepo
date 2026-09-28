import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import mongoose, { Types } from 'mongoose';
import type { Model } from 'mongoose';

import {
  Membership,
  MembershipSchema,
} from '../src/admin/membership/schemas/membership.schema';
import { CustomerEntitlementService } from '../src/customer-billing/customer-entitlement.service';
import { GOGOPASS_BILLING_LEDGER_OPTIONS } from '../src/customer-billing/gogopass-billing-ledger.options';
import {
  GoGoPassReconciliationService,
  type GoGoPassReconciliationReceipt,
} from '../src/customer-billing/gogopass-reconciliation.service';
import {
  REVENUECAT_ENTITLEMENT_PROVIDER,
  REVENUECAT_OPTIONS,
  type RevenueCatOptions,
} from '../src/customer-billing/revenuecat.types';
import {
  GoGoPassBillingEvent,
  GoGoPassBillingEventSchema,
} from '../src/customer-billing/schemas/gogopass-billing-ledger.schema';
import { OpsAlertService } from '../src/ops-alert/ops-alert.service';
import { User, UserSchema } from '../src/user/schemas/user.schema';

/**
 * Drives the REAL GoGoPassReconciliationService aggregations against a real
 * replica set. The paid_not_member and member_not_paid candidate queries are
 * aggregation pipelines ($group, $lookup, $facet); a Jest mock of `aggregate`
 * can only echo what the test feeds it, so it cannot prove which accounts the
 * pipeline actually selects once more than one batch of healthy members exists.
 *
 * RevenueCat, the projection and ops alerts are fakes at the service boundary:
 * the question here is candidate selection, not the projection itself.
 *
 * Runs only when MONGO_URI is set, for example:
 *   MONGO_URI='mongodb://127.0.0.1:27017/gogopass_stress?replicaSet=rs0' \
 *     npm run test:e2e -w gogocash-api -- gogopass-reconciliation
 * Every collection is scoped to this run and dropped afterwards.
 */
const MONGO_URI = process.env.MONGO_URI;
const suite = MONGO_URI ? describe : describe.skip;

const RUN = `${Date.now()}_${process.pid}`;
const HOUR = 60 * 60 * 1_000;
const DAY = 24 * HOUR;
const MONTHLY = 'gogopass_monthly_thb_v2';
/** More than one reconciliation batch (200) of accounts. */
const CROWD = 205;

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

/** Deterministic UUID-shaped app user id whose sort position is controlled. */
function appUserId(prefix: string, index: number): string {
  return `${prefix.repeat(8)}-0000-4000-8000-${String(index).padStart(12, '0')}`;
}

type Completed = Extract<
  GoGoPassReconciliationReceipt,
  { paidNotMember: unknown }
>;

suite('GoGoPass reconciliation — real Mongo', () => {
  let connection: mongoose.Connection;
  let ledgerModel: Model<GoGoPassBillingEvent>;
  let membershipModel: Model<Membership>;
  let userModel: Model<User>;
  let service: GoGoPassReconciliationService;
  const activeByAppUserId = new Map<string, boolean>();
  const provider = {
    getEntitlement: jest.fn(async (id: string) => ({
      environment: 'production' as const,
      expiresAt: new Date(Date.now() + 20 * DAY),
      isActive: activeByAppUserId.get(id) ?? true,
      originalAppUserId: id,
      productId: MONTHLY,
      providerObservedAt: new Date(),
      status: 'active' as const,
    })),
  };
  const entitlements = { syncByAppUserIds: jest.fn() };
  const opsAlerts = {
    dispatch: jest.fn(async (_input: unknown) => ({ status: 'sent' })),
  };

  beforeAll(async () => {
    // Indexes stay off: the production schemas are migration-owned and the
    // User schema's unique legacy indexes would reject these minimal fixtures.
    connection = await mongoose
      .createConnection(MONGO_URI as string, { autoIndex: false })
      .asPromise();
    ledgerModel = connection.model(
      GoGoPassBillingEvent.name,
      GoGoPassBillingEventSchema,
      `gogopass_billing_events_recon_e2e_${RUN}`,
    );
    membershipModel = connection.model(
      Membership.name,
      MembershipSchema,
      `memberships_recon_e2e_${RUN}`,
    );
    userModel = connection.model(
      User.name,
      UserSchema,
      `users_recon_e2e_${RUN}`,
    );
    const moduleRef = await Test.createTestingModule({
      providers: [
        GoGoPassReconciliationService,
        {
          provide: getModelToken(GoGoPassBillingEvent.name),
          useValue: ledgerModel,
        },
        { provide: getModelToken(Membership.name), useValue: membershipModel },
        { provide: getModelToken(User.name), useValue: userModel },
        { provide: CustomerEntitlementService, useValue: entitlements },
        { provide: REVENUECAT_ENTITLEMENT_PROVIDER, useValue: provider },
        { provide: REVENUECAT_OPTIONS, useValue: revenueCatOptions },
        {
          provide: GOGOPASS_BILLING_LEDGER_OPTIONS,
          useValue: { ledgerMode: 'shadow', reconciliationEnabled: true },
        },
        { provide: OpsAlertService, useValue: opsAlerts },
      ],
    }).compile();
    service = moduleRef.get(GoGoPassReconciliationService);
  });

  afterAll(async () => {
    if (!connection) return;
    for (const model of [ledgerModel, membershipModel, userModel]) {
      await model?.collection.drop().catch(() => undefined);
    }
    await connection.close();
  });

  beforeEach(async () => {
    activeByAppUserId.clear();
    pendingUsers.length = 0;
    provider.getEntitlement.mockClear();
    entitlements.syncByAppUserIds.mockReset();
    opsAlerts.dispatch.mockClear();
    await Promise.all([
      ledgerModel.collection.deleteMany({}),
      membershipModel.collection.deleteMany({}),
      userModel.collection.deleteMany({}),
    ]);
  });

  const pendingUsers: Array<Record<string, unknown>> = [];

  /** Queues an account; {@link flushUsers} writes the queue in one batch. */
  function seedUser(id: string, overrides: Record<string, unknown> = {}) {
    const _id = new Types.ObjectId();
    pendingUsers.push({
      _id,
      anonymized_at: null,
      deletion_requested_at: null,
      disabled: false,
      revenuecat_app_user_id: id,
      ...overrides,
    });
    return _id;
  }

  async function flushUsers() {
    if (pendingUsers.length === 0) return;
    await userModel.collection.insertMany(pendingUsers.splice(0));
  }

  function ledgerRow(id: string, observedAt: Date, index: number) {
    return {
      app_user_id: id,
      createdAt: observedAt,
      currency: 'THB',
      environment: 'production',
      event_id: `evt-${RUN}-${id}`,
      event_type: 'initial',
      expires_at: new Date(observedAt.getTime() + 30 * DAY),
      observed_at: observedAt,
      period_type: 'normal',
      price_minor: 4_900,
      product_id: MONTHLY,
      provider: 'revenuecat',
      provider_event_type: 'INITIAL_PURCHASE',
      received_at: observedAt,
      store: 'play_store',
      store_transaction_id: `GPA.e2e-${RUN}-${index}`,
      verification: 'reported',
    };
  }

  function membershipRow(
    userId: Types.ObjectId,
    id: string,
    now: Date,
    overrides: Record<string, unknown> = {},
  ) {
    return {
      end_date: new Date(now.getTime() + 20 * DAY),
      last_verified_at: new Date(now.getTime() - HOUR),
      provider_app_user_id: id,
      provider_environment: 'production',
      provider_product_id: MONTHLY,
      source: 'revenuecat',
      start_date: new Date(now.getTime() - 10 * DAY),
      status: 'active',
      tier_id: new Types.ObjectId(revenueCatOptions.tierId),
      user_id: userId,
      ...overrides,
    };
  }

  async function run(now: Date): Promise<Completed> {
    await flushUsers();
    const receipt = await service.runReconciliation(now);
    if ('skipped' in receipt && receipt.skipped !== undefined) {
      throw new Error(`reconciliation skipped: ${receipt.skipped}`);
    }
    return receipt as Completed;
  }

  it('finds a paid-not-member that sorts after more than a batch of healthy members', async () => {
    const now = new Date();
    const ledger: Array<Record<string, unknown>> = [];
    const memberships: Array<Record<string, unknown>> = [];
    for (let index = 0; index < CROWD; index += 1) {
      const id = appUserId('0', index);
      const userId = seedUser(id);
      // Healthy members hold the NEWEST evidence and the FIRST ids, so the
      // unrecorded payer is last in any ordering the job might use.
      ledger.push(
        ledgerRow(id, new Date(now.getTime() - 2 * DAY + index * 1_000), index),
      );
      memberships.push(membershipRow(userId, id, now));
    }
    const orphan = 'ffffffff-ffff-4fff-bfff-ffffffffffff';
    const orphanUser = seedUser(orphan);
    ledger.push(ledgerRow(orphan, new Date(now.getTime() - 10 * DAY), CROWD));
    await ledgerModel.collection.insertMany(ledger);
    await membershipModel.collection.insertMany(memberships);
    // The healing projection: RevenueCat still reports the purchase active,
    // so the sync writes the missing Membership row.
    entitlements.syncByAppUserIds.mockImplementation(async ([id]: string[]) => {
      if (id === orphan) {
        await membershipModel.collection.insertOne(
          membershipRow(orphanUser, orphan, now, { last_verified_at: now }),
        );
      }
      return [];
    });

    const receipt = await run(now);

    expect(receipt.paidNotMember).toMatchObject({
      checked: 1,
      deferred: 0,
      healed: 1,
      unresolved: 0,
    });
    // Healthy members never cost a RevenueCat call.
    expect(provider.getEntitlement.mock.calls).toEqual([[orphan]]);
    expect(entitlements.syncByAppUserIds).toHaveBeenCalledWith([orphan], now);
    expect(opsAlerts.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        batchSize: 1,
        event: 'ops.gogopass.paid_not_member',
        vars: expect.objectContaining({ healed: '1', unresolved: '0' }),
      }),
    );
  });

  it('matches the membership case-insensitively, like the projection stores it', async () => {
    const now = new Date();
    const upper = 'ABCDEF01-2345-4678-9ABC-DEF012345678';
    const userId = seedUser(upper);
    await ledgerModel.collection.insertOne(
      ledgerRow(upper, new Date(now.getTime() - DAY), 0),
    );
    // Membership.provider_app_user_id is a lowercase field.
    await membershipModel.collection.insertOne(
      membershipRow(userId, upper.toLowerCase(), now),
    );

    const receipt = await run(now);

    expect(receipt.paidNotMember).toMatchObject({ checked: 0, deferred: 0 });
    expect(provider.getEntitlement).not.toHaveBeenCalled();
    expect(opsAlerts.dispatch).not.toHaveBeenCalled();
  });

  it('checks the newest unexplained purchase first and reports the rest as deferred', async () => {
    const now = new Date();
    const ledger: Array<Record<string, unknown>> = [];
    // Refunded or revoked purchases: the ledger still shows a running paid
    // period, RevenueCat says inactive (superseded), and there is no member.
    for (let index = 0; index < CROWD + 6; index += 1) {
      const id = appUserId('1', index);
      activeByAppUserId.set(id, false);
      ledger.push(
        ledgerRow(
          id,
          new Date(now.getTime() - 20 * DAY + index * 1_000),
          index,
        ),
      );
    }
    const fresh = 'eeeeeeee-eeee-4eee-beee-eeeeeeeeeeee';
    ledger.push(ledgerRow(fresh, new Date(now.getTime() - 2 * HOUR), 999));
    await ledgerModel.collection.insertMany(ledger);
    entitlements.syncByAppUserIds.mockRejectedValue(
      new Error('A valid GoGoPass pilot enrollment permit is required.'),
    );

    const receipt = await run(now);

    expect(receipt.paidNotMember).toMatchObject({
      checked: 200,
      deferred: CROWD + 6 + 1 - 200,
      superseded: 199,
      unresolved: 1,
    });
    const checkedIds = provider.getEntitlement.mock.calls.map(([id]) => id);
    expect(checkedIds).toContain(fresh);
    // The deferred accounts are exactly the oldest evidence.
    for (let index = 0; index < 12; index += 1) {
      expect(checkedIds).not.toContain(appUserId('1', index));
    }
    expect(opsAlerts.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'ops.gogopass.paid_not_member',
        vars: expect.objectContaining({ unresolved: '1' }),
      }),
    );
  });

  it('never spends the batch on transactions the ledger records as refunded, so an older unexplained purchase is still checked', async () => {
    const now = new Date();
    const ledger: Array<Record<string, unknown>> = [];
    // Refunded annual purchases: the charge row's paid period still runs for
    // months, but the ledger holds the refund for the same store transaction.
    for (let index = 0; index < CROWD; index += 1) {
      const id = appUserId('5', index);
      activeByAppUserId.set(id, false);
      const charge = ledgerRow(
        id,
        new Date(now.getTime() - 5 * DAY + index * 1_000),
        index,
      );
      ledger.push(charge, {
        ...charge,
        // RevenueCat may report the refund under another alias of the member;
        // the store transaction is what ties it to the charge.
        app_user_id: index === 0 ? appUserId('6', 0) : id,
        event_id: `evt-${RUN}-${id}-refund`,
        event_type: 'refund',
        expires_at: new Date(now.getTime() - 4 * DAY),
        observed_at: new Date(now.getTime() - 4 * DAY + index * 1_000),
        price_minor: -4_900,
        provider_event_type: 'CANCELLATION',
        reason: 'customer_support',
      });
    }
    // A refund that was later reversed: the purchase counts again.
    const reinstated = appUserId('7', 1);
    const reinstatedCharge = ledgerRow(
      reinstated,
      new Date(now.getTime() - 3 * DAY),
      5_000,
    );
    ledger.push(
      reinstatedCharge,
      {
        ...reinstatedCharge,
        event_id: `evt-${RUN}-${reinstated}-refund`,
        event_type: 'refund',
        observed_at: new Date(now.getTime() - 2 * DAY),
        price_minor: -4_900,
        provider_event_type: 'CANCELLATION',
      },
      {
        ...reinstatedCharge,
        event_id: `evt-${RUN}-${reinstated}-reversed`,
        event_type: 'refund_reversed',
        observed_at: new Date(now.getTime() - DAY),
        provider_event_type: 'REFUND_REVERSED',
      },
    );
    // The oldest evidence of all: a paid purchase that never became a member.
    const orphan = appUserId('8', 1);
    const orphanUser = seedUser(orphan);
    ledger.push(ledgerRow(orphan, new Date(now.getTime() - 20 * DAY), 6_000));
    await ledgerModel.collection.insertMany(ledger);
    entitlements.syncByAppUserIds.mockImplementation(async ([id]: string[]) => {
      if (id === orphan) {
        await membershipModel.collection.insertOne(
          membershipRow(orphanUser, orphan, now, { last_verified_at: now }),
        );
      }
      return [];
    });

    const receipt = await run(now);

    expect(receipt.paidNotMember).toMatchObject({
      checked: 2,
      deferred: 0,
      healed: 1,
      superseded: 0,
      unresolved: 1,
    });
    expect(provider.getEntitlement.mock.calls.map(([id]) => id).sort()).toEqual(
      [reinstated, orphan].sort(),
    );
  });

  it('never lets a settled or already-member purchase into the paid check', async () => {
    const now = new Date();
    const recent = appUserId('2', 1);
    const expired = appUserId('2', 2);
    seedUser(recent);
    seedUser(expired);
    await ledgerModel.collection.insertMany([
      // Still inside the 1h settle window of its own webhook.
      ledgerRow(recent, new Date(now.getTime() - 10 * 60 * 1_000), 1),
      // Paid period already over.
      {
        ...ledgerRow(expired, new Date(now.getTime() - 40 * DAY), 2),
        expires_at: new Date(now.getTime() - DAY),
      },
    ]);

    const receipt = await run(now);

    expect(receipt.paidNotMember).toMatchObject({ checked: 0, deferred: 0 });
    expect(provider.getEntitlement).not.toHaveBeenCalled();
  });

  it('re-checks a stale eligible member behind more than a batch of stale disabled or deleted accounts', async () => {
    const now = new Date();
    const memberships: Array<Record<string, unknown>> = [];
    for (let index = 0; index < CROWD; index += 1) {
      const id = appUserId('3', index);
      // The sync skips these accounts, so their rows are never re-stamped and
      // would otherwise hold the front of the stalest-first queue forever.
      const userId = seedUser(
        id,
        index % 3 === 0
          ? { disabled: true }
          : index % 3 === 1
            ? { deletion_requested_at: new Date(now.getTime() - DAY) }
            : { anonymized_at: new Date(now.getTime() - DAY) },
      );
      memberships.push(
        membershipRow(userId, id, now, {
          last_verified_at: new Date(now.getTime() - 30 * DAY + index * 1_000),
        }),
      );
    }
    const stale = appUserId('4', 1);
    const staleUser = seedUser(stale);
    memberships.push(
      membershipRow(staleUser, stale, now, {
        last_verified_at: new Date(now.getTime() - 2 * DAY),
      }),
    );
    await membershipModel.collection.insertMany(memberships);
    activeByAppUserId.set(stale, false);
    // The projection expires the membership RevenueCat reports ended.
    entitlements.syncByAppUserIds.mockImplementation(async ([id]: string[]) => {
      await membershipModel.collection.updateOne(
        { provider_app_user_id: id },
        {
          $set: { end_date: new Date(now.getTime() - HOUR), status: 'expired' },
        },
      );
      return [];
    });

    const receipt = await run(now);

    expect(receipt.memberNotPaid).toMatchObject({
      deferred: 0,
      expired: 1,
      ineligible: CROWD,
      scanned: 1,
      unresolved: 0,
    });
    expect(provider.getEntitlement.mock.calls).toEqual([[stale]]);
    expect(opsAlerts.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'ops.gogopass.member_not_paid',
        vars: expect.objectContaining({ count: '1', unresolved: '0' }),
      }),
    );
  });
});
