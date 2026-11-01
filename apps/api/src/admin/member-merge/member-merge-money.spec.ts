import { cutMoney2, cutMoneyToMinor, sumMoneyLines } from '@gogocash/contracts';

/**
 * #4336 slice B1, L2 of the #5165 review: the contract's money note on the
 * merge (`packages/contracts/src/admin-v2-member-merge.ts`). The page's
 * "After the merge" line and the write's `moved.walletBalance` are the sum of
 * the two balances each cut to 2 decimals; the kept wallet then reads the raw
 * total cut once. Balances are signed (a member can owe a partner take-back),
 * and each cut drops less than 0.01 toward zero, so the two figures can part
 * by 0.01 in either direction. These pin the note with the shared helpers.
 */

/** The sheet's figure and the wallet's own figure for two raw balances, in satang. */
function figures(kept: number, closed: number) {
  const sheet = cutMoneyToMinor(
    sumMoneyLines([cutMoney2(kept), cutMoney2(closed)]),
  );
  const wallet = cutMoneyToMinor(kept + closed);
  return { sheet, wallet, drift: wallet - sheet };
}

/** Raw balances with 3 decimals, as stored lines add up to, from -60 to 60. */
function balances(): number[] {
  const out: number[] = [];
  for (let thousandths = -60_000; thousandths <= 60_000; thousandths += 1_237) {
    out.push(thousandths / 1000);
  }
  return [...out, 0, 0.009, -0.009, 1375.509, 10.239, -10.239, 1375.501];
}

describe('merge wallet figures (#4336 slice B1, review L2 on #5165)', () => {
  it("the mock's story: 1,375.509 + 10.239 shows 1,385.73 and the wallet reads 1,385.74", () => {
    expect(figures(1375.509, 10.239)).toEqual({
      sheet: 138573,
      wallet: 138574,
      drift: 1,
    });
  });

  it('the review example: 1,375.501 + -10.239 shows 1,365.27 and the wallet reads 1,365.26 (0.01 less)', () => {
    expect(figures(1375.501, -10.239)).toEqual({
      sheet: 136527,
      wallet: 136526,
      drift: -1,
    });
  });

  it('a total below 0 is owed: -5.00 on the sheet, and 0.00 in the member wallet', () => {
    expect(figures(5.001, -10.009).sheet).toBe(-500);
    // The member's own wallet shows the clamped figure, never below 0.
    expect(Math.max(0, cutMoney2(5.001 + -10.009))).toBe(0);
  });

  it('both balances 0 or more: the wallet reads the sum or 0.01 more, never less', () => {
    const values = balances().filter((value) => value >= 0);
    for (const kept of values) {
      for (const closed of values) {
        const { drift } = figures(kept, closed);
        expect({ kept, closed, ok: drift === 0 || drift === 1 }).toEqual({
          kept,
          closed,
          ok: true,
        });
      }
    }
  });

  it('both balances below 0: the wallet reads the sum or 0.01 less, never more', () => {
    const values = balances().filter((value) => value < 0);
    for (const kept of values) {
      for (const closed of values) {
        const { drift } = figures(kept, closed);
        expect({ kept, closed, ok: drift === 0 || drift === -1 }).toEqual({
          kept,
          closed,
          ok: true,
        });
      }
    }
  });

  it('one balance below 0: at most 0.01 either way, and both directions happen', () => {
    const drifts = new Set<number>();
    for (const kept of balances()) {
      for (const closed of balances()) {
        if (kept >= 0 === closed >= 0) continue;
        const { drift } = figures(kept, closed);
        expect(Math.abs(drift)).toBeLessThanOrEqual(1);
        drifts.add(drift);
      }
    }
    expect([...drifts].sort()).toEqual([-1, 0, 1]);
  });
});
