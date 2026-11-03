import {
  ADMIN_V2_UPSIZE_MAX_CAP_CURRENCY_MESSAGE,
  ADMIN_V2_UPSIZE_MAX_CAP_NO_PROGRAM_CURRENCY_MESSAGE,
  adminV2UpsizeMaxCapCurrencyMismatchMessage,
  resolveAdminV2UpsizeMaxCapCurrency,
} from '@gogocash/contracts';

/*
 * #4365 (BE-26): the one rule `PATCH /admin/update-offer/:id` and the admin
 * mock apply to the upsize Max cap currency (`upsize_max_cap_currency`).
 *
 * The payout reads the upsize cap as a number in the program's own currency
 * (`upsizeMaxCapForConversion`), so the currency saved with it is always the
 * program's: any other is refused, never stored as a label the payout ignores
 * (review round 1, finding 1).
 */

const refuse = {
  kind: 'refuse',
  message: ADMIN_V2_UPSIZE_MAX_CAP_CURRENCY_MESSAGE,
};

function resolve(
  input: Partial<Parameters<typeof resolveAdminV2UpsizeMaxCapCurrency>[0]>,
) {
  return resolveAdminV2UpsizeMaxCapCurrency({
    sentCap: undefined,
    sentCurrency: undefined,
    storedCap: undefined,
    programCurrency: undefined,
    ...input,
  });
}

describe('resolveAdminV2UpsizeMaxCapCurrency (#4365)', () => {
  it('leaves the currency alone when the write sends neither key', () => {
    expect(resolve({ storedCap: 500, programCurrency: 'THB' })).toEqual({
      kind: 'leave',
    });
  });

  it('saves a sent currency in upper case with a positive cap', () => {
    expect(
      resolve({ sentCap: 500, sentCurrency: ' vnd ', programCurrency: 'VND' }),
    ).toEqual({ kind: 'set', currency: 'VND' });
  });

  it('takes a sent currency with the stored positive cap', () => {
    expect(
      resolve({ sentCurrency: 'usd', storedCap: 500, programCurrency: 'usd' }),
    ).toEqual({ kind: 'set', currency: 'USD' });
  });

  it('refuses a currency other than the program currency, as the payout reads the cap in it', () => {
    expect(
      resolve({ sentCap: 10, sentCurrency: 'USD', programCurrency: 'THB' }),
    ).toEqual({
      kind: 'refuse',
      message: adminV2UpsizeMaxCapCurrencyMismatchMessage('THB'),
    });
    expect(adminV2UpsizeMaxCapCurrencyMismatchMessage('THB')).toBe(
      'Use the program currency (THB) for the upsize Max cap.',
    );
  });

  it('refuses another currency sent alone against the stored positive cap', () => {
    expect(
      resolve({ sentCurrency: 'THB', storedCap: 500, programCurrency: 'VND' }),
    ).toEqual({
      kind: 'refuse',
      message: adminV2UpsizeMaxCapCurrencyMismatchMessage('VND'),
    });
  });

  it.each([[undefined], ['Thai baht'], ['']])(
    'refuses a sent currency on a program whose currency %j cannot be read',
    (programCurrency) => {
      expect(
        resolve({ sentCap: 500, sentCurrency: 'THB', programCurrency }),
      ).toEqual({
        kind: 'refuse',
        message: ADMIN_V2_UPSIZE_MAX_CAP_NO_PROGRAM_CURRENCY_MESSAGE,
      });
    },
  );

  it.each([['TH'], ['BAHT'], ['TH1'], ['฿฿฿']])(
    'refuses a sent currency %j that is not three letters',
    (currency) => {
      expect(
        resolve({
          sentCap: 500,
          sentCurrency: currency,
          programCurrency: 'THB',
        }),
      ).toEqual(refuse);
    },
  );

  it.each([[null], [''], ['   ']])(
    'refuses a positive cap with an empty currency %j (required)',
    (currency) => {
      expect(
        resolve({
          sentCap: 500,
          sentCurrency: currency,
          programCurrency: 'THB',
        }),
      ).toEqual(refuse);
    },
  );

  it.each([[null], [0], [-0]])(
    'clears the currency when the cap after the write is %j, whatever currency is sent',
    (cap) => {
      expect(
        resolve({ sentCap: cap, sentCurrency: 'USD', programCurrency: 'THB' }),
      ).toEqual({ kind: 'set', currency: null });
    },
  );

  it('clears the currency when only a currency is sent and there is no cap', () => {
    expect(resolve({ sentCurrency: null, storedCap: null })).toEqual({
      kind: 'set',
      currency: null,
    });
  });

  it('takes the program currency for a form that sends a cap and no currency', () => {
    expect(resolve({ sentCap: 900, programCurrency: 'thb' })).toEqual({
      kind: 'set',
      currency: 'THB',
    });
  });

  it('leaves the currency alone when the program currency cannot be read, so old forms keep saving', () => {
    expect(resolve({ sentCap: 900, programCurrency: 'Thai baht' })).toEqual({
      kind: 'leave',
    });
  });
});
