import { USER_LOCALES } from '@gogocash/contracts';

import {
  NOTIFICATION_MONEY_AMOUNT_EVENTS,
  NOTIFICATION_MONEY_AMOUNT_NOT_COPY,
  isCutNotificationMoneyAmount,
  isMemberNotificationMoneySender,
  scanNotificationMoneyAmountSource,
} from 'src/test-support/notification-money-2decimal-guard';
import { readProductionSources } from 'src/test-support/source-scan';
import {
  withdrawalNotificationInput,
  type WithdrawalNotificationEvent,
} from 'src/withdraw/withdraw-notification';
import { renderNotificationCopy } from './notification-copy.catalog';
import { formatNotificationMoneyAmount } from './notification-money-amount';
import type { NotificationEventKey } from './notification-event.catalog';
import type { NotificationDispatchInput } from './notification.service';
import {
  buildReferralBonusClawbackNotifyHook,
  buildReferralBonusNotifyHook,
} from './reward-notify.hooks';

/**
 * #5722 / #5732 follow-up: a money notice must not reach EN/TH/VI copy or
 * email with more than 2 decimals (cut, never rounded).
 *
 * The copy catalog prints `vars.amount` as the sender wrote it and has no
 * runtime check, so the cut is the sender's job. Two things guard it here:
 * - a source scan of every member-notification sender (fixtures first, then
 *   the live API source, withdraw/ included);
 * - the real senders that can be called directly (the withdrawal builder and
 *   the referral hooks) fed uncut numbers and rendered through the catalog.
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
  it.each(['12.34', '0.29', '20.00', '20', '1,290.00', '1,250.75', '', '  '])(
    'accepts a cut or padded amount %j',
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

  /**
   * #5837 review round 1, M-1: prettier wraps a long money ternary over three
   * lines. The value runs to the next top-level comma or closing brace, never
   * to the first line break, or the scanner reads only `Number.isFinite(x)`.
   */
  describe('values that prettier wraps over several lines (M-1)', () => {
    const WRAPPED_ROUNDING_TERNARY = [
      '      await this.notifications.dispatch({',
      "        event: 'cashback.tracked',",
      '        vars: {',
      '          amount: Number.isFinite(conversionPayout)',
      '            ? conversionPayout.toFixed(2)',
      "            : '',",
      "          currency: String(payload.currency ?? ''),",
      '        },',
      '      });',
    ].join('\n');

    /** Prettier's own output for a long `String(...)` branch. */
    const WRAPPED_STRING_TERNARY = [
      '      vars: {',
      '        amount:',
      '          input.amountInTheMemberCurrency === undefined',
      "            ? ''",
      '            : String(input.amountInTheMemberCurrency),',
      '        currency: input.currency,',
      '      },',
    ].join('\n');

    const WRAPPED_STRING_CALL = [
      '      vars: {',
      '        amount: String(',
      '          referralBonusShareForTheInviter.amountInTheMemberCurrency,',
      '        ),',
      '        currency: input.currency,',
      '      },',
    ].join('\n');

    const WRAPPED_CUT_TERNARY = [
      '      vars: {',
      '        amount: Number.isFinite(conversionPayout)',
      '          ? cutMoney2(conversionPayout).toFixed(2)',
      "          : '',",
      "        currency: String(payload.currency ?? ''),",
      '      },',
    ].join('\n');

    const WRAPPED_SHARED_HELPER = [
      '      vars: {',
      '        amount: formatNotificationMoneyAmount(',
      '          referralBonusShareForTheInviter.amountInTheMemberCurrency,',
      '        ),',
      '        currency: input.currency,',
      '      },',
    ].join('\n');

    it('RED fixture > given a wrapped rounding ternary > then it flags the rounded branch on the amount line', () => {
      const offenders = scanNotificationMoneyAmountSource(
        WRAPPED_ROUNDING_TERNARY,
      );
      expect(offenders).toHaveLength(1);
      expect(offenders[0]?.snippet).toContain('conversionPayout.toFixed(2)');
      expect(offenders[0]?.line).toBe(4);
    });

    it('RED fixture > given a wrapped ternary with a String(...) branch > then it flags the uncut amount', () => {
      const offenders = scanNotificationMoneyAmountSource(
        WRAPPED_STRING_TERNARY,
      );
      expect(offenders).toHaveLength(1);
      expect(offenders[0]?.snippet).toContain(
        'String(input.amountInTheMemberCurrency)',
      );
      expect(offenders[0]?.line).toBe(2);
    });

    it('RED fixture > given a String(...) call wrapped over three lines > then it flags the uncut amount', () => {
      const offenders = scanNotificationMoneyAmountSource(WRAPPED_STRING_CALL);
      expect(offenders).toHaveLength(1);
      expect(offenders[0]?.snippet).toContain('String(');
      expect(offenders[0]?.line).toBe(2);
    });

    it('GREEN fixture > given a wrapped cutMoney2 ternary > then it is clean', () => {
      expect(scanNotificationMoneyAmountSource(WRAPPED_CUT_TERNARY)).toEqual(
        [],
      );
    });

    it('GREEN fixture > given a wrapped shared helper call > then it is clean', () => {
      expect(scanNotificationMoneyAmountSource(WRAPPED_SHARED_HELPER)).toEqual(
        [],
      );
    });
  });

  /**
   * #5837 review round 1, L-3: other ways to turn a number into text without
   * the cut. `toLocaleString` rounds to 3 places (12.3456 -> "12.346").
   */
  describe('other uncut number-to-text shapes (L-3)', () => {
    it.each([
      ['toString()', 'amount: input.amount.toString(),'],
      ['concatenation with an empty string', "amount: input.amount + '',"],
      ['an empty string first', "amount: '' + input.amount,"],
      ['toLocaleString', "amount: input.amount.toLocaleString('en-US'),"],
      ['a template literal', 'amount: `${input.amount}`,'],
      [
        'a rounded value next to a cut one',
        'amount: payout.toFixed(2) + cutMoney2(0).toFixed(2),',
      ],
      [
        'a ternary whose other branch rounds',
        'amount: ok ? cutMoney2(payout).toFixed(2) : payout.toFixed(2),',
      ],
      ['toPrecision', 'amount: payout.toPrecision(4),'],
    ])('RED fixture > given %s > then it flags the uncut amount', (_, line) => {
      const source = `vars: {\n  ${line}\n  currency: 'THB',\n}`;
      expect(scanNotificationMoneyAmountSource(source)).toHaveLength(1);
    });

    it.each([
      [
        'a cut amount padded with a template',
        'amount: `${cutMoney2(x).toFixed(2)}`,',
      ],
      [
        'a cut amount and its currency in one template',
        "amount: `${cutMoney2(x).toFixed(2)}` + ' THB',",
      ],
      ['a cut-shaped literal', "amount: '20.00',"],
      ['an empty fallback', "amount: '',"],
      ['a value built elsewhere', 'amount: bankTransferPayoutAmount(record),'],
    ])('GREEN fixture > given %s > then it is clean', (_, line) => {
      const source = `vars: {\n  ${line}\n  currency: 'THB',\n}`;
      expect(scanNotificationMoneyAmountSource(source)).toEqual([]);
    });
  });

  /**
   * #5837 review round 1, L-2: `amount:` inside a string is text, not a
   * property. `withdraw.service.ts` has one in an error message.
   */
  describe('text that only looks like an amount property (L-2)', () => {
    it('ignores amount: inside a template literal', () => {
      const source = [
        '      throw new HttpException(',
        '        {',
        '          message: `Minimum withdrawal amount is $${minimumWithdrawal}. Current net amount: $${netAmount.toFixed(2)}`,',
        '          fee,',
        '        },',
        '        400,',
        '      );',
      ].join('\n');
      expect(scanNotificationMoneyAmountSource(source)).toEqual([]);
    });

    it('ignores amount: inside a quoted string', () => {
      const source = "logger.warn('payout amount: ' + String(value));";
      expect(scanNotificationMoneyAmountSource(source)).toEqual([]);
    });

    it('ignores amount as the middle of a ternary', () => {
      const source = 'const shown = hasAmount ? amount : String(fallback);';
      expect(scanNotificationMoneyAmountSource(source)).toEqual([]);
    });

    it('still reads a sender that follows regex literals holding quotes', () => {
      const source = [
        '      const QUOTED = /^([`\'"])\\s*\\1$/;',
        '      const isQuoted = (s: string) => /^[`\'"]/.test(s);',
        '      notifications.dispatch({',
        '        vars: { amount: String(input.amount) },',
        '      });',
      ].join('\n');
      const offenders = scanNotificationMoneyAmountSource(source);
      expect(offenders).toHaveLength(1);
      expect(offenders[0]?.line).toBe(4);
    });
  });
});

