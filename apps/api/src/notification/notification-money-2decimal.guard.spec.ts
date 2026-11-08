import { USER_LOCALES } from '@gogocash/contracts';

import { readProductionSources } from 'src/test-support/source-scan';
import { renderNotificationCopy } from './notification-copy.catalog';
import {
  NOTIFICATION_MONEY_AMOUNT_EVENTS,
  isMemberNotificationMoneySender,
  isNotificationMoneyAmountKnownGap,
  scanNotificationMoneyAmountSource,
} from './notification-money-2decimal.guard';
import {
  formatNotificationMoneyAmount,
  isCutNotificationMoneyAmount,
} from './notification-money-amount';
import type { NotificationEventKey } from './notification-event.catalog';

/**
 * #5722 / #5732 follow-up: catalog-level guard so a new money notice cannot
 * reach EN/TH/VI copy or email with more than 2 decimals (cut, never rounded).
 *
 * Fixture-first: the RED cases below are the contract. Live production senders
 * are scanned after; withdraw/* and referral business logic are known gaps if
 * they alone offend (this lane must not edit them).
 */

describe('formatNotificationMoneyAmount (#3106 cut, never round)', () => {
  it('given 12.3456 > then cuts to 12.34, not 12.35', () => {
    expect(formatNotificationMoneyAmount(12.3456)).toBe('12.34');
  });

  it('given 12.999 > then cuts to 12.99, never rounds up to 13.00', () => {
    expect(formatNotificationMoneyAmount(12.999)).toBe('12.99');
    expect((12.999).toFixed(2)).toBe('13.00');
  });

  it('given 0.29 whose float times 100 falls short > then still prints 0.29', () => {
    expect(formatNotificationMoneyAmount(0.29)).toBe('0.29');
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    'given a non-finite amount (%s) > then sends empty rather than 0.00',
    (amount) => {
      expect(formatNotificationMoneyAmount(amount)).toBe('');
    },
  );
});

describe('isCutNotificationMoneyAmount', () => {
  it.each(['12.34', '0.29', '20.00', '1,290.00', '1,250.75', '', '  '])(
    'accepts a cut/padded amount %j',
    (amount) => {
      expect(isCutNotificationMoneyAmount(amount)).toBe(true);
    },
  );

  it.each(['12.3456', '12.999', '0.2900', '12.345'])(
    'rejects an uncut amount %j',
    (amount) => {
      expect(isCutNotificationMoneyAmount(amount)).toBe(false);
    },
  );
});

describe('scanNotificationMoneyAmountSource (fixture RED → GREEN)', () => {
  /**
   * The exact shape that leaked four decimals before #5732: `String(amount)`
   * on a referral bonus share.
   */
  const OFFENDER_STRING_AMOUNT = `
    notifications.dispatch({
      event: 'referral.bonus_credited',
      vars: { amount: String(input.amount), currency: input.currency },
    });
  `;

  /** Bare toFixed rounds — 12.999 becomes "13.00". */
  const OFFENDER_TO_FIXED_ONLY = `
    vars: {
      amount: Number.isFinite(payout) ? payout.toFixed(2) : '',
      currency: 'THB',
    }
  `;

  const SAFE_CUT_MONEY2 = `
    vars: {
      amount: Number.isFinite(payout) ? cutMoney2(payout).toFixed(2) : '',
      currency: 'THB',
    }
  `;

  const SAFE_SHARED_HELPER = `
    vars: {
      amount: formatNotificationMoneyAmount(input.amount),
      currency: input.currency,
    }
  `;

  it('RED fixture > given String(amount) like pre-#5732 > then it flags the uncut amount', () => {
    const offenders = scanNotificationMoneyAmountSource(OFFENDER_STRING_AMOUNT);
    expect(offenders.length).toBeGreaterThan(0);
    expect(offenders[0]?.snippet).toContain('String(input.amount)');
  });

  it('RED fixture > given bare toFixed(2) without cutMoney2 > then it flags the rounded path', () => {
    const offenders = scanNotificationMoneyAmountSource(OFFENDER_TO_FIXED_ONLY);
    expect(offenders.length).toBeGreaterThan(0);
    expect(offenders[0]?.snippet).toContain('toFixed(2)');
    expect(offenders[0]?.snippet).not.toContain('cutMoney2');
  });

  it('GREEN fixture > given cutMoney2(x).toFixed(2) > then it is clean', () => {
    expect(scanNotificationMoneyAmountSource(SAFE_CUT_MONEY2)).toEqual([]);
  });

  it('GREEN fixture > given formatNotificationMoneyAmount > then it is clean', () => {
    expect(scanNotificationMoneyAmountSource(SAFE_SHARED_HELPER)).toEqual([]);
  });

  it('ignores an amount example that lives only in a comment', () => {
    const source = `
      // Bad example: amount: String(input.amount)
      vars: { amount: cutMoney2(x).toFixed(2) }
    `;
    expect(scanNotificationMoneyAmountSource(source)).toEqual([]);
  });
});

describe('notification copy/email money amounts across EN/TH/VI', () => {
  const uncut = '12.3456';
  const cut = formatNotificationMoneyAmount(12.3456);

  it('shared helper cut is what every locale must embed', () => {
    expect(cut).toBe('12.34');
    expect(isCutNotificationMoneyAmount(uncut)).toBe(false);
    expect(isCutNotificationMoneyAmount(cut)).toBe(true);
  });

  it.each(NOTIFICATION_MONEY_AMOUNT_EVENTS.map((key) => [key]))(
    '%s > given a cut amount > then EN/TH/VI embed it byte-identically and never the uncut form',
    (key) => {
      for (const locale of USER_LOCALES) {
        const rendered = renderNotificationCopy(
          key as NotificationEventKey,
          { amount: cut, currency: 'THB' },
          locale,
        );
        const blob = [rendered.subject, ...rendered.lines, rendered.text].join(
          '\n',
        );
        expect(isCutNotificationMoneyAmount(cut)).toBe(true);
        expect(blob).toContain(cut);
        expect(blob).toContain(`${cut} THB`);
        expect(blob).not.toContain(uncut);
      }
    },
  );

  it('guard > given an uncut amount reaches copy > then isCutNotificationMoneyAmount fails (catalog does not silently re-cut)', () => {
    // The catalog treats amount as opaque (#5722). The guard therefore fails
    // closed on the value at the boundary: senders must cut before dispatch.
    const rendered = renderNotificationCopy(
      'referral.bonus_credited',
      { amount: uncut, currency: 'THB' },
      'en',
    );
    expect(rendered.subject).toContain(uncut);
    expect(isCutNotificationMoneyAmount(uncut)).toBe(false);
  });
});

describe('live production senders of notification money amounts', () => {
  const sources = readProductionSources().filter(
    ({ file, text }) =>
      text.includes('amount:') &&
      NOTIFICATION_MONEY_AMOUNT_EVENTS.some((key) => text.includes(key)) &&
      isMemberNotificationMoneySender(file, text),
  );

  it('reads real API source that can send a money notice', () => {
    expect(sources.length).toBeGreaterThan(0);
    expect(sources.map(({ file }) => file)).toEqual(
      expect.arrayContaining([
        'notification/reward-notify.hooks.ts',
        'involve/conversion-ingest.service.ts',
      ]),
    );
  });

  it('every non-gap sender cuts money amounts before they reach the catalog', () => {
    const liveOffenders: Array<{
      file: string;
      snippet: string;
      line: number;
    }> = [];
    const knownGaps: Array<{ file: string; snippet: string; line: number }> =
      [];

    for (const { file, text } of sources) {
      for (const offender of scanNotificationMoneyAmountSource(text)) {
        const row = {
          file,
          snippet: offender.snippet,
          line: offender.line,
        };
        if (isNotificationMoneyAmountKnownGap(file)) knownGaps.push(row);
        else liveOffenders.push(row);
      }
    }

    // Known gaps (withdraw / referral business logic) are listed, not fixed here.
    if (knownGaps.length > 0) {
      // eslint-disable-next-line no-console
      console.info(
        'notification money 2-decimal known gaps (lane must not edit):',
        knownGaps,
      );
    }

    expect(liveOffenders).toEqual([]);
  });
});
