import {
  adminV2SummaryBlock,
  noSummaryPart,
  thbSummaryTotal,
} from './admin-v2-summary';

/** #4361 (BE-02): the one summary block every list summary answers. */
describe('admin v2 summary block (#4361)', () => {
  const asOf = new Date('2026-10-30T05:00:00.000Z');

  it('answers { summary } with exactly the four keys and asOf in ISO 8601', () => {
    const block = adminV2SummaryBlock(
      { counts: { all: 3 }, totals: noSummaryPart(), items: noSummaryPart() },
      asOf,
    );
    expect(block).toEqual({
      summary: {
        counts: { all: 3 },
        totals: {},
        items: {},
        asOf: '2026-10-30T05:00:00.000Z',
      },
    });
    expect(Object.keys(block)).toEqual(['summary']);
    expect(Object.keys(block.summary).sort()).toEqual([
      'asOf',
      'counts',
      'items',
      'totals',
    ]);
  });

  it('never sends a key outside the four, whatever the caller passes', () => {
    const parts = {
      counts: {},
      totals: {},
      items: {},
      rows: [{ email: 'member@gogocash.co' }],
    };
    const block = adminV2SummaryBlock(parts, asOf);
    expect(Object.keys(block.summary).sort()).toEqual([
      'asOf',
      'counts',
      'items',
      'totals',
    ]);
    expect(JSON.stringify(block)).not.toContain('member@gogocash.co');
  });

  it('sends an unused part as a new {} each time, never a shared object', () => {
    const first = noSummaryPart();
    const second = noSummaryPart();
    expect(first).toEqual({});
    expect(second).toEqual({});
    expect(first).not.toBe(second);
  });

  it.each([
    [97.87000000000012, 97.87],
    [24.958, 24.95],
    [6.37, 6.37],
    [0.1 + 0.2, 0.3],
    [-1.239, -1.23],
    [Number.NaN, 0],
    [Number.POSITIVE_INFINITY, 0],
  ])('cuts a THB total of %p to %p, never rounding', (amount, cut) => {
    expect(thbSummaryTotal(amount)).toEqual({ amount: cut, currency: 'THB' });
  });
});
