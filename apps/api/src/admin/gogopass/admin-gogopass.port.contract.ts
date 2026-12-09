import { Types } from 'mongoose';

import { expectExactPortRow } from 'src/test-support/mongo-port-contract';

import type {
  AdminGoGoPassPort,
  GoGoPassMembersPageQuery,
} from './admin-gogopass.port';

/**
 * The contract every `AdminGoGoPassPort` adapter keeps (#6402 Part 9b). The
 * fake store runs it in CI (`admin-gogopass.port.contract.fake.spec.ts`); a
 * real replica set runs it with `npm run test:mongo`
 * (`admin-gogopass.port.contract.mongo.spec.ts`), which also pins what only
 * MongoDB has: the collection names. Data is synthetic.
 *
 * Every filter clause has a decoy that differs from a wanted row in that
 * clause alone, every `$in` and `$or` branch has a row that matches through
 * it alone, the market scope is read for a set that holds the home market
 * after another one, every read pins the exact keys of its rows, the page
 * pins its order, its slice and its count, and every method rejects on a
 * store that is down, except where an empty list sends no read at all.
 */
export interface AdminGoGoPassContractHarness {
  /** A port over the stores the suite empties before each test. */
  port(): AdminGoGoPassPort;
  /** Empties every store. */
  reset(): Promise<void>;
  /** Writes rows exactly as given, outside the port. */
  store(kind: StoreKind, ...rows: Row[]): Promise<void>;
  /** A port whose database fails every read. */
  brokenPort(): AdminGoGoPassPort;
  /** False on PG (`0005_core_users.sql` lacks `username_is_null`). */
  supportsNullUsername?: () => boolean;
  /** False on PG (`0007` enforces `discount_amount exact_decimal NOT NULL`). */
  supportsMissingDiscountAmount?: () => boolean;
  /** False on PG (`0003` enforces `point double precision NOT NULL`). */
  supportsMissingPointAmount?: () => boolean;
}

/** Memberships, accounts (users), fee waivers and points. */
export type StoreKind = 'memberships' | 'accounts' | 'waivers' | 'points';

type Row = Record<string, unknown>;

const at = (iso: string) => new Date(iso);
const DAY = 86_400_000;
const SEEDED_AT = at('2026-11-01T05:00:00.000Z');
const END = at('2027-03-01T00:00:00.000Z');
const PURCHASE = at('2026-09-12T03:30:00.000Z');
/** Two benefit months that start at different instants. */
const MONTH_A = at('2026-11-12T03:30:00.000Z');
const MONTH_B = at('2026-10-30T10:00:00.000Z');
const STATUSES = [
  'active',
  'billing_issue',
  'cancelled',
  'expired',
  'grace_period',
] as const;

/** A 24-hex id: a store's own prefix, then the row number. */
const hexOf = (prefix: string, n: number) =>
  `${prefix}${String(n).padStart(24 - prefix.length, '0')}`;
const memberId = (n: number) => new Types.ObjectId(hexOf('9b01', n));
const membershipId = (n: number) => new Types.ObjectId(hexOf('9b02', n));
const waiverId = (n: number) => new Types.ObjectId(hexOf('9b03', n));
const withdrawId = (n: number) => new Types.ObjectId(hexOf('9b04', n));
const pointId = (n: number) => new Types.ObjectId(hexOf('9b05', n));
const TIER = new Types.ObjectId(hexOf('9b06', 1));

/** Member `n`'s id as the port gives it. */
const idOf = (n: number) => memberId(n).toHexString();
const idsOf = (...members: number[]) => members.map(idOf);
const userIds = (rows: ReadonlyArray<{ user_id: string }>) =>
  rows.map((row) => row.user_id);
const sorted = (values: readonly string[]) => [...values].sort();
/** Member `n` starts on 1 Oct 2026 plus `n` days: a higher `n` starts later. */
const startOf = (n: number) => new Date(Date.UTC(2026, 9, 1) + n * DAY);

