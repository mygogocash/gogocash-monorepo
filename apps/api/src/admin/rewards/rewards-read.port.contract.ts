import { readFileSync } from 'fs';
import path from 'path';

import { Types } from 'mongoose';

import {
  expectPlainRow,
  isMaxTimeMSExpired,
} from 'src/test-support/mongo-port-contract';
import type { AdminCountrySet } from '../scope/admin-geo-scope';
import type {
  RewardHistoryPageQuery,
  RewardsReadPort,
} from './rewards-read.port';
import {
  bangkokRewardPeriods,
  type RewardsSummaryFacet,
} from './rewards-summary';

/**
 * #6405 Part 15c: what every `RewardsReadPort` adapter keeps, written
 * against the port only. The MongoDB adapter runs it on a real replica set
 * (`rewards-read.port.contract.mongo.spec.ts`) and on the in-memory models
 * (`rewards-read.port.contract.fake.spec.ts`, in CI).
 *
 * Reads only: no case writes through the port, and none runs in a
 * transaction, so there is no race, replay or rollback to pin. The D11 case
 * stores the 2-decimal money vectors of
 * `packages/contracts/src/money-vectors.json` and pins the minor units the
 * summary answers for each.
 */
type Row = Record<string, unknown>;

export type RewardsReadStore =
  | 'walletAdjustments'
  | 'conversions'
  | 'scheduledRewards'
  | 'users'
  | 'userAdmins';

export interface RewardsReadContractHarness {
  /** A port over the stores `reset` empties. */
  port(): RewardsReadPort;
  /** A port whose every read fails, as a store that is down. */
  brokenPort(): RewardsReadPort;
  /**
   * A port whose reward credits take over 6 seconds of server time to read
   * (six rows, a second each), so a read bounded at 5 seconds stops.
   */
  slowPort(): RewardsReadPort;
  /**
   * A port over the stores `reset` empties, and the `maxTimeMS` of every
   * aggregate it sends to the store (`undefined` for an aggregate with none),
   * in the order sent.
   */
  recordingPort(): {
    port: RewardsReadPort;
    maxTimeMSSent(): Array<number | undefined>;
  };
  /**
   * Optional override for checking whether a slow-port rejection is the
   * store's timeout error (defaults to Mongo's `isMaxTimeMSExpired`).
   */
  isTimeLimitError?: (error: unknown) => boolean;
  /**
   * Optional override for `TODAY_DIFFERS` when a store computes `cutMoneyToMinor`
   * with exact decimal arithmetic instead of IEEE-754 double multiply.
   */
  todayDiffers?: Record<string, number>;
  /** Empties every store. */
  reset(): Promise<void>;
  /** Writes rows exactly as given, outside the port, in the order given. */
  store(kind: RewardsReadStore, ...rows: Row[]): Promise<void>;
}

const id = (hex: string) => new Types.ObjectId(hex.padStart(24, '0'));
const at = (iso: string) => new Date(iso);

const TH_MEMBER = id('a1');
const VN_MEMBER = id('a2');
/** A member with no market: the home market (TH) counts them. */
const BARE_MEMBER = id('a3');
/** A member id with no member row. */
const GONE_MEMBER = id('a4');

const ADMIN_A = 'b'.repeat(23) + '1';
const ADMIN_B = 'b'.repeat(23) + '2';
const ADMIN_C = 'b'.repeat(23) + '3';
const ADMIN_D = 'b'.repeat(23) + '4';
const ADMIN_E = 'b'.repeat(23) + '5';
/** An admin id whose account is gone. */
const ADMIN_GONE = 'b'.repeat(23) + '6';

const MEMBERS: Row[] = [
  { _id: TH_MEMBER, username: 'Somchai', market: 'TH' },
  { _id: VN_MEMBER, username: 'Linh', market: 'VN' },
  { _id: BARE_MEMBER, username: 'Nomarket' },
];

const ADMINS: Row[] = [
  {
    _id: new Types.ObjectId(ADMIN_A),
    username: 'alice@gogocash.test',
    email: 'a@x.test',
  },
  { _id: new Types.ObjectId(ADMIN_B), username: 'bob', email: 'b@x.test' },
  { _id: new Types.ObjectId(ADMIN_C), username: 'carol' },
  { _id: new Types.ObjectId(ADMIN_D), username: 'dave' },
  { _id: new Types.ObjectId(ADMIN_E), username: 'erin' },
];

const HQ: AdminCountrySet = 'all';
const TH: AdminCountrySet = ['TH'];
const VN: AdminCountrySet = ['VN'];

// ---- The history and Given by fixture ----

const W1 = id('c1');
const W2 = id('c2');
const W3 = id('c3');
const W4 = id('c4');
const W5 = id('c5');
const W6 = id('c6');
const C1 = id('d1');
const C2 = id('d2');
const C3 = id('d3');
const C4 = id('d4');
const C5 = id('d5');
const S1 = id('e1');
const S2 = id('e2');
const S3 = id('e3');
const S4 = id('e4');

const HISTORY_ADJUSTMENTS: Row[] = [
  {
    _id: W1,
    user_id: TH_MEMBER,
    type: 'credit',
    amount: 100,
    currency: 'THB',
    reason: 'Launch prize',
    reference: 'REF-1',
    admin_id: ADMIN_A,
    admin_name: 'Alice',
    reward_kind: 'prize',
    createdAt: at('2026-10-10T03:00:00.000Z'),
  },
  {
    _id: W2,
    user_id: VN_MEMBER,
    type: 'credit',
    amount: 20,
    reason: ' Giveaway ',
    admin_id: ADMIN_B,
    admin_name: 'Bob',
    createdAt: at('2026-10-08T00:00:00.000Z'),
  },
  // A debit is not a reward.
  {
    _id: W3,
    user_id: TH_MEMBER,
    type: 'debit',
    amount: 5,
    reason: 'Launch prize',
    admin_id: ADMIN_C,
    admin_name: 'Carol',
    createdAt: at('2026-10-09T00:00:00.000Z'),
  },
  // A partner restore line is a credit but not a reward.
  {
    _id: W4,
    user_id: TH_MEMBER,
    type: 'credit',
    amount: 6,
    reason: 'Launch prize',
    admin_id: ADMIN_D,
    partner_reversal: { order_id: 'ORDER-1' },
    createdAt: at('2026-10-09T01:00:00.000Z'),
  },
  {
    _id: W5,
    user_id: BARE_MEMBER,
    type: 'credit',
    amount: 7,
    currency: 'THB',
    reason: 'reward',
    admin_id: ADMIN_A,
    admin_name: 'Alice',
    createdAt: at('2026-09-01T00:00:00.000Z'),
  },
  // An admin id that is not an id is never a giver.
  {
    _id: W6,
    user_id: TH_MEMBER,
    type: 'debit',
    amount: 1,
    admin_id: 'not-an-admin-id',
    createdAt: at('2026-01-01T00:00:00.000Z'),
  },
];

