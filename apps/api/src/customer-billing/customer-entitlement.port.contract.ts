import { Types } from 'mongoose';

import { expectExactPortRow } from 'src/test-support/mongo-port-contract';
import type {
  CustomerEntitlementPort,
  EntitlementPeriod,
  MembershipExpiryFields,
  MembershipPurchaseFields,
} from './customer-entitlement.port';

/**
 * The contract every adapter of `CustomerEntitlementPort` (#6404 Part 6)
 * keeps. An in-memory store runs it in CI
 * (`customer-entitlement.port.contract.fake.spec.ts`); a real replica set
 * runs it with `npm run test:mongo`
 * (`customer-entitlement.port.contract.mongo.spec.ts`), with the GoGoPass
 * unique indexes built, so the duplicate fences are the server's own. Data
 * is synthetic.
 *
 * Every clause of every filter has a decoy that differs from a wanted row in
 * that clause alone, stored BEFORE the wanted row, so a dropped clause
 * changes an answer or a row, not only a command. Where a unique index
 * forbids a twin (an app user id, a member's one permit or membership), the
 * decoy stands alone and the answer must be empty. Every branch of an `$or`
 * and every value of an `$in` has a row found only through it, except the
 * two `$exists: false` branches (the claim's and the look's): a filter reads
 * a missing field as null, so the `null` branch beside each matches every
 * row they match, and no row can be found through them alone; the adapter's
 * call-shape spec and #6842's recorded commands pin them. Every bound is
 * tested at the bound and one millisecond past it. Every method rejects when
 * the store is down, and none answers null, false, zero, an empty list or
 * `'duplicate'` for it; the three membership and claim writes whose store
 * rules can refuse a value also reject such a refusal, which is not a
 * duplicate.
 */
type Row = Record<string, unknown>;

export type EntitlementCollection =
  | 'users'
  | 'membershiptiers'
  | 'memberships'
  | 'gogopass_enrollment_permits'
  | 'quests';

export interface CustomerEntitlementContractHarness {
  port(): CustomerEntitlementPort;
  /** The port over a store that is down: every read fails, every write is refused. */
  brokenPort(): CustomerEntitlementPort;
  /** Empties every collection; the unique indexes stay. */
  reset(): Promise<void>;
  /** Writes rows exactly as given, outside the port, in order. */
  store(collection: EntitlementCollection, ...rows: Row[]): Promise<void>;
  /** The rows as stored, in natural order, without `__v`, `createdAt` and `updatedAt`. */
  rows(collection: EntitlementCollection): Promise<Row[]>;
}

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-11-22T05:00:00.000Z');
const ms = (base: Date, delta: number) => new Date(base.getTime() + delta);

/** A fixed 24-hex id: `6404c0b6`, the group, then the number. */
const hexOf = (group: number, n: number): string =>
  `6404c0b6${group.toString(16).padStart(2, '0')}${n
    .toString(16)
    .padStart(14, '0')}`;
const oid = (group: number, n: number) => new Types.ObjectId(hexOf(group, n));
const MEMBER = 1;
const TIER = 2;
const MEMBERSHIP = 3;
const PERMIT = 4;
const QUEST = 5;
const memberHex = (n: number) => hexOf(MEMBER, n);
const tierHex = (n: number) => hexOf(TIER, n);
/** A synthetic RevenueCat app user id, lower case, as the schemas store it. */
const rc = (n: number) =>
  `6404abcd-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
/** A synthetic purchase attempt id, lower case. */
const attempt = (n: number) =>
  `6404aaaa-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;

/** A row without the keys whose value is undefined (the driver stores them as null). */
const defined = (row: Row): Row =>
  Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== undefined),
  );

const member = (n: number, fields: Row = {}): Row =>
  defined({
    _id: oid(MEMBER, n),
    email: `member.${n}@example.invalid`,
    ...fields,
  });

const tier = (n: number, fields: Row = {}): Row =>
  defined({ _id: oid(TIER, n), code: `tier-${n}`, ...fields });

const period = (start: string, end: string, tierN = 1) => ({
  start_date: new Date(start),
  end_date: new Date(end),
  tier_id: oid(TIER, tierN),
  entitlement_id: 'gogopass',
  product_id: 'gogopass_monthly_thb',
  environment: 'production' as const,
});

const membership = (n: number, memberN: number, fields: Row = {}): Row =>
  defined({
    _id: oid(MEMBERSHIP, n),
    user_id: oid(MEMBER, memberN),
    tier_id: oid(TIER, 1),
    tier_assignment_started_at: new Date('2026-10-01T00:00:00.000Z'),
    status: 'active',
    start_date: new Date('2026-10-01T00:00:00.000Z'),
    end_date: new Date('2026-12-01T00:00:00.000Z'),
    cancelled_at: null,
    cancellation_reason: null,
    source: 'revenuecat',
    provider_app_user_id: rc(memberN),
    provider_entitlement_id: 'gogopass',
    provider_product_id: 'gogopass_monthly_thb',
    provider_store: 'play_store',
    provider_environment: 'production',
    provider_status: 'active',
    will_renew: true,
    last_verified_at: ms(NOW, -DAY),
    provider_observed_at: ms(NOW, -DAY),
    provider_entitlement_periods: [
      period('2026-10-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z'),
    ],
    ...fields,
  });

const permit = (slot: number, fields: Row = {}): Row =>
  defined({
    _id: oid(PERMIT, slot),
    slot,
    status: 'available',
    reconciliation_history: [],
    ...fields,
  });

/** A member's held permit: their ids, attempt and status. */
const held = (
  slot: number,
  memberN: number,
  status: string,
  fields: Row = {},
): Row =>
  permit(slot, {
    status,
    user_id: oid(MEMBER, memberN),
    app_user_id: rc(memberN),
    reservation_attempt_id: attempt(memberN),
    ...fields,
  });

const quest = (n: number, fields: Row = {}): Row =>
  defined({
    _id: oid(QUEST, n),
    title: `quest ${n}`,
    publication_status: 'published',
    status: 'open',
    end_date: ms(NOW, DAY),
    reward_model: 'task_v2',
    ...fields,
  });

/** A stored value as text, so two stores' rows compare type by type. */
function view(value: unknown): unknown {
  if (
    value instanceof Types.ObjectId ||
    (value !== null &&
      typeof value === 'object' &&
      (value as { _bsontype?: unknown })._bsontype === 'ObjectId')
  ) {
    return `ObjectId(${(value as Types.ObjectId).toHexString()})`;
  }
  if (value instanceof Date) return `Date(${value.toISOString()})`;
  if (Array.isArray(value)) return value.map(view);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, field]) => [key, view(field)]),
    );
  }
  return value;
}

/**
 * A port row without what the store adds on its own: the schemas' timestamps
 * and MongoDB's version key, which Mongoose writes on an upsert's insert.
 */
function unstamped(row: unknown): Row {
  const {
    createdAt: _createdAt,
    updatedAt: _updatedAt,
    __v: _version,
    ...rest
  } = row as Row;
  return rest;
}

/** A stored row as the port answers it: ObjectIds as text, at any depth. */
function asPortRow(value: unknown): unknown {
  if (value instanceof Types.ObjectId) return value.toHexString();
  if (value instanceof Date) return value;
  if (Array.isArray(value)) return value.map(asPortRow);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, field]) => [key, asPortRow(field)]),
    );
  }
  return value;
}

const byId = (left: Row, right: Row) =>
  String(left._id).localeCompare(String(right._id));

/** A period as the service hands it to the port: the tier id as text. */
const portPeriod = (
  start: string,
  end: string,
  tierN = 1,
): EntitlementPeriod => ({
  ...period(start, end, tierN),
  tier_id: tierHex(tierN),
});

