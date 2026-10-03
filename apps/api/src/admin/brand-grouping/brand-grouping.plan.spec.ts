import { Types } from 'mongoose';

import {
  planBrandGrouping,
  slugifyBrandName,
  type GroupingBrand,
  type GroupingOffer,
  type GroupingPlanInput,
} from './brand-grouping.plan';

const MEDIA = 'https://media.gogocash.co';

const CPS = new Types.ObjectId();
const KOL = new Types.ObjectId();
const SG = new Types.ObjectId();
const WORLD = new Types.ObjectId();
const VN_ONLY = new Types.ObjectId();
const MY_ONLY = new Types.ObjectId();
const OTHER_BRAND = new Types.ObjectId();
const SHOPEE = new Types.ObjectId();

function offer(patch: Partial<GroupingOffer> & { _id: Types.ObjectId }) {
  return {
    source: 'involve',
    countries_iso: ['TH'],
    ...patch,
  } as GroupingOffer;
}

const cps = offer({
  _id: CPS,
  offer_name: 'Shopee TH - CPS',
  offer_name_display: 'Shopee',
  commission_store: 1.4,
  extra_store: true,
  logo_desktop: `${MEDIA}/offers/shopee-cps.png`,
  banner: `${MEDIA}/banners/shopee-cps.jpg`,
});
const kol = offer({
  _id: KOL,
  offer_name: 'Shopee TH (KOL) - CPS',
  commission_store: 0.42,
  logo_desktop: `${MEDIA}/offers/shopee-kol.png`,
});
const sg = offer({
  _id: SG,
  offer_name: 'Shopee SG - CPS',
  countries_iso: ['SG'],
  commission_store: 2,
});
const world = offer({
  _id: WORLD,
  offer_name: 'Shopee Global',
  countries_iso: ['INTERNATIONAL'],
  commission_store: 3,
});

function input(patch: Partial<GroupingPlanInput> = {}): GroupingPlanInput {
  return {
    country: 'TH',
    offers: [cps, kol],
    missingIds: [],
    target: {
      kind: 'new',
      name: 'Shopee',
      slug: 'shopee',
      slugTakenBy: null,
    },
    currentBrands: new Map(),
    ...patch,
  };
}

