import {
  ADMIN_V2_UPSIZE_MAX_CAP_CURRENCY_MESSAGE,
  ADMIN_V2_UPSIZE_MAX_CAP_CURRENCY_REQUIRED_CODE,
  ADMIN_V2_UPSIZE_MAX_CAP_CURRENCY_REQUIRED_MESSAGE,
  adminV2MaxCapCurrency,
  adminV2UpsizeMaxCapCurrencyMismatchMessage,
  adminV2UpsizeMaxCapCurrencyOf,
  checkAdminV2UpsizeMaxCapCurrency,
} from '@gogocash/contracts';

import { buildManagedAffiliateSyncUpdate } from 'src/affiliate/affiliate-commercial-sync';
import { LEDGER_CURRENCIES } from 'src/involve/conversion-currency-normalization';

/*
 * #4365 (BE-26): the currency of the upsize Max cap (`upsize_max_cap`).
 *
 * The payout compares the cap, a plain number, with the purchase as it is
 * paid out. A THB purchase stays THB; a purchase in any other currency is
 * converted to USD when it comes in (`normalizeConversionCurrency`). So the
 * cap is in THB on a THB program and in USD on every other one, the same
 * rule as the base Max cap (#2849). Review round 2, finding 1: tying it to
 * the raw program currency stored "VND" on a VND program and refused "USD",
 * so a cap typed as 100,000 VND paid out up to 100,000 USD.
 *
 * The currency is derived from the program currency on read and never
 * stored, so a partner resync that changes the program currency cannot leave
 * a stale one behind (review round 2, finding L1). A write may send it only
 * to have it checked.
 */

function check(
  input: Partial<Parameters<typeof checkAdminV2UpsizeMaxCapCurrency>[0]>,
) {
  return checkAdminV2UpsizeMaxCapCurrency({
    sentCap: undefined,
    sentCurrency: undefined,
    storedCap: undefined,
    programCurrency: undefined,
    ...input,
  });
}

const ok = { ok: true };
const refuseWords = {
  ok: false,
  message: ADMIN_V2_UPSIZE_MAX_CAP_CURRENCY_MESSAGE,
};

describe('adminV2MaxCapCurrency (#4365)', () => {
  it.each([
    ['THB', 'THB'],
    [' thb ', 'THB'],
    ['', 'THB'],
    ['   ', 'THB'],
    [null, 'THB'],
    [undefined, 'THB'],
    ['USD', 'USD'],
    ['usd', 'USD'],
    ['VND', 'USD'],
    ['PHP', 'USD'],
    ['IDR', 'USD'],
    ['Thai baht', 'USD'],
  ])('reads program currency %j as a cap in %s', (currency, expected) => {
    expect(adminV2MaxCapCurrency(currency)).toBe(expected);
  });

  it('is always one of the currencies a purchase is paid out in', () => {
    for (const currency of ['THB', 'USD', 'VND', 'PHP', '', null]) {
      expect(LEDGER_CURRENCIES).toContain(adminV2MaxCapCurrency(currency));
    }
  });
});

describe('adminV2UpsizeMaxCapCurrencyOf (#4365)', () => {
  it.each([
    ['THB', 'THB'],
    ['USD', 'USD'],
    ['VND', 'USD'],
    ['PHP', 'USD'],
    [undefined, 'THB'],
  ])(
    'gives a positive cap on a %j program the currency %s',
    (currency, expected) => {
      expect(
        adminV2UpsizeMaxCapCurrencyOf({ upsize_max_cap: 500, currency }),
      ).toBe(expected);
    },
  );

  it.each([[null], [0], [-5], [undefined], [Number.NaN], ['500']])(
    'gives no currency to a cap of %j',
    (cap) => {
      expect(
        adminV2UpsizeMaxCapCurrencyOf({ upsize_max_cap: cap, currency: 'THB' }),
      ).toBeNull();
    },
  );

  it('follows the program currency when a partner resync changes it', () => {
    const program = { upsize_max_cap: 500, currency: 'THB' };
    expect(adminV2UpsizeMaxCapCurrencyOf(program)).toBe('THB');

    const resync = buildManagedAffiliateSyncUpdate('involve', {
      offer_id: 7,
      currency: 'USD',
    });
    expect(resync).not.toBeNull();
    const after = { ...program, ...resync!.$set };

    expect(after.currency).toBe('USD');
    expect(adminV2UpsizeMaxCapCurrencyOf(after)).toBe('USD');
    // Nothing stored to go stale.
    expect(resync!.$set).not.toHaveProperty('upsize_max_cap_currency');
  });
});

