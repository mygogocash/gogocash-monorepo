import { Types } from 'mongoose';

import {
  PAYOUT_PARITY_CASES,
  PAYOUT_PARITY_FEE,
} from 'src/test-support/payout-new-evaluator';

import type { AdminCountrySet } from '../scope/admin-geo-scope';
import type {
  ConversionInsights,
  DashboardMoneyPort,
  WalletFee,
} from './dashboard-money.port';
import type { DashboardRangeWindow } from './dashboard-range';

/**
 * The contract every adapter of `DashboardMoneyPort` keeps (#6402 Part 11).
 * The fake store runs it in CI (`dashboard-money.port.contract.fake.spec.ts`);
 * a real replica set runs it with `npm run test:mongo`
 * (`dashboard-money.port.contract.mongo.spec.ts`), which also pins the
 * collection names. Data is synthetic.
 *
 * Every filter clause has a decoy that differs from a kept row in that clause
 * alone; every `$or` branch and every status of a list has a row that is kept
 * through it alone; each market scope is read for head office, a mixed set
 * that holds the home market second, a set without it, a single market and
 * an empty set; every window is read at both ends and a millisecond past
 * each; every cap has one row more than it keeps, and every sort a tie; each
 * list a read answers is compared whole (a list with no promised order is
 * sorted first, and money is compared to 6 decimals); and every method
 * rejects on a store that is down.
 */
export interface DashboardMoneyContractHarness {
  /** The port over the stores the suite empties before each test. */
  port(): DashboardMoneyPort;
  /** Empties every store. */
  reset(): Promise<void>;
  /** Writes rows exactly as given, outside the port. */
  store(kind: DashboardMoneyStoreKind, ...rows: Row[]): Promise<void>;
  /** A port whose database fails every read. */
  brokenPort(): DashboardMoneyPort;
}

/** The collections the port reads. */
export type DashboardMoneyStoreKind =
  'conversions' | 'withdraws' | 'offers' | 'feeRates';

type Row = Record<string, unknown>;

/** A 24-hex id: `d11` (Part 11), the record's kind, then the row number. */
const hexOf = (kind: number, n: number) =>
  `d11${kind.toString(16)}${n.toString(16).padStart(20, '0')}`;
const idOf = (kind: number, n: number) => new Types.ObjectId(hexOf(kind, n));
const memberId = (n: number) => idOf(9, n);

/** 05:00 UTC (12:00 in Bangkok) on day `day` of November 2026, plus `ms`. */
const T = (day: number, ms = 0) => new Date(Date.UTC(2026, 10, day, 5) + ms);

/** A date that is text, not a date: never in a window. */
const TEXT_DATE = '2026-11-15T05:00:00.000Z';

const CURRENT = { from: T(10), to: T(20) };
const PRIOR = { from: T(1), to: T(8) };
const WINDOW: DashboardRangeWindow = {
  range: '30d',
  current: CURRENT,
  prior: PRIOR,
};
const NO_PRIOR: DashboardRangeWindow = {
  range: 'all',
  current: CURRENT,
  prior: null,
};

const FEE: WalletFee = { ...PAYOUT_PARITY_FEE };

/** A row without the fields given as undefined: missing on every store. */
const defined = (row: Row): Row =>
  Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== undefined),
  );

/** Conversion `n`: a member's order, as a partner reports it. */
const conversion = (n: number, fields: Row = {}): Row =>
  defined({
    _id: idOf(1, n),
    offer_name: `Synthetic Brand ${n}`,
    user_id: memberId(n),
    ...fields,
  });

/** An order in this window that counts: approved, in THB. */
const counted = (n: number, fields: Row = {}): Row =>
  conversion(n, {
    datetime_conversion: T(15),
    conversion_status: 'approved',
    currency: 'THB',
    payout: 1,
    sale_amount: 10,
    ...fields,
  });

/** Withdrawal `n`. */
const withdraw = (n: number, fields: Row = {}): Row =>
  defined({ _id: idOf(2, n), user_id: memberId(n), ...fields });

const offer = (n: number, fields: Row = {}): Row =>
  defined({ _id: idOf(3, n), name: `Synthetic Offer ${n}`, ...fields });

/** One record per market case. */
const marketRows = (make: (n: number, fields: Row) => Row, fields: Row) => [
  make(1, { ...fields, market: 'TH' }),
  make(2, { ...fields, market: 'VN' }),
  make(3, { ...fields, market: 'SG' }),
  make(4, { ...fields, market: null }),
  make(5, { ...fields }),
];

/** The market sets every scoped read is asked for, and the rows kept. */
const MARKET_CASES: Array<[string, AdminCountrySet, number]> = [
  ['head office', 'all', 5],
  ['Thailand, with no market and a null one', ['TH'], 3],
  ['Vietnam alone', ['VN'], 1],
  ['Vietnam then Thailand (mixed)', ['VN', 'TH'], 4],
  ['Singapore and Vietnam (no home market)', ['SG', 'VN'], 2],
  ['no country', [], 0],
];

/** Every number to 6 decimals: a money sum may differ in its last bits. */
function money<T>(value: T): T {
  if (typeof value === 'number') {
    return (Math.round(value * 1e6) / 1e6) as T;
  }
  if (Array.isArray(value)) return value.map(money) as T;
  if (
    value !== null &&
    typeof value === 'object' &&
    !(value instanceof Date) &&
    !(value instanceof Types.ObjectId)
  ) {
    return Object.fromEntries(
      Object.entries(value as Row).map(([key, inner]) => [key, money(inner)]),
    ) as T;
  }
  return value;
}

/** A list with no promised order, sorted by its `_id` as text. */
const byId = <R extends { _id: unknown }>(rows: R[]): R[] =>
  [...rows].sort((a, b) =>
    JSON.stringify(a._id).localeCompare(JSON.stringify(b._id)),
  );

/** What the wallet's cut makes of an amount, in minor units. */
const minor = (amount: number) => Math.trunc(Number((amount * 100).toFixed(6)));

const totals = (count: number, totalPayout: number, sale: number) => ({
  _id: null,
  count,
  totalPayout,
  totalSaleAmount: sale,
});

/** The env the wallet's payout stages read at build time. */
const PAYOUT_ENV = [
  'CASHBACK_LOCK_ENABLED',
  'MAX_CAP_ENFORCE_FROM',
  'UPSIZE_MAX_CAP_ENFORCE_FROM',
] as const;