function without(row: Row, ...keys: string[]): Row {
  const copy = { ...row };
  for (const key of keys) delete copy[key];
  return copy;
}

/** A RevenueCat GoGoPass membership in production: in the member set. */
function membership(n: number, overrides: Row = {}): Row {
  return {
    _id: membershipId(n),
    user_id: memberId(n),
    tier_id: TIER,
    tier_assignment_started_at: SEEDED_AT,
    status: 'active',
    start_date: startOf(n),
    end_date: END,
    source: 'revenuecat',
    provider_app_user_id: `synthetic-app-user-${n}`,
    provider_entitlement_id: 'gogopass',
    provider_product_id: 'synthetic_gogopass_monthly',
    provider_store: 'app_store',
    provider_environment: 'production',
    provider_status: 'active',
    will_renew: true,
    original_purchase_at: PURCHASE,
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...overrides,
  };
}

/** One account. Contact data is stored and never read. */
function account(n: number, overrides: Row = {}): Row {
  return {
    _id: memberId(n),
    username: `synthetic-member-${n}`,
    id_firebase: `synthetic-firebase-uid-${n}`,
    email: `synthetic-member-${n}@example.invalid`,
    market: 'TH',
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...overrides,
  };
}

/** Waiver `n` of `member`, in the month that starts at `periodStart`. Its fee cut is `n` baht. */
function waiver(
  n: number,
  member: number,
  periodStart: Date,
  slot: number,
  overrides: Row = {},
): Row {
  return {
    _id: waiverId(n),
    user_id: memberId(member),
    membership_id: membershipId(member),
    withdraw_id: withdrawId(n),
    benefit_key: 'withdraw_fee_waiver_v1',
    period_start: periodStart,
    period_end: new Date(periodStart.getTime() + 30 * DAY),
    slot,
    base_fee: 30,
    discount_amount: n,
    final_fee: 30 - n,
    policy_version: 'gogopass-v1',
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...overrides,
  };
}

/** Bonus row `n` of `member`: `point` is `n`, so each row names itself. */
function bonus(
  n: number,
  member: number,
  type: string,
  overrides: Row = {},
): Row {
  return {
    _id: pointId(n),
    user_id: memberId(member),
    type,
    point: n,
    action: 'quest_task_v2_gogopass_bonus',
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...overrides,
  };
}

/** What `listMembers` and `pageMembers` answer for `membership(n)` and `account(n)`. */
function memberRow(n: number): Row {
  return {
    user_id: idOf(n),
    provider_status: 'active',
    provider_store: 'app_store',
    start_date: startOf(n),
    end_date: END,
    original_purchase_at: PURCHASE,
    will_renew: true,
    user: { username: `synthetic-member-${n}` },
  };
}

const MEMBER_KEYS = [
  'user_id',
  'provider_status',
  'provider_store',
  'start_date',
  'end_date',
  'original_purchase_at',
  'will_renew',
  'user',
];
const MEMBERSHIP_KEYS = MEMBER_KEYS.filter((key) => key !== 'user');

const query = (
  overrides: Partial<GoGoPassMembersPageQuery> = {},
): GoGoPassMembersPageQuery => ({
  countrySet: 'all',
  environment: 'production',
  search: '',
  page: 1,
  limit: 20,
  ...overrides,
});

