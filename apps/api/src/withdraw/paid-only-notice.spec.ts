import { withPaidOnlyNotice } from './paid-only-notice';

/**
 * #3107 (founder decision, 29 Oct 2026, option A): POST /withdraw/check
 * carries the paid-only cut-over so the app can announce it, from the moment
 * PAID_ONLY_WITHDRAW_FROM is set until 45 days after the cut-over.
 */
const CUT_OVER = '2026-11-13T00:00:00+07:00';
const CUT_OVER_ISO = '2026-11-12T17:00:00.000Z';
const CUT_OVER_MS = Date.parse(CUT_OVER_ISO);
const DAY_MS = 24 * 60 * 60 * 1000;
const NOTICE_ENDS_MS = CUT_OVER_MS + 45 * DAY_MS;
const BEFORE = new Date('2026-10-30T03:00:00.000Z');
const SET = { PAID_ONLY_WITHDRAW_FROM: CUT_OVER };

function answer() {
  return {
    netAmountTHB: 120.5,
    totalPayoutTHB: 120.5,
    data: [{ conversion_id: 'c1', conversion_status: 'approved' }],
  };
}

describe('withPaidOnlyNotice (#3107 paid-only notice)', () => {
  it('withPaidOnlyNotice > given PAID_ONLY_WITHDRAW_FROM unset > then it returns the same answer, with no notice key', () => {
    const base = answer();
    const result = withPaidOnlyNotice(base, BEFORE, {});
    expect(result).toBe(base);
    expect(result).not.toHaveProperty('paidOnlyWithdrawFrom');
  });

  it('withPaidOnlyNotice > given PAID_ONLY_WITHDRAW_FROM blank > then no notice key', () => {
    expect(
      withPaidOnlyNotice(answer(), BEFORE, { PAID_ONLY_WITHDRAW_FROM: '   ' }),
    ).not.toHaveProperty('paidOnlyWithdrawFrom');
  });

  it('withPaidOnlyNotice > given an invalid PAID_ONLY_WITHDRAW_FROM (a bare date) > then no notice key, as the switch stays off', () => {
    const warn = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);
    try {
      expect(
        withPaidOnlyNotice(answer(), BEFORE, {
          PAID_ONLY_WITHDRAW_FROM: '2026-11-13',
        }),
      ).not.toHaveProperty('paidOnlyWithdrawFrom');
    } finally {
      warn.mockRestore();
    }
  });

  it('withPaidOnlyNotice > given the cut-over still ahead > then it adds the cut-over as a UTC ISO instant and keeps every other key', () => {
    const base = answer();
    const result = withPaidOnlyNotice(base, BEFORE, SET);
    expect(result).toEqual({ ...answer(), paidOnlyWithdrawFrom: CUT_OVER_ISO });
    expect(base).not.toHaveProperty('paidOnlyWithdrawFrom');
  });

  it('withPaidOnlyNotice > given now exactly at the cut-over > then the notice is still sent', () => {
    expect(
      withPaidOnlyNotice(answer(), new Date(CUT_OVER_MS), SET),
    ).toHaveProperty('paidOnlyWithdrawFrom', CUT_OVER_ISO);
  });

  it('withPaidOnlyNotice > given 1 ms before 45 days after the cut-over > then the notice is still sent', () => {
    expect(
      withPaidOnlyNotice(answer(), new Date(NOTICE_ENDS_MS - 1), SET),
    ).toHaveProperty('paidOnlyWithdrawFrom', CUT_OVER_ISO);
  });

  it('withPaidOnlyNotice > given exactly 45 days after the cut-over > then the notice has ended: same answer, no key', () => {
    const base = answer();
    const result = withPaidOnlyNotice(base, new Date(NOTICE_ENDS_MS), SET);
    expect(result).toBe(base);
    expect(result).not.toHaveProperty('paidOnlyWithdrawFrom');
  });
});
