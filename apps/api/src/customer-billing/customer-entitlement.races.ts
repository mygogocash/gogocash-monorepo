import { Types } from 'mongoose';

import type {
  CustomerEntitlementContractHarness,
  EntitlementCollection,
} from './customer-entitlement.port.contract';
import type {
  CustomerEntitlementPort,
  MembershipProjectionFence,
  MembershipPurchaseFields,
} from './customer-entitlement.port';
import { CustomerEntitlementService } from './customer-entitlement.service';
import { GOGOPASS_PILOT_MEMBER_CAP } from './gogopass-benefits';
import type { RevenueCatOptions } from './revenuecat.types';

/**
 * #6404 Part 6: the races the #6404 Plan names for this Part, run on the real
 * `CustomerEntitlementService` over the port the harness gives (the real
 * adapter on the in-memory store in CI, on a real replica set with the
 * GoGoPass unique indexes in `npm run test:mongo`). RevenueCat, the quest
 * journal and the index readiness check are stand-ins; data is synthetic.
 *
 * Each duplicate-key path of the service has one: two members reserving at
 * once get different slots and the pilot cap holds, one member reserving
 * twice at once keeps one permit (the slot loop); two members drawing one new
 * RevenueCat app user id at once keep it once, the loser drawing again (the
 * claim; the specs' `jest.mock('node:crypto')` hands out the draws listed in
 * `__entitlementRaceUuids`, every other draw is the real one); two
 * projections of one member keep one membership, the older resolved through
 * the race read (the purchase upsert). Two first requests of one member keep
 * one id through the claim that matches nothing. The activation and a
 * purchase start on one permit end in one of the two consistent states in
 * either order. Where the outcome turns on timing, a gate holds the port
 * calls so each order is forced, then the same calls also run freely.
 */
const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-11-22T05:00:00.000Z');
const hexOf = (group: number, n: number): string =>
  `6404c0b6${group.toString(16).padStart(2, '0')}${n
    .toString(16)
    .padStart(14, '0')}`;
const oid = (group: number, n: number) => new Types.ObjectId(hexOf(group, n));
const memberHex = (n: number) => hexOf(1, n);
const TIER_HEX = hexOf(2, 1);
const rc = (n: number) =>
  `6404abcd-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
const attempt = (n: number) =>
  `6404aaaa-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;

type Row = Record<string, unknown>;

const OPTIONS: RevenueCatOptions = {
  acceptedEnvironment: 'production',
  apiBaseUrl: 'https://api.example.invalid/v1',
  apiKey: 'test-only',
  enabled: true,
  entitlementId: 'gogopass',
  productIds: ['gogopass_annual_thb', 'gogopass_monthly_thb'],
  pilotUserIds: [memberHex(1), memberHex(2), memberHex(3)],
  purchaseOpensAt: null,
  restoreBehavior: 'keep_original',
  tierId: TIER_HEX,
  webhookAuthorization: 'Bearer test-only',
  webhookHmacSecret: 'test-only',
};

const snapshot = (observedAt: Date, expiresAt: Date) => ({
  environment: 'production',
  expiresAt,
  isActive: true,
  managementUrl: 'https://billing.example.invalid/manage',
  originalAppUserId: rc(1),
  originalPurchaseAt: new Date('2026-11-01T00:00:00.000Z'),
  productId: 'gogopass_monthly_thb',
  providerObservedAt: observedAt,
  purchasedAt: new Date('2026-11-01T00:00:00.000Z'),
  status: 'active',
  store: 'play_store',
  willRenew: true,
});

function serviceOver(
  port: CustomerEntitlementPort,
  snapshots: Array<ReturnType<typeof snapshot>> = [],
) {
  const queue = [...snapshots];
  return new CustomerEntitlementService(
    port,
    { enabled: true, durableJournalRequired: async () => true } as never,
    {
      getEntitlement: async () => {
        const next = queue.shift();
        if (!next) throw new Error('no snapshot left for this race');
        return next;
      },
    } as never,
    OPTIONS,
    { assertReady: async () => undefined } as never,
  );
}

/**
 * Holds every call of one port method until `count` have arrived, then lets
 * them run one at a time in `order`, each finishing before the next starts.
 */