describe('planBrandGrouping (#2875)', () => {
  it('given two loose Thai Shopee links and a new brand > then both join, and the first logo and cover become the brand’s', () => {
    const plan = planBrandGrouping(input());

    expect(plan.blockers).toEqual([]);
    expect(plan.join_brand).toBeNull();
    expect(plan.changes.link_offer_ids).toEqual([String(CPS), String(KOL)]);
    expect(plan.brand).toMatchObject({
      _id: null,
      is_new: true,
      name: 'Shopee',
      logo: `${MEDIA}/offers/shopee-cps.png`,
      cover: `${MEDIA}/banners/shopee-cps.jpg`,
      logo_offer_id: String(CPS),
      cover_offer_id: String(CPS),
    });
    expect(plan.changes.brand_media).toEqual({
      logo: { url: `${MEDIA}/offers/shopee-cps.png`, asset: undefined },
      banner: { url: `${MEDIA}/banners/shopee-cps.jpg`, asset: undefined },
    });
  });

  it('given grouping > then the preview shows what customers see before and after for each link', () => {
    const plan = planBrandGrouping(input());
    const kolRow = plan.links.find((l) => l.offer_id === String(KOL))!;

    expect(kolRow.before).toEqual({
      name: 'Shopee TH (KOL) - CPS',
      logo: `${MEDIA}/offers/shopee-kol.png`,
      cover: '',
      brand_id: null,
      brand_name: null,
    });
    expect(kolRow.after).toEqual({
      name: 'Shopee',
      logo: `${MEDIA}/offers/shopee-cps.png`,
      cover: `${MEDIA}/banners/shopee-cps.jpg`,
    });
  });

  it('given a picked logo from another link > then that link’s logo becomes the brand logo', () => {
    const plan = planBrandGrouping(input({ logoOfferId: String(KOL) }));

    expect(plan.brand.logo).toBe(`${MEDIA}/offers/shopee-kol.png`);
    expect(plan.brand.logo_offer_id).toBe(String(KOL));
  });

  it('given a picked cover from a link with no cover > then apply is blocked with the reason', () => {
    const plan = planBrandGrouping(input({ coverOfferId: String(KOL) }));

    expect(plan.blockers).toContain(
      "That link has no cover the app can show. Pick another link's cover.",
    );
    expect(plan.changes.link_offer_ids).toEqual([]);
  });

  it('given two live Thai links > then Thailand needs a main-link choice and the rate is not guessed', () => {
    const plan = planBrandGrouping(input());

    expect(plan.main_links).toEqual([
      {
        country: 'TH',
        offer_id: null,
        name: null,
        customer_rate: null,
        live_links: 2,
        needs_choice: true,
      },
    ]);
    expect(plan.warnings).toContain(
      'Some countries have two or more live links and no main link yet. Pick one on the brand page after grouping.',
    );
  });

  it('given one live link per country > then that link is the main link and its rate is the customer rate', () => {
    const plan = planBrandGrouping(
      input({ offers: [cps, { ...kol, disabled: true } as GroupingOffer] }),
    );

    expect(plan.main_links[0]).toMatchObject({
      country: 'TH',
      offer_id: String(CPS),
      customer_rate: 1.4,
      needs_choice: false,
    });
    expect(plan.warnings).toContain(
      'Some chosen links are not live. They join the brand but customers do not see them until they are switched on.',
    );
  });

  it('given a Top Brands link whose name changes > then the preview warns', () => {
    const plan = planBrandGrouping(
      input({
        target: {
          kind: 'new',
          name: 'Shopee Thailand',
          slug: 'shopee_thailand',
          slugTakenBy: null,
        },
      }),
    );

    expect(plan.warnings).toContain(
      'Top Brands will show "Shopee Thailand" instead of the link\'s own name.',
    );
  });

  it('given a worldwide link > then every market tab appears', () => {
    const plan = planBrandGrouping(input({ offers: [cps, world] }));

    expect(plan.markets.after).toEqual(['TH', 'SG', 'MY', 'ID', 'PH', 'VN']);
    expect(plan.warnings).toContain(
      'A worldwide link works in every market, so the brand page gets a tab for every market.',
    );
  });

  it('given a link that does not work in the chosen country > then apply is blocked', () => {
    const plan = planBrandGrouping(input({ offers: [cps, sg] }));

    expect(plan.blockers).toContain('Shopee SG - CPS does not work in TH.');
    expect(plan.changes.link_offer_ids).toEqual([]);
  });

  it('given a link already in another brand > then apply is blocked and names that brand', () => {
    const other = offer({
      _id: VN_ONLY,
      offer_name: 'Shopee Mall',
      brand_id: OTHER_BRAND,
    });
    const plan = planBrandGrouping(
      input({
        offers: [cps, other],
        currentBrands: new Map([
          [
            String(OTHER_BRAND),
            { _id: OTHER_BRAND, brand_name: 'Shopee Mall' } as GroupingBrand,
          ],
        ]),
      }),
    );

    expect(plan.blockers).toContain(
      'Shopee Mall already belongs to Shopee Mall. Take it out of that brand first.',
    );
  });

  it('given a new brand name that is already used > then apply is blocked and points to that brand', () => {
    const plan = planBrandGrouping(
      input({
        target: {
          kind: 'new',
          name: 'Shopee',
          slug: 'shopee',
          slugTakenBy: { _id: String(SHOPEE), name: 'Shopee' },
        },
      }),
    );

    expect(plan.blockers).toContain(
      'A brand called "Shopee" already exists. Join that brand instead of creating a second one.',
    );
    // The admin can join it in one step, even when it has no links here yet.
    expect(plan.join_brand).toEqual({ _id: String(SHOPEE), name: 'Shopee' });
  });

  it('given a new brand with one link > then apply is blocked', () => {
    const plan = planBrandGrouping(input({ offers: [cps] }));

    expect(plan.blockers).toEqual(['Pick at least two links to make a brand.']);
  });

  it('given a missing link id > then apply is blocked', () => {
    const plan = planBrandGrouping(input({ missingIds: ['abc'] }));

    expect(plan.blockers).toContain('Link abc was not found.');
  });

  describe('joining an existing brand', () => {
    const brand = {
      _id: SHOPEE,
      brand_name: 'Shopee',
      brand_slug: 'shopee',
      logo: `${MEDIA}/brands/shopee.png`,
      main_links: [{ country: 'TH', offer_id: CPS }],
    } as GroupingBrand;
    const member = { ...cps, brand_id: SHOPEE } as GroupingOffer;

    it('given a brand with its own logo and one member > then a new link joins, the brand logo stays, and the saved main link is kept', () => {
      const plan = planBrandGrouping(
        input({
          offers: [kol],
          target: { kind: 'existing', brand, members: [member] },
        }),
      );

      expect(plan.blockers).toEqual([]);
      expect(plan.changes.link_offer_ids).toEqual([String(KOL)]);
      expect(plan.changes.brand_media.logo).toBeUndefined();
      expect(plan.brand.logo).toBe(`${MEDIA}/brands/shopee.png`);
      expect(plan.main_links[0]).toMatchObject({
        country: 'TH',
        offer_id: String(CPS),
        customer_rate: 1.4,
      });
      expect(plan.markets).toEqual({ before: ['TH'], after: ['TH'] });
    });

    it('given every chosen link is already in the brand > then there is nothing to apply', () => {
      const plan = planBrandGrouping(
        input({
          offers: [member],
          target: { kind: 'existing', brand, members: [member] },
        }),
      );

      expect(plan.blockers).toEqual([
        'Every chosen link is already in this brand.',
      ]);
      expect(plan.links[0].already_in_brand).toBe(true);
    });

    it('given a Thai-only brand and a Malaysian link > then the link joins from Malaysia and each country keeps its own main link', () => {
      const my = offer({
        _id: MY_ONLY,
        offer_name: 'Shopee MY - CPS',
        countries_iso: ['MY'],
        commission_store: 2.5,
      });
      const plan = planBrandGrouping(
        input({
          country: 'MY',
          offers: [my],
          target: { kind: 'existing', brand, members: [member] },
        }),
      );

      expect(plan.blockers).toEqual([]);
      expect(plan.join_brand).toBeNull();
      expect(plan.changes.link_offer_ids).toEqual([String(MY_ONLY)]);
      expect(plan.markets).toEqual({ before: ['TH'], after: ['TH', 'MY'] });
      expect(plan.main_links).toEqual([
        expect.objectContaining({
          country: 'TH',
          offer_id: String(CPS),
          customer_rate: 1.4,
        }),
        expect.objectContaining({
          country: 'MY',
          offer_id: String(MY_ONLY),
          customer_rate: 2.5,
        }),
      ]);
    });

    it('given the brand is switched off > then apply is blocked', () => {
      const plan = planBrandGrouping(
        input({
          offers: [kol],
          target: {
            kind: 'existing',
            brand: { ...brand, disabled: true },
            members: [member],
          },
        }),
      );

      expect(plan.blockers).toContain(
        'Shopee is switched off. Switch it on before adding links.',
      );
    });
  });

  it('slugifies like the Brand create flow', () => {
    expect(slugifyBrandName('  Shopee Mall (TH) ')).toBe('shopee_mall_th');
    expect(slugifyBrandName('Café')).toBe('cafe');
  });
});