const HISTORY_CONVERSIONS: Row[] = [
  {
    _id: C1,
    user_id: TH_MEMBER,
    offer_name: 'reward_conversion_quest',
    payout: 40,
    adv_sub1: 'Quest rank 1',
    adv_sub3: 'quest-1',
    conversion_status: 'approved',
    reward_idempotency_actor_id: ADMIN_B,
    datetime_conversion: at('2026-10-09T00:00:00.000Z'),
  },
  {
    _id: C2,
    user_id: GONE_MEMBER,
    offer_name: 'reward_conversion_quest',
    payout: 15,
    currency: 'USD',
    adv_sub1: 'Old grant',
    conversion_status: 'pending',
    datetime_conversion: at('2026-08-01T00:00:00.000Z'),
  },
  // Held money is not a reward.
  {
    _id: C3,
    user_id: TH_MEMBER,
    offer_name: 'reward_conversion_quest',
    payout: 9,
    adv_sub1: 'Launch prize',
    conversion_status: 'quarantined',
    reward_idempotency_actor_id: ADMIN_E,
    datetime_conversion: at('2026-10-11T00:00:00.000Z'),
  },
  // Another offer's conversion is not a reward.
  {
    _id: C4,
    user_id: TH_MEMBER,
    offer_name: 'shopee',
    payout: 8,
    adv_sub1: 'Launch prize',
    conversion_status: 'approved',
    reward_idempotency_actor_id: ADMIN_C,
    datetime_conversion: at('2026-10-12T00:00:00.000Z'),
  },
  {
    _id: C5,
    user_id: VN_MEMBER,
    offer_name: 'reward_conversion_quest',
    payout: 2,
    adv_sub1: 'Quest rank 9',
    conversion_status: 'approved',
    reward_idempotency_actor_id: ADMIN_GONE,
    datetime_conversion: at('2026-06-01T00:00:00.000Z'),
  },
];

const HISTORY_PAYOUTS: Row[] = [
  {
    _id: S1,
    user_id: TH_MEMBER,
    status: 'scheduled',
    amount_minor: 5000,
    currency: 'THB',
    reason: 'Later',
    admin_id: ADMIN_A,
    admin_name: 'Alice',
    reward_kind: 'giveaway',
    pay_at: at('2026-11-01T00:00:00.000Z'),
  },
  {
    _id: S2,
    user_id: VN_MEMBER,
    status: 'cancelled',
    amount_minor: 300,
    currency: 'THB',
    reason: 'Oops',
    reference: 'REF-2',
    admin_id: ADMIN_B,
    admin_name: 'Bob',
    reward_kind: 'prize',
    pay_at: at('2026-10-20T00:00:00.000Z'),
    cancelled_at: at('2026-10-05T00:00:00.000Z'),
    cancelled_by: 'Bob',
    cancel_reason: 'Sent twice',
  },
  // A paid payout is listed as its record, never as a payout.
  {
    _id: S3,
    user_id: TH_MEMBER,
    status: 'given',
    amount_minor: 100,
    currency: 'THB',
    admin_id: ADMIN_A,
    pay_at: at('2026-10-01T00:00:00.000Z'),
  },
  {
    _id: S4,
    user_id: BARE_MEMBER,
    status: 'scheduled',
    amount_minor: 700,
    currency: 'THB',
    admin_id: ADMIN_B,
    admin_name: 'Bob',
    pay_at: at('2026-10-25T00:00:00.000Z'),
  },
];

/**
 * #8003 M1: a scheduled payout one millisecond before and one after the
 * range case's ends, each matching every other condition of that case.
 */
const S_BEFORE = id('e5');
const S_AFTER = id('e6');
const PAYOUTS_OUTSIDE_THE_RANGE: Row[] = [
  {
    _id: S_BEFORE,
    user_id: TH_MEMBER,
    status: 'scheduled',
    amount_minor: 400,
    currency: 'THB',
    reason: 'Early',
    admin_id: ADMIN_A,
    admin_name: 'Alice',
    reward_kind: 'prize',
    pay_at: at('2026-10-24T23:59:59.999Z'),
  },
  {
    _id: S_AFTER,
    user_id: TH_MEMBER,
    status: 'scheduled',
    amount_minor: 600,
    currency: 'THB',
    reason: 'Late',
    admin_id: ADMIN_A,
    admin_name: 'Alice',
    reward_kind: 'prize',
    pay_at: at('2026-11-01T00:00:00.001Z'),
  },
];

/**
 * #8003 M2: one payout that was not given and one that failed, so the `all`
 * list and each single status read a row kept through that status alone.
 */
const S_NOT_GIVEN = id('e7');
const S_FAILED = id('e8');
const NOT_GIVEN_PAYOUT: Row = {
  _id: S_NOT_GIVEN,
  user_id: VN_MEMBER,
  status: 'not_given',
  not_given_code: 'account_closed',
  amount_minor: 250,
  currency: 'THB',
  reason: 'Closed before pay',
  reference: 'REF-3',
  admin_id: ADMIN_A,
  admin_name: 'Alice',
  reward_kind: 'giveaway',
  pay_at: at('2026-10-03T00:00:00.000Z'),
  settled_at: at('2026-10-03T00:05:00.000Z'),
};
const FAILED_PAYOUT: Row = {
  _id: S_FAILED,
  user_id: TH_MEMBER,
  status: 'failed',
  amount_minor: 900,
  currency: 'THB',
  reason: 'Store down',
  admin_id: ADMIN_B,
  admin_name: 'Bob',
  reward_kind: 'prize',
  pay_at: at('2026-09-15T00:00:00.000Z'),
  settled_at: at('2026-09-15T00:05:00.000Z'),
};

/**
 * #8003 L2: a reward credit a later payout paid, which carries the payout's
 * id, its pay_at and whether it paid late. The oldest record of the list.
 */
const W7 = id('c7');
const PAID_LATER_CREDIT: Row = {
  _id: W7,
  user_id: TH_MEMBER,
  type: 'credit',
  amount: 50,
  currency: 'THB',
  reason: 'Paid later',
  reference: 'REF-7',
  admin_id: ADMIN_A,
  admin_name: 'Alice',
  reward_kind: 'giveaway',
  scheduled_id: id('e9'),
  pay_at: at('2026-05-01T00:00:00.000Z'),
  late: true,
  createdAt: at('2026-05-01T00:07:00.000Z'),
};

/** #8003 M3: two admins whose only rewards went outside every market row. */
const ADMIN_F = 'b'.repeat(23) + '7';
const ADMIN_G = 'b'.repeat(23) + '8';

// ---- The summary fixture: 15 October 2026 in Bangkok ----

const SUMMARY_NOW = at('2026-10-15T05:00:00.000Z');
const PERIODS = bangkokRewardPeriods(SUMMARY_NOW);

