import { Types } from 'mongoose';

import { expectExactPortRow } from 'src/test-support/mongo-port-contract';

import type { AdminCountrySet } from '../scope/admin-geo-scope';
import type {
  DashboardGrowthActivity,
  DashboardMembersPort,
  DashboardTimeWindow,
  MemberMix,
} from './dashboard-members.port';
import type { GrowthTruthWindows } from './growth-truth';

/**
 * The contract every adapter of `DashboardMembersPort` keeps (#6402 Part 10).
 * The fake store runs it in CI (`dashboard-members.port.contract.fake.spec.ts`);
 * a real replica set runs it with `npm run test:mongo`
 * (`dashboard-members.port.contract.mongo.spec.ts`), which also pins the
 * collection names. Data is synthetic.
 *
 * Every filter clause has a decoy that differs from a wanted row in that
 * clause alone; every `$or` branch has a row that matches through it alone;
 * each market scope is read for a mixed set that holds the home market
 * second, a set without it, a single market, head office and an empty set;
 * every window is read at both ends and a millisecond past each; the three
 * growth windows differ, so a read on the wrong window fails; each list a
 * read answers is compared whole; and every method rejects on a store that
 * is down.
 */
export interface DashboardMembersContractHarness {
  /** The port over the stores the suite empties before each test. */
  port(): DashboardMembersPort;
  /** Empties every store. */
  reset(): Promise<void>;
  /** Writes rows exactly as given, outside the port. */
  store(kind: DashboardMembersStoreKind, ...rows: Row[]): Promise<void>;
  /** A port whose database fails every read. */
  brokenPort(): DashboardMembersPort;
  /**
   * False on PostgreSQL where `0027` `deeplinks.user_id` is constrained to
   * 24-hex ObjectIds (`deeplinks_user_id_hex`).
   */
  readonly supportsNonHexDeeplinkUserId?: boolean;
}

/** The collections the port reads. */
export type DashboardMembersStoreKind =
  'users' | 'myCashback' | 'deeplinks' | 'conversions' | 'points' | 'withdraws';

type Row = Record<string, unknown>;

/** A 24-hex id: `d10` (Part 10), the record's kind, then the row number. */
const hexOf = (kind: number, n: number) =>
  `d10${kind.toString(16)}${n.toString(16).padStart(20, '0')}`;
const idOf = (kind: number, n: number) => new Types.ObjectId(hexOf(kind, n));

/** 05:00 UTC (12:00 in Bangkok) on day `day` of November 2026, plus `ms`. */
const T = (day: number, ms = 0) => new Date(Date.UTC(2026, 10, day, 5) + ms);

/** A join date that is text, not a date: never in a window. */
const TEXT_DATE = '2026-11-15T05:00:00.000Z';

const WINDOW: DashboardTimeWindow = { from: T(10), to: T(20) };

/**
 * The growth windows. They overlap but differ, so a read sent on another
 * window keeps or loses a row: `trailing30d` holds days 10 to 20, `last7d`
 * days 16 to 22, the cohort days 2 to 5.
 */
const GROWTH: GrowthTruthWindows = {
  trailing30d: { from: T(10), to: T(20) },
  last7d: { from: T(16), to: T(22) },
  d30Cohort: { from: T(2), to: T(5) },
};

/**
 * Member `n`, with fields no read returns. `id_firebase` is unique on the
 * real collection (not sparse), so each member holds its own.
 */
const member = (n: number, fields: Row = {}): Row => ({
  _id: idOf(1, n),
  id_firebase: `synthetic-firebase-${n}`,
  username: `synthetic-member-${n}`,
  email: `synthetic-${n}@example.invalid`,
  ...fields,
});

/** MyCashback account `n`; `buyerId` is unique on the real collection. */
const account = (n: number, fields: Row = {}): Row => ({
  _id: idOf(2, n),
  buyerId: `synthetic-buyer-${n}`,
  username: `synthetic-account-${n}`,
  ...fields,
});

/** Member `n`'s id as the store holds it, and as the port answers it. */
const memberId = (n: number) => idOf(9, n);
const memberText = (n: number) => hexOf(9, n);

