import {
  memberCashbackPercent,
  memberCashbackRate,
  type MemberCashbackFields,
} from './member-cashback-rate';

/*
 * #3129 (founder decision, 2026-10-21): the API shows a member rate only when
 * one is set, by the same rule as the app's `memberCashbackRate`
 * (`apps/app/src/api/memberCashbackRate.ts`, PR #3856). The cases below are
 * the app's own (`shop-member-rate-only.test.ts`, `offer-cashback-format`).
 * The app's `member-cashback-rate-api-parity.test.ts` also runs both rules
 * over one corpus, so the two cannot drift without a red build.
 */

/** A distinctive partner rate, so any leak of it is easy to spot. */
const PARTNER_RATE = '13.37%';

function liveOffer(
  fields: MemberCashbackFields & Record<string, unknown> = {},
): MemberCashbackFields & Record<string, unknown> {
  return {
    _id: '68345f00aa11bb22cc33dd44',
    offer_name: 'Partner Shop',
    commissions: [{ Commission: PARTNER_RATE }],
    ...fields,
  };
}

const PERCENT_ROWS = [
  { name: 'Electronics', pay_in: 'cashback', commission_info: '4.44' },
  { name: 'Fashion', pay_in: 'cashback', commission_info: '6.66' },
];

const FIXED_AMOUNT_ROWS = [
  { name: '1-month plan', pay_in: 'cash', amount: 6.37, currency: 'USD' },
  { name: '12-month plan', pay_in: 'cash', amount: 17.64, currency: 'USD' },
];

const APP_CASES: ReadonlyArray<[string, MemberCashbackFields, string | null]> =
  [
    [
      'commission_store set (rows and the partner rate beside it)',
      liveOffer({ commission_store: 9.367, product_type: PERCENT_ROWS }),
      '9.36%',
    ],
    [
      'product-type rows only under a 0 headline',
      liveOffer({ commission_store: 0, product_type: PERCENT_ROWS }),
      '6.66%',
    ],
    [
      'product-type rows only with no headline at all',
      liveOffer({ product_type: PERCENT_ROWS }),
      '6.66%',
    ],
    [
      'fixed-amount rows only',
      liveOffer({ commission_store: 0, product_type: FIXED_AMOUNT_ROWS }),
      'USD 17.64',
    ],
    ['no member rate (the partner rate alone)', liveOffer({}), null],
    [
      'no member rate (a 0 headline and the partner rate)',
      liveOffer({ commission_store: 0 }),
      null,
    ],
  ];

