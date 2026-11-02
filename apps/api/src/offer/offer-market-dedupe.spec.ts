import {
  type MarketDedupeCandidate,
  selectMarketDuplicateLosers,
} from './offer-market-dedupe';

let seq = 0;
function row(over: Partial<MarketDedupeCandidate>): MarketDedupeCandidate {
  seq += 1;
  return {
    _id: `offer-${seq}`,
    offer_id: 1000 + seq,
    merchant_id: 2000 + seq,
    source: 'involve',
    offer_name: '',
    offer_name_display: '',
    commission_store: 0,
    ...over,
  };
}

describe('selectMarketDuplicateLosers (#2839)', () => {
  it('returns nothing without a market: one list may span markets', () => {
    const a = row({ offer_name_display: 'Taobao' });
    const b = row({ offer_name_display: 'Taobao' });
    expect(selectMarketDuplicateLosers([a, b], undefined)).toEqual([]);
    expect(selectMarketDuplicateLosers([a, b], '')).toEqual([]);
  });

  it('leaves distinct shops alone', () => {
    const rows = [
      row({ offer_name: 'Shopee ID (General) - CPS' }),
      row({ offer_name: 'Shopee Food ID - CPS' }),
      row({ offer_name: 'Ringgit Plus Credit Card MY - CPL' }),
      row({ offer_name: 'Ringgit Plus Personal Loan MY - CPA' }),
    ];
    expect(selectMarketDuplicateLosers(rows, 'ID')).toEqual([]);
  });

  it('never groups rows with no name (offer 520)', () => {
    const rows = [row({}), row({})];
    expect(selectMarketDuplicateLosers(rows, 'TH')).toEqual([]);
  });

  // Production rows from #2839, 27 Sep 2026.
  it('Taobao: keeps the deeplinkable programme', () => {
    const deeplinkable = row({
      offer_id: 4028,
      offer_name_display: 'Taobao',
      offer_name: 'Taobao (Deeplinkable) - CPS',
      commission_store: 12.81,
    });
    const nonDeeplinkable = row({
      offer_id: 4729,
      offer_name_display: 'Taobao',
      offer_name: 'Taobao (Non-deeplinkable) - CPS',
      commission_store: 99,
    });
    expect(
      selectMarketDuplicateLosers([nonDeeplinkable, deeplinkable], 'MY'),
    ).toEqual([nonDeeplinkable._id]);
  });

  it('Shopee in TH: keeps the main programme over the KOL programme, even at a lower rate', () => {
    const main = row({
      offer_id: 5031,
      offer_name_display: 'Shopee',
      offer_name: 'Shopee TH - CPS',
      commission_store: 0.29,
    });
    const kol = row({
      offer_id: 5030,
      offer_name_display: 'Shopee TH (KOL) - CPS',
      offer_name: 'Shopee TH (KOL) - CPS',
      commission_store: 18.13,
    });
    expect(selectMarketDuplicateLosers([kol, main], 'TH')).toEqual([kol._id]);
  });

  it('Shopee in ID: keeps the general programme over the bonus programme', () => {
    const general = row({
      offer_id: 5052,
      offer_name_display: 'Shopee ID (General) - CPS',
      offer_name: 'Shopee ID (General) - CPS',
      commission_store: 0,
    });
    const bonus = row({
      offer_id: 4127,
      offer_name_display: 'Shopee Bonus ID (General) - CPS',
      offer_name: 'Shopee Bonus ID (General) - CPS',
      commission_store: 49,
    });
    expect(selectMarketDuplicateLosers([bonus, general], 'ID')).toEqual([
      bonus._id,
    ]);
  });

  it('Expedia in SG: keeps the SG programme over the MY programme', () => {
    const myProgramme = row({
      offer_id: 3719,
      offer_name_display: 'Expedia',
      offer_name: 'Expedia (MY) - CPS',
      commission_store: 2.69,
    });
    const sgProgramme = row({
      offer_id: 3721,
      offer_name_display: 'Expedia (SG) - CPS',
      offer_name: 'Expedia (SG) - CPS',
      commission_store: 2.69,
    });
    expect(
      selectMarketDuplicateLosers([myProgramme, sgProgramme], 'SG'),
    ).toEqual([myProgramme._id]);
  });

  it('Expedia in TH: keeps the TH programme, and matches a full country name', () => {
    const myProgramme = row({
      offer_name_display: 'Expedia',
      offer_name: 'Expedia (MY) - CPS',
    });
    const thProgramme = row({
      offer_name_display: 'Expedia',
      offer_name: 'Expedia (TH) - CPS',
    });
    expect(
      selectMarketDuplicateLosers([myProgramme, thProgramme], 'Thailand'),
    ).toEqual([myProgramme._id]);
  });

  it('an untagged programme beats one tagged for another market', () => {
    const untagged = row({ offer_name: 'Poplook' });
    const other = row({ offer_name: 'Poplook (MY)' });
    expect(selectMarketDuplicateLosers([other, untagged], 'SG')).toEqual([
      other._id,
    ]);
  });

  it('a mintable row beats one whose shop page would 404', () => {
    const manual = row({
      offer_name: 'Acme',
      source: 'manual',
      commission_store: 50,
    });
    const noMerchant = row({
      offer_name: 'Acme',
      merchant_id: 0,
      commission_store: 50,
    });
    const mintable = row({ offer_name: 'Acme', commission_store: 1 });
    expect(
      selectMarketDuplicateLosers([manual, noMerchant, mintable], 'TH').sort(),
    ).toEqual([manual._id, noMerchant._id].sort());
  });

  it('a row grouped under an enabled Brand wins, and groups by the Brand name', () => {
    const grouped = row({
      offer_name: 'Adidas TH - CPS',
      brand_id: 'brand-adidas',
      commission_store: 1,
    });
    const loose = row({ offer_name: 'adidas', commission_store: 9 });
    const brands = new Map([['brand-adidas', { brand_name: 'Adidas' }]]);
    expect(selectMarketDuplicateLosers([loose, grouped], 'TH', brands)).toEqual(
      [loose._id],
    );
  });

  it('a brand_id without an enabled Brand counts as ungrouped', () => {
    const staleLink = row({
      offer_name: 'Acme',
      brand_id: 'brand-gone',
      commission_store: 1,
    });
    const other = row({ offer_name: 'Acme', commission_store: 2 });
    expect(selectMarketDuplicateLosers([staleLink, other], 'TH')).toEqual([
      staleLink._id,
    ]);
  });

  it('then the admin-set display name, then the higher rate', () => {
    const curated = row({
      offer_name_display: 'Acme',
      offer_name: 'Acme - CPS',
      commission_store: 1,
    });
    const raw = row({ offer_name: 'Acme - CPA', commission_store: 5 });
    expect(selectMarketDuplicateLosers([raw, curated], 'TH')).toEqual([
      raw._id,
    ]);

    const low = row({ offer_name: 'Beta - CPS', commission_store: '2.5' });
    const high = row({ offer_name: 'Beta - CPA', commission_store: 3 });
    expect(selectMarketDuplicateLosers([low, high], 'TH')).toEqual([low._id]);
  });

  it('breaks a full tie on the lowest offer_id, whatever the input order', () => {
    const a = row({ offer_id: 20, offer_name: 'Gamma' });
    const b = row({ offer_id: 10, offer_name: 'Gamma' });
    expect(selectMarketDuplicateLosers([a, b], 'TH')).toEqual([a._id]);
    expect(selectMarketDuplicateLosers([b, a], 'TH')).toEqual([a._id]);
  });

  it('groups names case-insensitively', () => {
    const a = row({ offer_id: 1, offer_name: 'XP-PEN SG - CPS' });
    const b = row({ offer_id: 2, offer_name: 'xp-pen' });
    expect(selectMarketDuplicateLosers([a, b], 'SG')).toEqual([b._id]);
  });
});

