import { multiLinkBrands, type MultiLinkCandidate } from './multi-link-brands';

const SHOPEE = 'brand-shopee';
const LAZADA = 'brand-lazada';

let seq = 0;
function offer(overrides: Partial<MultiLinkCandidate>): MultiLinkCandidate {
  seq += 1;
  return {
    _id: `offer-${seq}`,
    brand_id: SHOPEE,
    source: 'involve',
    offer_id: 1000 + seq,
    offer_name: `Shop ${seq} - CPS`,
    offer_name_display: `Shop ${seq}`,
    countries_iso: ['TH'],
    disabled: false,
    ...overrides,
  };
}

const ids = (groups: ReturnType<typeof multiLinkBrands>) =>
  groups.map((group) => group.offers.map((o) => o._id).sort());

describe('multiLinkBrands', () => {
  it('given one live link per brand > then finds no multi-link brand', () => {
    expect(multiLinkBrands([offer({}), offer({ brand_id: LAZADA })])).toEqual(
      [],
    );
  });

  it('given two live links of one brand in one country > then groups them under the brand', () => {
    const cps = offer({ offer_name: 'Shopee TH - CPS' });
    const kol = offer({ offer_name: 'Shopee TH (KOL) - CPS' });

    const groups = multiLinkBrands([cps, kol]);

    expect(ids(groups)).toEqual([[cps._id, kol._id].sort()]);
    expect(groups[0]).toMatchObject({ brand_id: SHOPEE, country: 'TH' });
  });

  it('given links that are not grouped into a brand > then leaves them to the monthly sync', () => {
    // No brand page, so no main link to choose between.
    const a = offer({ brand_id: undefined, offer_name: 'Shopee' });
    const b = offer({ brand_id: null, offer_name: 'Shopee' });

    expect(multiLinkBrands([a, b])).toEqual([]);
  });

  it('given links of two different brands > then never groups them, whatever their names', () => {
    const a = offer({ brand_id: SHOPEE, offer_name: 'Shopee' });
    const b = offer({ brand_id: LAZADA, offer_name: 'Shopee' });

    expect(multiLinkBrands([a, b])).toEqual([]);
  });

  it('given the same brand in two different countries > then does not group them', () => {
    const th = offer({ countries_iso: ['TH'] });
    const sg = offer({ countries_iso: ['SG'] });

    expect(multiLinkBrands([th, sg])).toEqual([]);
  });

  it('given a second link that is switched off > then does not count it', () => {
    expect(multiLinkBrands([offer({}), offer({ disabled: true })])).toEqual([]);
  });

  it('given a second link the system hid (partner unavailable) > then does not count it', () => {
    expect(
      multiLinkBrands([
        offer({}),
        offer({ partner_availability: 'unavailable' }),
      ]),
    ).toEqual([]);
  });

  it('given a second link that is rejected or still waiting for review > then does not count it', () => {
    expect(
      multiLinkBrands([
        offer({}),
        offer({ status: 'rejected' }),
        offer({ status: 'pending_review' }),
      ]),
    ).toEqual([]);
  });

  // #2874: a programme the partner forbids cashback on can never be picked.
  it('given a second link the partner does not allow cashback on > then does not count or refresh it', () => {
    const allowed = offer({});
    const kol5030 = offer({ offer_id: 5030, cashback_allowed: false });

    expect(multiLinkBrands([allowed, kol5030])).toEqual([]);

    const third = offer({ cashback_allowed: true });
    const groups = multiLinkBrands([allowed, kol5030, third]);
    expect(ids(groups)).toEqual([[allowed._id, third._id].sort()]);
  });

  it('given a link we keep ourselves (not from a partner) > then leaves it out', () => {
    expect(multiLinkBrands([offer({}), offer({ source: 'manual' })])).toEqual(
      [],
    );
  });

  it('given two partners for one brand > then groups across partners', () => {
    const involve = offer({ brand_id: LAZADA });
    const accesstrade = offer({ brand_id: LAZADA, source: 'accesstrade' });

    expect(ids(multiLinkBrands([involve, accesstrade]))).toEqual([
      [involve._id, accesstrade._id].sort(),
    ]);
  });

  it('given a link with no country codes > then reads its country name text', () => {
    const a = offer({ countries_iso: undefined, countries: 'Thailand' });
    const b = offer({});

    const groups = multiLinkBrands([a, b]);

    expect(ids(groups)).toEqual([[a._id, b._id].sort()]);
    expect(groups[0].country).toBe('TH');
  });

  // The brand page shows a worldwide link under every market tab (#728), so in
  // each market it competes with that market's own links.
  it('given a worldwide link and a Thailand link of one brand > then groups them in Thailand only', () => {
    const th = offer({});
    const worldwide = offer({ countries_iso: ['INTERNATIONAL'] });

    const groups = multiLinkBrands([th, worldwide]);

    expect(groups.map((g) => g.country)).toEqual(['TH']);
    expect(ids(groups)).toEqual([[th._id, worldwide._id].sort()]);
  });

  it('given a GLOBAL-tagged or is_global link > then treats it as worldwide too', () => {
    const th = offer({});
    const global = offer({ countries_iso: ['GLOBAL'] });
    const flagged = offer({
      countries_iso: [],
      countries: '',
      is_global: true,
    });

    const groups = multiLinkBrands([th, global, flagged]);

    expect(ids(groups.filter((g) => g.country === 'TH'))).toEqual([
      [th._id, global._id, flagged._id].sort(),
    ]);
    // The two worldwide links are also the choice in every other market tab.
    expect(
      ids(groups.filter((g) => g.country !== 'TH')).every(
        (pair) => pair.join() === [global._id, flagged._id].sort().join(),
      ),
    ).toBe(true);
  });

  it('given a worldwide link > then joins each market that has a link of the brand', () => {
    const th = offer({ countries_iso: ['TH'] });
    const sg = offer({ countries_iso: ['SG'] });
    const worldwide = offer({ countries_iso: ['INTERNATIONAL'] });

    const groups = multiLinkBrands([th, sg, worldwide]);

    expect(groups.map((g) => g.country)).toEqual(['SG', 'TH']);
    expect(ids(groups)).toEqual([
      [sg._id, worldwide._id].sort(),
      [th._id, worldwide._id].sort(),
    ]);
  });

  it('given two worldwide links > then each market tab of the brand page is a choice', () => {
    const a = offer({ countries_iso: ['INTERNATIONAL'] });
    const b = offer({ countries_iso: ['GLOBAL'] });

    const groups = multiLinkBrands([a, b]);

    expect(groups.map((g) => g.country)).toEqual([
      'ID',
      'MY',
      'PH',
      'SG',
      'TH',
      'VN',
    ]);
    expect(new Set(ids(groups).map((pair) => pair.join()))).toEqual(
      new Set([[a._id, b._id].sort().join()]),
    );
  });
});
