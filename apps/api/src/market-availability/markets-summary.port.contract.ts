import type { AdminCountrySet } from 'src/admin/scope/admin-geo-scope';
import { expectExactPortRow } from 'src/test-support/mongo-port-contract';

import type { MarketCount, MarketsSummaryPort } from './markets-summary.port';

/**
 * The contract every `MarketsSummaryPort` adapter keeps (#6396 Part 9). The
 * MongoDB adapter runs it now; a later adapter runs the same suite, so the
 * two cannot drift. Data is synthetic.
 */
export interface MarketsSummaryContractHarness {
  /** A port over the stores the suite empties before each test. */
  port(): MarketsSummaryPort;
  /** Empties both stores. */
  reset(): Promise<void>;
  /** Writes one member account exactly as given, outside the port. */
  storeUser(row: Record<string, unknown>): Promise<void>;
  /** Writes one withdrawal exactly as given, outside the port. */
  storeWithdraw(row: Record<string, unknown>): Promise<void>;
  /** A parent withdrawal id, as the store keeps one. */
  parentId(): unknown;
  /** A port whose database fails every read. */
  brokenPort(): MarketsSummaryPort;
}

const SINCE = new Date('2026-11-08T05:00:00.000Z');
const UNTIL = new Date('2026-11-15T05:00:00.000Z');
const INSIDE = new Date('2026-11-12T05:00:00.000Z');
const before = (at: Date) => new Date(at.getTime() - 1);
const after = (at: Date) => new Date(at.getTime() + 1);

/**
 * The groups, each checked for its keys, in one order to compare: by the
 * JSON text of the market, code unit by code unit, so a null group comes
 * after every string.
 */
function sorted(groups: MarketCount[]): MarketCount[] {
  for (const group of groups) expectExactPortRow(group, ['market', 'count']);
  const key = (group: MarketCount) => JSON.stringify(group.market ?? null);
  return [...groups].sort((left, right) =>
    key(left) < key(right) ? -1 : key(left) > key(right) ? 1 : 0,
  );
}

const group = (market: string | null, count: number): MarketCount => ({
  market,
  count,
});