const byText = (ids: Array<string | null>) =>
  [...ids].sort((a, b) => String(a).localeCompare(String(b)));

/**
 * The member counts that take markets, each with a join date its own window
 * keeps (none for the read of a missing join date).
 */
type MemberCount = {
  name: string;
  count(port: DashboardMembersPort, set: AdminCountrySet): Promise<number>;
  joined: Row;
};
const MEMBER_COUNTS: MemberCount[] = [
  {
    name: 'countMembers',
    count: (port, set) => port.countMembers(set),
    joined: { createdAt: T(15) },
  },
  {
    name: 'countMembersForInsights',
    count: (port, set) => port.countMembersForInsights(set),
    joined: { createdAt: T(15) },
  },
  {
    name: 'countMembersJoinedBy',
    count: (port, set) => port.countMembersJoinedBy(T(20), set),
    joined: { createdAt: T(15) },
  },
  {
    name: 'countMembersJoinedIn',
    count: (port, set) => port.countMembersJoinedIn(WINDOW, set),
    joined: { createdAt: T(15) },
  },
  {
    name: 'countMembersWithNoJoinDate',
    count: (port, set) => port.countMembersWithNoJoinDate(set),
    joined: {},
  },
  {
    name: 'countMembersJoinedAfter',
    count: (port, set) => port.countMembersJoinedAfter(T(20), set),
    joined: { createdAt: T(25) },
  },
  {
    name: 'countMembersJoinedInPeriodBefore',
    count: (port, set) => port.countMembersJoinedInPeriodBefore(WINDOW, set),
    joined: { createdAt: T(15) },
  },
];

/** One member per market case, each kept by the read's own window. */
const marketRows = (joined: Row): Row[] => [
  member(1, { ...joined, market: 'TH' }),
  member(2, { ...joined, market: 'VN' }),
  member(3, { ...joined, market: 'SG' }),
  member(4, { ...joined, market: null }),
  member(5, { ...joined }),
];

/** The market sets every member read is asked for, and the rows kept. */
const MARKET_CASES: Array<[string, AdminCountrySet, number]> = [
  ['head office', 'all', 5],
  ['Thailand, with no market and a null one', ['TH'], 3],
  ['Vietnam alone', ['VN'], 1],
  ['Vietnam then Thailand (mixed)', ['VN', 'TH'], 4],
  ['Singapore and Vietnam (no home market)', ['SG', 'VN'], 2],
  ['no country', [], 0],
];

/** The join dates every window read is tried against. */
const joinDates = (dates: Record<string, unknown>): Row[] =>
  Object.entries(dates).map(([, createdAt], n) =>
    createdAt === undefined
      ? member(10 + n, { market: 'TH' })
      : member(10 + n, { market: 'TH', createdAt }),
  );