const expiryFields = (
  fields: Partial<MembershipExpiryFields> = {},
): MembershipExpiryFields => ({
  end_date: NOW,
  last_verified_at: NOW,
  provider_entitlement_periods: [
    portPeriod('2026-10-01T00:00:00.000Z', NOW.toISOString()),
  ],
  provider_management_url: 'https://billing.example.invalid/manage',
  provider_status: 'expired',
  provider_observed_at: NOW,
  status: 'expired',
  will_renew: false,
  ...fields,
});

const purchaseFields = (
  memberN: number,
  fields: Partial<MembershipPurchaseFields> = {},
): MembershipPurchaseFields => ({
  source: 'revenuecat',
  user_id: memberHex(memberN),
  tier_id: tierHex(1),
  tier_assignment_started_at: new Date('2026-11-01T00:00:00.000Z'),
  status: 'active',
  start_date: new Date('2026-11-01T00:00:00.000Z'),
  end_date: new Date('2026-12-22T05:00:00.000Z'),
  cancelled_at: null,
  cancellation_reason: null,
  provider_app_user_id: rc(memberN),
  provider_entitlement_id: 'gogopass',
  provider_product_id: 'gogopass_annual_thb',
  provider_store: 'app_store',
  provider_management_url: 'https://billing.example.invalid/manage',
  provider_environment: 'production',
  provider_status: 'active',
  provider_observed_at: NOW,
  will_renew: true,
  original_purchase_at: new Date('2026-11-01T00:00:00.000Z'),
  last_verified_at: NOW,
  provider_entitlement_periods: [
    portPeriod('2026-11-01T00:00:00.000Z', '2026-12-22T05:00:00.000Z'),
  ],
  provider_snapshot_sha256: 'a'.repeat(64),
  ...fields,
});

/** The purchase fields as the store keeps them: ids as ObjectIds. */
const storedPurchase = (fields: MembershipPurchaseFields): Row =>
  defined({
    ...fields,
    user_id: new Types.ObjectId(fields.user_id),
    tier_id: new Types.ObjectId(fields.tier_id),
    provider_entitlement_periods: fields.provider_entitlement_periods.map(
      (each) => ({ ...each, tier_id: new Types.ObjectId(each.tier_id) }),
    ),
  });

export interface CustomerEntitlementContractOptions {
  /** `users` in 0005_core_users.sql lacks `deletion_requested_at_is_null` for explicit null vs omitted. */
  omitUsersNullMarkers?: boolean;
}