describe('memberCashbackRate (#3129, same rule as the app)', () => {
  it.each(APP_CASES)(
    'given %s > then the member rate or no figure',
    (_name, offer, rate) => {
      expect(memberCashbackRate(offer)).toBe(rate);
    },
  );

  it.each(APP_CASES)(
    "given %s > then the partner's rate is never the label",
    (_name, offer) => {
      expect(JSON.stringify(memberCashbackRate(offer))).not.toContain(
        PARTNER_RATE.replace('%', ''),
      );
    },
  );

  it('given a partner rate saved as a bare number > then it is never shown either', () => {
    expect(
      memberCashbackRate(liveOffer({ commissions: [{ Commission: '7.25' }] })),
    ).toBeNull();
  });

  it('given no offer fields at all > then there is no figure, never "0%" or "—"', () => {
    for (const offer of [
      {},
      { commission_store: 0 },
      { commission_store: '0' },
      { commission_store: '0%' },
      { commission_store: '' },
      { commission_store: null },
      { commission_store: 'n/a' },
      { product_type: [] },
      { product_type: null },
      { product_type: 'not rows' },
    ] as MemberCashbackFields[]) {
      expect(memberCashbackRate(offer)).toBeNull();
    }
  });

  it('given commission_store as text > then it reads like the app', () => {
    expect(memberCashbackRate({ commission_store: '7' })).toBe('7%');
    expect(memberCashbackRate({ commission_store: '7%' })).toBe('7%');
    expect(memberCashbackRate({ commission_store: ' 4.5 ' })).toBe('4.5%');
  });

  it('#3106 > cuts a shown rate to 2 decimals, never rounds it up', () => {
    expect(memberCashbackRate({ commission_store: 2.958 })).toBe('2.95%');
    // 6.37 x 100 is 636.9999999999999 in binary; a bare cut would show 6.36.
    expect(memberCashbackRate({ commission_store: 6.37 })).toBe('6.37%');
    expect(
      memberCashbackRate({
        product_type: [{ pay_in: 'cashback', commission_info: '3.339' }],
      }),
    ).toBe('3.33%');
  });

  it('given a positive commission_store and product rows > then commission_store is the headline', () => {
    expect(
      memberCashbackRate({ commission_store: 3, product_type: PERCENT_ROWS }),
    ).toBe('3%');
  });

  it('given the feed key `minimum` on a row > then it counts as the row rate (#516)', () => {
    expect(
      memberCashbackRate({
        product_type: [{ pay_in: 'cashback', minimum: '5' }],
      }),
    ).toBe('5%');
  });

  it('given a tagline row > then it is a heading, never a rate', () => {
    expect(
      memberCashbackRate({
        product_type: [
          { is_tagline: true, pay_in: 'cashback', commission_info: '40' },
          { pay_in: 'cashback', commission_info: '2' },
        ],
      }),
    ).toBe('2%');
  });

  it('given percent rows and fixed-amount rows > then the percent wins', () => {
    expect(
      memberCashbackRate({
        product_type: [...FIXED_AMOUNT_ROWS, ...PERCENT_ROWS],
      }),
    ).toBe('6.66%');
  });

  it('given only percent ranges in the rows > then commission_store decides, else no figure', () => {
    const ranges = [{ pay_in: 'cashback', commission_info: '0.49% - 2.45%' }];
    expect(
      memberCashbackRate({ commission_store: 3, product_type: ranges }),
    ).toBe('3%');
    expect(memberCashbackRate({ product_type: ranges })).toBeNull();
    // A range is still a percent: an amount never wins over it.
    expect(
      memberCashbackRate({ product_type: [...ranges, ...FIXED_AMOUNT_ROWS] }),
    ).toBeNull();
  });

  it('given fixed amounts > then only THB or USD, cut and grouped like the app', () => {
    expect(
      memberCashbackRate({
        product_type: [
          { pay_in: 'cash', amount: 1500, currency: 'thb' },
          { pay_in: 'cash', amount: 50.999, currency: 'THB' },
        ],
      }),
    ).toBe('THB 1,500');
    expect(
      memberCashbackRate({
        product_type: [{ pay_in: 'cash', amount: '50.999', currency: 'THB' }],
      }),
    ).toBe('THB 50.99');
    for (const row of [
      { pay_in: 'cash', amount: 9.1, currency: 'EUR' },
      { pay_in: 'cash', amount: 9.1 },
      { pay_in: 'cash', amount: 0, currency: 'USD' },
      { pay_in: 'cash', amount: 'free', currency: 'USD' },
      { pay_in: 'cash', amount: 0.001, currency: 'USD' },
    ]) {
      expect(memberCashbackRate({ product_type: [row] })).toBeNull();
    }
  });

  it('given amounts in two currencies > then they are compared only within the first currency', () => {
    expect(
      memberCashbackRate({
        product_type: [
          { pay_in: 'cash', amount: 6, currency: 'USD' },
          { pay_in: 'cash', amount: 500, currency: 'THB' },
          { pay_in: 'cash', amount: 9, currency: 'USD' },
        ],
      }),
    ).toBe('USD 9');
  });
});

describe('memberCashbackPercent (#3129, the shown member rate as a number)', () => {
  it('given a percent member rate > then the shown number', () => {
    expect(memberCashbackPercent({ commission_store: 9.367 })).toBe(9.36);
    expect(memberCashbackPercent({ product_type: PERCENT_ROWS })).toBe(6.66);
  });

  it('given no member rate, a fixed amount or a range > then null', () => {
    expect(memberCashbackPercent(liveOffer({}))).toBeNull();
    expect(
      memberCashbackPercent({ product_type: FIXED_AMOUNT_ROWS }),
    ).toBeNull();
    expect(
      memberCashbackPercent({ commission_store: '0.49% - 2.45%' }),
    ).toBeNull();
  });
});