// The brand's main link in a market is the link members are tracked through
// there (the admin brand page's pick). The dedupe must never hide it.
describe('selectMarketDuplicateLosers: brand main links', () => {
  function shopeeTh() {
    const main = row({
      offer_id: 5031,
      brand_id: 'brand-shopee',
      offer_name: 'Shopee TH - CPS',
      commission_store: 0.29,
    });
    const kol = row({
      offer_id: 5030,
      brand_id: 'brand-shopee',
      offer_name: 'Shopee TH (KOL) - CPS',
      commission_store: 18.13,
    });
    return { main, kol };
  }

  function brandWith(
    mainLinks: Array<{ country: string; offer_id: unknown; set_at?: Date }>,
  ) {
    return new Map([
      ['brand-shopee', { brand_name: 'Shopee', main_links: mainLinks }],
    ]);
  }

  it('keeps the main link picked for this market even when another link ranks higher', () => {
    const { main, kol } = shopeeTh();
    const brands = brandWith([{ country: 'TH', offer_id: kol._id }]);
    expect(selectMarketDuplicateLosers([main, kol], 'TH', brands)).toEqual([
      main._id,
    ]);
  });

  it('uses the pick from the All tab when the market has no pick of its own', () => {
    const { main, kol } = shopeeTh();
    const brands = brandWith([{ country: 'ALL', offer_id: kol._id }]);
    expect(selectMarketDuplicateLosers([main, kol], 'TH', brands)).toEqual([
      main._id,
    ]);
  });

  it("prefers the market's own pick over the All-tab pick", () => {
    const { main, kol } = shopeeTh();
    const brands = brandWith([
      { country: 'ALL', offer_id: kol._id },
      { country: 'TH', offer_id: main._id },
    ]);
    expect(selectMarketDuplicateLosers([main, kol], 'TH', brands)).toEqual([
      kol._id,
    ]);
  });

  it('falls back to the All-tab pick when the own pick is not in this list', () => {
    const { main, kol } = shopeeTh();
    const brands = brandWith([
      { country: 'TH', offer_id: 'offer-switched-off' },
      { country: 'ALL', offer_id: kol._id },
    ]);
    expect(selectMarketDuplicateLosers([main, kol], 'TH', brands)).toEqual([
      main._id,
    ]);
  });

  it('reads the latest save when one market has two picks', () => {
    const { main, kol } = shopeeTh();
    const brands = brandWith([
      { country: 'TH', offer_id: main._id, set_at: new Date('2026-10-01') },
      { country: 'TH', offer_id: kol._id, set_at: new Date('2026-10-02') },
    ]);
    expect(selectMarketDuplicateLosers([kol, main], 'TH', brands)).toEqual([
      main._id,
    ]);
  });

  it('ignores a pick made for another market', () => {
    const { main, kol } = shopeeTh();
    const brands = brandWith([{ country: 'MY', offer_id: kol._id }]);
    expect(selectMarketDuplicateLosers([main, kol], 'TH', brands)).toEqual([
      kol._id,
    ]);
  });

  it('ignores a pick whose link is no longer in that brand', () => {
    const { main } = shopeeTh();
    const moved = row({
      offer_id: 5030,
      brand_id: 'brand-other',
      offer_name: 'Shopee TH (KOL) - CPS',
      commission_store: 18.13,
    });
    const brands = brandWith([{ country: 'TH', offer_id: moved._id }]);
    expect(selectMarketDuplicateLosers([main, moved], 'TH', brands)).toEqual([
      moved._id,
    ]);
  });

  it('never hides either of two main links that share a name', () => {
    const a = row({ offer_name: 'Acme', brand_id: 'brand-a' });
    const b = row({ offer_name: 'Acme TH - CPS', brand_id: 'brand-b' });
    const loose = row({ offer_name: 'Acme', commission_store: 99 });
    const brands = new Map([
      [
        'brand-a',
        {
          brand_name: 'Acme',
          main_links: [{ country: 'TH', offer_id: a._id }],
        },
      ],
      [
        'brand-b',
        {
          brand_name: 'Acme',
          main_links: [{ country: 'ALL', offer_id: b._id }],
        },
      ],
    ]);
    expect(selectMarketDuplicateLosers([loose, a, b], 'TH', brands)).toEqual([
      loose._id,
    ]);
  });

  it('does not protect a main link that cannot be tracked (manual link)', () => {
    const { main } = shopeeTh();
    const manual = row({
      brand_id: 'brand-shopee',
      source: 'manual',
      offer_name: 'Shopee',
    });
    const brands = brandWith([{ country: 'TH', offer_id: manual._id }]);
    expect(selectMarketDuplicateLosers([manual, main], 'TH', brands)).toEqual([
      manual._id,
    ]);
  });

  it('a switched-off brand (absent from the map) protects nothing', () => {
    const { main, kol } = shopeeTh();
    expect(selectMarketDuplicateLosers([main, kol], 'TH', new Map())).toEqual([
      kol._id,
    ]);
  });
});

