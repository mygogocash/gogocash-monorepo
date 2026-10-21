import {
  addPurchaseTermsBackfillReport,
  emptyPurchaseTermsBackfillReport,
  planPurchaseTermsBackfill,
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
      addPurchaseTermsBackfillReport(
        total,
        planPurchaseTermsBackfill([row({ payout })], context).report,
      );
    }
    expect(total.scanned).toBe(2);
    expect(total.by_currency.THB.orders_changed).toBe(2);
    expect(total.by_currency.THB.change).toBeCloseTo(-0.009, 6);
  });
});