export function describeDashboardMoneyPortContract(
  label: string,
  makeHarness: () => DashboardMoneyContractHarness,
): void {
  describe(`DashboardMoneyPort contract (${label})`, () => {
    const harness = makeHarness();
    const port = () => harness.port();
    const insights = async (
      window: DashboardRangeWindow,
      set: AdminCountrySet = 'all',
    ): Promise<ConversionInsights> => {
      const rows = await port().conversionInsights(window, set);
      expect(rows).toHaveLength(1);
      return rows[0];
    };

    beforeEach(async () => {
      await harness.reset();
    });

    describe('walletFee', () => {
      it('answers null when no Fee Structure is stored', async () => {
        await expect(port().walletFee()).resolves.toBeNull();
      });

      it('answers the stored fee and Max cap, and no other field', async () => {
        await harness.store('feeRates', {
          _id: idOf(4, 1),
          id: 'synthetic-fee-1',
          country: 'TH',
          currency: 'THB',
          system: 30,
          max_cap: 1000,
          store: 5,
        });
        await expect(port().walletFee()).resolves.toEqual({
          system: 30,
          max_cap: 1000,
        });
      });

      it.each([
        [
          'text',
          { system: '30', max_cap: '1000' },
          { system: null, max_cap: null },
        ],
        ['missing', { system: 30 }, { system: 30, max_cap: null }],
        ['null', { system: null, max_cap: 50 }, { system: null, max_cap: 50 }],
      ])(
        'answers a value that is %s as null',
        async (_name, stored, expected) => {
          await harness.store('feeRates', { _id: idOf(4, 2), ...stored });
          await expect(port().walletFee()).resolves.toEqual(expected);
        },
      );
    });

    describe('conversionTotals', () => {
      it('counts every conversion in scope, and adds the money of THB-eligible ones, each cut', async () => {
        await harness.store(
          'conversions',
          conversion(1, {
            currency: 'THB',
            conversion_status: 'approved',
            payout: 10,
            sale_amount: 100,
          }),
          // Trimmed and cased before it is compared.
          conversion(2, {
            currency: ' thb ',
            conversion_status: '  PAID  ',
            payout: 20,
            sale_amount: 200,
          }),
          // Counted, but not THB or not eligible: no money.
          conversion(3, {
            currency: 'USD',
            conversion_status: 'approved',
            payout: 30,
            sale_amount: 300,
          }),
          conversion(4, {
            currency: 'THB',
            conversion_status: 'rejected',
            payout: 40,
            sale_amount: 400,
          }),
          conversion(5, { currency: 'THB', payout: 50, sale_amount: 500 }),
          conversion(6, {
            conversion_status: 'approved',
            payout: 60,
            sale_amount: 600,
          }),
          // Open money (#5456), money as text, and money that is no number.
          conversion(7, {
            currency: 'THB',
            conversion_status: 'yet to consume',
            payout: 1.5,
            sale_amount: 15,
          }),
          conversion(8, {
            currency: 'THB',
            conversion_status: 'pending',
            payout: '2.25',
            sale_amount: '22.5',
          }),
          conversion(9, {
            currency: 'THB',
            conversion_status: 'approved',
            payout: 'n/a',
            sale_amount: null,
          }),
          conversion(10, {
            currency: 'THB',
            conversion_status: 'approved',
            quest_synthetic_reward: false,
            payout: 0.5,
            sale_amount: 5,
          }),
          // Cut to 2 decimals before the sum.
          conversion(11, {
            currency: 'THB',
            conversion_status: 'approved',
            payout: 10.239,
            sale_amount: 100.999,
          }),
          // A quest's reward is not commercial.
          conversion(12, {
            currency: 'THB',
            conversion_status: 'approved',
            quest_synthetic_reward: true,
            payout: 1000,
            sale_amount: 10_000,
          }),
          conversion(13, {
            currency: 'THB',
            conversion_status: 'approved',
            offer_name: 'reward_conversion_quest',
            payout: 2000,
            sale_amount: 20_000,
          }),
        );
        const rows = await port().conversionTotals('all');
        expect(money(rows)).toEqual(
          money([totals(11, 10 + 20 + 1.5 + 2.25 + 0.5 + 10.23, 443.49)]),
        );
      });

      it.each(MARKET_CASES)(
        'reads the conversions of %s',
        async (_name, set, kept) => {
          await harness.store(
            'conversions',
            ...marketRows(counted, { datetime_conversion: T(1) }),
          );
          const rows = await port().conversionTotals(set);
          expect(rows).toEqual(kept ? [totals(kept, kept, 10 * kept)] : []);
        },
      );

      it('answers no row when no conversion is in scope', async () => {
        await expect(port().conversionTotals('all')).resolves.toEqual([]);
        await harness.store(
          'conversions',
          counted(1, { quest_synthetic_reward: true }),
          counted(2, { offer_name: 'reward_conversion_quest' }),
        );
        await expect(port().conversionTotals('all')).resolves.toEqual([]);
      });
    });

    describe('withdrawalsByStatus', () => {
      const NOW = T(15);
      const status = (n: number, fields: Row) =>
        withdraw(n, { currency: 'THB', ...fields });

      it('groups the THB withdrawals by status in lower case, with their money and ages', async () => {
        await harness.store(
          'withdraws',
          // A day or less before now: at the day kept.
          status(1, {
            status: 'pending',
            amount_total: 100,
            amount_net: 90,
            createdAt: T(15, -3_600_000),
          }),
          status(2, {
            status: 'Pending',
            amount_total: 50.555,
            amount_net: 50,
            createdAt: T(14),
          }),
          // One to two days before: at two days kept.
          status(3, {
            status: 'pending',
            amount_total: 10,
            amount_net: 10,
            createdAt: T(14, -1),
          }),
          status(4, {
            status: 'pending',
            amount_total: 20,
            amount_net: 19,
            createdAt: T(13),
          }),
          // More than two days before, or no date at all.
          status(5, {
            status: 'pending',
            amount_total: 30,
            amount_net: 30,
            createdAt: T(13, -1),
          }),
          status(6, {
            status: 'pending',
            amount_total: 40,
            amount_net: 40,
            createdAt: TEXT_DATE,
          }),
          // The fee: total less net, in minor units, never below 0.
          status(7, {
            status: 'approved',
            amount_total: 200,
            amount_net: 190,
            createdAt: T(12),
          }),
          status(8, {
            status: 'APPROVED',
            amount_total: 10.005,
            amount_net: 9.999,
            createdAt: T(11),
          }),
          status(9, {
            status: 'approved',
            amount_total: 5,
            amount_net: 6,
            createdAt: T(10),
          }),
          status(10, { amount_total: 7, amount_net: 7, createdAt: T(9) }),
          status(11, {
            status: 'rejected',
            amount_total: 8,
            amount_net: 8,
            createdAt: T(8),
          }),
          // Not in THB as stored: never read.
          withdraw(12, {
            currency: 'USD',
            status: 'pending',
            amount_total: 1000,
            amount_net: 1000,
            createdAt: T(15),
          }),
          withdraw(13, {
            currency: ' THB',
            status: 'pending',
            amount_total: 2000,
            amount_net: 2000,
            createdAt: T(15),
          }),
          withdraw(14, {
            currency: 'thb',
            status: 'pending',
            amount_total: 3000,
            amount_net: 3000,
            createdAt: T(15),
          }),
        );
        const rows = await port().withdrawalsByStatus(NOW, 'all');
        expect(money(byId(rows))).toEqual(
          money([
            {
              _id: 'approved',
              count: 3,
              totalAmount: 215,
              netAmount: 205.99,
              feeAmount: 10.01,
              oldestAt: T(10),
              newestAt: T(12),
              pendingUnder24h: 0,
              pending24To48h: 0,
              pendingOver48h: 0,
            },
            {
              _id: 'pending',
              count: 6,
              totalAmount: 250.55,
              netAmount: 239,
              feeAmount: 11.55,
              // Text sorts before any date.
              oldestAt: TEXT_DATE,
              newestAt: T(15, -3_600_000),
              pendingUnder24h: 2,
              pending24To48h: 2,
              pendingOver48h: 2,
            },
            {
              _id: 'rejected',
              count: 1,
              totalAmount: 8,
              netAmount: 8,
              feeAmount: 0,
              oldestAt: T(8),
              newestAt: T(8),
              pendingUnder24h: 0,
              pending24To48h: 0,
              pendingOver48h: 0,
            },
            {
              _id: 'unknown',
              count: 1,
              totalAmount: 7,
              netAmount: 7,
              feeAmount: 0,
              oldestAt: T(9),
              newestAt: T(9),
              pendingUnder24h: 0,
              pending24To48h: 0,
              pendingOver48h: 0,
            },
          ]),
        );
      });

      it('measures the ages from the now it is given', async () => {
        await harness.store(
          'withdraws',
          status(1, {
            status: 'pending',
            amount_total: 1,
            amount_net: 1,
            createdAt: T(14),
          }),
        );
        const [atNow] = await port().withdrawalsByStatus(T(15), 'all');
        const [later] = await port().withdrawalsByStatus(T(15, 1), 'all');
        expect([atNow.pendingUnder24h, atNow.pending24To48h]).toEqual([1, 0]);
        expect([later.pendingUnder24h, later.pending24To48h]).toEqual([0, 1]);
      });

      it('counts only the pending withdrawals in each age', async () => {
        const at = (n: number, kept: string, createdAt: Date) =>
          status(n, {
            status: kept,
            amount_total: 1,
            amount_net: 1,
            createdAt,
          });
        await harness.store(
          'withdraws',
          at(1, 'pending', T(15, -3_600_000)),
          // Pending in another case, in the 24-48h and over-48h windows: each
          // count reads the status in lower case (#6851 re-check L1).
          at(2, 'Pending', T(14, -3_600_000)),
          at(3, 'PENDING', T(13, -3_600_000)),
          // The same ages, not pending: in no age count.
          at(4, 'approved', T(15, -3_600_000)),
          at(5, 'approved', T(14, -3_600_000)),
          at(6, 'approved', T(13, -3_600_000)),
        );
        const rows = await port().withdrawalsByStatus(T(15), 'all');
        expect(
          byId(rows).map((row) => [
            row._id,
            row.pendingUnder24h,
            row.pending24To48h,
            row.pendingOver48h,
          ]),
        ).toEqual([
          ['approved', 0, 0, 0],
          ['pending', 1, 1, 1],
        ]);
      });

      it.each(MARKET_CASES)(
        'reads the withdrawals of %s',
        async (_name, set, kept) => {
          await harness.store(
            'withdraws',
            ...marketRows(withdraw, {
              currency: 'THB',
              status: 'approved',
              amount_total: 1,
              amount_net: 1,
              createdAt: T(10),
            }),
          );
          const rows = await port().withdrawalsByStatus(NOW, set);
          expect(rows.map((row) => [row._id, row.count])).toEqual(
            kept ? [['approved', kept]] : [],
          );
        },
      );
    });

    describe('awaitingPayoutDetails', () => {
      const request = (n: number, fields: Row) =>
        withdraw(n, { status: 'awaiting_payout_details', ...fields });
      const half = (n: number, parent: number, fields: Row) =>
        withdraw(n, { parent_withdraw_id: idOf(2, parent), ...fields });

      it('adds each request and its live unsent halves per currency key, the most requests first, then by key', async () => {
        await harness.store(
          'withdraws',
          request(21, { currency: 'THB', amount_total: 100, market: 'TH' }),
          // Its halves: unsent (a padded status is trimmed), whatever their
          // market; never a released, settled or voided one.
          half(31, 21, { status: 'pending', amount_total: 20 }),
          half(32, 21, {
            status: ' Awaiting_Payout_Details ',
            amount_total: 5,
          }),
          half(33, 21, { status: 'rejected', amount_total: 1000 }),
          half(34, 21, {
            status: 'pending',
            amount_total: 2000,
            mycashback_voided_at: T(14),
          }),
          half(35, 21, { status: 'approved', amount_total: 3000 }),
          half(36, 21, {
            status: 'pending',
            amount_total: 0.555,
            market: 'VN',
          }),
          request(22, { currency: 'thb ', amount_total: 10.239 }),
          request(23, {
            currency: 'THB',
            amount_total: 1,
            parent_withdraw_id: null,
          }),
          request(24, { currency: 'EUR', amount_total: 300 }),
          request(25, { currency: 'usd', amount_total: 50 }),
          // Not requests: a half, a padded status, a voided request, and a
          // request that is not waiting.
          half(41, 99, {
            status: 'awaiting_payout_details',
            currency: 'THB',
            amount_total: 7000,
          }),
          withdraw(42, {
            status: ' awaiting_payout_details',
            currency: 'THB',
            amount_total: 8000,
          }),
          request(43, {
            currency: 'THB',
            amount_total: 9000,
            mycashback_voided_at: T(14),
          }),
          withdraw(44, {
            status: 'pending',
            currency: 'THB',
            amount_total: 6000,
          }),
        );
        await expect(port().awaitingPayoutDetails('all')).resolves.toEqual([
          // 10000 + 2000 + 500 + 55, then 1023 and 100.
          { _id: 'THB', count: 3, minor: 13_678 },
          { _id: 'EUR', count: 1, minor: 30_000 },
          { _id: 'USD', count: 1, minor: 5_000 },
        ]);
      });

      it.each(MARKET_CASES)(
        'reads the requests of %s',
        async (_name, set, kept) => {
          await harness.store(
            'withdraws',
            ...marketRows(request, { currency: 'THB', amount_total: 1 }),
          );
          await expect(port().awaitingPayoutDetails(set)).resolves.toEqual(
            kept ? [{ _id: 'THB', count: kept, minor: 100 * kept }] : [],
          );
        },
      );
    });

    describe('currencyShare', () => {
      const saved: Partial<Record<(typeof PAYOUT_ENV)[number], string>> = {};
      beforeAll(() => {
        for (const key of PAYOUT_ENV) {
          saved[key] = process.env[key];
          delete process.env[key];
        }
      });
      afterAll(() => {
        for (const key of PAYOUT_ENV) {
          if (saved[key] === undefined) delete process.env[key];
          else process.env[key] = saved[key];
        }
      });

      const share = (
        period: 'current' | 'prior',
        currency: string,
        commission: number,
        memberCashback: number,
      ) => ({ _id: { period, currency }, commission, memberCashback });

      it('prices the eligible orders of both windows, both ends kept, one row per window and currency key', async () => {
        await harness.store(
          'conversions',
          counted(1, { payout: 100 }),
          counted(2, { datetime_conversion: T(10), payout: 10 }),
          counted(3, { datetime_conversion: T(20), payout: 20 }),
          counted(4, { conversion_status: '  PAID  ', payout: 6 }),
          counted(5, { conversion_status: 'yet to consume', payout: 4 }),
          counted(6, { currency: ' usd ', payout: 10 }),
          // Text that reads as a number: the wallet's stages price the number.
          counted(18, { currency: 'TXT', payout: '20' }),
          // Kept through `pending` alone.
          counted(19, {
            currency: 'PND',
            conversion_status: 'pending',
            payout: 3,
          }),
          counted(7, { datetime_conversion: T(5), payout: 50 }),
          counted(8, { datetime_conversion: T(1), payout: 30 }),
          counted(9, { datetime_conversion: T(8), payout: 40 }),
          // Between the windows, outside both, not eligible, or a quest's
          // reward: never priced.
          counted(10, { datetime_conversion: T(9), payout: 1000 }),
          counted(11, { datetime_conversion: T(8, 1), payout: 1000 }),
          counted(12, { datetime_conversion: T(10, -1), payout: 1000 }),
          counted(13, { datetime_conversion: T(1, -1), payout: 1000 }),
          counted(14, { datetime_conversion: T(20, 1), payout: 1000 }),
          counted(15, { conversion_status: 'rejected', payout: 1000 }),
          counted(16, { quest_synthetic_reward: true, payout: 1000 }),
          counted(17, { offer_name: 'reward_conversion_quest', payout: 1000 }),
        );
        const rows = await port().currencyShare(WINDOW, 'all', FEE);
        // 30% fee, under the global Max cap: the member gets 70%.
        expect(byId(rows)).toEqual(
          byId([
            share('current', 'THB', 14_000, 9_800),
            share('current', 'USD', 1_000, 700),
            share('current', 'TXT', 2_000, 1_400),
            share('current', 'PND', 300, 210),
            share('prior', 'THB', 12_000, 8_400),
          ]),
        );
      });

      it('reads only this window when there is no window before', async () => {
        await harness.store(
          'conversions',
          counted(1, { payout: 100 }),
          counted(2, { datetime_conversion: T(5), payout: 1000 }),
        );
        await expect(
          port().currencyShare(NO_PRIOR, 'all', FEE),
        ).resolves.toEqual([share('current', 'THB', 10_000, 7_000)]);
      });

      it("counts a member's cashback only for an order a wallet holds", async () => {
        const hex = hexOf(9, 1);
        const held = (n: number, fields: Row) =>
          counted(n, { currency: `H${n}`, payout: 10, ...fields });
        await harness.store(
          'conversions',
          held(1, {}),
          held(2, { user_id: undefined, aff_sub1: `user_id:${hex}` }),
          held(3, { aff_sub1: 'user_id:guest' }),
          held(4, { user_id: undefined, aff_sub1: 'user_id:guest' }),
          held(5, { user_id: undefined, aff_sub1: `user_id:${hex}\n` }),
          held(6, {
            user_id: undefined,
            aff_sub1: `user_id:${hex.toUpperCase()}`,
          }),
          held(7, { user_id: hex }),
          held(8, { user_id: undefined, aff_sub1: `xuser_id:${hex}` }),
          held(9, { payout: -10 }),
          // An aff_sub1 that is not text: in no wallet, and still priced.
          held(10, { user_id: undefined, aff_sub1: 12345 }),
        );
        const rows = await port().currencyShare(NO_PRIOR, 'all', FEE);
        expect(byId(rows)).toEqual(
          byId([
            share('current', 'H1', 1000, 700),
            share('current', 'H2', 1000, 700),
            share('current', 'H3', 1000, 700),
            share('current', 'H4', 1000, 0),
            share('current', 'H5', 1000, 0),
            share('current', 'H6', 1000, 0),
            share('current', 'H7', 1000, 0),
            share('current', 'H8', 1000, 0),
            share('current', 'H9', -1000, 0),
            share('current', 'H10', 1000, 0),
          ]),
        );
      });

      it("prices each order with the wallet's offer join, Max cap and fee", async () => {
        const window: DashboardRangeWindow = {
          range: 'custom',
          current: {
            from: new Date('2026-06-01T00:00:00.000Z'),
            to: new Date('2026-12-31T00:00:00.000Z'),
          },
          prior: null,
        };
        const cases = PAYOUT_PARITY_CASES.filter(
          ({ conversion: order }) =>
            order.datetime_conversion !== undefined &&
            order.quest_synthetic_reward !== true &&
            order.offer_name !== 'reward_conversion_quest',
        );
        expect(cases.length).toBeGreaterThan(8);
        const rows: Row[] = [];
        const offers: Row[] = [];
        cases.forEach(({ conversion: order }, n) => {
          const { offer: joined, ...fields } = order as Row & { offer?: Row };
          const source =
            fields.catalog_offer_source === 'manual' ? 'manual' : 'involve';
          rows.push(
            conversion(100 + n, {
              conversion_status: 'approved',
              currency: `P${n}`,
              source: 'involve',
              offer_id: 600 + n,
              ...fields,
            }),
          );
          if (joined) {
            offers.push(
              offer(100 + n, { source, offer_id: 600 + n, ...joined }),
            );
          }
        });
        await harness.store('conversions', ...rows);
        await harness.store('offers', ...offers);
        const answer = await port().currencyShare(window, 'all', FEE);
        expect(byId(answer)).toEqual(
          byId(
            cases.map(({ conversion: order, wallet }, n) =>
              share(
                'current',
                `P${n}`,
                minor(order.payout as number),
                wallet > 0 ? minor(wallet) : 0,
              ),
            ),
          ),
        );
      });

      it('joins one offer per order, on its own source and offer id', async () => {
        await harness.store(
          'conversions',
          // Two offers answer for 701: one stored with no source.
          counted(1, {
            currency: 'J1',
            source: 'involve',
            offer_id: 701,
            payout: 2000,
          }),
          // Only another partner holds 702: no join, so the global cap.
          counted(2, {
            currency: 'J2',
            source: 'involve',
            offer_id: 702,
            payout: 2000,
          }),
          // No offer at all: still priced.
          counted(3, { currency: 'J3', offer_id: 703, payout: 2000 }),
        );
        await harness.store(
          'offers',
          offer(1, { offer_id: 701, max_cap: 50 }),
          offer(2, { source: 'involve', offer_id: 701, max_cap: 50 }),
          offer(3, { source: 'optimise', offer_id: 702, max_cap: 5 }),
        );
        const rows = await port().currencyShare(NO_PRIOR, 'all', FEE);
        expect(byId(rows)).toEqual(
          byId([
            share('current', 'J1', 200_000, 5_000),
            share('current', 'J2', 200_000, 100_000),
            share('current', 'J3', 200_000, 100_000),
          ]),
        );
      });

      it('prices with the fee and Max cap it is given', async () => {
        await harness.store('conversions', counted(1, { payout: 100 }));
        const at = (fee: WalletFee) =>
          port().currencyShare(NO_PRIOR, 'all', fee);
        await expect(at({ system: 10, max_cap: 1000 })).resolves.toEqual([
          share('current', 'THB', 10_000, 9_000),
        ]);
        await expect(at({ system: 30, max_cap: 20 })).resolves.toEqual([
          share('current', 'THB', 10_000, 2_000),
        ]);
      });

      it.each(MARKET_CASES)(
        'prices the orders of %s',
        async (_name, set, kept) => {
          await harness.store(
            'conversions',
            ...marketRows(counted, { payout: 10 }),
          );
          await expect(
            port().currencyShare(NO_PRIOR, set, FEE),
          ).resolves.toEqual(
            kept ? [share('current', 'THB', 1000 * kept, 700 * kept)] : [],
          );
        },
      );
    });

    describe('conversionInsights', () => {
      it('answers the eleven facets, and nothing else', async () => {
        const facets = await insights(WINDOW);
        expect(Object.keys(facets).sort()).toEqual([
          'byStatus',
          'currencyBreakdown',
          'currentTotals',
          'dataQuality',
          'networkBreakdown',
          'networkCurrencies',
          'priorCurrencyBreakdown',
          'priorTotals',
          'timeSeries',
          'topOfferCurrencies',
          'topOffers',
        ]);
        expect(Object.values(facets).every((list) => list.length === 0)).toBe(
          true,
        );
      });

      it('reads each window, both ends kept, and nothing between or outside them', async () => {
        await harness.store(
          'conversions',
          counted(1, { datetime_conversion: T(10) }),
          counted(2, { datetime_conversion: T(20) }),
          counted(3, { datetime_conversion: T(15) }),
          counted(4, { datetime_conversion: T(1) }),
          counted(5, { datetime_conversion: T(8) }),
          // Between the windows, outside both, or no date.
          counted(6, { datetime_conversion: T(10, -1) }),
          counted(7, { datetime_conversion: T(8, 1) }),
          counted(8, { datetime_conversion: T(20, 1) }),
          counted(9, { datetime_conversion: T(1, -1) }),
          counted(10, { datetime_conversion: TEXT_DATE }),
          counted(11, { datetime_conversion: undefined }),
        );
        const facets = await insights(WINDOW);
        expect(facets.currentTotals).toEqual([totals(3, 3, 30)]);
        expect(facets.priorTotals).toEqual([totals(2, 2, 20)]);
        expect(facets.currencyBreakdown).toEqual([
          { _id: 'THB', conversions: 3, gmv: 30, payout: 3 },
        ]);
        expect(facets.priorCurrencyBreakdown).toEqual([
          { _id: 'THB', conversions: 2, gmv: 20, payout: 2 },
        ]);
        expect(facets.timeSeries).toEqual([
          { _id: '2026-11-10', count: 1, totalPayout: 1, totalSaleAmount: 10 },
          { _id: '2026-11-15', count: 1, totalPayout: 1, totalSaleAmount: 10 },
          { _id: '2026-11-20', count: 1, totalPayout: 1, totalSaleAmount: 10 },
        ]);
        expect(facets.dataQuality).toEqual([
          { _id: null, latestConversionAt: T(20), attributedCount: 3 },
        ]);
        expect(facets.byStatus).toEqual([{ _id: 'approved', count: 3 }]);
      });

      it('answers empty period-before lists when there is no window before', async () => {
        await harness.store(
          'conversions',
          counted(1),
          counted(2, { datetime_conversion: T(5) }),
        );
        const facets = await insights(NO_PRIOR);
        expect(facets.currentTotals).toEqual([totals(1, 1, 10)]);
        expect(facets.priorTotals).toEqual([]);
        expect(facets.priorCurrencyBreakdown).toEqual([]);
      });

      it.each(MARKET_CASES)(
        'reads the conversions of %s',
        async (_name, set, kept) => {
          await harness.store('conversions', ...marketRows(counted, {}));
          const facets = await insights(WINDOW, set);
          expect(facets.currentTotals).toEqual(
            kept ? [totals(kept, kept, 10 * kept)] : [],
          );
        },
      );

      it("leaves a quest's reward out of every facet", async () => {
        await harness.store(
          'conversions',
          counted(1, { quest_synthetic_reward: false }),
          counted(2, { quest_synthetic_reward: true }),
          counted(3, { offer_name: 'reward_conversion_quest' }),
          counted(4, {
            datetime_conversion: T(5),
            quest_synthetic_reward: true,
          }),
        );
        const facets = await insights(WINDOW);
        expect(facets.currentTotals).toEqual([totals(1, 1, 10)]);
        expect(facets.priorTotals).toEqual([]);
        expect(facets.byStatus).toEqual([{ _id: 'approved', count: 1 }]);
        expect(facets.topOffers.map((row) => row.conversions)).toEqual([1]);
      });

      it('groups statuses trimmed and in lower case, paid as approved, and none as unknown', async () => {
        await harness.store(
          'conversions',
          counted(1, { conversion_status: 'approved' }),
          counted(2, { conversion_status: '  PAID  ' }),
          counted(3, { conversion_status: 'paid' }),
          counted(4, { conversion_status: 'Pending' }),
          counted(5, { conversion_status: undefined }),
          counted(6, { conversion_status: null }),
          counted(7, { conversion_status: 'yet to consume' }),
          counted(8, { conversion_status: 'rejected' }),
        );
        const facets = await insights(WINDOW);
        expect(byId(facets.byStatus)).toEqual([
          { _id: 'approved', count: 3 },
          { _id: 'pending', count: 1 },
          { _id: 'rejected', count: 1 },
          { _id: 'unknown', count: 2 },
          { _id: 'yet to consume', count: 1 },
        ]);
      });

      it('adds each currency key the money of eligible conversions, the most conversions first, then by key, in both windows', async () => {
        const lines = (day: number, first: number) => [
          counted(first, {
            datetime_conversion: T(day),
            payout: 10,
            sale_amount: 100,
          }),
          counted(first + 1, {
            datetime_conversion: T(day),
            conversion_status: 'rejected',
            payout: 20,
            sale_amount: 200,
          }),
          counted(first + 2, {
            datetime_conversion: T(day),
            currency: ' thb ',
            conversion_status: 'yet to consume',
            payout: 5,
            sale_amount: 50,
          }),
          counted(first + 3, {
            datetime_conversion: T(day),
            currency: 'USD',
            payout: 7.5,
            sale_amount: 75,
          }),
          counted(first + 4, {
            datetime_conversion: T(day),
            currency: 'USD',
            conversion_status: 'pending',
            payout: 2.5,
            sale_amount: 25,
          }),
          counted(first + 5, {
            datetime_conversion: T(day),
            currency: 'EUR',
            payout: 1,
            sale_amount: 10,
          }),
          counted(first + 6, {
            datetime_conversion: T(day),
            currency: 'EUR',
            payout: 2,
            sale_amount: 20,
          }),
          counted(first + 7, {
            datetime_conversion: T(day),
            currency: 'jpy',
            payout: 3,
            sale_amount: 30,
          }),
          counted(first + 8, {
            datetime_conversion: T(day),
            currency: undefined,
            payout: 4,
            sale_amount: 40,
          }),
          // Kept through `paid` alone, trimmed and in lower case.
          counted(first + 9, {
            datetime_conversion: T(day),
            currency: 'GBP',
            conversion_status: '  PAID  ',
            payout: 6,
            sale_amount: 60,
          }),
        ];
        await harness.store('conversions', ...lines(15, 1), ...lines(5, 21));
        const expected = [
          { _id: 'THB', conversions: 3, gmv: 150, payout: 15 },
          { _id: 'EUR', conversions: 2, gmv: 30, payout: 3 },
          { _id: 'USD', conversions: 2, gmv: 100, payout: 10 },
          { _id: '', conversions: 1, gmv: 40, payout: 4 },
          { _id: 'GBP', conversions: 1, gmv: 60, payout: 6 },
          { _id: 'JPY', conversions: 1, gmv: 30, payout: 3 },
        ];
        const facets = await insights(WINDOW);
        expect(money(facets.currencyBreakdown)).toEqual(expected);
        expect(money(facets.priorCurrencyBreakdown)).toEqual(expected);
        // The totals keep THB-eligible money only.
        expect(facets.currentTotals).toEqual([totals(10, 15, 150)]);
      });

      it('adds the money of each eligible status in every money facet, and keeps USD out of the THB money', async () => {
        const order = (n: number, day: number, fields: Row) =>
          counted(n, {
            datetime_conversion: T(day),
            source: 'involve',
            offer_id: 61,
            ...fields,
          });
        // One order per eligible status, each kept through it alone, then
        // two counted with no THB money: one not eligible, one in USD.
        const orders = (day: number, first: number) => [
          order(first, day, { payout: 1, sale_amount: 10 }),
          order(first + 1, day, {
            conversion_status: 'pending',
            payout: 2,
            sale_amount: 20,
          }),
          order(first + 2, day, {
            conversion_status: 'paid',
            payout: 4,
            sale_amount: 40,
          }),
          order(first + 3, day, {
            conversion_status: 'yet to consume',
            payout: 8,
            sale_amount: 80,
          }),
          order(first + 4, day, {
            conversion_status: 'rejected',
            payout: 16,
            sale_amount: 160,
          }),
          order(first + 5, day, {
            currency: 'USD',
            payout: 32,
            sale_amount: 320,
          }),
        ];
        await harness.store('conversions', ...orders(15, 1), ...orders(5, 11));
        const facets = await insights(WINDOW);
        // THB-eligible money: 1 + 2 + 4 + 8, and 10 + 20 + 40 + 80.
        expect(facets.currentTotals).toEqual([totals(6, 15, 150)]);
        expect(facets.priorTotals).toEqual([totals(6, 15, 150)]);
        expect(facets.timeSeries).toEqual([
          {
            _id: '2026-11-15',
            count: 6,
            totalPayout: 15,
            totalSaleAmount: 150,
          },
        ]);
        expect(
          facets.topOffers.map((row) => [row.conversions, row.gmv, row.payout]),
        ).toEqual([[6, 150, 15]]);
        expect(
          facets.networkBreakdown.map((row) => [
            row._id,
            row.conversions,
            row.gmv,
            row.payout,
          ]),
        ).toEqual([['involve', 6, 150, 15]]);
        // Eligible money in its own currency.
        const thb = { conversions: 5, gmv: 150, payout: 15 };
        const usd = { conversions: 1, gmv: 320, payout: 32 };
        const lines = [
          { _id: 'THB', ...thb },
          { _id: 'USD', ...usd },
        ];
        expect(facets.currencyBreakdown).toEqual(lines);
        expect(facets.priorCurrencyBreakdown).toEqual(lines);
        const brand = {
          networkId: 'involve',
          providerAccount: 'default',
          offerId: 61,
        };
        expect(byId(facets.topOfferCurrencies)).toEqual(
          byId([
            { _id: { ...brand, currency: 'THB' }, ...thb },
            { _id: { ...brand, currency: 'USD' }, ...usd },
          ]),
        );
        expect(byId(facets.networkCurrencies)).toEqual(
          byId([
            { _id: { networkId: 'involve', currency: 'THB' }, ...thb },
            { _id: { networkId: 'involve', currency: 'USD' }, ...usd },
          ]),
        );
      });

      it('gives each Top brands identity and each partner its money per currency key', async () => {
        await harness.store(
          'conversions',
          counted(1, {
            source: 'Optimise',
            provider_account: 'acct-1',
            network_account: 'net-x',
            offer_id: 11,
          }),
          counted(2, {
            source: 'optimise',
            provider_account: 'acct-1',
            offer_id: 11,
            currency: 'usd',
            payout: 2,
            sale_amount: 20,
          }),
          counted(3, {
            network_account: 'net-2',
            offer_id: 12,
            payout: 3,
            sale_amount: 30,
          }),
          counted(4, {
            source: 'involve',
            offer_id: 12,
            conversion_status: 'rejected',
            payout: 4,
            sale_amount: 40,
          }),
        );
        const facets = await insights(WINDOW);
        const line = (gmv: number, payout: number, conversions = 1) => ({
          conversions,
          gmv,
          payout,
        });
        expect(byId(facets.topOfferCurrencies)).toEqual(
          byId([
            {
              _id: {
                networkId: 'optimise',
                providerAccount: 'acct-1',
                offerId: 11,
                currency: 'THB',
              },
              ...line(10, 1),
            },
            {
              _id: {
                networkId: 'optimise',
                providerAccount: 'acct-1',
                offerId: 11,
                currency: 'USD',
              },
              ...line(20, 2),
            },
            {
              _id: {
                networkId: 'involve',
                providerAccount: 'net-2',
                offerId: 12,
                currency: 'THB',
              },
              ...line(30, 3),
            },
            {
              _id: {
                networkId: 'involve',
                providerAccount: 'default',
                offerId: 12,
                currency: 'THB',
              },
              ...line(0, 0),
            },
          ]),
        );
        expect(byId(facets.networkCurrencies)).toEqual(
          byId([
            { _id: { networkId: 'optimise', currency: 'THB' }, ...line(10, 1) },
            { _id: { networkId: 'optimise', currency: 'USD' }, ...line(20, 2) },
            {
              _id: { networkId: 'involve', currency: 'THB' },
              ...line(30, 3, 2),
            },
          ]),
        );
      });

      it('counts the conversions whose member id is a store id, and finds the latest in the window', async () => {
        await harness.store(
          'conversions',
          counted(1, { datetime_conversion: T(11) }),
          counted(2, { datetime_conversion: T(19) }),
          counted(3, { datetime_conversion: T(12), user_id: hexOf(9, 3) }),
          counted(4, { datetime_conversion: T(13), user_id: undefined }),
          counted(5, { datetime_conversion: T(25) }),
        );
        const facets = await insights(WINDOW);
        expect(facets.dataQuality).toEqual([
          { _id: null, latestConversionAt: T(19), attributedCount: 2 },
        ]);
      });

      it('lists at most eight Top brands, the most conversions first, then by partner, account and offer id', async () => {
        const brand = (first: number, count: number, fields: Row): Row[] =>
          Array.from({ length: count }, (_, n) =>
            counted(first + n, { ...fields }),
          );
        await harness.store(
          'conversions',
          ...brand(1, 4, { source: 'involve', offer_id: 31 }),
          ...brand(11, 2, { source: 'involve', offer_id: 32 }),
          ...brand(21, 2, { source: 'involve', offer_id: 30 }),
          ...brand(31, 2, {
            source: 'involve',
            provider_account: 'acct-a',
            offer_id: 33,
          }),
          ...brand(41, 2, { source: 'optimise', offer_id: 29 }),
          ...brand(51, 1, { source: 'involve', offer_id: 41 }),
          ...brand(52, 1, { source: 'involve', offer_id: 43 }),
          ...brand(53, 1, { source: 'involve', offer_id: 42 }),
          ...brand(54, 1, { source: 'involve', offer_id: 45 }),
          ...brand(55, 1, { source: 'involve', offer_id: 44 }),
        );
        const facets = await insights(WINDOW);
        expect(
          facets.topOffers.map((row) => [
            row._id.networkId,
            row._id.providerAccount,
            row._id.offerId,
            row.conversions,
          ]),
        ).toEqual([
          ['involve', 'default', 31, 4],
          ['involve', 'acct-a', 33, 2],
          ['involve', 'default', 30, 2],
          ['involve', 'default', 32, 2],
          ['optimise', 'default', 29, 2],
          ['involve', 'default', 41, 1],
          ['involve', 'default', 42, 1],
          ['involve', 'default', 43, 1],
        ]);
      });

      it('names a Top brands row by its latest conversion, adds its THB-eligible money and shows the offer it joins', async () => {
        await harness.store(
          'conversions',
          // Two at the latest time: the larger id is the latest.
          counted(1, {
            source: 'involve',
            offer_id: 31,
            datetime_conversion: T(19),
            offer_name: 'Brand 31, first at the latest time',
            merchant_id: 3101,
          }),
          counted(2, {
            source: 'involve',
            offer_id: 31,
            datetime_conversion: T(19),
            offer_name: 'Brand 31, latest',
            merchant_id: 3102,
            catalog_offer_id: 931,
            catalog_offer_source: 'manual',
          }),
          counted(3, {
            source: 'involve',
            offer_id: 31,
            datetime_conversion: T(11),
            currency: 'USD',
            offer_name: 'Brand 31, older',
          }),
          counted(4, {
            source: 'involve',
            offer_id: 31,
            datetime_conversion: T(12),
            conversion_status: 'rejected',
          }),
          // Joined by its own identity; two offers answer, one is kept.
          counted(5, {
            source: 'involve',
            offer_id: 30,
            offer_name: 'Brand 30',
          }),
          // Only another partner holds 32: nothing to show.
          counted(6, {
            source: 'involve',
            offer_id: 32,
            offer_name: 'Brand 32',
          }),
          // Only an offer stored with no source holds 34: it is involve's.
          counted(7, {
            source: 'involve',
            offer_id: 34,
            offer_name: 'Brand 34',
          }),
        );
        const logo = {
          logo_desktop: 'https://example.invalid/d.png',
          logo_mobile: 'https://example.invalid/m.png',
          logo_circle: 'https://example.invalid/c.png',
          logo: 'https://example.invalid/l.png',
          banner: 'https://example.invalid/b.png',
          banner_mobile: 'https://example.invalid/bm.png',
        };
        await harness.store(
          'offers',
          offer(1, { source: 'manual', offer_id: 931, max_cap: 5, ...logo }),
          offer(2, {
            source: 'involve',
            offer_id: 31,
            logo: 'https://example.invalid/row-identity.png',
          }),
          offer(3, { offer_id: 30, logo: 'https://example.invalid/30.png' }),
          offer(4, {
            source: 'involve',
            offer_id: 30,
            logo: 'https://example.invalid/30.png',
          }),
          offer(5, { source: 'optimise', offer_id: 32, logo: 'x' }),
          offer(6, { offer_id: 34, logo: 'https://example.invalid/34.png' }),
        );
        const facets = await insights(WINDOW);
        expect(facets.topOffers).toEqual([
          {
            _id: {
              networkId: 'involve',
              providerAccount: 'default',
              offerId: 31,
            },
            latest: {
              offerName: 'Brand 31, latest',
              merchantId: 3102,
              catalogOfferId: 931,
              catalogOfferSource: 'manual',
            },
            conversions: 4,
            gmv: 20,
            payout: 2,
            offer: [logo],
          },
          {
            _id: {
              networkId: 'involve',
              providerAccount: 'default',
              offerId: 30,
            },
            latest: { offerName: 'Brand 30' },
            conversions: 1,
            gmv: 10,
            payout: 1,
            offer: [{ logo: 'https://example.invalid/30.png' }],
          },
          {
            _id: {
              networkId: 'involve',
              providerAccount: 'default',
              offerId: 32,
            },
            latest: { offerName: 'Brand 32' },
            conversions: 1,
            gmv: 10,
            payout: 1,
            offer: [],
          },
          {
            _id: {
              networkId: 'involve',
              providerAccount: 'default',
              offerId: 34,
            },
            latest: { offerName: 'Brand 34' },
            conversions: 1,
            gmv: 10,
            payout: 1,
            offer: [{ logo: 'https://example.invalid/34.png' }],
          },
        ]);
      });

      it('lists each partner with its offers and accounts, the most conversions first, then by partner on a tie', async () => {
        await harness.store(
          'conversions',
          counted(1, { offer_id: 51 }),
          counted(2, { offer_id: 51 }),
          counted(3, {
            offer_id: 52,
            provider_account: 'acct-z',
            currency: 'USD',
          }),
          counted(4, { source: 'AccessTrade', offer_id: 54 }),
          counted(5, { source: 'accesstrade', offer_id: 55 }),
          counted(6, { source: 'optimise', offer_id: 53 }),
          counted(7, { source: 'admitad', offer_id: 56 }),
        );
        const facets = await insights(WINDOW);
        const sorted = facets.networkBreakdown.map((row) => ({
          ...row,
          offerIds: [...row.offerIds].sort((a, b) =>
            JSON.stringify(a).localeCompare(JSON.stringify(b)),
          ),
        }));
        expect(sorted).toEqual([
          {
            _id: 'involve',
            offerIds: [
              { offerId: 51, providerAccount: 'default' },
              { offerId: 52, providerAccount: 'acct-z' },
            ],
            conversions: 3,
            gmv: 20,
            payout: 2,
          },
          {
            _id: 'accesstrade',
            offerIds: [
              { offerId: 54, providerAccount: 'default' },
              { offerId: 55, providerAccount: 'default' },
            ],
            conversions: 2,
            gmv: 20,
            payout: 2,
          },
          {
            _id: 'admitad',
            offerIds: [{ offerId: 56, providerAccount: 'default' }],
            conversions: 1,
            gmv: 10,
            payout: 1,
          },
          {
            _id: 'optimise',
            offerIds: [{ offerId: 53, providerAccount: 'default' }],
            conversions: 1,
            gmv: 10,
            payout: 1,
          },
        ]);
      });

      it('counts each Bangkok day of this window, the earliest first', async () => {
        await harness.store(
          'conversions',
          counted(1, {
            datetime_conversion: new Date('2026-11-12T17:00:00.000Z'),
          }),
          counted(2, {
            datetime_conversion: new Date('2026-11-12T16:59:59.999Z'),
            currency: 'USD',
          }),
          counted(3, {
            datetime_conversion: new Date('2026-11-12T16:59:59.999Z'),
          }),
          counted(4, { datetime_conversion: T(11) }),
        );
        const facets = await insights(WINDOW);
        expect(facets.timeSeries).toEqual([
          { _id: '2026-11-11', count: 1, totalPayout: 1, totalSaleAmount: 10 },
          { _id: '2026-11-12', count: 2, totalPayout: 1, totalSaleAmount: 10 },
          { _id: '2026-11-13', count: 1, totalPayout: 1, totalSaleAmount: 10 },
        ]);
      });
    });

    describe('a store that is down', () => {
      const broken = () => harness.brokenPort();
      it.each([
        ['walletFee', (p: DashboardMoneyPort) => p.walletFee()],
        [
          'conversionTotals',
          (p: DashboardMoneyPort) => p.conversionTotals('all'),
        ],
        [
          'conversionInsights',
          (p: DashboardMoneyPort) => p.conversionInsights(WINDOW, ['TH']),
        ],
        [
          'withdrawalsByStatus',
          (p: DashboardMoneyPort) => p.withdrawalsByStatus(T(15), 'all'),
        ],
        [
          'awaitingPayoutDetails',
          (p: DashboardMoneyPort) => p.awaitingPayoutDetails('all'),
        ],
        [
          'currencyShare',
          (p: DashboardMoneyPort) => p.currencyShare(WINDOW, 'all', FEE),
        ],
      ])('%s rejects, never answers nothing', async (_name, read) => {
        await expect(read(broken())).rejects.toBeDefined();
      });
    });
  });
}