// #4537: once an admin saved a market's program order on the brand page,
// members get the first program in it that can serve (live, taps working,
// "Partner allows cashback" answered Yes), so that card is the one kept.
describe('selectMarketDuplicateLosers: the saved program order (#4537)', () => {
  function shopeeTh() {
    const main = row({
      offer_id: 5031,
      brand_id: 'brand-shopee',
      offer_name: 'Shopee TH - CPS',
      commission_store: 0.29,
      cashback_allowed: true,
    });
    const kol = row({
      offer_id: 5030,
      brand_id: 'brand-shopee',
      offer_name: 'Shopee TH (KOL) - CPS',
      commission_store: 18.13,
      cashback_allowed: true,
    });
    return { main, kol };
  }

  function brandWith(
    programOrders: Array<{ country: string; offer_ids: unknown[] }>,
    mainLinks: Array<{ country: string; offer_id: unknown }> = [],
  ) {
    return new Map([
      [
        'brand-shopee',
        {
          brand_name: 'Shopee',
          main_links: mainLinks,
          program_orders: programOrders,
        },
      ],
    ]);
  }

  it('keeps the Primary of the saved order', () => {
    const { main, kol } = shopeeTh();
    const brands = brandWith([
      { country: 'TH', offer_ids: [kol._id, main._id] },
    ]);
    expect(selectMarketDuplicateLosers([main, kol], 'TH', brands)).toEqual([
      main._id,
    ]);
  });

  it('keeps the new Primary’s card when the Primary is paused: the next live program in the order took over', () => {
    const { main, kol } = shopeeTh();
    // The paused Primary is not in the live list at all.
    const brands = brandWith(
      [{ country: 'TH', offer_ids: ['offer-paused', kol._id, main._id] }],
      [{ country: 'TH', offer_id: 'offer-paused' }],
    );
    expect(selectMarketDuplicateLosers([main, kol], 'TH', brands)).toEqual([
      main._id,
    ]);
  });

  it('skips a Primary whose taps fail', () => {
    const { main, kol } = shopeeTh();
    const failing = { ...main, consecutive_mint_failures: 10 };
    const brands = brandWith([
      { country: 'TH', offer_ids: [failing._id, kol._id] },
    ]);
    expect(selectMarketDuplicateLosers([failing, kol], 'TH', brands)).toEqual([
      failing._id,
    ]);
  });

  it('gives the Primary back once the taps circuit cooldown has passed (#4537 review)', () => {
    const { main, kol } = shopeeTh();
    const now = new Date('2026-11-02T12:00:00.000Z');
    const brands = brandWith([
      { country: 'TH', offer_ids: [main._id, kol._id] },
    ]);
    const failing = (at: string) => ({
      ...main,
      consecutive_mint_failures: 12,
      mint_circuit_last_failure_at: new Date(at),
    });
    // Within the 6-hour cooldown the 2nd takes over.
    expect(
      selectMarketDuplicateLosers(
        [failing('2026-11-02T07:00:00.000Z'), kol],
        'TH',
        brands,
        now,
      ),
    ).toEqual([main._id]);
    // After it, the circuit lets a trial tap through: the Primary serves.
    expect(
      selectMarketDuplicateLosers(
        [failing('2026-01-01T00:00:00.000Z'), kol],
        'TH',
        brands,
        now,
      ),
    ).toEqual([kol._id]);
  });

  it('reads the latest order saved for the market, wherever it sits in the list', () => {
    const { main, kol } = shopeeTh();
    const at = (iso: string) => new Date(iso);
    const brands = new Map([
      [
        'brand-shopee',
        {
          brand_name: 'Shopee',
          program_orders: [
            {
              country: 'TH',
              offer_ids: [kol._id, main._id],
              set_at: at('2026-10-01T00:00:00Z'),
            },
            {
              country: 'TH',
              offer_ids: [main._id, kol._id],
              set_at: at('2026-10-03T00:00:00Z'),
            },
            {
              country: 'TH',
              offer_ids: [kol._id, main._id],
              set_at: at('2026-10-02T00:00:00Z'),
            },
          ],
        },
      ],
    ]);
    expect(selectMarketDuplicateLosers([main, kol], 'TH', brands)).toEqual([
      kol._id,
    ]);
  });

  it('skips a program with no "Partner allows cashback" answer', () => {
    const { main, kol } = shopeeTh();
    const unanswered = { ...kol, cashback_allowed: null };
    const brands = brandWith([
      { country: 'TH', offer_ids: ['offer-paused', unanswered._id, main._id] },
    ]);
    expect(
      selectMarketDuplicateLosers([main, unanswered], 'TH', brands),
    ).toEqual([unanswered._id]);
  });

  it('follows the saved order over an older main-link pick', () => {
    const { main, kol } = shopeeTh();
    const brands = brandWith(
      [{ country: 'TH', offer_ids: [kol._id, main._id] }],
      [{ country: 'TH', offer_id: main._id }],
    );
    expect(selectMarketDuplicateLosers([main, kol], 'TH', brands)).toEqual([
      main._id,
    ]);
  });

  it('puts a program that joined since the save last, best rate first', () => {
    const { main, kol } = shopeeTh();
    const brands = brandWith([{ country: 'TH', offer_ids: ['offer-paused'] }]);
    expect(selectMarketDuplicateLosers([main, kol], 'TH', brands)).toEqual([
      main._id,
    ]);
  });

  it('ignores an order saved for another market', () => {
    const { main, kol } = shopeeTh();
    const brands = brandWith([
      { country: 'MY', offer_ids: [kol._id, main._id] },
    ]);
    expect(selectMarketDuplicateLosers([main, kol], 'TH', brands)).toEqual([
      kol._id,
    ]);
  });

  it('protects nothing when no program in the order can serve', () => {
    const { main, kol } = shopeeTh();
    const rows = [
      { ...main, cashback_allowed: null },
      { ...kol, cashback_allowed: null },
    ];
    const brands = brandWith([
      { country: 'TH', offer_ids: [kol._id, 'offer-paused'] },
    ]);
    expect(selectMarketDuplicateLosers(rows, 'TH', brands)).toEqual([kol._id]);
  });
});