/**
 * Money events with a sender that can be called on its own: the withdrawal
 * builder (`withdrawal.*`) and the referral hooks (`referral.bonus_*`). The
 * cashback events are built inside conversion ingest; the source scan below
 * covers that sender.
 */
const WITHDRAWAL_MONEY_EVENTS = NOTIFICATION_MONEY_AMOUNT_EVENTS.filter((key) =>
  key.startsWith('withdrawal.'),
) as WithdrawalNotificationEvent[];

/** Every locale's subject, lines and text for one dispatch. */
function renderEveryLocale(input: NotificationDispatchInput): string[] {
  return USER_LOCALES.map((locale) => {
    const rendered = renderNotificationCopy(input.event, input.vars, locale);
    return [rendered.subject, ...rendered.lines, rendered.text].join('\n');
  });
}

/** Every "<number> THB" in the copy, so a stray uncut amount cannot hide. */
function amountsPrintedIn(blob: string): string[] {
  return [...blob.matchAll(/(-?\d[\d,]*(?:\.\d+)?) THB/g)].map(
    (match) => match[1] ?? '',
  );
}

/** 12.999 rounds to "13.00" and 12.3456 is the four-decimal leak (#5732). */
const UNCUT_AMOUNTS: ReadonlyArray<readonly [number, string, string]> = [
  [12.999, '12.99', '13.00'],
  [12.3456, '12.34', '12.35'],
];

