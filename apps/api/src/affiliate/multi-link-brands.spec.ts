import { multiLinkBrands, type MultiLinkCandidate } from './multi-link-brands';

let seq = 0;
function offer(overrides: Partial<MultiLinkCandidate>): MultiLinkCandidate {
  seq += 1;
  return {
    _id: `offer-${seq}`,
    source: 'involve',
    offer_id: 1000 + seq,
    offer_name: `Shop ${seq} - CPS`,
    offer_name_display: `Shop ${seq}`,
    merchant_domains: [`shop${seq}.example`],
    countries_iso: ['TH'],
    disabled: false,
    ...overrides,
  };
}

const ids = (groups: ReturnType<typeof multiLinkBrands>) =>
  groups.map((group) => group.offers.map((o) => o._id).sort());

describe('multiLinkBrands', () => {
  it('given one live link per shop > then finds no multi-link brand', () => {
    expect(multiLinkBrands([offer({}), offer({})])).toEqual([]);
  });

  it('given two live links to the same shop domain in one country > then groups them', () => {
    const cps = offer({
      offer_name_display: 'Shopee',
      merchant_domains: ['shopee.co.th'],
    });
    const kol = offer({
      offer_name_display: 'Shopee TH (KOL) - CPS',
      merchant_domains: ['https://www.Shopee.co.th/'],
    });

    const groups = multiLinkBrands([cps, kol]);

    expect(ids(groups)).toEqual([[cps._id, kol._id].sort()]);
    expect(groups[0].country).toBe('TH');
  });

  it('given the same shop name with different programme labels > then groups them', () => {
    const cps = offer({
      offer_name_display: 'Shopee',
      merchant_domains: [],
    });
    const kol = offer({
      offer_name_display: 'Shopee TH (KOL) - CPS',
      merchant_domains: [],
    });

    expect(ids(multiLinkBrands([cps, kol]))).toEqual([
      [cps._id, kol._id].sort(),
    ]);
  });

  it('given the same shop in two different countries > then does not group them', () => {
    const th = offer({
      offer_name_display: 'Shopee',
      merchant_domains: ['shopee.com'],
      countries_iso: ['TH'],
    });
    const sg = offer({
      offer_name_display: 'Shopee',
      merchant_domains: ['shopee.com'],
      countries_iso: ['SG'],
    });

    expect(multiLinkBrands([th, sg])).toEqual([]);
  });

  it('given a second link that is switched off > then does not count it', () => {
    const live = offer({ merchant_domains: ['taobao.com'] });
    const off = offer({ merchant_domains: ['taobao.com'], disabled: true });

    expect(multiLinkBrands([live, off])).toEqual([]);
  });

  it('given a second link the system hid (partner unavailable) > then does not count it', () => {
    const live = offer({ merchant_domains: ['shopee.co.th'] });
    const hidden = offer({
      merchant_domains: ['shopee.co.th'],
      partner_availability: 'unavailable',
    });

    expect(multiLinkBrands([live, hidden])).toEqual([]);
  });

  it('given a second link that is rejected or still waiting for review > then does not count it', () => {
    const live = offer({ merchant_domains: ['shopee.co.th'] });
    const rejected = offer({
      merchant_domains: ['shopee.co.th'],
      status: 'rejected',
    });
    const pending = offer({
      merchant_domains: ['shopee.co.th'],
      status: 'pending_review',
    });

    expect(multiLinkBrands([live, rejected, pending])).toEqual([]);
  });

  it('given a link we keep ourselves (not from a partner) > then leaves it out', () => {
    const partner = offer({ merchant_domains: ['lazada.co.th'] });
    const manual = offer({
      source: 'manual',
      merchant_domains: ['lazada.co.th'],
    });

    expect(multiLinkBrands([partner, manual])).toEqual([]);
  });

  it('given two partners for one shop > then groups across partners', () => {
    const involve = offer({ merchant_domains: ['lazada.co.th'] });
    const accesstrade = offer({
      source: 'accesstrade',
      merchant_domains: ['lazada.co.th'],
    });

    expect(ids(multiLinkBrands([involve, accesstrade]))).toEqual([
      [involve._id, accesstrade._id].sort(),
    ]);
  });

  it('given A shares a domain with B and B shares a name with C > then one brand of three', () => {
    const a = offer({
      offer_name_display: 'Shopee KOL',
      merchant_domains: ['shopee.co.th'],
    });
    const b = offer({
      offer_name_display: 'Shopee',
      merchant_domains: ['shopee.co.th'],
    });
    const c = offer({ offer_name_display: 'Shopee', merchant_domains: [] });

    expect(ids(multiLinkBrands([a, b, c]))).toEqual([
      [a._id, b._id, c._id].sort(),
    ]);
  });

  it('given a link with no country codes > then reads its country name text', () => {
    const a = offer({
      countries_iso: undefined,
      countries: 'Thailand',
      merchant_domains: ['ktc.co.th'],
    });
    const b = offer({ merchant_domains: ['ktc.co.th'] });

    expect(ids(multiLinkBrands([a, b]))).toEqual([[a._id, b._id].sort()]);
  });

  // #2881 gap 5 — the shop list shows an INTERNATIONAL / GLOBAL link in every
  // market (#728), so in each market it competes with that market's own links.
  it('given a worldwide link and a Thailand link to one shop > then groups them in Thailand', () => {
    const th = offer({ merchant_domains: ['expedia.com'] });
    const worldwide = offer({
      merchant_domains: ['expedia.com'],
      countries_iso: ['INTERNATIONAL'],
    });

    const groups = multiLinkBrands([th, worldwide]);

    expect(ids(groups)).toEqual([[th._id, worldwide._id].sort()]);
    expect(groups[0].country).toBe('TH');
  });

  it('given a GLOBAL-tagged or is_global link > then treats it as worldwide too', () => {
    const th = offer({ merchant_domains: ['hotels.com'] });
    const global = offer({
      merchant_domains: ['hotels.com'],
      countries_iso: ['GLOBAL'],
    });
    const flagged = offer({
      merchant_domains: ['hotels.com'],
      countries_iso: [],
      countries: '',
      is_global: true,
    });

    expect(ids(multiLinkBrands([th, global, flagged]))).toEqual([
      [th._id, global._id, flagged._id].sort(),
    ]);
  });

  it('given a worldwide link > then joins each market that has a link to the shop', () => {
    const th = offer({
      merchant_domains: ['agoda.com'],
      countries_iso: ['TH'],
    });
    const sg = offer({
      merchant_domains: ['agoda.com'],
      countries_iso: ['SG'],
    });
    const worldwide = offer({
      merchant_domains: ['agoda.com'],
      countries_iso: ['INTERNATIONAL'],
    });

    const groups = multiLinkBrands([th, sg, worldwide]);

    expect(groups.map((g) => g.country)).toEqual(['SG', 'TH']);
    expect(ids(groups)).toEqual([
      [sg._id, worldwide._id].sort(),
      [th._id, worldwide._id].sort(),
    ]);
  });

  it('given two worldwide links and no market link > then one worldwide brand, not one per market', () => {
    const unrelatedTh = offer({ merchant_domains: ['ktc.co.th'] });
    const a = offer({
      merchant_domains: ['trip.com'],
      countries_iso: ['INTERNATIONAL'],
    });
    const b = offer({
      merchant_domains: ['trip.com'],
      countries_iso: ['GLOBAL'],
    });

    const groups = multiLinkBrands([unrelatedTh, a, b]);

    expect(groups.map((g) => g.country)).toEqual(['INTERNATIONAL']);
    expect(ids(groups)).toEqual([[a._id, b._id].sort()]);
  });
});