export function describeMarketsSummaryPortContract(
  name: string,
  harness: () => MarketsSummaryContractHarness,
): void {
  describe(`MarketsSummaryPort contract: ${name}`, () => {
    let h: MarketsSummaryContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    describe('countMembersByMarket', () => {
      it('answers no group when no account is stored', async () => {
        await expect(h.port().countMembersByMarket('all')).resolves.toEqual([]);
      });

      it('counts the accounts that can sign in: disabled true is left out; false, missing and null count', async () => {
        await h.storeUser({ market: 'TH', disabled: false });
        await h.storeUser({ market: 'TH' });
        await h.storeUser({ market: 'TH', disabled: null });
        await h.storeUser({ market: 'TH', disabled: true });
        await h.storeUser({ market: 'VN', disabled: true });
        await h.storeUser({ market: 'VN', disabled: false });
        expect(sorted(await h.port().countMembersByMarket('all'))).toEqual([
          group('TH', 3),
          group('VN', 1),
        ]);
      });

      it('groups a missing and a null market together under null, and folds no case or padding', async () => {
        await h.storeUser({ market: null, disabled: false });
        await h.storeUser({ disabled: false });
        await h.storeUser({ market: 'th', disabled: false });
        await h.storeUser({ market: ' TH', disabled: false });
        await h.storeUser({ market: '', disabled: false });
        await h.storeUser({ market: 'TH', disabled: false });
        expect(sorted(await h.port().countMembersByMarket('all'))).toEqual([
          group(' TH', 1),
          group('', 1),
          group('TH', 1),
          group('th', 1),
          group(null, 2),
        ]);
      });

      it('keeps to a country set: the home market takes the accounts with no market, another country does not', async () => {
        await h.storeUser({ market: 'TH', disabled: false });
        await h.storeUser({ market: null, disabled: false });
        await h.storeUser({ disabled: false });
        await h.storeUser({ market: 'VN', disabled: false });
        await h.storeUser({ market: 'LA', disabled: false });
        await h.storeUser({ market: 'JP', disabled: false });
        await h.storeUser({ market: 'th', disabled: false });
        expect(sorted(await h.port().countMembersByMarket(['TH']))).toEqual([
          group('TH', 1),
          group(null, 2),
        ]);
        expect(
          sorted(await h.port().countMembersByMarket(['VN', 'LA'])),
        ).toEqual([group('LA', 1), group('VN', 1)]);
      });

      it('counts nothing for an empty country set, not every market', async () => {
        await h.storeUser({ market: 'TH', disabled: false });
        await h.storeUser({ disabled: false });
        await expect(
          h.port().countMembersByMarket([] as AdminCountrySet),
        ).resolves.toEqual([]);
      });
    });

    describe('countSignupsByMarket', () => {
      it('counts the accounts made from since to until, both edges included, switched-off ones too', async () => {
        await h.storeUser({ market: 'TH', createdAt: before(SINCE) });
        await h.storeUser({ market: 'TH', createdAt: SINCE });
        await h.storeUser({ market: 'TH', createdAt: INSIDE, disabled: true });
        await h.storeUser({ market: 'TH', createdAt: UNTIL });
        await h.storeUser({ market: 'TH', createdAt: after(UNTIL) });
        await h.storeUser({ market: 'TH' });
        await h.storeUser({ market: 'VN', createdAt: INSIDE });
        await h.storeUser({ createdAt: INSIDE });
        expect(
          sorted(await h.port().countSignupsByMarket(SINCE, UNTIL, 'all')),
        ).toEqual([group('TH', 3), group('VN', 1), group(null, 1)]);
      });

      it('keeps to a country set', async () => {
        await h.storeUser({ market: 'TH', createdAt: INSIDE });
        await h.storeUser({ market: null, createdAt: INSIDE });
        await h.storeUser({ market: 'VN', createdAt: INSIDE });
        expect(
          sorted(await h.port().countSignupsByMarket(SINCE, UNTIL, ['TH'])),
        ).toEqual([group('TH', 1), group(null, 1)]);
        expect(
          sorted(await h.port().countSignupsByMarket(SINCE, UNTIL, ['VN'])),
        ).toEqual([group('VN', 1)]);
        await expect(
          h.port().countSignupsByMarket(SINCE, UNTIL, [] as AdminCountrySet),
        ).resolves.toEqual([]);
      });
    });

    describe('countWithdrawalsInReviewByMarket', () => {
      it('counts pending parent withdrawals only: a companion row and every other status are left out', async () => {
        await h.storeWithdraw({ market: 'TH', status: 'pending' });
        await h.storeWithdraw({
          market: 'TH',
          status: 'pending',
          parent_withdraw_id: null,
        });
        await h.storeWithdraw({
          market: 'TH',
          status: 'pending',
          parent_withdraw_id: h.parentId(),
        });
        for (const status of [
          'awaiting_payout_details',
          'approved',
          'paid',
          'rejected',
        ]) {
          await h.storeWithdraw({ market: 'TH', status });
        }
        await h.storeWithdraw({ market: 'TH' });
        await h.storeWithdraw({ status: 'pending' });
        await h.storeWithdraw({ market: 'VN', status: 'pending' });
        expect(
          sorted(await h.port().countWithdrawalsInReviewByMarket('all')),
        ).toEqual([group('TH', 2), group('VN', 1), group(null, 1)]);
      });

      it("keeps to a country set, by the withdrawal's own market", async () => {
        await h.storeWithdraw({ market: 'TH', status: 'pending' });
        await h.storeWithdraw({ market: null, status: 'pending' });
        await h.storeWithdraw({ market: 'VN', status: 'pending' });
        await h.storeWithdraw({ market: 'LA', status: 'pending' });
        expect(
          sorted(await h.port().countWithdrawalsInReviewByMarket(['TH'])),
        ).toEqual([group('TH', 1), group(null, 1)]);
        expect(
          sorted(await h.port().countWithdrawalsInReviewByMarket(['VN'])),
        ).toEqual([group('VN', 1)]);
        await expect(
          h.port().countWithdrawalsInReviewByMarket([] as AdminCountrySet),
        ).resolves.toEqual([]);
      });
    });

    describe('a store that is down', () => {
      it('throws on every count, never an empty answer', async () => {
        const port = h.brokenPort();
        await expect(port.countMembersByMarket('all')).rejects.toThrow();
        await expect(
          port.countSignupsByMarket(SINCE, UNTIL, 'all'),
        ).rejects.toThrow();
        await expect(
          port.countWithdrawalsInReviewByMarket(['TH']),
        ).rejects.toThrow();
      });
    });
  });
}
