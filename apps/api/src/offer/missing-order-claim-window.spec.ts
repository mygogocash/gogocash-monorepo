import {
  MISSING_ORDER_CLAIM_MAX_AGE_DAYS,
  MISSING_ORDER_DEADLINE_ALERT_DAYS,
  MISSING_ORDER_PARTNER_ANSWER_DAYS,
  MISSING_ORDER_PARTNER_DEADLINE_DAYS,
  missingOrderDeadlineAlertPurchaseRange,
  missingOrderNoAnswerFilter,
  missingOrderPartnerDeadline,
} from './missing-order-claim-window';

const DAY_MS = 24 * 60 * 60 * 1000;

describe('missing-order claim window (#3115)', () => {
  it('closes in-app filing on day 85, five days before Involve’s 90-day limit', () => {
    // Pinned against apps/app/src/lib/missingOrdersClaimWindow.ts.
    expect(MISSING_ORDER_PARTNER_DEADLINE_DAYS).toBe(90);
    expect(MISSING_ORDER_CLAIM_MAX_AGE_DAYS).toBe(85);
    expect(MISSING_ORDER_DEADLINE_ALERT_DAYS).toBe(7);
  });

  it('puts the partner deadline 90 days after the purchase', () => {
    expect(
      missingOrderPartnerDeadline(
        new Date('2026-07-01T00:00:00.000Z'),
      ).toISOString(),
    ).toBe('2026-09-29T00:00:00.000Z');
  });

  it('alerts on purchases whose deadline is now or at most 7 days away', () => {
    const now = new Date('2026-10-21T00:00:00.000Z');
    const range = missingOrderDeadlineAlertPurchaseRange(now);

    expect(range.from.getTime()).toBe(now.getTime() - 90 * DAY_MS);
    expect(range.to.getTime()).toBe(now.getTime() - 83 * DAY_MS);
    // A purchase 84 days ago is due in 6 days; one 91 days ago is past it.
    const due = new Date(now.getTime() - 84 * DAY_MS);
    expect(due >= range.from && due < range.to).toBe(true);
    const past = new Date(now.getTime() - 91 * DAY_MS);
    expect(past >= range.from).toBe(false);
  });

  it('#3115 (D27) > the partner\'s answer time is 30 days after "Sent to partner"', () => {
    expect(MISSING_ORDER_PARTNER_ANSWER_DAYS).toBe(30);
  });

  it('#3115 (D27) > lists claims sent at least 30 days ago with no partner record, legacy investigating included', () => {
    const now = new Date('2026-10-28T00:00:00.000Z');
    expect(missingOrderNoAnswerFilter(now)).toEqual({
      status: { $in: ['under_review', 'investigating'] },
      partner_submitted_at: {
        $type: 'date',
        $lte: new Date('2026-09-28T00:00:00.000Z'),
      },
      partner_record_status: null,
    });
  });
});
