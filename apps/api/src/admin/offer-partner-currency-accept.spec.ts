import {
  ADMIN_V2_PARTNER_CURRENCY_NOT_HELD_CODE,
  adminV2PartnerCurrencyAcceptPath,
  adminV2PartnerCurrencyHeldOf,
  checkAdminV2PartnerCurrencyAccept,
} from '@gogocash/contracts';

import {
  partnerCurrencyAcceptedEntry,
  writePartnerCurrencyAccept,
} from './offer-partner-currency-accept';

/*
 * #5438 slice 3: the contract's accept rule, which the API and the admin
 * mock both apply, and the write and entry the API builds from it.
 */

const HELD = { currency: 'VND', kept: 'THB', since: '2026-11-05T05:00:00Z' };

function program(extra: Record<string, unknown> = {}) {
  return {
    currency: 'THB',
    max_cap: 500,
    upsize_max_cap: null,
    partner_currency_held: HELD,
    ...extra,
  };
}

describe('adminV2PartnerCurrencyHeldOf', () => {
  it('reads a record that still describes the program, with its codes upper case', () => {
    expect(
      adminV2PartnerCurrencyHeldOf(
        program({
          currency: 'thb',
          partner_currency_held: { ...HELD, currency: 'vnd', kept: 'thb' },
        }),
      ),
    ).toEqual({ currency: 'VND', kept: 'THB', since: HELD.since });
  });

  it.each([
    ['no record', { partner_currency_held: undefined }],
    ['a null record', { partner_currency_held: null }],
    ['a record that is not an object', { partner_currency_held: 'VND' }],
    ['a record with no codes', { partner_currency_held: { since: 'x' } }],
    [
      'a record that kept another currency (a later sync moved it)',
      { currency: 'VND' },
    ],
    [
      'a partner currency the caps count the same way',
      { partner_currency_held: { ...HELD, currency: 'thb' } },
    ],
  ])('is null for %s', (_label, extra) => {
    expect(adminV2PartnerCurrencyHeldOf(program(extra))).toBeNull();
  });

  it('reads a blank kept currency against a program with no currency', () => {
    expect(
      adminV2PartnerCurrencyHeldOf({
        currency: undefined,
        partner_currency_held: { currency: 'USD', kept: '', since: '' },
      }),
    ).toMatchObject({ currency: 'USD', kept: '' });
  });
});

describe('checkAdminV2PartnerCurrencyAccept', () => {
  it('passes the held currency and every cap sent, in one write', () => {
    expect(
      checkAdminV2PartnerCurrencyAccept({
        program: program({ upsize_max_cap: 300 }),
        body: { currency: ' vnd ', max_cap: 15, upsize_max_cap: 0 },
      }),
    ).toEqual({
      ok: true,
      write: { currency: 'VND', max_cap: 15, upsize_max_cap: 0 },
      held: expect.objectContaining({ currency: 'VND', kept: 'THB' }),
    });
  });

  it('leaves out a cap the body does not send, when the program has none', () => {
    expect(
      checkAdminV2PartnerCurrencyAccept({
        program: program(),
        body: { currency: 'VND', max_cap: 15 },
      }),
    ).toMatchObject({ ok: true, write: { currency: 'VND', max_cap: 15 } });
  });

  it.each([
    ['another currency', program(), 'USD'],
    ['no record', program({ partner_currency_held: undefined }), 'VND'],
    ['a stale record', program({ currency: 'VND' }), 'VND'],
  ])('answers 409 with its code for %s', (_label, held, sent) => {
    expect(
      checkAdminV2PartnerCurrencyAccept({
        program: held,
        body: { currency: sent, max_cap: 15 },
      }),
    ).toEqual({
      ok: false,
      status: 409,
      code: ADMIN_V2_PARTNER_CURRENCY_NOT_HELD_CODE,
      message: expect.any(String),
    });
  });

  it.each([
    [
      { currency: 'VND' },
      'Type the Max cap again in USD. Type 0 to turn it off.',
    ],
    [
      { currency: 'VND', max_cap: null },
      'Type the Max cap again in USD. Type 0 to turn it off.',
    ],
    [
      { currency: 'VND', max_cap: 15, upsize_max_cap: null },
      'Type the Upsize Max cap again in USD. Type 0 to turn it off.',
    ],
    [{ currency: 'VND', max_cap: -1 }, 'Max cap cannot be negative'],
    [{ currency: 'VND', max_cap: '15' }, 'Max cap must be a number.'],
    [{ currency: 'VND', max_cap: Number.NaN }, 'Max cap must be a number.'],
  ])('answers 400 for %j', (body, message) => {
    expect(
      checkAdminV2PartnerCurrencyAccept({
        program: program({ upsize_max_cap: 300 }),
        body,
      }),
    ).toEqual({ ok: false, status: 400, message });
  });

  it('names THB when the new partner currency counts the caps in THB', () => {
    expect(
      checkAdminV2PartnerCurrencyAccept({
        program: program({
          currency: 'USD',
          partner_currency_held: { currency: 'THB', kept: 'USD', since: '' },
        }),
        body: { currency: 'THB' },
      }),
    ).toMatchObject({
      ok: false,
      message: 'Type the Max cap again in THB. Type 0 to turn it off.',
    });
  });

  it('builds the route path with the program id escaped', () => {
    expect(adminV2PartnerCurrencyAcceptPath('a/b')).toBe(
      '/admin/offer/a%2Fb/partner-currency',
    );
  });
});

