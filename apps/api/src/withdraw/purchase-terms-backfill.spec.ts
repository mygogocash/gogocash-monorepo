import {
  addPurchaseTermsBackfillReport,
  emptyPurchaseTermsBackfillReport,
  planPurchaseTermsBackfill,
  summarizePurchaseTermsMemberChanges,
} from './purchase-terms-backfill';
import { PURCHASE_TERMS_SNAPSHOT_FIELDS } from './purchase-terms-snapshot';
import { DEFAULT_MAX_CAP_ENFORCE_FROM } from './withdraw-conversion-cap';

const NOW = new Date('2026-10-21T00:00:00.000Z');
const AFTER_DISCLOSURE = new Date('2026-09-01T00:00:00.000Z');

const context = {
  fee: { system: 30, max_cap: 1000 },
  offerMaxCaps: new Map([['involve\u000042', { max_cap: 50 }]]),
  cutoff: DEFAULT_MAX_CAP_ENFORCE_FROM,
  now: NOW,
};

const row = (extra: Record<string, unknown>) => ({
  _id: 'r',
  offer_id: 42,
  source: 'involve',
  currency: 'THB',
  conversion_status: 'approved',
  datetime_conversion: AFTER_DISCLOSURE,
  createdAt: AFTER_DISCLOSURE,
  ...extra,
});

