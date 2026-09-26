import {
  claimTapWindow,
  fillFromCustomerPick,
  partnerLabel,
  partnerOfferId,
  resolvePartnerTracking,
  shopKey,
  type ClaimTap,
} from './missing-order-partner-tracking';

const SHOPEE_CPS = {
  offer_id: 5031,
  source: 'involve',
  offer_name: 'Shopee TH - CPS',
  offer_name_display: 'Shopee',
};
const SHOPEE_KOL = {
  offer_id: 5030,
  source: 'involve',
  offer_name: 'Shopee TH (KOL) - CPS',
  offer_name_display: 'Shopee TH (KOL) - CPS',
};

function tap(offer: ClaimTap['offer'], iso: string): ClaimTap {
  return { offer, at: new Date(iso) };
}

describe('resolvePartnerTracking', () => {
  it('given taps on one programme > then names its partner, programme and latest tap', () => {
    const result = resolvePartnerTracking([
      tap(SHOPEE_CPS, '2026-09-16T03:00:00.000Z'),
      tap(SHOPEE_CPS, '2026-09-18T07:03:00.000Z'),
    ]);

    expect(result).toEqual({
      found: true,
      partnerFrom: 'last_tap',
      partner: 'Involve Asia',
      partnerSource: 'involve',
      programme: 'Shopee TH - CPS',
      providerOfferId: 5031,
      lastTapAt: '2026-09-18T07:03:00.000Z',
      tapCount: 2,
      programmeTaps: [
        {
          partner: 'Involve Asia',
          programme: 'Shopee TH - CPS',
          lastTapAt: '2026-09-18T07:03:00.000Z',
        },
      ],
    });
  });

  it('given taps on two programmes > then the most recent tap decides the programme', () => {
    const result = resolvePartnerTracking([
      tap(SHOPEE_CPS, '2026-09-18T07:03:00.000Z'),
      tap(SHOPEE_KOL, '2026-09-17T13:41:00.000Z'),
    ]);

    expect(result.programme).toBe('Shopee TH - CPS');
    expect(result.providerOfferId).toBe(5031);
    expect(result.tapCount).toBe(2);
    expect(result.programmeTaps).toEqual([
      {
        partner: 'Involve Asia',
        programme: 'Shopee TH (KOL) - CPS',
        lastTapAt: '2026-09-17T13:41:00.000Z',
      },
      {
        partner: 'Involve Asia',
        programme: 'Shopee TH - CPS',
        lastTapAt: '2026-09-18T07:03:00.000Z',
      },
    ]);
  });

  it('given no taps > then reports nothing found', () => {
    expect(resolvePartnerTracking([])).toEqual({
      found: false,
      partnerFrom: null,
      partner: null,
      partnerSource: null,
      programme: null,
      providerOfferId: null,
      lastTapAt: null,
      tapCount: 0,
      programmeTaps: [],
    });
  });
});

describe('fillFromCustomerPick', () => {
  it('given no tap > then takes partner and programme from the programme the customer picked', () => {
    const result = fillFromCustomerPick(resolvePartnerTracking([]), SHOPEE_CPS);

    expect(result).toEqual({
      found: false,
      partnerFrom: 'customer_pick',
      partner: 'Involve Asia',
      partnerSource: 'involve',
      programme: 'Shopee TH - CPS',
      providerOfferId: 5031,
      lastTapAt: null,
      tapCount: 0,
      programmeTaps: [],
    });
  });

  it('given a tap > then keeps what the last tap says', () => {
    const traced = resolvePartnerTracking([
      tap(SHOPEE_KOL, '2026-09-17T13:41:00.000Z'),
    ]);

    expect(fillFromCustomerPick(traced, SHOPEE_CPS)).toEqual(traced);
  });

  it('given no tap and no picked programme > then stays empty', () => {
    const empty = resolvePartnerTracking([]);

    expect(fillFromCustomerPick(empty, null)).toEqual(empty);
  });
});

describe('partnerLabel', () => {
  it('given each network source > then returns the partner name admins know', () => {
    expect(partnerLabel({ source: 'involve' })).toBe('Involve Asia');
    expect(partnerLabel({ source: 'accesstrade' })).toBe('AccessTrade');
    expect(partnerLabel({ source: 'optimise' })).toBe('Optimise');
    expect(partnerLabel({ source: 'impact' })).toBe('Impact');
  });

  it('given a re-homed offer > then the affiliate network wins over the import source', () => {
    expect(
      partnerLabel({ source: 'involve', affiliate_network_id: 'accesstrade' }),
    ).toBe('AccessTrade');
  });

  it('given a manual offer > then it is the Involve Asia link it activates', () => {
    expect(partnerLabel({ source: 'manual' })).toBe('Involve Asia');
  });
});

describe('partnerOfferId', () => {
  it('given a manual offer > then returns the provider offer id, never the synthetic one', () => {
    expect(
      partnerOfferId({
        source: 'manual',
        offer_id: 900001,
        provider_offer_id: 5031,
      }),
    ).toBe(5031);
  });

  it('given a network offer > then returns its own offer id', () => {
    expect(partnerOfferId(SHOPEE_CPS)).toBe(5031);
  });
});

describe('shopKey', () => {
  it('given two Shopee programmes with different names > then both key to shopee', () => {
    expect(shopKey(SHOPEE_CPS)).toBe('shopee');
    expect(shopKey(SHOPEE_KOL)).toBe('shopee');
  });

  it('given a domain-style name > then keys on the first word', () => {
    expect(shopKey({ offer_name: 'Lazada.co.th - Online shopping' })).toBe(
      'lazada',
    );
  });

  it('given no usable name > then returns an empty key', () => {
    expect(shopKey({ offer_name: '  ' })).toBe('');
  });
});

describe('claimTapWindow', () => {
  it('given a purchase day and a 30-day window > then covers the 30 Thai days before through the end of that Thai day', () => {
    const window = claimTapWindow(new Date('2026-09-18T00:00:00.000Z'), 30);

    // Midnight in Bangkok (UTC+7) is 17:00 UTC the evening before.
    expect(window.from.toISOString()).toBe('2026-08-18T17:00:00.000Z');
    expect(window.to.toISOString()).toBe('2026-09-18T17:00:00.000Z');
  });
});