describe('writePartnerCurrencyAccept', () => {
  function offers(result: unknown) {
    return {
      findOneAndUpdate: jest.fn(() => ({
        lean: () => ({ exec: () => Promise.resolve(result) }),
      })),
    };
  }

  it('filters a program stored with no currency as null', async () => {
    const model = offers({ _id: 'p1' });

    await writePartnerCurrencyAccept(model, {
      programId: 'p1',
      storedCurrency: undefined,
      held: { currency: 'USD', kept: '', since: '' },
      write: { currency: 'USD' },
    });

    expect(model.findOneAndUpdate).toHaveBeenCalledWith(
      {
        _id: 'p1',
        currency: null,
        'partner_currency_held.currency': 'USD',
        'partner_currency_held.kept': '',
      },
      {
        $set: { currency: 'USD' },
        $unset: { partner_currency_held: 1 },
      },
      { returnDocument: 'after' },
    );
  });

  it('throws the 409 with its code when the filter misses', async () => {
    await expect(
      writePartnerCurrencyAccept(offers(null), {
        programId: 'p1',
        storedCurrency: 'THB',
        held: { currency: 'VND', kept: 'THB', since: '' },
        write: { currency: 'VND', max_cap: 15 },
      }),
    ).rejects.toMatchObject({
      response: { code: 'PARTNER_CURRENCY_NOT_HELD' },
      status: 409,
    });
  });
});

describe('partnerCurrencyAcceptedEntry', () => {
  it('names both cap currencies and the caps before and after, in the brand history', () => {
    const entry = partnerCurrencyAcceptedEntry({
      offerId: 'p1',
      before: {
        offer_name: 'Shop, TH',
        brand_id: '6720d0c0ffee00000000b441',
        currency: 'THB',
        max_cap: 500,
      },
      after: {
        offer_name: 'Shop, TH',
        brand_id: '6720d0c0ffee00000000b441',
        currency: 'VND',
        max_cap: 15,
      },
      held: { currency: 'VND', kept: 'THB', since: '' },
      actor: { id: 'a1', label: 'ops@gogocash.co' },
      geo: { markets: ['TH'] },
      now: new Date('2026-11-06T00:00:00Z'),
    });

    expect(entry).toMatchObject({
      action: 'offer.partner_currency.accepted',
      entity_id: 'p1',
      summary:
        'Accepted VND for Shop, TH: the caps were typed again in USD (they were in THB)',
      metadata: {
        markets: ['TH'],
        cap_currency_before: 'THB',
        cap_currency_after: 'USD',
        max_cap_before: 500,
        max_cap_after: 15,
        upsize_max_cap_before: null,
        upsize_max_cap_after: null,
        brand_id: '6720d0c0ffee00000000b441',
        subject_ids: ['6720d0c0ffee00000000b441'],
      },
    });
  });
});