describe('checkAdminV2UpsizeMaxCapCurrency (#4365)', () => {
  // Review round 5, finding L1: both admin upsize saves send the currency
  // with a positive cap, so a cap without one comes from a page loaded before
  // they did. Its help pointed at the partner cap in the program's own
  // currency, so 140000 typed from a VND partner cap would pay out as a
  // 140,000 USD cap. Refused, never stored unchecked.
  const reload = {
    ok: false,
    code: ADMIN_V2_UPSIZE_MAX_CAP_CURRENCY_REQUIRED_CODE,
    message: ADMIN_V2_UPSIZE_MAX_CAP_CURRENCY_REQUIRED_MESSAGE,
  };

  it.each([
    [140000, 'VND'],
    [500, 'THB'],
    [0.01, 'USD'],
    [25, undefined],
  ])(
    'refuses a positive cap of %j sent with no currency on a %j program, and says to reload',
    (sentCap, programCurrency) => {
      expect(check({ sentCap, programCurrency })).toEqual(reload);
      expect(check({ sentCap, storedCap: 500, programCurrency })).toEqual(
        reload,
      );
    },
  );

  it('names the code and words the admin sees for a cap sent with no currency', () => {
    expect(ADMIN_V2_UPSIZE_MAX_CAP_CURRENCY_REQUIRED_CODE).toBe(
      'UPSIZE_MAX_CAP_CURRENCY_REQUIRED',
    );
    expect(ADMIN_V2_UPSIZE_MAX_CAP_CURRENCY_REQUIRED_MESSAGE).toBe(
      'This page is out of date. Reload it, check the upsize Max cap against the currency it shows, then save again.',
    );
  });

  it.each([[0], [-0], [null]])(
    'accepts a cap of %j sent with no currency: no upsize cap needs none',
    (sentCap) => {
      expect(
        check({ sentCap, storedCap: 500, programCurrency: 'VND' }),
      ).toEqual(ok);
    },
  );

  it('accepts a save that sends neither the cap nor its currency, whatever is stored', () => {
    expect(check({ storedCap: 500, programCurrency: 'VND' })).toEqual(ok);
    expect(check({ storedCap: 500, programCurrency: 'THB' })).toEqual(ok);
  });

  it('accepts THB on a THB program, in any case', () => {
    expect(
      check({ sentCap: 500, sentCurrency: ' thb ', programCurrency: 'THB' }),
    ).toEqual(ok);
  });

  it('accepts USD on a USD program', () => {
    expect(
      check({ sentCurrency: 'usd', storedCap: 500, programCurrency: 'usd' }),
    ).toEqual(ok);
  });

  // Review round 2, finding 1.
  it.each([['VND'], ['PHP'], ['IDR']])(
    'accepts USD on a %s program, the currency its purchases are paid out in',
    (programCurrency) => {
      expect(
        check({ sentCap: 100000, sentCurrency: 'USD', programCurrency }),
      ).toEqual(ok);
    },
  );

  it.each([['VND'], ['PHP']])(
    'refuses the raw program currency %s, which the payout never counts in',
    (programCurrency) => {
      expect(
        check({
          sentCap: 100000,
          sentCurrency: programCurrency,
          programCurrency,
        }),
      ).toEqual({
        ok: false,
        message: adminV2UpsizeMaxCapCurrencyMismatchMessage('USD'),
      });
    },
  );

  it('refuses USD on a THB program and names THB', () => {
    expect(
      check({ sentCap: 10, sentCurrency: 'USD', programCurrency: 'THB' }),
    ).toEqual({
      ok: false,
      message: adminV2UpsizeMaxCapCurrencyMismatchMessage('THB'),
    });
    expect(adminV2UpsizeMaxCapCurrencyMismatchMessage('THB')).toBe(
      "Use THB for this program's upsize Max cap: its purchases are paid out in THB.",
    );
  });

  it('refuses THB sent alone against the stored positive cap of a VND program', () => {
    expect(
      check({ sentCurrency: 'THB', storedCap: 500, programCurrency: 'VND' }),
    ).toEqual({
      ok: false,
      message: adminV2UpsizeMaxCapCurrencyMismatchMessage('USD'),
    });
  });

  it.each([[undefined], ['']])(
    'reads a program with currency %j as THB, as a purchase with none is counted',
    (programCurrency) => {
      expect(
        check({ sentCap: 500, sentCurrency: 'THB', programCurrency }),
      ).toEqual(ok);
      expect(
        check({ sentCap: 500, sentCurrency: 'USD', programCurrency }),
      ).toEqual({
        ok: false,
        message: adminV2UpsizeMaxCapCurrencyMismatchMessage('THB'),
      });
    },
  );

  it.each([['TH'], ['BAHT'], ['TH1'], ['฿฿฿']])(
    'refuses a sent currency %j that is not three letters',
    (currency) => {
      expect(
        check({ sentCap: 500, sentCurrency: currency, programCurrency: 'THB' }),
      ).toEqual(refuseWords);
    },
  );

  it('refuses a malformed currency even with no cap', () => {
    expect(
      check({ sentCap: null, sentCurrency: 'TH1', programCurrency: 'THB' }),
    ).toEqual(refuseWords);
  });

  it.each([[null], [''], ['   ']])(
    'refuses a positive cap with an empty currency %j (required with a positive cap)',
    (currency) => {
      expect(
        check({ sentCap: 500, sentCurrency: currency, programCurrency: 'THB' }),
      ).toEqual(refuseWords);
    },
  );

  it.each([[null], [0], [-0]])(
    'accepts any well-formed currency when the cap after the write is %j',
    (cap) => {
      expect(
        check({ sentCap: cap, sentCurrency: 'USD', programCurrency: 'THB' }),
      ).toEqual(ok);
    },
  );

  it('accepts an empty currency when there is no cap', () => {
    expect(check({ sentCurrency: null, storedCap: null })).toEqual(ok);
  });

  // Review round 3, finding L1 (mutant R3-04): a sent null cap clears the cap,
  // so the stored one is not the cap after the write and needs no currency.
  it.each([['USD'], [''], [null]])(
    'accepts a cleared cap with currency %j even when a positive cap is stored',
    (currency) => {
      expect(
        check({
          sentCap: null,
          sentCurrency: currency,
          storedCap: 500,
          programCurrency: 'THB',
        }),
      ).toEqual(ok);
    },
  );
});
