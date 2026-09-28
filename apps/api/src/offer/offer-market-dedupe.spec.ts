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