export function describeCustomerEntitlementPortContract(
  name: string,
  makeHarness: () => CustomerEntitlementContractHarness,
  options: CustomerEntitlementContractOptions = {},
): void {
  describe(`CustomerEntitlementPort contract: ${name}`, () => {
    const h = makeHarness();
    beforeEach(() => h.reset());

    const rowsOf = async (collection: EntitlementCollection) =>
      view(await h.rows(collection));

    describe('findBillingMember', () => {
      it('answers the member with that id: _id as text and the four eligibility fields as stored, nothing else (decoy: another member, stored first)', async () => {
        await h.store(
          'users',
          member(2, { revenuecat_app_user_id: rc(2), disabled: true }),
          member(1, {
            revenuecat_app_user_id: rc(1),
            disabled: false,
            deletion_requested_at: null,
            anonymized_at: new Date('2026-01-01T00:00:00.000Z'),
            membership_tier: 'gogopass',
          }),
        );
        const row = await h.port().findBillingMember(memberHex(1));
        expectExactPortRow(
          row,
          options.omitUsersNullMarkers
            ? ['_id', 'revenuecat_app_user_id', 'disabled', 'anonymized_at']
            : [
                '_id',
                'revenuecat_app_user_id',
                'disabled',
                'deletion_requested_at',
                'anonymized_at',
              ],
        );
        expect(row).toStrictEqual({
          _id: memberHex(1),
          revenuecat_app_user_id: rc(1),
          disabled: false,
          ...(options.omitUsersNullMarkers
            ? {}
            : { deletion_requested_at: null }),
          anonymized_at: new Date('2026-01-01T00:00:00.000Z'),
        });
      });

      it('leaves a field that is not stored absent', async () => {
        await h.store('users', member(3));
        await expect(
          h.port().findBillingMember(memberHex(3)),
        ).resolves.toStrictEqual({ _id: memberHex(3) });
      });

      it('finds the member by its id given in capitals, and answers the id in lower case', async () => {
        await h.store('users', member(10, { revenuecat_app_user_id: rc(10) }));
        await expect(
          h.port().findBillingMember(memberHex(10).toUpperCase()),
        ).resolves.toStrictEqual({
          _id: memberHex(10),
          revenuecat_app_user_id: rc(10),
        });
      });

      it('answers null when no member has the id', async () => {
        await h.store('users', member(2));
        await expect(
          h.port().findBillingMember(memberHex(1)),
        ).resolves.toBeNull();
      });

      it.each([
        ['text that is not hex', 'not-a-member-id-at-all!!'],
        ['empty text', ''],
        ['23 hex characters', memberHex(1).slice(1)],
        ['25 hex characters', `${memberHex(1)}0`],
      ])('answers null for %s, which no member can have', async (_, id) => {
        await h.store('users', member(1));
        await expect(h.port().findBillingMember(id)).resolves.toBeNull();
      });
    });

    describe('claimAppUserId', () => {
      it("gives the candidate to a member with no id and answers the member's _id and new id only (decoy: another member with no id, stored first, keeps none)", async () => {
        await h.store('users', member(2), member(1));
        const claim = await h.port().claimAppUserId(memberHex(1), rc(9));
        expect(claim).toStrictEqual({
          outcome: 'written',
          row: { _id: memberHex(1), revenuecat_app_user_id: rc(9) },
        });
        if (claim.outcome === 'written') {
          expectExactPortRow(claim.row, ['_id', 'revenuecat_app_user_id']);
        }
        expect(await rowsOf('users')).toStrictEqual(
          view([member(2), member(1, { revenuecat_app_user_id: rc(9) })]),
        );
      });

      it('gives the candidate to a member whose id is stored as null (the null branch)', async () => {
        await h.store('users', member(1, { revenuecat_app_user_id: null }));
        await expect(
          h.port().claimAppUserId(memberHex(1), rc(9)),
        ).resolves.toStrictEqual({
          outcome: 'written',
          row: { _id: memberHex(1), revenuecat_app_user_id: rc(9) },
        });
      });

      it('gives the candidate to a member whose id is stored as empty text (the empty-text branch)', async () => {
        await h.store('users', member(1, { revenuecat_app_user_id: '' }));
        await expect(
          h.port().claimAppUserId(memberHex(1), rc(9)),
        ).resolves.toStrictEqual({
          outcome: 'written',
          row: { _id: memberHex(1), revenuecat_app_user_id: rc(9) },
        });
      });

      it('stores the candidate trimmed and in lower case, as the schema keeps ids', async () => {
        await h.store('users', member(1));
        await expect(
          h.port().claimAppUserId(memberHex(1), `  ${rc(9).toUpperCase()} `),
        ).resolves.toStrictEqual({
          outcome: 'written',
          row: { _id: memberHex(1), revenuecat_app_user_id: rc(9) },
        });
      });

      it.each([
        ['already has an id', { revenuecat_app_user_id: rc(1) }],
        ['is erased', { anonymized_at: ms(NOW, -DAY) }],
        ['is pending deletion', { deletion_requested_at: ms(NOW, -DAY) }],
        ['is disabled', { disabled: true }],
      ])(
        'gives nothing to a member who %s: answers no row and changes nothing',
        async (_, fields) => {
          await h.store('users', member(1, fields));
          await expect(
            h.port().claimAppUserId(memberHex(1), rc(9)),
          ).resolves.toStrictEqual({ outcome: 'written', row: null });
          expect(await rowsOf('users')).toStrictEqual(
            view([member(1, fields)]),
          );
        },
      );

      it('gives the candidate to a member whose disabled flag is false (only true is refused)', async () => {
        await h.store('users', member(1, { disabled: false }));
        await expect(
          h.port().claimAppUserId(memberHex(1), rc(9)),
        ).resolves.toStrictEqual({
          outcome: 'written',
          row: { _id: memberHex(1), revenuecat_app_user_id: rc(9) },
        });
      });

      it("answers 'duplicate' when another member already holds the candidate, and changes nothing", async () => {
        await h.store(
          'users',
          member(2, { revenuecat_app_user_id: rc(9) }),
          member(1),
        );
        await expect(
          h.port().claimAppUserId(memberHex(1), rc(9)),
        ).resolves.toStrictEqual({ outcome: 'duplicate' });
        expect(await rowsOf('users')).toStrictEqual(
          view([member(2, { revenuecat_app_user_id: rc(9) }), member(1)]),
        );
      });
    });

    describe('claimAppUserId: a refusal that is not a duplicate', () => {
      it("rejects a candidate the store's rules refuse (not a version 4 UUID), instead of answering 'duplicate' or no row, and changes nothing", async () => {
        await h.store('users', member(1));
        await expect(
          h.port().claimAppUserId(memberHex(1), 'not-a-version-4-uuid'),
        ).rejects.toBeDefined();
        expect(await rowsOf('users')).toStrictEqual(view([member(1)]));
      });
    });

    describe('findEligibleMembersByAppUserIds', () => {
      it('answers every eligible member holding one of the ids, with _id and the id only (decoys, stored first: erased, pending deletion, disabled, and an id not asked)', async () => {
        await h.store(
          'users',
          member(11, {
            revenuecat_app_user_id: rc(11),
            anonymized_at: ms(NOW, -DAY),
          }),
          member(12, {
            revenuecat_app_user_id: rc(12),
            deletion_requested_at: ms(NOW, -DAY),
          }),
          member(13, { revenuecat_app_user_id: rc(13), disabled: true }),
          member(14, { revenuecat_app_user_id: rc(14) }),
          member(1, { revenuecat_app_user_id: rc(1) }),
          member(2, { revenuecat_app_user_id: rc(2), disabled: false }),
          member(3, {
            revenuecat_app_user_id: rc(3),
            anonymized_at: null,
            deletion_requested_at: null,
          }),
        );
        const rows = await h
          .port()
          .findEligibleMembersByAppUserIds([
            rc(1),
            rc(11),
            rc(12),
            rc(13),
            rc(2),
            rc(3),
          ]);
        for (const row of rows) {
          expectExactPortRow(row, ['_id', 'revenuecat_app_user_id']);
        }
        expect([...rows].sort(byId)).toStrictEqual([
          { _id: memberHex(1), revenuecat_app_user_id: rc(1) },
          { _id: memberHex(2), revenuecat_app_user_id: rc(2) },
          { _id: memberHex(3), revenuecat_app_user_id: rc(3) },
        ]);
      });

      it('finds a member whose id is asked in capitals with spaces, as the store keeps ids', async () => {
        await h.store('users', member(1, { revenuecat_app_user_id: rc(1) }));
        await expect(
          h
            .port()
            .findEligibleMembersByAppUserIds([` ${rc(1).toUpperCase()}  `]),
        ).resolves.toStrictEqual([
          { _id: memberHex(1), revenuecat_app_user_id: rc(1) },
        ]);
      });

      it('answers an empty list when nobody holds the ids', async () => {
        await h.store('users', member(1, { revenuecat_app_user_id: rc(1) }));
        await expect(
          h.port().findEligibleMembersByAppUserIds([rc(5)]),
        ).resolves.toStrictEqual([]);
      });
    });

    describe('projectMembershipBadge', () => {
      it("sets the member's badge when active, and leaves another eligible member alone (decoy stored first)", async () => {
        await h.store(
          'users',
          member(2, { revenuecat_app_user_id: rc(2) }),
          member(1, { revenuecat_app_user_id: rc(1) }),
        );
        await expect(
          h.port().projectMembershipBadge(memberHex(1), rc(1), true),
        ).resolves.toBeUndefined();
        expect(await rowsOf('users')).toStrictEqual(
          view([
            member(2, { revenuecat_app_user_id: rc(2) }),
            member(1, {
              revenuecat_app_user_id: rc(1),
              membership_tier: 'gogopass',
            }),
          ]),
        );
      });

      it("removes the member's badge when not active, and leaves another member's badge (decoy stored first)", async () => {
        await h.store(
          'users',
          member(2, {
            revenuecat_app_user_id: rc(2),
            membership_tier: 'gogopass',
          }),
          member(1, {
            revenuecat_app_user_id: rc(1),
            membership_tier: 'gogopass',
          }),
        );
        await h.port().projectMembershipBadge(memberHex(1), rc(1), false);
        expect(await rowsOf('users')).toStrictEqual(
          view([
            member(2, {
              revenuecat_app_user_id: rc(2),
              membership_tier: 'gogopass',
            }),
            member(1, { revenuecat_app_user_id: rc(1) }),
          ]),
        );
      });

      it('badges nobody when another member now holds the id the member had (the member id clause)', async () => {
        const rows = [member(2, { revenuecat_app_user_id: rc(1) }), member(1)];
        await h.store('users', ...rows);
        await h.port().projectMembershipBadge(memberHex(1), rc(1), true);
        expect(await rowsOf('users')).toStrictEqual(view(rows));
      });

      it.each([
        ['holds another id', { revenuecat_app_user_id: rc(5) }],
        [
          'is erased',
          { revenuecat_app_user_id: rc(1), anonymized_at: ms(NOW, -DAY) },
        ],
        [
          'is pending deletion',
          {
            revenuecat_app_user_id: rc(1),
            deletion_requested_at: ms(NOW, -DAY),
          },
        ],
        ['is disabled', { revenuecat_app_user_id: rc(1), disabled: true }],
      ])('leaves a member who %s unbadged', async (_, fields) => {
        await h.store('users', member(1, fields));
        await h.port().projectMembershipBadge(memberHex(1), rc(1), true);
        expect(await rowsOf('users')).toStrictEqual(view([member(1, fields)]));
      });
    });

    describe.each([['findEnrollmentTier'], ['findPurchaseTier']] as const)(
      '%s',
      (method) => {
        it('answers whether the tier is active, as stored, and nothing else (decoy: another tier, stored first)', async () => {
          await h.store(
            'membershiptiers',
            tier(2, { is_active: false }),
            tier(1, { is_active: true }),
          );
          const row = await h.port()[method](tierHex(1));
          expectExactPortRow(row, ['is_active']);
          expect(row).toStrictEqual({ is_active: true });
        });

        it('answers is_active false as stored, and leaves it absent when not stored', async () => {
          await h.store(
            'membershiptiers',
            tier(1, { is_active: false }),
            tier(2),
          );
          await expect(h.port()[method](tierHex(1))).resolves.toStrictEqual({
            is_active: false,
          });
          await expect(h.port()[method](tierHex(2))).resolves.toStrictEqual({});
        });

        it('finds the tier by its id given in capitals', async () => {
          await h.store('membershiptiers', tier(1, { is_active: true }));
          await expect(
            h.port()[method](tierHex(1).toUpperCase()),
          ).resolves.toStrictEqual({ is_active: true });
        });

        it('answers null when no tier has the id', async () => {
          await h.store('membershiptiers', tier(2, { is_active: true }));
          await expect(h.port()[method](tierHex(1))).resolves.toBeNull();
        });

        it('rejects an id that is not 24 hex characters', async () => {
          await h.store('membershiptiers', tier(1, { is_active: true }));
          await expect(h.port()[method]('tier-1')).rejects.toBeDefined();
        });
      },
    );

    describe('findMembership', () => {
      it("answers the member's membership with every stored field, every ObjectId as text at any depth (decoy: another member's, stored first)", async () => {
        const wanted = membership(1, 1, {
          provider_entitlement_periods: [
            period('2026-09-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z', 3),
            period('2026-10-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z'),
          ],
        });
        await h.store('memberships', membership(2, 2), wanted);
        const row = await h.port().findMembership(memberHex(1));
        expectExactPortRow(row, Object.keys(wanted));
        expect(row).toStrictEqual(asPortRow(wanted));
      });

      it('answers a manual membership too (any source)', async () => {
        const wanted = membership(1, 1, {
          source: 'admin',
          provider_app_user_id: undefined,
        });
        await h.store('memberships', wanted);
        await expect(
          h.port().findMembership(memberHex(1)),
        ).resolves.toStrictEqual(asPortRow(wanted));
      });

      it('answers null when the member has no membership', async () => {
        await h.store('memberships', membership(2, 2));
        await expect(h.port().findMembership(memberHex(1))).resolves.toBeNull();
      });
    });

    describe('findRevenueCatMembership', () => {
      it("answers the member's RevenueCat membership (decoy: another member's RevenueCat membership, stored first)", async () => {
        const wanted = membership(1, 1);
        await h.store('memberships', membership(2, 2), wanted);
        await expect(
          h.port().findRevenueCatMembership(memberHex(1)),
        ).resolves.toStrictEqual(asPortRow(wanted));
      });

      it("answers null for the member's manual membership (the source clause)", async () => {
        await h.store('memberships', membership(1, 1, { source: 'admin' }));
        await expect(
          h.port().findRevenueCatMembership(memberHex(1)),
        ).resolves.toBeNull();
      });
    });

    describe('expireMembership', () => {
      const fence = { userId: memberHex(1), observedAt: NOW };

      it("writes the fields over the member's membership observed before the fence and answers it after the write, the periods' tier ids stored as ObjectIds (decoy: another member's membership inside every other clause, stored first)", async () => {
        const decoy = membership(2, 2);
        await h.store('memberships', decoy, membership(1, 1));
        const fields = expiryFields();
        const row = await h.port().expireMembership(fence, fields);
        const expected = {
          ...membership(1, 1),
          ...defined({
            ...fields,
            provider_entitlement_periods:
              fields.provider_entitlement_periods.map((each) => ({
                ...each,
                tier_id: oid(TIER, 1),
              })),
          }),
        };
        expect(unstamped(row)).toStrictEqual(asPortRow(expected));
        expectExactPortRow(unstamped(row), Object.keys(expected));
        expect(await rowsOf('memberships')).toStrictEqual(
          view([decoy, expected]),
        );
      });

      it('writes over a membership with no observation stored (the no-observation branch)', async () => {
        await h.store(
          'memberships',
          membership(1, 1, { provider_observed_at: undefined }),
        );
        const row = await h.port().expireMembership(fence, expiryFields());
        expect(row?.status).toBe('expired');
      });

      it('writes over a membership observed at the fence instant (the bound is inclusive)', async () => {
        await h.store(
          'memberships',
          membership(1, 1, { provider_observed_at: NOW }),
        );
        const row = await h.port().expireMembership(fence, expiryFields());
        expect(row?.status).toBe('expired');
      });

      it.each([
        ['observed after the fence', { provider_observed_at: ms(NOW, 1) }],
        ['whose benefits ended', { benefits_terminated_at: ms(NOW, -DAY) }],
        ['that is manual', { source: 'admin' }],
      ])('leaves a membership %s and answers null', async (_, fields) => {
        const stored = membership(1, 1, fields);
        await h.store('memberships', stored);
        await expect(
          h.port().expireMembership(fence, expiryFields()),
        ).resolves.toBeNull();
        expect(await rowsOf('memberships')).toStrictEqual(view([stored]));
      });

      it('never inserts: answers null and stores nothing when the member has no membership', async () => {
        await expect(
          h.port().expireMembership(fence, expiryFields()),
        ).resolves.toBeNull();
        expect(await h.rows('memberships')).toStrictEqual([]);
      });

      it("rejects fields the store's rules refuse (a management link that is not https), and changes nothing", async () => {
        const stored = membership(1, 1);
        await h.store('memberships', stored);
        await expect(
          h.port().expireMembership(
            fence,
            expiryFields({
              provider_management_url: 'http://billing.example.invalid/manage',
            }),
          ),
        ).rejects.toBeDefined();
        expect(await rowsOf('memberships')).toStrictEqual(view([stored]));
      });

      it('leaves the management link as stored when the fields carry none', async () => {
        await h.store(
          'memberships',
          membership(1, 1, {
            provider_management_url: 'https://billing.example.invalid/old',
          }),
        );
        const fields = expiryFields();
        delete fields.provider_management_url;
        await h.port().expireMembership(fence, fields);
        const [stored] = await h.rows('memberships');
        expect(stored.provider_management_url).toBe(
          'https://billing.example.invalid/old',
        );
        expect(stored.status).toBe('expired');
      });
    });

    describe('writePurchasedMembership', () => {
      const fence = { userId: memberHex(1), observedAt: NOW };

      it("inserts the member's membership when there is none, its ids stored as ObjectIds, and answers it (decoy: another member's membership, unchanged)", async () => {
        const decoy = membership(2, 2);
        await h.store('memberships', decoy);
        const fields = purchaseFields(1);
        const written = await h.port().writePurchasedMembership(fence, fields);
        expect(written.outcome).toBe('written');
        const row = written.outcome === 'written' ? written.row : null;
        const [, inserted] = await h.rows('memberships');
        expect(view(inserted)).toStrictEqual(
          view({ _id: inserted._id, ...storedPurchase(fields) }),
        );
        expect(unstamped(row)).toStrictEqual(asPortRow(inserted));
        expectExactPortRow(unstamped(row), Object.keys(inserted));
        expect(view((await h.rows('memberships'))[0])).toStrictEqual(
          view(decoy),
        );
      });

      it("overwrites the member's membership inside the fence and answers it", async () => {
        await h.store('memberships', membership(2, 2), membership(1, 1));
        const fields = purchaseFields(1);
        const written = await h.port().writePurchasedMembership(fence, fields);
        const expected = {
          _id: oid(MEMBERSHIP, 1),
          ...storedPurchase(fields),
        };
        expect(written.outcome).toBe('written');
        expect(
          unstamped(written.outcome === 'written' ? written.row : null),
        ).toStrictEqual(asPortRow({ ...membership(1, 1), ...expected }));
        expect(await rowsOf('memberships')).toStrictEqual(
          view([membership(2, 2), { ...membership(1, 1), ...expected }]),
        );
      });

      it.each([
        ['with no observation stored', { provider_observed_at: undefined }],
        ['observed at the fence instant', { provider_observed_at: NOW }],
      ])('overwrites a membership %s', async (_, fields) => {
        await h.store('memberships', membership(1, 1, fields));
        const written = await h
          .port()
          .writePurchasedMembership(fence, purchaseFields(1));
        expect(written.outcome).toBe('written');
        expect((await h.rows('memberships'))[0].provider_product_id).toBe(
          'gogopass_annual_thb',
        );
      });

      it.each([
        ['observed after the fence', { provider_observed_at: ms(NOW, 1) }],
        ['whose benefits ended', { benefits_terminated_at: ms(NOW, -DAY) }],
        ['that is manual', { source: 'admin' }],
      ])(
        "answers 'duplicate' for the member's one membership %s, and changes nothing",
        async (_, fields) => {
          const stored = membership(1, 1, fields);
          await h.store('memberships', stored);
          await expect(
            h.port().writePurchasedMembership(fence, purchaseFields(1)),
          ).resolves.toStrictEqual({ outcome: 'duplicate' });
          expect(await rowsOf('memberships')).toStrictEqual(view([stored]));
        },
      );

      it("rejects fields the store's rules refuse (a management link that is not https), instead of answering 'duplicate', and changes nothing", async () => {
        const stored = membership(1, 1);
        await h.store('memberships', stored);
        await expect(
          h.port().writePurchasedMembership(
            fence,
            purchaseFields(1, {
              provider_management_url: 'http://billing.example.invalid/manage',
            }),
          ),
        ).rejects.toBeDefined();
        expect(await rowsOf('memberships')).toStrictEqual(view([stored]));
      });

      it('leaves the management link and renewal as stored when the fields carry them as undefined', async () => {
        await h.store(
          'memberships',
          membership(1, 1, {
            provider_management_url: 'https://billing.example.invalid/old',
          }),
        );
        await h.port().writePurchasedMembership(
          fence,
          purchaseFields(1, {
            provider_management_url: undefined,
            will_renew: undefined,
          }),
        );
        const [stored] = await h.rows('memberships');
        expect(stored.provider_management_url).toBe(
          'https://billing.example.invalid/old',
        );
        expect(stored.will_renew).toBe(true);
        expect(stored.provider_product_id).toBe('gogopass_annual_thb');
      });
    });

    describe('findPermit', () => {
      it("answers the member's permit with every stored field, ids as text (decoy: another member's permit, stored first)", async () => {
        const wanted = held(3, 1, 'reserved', {
          reserved_until: ms(NOW, DAY),
          reconciliation_history: [
            { action: 'released_on_account_purge', at: ms(NOW, -DAY) },
          ],
        });
        await h.store(
          'gogopass_enrollment_permits',
          held(2, 2, 'activated'),
          wanted,
        );
        const row = await h.port().findPermit(memberHex(1));
        expectExactPortRow(row, Object.keys(wanted));
        expect(row).toStrictEqual(asPortRow(wanted));
      });

      it('answers null when the member holds no permit', async () => {
        await h.store('gogopass_enrollment_permits', held(2, 2, 'activated'));
        await expect(h.port().findPermit(memberHex(1))).resolves.toBeNull();
      });
    });

    describe('reserveSlot', () => {
      const reservation = (slot: number, memberN = 1) => ({
        slot,
        userId: memberHex(memberN),
        appUserId: rc(memberN),
        attemptId: attempt(memberN),
        reservedUntil: ms(NOW, DAY),
        now: NOW,
      });
      const reservedBy = (memberN: number) => ({
        status: 'reserved',
        user_id: oid(MEMBER, memberN),
        app_user_id: rc(memberN),
        reservation_attempt_id: attempt(memberN),
        reserved_until: ms(NOW, DAY),
      });
      const OLD_MARKS = {
        activated_at: ms(NOW, -3 * DAY),
        last_provider_inactive_at: ms(NOW, -2 * DAY),
        last_provider_status: 'expired',
        provider_inactive_observations: 3,
        purchase_started_at: ms(NOW, -4 * DAY),
      };

      it("reserves an available slot for the member, clears the slot's old purchase marks and answers it (decoy: slot 2 available, stored first, untouched)", async () => {
        await h.store(
          'gogopass_enrollment_permits',
          permit(2),
          permit(1, OLD_MARKS),
        );
        const written = await h.port().reserveSlot(reservation(1));
        const expected = { ...permit(1), ...reservedBy(1) };
        expect(written.outcome).toBe('written');
        const row = written.outcome === 'written' ? written.row : null;
        expect(unstamped(row)).toStrictEqual(asPortRow(expected));
        expectExactPortRow(unstamped(row), Object.keys(expected));
        expect(await rowsOf('gogopass_enrollment_permits')).toStrictEqual(
          view([permit(2), expected]),
        );
      });

      it('takes a reservation that ended before now (the ended-reservation branch)', async () => {
        await h.store(
          'gogopass_enrollment_permits',
          held(1, 7, 'reserved', { reserved_until: ms(NOW, -1) }),
        );
        const written = await h.port().reserveSlot(reservation(1));
        expect(written.outcome).toBe('written');
        expect(await rowsOf('gogopass_enrollment_permits')).toStrictEqual(
          view([{ ...permit(1), ...reservedBy(1) }]),
        );
      });

      it('takes a reservation that ends at now (the bound is inclusive)', async () => {
        await h.store(
          'gogopass_enrollment_permits',
          held(1, 7, 'reserved', { reserved_until: NOW }),
        );
        const written = await h.port().reserveSlot(reservation(1));
        expect(written.outcome).toBe('written');
      });

      it.each([
        ['a reservation that ends after now', 'reserved', ms(NOW, 1)],
        [
          'an activated seat whose old reservation ended (the status of the ended branch)',
          'activated',
          ms(NOW, -DAY),
        ],
        [
          'a started purchase whose old reservation ended',
          'purchase_started',
          ms(NOW, -DAY),
        ],
      ])(
        "answers 'duplicate' for %s, and changes nothing",
        async (_, status, reservedUntil) => {
          const stored = held(1, 7, status, { reserved_until: reservedUntil });
          await h.store('gogopass_enrollment_permits', stored);
          await expect(
            h.port().reserveSlot(reservation(1)),
          ).resolves.toStrictEqual({ outcome: 'duplicate' });
          expect(await rowsOf('gogopass_enrollment_permits')).toStrictEqual(
            view([stored]),
          );
        },
      );

      it('inserts the slot when no permit holds it, with an empty history (decoy: slot 2, untouched)', async () => {
        await h.store('gogopass_enrollment_permits', permit(2));
        const written = await h.port().reserveSlot(reservation(1));
        expect(written.outcome).toBe('written');
        const [, inserted] = await h.rows('gogopass_enrollment_permits');
        expect(view(inserted)).toStrictEqual(
          view({
            _id: inserted._id,
            slot: 1,
            ...reservedBy(1),
            reconciliation_history: [],
          }),
        );
        expect(
          unstamped(written.outcome === 'written' ? written.row : null),
        ).toStrictEqual(asPortRow(inserted));
      });

      it.each([
        ['the member already holds another slot', { app_user_id: rc(8) }],
        ['another slot holds the app user id', { user_id: oid(MEMBER, 8) }],
      ])(
        "answers 'duplicate' when %s, and changes nothing",
        async (_, fields) => {
          const other = held(5, 1, 'reserved', {
            reserved_until: ms(NOW, -DAY),
            ...fields,
          });
          await h.store('gogopass_enrollment_permits', other, permit(1));
          await expect(
            h.port().reserveSlot(reservation(1)),
          ).resolves.toStrictEqual({ outcome: 'duplicate' });
          expect(await rowsOf('gogopass_enrollment_permits')).toStrictEqual(
            view([other, permit(1)]),
          );
        },
      );
    });

    describe('releaseReservation', () => {
      const released = (slot: number) => permit(slot);

      it("releases the member's reservation by the attempt and clears every member mark (decoy: another member's reservation by the same attempt, stored first)", async () => {
        const decoy = held(2, 2, 'reserved', {
          reservation_attempt_id: attempt(1),
          reserved_until: ms(NOW, DAY),
        });
        await h.store(
          'gogopass_enrollment_permits',
          decoy,
          held(1, 1, 'reserved', {
            reserved_until: ms(NOW, DAY),
            last_provider_status: 'expired',
          }),
        );
        await expect(
          h.port().releaseReservation(memberHex(1), attempt(1)),
        ).resolves.toBe(true);
        expect(await rowsOf('gogopass_enrollment_permits')).toStrictEqual(
          view([decoy, released(1)]),
        );
      });

      it('finds the attempt given in capitals, as the store keeps it', async () => {
        await h.store(
          'gogopass_enrollment_permits',
          held(1, 1, 'reserved', { reserved_until: ms(NOW, DAY) }),
        );
        await expect(
          h.port().releaseReservation(memberHex(1), attempt(1).toUpperCase()),
        ).resolves.toBe(true);
      });

      it.each([
        ['another attempt', { reservation_attempt_id: attempt(5) }],
        ['a started purchase by the attempt', { status: 'purchase_started' }],
      ])(
        'releases nothing for %s: answers false and changes nothing',
        async (_, fields) => {
          const stored = held(1, 1, 'reserved', {
            reserved_until: ms(NOW, DAY),
            ...fields,
          });
          await h.store('gogopass_enrollment_permits', stored);
          await expect(
            h.port().releaseReservation(memberHex(1), attempt(1)),
          ).resolves.toBe(false);
          expect(await rowsOf('gogopass_enrollment_permits')).toStrictEqual(
            view([stored]),
          );
        },
      );
    });

    describe('startPurchase', () => {
      const start = {
        userId: memberHex(1),
        appUserId: rc(1),
        attemptId: attempt(1),
        now: NOW,
      };

      it('marks the live reservation as a started purchase at now and answers it', async () => {
        await h.store(
          'gogopass_enrollment_permits',
          permit(2),
          held(1, 1, 'reserved', { reserved_until: ms(NOW, 1) }),
        );
        const row = await h.port().startPurchase(start);
        const expected = {
          ...held(1, 1, 'purchase_started'),
          purchase_started_at: NOW,
        };
        expect(unstamped(row)).toStrictEqual(asPortRow(expected));
        expect(await rowsOf('gogopass_enrollment_permits')).toStrictEqual(
          view([permit(2), expected]),
        );
      });

      it.each([
        [
          "another member's reservation under the member's app user id (the member clause)",
          { user_id: oid(MEMBER, 2) },
        ],
        [
          "the member's reservation under another app user id",
          { app_user_id: rc(2) },
        ],
        ['another attempt', { reservation_attempt_id: attempt(2) }],
        [
          'a reservation that ends at now (live means after now)',
          { reserved_until: NOW },
        ],
        ['a started purchase', { status: 'purchase_started' }],
      ])('answers null and changes nothing for %s', async (_, fields) => {
        const stored = held(1, 1, 'reserved', {
          reserved_until: ms(NOW, DAY),
          ...fields,
        });
        await h.store('gogopass_enrollment_permits', stored);
        await expect(h.port().startPurchase(start)).resolves.toBeNull();
        expect(await rowsOf('gogopass_enrollment_permits')).toStrictEqual(
          view([stored]),
        );
      });
    });

    describe('findStartedPurchase', () => {
      it('answers the started purchase with _id, app_user_id, user_id and status only', async () => {
        await h.store(
          'gogopass_enrollment_permits',
          held(2, 2, 'purchase_started'),
          held(1, 1, 'purchase_started', { purchase_started_at: NOW }),
        );
        const row = await h.port().findStartedPurchase(rc(1));
        expectExactPortRow(row, ['_id', 'app_user_id', 'user_id', 'status']);
        expect(row).toStrictEqual({
          _id: hexOf(PERMIT, 1),
          app_user_id: rc(1),
          user_id: memberHex(1),
          status: 'purchase_started',
        });
      });

      it('finds the app user id given in capitals', async () => {
        await h.store(
          'gogopass_enrollment_permits',
          held(1, 1, 'purchase_started'),
        );
        await expect(
          h.port().findStartedPurchase(rc(1).toUpperCase()),
        ).resolves.toMatchObject({ _id: hexOf(PERMIT, 1) });
      });

      it.each([
        ['a reservation under the id (the status clause)', 1, 'reserved'],
        ['a started purchase under another id', 2, 'purchase_started'],
      ])('answers null for %s', async (_, memberN, status) => {
        await h.store('gogopass_enrollment_permits', held(1, memberN, status));
        await expect(h.port().findStartedPurchase(rc(1))).resolves.toBeNull();
      });
    });

    const LOOK_MARKS = {
      last_provider_inactive_at: ms(NOW, -DAY),
      last_provider_status: 'expired',
      provider_inactive_observations: 4,
      reserved_until: ms(NOW, -DAY),
    };
    const ACTIVATED = (slot: number, memberN: number) => {
      const row = held(slot, memberN, 'activated', { activated_at: NOW });
      delete row.reservation_attempt_id;
      return row;
    };
    const identityDecoys: Array<[string, Row]> = [
      [
        "another member's started purchase under the member's app user id",
        { user_id: oid(MEMBER, 2) },
      ],
      [
        "the member's started purchase under another app user id",
        { app_user_id: rc(2) },
      ],
      ["the member's reservation (the status clause)", { status: 'reserved' }],
    ];

    describe.each([['activateStartedPurchase'], ['activatePermit']] as const)(
      '%s',
      (method) => {
        const identity = { userId: memberHex(1), appUserId: rc(1), now: NOW };

        it('activates the started purchase at now and clears its attempt and look marks (decoy: another member started purchase, stored first)', async () => {
          const decoy = held(2, 2, 'purchase_started', LOOK_MARKS);
          await h.store(
            'gogopass_enrollment_permits',
            decoy,
            held(1, 1, 'purchase_started', {
              ...LOOK_MARKS,
              purchase_started_at: ms(NOW, -DAY),
            }),
          );
          const answer = await h.port()[method](identity);
          expect(answer).toBe(method === 'activatePermit' ? true : undefined);
          expect(await rowsOf('gogopass_enrollment_permits')).toStrictEqual(
            view([
              decoy,
              {
                ...ACTIVATED(1, 1),
                purchase_started_at: ms(NOW, -DAY),
              },
            ]),
          );
        });

        it.each(identityDecoys)('changes nothing for %s', async (_, fields) => {
          const stored = held(1, 1, 'purchase_started', fields);
          await h.store('gogopass_enrollment_permits', stored);
          const answer = await h.port()[method](identity);
          expect(answer).toBe(method === 'activatePermit' ? false : undefined);
          expect(await rowsOf('gogopass_enrollment_permits')).toStrictEqual(
            view([stored]),
          );
        });
      },
    );

    describe('countCommittedSeats', () => {
      const decoys = [
        permit(11),
        held(12, 12, 'reserved', { reserved_until: NOW }),
        held(13, 13, 'reserved', { reserved_until: ms(NOW, -DAY) }),
        // The status of the live-reservation branch: a released slot that
        // still carries a future end.
        permit(14, { reserved_until: ms(NOW, DAY) }),
      ];

      it.each([
        ['an activated seat', ACTIVATED(1, 1)],
        ['a started purchase', held(1, 1, 'purchase_started')],
        [
          'a reservation that ends after now',
          held(1, 1, 'reserved', { reserved_until: ms(NOW, 1) }),
        ],
      ])(
        'counts %s (decoys: an available slot, a reservation ending at now, an ended one, a released slot with a future end)',
        async (_, committed) => {
          await h.store('gogopass_enrollment_permits', ...decoys, committed);
          await expect(h.port().countCommittedSeats(NOW)).resolves.toBe(1);
        },
      );

      it('counts nothing when no seat is committed', async () => {
        await h.store('gogopass_enrollment_permits', ...decoys);
        await expect(h.port().countCommittedSeats(NOW)).resolves.toBe(0);
      });
    });

    describe('hasActivatedPermit', () => {
      const identity = { userId: memberHex(1), appUserId: rc(1) };

      it("answers true for the member's activated permit", async () => {
        await h.store(
          'gogopass_enrollment_permits',
          held(2, 2, 'activated'),
          ACTIVATED(1, 1),
        );
        await expect(h.port().hasActivatedPermit(identity)).resolves.toBe(true);
      });

      it.each([
        [
          "another member's activated permit under the member's app user id",
          { user_id: oid(MEMBER, 2) },
        ],
        [
          "the member's activated permit under another app user id",
          { app_user_id: rc(2) },
        ],
        [
          "the member's started purchase (the status clause)",
          { status: 'purchase_started' },
        ],
      ])('answers false for %s', async (_, fields) => {
        await h.store('gogopass_enrollment_permits', {
          ...ACTIVATED(1, 1),
          ...fields,
        });
        await expect(h.port().hasActivatedPermit(identity)).resolves.toBe(
          false,
        );
      });
    });

    describe('releaseAfterInactiveLooks', () => {
      const CUTOFF = ms(NOW, -30 * 60 * 1000);
      const STARTED_BOUND = ms(NOW, -3 * DAY);
      const HISTORY = {
        action: 'released_after_provider_inactive',
        at: NOW,
        eligible_after: STARTED_BOUND,
        inactive_observations: 12,
        provider_status: 'expired',
      };
      const release = {
        userId: memberHex(1),
        appUserId: rc(1),
        observationCutoff: CUTOFF,
        minInactiveObservations: 11,
        startedAtOrBefore: STARTED_BOUND,
        history: HISTORY,
      };
      const due = (fields: Row = {}) =>
        held(1, 1, 'purchase_started', {
          purchase_started_at: ms(STARTED_BOUND, -1),
          last_provider_inactive_at: ms(CUTOFF, -1),
          last_provider_status: 'expired',
          provider_inactive_observations: 11,
          reconciliation_history: [{ action: 'look', at: ms(NOW, -DAY) }],
          ...fields,
        });

      it("releases the member's due started purchase: the slot available, every member mark cleared, the entry appended (decoy: another member's due purchase, stored first)", async () => {
        const decoy = held(2, 2, 'purchase_started', {
          purchase_started_at: ms(STARTED_BOUND, -1),
          last_provider_inactive_at: ms(CUTOFF, -1),
          provider_inactive_observations: 11,
        });
        await h.store('gogopass_enrollment_permits', decoy, due());
        await expect(h.port().releaseAfterInactiveLooks(release)).resolves.toBe(
          true,
        );
        expect(await rowsOf('gogopass_enrollment_permits')).toStrictEqual(
          view([
            decoy,
            permit(1, {
              reconciliation_history: [
                { action: 'look', at: ms(NOW, -DAY) },
                HISTORY,
              ],
            }),
          ]),
        );
      });

      it('keeps the last 20 history entries', async () => {
        const history = Array.from({ length: 20 }, (_, i) => ({
          action: 'look',
          n: i,
        }));
        await h.store(
          'gogopass_enrollment_permits',
          due({ reconciliation_history: history }),
        );
        await h.port().releaseAfterInactiveLooks(release);
        const [stored] = await h.rows('gogopass_enrollment_permits');
        expect(view(stored.reconciliation_history)).toStrictEqual(
          view([...history.slice(1), HISTORY]),
        );
      });

      it('releases at each bound: the last look at the cutoff, the minimum number of looks, the purchase started at the bound', async () => {
        await h.store(
          'gogopass_enrollment_permits',
          due({
            last_provider_inactive_at: CUTOFF,
            provider_inactive_observations: 11,
            purchase_started_at: STARTED_BOUND,
          }),
        );
        await expect(h.port().releaseAfterInactiveLooks(release)).resolves.toBe(
          true,
        );
      });

      it.each([
        ...identityDecoys,
        [
          'a last look after the cutoff',
          { last_provider_inactive_at: ms(CUTOFF, 1) },
        ],
        ['no last look stored', { last_provider_inactive_at: undefined }],
        [
          'one look fewer than the minimum',
          { provider_inactive_observations: 10 },
        ],
        [
          'a purchase started after the bound',
          { purchase_started_at: ms(STARTED_BOUND, 1) },
        ],
      ])('answers false and changes nothing for %s', async (_, fields) => {
        const stored = due(fields);
        await h.store('gogopass_enrollment_permits', stored);
        await expect(h.port().releaseAfterInactiveLooks(release)).resolves.toBe(
          false,
        );
        expect(await rowsOf('gogopass_enrollment_permits')).toStrictEqual(
          view([stored]),
        );
      });
    });

    describe('recordInactiveLook', () => {
      const CUTOFF = ms(NOW, -30 * 60 * 1000);
      const look = {
        userId: memberHex(1),
        appUserId: rc(1),
        observationCutoff: CUTOFF,
        now: NOW,
        providerStatus: 'expired',
      };
      const started = (fields: Row = {}) =>
        held(1, 1, 'purchase_started', {
          purchase_started_at: ms(NOW, -DAY),
          ...fields,
        });
      const looked = (fields: Row) => ({
        ...started(fields),
        last_provider_inactive_at: NOW,
        last_provider_status: 'expired',
      });

      it('counts the first look on a started purchase with none yet (the no-look branch; decoy: another member, stored first)', async () => {
        const decoy = held(2, 2, 'purchase_started');
        await h.store('gogopass_enrollment_permits', decoy, started());
        await expect(
          h.port().recordInactiveLook(look),
        ).resolves.toBeUndefined();
        expect(await rowsOf('gogopass_enrollment_permits')).toStrictEqual(
          view([decoy, { ...looked({}), provider_inactive_observations: 1 }]),
        );
      });

      it('counts a look whose last look is stored as null (the null branch)', async () => {
        await h.store(
          'gogopass_enrollment_permits',
          started({
            last_provider_inactive_at: null,
            provider_inactive_observations: 2,
          }),
        );
        await h.port().recordInactiveLook(look);
        expect(await rowsOf('gogopass_enrollment_permits')).toStrictEqual(
          view([{ ...looked({}), provider_inactive_observations: 3 }]),
        );
      });

      it('counts a look whose last look is at the cutoff (the bound is inclusive)', async () => {
        await h.store(
          'gogopass_enrollment_permits',
          started({
            last_provider_inactive_at: CUTOFF,
            provider_inactive_observations: 5,
          }),
        );
        await h.port().recordInactiveLook(look);
        expect(await rowsOf('gogopass_enrollment_permits')).toStrictEqual(
          view([{ ...looked({}), provider_inactive_observations: 6 }]),
        );
      });

      it.each([
        ...identityDecoys,
        [
          'a last look after the cutoff',
          { last_provider_inactive_at: ms(CUTOFF, 1) },
        ],
      ])('counts nothing for %s', async (_, fields) => {
        const stored = started({
          provider_inactive_observations: 1,
          ...fields,
        });
        await h.store('gogopass_enrollment_permits', stored);
        await h.port().recordInactiveLook(look);
        expect(await rowsOf('gogopass_enrollment_permits')).toStrictEqual(
          view([stored]),
        );
      });
    });

    describe('countIncompatibleQuests', () => {
      const brandTask = (fields: Row = {}) =>
        defined({
          task_type: 'brand_purchase',
          enabled: true,
          points: 5,
          ...fields,
        });

      it.each([
        ['on another reward model', { reward_model: 'legacy' }],
        [
          'provisionally scored, live',
          { provisional_scoring: { state: 'live' } },
        ],
        [
          'provisionally scored, frozen',
          { provisional_scoring: { state: 'frozen' } },
        ],
        [
          'with an enabled brand purchase task awarding points',
          { tasks: [brandTask()] },
        ],
        [
          'with an enabled brand purchase task awarding extra points only',
          { tasks: [brandTask({ points: 0, extra_point: 3 })] },
        ],
        [
          'with a brand purchase task that does not say it is enabled',
          { tasks: [brandTask({ enabled: undefined })] },
        ],
        [
          'ending at now (the bound is inclusive)',
          { reward_model: 'legacy', end_date: NOW },
        ],
      ])('counts a quest %s', async (_, fields) => {
        await h.store('quests', quest(1, defined(fields)));
        await expect(h.port().countIncompatibleQuests(NOW)).resolves.toBe(1);
      });

      it.each([
        ['a draft', { reward_model: 'legacy', publication_status: 'draft' }],
        ['a closed quest', { reward_model: 'legacy', status: 'close' }],
        [
          'a quest that ended before now',
          { reward_model: 'legacy', end_date: ms(NOW, -1) },
        ],
        ['a task_v2 quest with no scoring and no brand task', {}],
        [
          'a quest provisionally scored, final',
          { provisional_scoring: { state: 'final' } },
        ],
        [
          'a disabled brand purchase task',
          { tasks: [brandTask({ enabled: false })] },
        ],
        [
          'an enabled task of another type',
          { tasks: [brandTask({ task_type: 'visit' })] },
        ],
        [
          'a brand purchase task awarding nothing',
          { tasks: [brandTask({ points: 0, extra_point: 0 })] },
        ],
        [
          'two tasks that each meet only part of the match',
          {
            tasks: [
              brandTask({ task_type: 'visit' }),
              brandTask({ enabled: false }),
            ],
          },
        ],
      ])('does not count %s', async (_, fields) => {
        await h.store('quests', quest(1, fields));
        await expect(h.port().countIncompatibleQuests(NOW)).resolves.toBe(0);
      });
    });

    describe('races (store-neutral)', () => {
      it('two members racing for one slot: one reserves it, the other is refused as a duplicate, and the slot holds one permit', async () => {
        await h.store('gogopass_enrollment_permits', permit(1));
        const reserve = (memberN: number) =>
          h.port().reserveSlot({
            slot: 1,
            userId: memberHex(memberN),
            appUserId: rc(memberN),
            attemptId: attempt(memberN),
            reservedUntil: ms(NOW, DAY),
            now: NOW,
          });
        const outcomes = await Promise.all([reserve(1), reserve(2)]);
        expect(outcomes.map((o) => o.outcome).sort()).toStrictEqual([
          'duplicate',
          'written',
        ]);
        const stored = await h.rows('gogopass_enrollment_permits');
        expect(stored).toHaveLength(1);
        const winner = outcomes.findIndex((o) => o.outcome === 'written') + 1;
        expect(view(stored[0].user_id)).toBe(view(oid(MEMBER, winner)));
      });

      it('two members claiming one candidate at once: one gets it, the other is refused as a duplicate', async () => {
        await h.store('users', member(1), member(2));
        const outcomes = await Promise.all([
          h.port().claimAppUserId(memberHex(1), rc(9)),
          h.port().claimAppUserId(memberHex(2), rc(9)),
        ]);
        expect(outcomes.map((o) => o.outcome).sort()).toStrictEqual([
          'duplicate',
          'written',
        ]);
        const holders = (await h.rows('users')).filter(
          (row) => row.revenuecat_app_user_id === rc(9),
        );
        expect(holders).toHaveLength(1);
      });

      it("two purchase projections of one member at once leave one membership, and each answers it or 'duplicate'", async () => {
        const fence = { userId: memberHex(1), observedAt: NOW };
        const outcomes = await Promise.all([
          h.port().writePurchasedMembership(fence, purchaseFields(1)),
          h.port().writePurchasedMembership(fence, purchaseFields(1)),
        ]);
        expect(outcomes.some((o) => o.outcome === 'written')).toBe(true);
        expect(await h.rows('memberships')).toHaveLength(1);
      });
    });

    describe('a store that is down', () => {
      const identity = { userId: memberHex(1), appUserId: rc(1) };
      const calls: Array<
        [string, (port: CustomerEntitlementPort) => Promise<unknown>]
      > = [
        ['findBillingMember', (p) => p.findBillingMember(memberHex(1))],
        ['claimAppUserId', (p) => p.claimAppUserId(memberHex(1), rc(9))],
        [
          'findEligibleMembersByAppUserIds',
          (p) => p.findEligibleMembersByAppUserIds([rc(1)]),
        ],
        [
          'projectMembershipBadge',
          (p) => p.projectMembershipBadge(memberHex(1), rc(1), true),
        ],
        ['findEnrollmentTier', (p) => p.findEnrollmentTier(tierHex(1))],
        ['findPurchaseTier', (p) => p.findPurchaseTier(tierHex(1))],
        ['findMembership', (p) => p.findMembership(memberHex(1))],
        [
          'findRevenueCatMembership',
          (p) => p.findRevenueCatMembership(memberHex(1)),
        ],
        [
          'expireMembership',
          (p) =>
            p.expireMembership(
              { userId: memberHex(1), observedAt: NOW },
              expiryFields(),
            ),
        ],
        [
          'writePurchasedMembership',
          (p) =>
            p.writePurchasedMembership(
              { userId: memberHex(1), observedAt: NOW },
              purchaseFields(1),
            ),
        ],
        ['findPermit', (p) => p.findPermit(memberHex(1))],
        [
          'reserveSlot',
          (p) =>
            p.reserveSlot({
              ...identity,
              slot: 1,
              attemptId: attempt(1),
              reservedUntil: ms(NOW, DAY),
              now: NOW,
            }),
        ],
        [
          'releaseReservation',
          (p) => p.releaseReservation(memberHex(1), attempt(1)),
        ],
        [
          'startPurchase',
          (p) =>
            p.startPurchase({ ...identity, attemptId: attempt(1), now: NOW }),
        ],
        ['findStartedPurchase', (p) => p.findStartedPurchase(rc(1))],
        [
          'activateStartedPurchase',
          (p) => p.activateStartedPurchase({ ...identity, now: NOW }),
        ],
        ['countCommittedSeats', (p) => p.countCommittedSeats(NOW)],
        ['hasActivatedPermit', (p) => p.hasActivatedPermit(identity)],
        ['activatePermit', (p) => p.activatePermit({ ...identity, now: NOW })],
        [
          'releaseAfterInactiveLooks',
          (p) =>
            p.releaseAfterInactiveLooks({
              ...identity,
              observationCutoff: NOW,
              minInactiveObservations: 11,
              startedAtOrBefore: NOW,
              history: { action: 'look' },
            }),
        ],
        [
          'recordInactiveLook',
          (p) =>
            p.recordInactiveLook({
              ...identity,
              observationCutoff: NOW,
              now: NOW,
              providerStatus: 'expired',
            }),
        ],
        ['countIncompatibleQuests', (p) => p.countIncompatibleQuests(NOW)],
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
        '%s rejects, instead of answering empty, false, zero or a duplicate',
        async (_, call) => {
          await expect(call(h.brokenPort())).rejects.toBeDefined();
        },
      );
    });
  });
}
