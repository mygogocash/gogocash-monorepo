import { Types } from 'mongoose';

import { expectExactPortRow } from 'src/test-support/mongo-port-contract';

import type {
  MemberConversionTotal,
  MemberSummaryPort,
  MemberWithdrawalTotal,
} from './member-summary.port';

/**
 * The contract every `MemberSummaryPort` adapter keeps (#6402 Part 6). The
 * in-memory models run it in CI (`member-summary.port.contract.fake.spec.ts`);
 * a real replica set runs it with `npm run test:mongo`
 * (`member-summary.port.contract.mongo.spec.ts`), which also pins the
 * collection names. Data is synthetic.
 *
 * Every filter clause has a decoy that differs from a counted row in that
 * clause alone: the member (another member's row by id and by text), the
 * status (each refused value on its own row), and the parent. Each branch of
 * the member `$in` and of the parent `$or` has a row that only it reaches,
 * except the parent's "missing" branch, which no row reaches alone (a null
 * test also matches a missing field). Each read pins the exact keys of its
 * rows, and rejects on a store that is down.
 */
type Row = Record<string, unknown>;
export type MemberSummaryStoreKind = 'conversions' | 'withdraws';

export interface MemberSummaryContractHarness {
  /** A port over the stores the suite empties before each test. */
  port(): MemberSummaryPort;
  /** Empties every store. */
  reset(): Promise<void>;
  /** Writes rows exactly as given, outside the port. */
  store(kind: MemberSummaryStoreKind, ...rows: Row[]): Promise<void>;
  /** A port whose every read fails, as a database that is down. */
  brokenPort(): MemberSummaryPort;
}

const MEMBER = 1;
const CONVERSION = 2;
const WITHDRAWAL = 3;

/** A fixed 24-hex id: `640206`, the kind, then the row number. */
const hexOf = (kind: number, n: number): string =>
  `640206${kind.toString(16).padStart(2, '0')}${n.toString(16).padStart(16, '0')}`;
const idOf = (kind: number, n: number) => new Types.ObjectId(hexOf(kind, n));
/** Member 1's id holds letters, so its capitals differ from it. */
const MEMBER_HEX = hexOf(MEMBER, 0xabc1);
const MEMBER_ID = new Types.ObjectId(MEMBER_HEX);
const OTHER_HEX = hexOf(MEMBER, 0xabc2);
const OTHER_ID = new Types.ObjectId(OTHER_HEX);
const SEED_TIME = new Date('2026-11-01T03:00:00.000Z');

/** An approved THB conversion of member 1 (by id), counted unless `over` says not. */
const conversion = (n: number, over: Row = {}): Row => ({
  _id: idOf(CONVERSION, n),
  conversion_id: 640206000 + n,
  user_id: MEMBER_ID,
  conversion_status: 'approved',
  currency: 'THB',
  locked_cashback: n,
  datetime_conversion: SEED_TIME,
  // Never asked for.
  payout_amount: 99,
  ...over,
});

/** A pending THB parent withdrawal of member 1 (by id), counted unless `over` says not. */
const withdrawal = (n: number, over: Row = {}): Row => ({
  _id: idOf(WITHDRAWAL, n),
  user_id: MEMBER_ID,
  status: 'paid',
  currency: 'THB',
  amount_total: 100 * n + 3,
  amount_net: 100 * n,
  parent_withdraw_id: null,
  createdAt: SEED_TIME,
  // Never asked for.
  account_number: 'synthetic-account',
  ...over,
});

/** A stored row without its `undefined` fields: "no such field" stores none. */
const clean = (row: Row): Row =>
  Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== undefined),
  );

/** Groups in currency order, for a comparison that does not lean on order. */
const byCurrency = <T extends { _id: unknown }>(rows: T[]): T[] =>
  [...rows].sort((a, b) => String(a._id).localeCompare(String(b._id)));

const cashback = (
  currency: unknown,
  count: number,
  total: number,
): MemberConversionTotal => ({ _id: currency, count, cashback_total: total });
const withdrawn = (
  currency: unknown,
  count: number,
  total: number,
): MemberWithdrawalTotal => ({ _id: currency, count, withdrawn_total: total });