function gatedPort(
  port: CustomerEntitlementPort,
  method: keyof CustomerEntitlementPort,
  count: number,
  order: (args: unknown[][]) => number[],
) {
  const waiting: Array<{
    args: unknown[];
    release: () => void;
    done: Promise<void>;
  }> = [];
  const answers: Array<{ args: unknown[]; answer: unknown }> = [];
  const proxy = new Proxy(port, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);
      if (typeof value !== 'function') return value;
      if (property !== method) return value.bind(target);
      return async (...args: unknown[]) => {
        let finish!: () => void;
        const done = new Promise<void>((resolve) => (finish = resolve));
        await new Promise<void>((release) => {
          waiting.push({ args, release, done });
          if (waiting.length === count) {
            void (async () => {
              for (const index of order(waiting.map((w) => w.args))) {
                waiting[index].release();
                await waiting[index].done;
              }
            })();
          }
        });
        try {
          const answer = await (
            value as (...a: unknown[]) => Promise<unknown>
          ).apply(target, args);
          answers.push({ args, answer });
          return answer;
        } finally {
          finish();
        }
      };
    },
  });
  return { port: proxy as CustomerEntitlementPort, answers };
}

/** The ids the specs' stand-in `randomUUID()` draws next, then real ones. */
const draws = globalThis as unknown as { __entitlementRaceUuids?: string[] };

const member = (n: number, fields: Row = {}): Row => ({
  _id: oid(1, n),
  email: `member.${n}@example.invalid`,
  ...fields,
});

