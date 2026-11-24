import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  ConflictException,
  HttpException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

import { captureEveryLog } from 'src/test-support/capture-every-log';
import type {
  CustomerEntitlementPort,
  EntitlementWrite,
} from './customer-entitlement.port';
import { CustomerEntitlementService } from './customer-entitlement.service';
import { GOGOPASS_PILOT_MEMBER_CAP } from './gogopass-benefits';
import type { RevenueCatOptions } from './revenuecat.types';

/**
 * #6404 Part 6: `CustomerEntitlementService` on a stub of its port, in CI.
 * It pins what the service does with each named answer the port gives where
 * the service used to read a store error code (`'duplicate'` from the slot
 * reservation, the app user id claim and the purchase projection), that a
 * store failure reaches the caller as the same object with nothing after it
 * run and nothing logged, that RevenueCat is never called while a port call
 * is in flight, and that the adapter cannot reach a provider at all.
 */
const HEX = '6404c0b60100000000000001';
const TIER_HEX = '6404c0b60200000000000001';
const RC = '6404abcd-0000-4000-8000-000000000001';
const OTHER_RC = '6404abcd-0000-4000-8000-000000000007';
const ATTEMPT = '6404aaaa-0000-4000-8000-000000000001';
const NOW = new Date('2026-11-22T05:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;

type Method = keyof CustomerEntitlementPort;
type Impl = (...args: never[]) => unknown;

const ACTIVE_SNAPSHOT = {
  environment: 'production',
  expiresAt: new Date(NOW.getTime() + 30 * DAY),
  isActive: true,
  managementUrl: 'https://billing.example.invalid/manage',
  originalAppUserId: RC,
  originalPurchaseAt: NOW,
  productId: 'gogopass_monthly_thb',
  providerObservedAt: NOW,
  purchasedAt: NOW,
  status: 'active',
  store: 'play_store',
  willRenew: true,
};

const revenueCatMembership = (fields: Record<string, unknown> = {}) => ({
  _id: '6404c0b60300000000000001',
  user_id: HEX,
  tier_id: TIER_HEX,
  source: 'revenuecat',
  status: 'active',
  start_date: NOW,
  end_date: new Date(NOW.getTime() + 30 * DAY),
  provider_entitlement_id: 'gogopass',
  provider_environment: 'production',
  provider_product_id: 'gogopass_monthly_thb',
  provider_status: 'active',
  provider_observed_at: NOW,
  last_verified_at: NOW,
  ...fields,
});

function setup(
  overrides: Partial<Record<Method, Impl>> = {},
  optionFields: Partial<RevenueCatOptions> = {},
) {
  const calls: Array<[Method, unknown[]]> = [];
  const inFlight = { count: 0 };
  const defaults: Record<Method, Impl> = {
    findBillingMember: async () => ({ _id: HEX, revenuecat_app_user_id: RC }),
    claimAppUserId: async () => ({
      outcome: 'written',
      row: { _id: HEX, revenuecat_app_user_id: RC },
    }),
    findEligibleMembersByAppUserIds: async () => [],
    projectMembershipBadge: async () => undefined,
    findEnrollmentTier: async () => ({ is_active: true }),
    findPurchaseTier: async () => ({ is_active: true }),
    findMembership: async () => null,
    findRevenueCatMembership: async () => null,
    expireMembership: async () => null,
    writePurchasedMembership: async (_fence: never, fields: never) => ({
      outcome: 'written',
      row: { ...(fields as object) },
    }),
    findPermit: async () => null,
    reserveSlot: async (reservation: never) => ({
      outcome: 'written',
      row: {
        status: 'reserved',
        reservation_attempt_id: (reservation as { attemptId: string })
          .attemptId,
        reserved_until: (reservation as { reservedUntil: Date }).reservedUntil,
      },
    }),
    releaseReservation: async () => true,
    startPurchase: async () => ({
      status: 'purchase_started',
      reservation_attempt_id: ATTEMPT,
    }),
    findStartedPurchase: async () => null,
    activateStartedPurchase: async () => undefined,
    countCommittedSeats: async () => 0,
    hasActivatedPermit: async () => true,
    activatePermit: async () => true,
    releaseAfterInactiveLooks: async () => false,
    recordInactiveLook: async () => undefined,
    countIncompatibleQuests: async () => 0,
  };
  const port = {} as Record<Method, jest.Mock>;
  for (const [name, impl] of Object.entries({ ...defaults, ...overrides })) {
    port[name as Method] = jest.fn(async (...args: unknown[]) => {
      calls.push([name as Method, args]);
      inFlight.count += 1;
      try {
        return await (impl as (...a: unknown[]) => unknown)(...args);
      } finally {
        inFlight.count -= 1;
      }
    });
  }
  const providerCalls: Array<{ appUserId: string; portCallsInFlight: number }> =
    [];
  const provider = {
    getEntitlement: jest.fn(async (appUserId: string) => {
      providerCalls.push({ appUserId, portCallsInFlight: inFlight.count });
      return ACTIVE_SNAPSHOT;
    }),
  };
  const options: RevenueCatOptions = {
    acceptedEnvironment: 'production',
    apiBaseUrl: 'https://api.example.invalid/v1',
    apiKey: 'test-only',
    enabled: true,
    entitlementId: 'gogopass',
    productIds: ['gogopass_annual_thb', 'gogopass_monthly_thb'],
    pilotUserIds: [HEX],
    purchaseOpensAt: null,
    restoreBehavior: 'keep_original',
    tierId: TIER_HEX,
    webhookAuthorization: 'Bearer test-only',
    webhookHmacSecret: 'test-only',
    ...optionFields,
  };
  const service = new CustomerEntitlementService(
    port as unknown as CustomerEntitlementPort,
    {
      enabled: true,
      durableJournalRequired: async () => true,
    } as never,
    provider as never,
    options,
    { assertReady: async () => undefined } as never,
  );
  const named = (method: Method) =>
    calls.filter(([name]) => name === method).map(([, args]) => args);
  return { service, port, calls, named, provider, providerCalls };
}

const duplicate = async (): Promise<EntitlementWrite<never>> => ({
  outcome: 'duplicate',
});
const storeDown = () => Object.assign(new Error('store down'), { code: 91 });

describe('CustomerEntitlementService on its port: the slot reservation (#6404 Part 6)', () => {
  it("after a 'duplicate' slot it reads the member's permit once, then tries the next slot", async () => {
    let slot = 0;
    const { service, calls, named } = setup({
      reserveSlot: async () => {
        slot += 1;
        return slot === 1
          ? { outcome: 'duplicate' }
          : {
              outcome: 'written',
              row: {
                status: 'reserved',
                reservation_attempt_id: ATTEMPT,
                reserved_until: new Date(NOW.getTime() + DAY),
              },
            };
      },
    });
    await expect(
      service.reserveEnrollment(HEX, ATTEMPT, NOW),
    ).resolves.toStrictEqual({
      permit: {
        status: 'reserved',
        attemptId: ATTEMPT,
        expiresAt: new Date(NOW.getTime() + DAY).toISOString(),
      },
    });
    const tail = calls
      .map(([name]) => name)
      .slice(calls.findIndex(([name]) => name === 'findPermit'));
    expect(tail).toStrictEqual([
      'findPermit',
      'reserveSlot',
      'findPermit',
      'reserveSlot',
    ]);
    expect(named('reserveSlot').map(([r]) => r)).toStrictEqual([
      {
        appUserId: RC,
        attemptId: ATTEMPT,
        now: NOW,
        reservedUntil: new Date(NOW.getTime() + DAY),
        slot: 1,
        userId: HEX,
      },
      {
        appUserId: RC,
        attemptId: ATTEMPT,
        now: NOW,
        reservedUntil: new Date(NOW.getTime() + DAY),
        slot: 2,
        userId: HEX,
      },
    ]);
  });

  it('moves to the next slot without reading the permit when a write answers no row', async () => {
    let slot = 0;
    const { service, calls } = setup({
      reserveSlot: async () => {
        slot += 1;
        return slot === 1
          ? { outcome: 'written', row: null }
          : {
              outcome: 'written',
              row: { status: 'reserved', reservation_attempt_id: ATTEMPT },
            };
      },
    });
    await service.reserveEnrollment(HEX, ATTEMPT, NOW);
    expect(calls.filter(([name]) => name === 'findPermit')).toHaveLength(1);
  });

  it("answers the member's own activated permit read after a 'duplicate'", async () => {
    let reads = 0;
    const { service } = setup({
      reserveSlot: duplicate,
      findPermit: async () => {
        reads += 1;
        return reads === 1 ? null : { status: 'activated' };
      },
    });
    await expect(
      service.reserveEnrollment(HEX, ATTEMPT, NOW),
    ).resolves.toStrictEqual({ permit: { status: 'activated' } });
  });

  it("answers 409 GOGOPASS_PERMIT_CONFLICT when the read after a 'duplicate' shows another attempt's live reservation", async () => {
    let reads = 0;
    const { service, named } = setup({
      reserveSlot: duplicate,
      findPermit: async () => {
        reads += 1;
        return reads === 1
          ? null
          : {
              status: 'reserved',
              reservation_attempt_id: 'another-attempt',
              reserved_until: new Date(NOW.getTime() + DAY),
            };
      },
    });
    await expect(
      service.reserveEnrollment(HEX, ATTEMPT, NOW),
    ).rejects.toMatchObject({
      response: { code: 'GOGOPASS_PERMIT_CONFLICT', statusCode: 409 },
    });
    expect(named('reserveSlot')).toHaveLength(1);
  });

  it(`answers 409 GOGOPASS_PILOT_FULL after a 'duplicate' on each of the ${GOGOPASS_PILOT_MEMBER_CAP} slots, reading the permit once per slot and never calling RevenueCat`, async () => {
    const { service, named, provider } = setup({ reserveSlot: duplicate });
    await expect(
      service.reserveEnrollment(HEX, ATTEMPT, NOW),
    ).rejects.toMatchObject({
      response: { code: 'GOGOPASS_PILOT_FULL', statusCode: 409 },
    });
    expect(
      named('reserveSlot').map(([r]) => (r as { slot: number }).slot),
    ).toStrictEqual(
      Array.from({ length: GOGOPASS_PILOT_MEMBER_CAP }, (_, i) => i + 1),
    );
    expect(named('findPermit')).toHaveLength(GOGOPASS_PILOT_MEMBER_CAP + 1);
    expect(provider.getEntitlement).not.toHaveBeenCalled();
  });

  it('rejects with the same store error, no HttpException, when a slot write fails, and tries no other slot', async () => {
    const down = storeDown();
    const { service, named } = setup({
      reserveSlot: async () => {
        throw down;
      },
    });
    const error = await service
      .reserveEnrollment(HEX, ATTEMPT, NOW)
      .catch((caught: unknown) => caught);
    expect(error).toBe(down);
    expect(error).not.toBeInstanceOf(HttpException);
    expect(named('reserveSlot')).toHaveLength(1);
    expect(named('findPermit')).toHaveLength(1);
  });
});

describe('CustomerEntitlementService on its port: the app user id claim (#6404 Part 6)', () => {
  const noId = async () => ({ _id: HEX });

  it('claims an id for a member who has none, and answers with it', async () => {
    const { service, named } = setup({ findBillingMember: noId });
    const status = await service.getSubscriptionStatus(HEX, NOW);
    expect(status).toMatchObject({ appUserId: RC });
    const [[userId, candidate]] = named('claimAppUserId');
    expect(userId).toBe(HEX);
    expect(candidate).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  it.each([
    ["a 'duplicate' claim", duplicate],
    [
      'a claim that matched nothing',
      async () => ({ outcome: 'written' as const, row: null }),
    ],
  ])(
    'after %s it reads the member again and answers the id another request set',
    async (_, claim) => {
      let reads = 0;
      const { service, calls } = setup({
        findBillingMember: async () => {
          reads += 1;
          return reads === 1
            ? { _id: HEX }
            : { _id: HEX, revenuecat_app_user_id: OTHER_RC };
        },
        claimAppUserId: claim,
      });
      await expect(
        service.getSubscriptionStatus(HEX, NOW),
      ).resolves.toMatchObject({ appUserId: OTHER_RC });
      expect(calls.slice(0, 3).map(([name]) => name)).toStrictEqual([
        'findBillingMember',
        'claimAppUserId',
        'findBillingMember',
      ]);
    },
  );

  it("answers 503 'Membership identity could not be created.' after three refused claims", async () => {
    const { service, named } = setup({
      findBillingMember: noId,
      claimAppUserId: duplicate,
    });
    const error = await service
      .getSubscriptionStatus(HEX, NOW)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect((error as Error).message).toBe(
      'Membership identity could not be created.',
    );
    expect(named('claimAppUserId')).toHaveLength(3);
    expect(named('findBillingMember')).toHaveLength(4);
  });

  it('rejects with the same store error when a claim fails, and reads nothing after it', async () => {
    const down = storeDown();
    const { service, calls } = setup({
      findBillingMember: noId,
      claimAppUserId: async () => {
        throw down;
      },
    });
    await expect(service.getSubscriptionStatus(HEX, NOW)).rejects.toBe(down);
    expect(calls.map(([name]) => name)).toStrictEqual([
      'findBillingMember',
      'claimAppUserId',
    ]);
  });

  it.each([
    ['no member has the id (or it is not one)', async () => null],
    ['the member is disabled', async () => ({ _id: HEX, disabled: true })],
  ])(
    'answers 401 User not found when %s, reading nothing else',
    async (_, read) => {
      const { service, calls } = setup({ findBillingMember: read });
      await expect(
        service.getSubscriptionStatus(HEX, NOW),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(calls.map(([name]) => name)).toStrictEqual(['findBillingMember']);
    },
  );
});

describe('CustomerEntitlementService on its port: the purchase projection (#6404 Part 6)', () => {
  it.each([
    ["a 'duplicate' write", duplicate],
    [
      'a write that answers no row',
      async () => ({ outcome: 'written' as const, row: null }),
    ],
  ])(
    'after %s it reads the membership again and answers and badges from that row',
    async (_, write) => {
      let reads = 0;
      const newer = revenueCatMembership({
        provider_status: 'billing_issue',
        end_date: new Date(NOW.getTime() + 60 * DAY),
      });
      const { service, named, calls } = setup({
        findMembership: async () => {
          reads += 1;
          return reads === 1 ? null : newer;
        },
        writePurchasedMembership: write,
      });
      await expect(service.sync(HEX, NOW)).resolves.toMatchObject({
        isActive: true,
        status: 'billing_issue',
        currentPeriodEnd: newer.end_date.toISOString(),
      });
      const names = calls.map(([name]) => name);
      const written = names.indexOf('writePurchasedMembership');
      expect(names.slice(written, written + 3)).toStrictEqual([
        'writePurchasedMembership',
        'findMembership',
        'projectMembershipBadge',
      ]);
      expect(named('projectMembershipBadge')).toStrictEqual([[HEX, RC, true]]);
    },
  );

  it("answers 409 when the race read after a 'duplicate' finds a manual membership", async () => {
    let reads = 0;
    const { service } = setup({
      findMembership: async () => {
        reads += 1;
        return reads === 1 ? null : revenueCatMembership({ source: 'admin' });
      },
      writePurchasedMembership: duplicate,
    });
    await expect(service.sync(HEX, NOW)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('rejects with the same store error when the write fails, and badges nobody', async () => {
    const down = storeDown();
    const { service, named } = setup({
      writePurchasedMembership: async () => {
        throw down;
      },
    });
    await expect(service.sync(HEX, NOW)).rejects.toBe(down);
    expect(named('projectMembershipBadge')).toStrictEqual([]);
  });

  it('hands the port the ids as text and the tier id in lower case, as the ObjectId printed it, and keeps the stored tier assignment', async () => {
    const assignedAt = new Date(NOW.getTime() - 40 * DAY);
    const { service, named } = setup(
      {
        findMembership: async () =>
          revenueCatMembership({
            end_date: NOW,
            tier_assignment_started_at: assignedAt,
            start_date: new Date(NOW.getTime() - 40 * DAY),
          }),
      },
      { tierId: TIER_HEX.toUpperCase() },
    );
    await service.sync(HEX, NOW);
    expect(named('findPurchaseTier')).toStrictEqual([[TIER_HEX.toUpperCase()]]);
    const [[fence, fields]] = named('writePurchasedMembership') as Array<
      [unknown, Record<string, unknown>]
    >;
    expect(fence).toStrictEqual({ observedAt: NOW, userId: HEX });
    expect(fields.user_id).toBe(HEX);
    expect(fields.tier_id).toBe(TIER_HEX);
    expect(fields.tier_assignment_started_at).toStrictEqual(assignedAt);
    expect(
      (fields.provider_entitlement_periods as Array<{ tier_id: unknown }>).map(
        (period) => period.tier_id,
      ),
    ).toStrictEqual([TIER_HEX]);
  });
});

describe('CustomerEntitlementService on its port: RevenueCat stays outside the store (#6404 Part 6)', () => {
  it('calls RevenueCat only while no port call is in flight: sync, the webhook sync of two members, and the refresh', async () => {
    const { service, providerCalls } = setup({
      findEligibleMembersByAppUserIds: async () => [
        { _id: HEX, revenuecat_app_user_id: RC },
        { _id: '6404c0b60100000000000002', revenuecat_app_user_id: OTHER_RC },
      ],
      findStartedPurchase: async () => ({
        _id: '6404c0b60400000000000001',
        app_user_id: RC,
        user_id: HEX,
        status: 'purchase_started',
      }),
    });
    await service.sync(HEX, NOW);
    await service.syncByAppUserIds([RC, OTHER_RC], NOW);
    await service.reconcilePurchaseStartedAppUserId(RC, NOW);
    expect(providerCalls).toStrictEqual([
      { appUserId: RC, portCallsInFlight: 0 },
      { appUserId: RC, portCallsInFlight: 0 },
      { appUserId: OTHER_RC, portCallsInFlight: 0 },
      { appUserId: RC, portCallsInFlight: 0 },
    ]);
  });

  it('never calls RevenueCat to reserve, release or start a purchase', async () => {
    const { service, provider } = setup({
      findPermit: async () => null,
    });
    await service.reserveEnrollment(HEX, ATTEMPT, NOW);
    await service.releaseEnrollment(HEX, ATTEMPT);
    await service.startEnrollmentPurchase(HEX, ATTEMPT, NOW);
    expect(provider.getEntitlement).not.toHaveBeenCalled();
  });

  it('the adapter imports no provider, HTTP client, or RevenueCat or Stripe module', () => {
    const source = readFileSync(
      path.join(__dirname, 'customer-entitlement.mongo.adapter.ts'),
      'utf8',
    );
    const imports = [...source.matchAll(/from '([^']+)'/g)].map((m) => m[1]);
    expect(imports.sort()).toStrictEqual(
      [
        '@nestjs/common',
        '@nestjs/mongoose',
        'mongoose',
        'src/admin/membership/schemas/membership-tier.schema',
        'src/admin/membership/schemas/membership.schema',
        'src/point/schemas/quest.schema',
        'src/user/schemas/user.schema',
        './customer-entitlement.port',
        './schemas/gogopass-enrollment-permit.schema',
      ].sort(),
    );
  });
});

describe('CustomerEntitlementService on its port: nothing is logged (#6404 Part 6)', () => {
  it('logs nothing on any of these paths, failures included, and so never prints a member id or an app user id', async () => {
    const capture = captureEveryLog();
    try {
      await setup().service.sync(HEX, NOW);
      await setup({ reserveSlot: duplicate })
        .service.reserveEnrollment(HEX, ATTEMPT, NOW)
        .catch(() => undefined);
      await setup({
        findBillingMember: async () => ({ _id: HEX }),
        claimAppUserId: duplicate,
      })
        .service.getSubscriptionStatus(HEX, NOW)
        .catch(() => undefined);
      await setup({ writePurchasedMembership: duplicate }).service.sync(
        HEX,
        NOW,
      );
      await setup({
        writePurchasedMembership: async () => {
          throw storeDown();
        },
      })
        .service.sync(HEX, NOW)
        .catch(() => undefined);
      expect(capture.calls).toStrictEqual([]);
      expect(capture.dump()).not.toContain(HEX);
      expect(capture.dump()).not.toContain(RC);
    } finally {
      capture.restore();
    }
  });
});
