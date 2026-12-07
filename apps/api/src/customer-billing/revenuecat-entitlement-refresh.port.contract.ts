import { Types } from 'mongoose';

import { expectExactPortRow } from 'src/test-support/mongo-port-contract';
import type {
  RefreshMembershipQuery,
  RevenueCatEntitlementRefreshPort,
} from './revenuecat-entitlement-refresh.port';

/**
 * The contract every adapter of `RevenueCatEntitlementRefreshPort` (#6404
 * Part 5) keeps. An in-memory store runs it in CI
 * (`revenuecat-entitlement-refresh.port.contract.fake.spec.ts`); a real
 * replica set runs it with `npm run test:mongo`
 * (`revenuecat-entitlement-refresh.port.contract.mongo.spec.ts`), with the
 * indexes the two schemas declare built. Data is synthetic.
 *
 * Every clause of both filters has a decoy that differs from a wanted row in
 * that clause alone, stored BEFORE the wanted rows, and so does every other
 * permit status. Every value of the product `$in` has a row found only
 * through it, and so do the `null` and the `$lt` branches of the
 * verification `$or`. Its `$exists: false` branch is the one exception: a
 * filter reads a missing field as null, so the `null` branch beside it finds
 * every row it finds; the adapter's unit spec and #7257's recorded commands
 * pin it. The verification bound is tested at the bound and one millisecond
 * on each side. The orders are tested with rows stored so that neither the
 * store's natural order nor an index that groups by product gives the right
 * answer, and a tie broken by the row id. Each answer row carries the app
 * user id as stored and nothing else. Both methods reject when the store is
 * down, and neither answers an empty list for it.
 */
type Row = Record<string, unknown>;

export type RefreshCollection = 'memberships' | 'gogopass_enrollment_permits';

export interface RevenueCatEntitlementRefreshContractHarness {
  port(): RevenueCatEntitlementRefreshPort;
  /** The port over a store that is down: every read fails. */
  brokenPort(): RevenueCatEntitlementRefreshPort;
  /** Empties both collections; their indexes stay. */
  reset(): Promise<void>;
  /** Writes rows exactly as given, outside the port, in order. */
  store(collection: RefreshCollection, ...rows: Row[]): Promise<void>;
}

const HOUR = 60 * 60 * 1000;
const NOW = new Date('2026-11-29T05:00:00.000Z');
const at = (delta: number) => new Date(NOW.getTime() + delta);
const VERIFIED_BEFORE = at(-6 * HOUR);

/** A fixed 24-hex id: `6404c0b5`, the group, then the number. */
const hexOf = (group: number, n: number): string =>
  `6404c0b5${group.toString(16).padStart(2, '0')}${n
    .toString(16)
    .padStart(14, '0')}`;
const oid = (group: number, n: number) => new Types.ObjectId(hexOf(group, n));
const TIER = 1;
const MEMBERSHIP = 2;
const MEMBER = 3;
const PERMIT = 4;
/** A synthetic RevenueCat app user id. */
const rc = (n: number) => `synthetic-refresh-member-${n}`;

/** A row without the keys whose value is undefined (the driver stores them as null). */
const defined = (row: Row): Row =>
  Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== undefined),
  );

const QUERY: RefreshMembershipQuery = {
  verifiedBefore: VERIFIED_BEFORE,
  entitlementId: 'gogopass',
  environment: 'production',
  productIds: ['gogopass-monthly', 'gogopass-yearly'],
  tierId: hexOf(TIER, 1),
  limit: 100,
};

/** A membership due for a refresh under `QUERY`, verified seven hours ago. */
const membership = (n: number, fields: Row = {}): Row =>
  defined({
    _id: oid(MEMBERSHIP, n),
    user_id: oid(MEMBER, n),
    tier_id: oid(TIER, 1),
    status: 'active',
    start_date: at(-30 * 24 * HOUR),
    end_date: at(30 * 24 * HOUR),
    source: 'revenuecat',
    provider_app_user_id: rc(n),
    provider_entitlement_id: 'gogopass',
    provider_environment: 'production',
    provider_product_id: 'gogopass-monthly',
    last_verified_at: at(-7 * HOUR),
    ...fields,
  });