export function describeCustomerEntitlementRaces(
  name: string,
  makeHarness: () => CustomerEntitlementContractHarness,
): void {
  describe(`CustomerEntitlementService races: ${name} (#6404 Part 6)`, () => {
    const h = makeHarness();
    beforeEach(async () => {
      draws.__entitlementRaceUuids = [];
      await h.reset();
      await h.store('membershiptiers', {
        _id: oid(2, 1),
        code: 'gogopass',
        is_active: true,
      });
    });

    const stored = (collection: EntitlementCollection) => h.rows(collection);

    it('two members reserving at once get different slots', async () => {
      await h.store(
        'users',
        member(1, { revenuecat_app_user_id: rc(1) }),
        member(2, { revenuecat_app_user_id: rc(2) }),
      );
      const service = serviceOver(h.port());
      const answers = await Promise.all([
        service.reserveEnrollment(memberHex(1), attempt(1), NOW),
        service.reserveEnrollment(memberHex(2), attempt(2), NOW),
      ]);
      expect(answers.map((a) => a.permit.status)).toStrictEqual([
        'reserved',
        'reserved',
      ]);
      const permits = await stored('gogopass_enrollment_permits');
      expect(permits).toHaveLength(2);
      expect(new Set(permits.map((p) => p.slot)).size).toBe(2);
      expect(permits.map((p) => String(p.user_id)).sort()).toStrictEqual([
        memberHex(1),
        memberHex(2),
      ]);
    });

    it(`the pilot cap holds: with ${GOGOPASS_PILOT_MEMBER_CAP - 1} seats taken, two members racing for the last seat leave one with 409 GOGOPASS_PILOT_FULL`, async () => {
      const taken = Array.from(
        { length: GOGOPASS_PILOT_MEMBER_CAP - 1 },
        (_, i) => ({
          _id: oid(4, i + 1),
          slot: i + 1,
          status: 'activated',
          user_id: oid(1, 100 + i),
          app_user_id: rc(100 + i),
          activated_at: new Date(NOW.getTime() - DAY),
          reconciliation_history: [],
        }),
      );
      await h.store('gogopass_enrollment_permits', ...taken);
      await h.store(
        'users',
        member(1, { revenuecat_app_user_id: rc(1) }),
        member(2, { revenuecat_app_user_id: rc(2) }),
      );
      const service = serviceOver(h.port());
      const settled = await Promise.allSettled([
        service.reserveEnrollment(memberHex(1), attempt(1), NOW),
        service.reserveEnrollment(memberHex(2), attempt(2), NOW),
      ]);
      expect(settled.map((s) => s.status).sort()).toStrictEqual([
        'fulfilled',
        'rejected',
      ]);
      const refused = settled.find(
        (s): s is PromiseRejectedResult => s.status === 'rejected',
      );
      expect(refused?.reason).toMatchObject({
        response: { code: 'GOGOPASS_PILOT_FULL', statusCode: 409 },
      });
      const permits = await stored('gogopass_enrollment_permits');
      expect(permits).toHaveLength(GOGOPASS_PILOT_MEMBER_CAP);
      expect(permits.filter((p) => p.status === 'reserved')).toHaveLength(1);
    });

    it('one member reserving twice at once keeps one permit: one attempt reserves, the other is refused with 409', async () => {
      await h.store('users', member(1, { revenuecat_app_user_id: rc(1) }));
      const service = serviceOver(h.port());
      const settled = await Promise.allSettled([
        service.reserveEnrollment(memberHex(1), attempt(1), NOW),
        service.reserveEnrollment(memberHex(1), attempt(2), NOW),
      ]);
      expect(settled.map((s) => s.status).sort()).toStrictEqual([
        'fulfilled',
        'rejected',
      ]);
      expect(
        settled.find((s): s is PromiseRejectedResult => s.status === 'rejected')
          ?.reason,
      ).toMatchObject({
        response: { code: 'GOGOPASS_PERMIT_CONFLICT', statusCode: 409 },
      });
      const permits = await stored('gogopass_enrollment_permits');
      expect(permits).toHaveLength(1);
      expect(String(permits[0].user_id)).toBe(memberHex(1));
    });

    it('two first requests of one member keep one RevenueCat app user id, and both answer it', async () => {
      await h.store('users', member(1));
      const service = serviceOver(h.port());
      const answers = await Promise.all([
        service.getSubscriptionStatus(memberHex(1), NOW),
        service.getSubscriptionStatus(memberHex(1), NOW),
      ]);
      const [user] = await stored('users');
      expect(typeof user.revenuecat_app_user_id).toBe('string');
      expect(
        answers.map((a) => (a as { appUserId: string }).appUserId),
      ).toStrictEqual([
        user.revenuecat_app_user_id,
        user.revenuecat_app_user_id,
      ]);
    });

    it("two members drawing one new id at once: one keeps it, the other's claim is refused as a duplicate, and it draws again", async () => {
      await h.store('users', member(1), member(2));
      const outcomes: string[] = [];
      const port = new Proxy(h.port(), {
        get(target, property, receiver) {
          const value = Reflect.get(target, property, receiver);
          if (typeof value !== 'function') return value;
          if (property !== 'claimAppUserId') return value.bind(target);
          return async (...args: unknown[]) => {
            const answer = (await value.apply(target, args)) as {
              outcome: string;
            };
            outcomes.push(answer.outcome);
            return answer;
          };
        },
      });
      draws.__entitlementRaceUuids = [rc(9), rc(9)];
      const answers = (await Promise.all([
        serviceOver(port).getSubscriptionStatus(memberHex(1), NOW),
        serviceOver(port).getSubscriptionStatus(memberHex(2), NOW),
      ])) as Array<{ appUserId: string }>;
      const ids = answers.map((answer) => answer.appUserId);
      expect(new Set(ids).size).toBe(2);
      expect(ids).toContain(rc(9));
      expect([...outcomes].sort()).toStrictEqual([
        'duplicate',
        'written',
        'written',
      ]);
      const users = await stored('users');
      expect(
        users.map((user) => user.revenuecat_app_user_id).sort(),
      ).toStrictEqual([...ids].sort());
    });

    describe('two projections of one member at once', () => {
      const older = snapshot(
        new Date(NOW.getTime() - 60_000),
        new Date('2026-12-20T00:00:00.000Z'),
      );
      const newer = snapshot(NOW, new Date('2026-12-22T00:00:00.000Z'));

      beforeEach(async () => {
        await h.store('users', member(1, { revenuecat_app_user_id: rc(1) }));
        await h.store('gogopass_enrollment_permits', {
          _id: oid(4, 1),
          slot: 1,
          status: 'activated',
          user_id: oid(1, 1),
          app_user_id: rc(1),
          activated_at: new Date(NOW.getTime() - DAY),
          reconciliation_history: [],
        });
      });

      it("keep one membership: the newer writes first, the older's insert collides, and the race read answers the newer row to both", async () => {
        const gate = gatedPort(
          h.port(),
          'writePurchasedMembership',
          2,
          (args) => {
            const observed = args.map(([fence]) =>
              (fence as MembershipProjectionFence).observedAt.getTime(),
            );
            return observed[0] >= observed[1] ? [0, 1] : [1, 0];
          },
        );
        const service = serviceOver(gate.port, [older, newer]);
        const answers = await Promise.all([
          service.sync(memberHex(1), NOW),
          service.sync(memberHex(1), NOW),
        ]);
        const memberships = await stored('memberships');
        expect(memberships).toHaveLength(1);
        expect(memberships[0].end_date).toStrictEqual(newer.expiresAt);
        expect(
          gate.answers.map(({ args, answer }) => [
            (args[1] as MembershipPurchaseFields).end_date.toISOString(),
            (answer as { outcome: string }).outcome,
          ]),
        ).toStrictEqual([
          [newer.expiresAt.toISOString(), 'written'],
          [older.expiresAt.toISOString(), 'duplicate'],
        ]);
        for (const answer of answers) {
          expect(answer).toMatchObject({
            isActive: true,
            currentPeriodEnd: newer.expiresAt.toISOString(),
          });
        }
      });

      it('keep one membership when they run freely', async () => {
        const service = serviceOver(h.port(), [older, newer]);
        await Promise.all([
          service.sync(memberHex(1), NOW),
          service.sync(memberHex(1), NOW),
        ]);
        const memberships = await stored('memberships');
        expect(memberships).toHaveLength(1);
      });
    });

    describe('the activation and a purchase start on one permit', () => {
      beforeEach(async () => {
        await h.store('users', member(1, { revenuecat_app_user_id: rc(1) }));
        await h.store('gogopass_enrollment_permits', {
          _id: oid(4, 1),
          slot: 1,
          status: 'reserved',
          user_id: oid(1, 1),
          app_user_id: rc(1),
          reservation_attempt_id: attempt(1),
          reserved_until: new Date(NOW.getTime() + DAY),
          reconciliation_history: [],
        });
      });

      async function consistentState() {
        const [permit] = await stored('gogopass_enrollment_permits');
        const memberships = await stored('memberships');
        return { status: permit.status, memberships: memberships.length };
      }

      it('the start first: the purchase starts, then activates, and the membership is written', async () => {
        const service = serviceOver(h.port(), [
          snapshot(NOW, new Date('2026-12-22T00:00:00.000Z')),
        ]);
        await service.startEnrollmentPurchase(memberHex(1), attempt(1), NOW);
        await expect(service.sync(memberHex(1), NOW)).resolves.toMatchObject({
          isActive: true,
        });
        expect(await consistentState()).toStrictEqual({
          status: 'activated',
          memberships: 1,
        });
      });

      it('the activation first: it finds no started purchase and answers 409, then the purchase starts, and no membership is written', async () => {
        const service = serviceOver(h.port(), [
          snapshot(NOW, new Date('2026-12-22T00:00:00.000Z')),
        ]);
        await expect(service.sync(memberHex(1), NOW)).rejects.toMatchObject({
          message: 'A valid GoGoPass pilot enrollment permit is required.',
        });
        await service.startEnrollmentPurchase(memberHex(1), attempt(1), NOW);
        expect(await consistentState()).toStrictEqual({
          status: 'purchase_started',
          memberships: 0,
        });
      });

      it('run freely, they end in one of those two states', async () => {
        const service = serviceOver(h.port(), [
          snapshot(NOW, new Date('2026-12-22T00:00:00.000Z')),
        ]);
        await Promise.allSettled([
          service.startEnrollmentPurchase(memberHex(1), attempt(1), NOW),
          service.sync(memberHex(1), NOW),
        ]);
        expect([
          JSON.stringify({ status: 'activated', memberships: 1 }),
          JSON.stringify({ status: 'purchase_started', memberships: 0 }),
        ]).toContain(JSON.stringify(await consistentState()));
      });
    });
  });
}