const SUMMARY_ADJUSTMENTS: Row[] = [
  {
    user_id: TH_MEMBER,
    type: 'credit',
    amount: 100,
    currency: 'THB',
    reward_kind: 'prize',
    createdAt: at('2026-10-10T00:00:00.000Z'),
  },
  // Before this month, this year; lower-case currency; the old preset.
  {
    user_id: TH_MEMBER,
    type: 'credit',
    amount: 50.5,
    currency: 'thb',
    reason: ' Giveaway ',
    createdAt: at('2026-03-01T00:00:00.000Z'),
  },
  // #8003 M4: no stored type and a reason of ' Reward ' (trimmed, in any
  // case) is the old Reward preset, a prize. This month, 12.34 THB.
  {
    user_id: TH_MEMBER,
    type: 'credit',
    amount: 12.34,
    currency: 'THB',
    reason: ' Reward ',
    createdAt: at('2026-10-11T00:00:00.000Z'),
  },
  // No currency is USD.
  {
    user_id: VN_MEMBER,
    type: 'credit',
    amount: 20,
    reward_kind: 'compensation',
    createdAt: at('2026-10-05T00:00:00.000Z'),
  },
  {
    user_id: BARE_MEMBER,
    type: 'credit',
    amount: 7,
    currency: 'THB',
    reward_kind: 'giveaway',
    createdAt: at('2026-10-01T00:00:00.000Z'),
  },
  {
    user_id: GONE_MEMBER,
    type: 'credit',
    amount: 3,
    currency: 'THB',
    reward_kind: 'prize',
    createdAt: at('2026-10-02T00:00:00.000Z'),
  },
  // Not counted: a debit, a partner restore line, last year, next year.
  {
    user_id: TH_MEMBER,
    type: 'debit',
    amount: 999,
    currency: 'THB',
    reward_kind: 'prize',
    createdAt: at('2026-10-03T00:00:00.000Z'),
  },
  {
    user_id: TH_MEMBER,
    type: 'credit',
    amount: 999,
    currency: 'THB',
    reward_kind: 'prize',
    partner_reversal: { order_id: 'O' },
    createdAt: at('2026-10-03T00:00:00.000Z'),
  },
  {
    user_id: TH_MEMBER,
    type: 'credit',
    amount: 999,
    currency: 'THB',
    reward_kind: 'prize',
    createdAt: at('2025-12-31T16:59:59.999Z'),
  },
  {
    user_id: TH_MEMBER,
    type: 'credit',
    amount: 999,
    currency: 'THB',
    reward_kind: 'prize',
    createdAt: at('2026-12-31T17:00:00.000Z'),
  },
];

const SUMMARY_CONVERSIONS: Row[] = [
  {
    user_id: TH_MEMBER,
    offer_name: 'reward_conversion_quest',
    payout: 40,
    adv_sub3: 'quest-1',
    conversion_status: 'approved',
    datetime_conversion: at('2026-10-12T00:00:00.000Z'),
  },
  {
    user_id: VN_MEMBER,
    offer_name: 'reward_conversion_quest',
    payout: 15,
    currency: 'THB',
    adv_sub3: '',
    conversion_status: 'approved',
    datetime_conversion: at('2026-02-01T00:00:00.000Z'),
  },
  // Not counted: held, another offer, last year.
  {
    user_id: TH_MEMBER,
    offer_name: 'reward_conversion_quest',
    payout: 999,
    conversion_status: 'quarantined',
    datetime_conversion: at('2026-10-12T00:00:00.000Z'),
  },
  {
    user_id: TH_MEMBER,
    offer_name: 'shopee',
    payout: 999,
    conversion_status: 'approved',
    datetime_conversion: at('2026-10-12T00:00:00.000Z'),
  },
  {
    user_id: TH_MEMBER,
    offer_name: 'reward_conversion_quest',
    payout: 999,
    conversion_status: 'approved',
    datetime_conversion: at('2025-06-01T00:00:00.000Z'),
  },
];

type Kind = {
  currency: unknown;
  kind: unknown;
  month_count: number;
  month_minor: number;
  year_count: number;
  year_minor: number;
};

/** The facet with each list in a fixed order: the store promises none. */
function sortedFacet(facet: RewardsSummaryFacet | undefined) {
  const kinds: Kind[] = (facet?.kinds ?? []).map((row) => ({
    currency: row._id?.currency,
    kind: row._id?.kind,
    month_count: Number(row.month_count) + 0,
    month_minor: Number(row.month_minor) + 0,
    year_count: Number(row.year_count) + 0,
    year_minor: Number(row.year_minor) + 0,
  }));
  kinds.sort((a, b) =>
    `${String(a.currency)}/${String(a.kind)}`.localeCompare(
      `${String(b.currency)}/${String(b.kind)}`,
    ),
  );
  const members = (facet?.members ?? [])
    .map((row) => ({ currency: row._id, month: row.month, year: row.year }))
    .sort((a, b) => String(a.currency).localeCompare(String(b.currency)));
  return { kinds, members };
}

const kind = (
  currency: string,
  kindName: string,
  [month_count, month_minor, year_count, year_minor]: number[],
): Kind => ({
  currency,
  kind: kindName,
  month_count,
  month_minor,
  year_count,
  year_minor,
});

type Vector = { input: string; minor?: number; listed?: string };

/** The 2-decimal vectors the money rule computes (not the listed ones). */
function twoDecimalVectors(): Vector[] {
  const file = JSON.parse(
    readFileSync(
      path.join(
        __dirname,
        '../../../../../packages/contracts/src/money-vectors.json',
      ),
      'utf8',
    ),
  ) as { groups: Array<{ scale: number; vectors: Vector[] }> };
  return file.groups
    .filter((group) => group.scale === 2)
    .flatMap((group) => group.vectors.filter((vector) => !vector.listed));
}

/**
 * Where the summary's MongoDB cut (`cutMoneyToMinorExpression`, unchanged by
 * this Part) answers other minor units than the money rule, on main before
 * the move as after it: the guard's lowest carried value, and two amounts
 * above about 68 million, which its binary multiply cannot hold (see
 * `withdraw/cut-money.ts`). Pinned so that a change in either is seen.
 */
const TODAY_DIFFERS: Record<string, number> = {
  '0.009999995': 0,
  '74835839.85': 7483583984,
  '90071992547409.9': 9007199254740991,
};

const sourceIds = (rows: Row[]) =>
  rows.map((row) => `${String(row.source)}:${String(row._id)}`);
const W = (rowId: Types.ObjectId) => `wallet_adjustment:${rowId.toString()}`;
const C = (rowId: Types.ObjectId) => `reward_conversion:${rowId.toString()}`;
const S = (rowId: Types.ObjectId) => `scheduled_reward:${rowId.toString()}`;

const memberRow = (memberId: Types.ObjectId) =>
  MEMBERS.find((member) => (member._id as Types.ObjectId).equals(memberId));