describe('member money notices from sender to EN/TH/VI copy', () => {
  it('covers every withdrawal money event the builder sends', () => {
    expect(WITHDRAWAL_MONEY_EVENTS).toHaveLength(8);
  });

  describe.each(UNCUT_AMOUNTS)(
    'given an uncut amount %d',
    (amount, cut, rounded) => {
      it.each(WITHDRAWAL_MONEY_EVENTS.map((event) => [event]))(
        '%s > then every locale prints the cut amount, never the raw or rounded one',
        (event) => {
          const input = withdrawalNotificationInput(
            event,
            {
              _id: 'withdraw-1',
              user_id: 'member-1',
              amount_net: amount,
              currency: 'THB',
              method: 'bank_transfer',
            },
            event === 'withdrawal.rejected' ? 'Bank details' : undefined,
          );
          for (const blob of renderEveryLocale(input)) {
            expect(blob).toContain(`${cut} THB`);
            expect(blob).not.toContain(String(amount));
            expect(blob).not.toContain(`${rounded} THB`);
            for (const printed of amountsPrintedIn(blob)) {
              expect(isCutNotificationMoneyAmount(printed)).toBe(true);
            }
          }
        },
      );

      it.each([
        ['referral.bonus_credited', 'credited'],
        ['referral.bonus_taken_back', 'take_back'],
        ['referral.bonus_restored', 'restore'],
      ] as const)(
        '%s > then every locale prints the cut amount, never the raw or rounded one',
        async (event, kind) => {
          const sent: NotificationDispatchInput[] = [];
          const notifications = {
            dispatch: (input: NotificationDispatchInput) => {
              sent.push(input);
              return Promise.resolve({ status: 'sent' as const });
            },
          };
          if (kind === 'credited') {
            await buildReferralBonusNotifyHook(notifications)({
              userId: 'member-1',
              amount,
              currency: 'THB',
              idempotencyKey: 'key-1',
            });
          } else {
            await buildReferralBonusClawbackNotifyHook(notifications)({
              kind,
              userId: 'member-1',
              amount,
              currency: 'THB',
              reference: 'conversion-1',
              idempotencyKey: 'key-1',
            });
          }

          expect(sent.map((input) => input.event)).toEqual([event]);
          for (const blob of renderEveryLocale(sent[0]!)) {
            expect(blob).toContain(`${cut} THB`);
            expect(blob).not.toContain(String(amount));
            expect(blob).not.toContain(`${rounded} THB`);
            for (const printed of amountsPrintedIn(blob)) {
              expect(isCutNotificationMoneyAmount(printed)).toBe(true);
            }
          }
        },
      );
    },
  );
});