export function describeDashboardMembersPortContract(
  label: string,
  makeHarness: () => DashboardMembersContractHarness,
): void {
  describe(`DashboardMembersPort contract (${label})`, () => {
    const harness = makeHarness();
    const port = () => harness.port();

    beforeEach(async () => {
      await harness.reset();
    });

    describe.each(MEMBER_COUNTS)('$name', ({ count, joined }) => {
      it.each(MARKET_CASES)(
        'reads the members of %s',
        async (_name, set, expected) => {
          await harness.store('users', ...marketRows(joined));
          await expect(count(port(), set)).resolves.toBe(expected);
        },
      );
    });

    describe('the stats and insights account totals', () => {
      it('count every MyCashback account, whatever it holds', async () => {
        await harness.store(
          'myCashback',
          account(1, { createdAt: T(1) }),
          account(2, { createdAt: T(30) }),
          account(3),
          account(4, { createdAt: null, market: 'VN' }),
        );
        await expect(port().countMyCashbackAccounts()).resolves.toBe(4);
        await expect(port().countMyCashbackAccountsForInsights()).resolves.toBe(
          4,
        );
      });

      it('count zero on an empty store', async () => {
        await expect(port().countMyCashbackAccounts()).resolves.toBe(0);
        await expect(port().countMyCashbackAccountsForInsights()).resolves.toBe(
          0,
        );
      });
    });

    describe('join dates', () => {
      /** Members joined at each date, in Thailand. */
      const atEnds = {
        atStart: WINDOW.from,
        beforeStart: T(10, -1),
        inside: T(15),
        atEnd: WINDOW.to,
        afterEnd: T(20, 1),
        missing: undefined,
        null: null,
        text: TEXT_DATE,
      };

      it('countMembersJoinedBy keeps a join date at or before the date, and nothing undated', async () => {
        await harness.store('users', ...joinDates(atEnds));
        // atStart, beforeStart, inside and atEnd.
        await expect(port().countMembersJoinedBy(T(20), 'all')).resolves.toBe(
          4,
        );
        await expect(
          port().countMembersJoinedBy(T(20, -1), 'all'),
        ).resolves.toBe(3);
      });

      it('countMyCashbackAccountsJoinedBy keeps an account made at or before the date', async () => {
        await harness.store(
          'myCashback',
          account(1, { createdAt: T(20) }),
          account(2, { createdAt: T(20, 1) }),
          account(3, { createdAt: T(5) }),
          account(4),
          account(5, { createdAt: null }),
          account(6, { createdAt: TEXT_DATE }),
        );
        await expect(
          port().countMyCashbackAccountsJoinedBy(T(20)),
        ).resolves.toBe(2);
        await expect(
          port().countMyCashbackAccountsJoinedBy(T(20, -1)),
        ).resolves.toBe(1);
      });

      it.each([
        [
          'countMembersJoinedIn',
          (p: DashboardMembersPort, w: DashboardTimeWindow) =>
            p.countMembersJoinedIn(w, 'all'),
        ],
        [
          'countMembersJoinedInPeriodBefore',
          (p: DashboardMembersPort, w: DashboardTimeWindow) =>
            p.countMembersJoinedInPeriodBefore(w, 'all'),
        ],
      ])(
        '%s keeps both ends of the window and nothing past them',
        async (_name, read) => {
          await harness.store('users', ...joinDates(atEnds));
          // atStart, inside and atEnd.
          await expect(read(port(), WINDOW)).resolves.toBe(3);
          await expect(
            read(port(), { from: T(10, 1), to: T(20, -1) }),
          ).resolves.toBe(1);
        },
      );

      it('countMyCashbackAccountsJoinedIn keeps both ends of the window', async () => {
        await harness.store(
          'myCashback',
          account(1, { createdAt: WINDOW.from }),
          account(2, { createdAt: T(10, -1) }),
          account(3, { createdAt: WINDOW.to }),
          account(4, { createdAt: T(20, 1) }),
          account(5),
          account(6, { createdAt: null }),
          account(7, { createdAt: TEXT_DATE }),
        );
        await expect(
          port().countMyCashbackAccountsJoinedIn(WINDOW),
        ).resolves.toBe(2);
        await expect(
          port().countMyCashbackAccountsJoinedIn({
            from: T(10, 1),
            to: T(20),
          }),
        ).resolves.toBe(1);
      });

      it('countMembersWithNoJoinDate keeps a missing and a null join date only', async () => {
        await harness.store('users', ...joinDates(atEnds));
        await expect(port().countMembersWithNoJoinDate('all')).resolves.toBe(2);
      });

      it('countMembersWithNoJoinDate keeps a null join date through its own branch', async () => {
        await harness.store('users', member(1, { createdAt: null }));
        await expect(port().countMembersWithNoJoinDate('all')).resolves.toBe(1);
      });

      it('countMembersJoinedAfter keeps a join date after the date only', async () => {
        await harness.store(
          'users',
          ...joinDates(atEnds),
          member(30, { createdAt: T(28) }),
        );
        // afterEnd and the member who joins on day 28.
        await expect(
          port().countMembersJoinedAfter(T(20), 'all'),
        ).resolves.toBe(2);
        await expect(
          port().countMembersJoinedAfter(T(20, -1), 'all'),
        ).resolves.toBe(3);
      });
    });

    describe('memberMix', () => {
      const mixOf = async (
        window: DashboardTimeWindow,
        set: AdminCountrySet,
      ): Promise<MemberMix> => {
        const rows = await port().memberMix(window, set);
        expect(rows).toHaveLength(1);
        return rows[0];
      };

      it('answers one document of three empty lists on an empty store', async () => {
        await expect(port().memberMix(WINDOW, 'all')).resolves.toEqual([
          { timeSeries: [], providers: [], countries: [] },
        ]);
      });

      it('counts the members who joined in the window per Bangkok day, the earliest first', async () => {
        await harness.store(
          'users',
          // Stored latest first.
          member(1, { createdAt: WINDOW.to }),
          member(2, { createdAt: T(20, 1) }),
          // 23:59:59.999 and 00:00 in Bangkok on the same UTC day.
          member(3, { createdAt: new Date('2026-11-14T16:59:59.999Z') }),
          member(4, { createdAt: new Date('2026-11-14T17:00:00.000Z') }),
          member(5, { createdAt: new Date('2026-11-14T18:00:00.000Z') }),
          member(6, { createdAt: WINDOW.from }),
          member(7, { createdAt: T(10, -1) }),
          member(8),
          member(9, { createdAt: null }),
          member(10, { createdAt: TEXT_DATE }),
        );
        const mix = await mixOf(WINDOW, 'all');
        expect(mix.timeSeries).toEqual([
          { _id: '2026-11-10', users: 1 },
          { _id: '2026-11-14', users: 1 },
          { _id: '2026-11-15', users: 2 },
          { _id: '2026-11-20', users: 1 },
        ]);
        for (const row of mix.timeSeries) {
          expectExactPortRow(row, ['_id', 'users']);
        }
        // The other two lists count every member, whatever their join date.
        expect(mix.providers).toEqual([{ _id: '', users: 10 }]);
        expect(mix.countries).toEqual([{ _id: '', users: 10 }]);
      });

      // `onError: ''` has no row here: MongoDB 8.3 turns every value a member
      // holds into text, a document or a list included, so the clause is
      // pinned by the command text (`dashboard-members.mongo.adapter.spec.ts`).
      it('groups providers in lower case, the largest first, ties by key, at most eight', async () => {
        await harness.store(
          'users',
          member(1, { provider: 'Google' }),
          member(2, { provider: 'google' }),
          member(3, { provider: 'APPLE' }),
          member(4, { provider: null }),
          member(5),
          member(7, { provider: 7 }),
          member(8, { provider: 'line' }),
          member(9, { provider: 'facebook' }),
          member(10, { provider: 'email' }),
          member(11, { provider: 'phone' }),
          member(12, { provider: 'tiktok' }),
        );
        const mix = await mixOf(WINDOW, 'all');
        // Two groups of two: the empty key first.
        expect(mix.providers).toEqual([
          { _id: '', users: 2 },
          { _id: 'google', users: 2 },
          { _id: '7', users: 1 },
          { _id: 'apple', users: 1 },
          { _id: 'email', users: 1 },
          { _id: 'facebook', users: 1 },
          { _id: 'line', users: 1 },
          { _id: 'phone', users: 1 },
        ]);
        for (const row of mix.providers) {
          expectExactPortRow(row, ['_id', 'users']);
        }
      });

      it('groups countries as stored, the largest first, ties by key, at most eight', async () => {
        await harness.store(
          'users',
          member(1, { country: 'TH' }),
          member(2, { country: 'TH' }),
          member(3, { country: 'th' }),
          member(4, { country: 'VN' }),
          member(5, { country: 'VN' }),
          member(6, { country: null }),
          member(7),
          member(9, { country: 'SG' }),
          member(10, { country: 'MY' }),
          member(11, { country: 'ID' }),
          member(12, { country: 'PH' }),
          member(13, { country: 'KH' }),
        );
        const mix = await mixOf(WINDOW, 'all');
        // Three groups of two, by key; `th` is the ninth group and is cut.
        expect(mix.countries).toEqual([
          { _id: '', users: 2 },
          { _id: 'TH', users: 2 },
          { _id: 'VN', users: 2 },
          { _id: 'ID', users: 1 },
          { _id: 'KH', users: 1 },
          { _id: 'MY', users: 1 },
          { _id: 'PH', users: 1 },
          { _id: 'SG', users: 1 },
        ]);
        for (const row of mix.countries) {
          expectExactPortRow(row, ['_id', 'users']);
        }
      });

      it.each(MARKET_CASES)(
        'reads the members of %s in all three lists',
        async (_name, set, expected) => {
          await harness.store(
            'users',
            ...marketRows({
              createdAt: T(15),
              provider: 'google',
              country: 'TH',
            }),
          );
          const mix = await mixOf(WINDOW, set);
          const kept = (key: string) =>
            expected === 0 ? [] : [{ _id: key, users: expected }];
          expect(mix).toEqual({
            timeSeries: kept('2026-11-15'),
            providers: kept('google'),
            countries: kept('TH'),
          });
        },
      );
    });

    describe('growthActivity', () => {
      const activityOf = async (): Promise<DashboardGrowthActivity> => {
        const activity = await port().growthActivity(GROWTH);
        // Every id crosses as text: no store type leaves the port.
        const ids = [
          ...activity.cohortMemberIds,
          ...activity.activeMemberIds30d.flat(),
          ...activity.shopperMemberIds30d.flat(),
          ...activity.activeMemberIds7d.flat(),
        ];
        for (const id of ids) {
          expect(id === null || typeof id === 'string').toBe(true);
        }
        return {
          ...activity,
          cohortMemberIds: byText(activity.cohortMemberIds) as string[],
          activeMemberIds30d: activity.activeMemberIds30d.map(
            byText,
          ) as DashboardGrowthActivity['activeMemberIds30d'],
          shopperMemberIds30d: activity.shopperMemberIds30d.map(
            byText,
          ) as DashboardGrowthActivity['shopperMemberIds30d'],
          activeMemberIds7d: activity.activeMemberIds7d.map(
            byText,
          ) as DashboardGrowthActivity['activeMemberIds7d'],
        };
      };

      const nothing: DashboardGrowthActivity = {
        registeredMembers: 0,
        cohortMemberIds: [],
        activeMemberIds30d: [[], [], [], []],
        shopperMemberIds30d: [[], []],
        activeMemberIds7d: [[], [], [], []],
      };

      it('answers zero and empty lists on an empty store', async () => {
        await expect(activityOf()).resolves.toEqual(nothing);
      });

      it('counts the members whose account is not disabled', async () => {
        await harness.store(
          'users',
          member(1, { disabled: true }),
          member(2, { disabled: false }),
          member(3),
          member(4, { disabled: null }),
        );
        await expect(activityOf()).resolves.toEqual({
          ...nothing,
          registeredMembers: 3,
        });
      });

      it('lists the members who joined in the cohort window, its end left out', async () => {
        await harness.store(
          'users',
          member(1, { createdAt: GROWTH.d30Cohort.from }),
          member(2, { createdAt: T(2, -1) }),
          member(3, { createdAt: T(5, -1) }),
          member(4, { createdAt: GROWTH.d30Cohort.to }),
          member(5),
          member(6, { createdAt: null }),
          member(7, { createdAt: TEXT_DATE }),
          // In the activity windows, not the cohort's.
          member(8, { createdAt: T(15) }),
        );
        await expect(activityOf()).resolves.toEqual({
          ...nothing,
          registeredMembers: 8,
          cohortMemberIds: byText([hexOf(1, 1), hexOf(1, 3)]),
        });
      });

      it('reads deeplinks minted or clicked in each window, each member once', async () => {
        const allowTextUserId = harness.supportsNonHexDeeplinkUserId !== false;
        await harness.store(
          'deeplinks',
          // Minted in the 30-day window only: active there, not a shopper.
          { user_id: memberId(1), createdAt: T(12), click_date: [] },
          // Clicked in both windows, minted before them.
          { user_id: memberId(2), createdAt: T(1), click_date: [T(18)] },
          // Clicks on both sides of every window and none inside.
          { user_id: memberId(3), createdAt: T(1), click_date: [T(5), T(25)] },
          // Minted in the week only.
          { user_id: memberId(4), createdAt: T(21), click_date: [] },
          // Both ends of the 30-day window, and a millisecond past each.
          { user_id: memberId(5), createdAt: T(10), click_date: [] },
          { user_id: memberId(6), createdAt: T(10, -1), click_date: [] },
          { user_id: memberId(7), createdAt: T(1), click_date: [T(20)] },
          { user_id: memberId(8), createdAt: T(1), click_date: [T(10, -1)] },
          // Clicked a millisecond past the 30-day window, inside the week.
          { user_id: memberId(9), createdAt: T(1), click_date: [T(20, 1)] },
          // Member 2 again, and ids stored as text and as null.
          { user_id: memberId(2), createdAt: T(14), click_date: [T(14)] },
          ...(allowTextUserId
            ? [{ user_id: 'legacy-member-1', createdAt: T(15), click_date: [] }]
            : []),
          { user_id: null, createdAt: T(15), click_date: [T(15)] },
          // Minted at the end of the 30-day window, and a millisecond after
          // it (inside the week); clicked at its start.
          { user_id: memberId(11), createdAt: T(20), click_date: [] },
          { user_id: memberId(12), createdAt: T(20, 1), click_date: [] },
          { user_id: memberId(13), createdAt: T(1), click_date: [T(10)] },
        );
        await expect(activityOf()).resolves.toEqual({
          ...nothing,
          activeMemberIds30d: [
            byText([
              memberText(1),
              memberText(2),
              memberText(5),
              memberText(7),
              memberText(11),
              memberText(13),
              ...(allowTextUserId ? ['legacy-member-1'] : []),
              null,
            ]),
            [],
            [],
            [],
          ],
          shopperMemberIds30d: [
            byText([memberText(2), memberText(7), memberText(13), null]),
            [],
          ],
          activeMemberIds7d: [
            byText([
              memberText(2),
              memberText(4),
              memberText(7),
              memberText(9),
              memberText(11),
              memberText(12),
            ]),
            [],
            [],
            [],
          ],
        });
      });

      it('reads conversions in each window whose member id is a store id, and leaves quest rewards out of shopping', async () => {
        const conversion = (n: number, fields: Row): Row => ({
          _id: idOf(3, n),
          offer_name: 'Synthetic Shop',
          payout: 10,
          ...fields,
        });
        await harness.store(
          'conversions',
          conversion(1, { user_id: memberId(1), datetime_conversion: T(12) }),
          // The member id as text, not a store id.
          conversion(2, {
            user_id: memberText(2),
            datetime_conversion: T(12),
          }),
          conversion(3, {
            user_id: memberId(3),
            datetime_conversion: T(12),
            quest_synthetic_reward: true,
          }),
          conversion(4, {
            user_id: memberId(4),
            datetime_conversion: T(12),
            offer_name: 'reward_conversion_quest',
          }),
          conversion(5, {
            user_id: memberId(5),
            datetime_conversion: T(12),
            quest_synthetic_reward: false,
          }),
          // Both ends of the 30-day window, and a millisecond past each.
          conversion(6, { user_id: memberId(6), datetime_conversion: T(10) }),
          conversion(7, {
            user_id: memberId(7),
            datetime_conversion: T(10, -1),
          }),
          conversion(8, { user_id: memberId(8), datetime_conversion: T(20) }),
          conversion(9, {
            user_id: memberId(9),
            datetime_conversion: T(20, 1),
          }),
          // In the week only, and with no date.
          conversion(10, {
            user_id: memberId(10),
            datetime_conversion: T(22),
          }),
          conversion(11, { user_id: memberId(11) }),
          // Member 1 again: listed once.
          conversion(12, { user_id: memberId(1), datetime_conversion: T(13) }),
        );
        await expect(activityOf()).resolves.toEqual({
          ...nothing,
          activeMemberIds30d: [
            [],
            byText([
              memberText(1),
              memberText(3),
              memberText(4),
              memberText(5),
              memberText(6),
              memberText(8),
            ]),
            [],
            [],
          ],
          shopperMemberIds30d: [
            [],
            byText([
              memberText(1),
              memberText(5),
              memberText(6),
              memberText(8),
            ]),
          ],
          activeMemberIds7d: [
            [],
            byText([memberText(8), memberText(9), memberText(10)]),
            [],
            [],
          ],
        });
      });

      it.each([
        ['points', 2],
        ['withdraws', 3],
      ] as const)(
        'reads %s written in each window, both ends kept',
        async (kind, place) => {
          await harness.store(
            kind,
            { user_id: memberId(1), createdAt: T(10) },
            { user_id: memberId(2), createdAt: T(10, -1) },
            { user_id: memberId(3), createdAt: T(20) },
            { user_id: memberId(4), createdAt: T(20, 1) },
            { user_id: memberId(5), createdAt: T(22) },
            { user_id: memberId(6), createdAt: T(22, 1) },
            { user_id: memberId(1), createdAt: T(15) },
            { user_id: 'legacy-member-7', createdAt: T(17) },
            { user_id: memberId(8), createdAt: TEXT_DATE },
          );
          const listed = (ids: Array<string | null>) => {
            const lists: Array<Array<string | null>> = [[], [], [], []];
            lists[place] = byText(ids);
            return lists;
          };
          await expect(activityOf()).resolves.toEqual({
            ...nothing,
            activeMemberIds30d: listed([
              memberText(1),
              memberText(3),
              'legacy-member-7',
            ]),
            activeMemberIds7d: listed([
              memberText(3),
              memberText(4),
              memberText(5),
              'legacy-member-7',
            ]),
          });
        },
      );
    });

    describe('a store that is down', () => {
      const broken = () => harness.brokenPort();
      it.each([
        ['countMembers', (p: DashboardMembersPort) => p.countMembers('all')],
        [
          'countMyCashbackAccounts',
          (p: DashboardMembersPort) => p.countMyCashbackAccounts(),
        ],
        [
          'countMembersForInsights',
          (p: DashboardMembersPort) => p.countMembersForInsights(['TH']),
        ],
        [
          'countMyCashbackAccountsForInsights',
          (p: DashboardMembersPort) => p.countMyCashbackAccountsForInsights(),
        ],
        [
          'countMembersJoinedBy',
          (p: DashboardMembersPort) => p.countMembersJoinedBy(T(20), 'all'),
        ],
        [
          'countMyCashbackAccountsJoinedBy',
          (p: DashboardMembersPort) => p.countMyCashbackAccountsJoinedBy(T(20)),
        ],
        [
          'countMembersJoinedIn',
          (p: DashboardMembersPort) => p.countMembersJoinedIn(WINDOW, 'all'),
        ],
        [
          'countMyCashbackAccountsJoinedIn',
          (p: DashboardMembersPort) =>
            p.countMyCashbackAccountsJoinedIn(WINDOW),
        ],
        [
          'countMembersWithNoJoinDate',
          (p: DashboardMembersPort) => p.countMembersWithNoJoinDate('all'),
        ],
        [
          'countMembersJoinedAfter',
          (p: DashboardMembersPort) => p.countMembersJoinedAfter(T(20), 'all'),
        ],
        ['memberMix', (p: DashboardMembersPort) => p.memberMix(WINDOW, ['TH'])],
        [
          'countMembersJoinedInPeriodBefore',
          (p: DashboardMembersPort) =>
            p.countMembersJoinedInPeriodBefore(WINDOW, 'all'),
        ],
        [
          'growthActivity',
          (p: DashboardMembersPort) => p.growthActivity(GROWTH),
        ],
      ])('%s rejects, never answers zero or empty', async (_name, read) => {
        await expect(read(broken())).rejects.toBeDefined();
      });
    });
  });
}