export function describeAdminGoGoPassPortContract(
  name: string,
  harness: () => AdminGoGoPassContractHarness,
): void {
  describe(`AdminGoGoPassPort contract: ${name}`, () => {
    let h: AdminGoGoPassContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    /** Stores `membership(n)` and `account(n)` for each member, with overrides by member. */
    async function members(
      list: number[],
      memberships: Record<number, Row> = {},
      accounts: Record<number, Row> = {},
    ): Promise<void> {
      await h.store(
        'memberships',
        ...list.map((n) => membership(n, memberships[n])),
      );
      await h.store('accounts', ...list.map((n) => account(n, accounts[n])));
    }

    /** The markets of members 1 to 5: TH, VN, SG, none at all, and null. */
    async function marketWorld(): Promise<void> {
      await h.store(
        'memberships',
        ...[1, 2, 3, 4, 5].map((n) => membership(n)),
      );
      await h.store(
        'accounts',
        account(1, { market: 'TH' }),
        account(2, { market: 'VN' }),
        account(3, { market: 'SG' }),
        without(account(4), 'market'),
        account(5, { market: null }),
      );
    }

    describe('listMembers', () => {
      it('answers no rows for an empty store', async () => {
        await expect(
          h.port().listMembers('all', 'production'),
        ).resolves.toStrictEqual([]);
      });

      it('answers the fields the reads use and no other, the member id as text, as plain rows', async () => {
        await members([1]);
        const rows = await h.port().listMembers('all', 'production');
        expect(rows).toHaveLength(1);
        expectExactPortRow(rows[0], MEMBER_KEYS);
        expect(rows[0]).toStrictEqual(memberRow(1));
      });

      it('leaves out a field the membership lacks, keeps a null one, and gives an account with no username an empty user', async () => {
        await h.store(
          'memberships',
          {
            _id: membershipId(1),
            user_id: memberId(1),
            source: 'revenuecat',
            provider_entitlement_id: 'gogopass',
            provider_environment: 'production',
            provider_status: 'active',
          },
          membership(2, { provider_store: null, will_renew: null }),
        );
        await h.store(
          'accounts',
          without(account(1), 'username'),
          account(2, { username: null }),
        );
        const rows = await h.port().listMembers('all', 'production');
        const byMember = new Map(rows.map((row) => [row.user_id, row]));
        expect(byMember.get(idOf(1))).toStrictEqual({
          user_id: idOf(1),
          provider_status: 'active',
          user: {},
        });
        expect(byMember.get(idOf(2))).toStrictEqual({
          ...memberRow(2),
          provider_store: null,
          will_renew: null,
          user: h.supportsNullUsername?.() === false ? {} : { username: null },
        });
      });

      it('reads a membership in each of the five statuses, each through its own branch, and leaves out any other status', async () => {
        await members([1, 2, 3, 4, 5, 6], {
          1: { provider_status: STATUSES[0] },
          2: { provider_status: STATUSES[1] },
          3: { provider_status: STATUSES[2] },
          4: { provider_status: STATUSES[3] },
          5: { provider_status: STATUSES[4] },
          6: { provider_status: 'paused' },
        });
        const rows = await h.port().listMembers('all', 'production');
        expect(sorted(userIds(rows))).toEqual(sorted(idsOf(1, 2, 3, 4, 5)));
      });

      it('leaves out a membership that differs from a member only in its source, its entitlement or its environment', async () => {
        await members([1, 2, 3, 4], {
          2: { source: 'admin' },
          3: { provider_entitlement_id: 'gogopass_plus' },
          4: { provider_environment: 'sandbox' },
        });
        const rows = await h.port().listMembers('all', 'production');
        expect(userIds(rows)).toEqual(idsOf(1));
      });

      it('reads the sandbox memberships, and only those, in the sandbox', async () => {
        await members([1, 2, 3], {
          2: { provider_environment: 'sandbox' },
          3: { provider_environment: 'sandbox', source: 'admin' },
        });
        const rows = await h.port().listMembers('all', 'sandbox');
        expect(userIds(rows)).toEqual(idsOf(2));
      });

      it('leaves out a membership whose account is missing or erased, and reads one whose erasure date is null or absent', async () => {
        await h.store('memberships', ...[1, 2, 3, 4].map((n) => membership(n)));
        await h.store(
          'accounts',
          account(1, { anonymized_at: null }),
          account(2),
          account(3, { anonymized_at: at('2026-10-01T00:00:00.000Z') }),
        );
        const rows = await h.port().listMembers('all', 'production');
        expect(sorted(userIds(rows))).toEqual(sorted(idsOf(1, 2)));
      });

      it("joins each membership to its own member's account", async () => {
        await members(
          [1, 2],
          {},
          {
            1: { username: 'synthetic-one' },
            2: { username: 'synthetic-two' },
          },
        );
        const rows = await h.port().listMembers('all', 'production');
        const byMember = new Map(rows.map((row) => [row.user_id, row.user]));
        expect(byMember.get(idOf(1))).toStrictEqual({
          username: 'synthetic-one',
        });
        expect(byMember.get(idOf(2))).toStrictEqual({
          username: 'synthetic-two',
        });
      });

      describe('in a set of markets', () => {
        beforeEach(marketWorld);

        it('reads every market for head office', async () => {
          const rows = await h.port().listMembers('all', 'production');
          expect(sorted(userIds(rows))).toEqual(sorted(idsOf(1, 2, 3, 4, 5)));
        });

        it('reads the home market with the accounts that have no market or a null one', async () => {
          const rows = await h.port().listMembers(['TH'], 'production');
          expect(sorted(userIds(rows))).toEqual(sorted(idsOf(1, 4, 5)));
        });

        it('reads only the named market when the home market is not in the set', async () => {
          const rows = await h.port().listMembers(['VN'], 'production');
          expect(userIds(rows)).toEqual(idsOf(2));
        });

        it('reads every market of a set that holds the home market after another one, with the accounts that have none', async () => {
          const rows = await h.port().listMembers(['VN', 'TH'], 'production');
          expect(sorted(userIds(rows))).toEqual(sorted(idsOf(1, 2, 4, 5)));
        });

        it('reads each named market of a set without the home market', async () => {
          const rows = await h.port().listMembers(['VN', 'SG'], 'production');
          expect(sorted(userIds(rows))).toEqual(sorted(idsOf(2, 3)));
        });

        it('matches no account for an empty set', async () => {
          await expect(
            h.port().listMembers([], 'production'),
          ).resolves.toStrictEqual([]);
        });
      });
    });

    describe('pageMembers', () => {
      it('answers no rows and a total of 0 for an empty store', async () => {
        await expect(h.port().pageMembers(query())).resolves.toStrictEqual({
          rows: [],
          total: 0,
        });
      });

      it('answers the fields the reads use and no other, the member id as text, as plain rows', async () => {
        await members([1]);
        const page = await h.port().pageMembers(query());
        expect(Object.keys(page).sort()).toEqual(['rows', 'total']);
        expect(page.total).toBe(1);
        expectExactPortRow(page.rows[0], MEMBER_KEYS);
        expect(page.rows).toStrictEqual([memberRow(1)]);
      });

      it('orders the newest start first, and the lower member id first when two start together', async () => {
        // Stored out of order: member 4 before member 2, who starts with it.
        await members([4, 1, 3, 2], {
          4: { start_date: startOf(9) },
          2: { start_date: startOf(9) },
        });
        const page = await h.port().pageMembers(query());
        expect(userIds(page.rows)).toEqual(idsOf(2, 4, 3, 1));
      });

      it('answers each page of the limit in turn, and counts every member on every page', async () => {
        await members([3, 5, 1, 4, 2]);
        const pageOf = (page: number) =>
          h.port().pageMembers(query({ page, limit: 2 }));
        const first = await pageOf(1);
        const second = await pageOf(2);
        const third = await pageOf(3);
        const past = await pageOf(4);
        expect(userIds(first.rows)).toEqual(idsOf(5, 4));
        expect(userIds(second.rows)).toEqual(idsOf(3, 2));
        expect(userIds(third.rows)).toEqual(idsOf(1));
        expect(past.rows).toStrictEqual([]);
        expect([first, second, third, past].map((page) => page.total)).toEqual([
          5, 5, 5, 5,
        ]);
      });

      it('leaves a decoy of each set clause out of the rows and out of the total', async () => {
        await members(
          [1, 2, 3, 4, 5, 6, 7],
          {
            2: { source: 'admin' },
            3: { provider_entitlement_id: 'gogopass_plus' },
            4: { provider_environment: 'sandbox' },
            5: { provider_status: 'paused' },
            6: {},
          },
          {
            6: { anonymized_at: at('2026-10-01T00:00:00.000Z') },
          },
        );
        const page = await h.port().pageMembers(query());
        expect(userIds(page.rows)).toEqual(idsOf(7, 1));
        expect(page.total).toBe(2);
      });

      it('narrows to each status in turn, and keeps the set clauses with it', async () => {
        await members([1, 2, 3, 4, 5, 6], {
          1: { provider_status: STATUSES[0] },
          2: { provider_status: STATUSES[1] },
          3: { provider_status: STATUSES[2] },
          4: { provider_status: STATUSES[3] },
          5: { provider_status: STATUSES[4] },
          // A cancelled membership outside the set.
          6: { provider_status: 'cancelled', source: 'admin' },
        });
        const answers = [];
        for (const status of STATUSES) {
          const page = await h.port().pageMembers(query({ status }));
          answers.push({ status, ids: userIds(page.rows), total: page.total });
        }
        expect(answers).toEqual(
          STATUSES.map((status, index) => ({
            status,
            ids: idsOf(index + 1),
            total: 1,
          })),
        );
      });

      it('matches a username that holds the search, case ignored, every character taken as itself', async () => {
        await members(
          [1, 2, 3, 4],
          {},
          {
            1: { username: 'synthetic.alpha' },
            2: { username: 'syntheticXalpha' },
            3: { username: 'SYNTHETIC-beta' },
            4: { username: 'another-member' },
          },
        );
        const dotted = await h.port().pageMembers(query({ search: 'c.a' }));
        expect(userIds(dotted.rows)).toEqual(idsOf(1));
        expect(dotted.total).toBe(1);
        const word = await h.port().pageMembers(query({ search: 'Synthetic' }));
        expect(sorted(userIds(word.rows))).toEqual(sorted(idsOf(1, 2, 3)));
        expect(word.total).toBe(3);
      });

      it('takes a pattern character as itself', async () => {
        await members(
          [1, 2],
          {},
          {
            1: { username: 'synthetic*star' },
            2: { username: 'syntheticccstar' },
          },
        );
        const page = await h.port().pageMembers(query({ search: 'c*s' }));
        expect(userIds(page.rows)).toEqual(idsOf(1));
      });

      it('matches the member whose id the search is, in either case, and a username that holds that id, each through its own branch', async () => {
        await members(
          [1, 2, 3],
          {},
          {
            1: { username: 'synthetic-plain' },
            2: { username: `holds-${idOf(1)}` },
            3: { username: 'synthetic-other' },
          },
        );
        const lower = await h.port().pageMembers(query({ search: idOf(1) }));
        expect(sorted(userIds(lower.rows))).toEqual(sorted(idsOf(1, 2)));
        expect(lower.total).toBe(2);
        const upper = await h
          .port()
          .pageMembers(query({ search: idOf(3).toUpperCase() }));
        expect(userIds(upper.rows)).toEqual(idsOf(3));
      });

      it('matches no id for a search of 24 hex characters that is nobody', async () => {
        await members([1, 2], {}, { 2: { username: `x${'ab'.repeat(12)}y` } });
        const page = await h
          .port()
          .pageMembers(query({ search: 'ab'.repeat(12) }));
        expect(userIds(page.rows)).toEqual(idsOf(2));
      });

      it('answers no rows and a total of 0 for a search nobody matches', async () => {
        await members([1, 2]);
        await expect(
          h.port().pageMembers(query({ search: 'nobody-has-this' })),
        ).resolves.toStrictEqual({ rows: [], total: 0 });
      });

      it('keeps the market scope with a search', async () => {
        await members(
          [1, 2],
          {},
          {
            1: { market: 'TH', username: 'synthetic-match-th' },
            2: { market: 'VN', username: 'synthetic-match-vn' },
          },
        );
        const page = await h
          .port()
          .pageMembers(query({ countrySet: ['TH'], search: 'match' }));
        expect(userIds(page.rows)).toEqual(idsOf(1));
        expect(page.total).toBe(1);
      });

      it('reads the sandbox memberships, and only those, in the sandbox', async () => {
        await members([1, 2], { 2: { provider_environment: 'sandbox' } });
        const page = await h
          .port()
          .pageMembers(query({ environment: 'sandbox' }));
        expect(userIds(page.rows)).toEqual(idsOf(2));
        expect(page.total).toBe(1);
      });

      describe('in a set of markets', () => {
        beforeEach(marketWorld);

        it('reads every market of a set that holds the home market after another one, with the accounts that have none', async () => {
          const page = await h
            .port()
            .pageMembers(query({ countrySet: ['VN', 'TH'] }));
          expect(sorted(userIds(page.rows))).toEqual(sorted(idsOf(1, 2, 4, 5)));
          expect(page.total).toBe(4);
        });

        it('reads only the named market when the home market is not in the set', async () => {
          const page = await h
            .port()
            .pageMembers(query({ countrySet: ['SG'] }));
          expect(userIds(page.rows)).toEqual(idsOf(3));
          expect(page.total).toBe(1);
        });

        it('matches no account for an empty set', async () => {
          await expect(
            h.port().pageMembers(query({ countrySet: [] })),
          ).resolves.toStrictEqual({ rows: [], total: 0 });
        });
      });
    });

    describe('findMembership', () => {
      it("answers null when the member has no membership, and does not answer another member's", async () => {
        await members([2]);
        await expect(
          h.port().findMembership(idOf(1), 'production'),
        ).resolves.toBeNull();
      });

      it('answers the fields the read uses and no other, the member id as text, as a plain row', async () => {
        await members([1, 2]);
        const row = await h.port().findMembership(idOf(1), 'production');
        expectExactPortRow(row, MEMBERSHIP_KEYS);
        expect(row).toStrictEqual(without(memberRow(1), 'user'));
      });

      it('leaves out a field the membership lacks and keeps a null one', async () => {
        await h.store(
          'memberships',
          {
            _id: membershipId(1),
            user_id: memberId(1),
            source: 'revenuecat',
            provider_entitlement_id: 'gogopass',
            provider_environment: 'production',
            provider_status: 'expired',
          },
          membership(2, { end_date: null, original_purchase_at: null }),
        );
        await expect(
          h.port().findMembership(idOf(1), 'production'),
        ).resolves.toStrictEqual({
          user_id: idOf(1),
          provider_status: 'expired',
        });
        await expect(
          h.port().findMembership(idOf(2), 'production'),
        ).resolves.toStrictEqual({
          ...without(memberRow(2), 'user'),
          end_date: null,
          original_purchase_at: null,
        });
      });

      it('finds a membership in each of the five statuses, each through its own branch, and not one in another status', async () => {
        await members([1, 2, 3, 4, 5, 6], {
          1: { provider_status: STATUSES[0] },
          2: { provider_status: STATUSES[1] },
          3: { provider_status: STATUSES[2] },
          4: { provider_status: STATUSES[3] },
          5: { provider_status: STATUSES[4] },
          6: { provider_status: 'paused' },
        });
        const found = [];
        for (const n of [1, 2, 3, 4, 5, 6]) {
          const row = await h.port().findMembership(idOf(n), 'production');
          found.push(row?.provider_status ?? null);
        }
        expect(found).toEqual([...STATUSES, null]);
      });

      it('answers null for a membership that differs from a member only in its source, its entitlement or its environment', async () => {
        await members([1, 2, 3], {
          1: { source: 'admin' },
          2: { provider_entitlement_id: 'gogopass_plus' },
          3: { provider_environment: 'sandbox' },
        });
        for (const n of [1, 2, 3]) {
          await expect(
            h.port().findMembership(idOf(n), 'production'),
          ).resolves.toBeNull();
        }
      });

      it('finds the sandbox membership in the sandbox only', async () => {
        await members([1], { 1: { provider_environment: 'sandbox' } });
        await expect(
          h.port().findMembership(idOf(1), 'sandbox'),
        ).resolves.toMatchObject({ user_id: idOf(1) });
        await expect(
          h.port().findMembership(idOf(1), 'production'),
        ).resolves.toBeNull();
      });

      it('does not read the account: it finds the membership of an erased member and of one with no account', async () => {
        await h.store('memberships', membership(1), membership(2));
        await h.store(
          'accounts',
          account(1, { anonymized_at: at('2026-10-01T00:00:00.000Z') }),
        );
        for (const n of [1, 2]) {
          await expect(
            h.port().findMembership(idOf(n), 'production'),
          ).resolves.toMatchObject({ user_id: idOf(n) });
        }
      });
    });

    describe('waiverRedemptions', () => {
      const asked = [
        { user_id: idOf(1), period_start: MONTH_A },
        { user_id: idOf(2), period_start: MONTH_B },
      ];
      const cuts = (rows: ReadonlyArray<{ discount_amount?: number }>) =>
        rows
          .map((row) => row.discount_amount)
          .sort((a, b) => Number(a) - Number(b));

      it('answers no rows for no members, and sends no read', async () => {
        await h.store('waivers', waiver(1, 1, MONTH_A, 1));
        await expect(h.port().waiverRedemptions([])).resolves.toStrictEqual([]);
        await expect(
          h.brokenPort().waiverRedemptions([]),
        ).resolves.toStrictEqual([]);
      });

      it('answers the member id as text and the fee cut, and no other field, as plain rows', async () => {
        await h.store('waivers', waiver(7, 1, MONTH_A, 1));
        const rows = await h.port().waiverRedemptions(asked);
        expect(rows).toHaveLength(1);
        expectExactPortRow(rows[0], ['user_id', 'discount_amount']);
        expect(rows[0]).toStrictEqual({ user_id: idOf(1), discount_amount: 7 });
      });

      it('leaves out a fee cut the waiver lacks', async () => {
        if (h.supportsMissingDiscountAmount?.() === false) return;
        await h.store(
          'waivers',
          without(waiver(1, 1, MONTH_A, 1), 'discount_amount'),
        );
        await expect(h.port().waiverRedemptions(asked)).resolves.toStrictEqual([
          { user_id: idOf(1) },
        ]);
      });

      it("reads each member's waivers in that member's own month, each through its own branch", async () => {
        await h.store(
          'waivers',
          waiver(1, 1, MONTH_A, 1),
          waiver(2, 1, MONTH_A, 2),
          waiver(3, 2, MONTH_B, 1),
        );
        const rows = await h.port().waiverRedemptions(asked);
        expect(cuts(rows)).toEqual([1, 2, 3]);
        expect(sorted(userIds(rows))).toEqual(sorted(idsOf(1, 1, 2)));
      });

      it("does not read a member's waiver in the other member's month", async () => {
        await h.store(
          'waivers',
          waiver(1, 1, MONTH_A, 1),
          waiver(2, 1, MONTH_B, 2),
          waiver(3, 2, MONTH_A, 1),
          waiver(4, 2, MONTH_B, 2),
        );
        const rows = await h.port().waiverRedemptions(asked);
        expect(cuts(rows)).toEqual([1, 4]);
      });

      it('leaves out a waiver that differs from a wanted one only in its member, its month start, its benefit or its slot', async () => {
        await h.store(
          'waivers',
          waiver(1, 1, MONTH_A, 1),
          // Member 3 was not asked about.
          waiver(2, 3, MONTH_A, 1),
          // A millisecond after the month started.
          waiver(3, 1, new Date(MONTH_A.getTime() + 1), 2),
          waiver(4, 2, MONTH_B, 1, { benefit_key: 'withdraw_fee_waiver_v2' }),
          waiver(5, 2, MONTH_B, 3),
          waiver(6, 2, MONTH_B, 0),
        );
        const rows = await h.port().waiverRedemptions(asked);
        expect(cuts(rows)).toEqual([1]);
      });
    });

    describe('bonusPoints', () => {
      const points = (rows: ReadonlyArray<{ point?: number }>) =>
        rows.map((row) => row.point).sort((a, b) => Number(a) - Number(b));

      it('answers no rows for no members, and sends no read', async () => {
        await h.store('points', bonus(1, 1, 'add'));
        await expect(h.port().bonusPoints([])).resolves.toStrictEqual([]);
        await expect(h.brokenPort().bonusPoints([])).resolves.toStrictEqual([]);
      });

      it('answers the member id as text, the type and the points, and no other field, as plain rows', async () => {
        await h.store('points', bonus(5, 1, 'remove'));
        const rows = await h.port().bonusPoints(idsOf(1));
        expect(rows).toHaveLength(1);
        expectExactPortRow(rows[0], ['user_id', 'type', 'point']);
        expect(rows[0]).toStrictEqual({
          user_id: idOf(1),
          type: 'remove',
          point: 5,
        });
      });

      it('leaves out the points a row lacks', async () => {
        if (h.supportsMissingPointAmount?.() === false) return;
        await h.store('points', without(bonus(1, 1, 'add'), 'point'));
        await expect(h.port().bonusPoints(idsOf(1))).resolves.toStrictEqual([
          { user_id: idOf(1), type: 'add' },
        ]);
      });

      it("reads each asked member's rows, each through its own branch, and not another member's", async () => {
        await h.store(
          'points',
          bonus(1, 1, 'add'),
          bonus(2, 2, 'add'),
          bonus(3, 3, 'add'),
        );
        const rows = await h.port().bonusPoints(idsOf(1, 2));
        expect(points(rows)).toEqual([1, 2]);
      });

      it('reads an added row and a taken-back row, each through its own branch, and no other type', async () => {
        await h.store(
          'points',
          bonus(1, 1, 'add'),
          bonus(2, 1, 'remove'),
          bonus(3, 1, 'expire'),
        );
        const rows = await h.port().bonusPoints(idsOf(1));
        expect(points(rows)).toEqual([1, 2]);
      });

      it('leaves out a row of another action', async () => {
        await h.store(
          'points',
          bonus(1, 1, 'add'),
          bonus(2, 1, 'add', { action: 'quest_task_v2' }),
        );
        const rows = await h.port().bonusPoints(idsOf(1));
        expect(points(rows)).toEqual([1]);
      });
    });

    describe('a database failure', () => {
      it('rejects every read, never an empty answer', async () => {
        const broken = h.brokenPort();
        await expect(broken.listMembers('all', 'production')).rejects.toThrow();
        await expect(broken.listMembers(['TH'], 'sandbox')).rejects.toThrow();
        await expect(broken.pageMembers(query())).rejects.toThrow();
        await expect(
          broken.pageMembers(query({ search: idOf(1), status: 'active' })),
        ).rejects.toThrow();
        await expect(
          broken.findMembership(idOf(1), 'production'),
        ).rejects.toThrow();
        await expect(
          broken.waiverRedemptions([
            { user_id: idOf(1), period_start: MONTH_A },
          ]),
        ).rejects.toThrow();
        await expect(broken.bonusPoints(idsOf(1))).rejects.toThrow();
      });
    });
  });
}