describe('the copy catalog prints a cut amount byte for byte in EN/TH/VI', () => {
  /**
   * The catalog must not re-round, group or translate the digits (#5722): the
   * email has to match the ledger character for character. Each amount's
   * rounding or grouping differs from its cut, so a catalog that re-formats
   * turns this red.
   */
  const CUT_SAMPLES: ReadonlyArray<readonly [number, string, string]> = [
    [12.999, '12.99', '13.00'],
    [0.29, '0.29', '0.3'],
    [74835839.85, '74835839.85', '74,835,839.85'],
  ];

  it.each(NOTIFICATION_MONEY_AMOUNT_EVENTS.map((key) => [key]))(
    '%s > given a cut amount > then every locale embeds it unchanged',
    (key) => {
      for (const [amount, cut, reformatted] of CUT_SAMPLES) {
        for (const locale of USER_LOCALES) {
          const rendered = renderNotificationCopy(
            key as NotificationEventKey,
            { amount: formatNotificationMoneyAmount(amount), currency: 'THB' },
            locale,
          );
          const blob = [
            rendered.subject,
            ...rendered.lines,
            rendered.text,
          ].join('\n');
          expect(blob).toContain(`${cut} THB`);
          expect(blob).not.toContain(`${reformatted} THB`);
        }
      }
    },
  );
});

describe('live production senders of notification money amounts', () => {
  const sources = readProductionSources().filter(
    ({ file, text }) =>
      text.includes('amount:') &&
      NOTIFICATION_MONEY_AMOUNT_EVENTS.some((key) => text.includes(key)) &&
      isMemberNotificationMoneySender(file, text),
  );

  it('reads every real API file that builds a money notice, withdraw/ included', () => {
    expect(sources.map(({ file }) => file)).toEqual(
      expect.arrayContaining([
        'notification/reward-notify.hooks.ts',
        'involve/conversion-ingest.service.ts',
        'withdraw/withdraw-notification.ts',
        'withdraw/withdraw.service.ts',
      ]),
    );
  });

  const offenders = sources.flatMap(({ file, text }) =>
    scanNotificationMoneyAmountSource(text).map((offender) => ({
      file,
      line: offender.line,
      snippet: offender.snippet,
    })),
  );
  const isNotCopy = (offender: { file: string; snippet: string }) =>
    NOTIFICATION_MONEY_AMOUNT_NOT_COPY.some(
      (entry) =>
        entry.file === offender.file && entry.snippet === offender.snippet,
    );

  it('every sender cuts money amounts before they reach the catalog, withdraw/ included', () => {
    expect(offenders.filter((offender) => !isNotCopy(offender))).toEqual([]);
  });

  it.each(NOTIFICATION_MONEY_AMOUNT_NOT_COPY.map((entry) => [entry]))(
    'the not-copy entry %j still matches a scanned amount, so the list cannot go stale',
    (entry) => {
      expect(offenders).toContainEqual(expect.objectContaining(entry));
    },
  );
});