export function describeMemberSummaryPortContract(
  name: string,
  harness: () => MemberSummaryContractHarness,
): void {
  describe(`MemberSummaryPort contract: ${name}`, () => {
    let h: MemberSummaryContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    const store = (kind: MemberSummaryStoreKind, ...rows: Row[]) =>
      h.store(kind, ...rows.map(clean));
    const conversionsOf = async (memberHex = MEMBER_HEX) =>
      byCurrency(await h.port().conversionTotals(memberHex));
    const withdrawalsOf = async (memberHex = MEMBER_HEX) =>
      byCurrency(await h.port().withdrawalTotals(memberHex));

    describe('conversionTotals', () => {
      it("counts the member's conversions per currency and adds their cashback", async () => {
        await store(
          'conversions',
          conversion(1, { locked_cashback: 10 }),
          conversion(2, { locked_cashback: 2.5 }),
          conversion(3, { currency: 'USD', locked_cashback: 4 }),
        );
        await expect(conversionsOf()).resolves.toStrictEqual([
          cashback('THB', 2, 12.5),
          cashback('USD', 1, 4),
        ]);
      });

      it("does not count another member's conversions, by id or by text", async () => {
        await store(
          'conversions',
          conversion(1, { locked_cashback: 1 }),
          conversion(2, { user_id: OTHER_ID, locked_cashback: 20 }),
          conversion(3, { user_id: OTHER_HEX, locked_cashback: 300 }),
        );
        await expect(conversionsOf()).resolves.toStrictEqual([
          cashback('THB', 1, 1),
        ]);
      });

      it('counts a conversion that names the member by its id alone', async () => {
        await store('conversions', conversion(4, { locked_cashback: 4 }));
        await expect(conversionsOf()).resolves.toStrictEqual([
          cashback('THB', 1, 4),
        ]);
      });

      it("counts a conversion that names the member by its id's text alone", async () => {
        await store(
          'conversions',
          conversion(5, { user_id: MEMBER_HEX, locked_cashback: 5 }),
        );
        await expect(conversionsOf()).resolves.toStrictEqual([
          cashback('THB', 1, 5),
        ]);
      });

      it('compares the text id as given: in capitals it misses a lower-case text id and keeps the ObjectId one', async () => {
        await store(
          'conversions',
          conversion(6, { locked_cashback: 6 }),
          conversion(7, { user_id: MEMBER_HEX, locked_cashback: 70 }),
          conversion(8, {
            user_id: MEMBER_HEX.toUpperCase(),
            locked_cashback: 800,
          }),
        );
        await expect(
          conversionsOf(MEMBER_HEX.toUpperCase()),
        ).resolves.toStrictEqual([cashback('THB', 2, 806)]);
        await expect(conversionsOf()).resolves.toStrictEqual([
          cashback('THB', 2, 76),
        ]);
      });

      it('does not count a rejected conversion', async () => {
        await store(
          'conversions',
          conversion(9, { locked_cashback: 9 }),
          conversion(10, {
            conversion_status: 'rejected',
            locked_cashback: 100,
          }),
        );
        await expect(conversionsOf()).resolves.toStrictEqual([
          cashback('THB', 1, 9),
        ]);
      });

      it('counts a conversion with no status, and one of any other status', async () => {
        await store(
          'conversions',
          conversion(11, { conversion_status: undefined, locked_cashback: 1 }),
          conversion(12, { conversion_status: 'pending', locked_cashback: 2 }),
          conversion(13, { conversion_status: null, locked_cashback: 4 }),
        );
        await expect(conversionsOf()).resolves.toStrictEqual([
          cashback('THB', 3, 7),
        ]);
      });

      it('files a conversion with no currency, or a null one, under THB', async () => {
        await store(
          'conversions',
          conversion(14, { currency: undefined, locked_cashback: 1 }),
          conversion(15, { currency: null, locked_cashback: 2 }),
          conversion(16, { currency: 'THB', locked_cashback: 4 }),
          conversion(17, { currency: 'SGD', locked_cashback: 8 }),
        );
        await expect(conversionsOf()).resolves.toStrictEqual([
          cashback('SGD', 1, 8),
          cashback('THB', 3, 7),
        ]);
      });

      it('adds nothing for a missing, null or text cashback, and still counts the row', async () => {
        await store(
          'conversions',
          conversion(18, { locked_cashback: undefined }),
          conversion(19, { locked_cashback: null }),
          conversion(20, { locked_cashback: '12' }),
          conversion(21, { locked_cashback: 5 }),
        );
        await expect(conversionsOf()).resolves.toStrictEqual([
          cashback('THB', 4, 5),
        ]);
      });

      it('answers no group for a member with no conversion', async () => {
        await store('conversions', conversion(22, { user_id: OTHER_ID }));
        await expect(conversionsOf()).resolves.toStrictEqual([]);
      });

      it('answers rows with exactly the currency, the count and the total', async () => {
        await store('conversions', conversion(23, { locked_cashback: 3 }));
        const [row] = await h.port().conversionTotals(MEMBER_HEX);
        expectExactPortRow(row, ['_id', 'count', 'cashback_total']);
      });

      it('rejects on a store that is down, never answers no group', async () => {
        await expect(
          h.brokenPort().conversionTotals(MEMBER_HEX),
        ).rejects.toBeInstanceOf(Error);
      });
    });

    describe('withdrawalTotals', () => {
      it("counts the member's withdrawals per currency and adds their net amounts", async () => {
        await store(
          'withdraws',
          withdrawal(1),
          withdrawal(2),
          withdrawal(3, { currency: 'USD', amount_net: 10.5 }),
        );
        await expect(withdrawalsOf()).resolves.toStrictEqual([
          withdrawn('THB', 2, 300),
          withdrawn('USD', 1, 10.5),
        ]);
      });

      it("does not count another member's withdrawals, by id or by text", async () => {
        await store(
          'withdraws',
          withdrawal(4),
          withdrawal(5, { user_id: OTHER_ID }),
          withdrawal(6, { user_id: OTHER_HEX }),
        );
        await expect(withdrawalsOf()).resolves.toStrictEqual([
          withdrawn('THB', 1, 400),
        ]);
      });

      it('counts a withdrawal that names the member by its id alone', async () => {
        await store('withdraws', withdrawal(7));
        await expect(withdrawalsOf()).resolves.toStrictEqual([
          withdrawn('THB', 1, 700),
        ]);
      });

      it("counts a withdrawal that names the member by its id's text alone", async () => {
        await store('withdraws', withdrawal(8, { user_id: MEMBER_HEX }));
        await expect(withdrawalsOf()).resolves.toStrictEqual([
          withdrawn('THB', 1, 800),
        ]);
      });

      it('compares the text id as given: in capitals it misses a lower-case text id and keeps the ObjectId one', async () => {
        await store(
          'withdraws',
          withdrawal(9),
          withdrawal(10, { user_id: MEMBER_HEX }),
          withdrawal(11, { user_id: MEMBER_HEX.toUpperCase() }),
        );
        await expect(
          withdrawalsOf(MEMBER_HEX.toUpperCase()),
        ).resolves.toStrictEqual([withdrawn('THB', 2, 2000)]);
        await expect(withdrawalsOf()).resolves.toStrictEqual([
          withdrawn('THB', 2, 1900),
        ]);
      });

      it('does not count a rejected withdrawal', async () => {
        await store(
          'withdraws',
          withdrawal(12),
          withdrawal(13, { status: 'rejected' }),
        );
        await expect(withdrawalsOf()).resolves.toStrictEqual([
          withdrawn('THB', 1, 1200),
        ]);
      });

      it('does not count a returned withdrawal', async () => {
        await store(
          'withdraws',
          withdrawal(14),
          withdrawal(15, { status: 'returned' }),
        );
        await expect(withdrawalsOf()).resolves.toStrictEqual([
          withdrawn('THB', 1, 1400),
        ]);
      });

      it('counts a withdrawal with no status, and one of any other status', async () => {
        await store(
          'withdraws',
          withdrawal(16, { status: undefined }),
          withdrawal(17, { status: 'pending' }),
          withdrawal(18, { status: 'approved' }),
        );
        await expect(withdrawalsOf()).resolves.toStrictEqual([
          withdrawn('THB', 3, 5100),
        ]);
      });

      it('does not count a companion, a withdrawal with a parent', async () => {
        await store(
          'withdraws',
          withdrawal(19),
          withdrawal(20, { parent_withdraw_id: idOf(WITHDRAWAL, 19) }),
        );
        await expect(withdrawalsOf()).resolves.toStrictEqual([
          withdrawn('THB', 1, 1900),
        ]);
      });

      it('counts a withdrawal whose parent is stored as null', async () => {
        await store('withdraws', withdrawal(21, { parent_withdraw_id: null }));
        await expect(withdrawalsOf()).resolves.toStrictEqual([
          withdrawn('THB', 1, 2100),
        ]);
      });

      it('counts a withdrawal with no parent field', async () => {
        await store(
          'withdraws',
          withdrawal(22, { parent_withdraw_id: undefined }),
        );
        await expect(withdrawalsOf()).resolves.toStrictEqual([
          withdrawn('THB', 1, 2200),
        ]);
      });

      it('files a withdrawal with no currency, or a null one, under THB', async () => {
        await store(
          'withdraws',
          withdrawal(23, { currency: undefined }),
          withdrawal(24, { currency: null }),
          withdrawal(25, { currency: 'VND', amount_net: 9 }),
        );
        await expect(withdrawalsOf()).resolves.toStrictEqual([
          withdrawn('THB', 2, 4700),
          withdrawn('VND', 1, 9),
        ]);
      });

      it('adds nothing for a missing, null or text net amount, and still counts the row', async () => {
        await store(
          'withdraws',
          withdrawal(26, { amount_net: undefined }),
          withdrawal(27, { amount_net: null }),
          withdrawal(28, { amount_net: '12' }),
          withdrawal(29, { amount_net: 5 }),
        );
        await expect(withdrawalsOf()).resolves.toStrictEqual([
          withdrawn('THB', 4, 5),
        ]);
      });

      it('answers no group for a member with no withdrawal', async () => {
        await store('withdraws', withdrawal(30, { user_id: OTHER_ID }));
        await expect(withdrawalsOf()).resolves.toStrictEqual([]);
      });

      it('answers rows with exactly the currency, the count and the total', async () => {
        await store('withdraws', withdrawal(31));
        const [row] = await h.port().withdrawalTotals(MEMBER_HEX);
        expectExactPortRow(row, ['_id', 'count', 'withdrawn_total']);
      });

      it('rejects on a store that is down, never answers no group', async () => {
        await expect(
          h.brokenPort().withdrawalTotals(MEMBER_HEX),
        ).rejects.toBeInstanceOf(Error);
      });
    });
  });
}