/** A permit whose purchase started a day ago. */
const permit = (n: number, fields: Row = {}): Row =>
  defined({
    _id: oid(PERMIT, n),
    slot: n,
    status: 'purchase_started',
    user_id: oid(MEMBER, n),
    app_user_id: rc(n),
    reserved_until: at(HOUR),
    purchase_started_at: at(-24 * HOUR),
    ...fields,
  });

export function describeRevenueCatEntitlementRefreshPortContract(
  name: string,
  makeHarness: () => RevenueCatEntitlementRefreshContractHarness,
): void {
  describe(`RevenueCatEntitlementRefreshPort contract: ${name}`, () => {
    const h = makeHarness();
    beforeEach(() => h.reset());

    describe('findMembershipsDue', () => {
      it('answers the due memberships only, each app user id as stored (decoys for every clause, stored first)', async () => {
        await h.store(
          'memberships',
          membership(1, { source: 'admin' }),
          membership(2, { provider_entitlement_id: 'other-entitlement' }),
          membership(3, { provider_environment: 'sandbox' }),
          membership(4, { provider_product_id: 'gogopass-weekly' }),
          membership(5, { tier_id: oid(TIER, 2) }),
          membership(6, { provider_app_user_id: '' }),
          membership(7, { provider_app_user_id: undefined }),
          membership(8, { provider_app_user_id: null }),
          membership(9, { provider_app_user_id: 9 }),
          membership(10, { last_verified_at: VERIFIED_BEFORE }),
          membership(11, { last_verified_at: at(-6 * HOUR + 1) }),
          membership(12, { last_verified_at: at(-6 * HOUR - 1) }),
          membership(13, { last_verified_at: null }),
          membership(14, { last_verified_at: undefined }),
          membership(15, { provider_product_id: 'gogopass-yearly' }),
          membership(16, { provider_app_user_id: '  Synthetic-Spaced-16  ' }),
        );
        const due = await h.port().findMembershipsDue(QUERY);
        expect(due).toStrictEqual([
          { provider_app_user_id: rc(13) },
          { provider_app_user_id: rc(14) },
          { provider_app_user_id: rc(15) },
          { provider_app_user_id: '  Synthetic-Spaced-16  ' },
          { provider_app_user_id: rc(12) },
        ]);
        for (const row of due)
          expectExactPortRow(row, ['provider_app_user_id']);
      });

      it('orders the never verified first, then the oldest verified, ties by row id (natural order and the product index both wrong)', async () => {
        const tie = at(-8 * HOUR);
        await h.store(
          'memberships',
          membership(30, { last_verified_at: at(-6 * HOUR - 1) }),
          membership(32, { last_verified_at: tie }),
          membership(31, {
            last_verified_at: tie,
            provider_product_id: 'gogopass-yearly',
          }),
          membership(34, { last_verified_at: undefined }),
          membership(33, { last_verified_at: null }),
        );
        await expect(h.port().findMembershipsDue(QUERY)).resolves.toStrictEqual(
          [33, 34, 31, 32, 30].map((n) => ({ provider_app_user_id: rc(n) })),
        );
      });

      it('reads at most the limit, in order', async () => {
        await h.store(
          'memberships',
          membership(41, { last_verified_at: at(-7 * HOUR) }),
          membership(42, { last_verified_at: at(-9 * HOUR) }),
          membership(43, { last_verified_at: at(-8 * HOUR) }),
        );
        await expect(
          h.port().findMembershipsDue({ ...QUERY, limit: 2 }),
        ).resolves.toStrictEqual([
          { provider_app_user_id: rc(42) },
          { provider_app_user_id: rc(43) },
        ]);
      });

      it('takes the tier id in either case', async () => {
        await h.store(
          'memberships',
          membership(50, { tier_id: oid(TIER, 2) }),
          membership(51),
        );
        await expect(
          h.port().findMembershipsDue({
            ...QUERY,
            tierId: QUERY.tierId.toUpperCase(),
          }),
        ).resolves.toStrictEqual([{ provider_app_user_id: rc(51) }]);
      });

      it('answers an empty list when no membership is due', async () => {
        await h.store('memberships', membership(60, { source: 'admin' }));
        await expect(h.port().findMembershipsDue(QUERY)).resolves.toStrictEqual(
          [],
        );
      });

      it('answers an empty list when productIds is empty', async () => {
        await h.store('memberships', membership(61));
        await expect(
          h.port().findMembershipsDue({ ...QUERY, productIds: [] }),
        ).resolves.toStrictEqual([]);
      });
    });

    describe('findPendingPurchases', () => {
      it('answers the started purchases only, each app user id as stored (decoys: every other status, and every app user id that is not non-empty text, stored first)', async () => {
        await h.store(
          'gogopass_enrollment_permits',
          permit(1, { status: 'available' }),
          permit(2, { status: 'reserved' }),
          permit(3, { status: 'activated' }),
          permit(4, { app_user_id: '' }),
          permit(5, { app_user_id: undefined }),
          permit(6, { app_user_id: null }),
          permit(7, { app_user_id: 7 }),
          permit(8),
          permit(9, { app_user_id: '  Synthetic-Spaced-9  ' }),
        );
        const pending = await h.port().findPendingPurchases(100);
        expect(pending).toStrictEqual([
          { app_user_id: rc(8) },
          { app_user_id: '  Synthetic-Spaced-9  ' },
        ]);
        for (const row of pending) expectExactPortRow(row, ['app_user_id']);
      });

      it('orders those with no start time first, then the earliest started, ties by row id (natural order wrong)', async () => {
        const tie = at(-2 * HOUR);
        await h.store(
          'gogopass_enrollment_permits',
          permit(20, { purchase_started_at: at(-HOUR) }),
          permit(22, { purchase_started_at: tie }),
          permit(21, { purchase_started_at: tie }),
          permit(24, { purchase_started_at: undefined }),
          permit(23, { purchase_started_at: null }),
        );
        await expect(h.port().findPendingPurchases(100)).resolves.toStrictEqual(
          [23, 24, 21, 22, 20].map((n) => ({ app_user_id: rc(n) })),
        );
      });

      it('reads at most the limit, in order', async () => {
        await h.store(
          'gogopass_enrollment_permits',
          permit(41, { purchase_started_at: at(-HOUR) }),
          permit(42, { purchase_started_at: at(-3 * HOUR) }),
          permit(43, { purchase_started_at: at(-2 * HOUR) }),
        );
        await expect(h.port().findPendingPurchases(2)).resolves.toStrictEqual([
          { app_user_id: rc(42) },
          { app_user_id: rc(43) },
        ]);
      });

      it('answers an empty list when no purchase is pending', async () => {
        await h.store(
          'gogopass_enrollment_permits',
          permit(60, { status: 'activated' }),
        );
        await expect(h.port().findPendingPurchases(100)).resolves.toStrictEqual(
          [],
        );
      });
    });

    describe('a store that is down', () => {
      const calls: Array<
        [string, (port: RevenueCatEntitlementRefreshPort) => Promise<unknown>]
      > = [
        ['findMembershipsDue', (p) => p.findMembershipsDue(QUERY)],
        ['findPendingPurchases', (p) => p.findPendingPurchases(100)],
      ];

      it('covers every method of the port', () => {
        const methods = Object.getOwnPropertyNames(
          Object.getPrototypeOf(h.brokenPort()),
        ).filter((key) => key !== 'constructor');
        expect(calls.map(([method]) => method).sort()).toStrictEqual(
          methods.sort(),
        );
      });

      it.each(calls)(
        '%s rejects, instead of answering an empty list',
        async (_, call) => {
          await expect(call(h.brokenPort())).rejects.toBeDefined();
        },
      );
    });
  });
}