export function describeRewardsReadPortContract(
  name: string,
  makeHarness: () => RewardsReadContractHarness,
): void {
  describe(`RewardsReadPort contract (${name})`, () => {
    const harness = makeHarness();

    beforeEach(async () => {
      await harness.reset();
    });

    const storeHistory = async () => {
      await harness.store('users', ...MEMBERS);
      await harness.store('userAdmins', ...ADMINS);
      await harness.store('walletAdjustments', ...HISTORY_ADJUSTMENTS);
      await harness.store('conversions', ...HISTORY_CONVERSIONS);
      await harness.store('scheduledRewards', ...HISTORY_PAYOUTS);
    };

    const page = (query: Partial<RewardHistoryPageQuery>) =>
      harness.port().rewardHistoryPage({
        status: 'given',
        page: 1,
        limit: 20,
        countrySet: HQ,
        ...query,
      });

    describe('rewardsSummary', () => {
      const storeSummary = async () => {
        await harness.store('users', ...MEMBERS);
        await harness.store('walletAdjustments', ...SUMMARY_ADJUSTMENTS);
        await harness.store('conversions', ...SUMMARY_CONVERSIONS);
      };

      it("answers this Bangkok year's reward credits and reward conversions per currency and type, this month apart, and the members of each", async () => {
        await storeSummary();
        const facet = await harness.port().rewardsSummary(PERIODS, HQ);
        expectPlainRow(facet);
        expect(sortedFacet(facet)).toEqual({
          kinds: [
            kind('THB', 'giveaway', [1, 700, 2, 5750]),
            kind('THB', 'prize', [4, 15534, 4, 15534]),
            kind('THB', 'untyped', [0, 0, 1, 1500]),
            kind('USD', 'compensation', [1, 2000, 1, 2000]),
          ],
          members: [
            { currency: 'THB', month: 3, year: 4 },
            { currency: 'USD', month: 1, year: 1 },
          ],
        });
      });

      it("counts only members of the admin's markets: the home market also counts a member with no market or no member row", async () => {
        await storeSummary();
        expect(
          sortedFacet(await harness.port().rewardsSummary(PERIODS, TH)),
        ).toEqual({
          kinds: [
            kind('THB', 'giveaway', [1, 700, 2, 5750]),
            kind('THB', 'prize', [4, 15534, 4, 15534]),
          ],
          members: [{ currency: 'THB', month: 3, year: 3 }],
        });
        expect(
          sortedFacet(await harness.port().rewardsSummary(PERIODS, VN)),
        ).toEqual({
          kinds: [
            kind('THB', 'untyped', [0, 0, 1, 1500]),
            kind('USD', 'compensation', [1, 2000, 1, 2000]),
          ],
          members: [
            { currency: 'THB', month: 0, year: 1 },
            { currency: 'USD', month: 1, year: 1 },
          ],
        });
      });

      it('answers no figures for a year with no reward', async () => {
        await harness.store('users', ...MEMBERS);
        expect(
          sortedFacet(await harness.port().rewardsSummary(PERIODS, HQ)),
        ).toEqual({ kinds: [], members: [] });
      });

      it('counts a row at the year start and the month start in their periods, and a row at the next month start in the year only, in a credit and in a conversion', async () => {
        // #8003 L4: one row on each bound and one a millisecond inside the
        // month's end, each in its own currency so each lands apart.
        const before = (date: Date) => new Date(date.getTime() - 1);
        const bounds: Array<[string, Date]> = [
          ['YS', PERIODS.yearStart],
          ['MB', before(PERIODS.monthStart)],
          ['MS', PERIODS.monthStart],
          ['NB', before(PERIODS.nextMonthStart)],
          ['NM', PERIODS.nextMonthStart],
        ];
        await harness.store('users', ...MEMBERS);
        await harness.store(
          'walletAdjustments',
          ...bounds.map(([code, when]) => ({
            user_id: TH_MEMBER,
            type: 'credit',
            amount: 1,
            currency: `W${code}`,
            reward_kind: 'prize',
            createdAt: when,
          })),
        );
        await harness.store(
          'conversions',
          ...bounds.map(([code, when]) => ({
            user_id: TH_MEMBER,
            offer_name: 'reward_conversion_quest',
            payout: 1,
            currency: `C${code}`,
            adv_sub3: 'quest-bound',
            conversion_status: 'approved',
            datetime_conversion: when,
          })),
        );
        const inYear = [0, 0, 1, 100];
        const inMonth = [1, 100, 1, 100];
        const figures: Record<string, number[]> = {
          MB: inYear,
          MS: inMonth,
          NB: inMonth,
          NM: inYear,
          YS: inYear,
        };
        const codes = Object.keys(figures);
        expect(
          sortedFacet(await harness.port().rewardsSummary(PERIODS, HQ)),
        ).toEqual({
          kinds: ['C', 'W'].flatMap((prefix) =>
            codes.map((code) =>
              kind(`${prefix}${code}`, 'prize', figures[code]),
            ),
          ),
          members: ['C', 'W'].flatMap((prefix) =>
            codes.map((code) => ({
              currency: `${prefix}${code}`,
              month: figures[code][0],
              year: 1,
            })),
          ),
        });
      });

      it('cuts each 2-decimal money vector to its minor units before adding it, in a credit and in a conversion (D11)', async () => {
        const vectors = twoDecimalVectors();
        const code = (prefix: string, index: number) =>
          `${prefix}${String(index).padStart(2, '0')}`;
        await harness.store(
          'walletAdjustments',
          ...vectors.map((vector, index) => ({
            user_id: TH_MEMBER,
            type: 'credit',
            amount: Number(vector.input),
            currency: code('W', index),
            reward_kind: 'prize',
            createdAt: at('2026-10-10T00:00:00.000Z'),
          })),
        );
        await harness.store(
          'conversions',
          ...vectors.map((vector, index) => ({
            user_id: TH_MEMBER,
            offer_name: 'reward_conversion_quest',
            payout: Number(vector.input),
            currency: code('C', index),
            conversion_status: 'approved',
            datetime_conversion: at('2026-10-10T00:00:00.000Z'),
          })),
        );
        const { kinds } = sortedFacet(
          await harness.port().rewardsSummary(PERIODS, HQ),
        );
        const byCurrency = new Map(
          kinds.map((row) => [String(row.currency), row]),
        );
        const overrides = harness.todayDiffers ?? TODAY_DIFFERS;
        const expected = vectors.flatMap((vector, index) => {
          const minor = overrides[vector.input] ?? vector.minor;
          return ['W', 'C'].map((prefix) => ({
            input: vector.input,
            currency: code(prefix, index),
            month_minor: minor,
            year_minor: minor,
          }));
        });
        expect(
          expected.map((row) => ({
            input: row.input,
            currency: row.currency,
            month_minor: byCurrency.get(row.currency)?.month_minor,
            year_minor: byCurrency.get(row.currency)?.year_minor,
          })),
        ).toEqual(expected);
        // Every other vector is the rule's own answer.
        expect(
          vectors.filter((vector) => vector.input in overrides),
        ).toHaveLength(Object.keys(overrides).length);
      });

      it('cuts each amount before adding them, so two 0.019 add to 2 minor units, not 3, in a credit and in a conversion (D11)', async () => {
        // Cut first: 1.9 -> 1, twice, is 2. Add first and cut after: 3.8 -> 3.
        await harness.store(
          'walletAdjustments',
          ...[0, 1].map(() => ({
            user_id: TH_MEMBER,
            type: 'credit',
            amount: 0.019,
            currency: 'WSUM',
            reward_kind: 'prize',
            createdAt: at('2026-10-10T00:00:00.000Z'),
          })),
        );
        await harness.store(
          'conversions',
          ...[0, 1].map(() => ({
            user_id: TH_MEMBER,
            offer_name: 'reward_conversion_quest',
            payout: 0.019,
            currency: 'CSUM',
            conversion_status: 'approved',
            datetime_conversion: at('2026-10-10T00:00:00.000Z'),
          })),
        );
        const { kinds } = sortedFacet(
          await harness.port().rewardsSummary(PERIODS, HQ),
        );
        expect(kinds).toEqual([
          kind('CSUM', 'untyped', [2, 2, 2, 2]),
          kind('WSUM', 'prize', [2, 2, 2, 2]),
        ]);
      });

      it('sends REWARD_SUMMARY_MAX_TIME_MS (5000) as the aggregate maxTimeMS', async () => {
        const { port, maxTimeMSSent } = harness.recordingPort();
        await port.rewardsSummary(PERIODS, HQ);
        expect(maxTimeMSSent()).toEqual([5_000]);
      });

      it('gives up and rejects once the read has run for REWARD_SUMMARY_MAX_TIME_MS', async () => {
        const error = await harness
          .slowPort()
          .rewardsSummary(PERIODS, HQ)
          .then(
            () => 'resolved',
            (thrown: unknown) => thrown,
          );
        expect((harness.isTimeLimitError ?? isMaxTimeMSExpired)(error)).toBe(
          true,
        );
      });

      it('rejects when the store fails', async () => {
        await expect(
          harness.brokenPort().rewardsSummary(PERIODS, HQ),
        ).rejects.toThrow();
      });
    });

    describe('findMemberForScope', () => {
      it('answers the member with every stored field, as a plain row', async () => {
        await harness.store('users', ...MEMBERS);
        const member = await harness
          .port()
          .findMemberForScope(TH_MEMBER.toString());
        expectPlainRow(member);
        expect(member).toEqual(memberRow(TH_MEMBER));
      });

      it('answers a member with no market without one', async () => {
        await harness.store('users', ...MEMBERS);
        const member = await harness
          .port()
          .findMemberForScope(BARE_MEMBER.toString());
        expect(member).toEqual(memberRow(BARE_MEMBER));
        expect(member && 'market' in member).toBe(false);
      });

      it('answers null for an id no member has, beside other members', async () => {
        await harness.store('users', ...MEMBERS);
        await expect(
          harness.port().findMemberForScope(GONE_MEMBER.toString()),
        ).resolves.toBeNull();
      });

      it('rejects when the store fails', async () => {
        await expect(
          harness.brokenPort().findMemberForScope(TH_MEMBER.toString()),
        ).rejects.toThrow();
      });
    });

    describe('rewardHistoryPage', () => {
      it('answers the reward credits and reward conversions, newest first, each with the fields the list shows and its member', async () => {
        await storeHistory();
        await harness.store('walletAdjustments', PAID_LATER_CREDIT);
        const result = await page({});
        expectPlainRow(result.rows);
        expect(sourceIds(result.rows)).toEqual([
          W(W1),
          C(C1),
          W(W2),
          W(W5),
          C(C2),
          C(C5),
          W(W7),
        ]);
        expect(result.total).toBe(7);
        const [w1, c1, w2, , c2, , w7] = result.rows;
        // #8003 L2: a credit a later payout paid also shows the payout's id,
        // its pay_at and whether it paid late.
        expect(w7).toEqual({
          _id: W7,
          user_id: TH_MEMBER,
          amount: 50,
          currency: 'THB',
          reason: 'Paid later',
          reference: 'REF-7',
          given_by: 'Alice',
          scheduled_id: id('e9'),
          pay_at: at('2026-05-01T00:00:00.000Z'),
          late: true,
          given_at: at('2026-05-01T00:07:00.000Z'),
          source: 'wallet_adjustment',
          reward_kind: 'giveaway',
          member: memberRow(TH_MEMBER),
        });
        expect(w1).toEqual({
          _id: W1,
          user_id: TH_MEMBER,
          amount: 100,
          currency: 'THB',
          reason: 'Launch prize',
          reference: 'REF-1',
          given_by: 'Alice',
          given_at: at('2026-10-10T03:00:00.000Z'),
          source: 'wallet_adjustment',
          reward_kind: 'prize',
          member: memberRow(TH_MEMBER),
        });
        expect(c1).toEqual({
          _id: C1,
          user_id: TH_MEMBER,
          amount: 40,
          currency: 'THB',
          reason: 'Quest rank 1',
          reference: null,
          given_by: null,
          given_at: at('2026-10-09T00:00:00.000Z'),
          source: 'reward_conversion',
          reward_kind: 'prize',
          member: memberRow(TH_MEMBER),
        });
        // No currency on a credit is USD; the old Giveaway preset is its type.
        expect(w2).toEqual({
          _id: W2,
          user_id: VN_MEMBER,
          amount: 20,
          currency: 'USD',
          reason: ' Giveaway ',
          reference: null,
          given_by: 'Bob',
          given_at: at('2026-10-08T00:00:00.000Z'),
          source: 'wallet_adjustment',
          reward_kind: 'giveaway',
          member: memberRow(VN_MEMBER),
        });
        // A member with no row: no member beside the row.
        expect(c2).toEqual({
          _id: C2,
          user_id: GONE_MEMBER,
          amount: 15,
          currency: 'USD',
          reason: 'Old grant',
          reference: null,
          given_by: null,
          given_at: at('2026-08-01T00:00:00.000Z'),
          source: 'reward_conversion',
          reward_kind: null,
        });
        expect('member' in c2).toBe(false);
      });

      it('answers one page: the rows after the earlier pages, at most limit, with the total of every page', async () => {
        await storeHistory();
        const second = await page({ page: 2, limit: 2 });
        expect(sourceIds(second.rows)).toEqual([W(W2), W(W5)]);
        expect(second.total).toBe(6);
        const third = await page({ page: 3, limit: 2 });
        expect(sourceIds(third.rows)).toEqual([C(C2), C(C5)]);
        expect(third.total).toBe(6);
        const past = await page({ page: 4, limit: 2 });
        expect(past).toEqual({ rows: [], total: 6 });
      });

      it('answers no rows and a total of 0 when nothing matches', async () => {
        await harness.store('users', ...MEMBERS);
        await expect(page({})).resolves.toEqual({ rows: [], total: 0 });
      });

      it("reads one member's records and later payouts only", async () => {
        await storeHistory();
        const given = await page({ memberId: TH_MEMBER.toString() });
        expect(sourceIds(given.rows)).toEqual([W(W1), C(C1)]);
        const all = await page({
          memberId: TH_MEMBER.toString(),
          status: 'all',
        });
        expect(sourceIds(all.rows)).toEqual([S(S1), W(W1), C(C1)]);
        expect(all.total).toBe(3);
      });

      it('reads the admin who gave it: a credit by its admin id, a conversion by its actor and a payout by its admin id', async () => {
        await storeHistory();
        expect(sourceIds((await page({ giverId: ADMIN_A })).rows)).toEqual([
          W(W1),
          W(W5),
        ]);
        expect(sourceIds((await page({ giverId: ADMIN_B })).rows)).toEqual([
          C(C1),
          W(W2),
        ]);
        expect(
          sourceIds((await page({ giverId: ADMIN_B, status: 'all' })).rows),
        ).toEqual([S(S4), S(S2), C(C1), W(W2)]);
      });

      it("reads a date range with both ends included: a record's time, or a payout's pay_at", async () => {
        await storeHistory();
        const given = await page({
          range: {
            from: at('2026-10-08T00:00:00.000Z'),
            to: at('2026-10-10T03:00:00.000Z'),
          },
        });
        expect(sourceIds(given.rows)).toEqual([W(W1), C(C1), W(W2)]);
        const from = await page({
          range: { from: at('2026-10-09T00:00:00.000Z') },
        });
        expect(sourceIds(from.rows)).toEqual([W(W1), C(C1)]);
        const to = await page({
          range: { to: at('2026-08-01T00:00:00.000Z') },
        });
        expect(sourceIds(to.rows)).toEqual([C(C2), C(C5)]);
        // #8003 M1: a scheduled payout on each side of the range, so a
        // payout read that drops pay_at answers both.
        await harness.store('scheduledRewards', ...PAYOUTS_OUTSIDE_THE_RANGE);
        const scheduled = await page({
          status: 'scheduled',
          range: {
            from: at('2026-10-25T00:00:00.000Z'),
            to: at('2026-11-01T00:00:00.000Z'),
          },
        });
        expect(sourceIds(scheduled.rows)).toEqual([S(S4), S(S1)]);
        expect(scheduled.total).toBe(2);
        const scheduledFrom = await page({
          status: 'scheduled',
          range: { from: at('2026-10-25T00:00:00.000Z') },
        });
        expect(sourceIds(scheduledFrom.rows)).toEqual([
          S(S4),
          S(S1),
          S(S_AFTER),
        ]);
        expect(scheduledFrom.total).toBe(3);
        const scheduledTo = await page({
          status: 'scheduled',
          range: { to: at('2026-11-01T00:00:00.000Z') },
        });
        expect(sourceIds(scheduledTo.rows)).toEqual([
          S(S_BEFORE),
          S(S4),
          S(S1),
        ]);
        expect(scheduledTo.total).toBe(3);
      });

      it('reads one type: the stored type, else the old Giveaway or Reward preset, and a quest-linked conversion is a prize', async () => {
        await storeHistory();
        expect(sourceIds((await page({ kind: 'prize' })).rows)).toEqual([
          W(W1),
          C(C1),
          W(W5),
        ]);
        expect(sourceIds((await page({ kind: 'giveaway' })).rows)).toEqual([
          W(W2),
        ]);
        expect(await page({ kind: 'compensation' })).toEqual({
          rows: [],
          total: 0,
        });
      });

      it('reads the later payouts in one state, the next payout first, each with the fields the list shows', async () => {
        await storeHistory();
        // #8003 M2: a payout that was not given and one that failed, each
        // also a decoy for the other statuses.
        await harness.store(
          'scheduledRewards',
          NOT_GIVEN_PAYOUT,
          FAILED_PAYOUT,
        );
        const scheduled = await page({ status: 'scheduled' });
        expect(sourceIds(scheduled.rows)).toEqual([S(S4), S(S1)]);
        expect(scheduled.total).toBe(2);
        expect(scheduled.rows[1]).toEqual({
          _id: S1,
          user_id: TH_MEMBER,
          amount_minor: 5000,
          currency: 'THB',
          reason: 'Later',
          reference: null,
          admin_name: 'Alice',
          given_at: null,
          source: 'scheduled_reward',
          reward_kind: 'giveaway',
          status: 'scheduled',
          pay_at: at('2026-11-01T00:00:00.000Z'),
          member: memberRow(TH_MEMBER),
        });
        const cancelled = await page({ status: 'cancelled' });
        expect(cancelled.rows).toEqual([
          {
            _id: S2,
            user_id: VN_MEMBER,
            amount_minor: 300,
            currency: 'THB',
            reason: 'Oops',
            reference: 'REF-2',
            admin_name: 'Bob',
            given_at: null,
            source: 'scheduled_reward',
            reward_kind: 'prize',
            status: 'cancelled',
            pay_at: at('2026-10-20T00:00:00.000Z'),
            // Every status but scheduled sorts by the row's time.
            row_time: at('2026-10-20T00:00:00.000Z'),
            cancelled_at: at('2026-10-05T00:00:00.000Z'),
            cancelled_by: 'Bob',
            cancel_reason: 'Sent twice',
            member: memberRow(VN_MEMBER),
          },
        ]);
        await expect(page({ status: 'not_given' })).resolves.toEqual({
          rows: [
            {
              _id: S_NOT_GIVEN,
              user_id: VN_MEMBER,
              amount_minor: 250,
              currency: 'THB',
              reason: 'Closed before pay',
              reference: 'REF-3',
              admin_name: 'Alice',
              given_at: null,
              source: 'scheduled_reward',
              reward_kind: 'giveaway',
              status: 'not_given',
              pay_at: at('2026-10-03T00:00:00.000Z'),
              not_given_code: 'account_closed',
              row_time: at('2026-10-03T00:00:00.000Z'),
              member: memberRow(VN_MEMBER),
            },
          ],
          total: 1,
        });
        await expect(page({ status: 'failed' })).resolves.toEqual({
          rows: [
            {
              _id: S_FAILED,
              user_id: TH_MEMBER,
              amount_minor: 900,
              currency: 'THB',
              reason: 'Store down',
              reference: null,
              admin_name: 'Bob',
              given_at: null,
              source: 'scheduled_reward',
              reward_kind: 'prize',
              status: 'failed',
              pay_at: at('2026-09-15T00:00:00.000Z'),
              row_time: at('2026-09-15T00:00:00.000Z'),
              member: memberRow(TH_MEMBER),
            },
          ],
          total: 1,
        });
      });

      it('reads every record and every unpaid payout for all, newest first by the record time else pay_at', async () => {
        await storeHistory();
        // #8003 M2: every unpaid state has a row kept through it alone.
        await harness.store(
          'scheduledRewards',
          NOT_GIVEN_PAYOUT,
          FAILED_PAYOUT,
        );
        const all = await page({ status: 'all' });
        expect(sourceIds(all.rows)).toEqual([
          S(S1),
          S(S4),
          S(S2),
          W(W1),
          C(C1),
          W(W2),
          S(S_NOT_GIVEN),
          S(S_FAILED),
          W(W5),
          C(C2),
          C(C5),
        ]);
        expect(all.total).toBe(11);
        expect(
          all.rows
            .filter((row) => row.source === 'scheduled_reward')
            .map((row) => [row.status, row.not_given_code]),
        ).toEqual([
          ['scheduled', undefined],
          ['scheduled', undefined],
          ['cancelled', undefined],
          ['not_given', 'account_closed'],
          ['failed', undefined],
        ]);
      });

      // #8003 L1: each order's id tie-break, with two tied pairs stored in
      // opposite orders, so neither the order stored nor its reverse is the
      // answer without the tie-break.
      const tiedCredit = (rowId: Types.ObjectId, when: string): Row => ({
        _id: rowId,
        user_id: TH_MEMBER,
        type: 'credit',
        amount: 1,
        currency: 'THB',
        reward_kind: 'prize',
        createdAt: at(when),
      });
      const tiedPayout = (
        rowId: Types.ObjectId,
        status: string,
        when: string,
      ): Row => ({
        _id: rowId,
        user_id: TH_MEMBER,
        status,
        amount_minor: 100,
        currency: 'THB',
        admin_id: ADMIN_A,
        admin_name: 'Alice',
        reward_kind: 'prize',
        pay_at: at(when),
      });

      it('breaks a tie of given_at by id, highest first, across a credit and a conversion', async () => {
        await harness.store('users', ...MEMBERS);
        // Pair 1: the credit (lower id) is read before the conversion.
        // Pair 2: two credits, the higher id stored first.
        await harness.store(
          'walletAdjustments',
          tiedCredit(id('1a1'), '2026-10-10T05:00:00.000Z'),
          tiedCredit(id('1a4'), '2026-10-09T05:00:00.000Z'),
          tiedCredit(id('1a3'), '2026-10-09T05:00:00.000Z'),
        );
        await harness.store('conversions', {
          _id: id('1a2'),
          user_id: TH_MEMBER,
          offer_name: 'reward_conversion_quest',
          payout: 1,
          conversion_status: 'approved',
          datetime_conversion: at('2026-10-10T05:00:00.000Z'),
        });
        const given = await page({});
        expect(sourceIds(given.rows)).toEqual([
          C(id('1a2')),
          W(id('1a1')),
          W(id('1a4')),
          W(id('1a3')),
        ]);
      });

      it('breaks a tie of pay_at by id, lowest first, for scheduled payouts', async () => {
        await harness.store('users', ...MEMBERS);
        await harness.store(
          'scheduledRewards',
          tiedPayout(id('1b2'), 'scheduled', '2026-11-05T00:00:00.000Z'),
          tiedPayout(id('1b1'), 'scheduled', '2026-11-05T00:00:00.000Z'),
          tiedPayout(id('1b3'), 'scheduled', '2026-11-06T00:00:00.000Z'),
          tiedPayout(id('1b4'), 'scheduled', '2026-11-06T00:00:00.000Z'),
        );
        const scheduled = await page({ status: 'scheduled' });
        expect(sourceIds(scheduled.rows)).toEqual([
          S(id('1b1')),
          S(id('1b2')),
          S(id('1b3')),
          S(id('1b4')),
        ]);
      });

      it("breaks a tie of the row's time by id, highest first, for every other status, across a record and a payout", async () => {
        await harness.store('users', ...MEMBERS);
        // Pair 1: the credit (lower id) is read before the payout.
        // Pair 2: two cancelled payouts, the higher id stored first.
        await harness.store(
          'walletAdjustments',
          tiedCredit(id('1c1'), '2026-10-20T00:00:00.000Z'),
        );
        await harness.store(
          'scheduledRewards',
          tiedPayout(id('1c2'), 'scheduled', '2026-10-20T00:00:00.000Z'),
          tiedPayout(id('1c4'), 'cancelled', '2026-10-19T00:00:00.000Z'),
          tiedPayout(id('1c3'), 'cancelled', '2026-10-19T00:00:00.000Z'),
        );
        const all = await page({ status: 'all' });
        expect(sourceIds(all.rows)).toEqual([
          S(id('1c2')),
          W(id('1c1')),
          S(id('1c4')),
          S(id('1c3')),
        ]);
        const cancelled = await page({ status: 'cancelled' });
        expect(sourceIds(cancelled.rows)).toEqual([S(id('1c4')), S(id('1c3'))]);
      });

      it("reads members of the admin's markets only: the home market also matches a member with no market or no member row", async () => {
        await storeHistory();
        const th = await page({ countrySet: TH });
        expect(sourceIds(th.rows)).toEqual([W(W1), C(C1), W(W5), C(C2)]);
        expect(th.total).toBe(4);
        const vn = await page({ countrySet: VN, status: 'all' });
        expect(sourceIds(vn.rows)).toEqual([S(S2), W(W2), C(C5)]);
      });

      it("searches the member's username, the member id, the reason and the reference, ignoring case, after the geo scope", async () => {
        await storeHistory();
        expect(sourceIds((await page({ search: 'somCHAI' })).rows)).toEqual([
          W(W1),
          C(C1),
        ]);
        expect(sourceIds((await page({ search: 'LAUNCH' })).rows)).toEqual([
          W(W1),
        ]);
        expect(sourceIds((await page({ search: 'ref-1' })).rows)).toEqual([
          W(W1),
        ]);
        const vnId = VN_MEMBER.toString().toUpperCase();
        expect(sourceIds((await page({ search: vnId })).rows)).toEqual([
          W(W2),
          C(C5),
        ]);
        expect(await page({ search: vnId, countrySet: TH })).toEqual({
          rows: [],
          total: 0,
        });
      });

      it('sends REWARDS_READ_MAX_TIME_MS (5000) as the aggregate maxTimeMS', async () => {
        const { port, maxTimeMSSent } = harness.recordingPort();
        await port.rewardHistoryPage({
          status: 'given',
          page: 1,
          limit: 20,
          countrySet: HQ,
        });
        expect(maxTimeMSSent()).toEqual([5_000]);
      });

      it('gives up and rejects once the read has run for REWARDS_READ_MAX_TIME_MS', async () => {
        const error = await harness
          .slowPort()
          .rewardHistoryPage({
            status: 'given',
            page: 1,
            limit: 20,
            countrySet: HQ,
          })
          .then(
            () => 'resolved',
            (thrown: unknown) => thrown,
          );
        expect((harness.isTimeLimitError ?? isMaxTimeMSExpired)(error)).toBe(
          true,
        );
      });

      it('rejects when the store fails', async () => {
        await expect(
          harness.brokenPort().rewardHistoryPage({
            status: 'given',
            page: 1,
            limit: 20,
            countrySet: HQ,
          }),
        ).rejects.toThrow();
      });
    });

    describe('rewardGivers', () => {
      it('answers each admin who gave a reward credit or a reward conversion once, by username, with the id in lower case and no other field', async () => {
        await storeHistory();
        const givers = await harness.port().rewardGivers(HQ);
        expectPlainRow(givers);
        expect(givers).toEqual([
          { id: ADMIN_A, username: 'alice@gogocash.test' },
          { id: ADMIN_B, username: 'bob' },
        ]);
      });

      it("answers the givers of rewards to members of the admin's markets only", async () => {
        await storeHistory();
        await expect(harness.port().rewardGivers(VN)).resolves.toEqual([
          { id: ADMIN_B, username: 'bob' },
        ]);
        await expect(harness.port().rewardGivers(TH)).resolves.toEqual([
          { id: ADMIN_A, username: 'alice@gogocash.test' },
          { id: ADMIN_B, username: 'bob' },
        ]);
        await harness.reset();
        await harness.store('users', ...MEMBERS);
        await harness.store('userAdmins', ...ADMINS);
        await harness.store('walletAdjustments', HISTORY_ADJUSTMENTS[1]);
        await expect(harness.port().rewardGivers(TH)).resolves.toEqual([]);
        // #8003 M3: the home market also answers an admin whose only reward
        // went to a member with no market (a credit), and one whose only
        // reward names a member id with no member row (a conversion).
        await harness.reset();
        await harness.store('users', ...MEMBERS);
        await harness.store(
          'userAdmins',
          ...ADMINS,
          { _id: new Types.ObjectId(ADMIN_F), username: 'fern' },
          { _id: new Types.ObjectId(ADMIN_G), username: 'gus' },
        );
        await harness.store('walletAdjustments', HISTORY_ADJUSTMENTS[1], {
          user_id: BARE_MEMBER,
          type: 'credit',
          amount: 4,
          currency: 'THB',
          admin_id: ADMIN_F,
          admin_name: 'Fern',
          createdAt: at('2026-10-10T00:00:00.000Z'),
        });
        await harness.store('conversions', {
          user_id: GONE_MEMBER,
          offer_name: 'reward_conversion_quest',
          payout: 3,
          conversion_status: 'approved',
          reward_idempotency_actor_id: ADMIN_G,
          datetime_conversion: at('2026-10-10T00:00:00.000Z'),
        });
        await expect(harness.port().rewardGivers(TH)).resolves.toEqual([
          { id: ADMIN_F, username: 'fern' },
          { id: ADMIN_G, username: 'gus' },
        ]);
        await expect(harness.port().rewardGivers(VN)).resolves.toEqual([
          { id: ADMIN_B, username: 'bob' },
        ]);
      });

      it('sorts by username, then by id lowest first, when two admins share a username', async () => {
        // #8003 L1: the username order differs from the id order, and each
        // tied pair's rewards are stored in opposite orders.
        const zoe1 = 'c'.repeat(23) + '1';
        const zoe2 = 'c'.repeat(23) + '2';
        const amy1 = 'c'.repeat(23) + '3';
        const amy2 = 'c'.repeat(23) + '4';
        await harness.store('users', ...MEMBERS);
        await harness.store(
          'userAdmins',
          ...[zoe1, zoe2].map((adminId) => ({
            _id: new Types.ObjectId(adminId),
            username: 'zoe',
          })),
          ...[amy1, amy2].map((adminId) => ({
            _id: new Types.ObjectId(adminId),
            username: 'amy',
          })),
        );
        await harness.store(
          'walletAdjustments',
          ...[zoe2, zoe1, amy1, amy2].map((adminId) => ({
            user_id: TH_MEMBER,
            type: 'credit',
            amount: 1,
            admin_id: adminId,
            createdAt: at('2026-10-10T00:00:00.000Z'),
          })),
        );
        await expect(harness.port().rewardGivers(HQ)).resolves.toEqual([
          { id: amy1, username: 'amy' },
          { id: amy2, username: 'amy' },
          { id: zoe1, username: 'zoe' },
          { id: zoe2, username: 'zoe' },
        ]);
      });

      it('answers at most 200 admins, the first 200 by username', async () => {
        // #8003 L3: 201 admins who each gave one reward; the username order
        // is the reverse of the id order, so the one left out is the lowest id.
        const admins = Array.from({ length: 201 }, (_, index) => ({
          id: 'dd' + index.toString(16).padStart(22, '0'),
          username: `giver-${String(200 - index).padStart(3, '0')}`,
        }));
        await harness.store('users', ...MEMBERS);
        await harness.store(
          'userAdmins',
          ...admins.map((admin) => ({
            _id: new Types.ObjectId(admin.id),
            username: admin.username,
          })),
        );
        await harness.store(
          'walletAdjustments',
          ...admins.map((admin) => ({
            user_id: TH_MEMBER,
            type: 'credit',
            amount: 1,
            admin_id: admin.id,
            createdAt: at('2026-10-10T00:00:00.000Z'),
          })),
        );
        const givers = await harness.port().rewardGivers(HQ);
        expect(givers).toHaveLength(200);
        expect(givers).toEqual(
          admins
            .slice(1)
            .reverse()
            .map((admin) => ({ id: admin.id, username: admin.username })),
        );
      });

      it('answers an admin twice when the stored ids differ only in case, once per spelling, with the id in lower case', async () => {
        await harness.store('users', ...MEMBERS);
        await harness.store('userAdmins', ...ADMINS);
        await harness.store('walletAdjustments', {
          user_id: TH_MEMBER,
          type: 'credit',
          amount: 1,
          admin_id: ADMIN_A.toUpperCase(),
          createdAt: at('2026-10-10T00:00:00.000Z'),
        });
        await harness.store('conversions', {
          user_id: TH_MEMBER,
          offer_name: 'reward_conversion_quest',
          payout: 1,
          conversion_status: 'approved',
          reward_idempotency_actor_id: ADMIN_A,
          datetime_conversion: at('2026-10-10T00:00:00.000Z'),
        });
        await expect(harness.port().rewardGivers(HQ)).resolves.toEqual([
          { id: ADMIN_A, username: 'alice@gogocash.test' },
          { id: ADMIN_A, username: 'alice@gogocash.test' },
        ]);
      });

      it('sends REWARDS_READ_MAX_TIME_MS (5000) as the aggregate maxTimeMS', async () => {
        const { port, maxTimeMSSent } = harness.recordingPort();
        await port.rewardGivers(HQ);
        expect(maxTimeMSSent()).toEqual([5_000]);
      });

      it('gives up and rejects once the read has run for REWARDS_READ_MAX_TIME_MS', async () => {
        const error = await harness
          .slowPort()
          .rewardGivers(HQ)
          .then(
            () => 'resolved',
            (thrown: unknown) => thrown,
          );
        expect((harness.isTimeLimitError ?? isMaxTimeMSExpired)(error)).toBe(
          true,
        );
      });

      it('rejects when the store fails', async () => {
        await expect(harness.brokenPort().rewardGivers(HQ)).rejects.toThrow();
      });
    });
  });
}
