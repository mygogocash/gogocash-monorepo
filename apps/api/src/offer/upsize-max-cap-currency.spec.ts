import {
  ADMIN_V2_UPSIZE_MAX_CAP_CURRENCY_MESSAGE,
  resolveAdminV2UpsizeMaxCapCurrency,
} from '@gogocash/contracts';

/*
 * #4365 (BE-26): the one rule `PATCH /admin/update-offer/:id` and the admin
 * mock apply to the upsize Max cap currency (`upsize_max_cap_currency`).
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
    storedCurrency: undefined,
    programCurrency: undefined,
    ...input,
  });
}

describe('resolveAdminV2UpsizeMaxCapCurrency (#4365)', () => {
  it('leaves the currency alone when the write sends neither key', () => {
    expect(resolve({ storedCap: 500, storedCurrency: 'THB' })).toEqual({
      kind: 'leave',
    });
  });

  it('saves a sent currency in upper case with a positive cap', () => {
    expect(resolve({ sentCap: 500, sentCurrency: ' vnd ' })).toEqual({
      kind: 'set',
      currency: 'VND',
    });
  });

  it('takes a sent currency with the stored positive cap', () => {
    expect(resolve({ sentCurrency: 'usd', storedCap: 500 })).toEqual({
      kind: 'set',
      currency: 'USD',
    });
  });

  it.each([['TH'], ['BAHT'], ['TH1'], ['฿฿฿']])(
    'refuses a sent currency %j that is not three letters',
    (currency) => {
      expect(resolve({ sentCap: 500, sentCurrency: currency })).toEqual(refuse);
    },
  );

  it.each([[null], [''], ['   ']])(
    'refuses a positive cap with an empty currency %j (required)',
    (currency) => {
      expect(resolve({ sentCap: 500, sentCurrency: currency })).toEqual(refuse);
    },
  );

  it.each([[null], [0], [-0]])(
    'clears the currency when the cap after the write is %j',
    (cap) => {
      expect(
        resolve({ sentCap: cap, sentCurrency: 'THB', storedCurrency: 'THB' }),
      ).toEqual({ kind: 'set', currency: null });
    },
  );

  it('clears the currency when only a currency is sent and there is no cap', () => {
    expect(resolve({ sentCurrency: null, storedCap: null })).toEqual({
      kind: 'set',
      currency: null,
    });
  });

  it('keeps the saved currency for a form that sends a cap and no currency', () => {
    expect(
      resolve({ sentCap: 900, storedCurrency: 'VND', programCurrency: 'THB' }),
    ).toEqual({ kind: 'set', currency: 'VND' });
  });

  it('falls back to the program currency when none is saved', () => {
    expect(resolve({ sentCap: 900, programCurrency: 'thb' })).toEqual({
      kind: 'set',
      currency: 'THB',
    });
  });

  it('leaves the currency alone when neither is readable, so old forms keep saving', () => {
    expect(resolve({ sentCap: 900, programCurrency: 'Thai baht' })).toEqual({
      kind: 'leave',
    });
  });
});