describe('planPurchaseTermsBackfill (#3106 dry run)', () => {
  it('counts the purchases and the money the cut would move, per currency', () => {
    const { report } = planPurchaseTermsBackfill(
      [
        // 50.935 x 0.7 = 35.6545 → 35.65: lowered by 0.0045.
        row({ _id: 'a', payout: 50.935 }),
        // 100 x 0.7 = 70: already whole satang, unchanged.
        row({ _id: 'b', payout: 100 }),
        // Pending, 10.001 x 0.7 = 7.0007 → 7.00: lowered, not in Available.
        row({ _id: 'c', payout: 10.001, conversion_status: 'pending' }),
        // Capped at 50: unchanged.
        row({ _id: 'd', payout: 1000 }),
        row({ _id: 'e', payout: 1, currency: 'USD', offer_id: 42 }),
      ],
      context,
    );
    expect(report.scanned).toBe(5);
    expect(report.would_stamp).toBe(5);
    expect(report.by_currency.THB).toMatchObject({
      orders: 4,
      orders_changed: 2,
      approved_orders_changed: 1,
    });
    expect(report.by_currency.THB.change).toBeCloseTo(-0.0045 - 0.0007, 6);
    expect(report.by_currency.THB.approved_change).toBeCloseTo(-0.0045, 6);
    expect(report.by_currency.THB.change).toBeLessThanOrEqual(0);
    expect(report.by_currency.USD.orders_changed).toBe(0);
  });

  it('plans terms-only writes, and skips what a stamp would skip', () => {
    const { report, writes } = planPurchaseTermsBackfill(
      [
        row({ _id: 'a', payout: 10 }),
        row({ _id: 'b', payout: 10, terms_fee_percent: 25 }),
        row({ _id: 'c', payout: 10, offer_id: 77 }),
        row({ _id: 'd', payout: 10, quest_synthetic_reward: true }),
      ],
      context,
    );
    expect(report.skipped).toEqual({
      already_stamped: 1,
      offer_missing: 1,
      fee_exempt: 1,
    });
    expect(writes).toEqual([
      {
        _id: 'a',
        snapshot: {
          terms_fee_percent: 30,
          terms_max_cap: 50,
          terms_snapshot_at: NOW,
        },
      },
    ]);
    for (const field of Object.keys(writes[0].snapshot)) {
      expect(PURCHASE_TERMS_SNAPSHOT_FIELDS).toContain(field);
    }
  });

  it('adds batch reports into one total', () => {
    const total = emptyPurchaseTermsBackfillReport();
    for (const payout of [50.935, 50.935]) {
      // Each batch holds one stamped order and one skipped order.
      addPurchaseTermsBackfillReport(
        total,
        planPurchaseTermsBackfill(
          [
            row({ _id: 'a', payout }),
            row({ _id: 'b', payout: 10, offer_id: 77 }),
          ],
          context,
        ).report,
      );
    }
    expect(total.scanned).toBe(4);
    expect(total.would_stamp).toBe(2);
    expect(total.skipped).toEqual({ offer_missing: 2 });
    expect(total.by_currency.THB.orders_changed).toBe(2);
    expect(total.by_currency.THB.change).toBeCloseTo(-0.009, 6);
  });

  it('counts legacy paid orders, which Available pays, with the approved ones', () => {
    const { report } = planPurchaseTermsBackfill(
      [
        // Each 50.935 x 0.7 = 35.6545 → 35.65: lowered by 0.0045.
        row({ _id: 'a', payout: 50.935, conversion_status: 'paid' }),
        row({ _id: 'b', payout: 50.935, conversion_status: ' Approved ' }),
        row({ _id: 'c', payout: 50.935, conversion_status: 'pending' }),
      ],
      context,
    );
    expect({
      orders_changed: report.by_currency.THB.orders_changed,
      approved_orders_changed: report.by_currency.THB.approved_orders_changed,
      approved_change: report.by_currency.THB.approved_change,
    }).toEqual({
      orders_changed: 3,
      approved_orders_changed: 2,
      approved_change: -0.009,
    });
  });

  it('does not count float noise as a change', () => {
    // 9.1 x 0.7 reads 6.369999999999999 in binary; the cut gives 6.37, the
    // same amount, so this order does not change.
    const { report } = planPurchaseTermsBackfill(
      [row({ payout: 9.1 })],
      context,
    );
    expect({
      would_stamp: report.would_stamp,
      orders_changed: report.by_currency.THB.orders_changed,
      change: report.by_currency.THB.change,
      after_total: report.by_currency.THB.after_total,
    }).toEqual({
      would_stamp: 1,
      orders_changed: 0,
      change: 0,
      after_total: 6.37,
    });
  });

  it('lists every order it would change or skip, and only those', () => {
    const { list } = planPurchaseTermsBackfill(
      [
        row({ _id: 'a', payout: 50.935 }),
        // Unchanged (70.00, and 6.37 read as 6.369999999999999): counted,
        // not listed.
        row({ _id: 'b', payout: 100 }),
        row({ _id: 'b2', payout: 9.1 }),
        row({ _id: 'c', payout: 10, offer_id: 77 }),
        row({
          _id: 'd',
          payout: 10,
          quest_synthetic_reward: true,
          conversion_status: 'PAID',
          createdAt: undefined,
        }),
        // A blank status is listed as 'unknown'.
        row({ _id: 'e', payout: 10, offer_id: 77, conversion_status: '' }),
      ],
      context,
    );
    expect(list).toEqual([
      {
        kind: 'change',
        _id: 'a',
        status: 'approved',
        currency: 'THB',
        stored_at: '2026-09-01T00:00:00.000Z',
        reason: null,
        current_micro: 35654500,
        after_minor: 3565,
        change_micro: -4500,
      },
      {
        kind: 'skip',
        _id: 'c',
        status: 'approved',
        currency: 'THB',
        stored_at: '2026-09-01T00:00:00.000Z',
        reason: 'offer_missing',
        current_micro: null,
        after_minor: null,
        change_micro: null,
      },
      {
        kind: 'skip',
        _id: 'd',
        status: 'approved',
        currency: 'THB',
        stored_at: null,
        reason: 'fee_exempt',
        current_micro: null,
        after_minor: null,
        change_micro: null,
      },
      {
        kind: 'skip',
        _id: 'e',
        status: 'unknown',
        currency: 'THB',
        stored_at: '2026-09-01T00:00:00.000Z',
        reason: 'offer_missing',
        current_micro: null,
        after_minor: null,
        change_micro: null,
      },
    ]);
  });

  it('gives totals that are the exact sums of the order lines', () => {
    const rows = Array.from({ length: 60 }, (_, i) =>
      row({ _id: `p${i}`, payout: 1.111 + i * 0.37 }),
    );
    const { report, list } = planPurchaseTermsBackfill(rows, context);
    expect(Array.isArray(list)).toBe(true);
    const totals = report.by_currency.THB;
    const listedChangeMicro = list.reduce(
      (sum, line) => sum + (line.change_micro ?? 0),
      0,
    );
    expect({
      orders_changed: totals.orders_changed,
      change_micro: Math.round(totals.change * 1_000_000),
      after_minus_current_micro: Math.round(
        (totals.after_total - totals.current_total) * 1_000_000,
      ),
    }).toEqual({
      orders_changed: list.length,
      change_micro: listedChangeMicro,
      after_minus_current_micro: listedChangeMicro,
    });
    // The stamped total is whole satang: a sum of cut lines, never cut again.
    expect(
      Math.abs(totals.after_total * 100 - Math.round(totals.after_total * 100)),
    ).toBeLessThan(1e-6);
    expect(totals.change).toBeLessThan(0);
  });

  it('names the largest change on one order, which stays below one satang', () => {
    const { report } = planPurchaseTermsBackfill(
      [
        // 35.6545 → 35.65: -0.0045.
        row({ _id: 'a', payout: 50.935 }),
        // 10.009 x 0.7 = 7.0063 → 7.00: -0.0063.
        row({ _id: 'b', payout: 10.009 }),
        // A negative line is cut toward zero: -7.0035 → -7.00, +0.0035.
        row({ _id: 'c', payout: -10.005 }),
      ],
      context,
    );
    expect({
      largest_order_change: report.by_currency.THB.largest_order_change,
      change: report.by_currency.THB.change,
    }).toEqual({ largest_order_change: -0.0063, change: -0.0073 });
    expect(Math.abs(report.by_currency.THB.largest_order_change)).toBeLessThan(
      0.01,
    );
  });

  it('keeps the sign of the largest change when a negative line moves most', () => {
    const { report } = planPurchaseTermsBackfill(
      [
        // -10.009 x 0.7 = -7.0063 → -7.00: +0.0063.
        row({ _id: 'a', payout: -10.009 }),
        // 35.6545 → 35.65: -0.0045.
        row({ _id: 'b', payout: 50.935 }),
      ],
      context,
    );
    expect(report.by_currency.THB.largest_order_change).toBe(0.0063);
  });

  it('counts the orders it would stamp that were stored on or after 21 Oct 2026 (Bangkok)', () => {
    const { report } = planPurchaseTermsBackfill(
      [
        row({
          _id: 'a',
          payout: 10,
          createdAt: new Date('2026-10-20T16:59:59.999Z'),
        }),
        row({
          _id: 'b',
          payout: 10,
          createdAt: new Date('2026-10-20T17:00:00.000Z'),
        }),
        row({ _id: 'c', payout: 10, createdAt: '2026-10-27T03:00:00.000Z' }),
        row({ _id: 'd', payout: 10, createdAt: undefined }),
        // Skipped orders are not counted.
        row({
          _id: 'e',
          payout: 10,
          offer_id: 77,
          createdAt: new Date('2026-10-25T00:00:00.000Z'),
        }),
      ],
      context,
    );
    expect({
      would_stamp: report.would_stamp,
      stored_from: report.would_stamp_stored_from_2026_10_21,
    }).toEqual({ would_stamp: 4, stored_from: 2 });
  });

  it('adds the largest change and the 21 Oct count across batches', () => {
    const total = emptyPurchaseTermsBackfillReport();
    // The bigger change comes first, so the later batch must not replace it.
    addPurchaseTermsBackfillReport(
      total,
      planPurchaseTermsBackfill(
        [
          row({
            _id: 'a',
            payout: 10.009,
            createdAt: new Date('2026-10-27T03:00:00.000Z'),
          }),
        ],
        context,
      ).report,
    );
    addPurchaseTermsBackfillReport(
      total,
      planPurchaseTermsBackfill([row({ _id: 'b', payout: 50.935 })], context)
        .report,
    );
    expect({
      largest_order_change: total.by_currency.THB.largest_order_change,
      change: total.by_currency.THB.change,
      stored_from: total.would_stamp_stored_from_2026_10_21,
    }).toEqual({
      largest_order_change: -0.0063,
      change: -0.0108,
      stored_from: 1,
    });
  });

  it('adds every money total exactly across batches', () => {
    const total = emptyPurchaseTermsBackfillReport();
    addPurchaseTermsBackfillReport(
      total,
      planPurchaseTermsBackfill([row({ _id: 'a', payout: 1.111 })], context)
        .report,
    );
    addPurchaseTermsBackfillReport(
      total,
      planPurchaseTermsBackfill([row({ _id: 'b', payout: 10.009 })], context)
        .report,
    );
    // 0.7777 → 0.77 (-0.0077) and 7.0063 → 7.00 (-0.0063), added per total.
    expect(total.by_currency.THB).toEqual({
      orders: 2,
      orders_changed: 2,
      current_total: 7.784,
      after_total: 7.77,
      change: -0.014,
      largest_order_change: -0.0077,
      approved_orders_changed: 2,
      approved_change: -0.014,
    });
  });

  it('keeps the first of two equally large changes as the largest', () => {
    const { report } = planPurchaseTermsBackfill(
      [
        // 3.5035 → 3.50: -0.0035.
        row({ _id: 'a', payout: 5.005 }),
        // -3.5035 → -3.50: +0.0035, equally large.
        row({ _id: 'b', payout: -5.005 }),
      ],
      context,
    );
    expect(report.by_currency.THB.largest_order_change).toBe(-0.0035);
  });

  it('adds up the Available changes of each member across batches, and gives counts only', () => {
    const memberA = 'aaaaaaaaaaaaaaaaaaaaaaaa';
    const memberB = 'bbbbbbbbbbbbbbbbbbbbbbbb';
    const memberChanges = new Map<string, number>();
    planPurchaseTermsBackfill(
      [
        // Member A: two approved orders, -0.0045 each.
        row({ _id: 'a1', payout: 50.935, user_id: memberA }),
        row({ _id: 'a2', payout: 50.935, user_id: memberA }),
        // Member C: pending only, so nothing in Available moves.
        row({
          _id: 'c1',
          payout: 50.935,
          user_id: 'cccccccccccccccccccccccc',
          conversion_status: 'pending',
        }),
        // Member B, legacy paid, named only in aff_sub1 (upper case): -0.0063.
        row({
          _id: 'b1',
          payout: 10.009,
          aff_sub1: `user_id:${memberB.toUpperCase()}`,
          conversion_status: 'paid',
        }),
        // Member D: +0.0035 and -0.0035 cancel out, so D is not counted.
        row({
          _id: 'd1',
          payout: -10.005,
          user_id: 'dddddddddddddddddddddddd',
        }),
        row({ _id: 'd2', payout: 5.005, user_id: 'dddddddddddddddddddddddd' }),
        // No member on the row: not counted.
        row({ _id: 'n1', payout: 50.935 }),
      ],
      context,
      memberChanges,
    );
    planPurchaseTermsBackfill(
      [
        // Member A again, with its id padded by spaces: still member A.
        row({ _id: 'a3', payout: 50.935, user_id: ` ${memberA} ` }),
        row({ _id: 'b2', payout: 10.009, user_id: memberB }),
        row({ _id: 'b3', payout: 10.009, user_id: memberB }),
      ],
      context,
      memberChanges,
    );
    // A: -0.0135; B: -0.0189 (aff_sub1 and user_id are the same member).
    expect(summarizePurchaseTermsMemberChanges(memberChanges)).toEqual({
      THB: { members_changed: 2, largest_member_change: -0.0189 },
    });
  });
});
