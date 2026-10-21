import { Types } from 'mongoose';

import {
  planXtraImport,
  type ExistingShopLink,
  type XtraImportProgramme,
  type XtraShopSource,
} from './shop-link-xtra-import.plan';

const NOW = new Date('2026-09-29T00:00:00Z');

const SHOPEE_TH = new Types.ObjectId();
const SHOPEE_TH_OFF = new Types.ObjectId();
const SHOPEE_TH_NO_DOMAINS = new Types.ObjectId();
const SHOPEE_SG = new Types.ObjectId();
const SHOPEE_TH_NO_CASHBACK = new Types.ObjectId();

const PROGRAMMES = new Map<string, XtraImportProgramme>(
  [
    {
      _id: SHOPEE_TH,
      offer_name: 'Shopee TH - CPS',
      source: 'involve',
      countries_iso: ['TH'],
      merchant_domains: ['shopee.co.th'],
    },
    {
      _id: SHOPEE_TH_OFF,
      offer_name: 'Shopee TH (old)',
      source: 'involve',
      countries_iso: ['TH'],
      merchant_domains: ['shopee.co.th'],
      disabled: true,
    },
    {
      _id: SHOPEE_TH_NO_DOMAINS,
      offer_name: 'Shopee TH (KOL) - CPS',
      source: 'involve',
      countries_iso: ['TH'],
    },
    {
      _id: SHOPEE_SG,
      offer_name: 'Shopee SG - CPS',
      source: 'involve',
      countries_iso: ['SG'],
      merchant_domains: ['shopee.sg'],
    },
    {
      _id: SHOPEE_TH_NO_CASHBACK,
      offer_name: 'Shopee TH - KOL',
      source: 'involve',
      countries_iso: ['TH'],
      merchant_domains: ['shopee.co.th'],
      cashback_allowed: false,
    },
  ].map((p) => [String(p._id), p as XtraImportProgramme]),
);

function xtra(overrides: Partial<XtraShopSource> = {}): XtraShopSource {
  return {
    shopId: 1001,
    shopName: 'Alpha Mall Store',
    shopLink: 'https://shopee.co.th/alpha',
    shopImage: 'https://cf.shopee.co.th/file/alpha-logo',
    cashbackRate: 0.015,
    periodStart: new Date('2026-07-01T00:00:00Z'),
    periodEnd: new Date('2026-12-31T23:59:59Z'),
    offerId: SHOPEE_TH,
    ...overrides,
  };
}

/** The shop link an earlier import of `xtra()` left behind. */
function imported(overrides: Partial<ExistingShopLink> = {}): ExistingShopLink {
  return {
    _id: new Types.ObjectId(),
    source: 'involve_xtra',
    involve_shop_id: 1001,
    shop_key: 'shopee.co.th/alpha',
    shop_name: 'Alpha Mall Store',
    shop_url: 'https://shopee.co.th/alpha',
    offer_id: SHOPEE_TH,
    cashback_rate: 1.5,
    logo_url: 'https://cf.shopee.co.th/file/alpha-logo',
    xtra_valid_from: new Date('2026-07-01T00:00:00Z'),
    xtra_valid_until: new Date('2026-12-31T23:59:59Z'),
    admin_edited_at: null,
    ...overrides,
  };
}

function plan(
  sources: XtraShopSource[],
  existing: ExistingShopLink[] = [],
  country = 'TH',
) {
  return planXtraImport({
    country,
    sources,
    existing,
    programmes: PROGRAMMES,
    now: NOW,
  });
}

describe('planXtraImport (#2835)', () => {
  it('given a new Xtra shop > creates it with the clean link, the percent rate and the Xtra dates', () => {
    const result = plan([
      xtra({ shopLink: 'https://shopee.co.th/alpha/?smtt=0.1' }),
    ]);

    expect(result.update).toEqual([]);
    expect(result.skip).toEqual([]);
    expect(result.create).toEqual([
      {
        involve_shop_id: 1001,
        shop_name: 'Alpha Mall Store',
        shop_url: 'https://shopee.co.th/alpha',
        shop_key: 'shopee.co.th/alpha',
        offer_id: SHOPEE_TH,
        cashback_rate: 1.5,
        logo_url: 'https://cf.shopee.co.th/file/alpha-logo',
        xtra_valid_from: new Date('2026-07-01T00:00:00Z'),
        xtra_valid_until: new Date('2026-12-31T23:59:59Z'),
      },
    ]);
    expect(result.plan_hash).toMatch(/^[a-f0-9]{64}$/);
  });

  it('given the same feed again > skips every row as unchanged, so a re-import creates nothing', () => {
    const result = plan([xtra()], [imported()]);

    expect(result.create).toEqual([]);
    expect(result.update).toEqual([]);
    expect(result.skip).toEqual([
      expect.objectContaining({ involve_shop_id: 1001, reason: 'unchanged' }),
    ]);
  });

  it('given a new rate and end date on an imported shop > updates only those fields', () => {
    const current = imported();
    const result = plan(
      [
        xtra({
          cashbackRate: 0.0325,
          periodEnd: new Date('2027-01-31T00:00:00Z'),
        }),
      ],
      [current],
    );

    expect(result.create).toEqual([]);
    expect(result.update).toEqual([
      {
        id: current._id,
        involve_shop_id: 1001,
        shop_name: 'Alpha Mall Store',
        fields: ['cashback_rate', 'xtra_valid_until'],
        set: {
          cashback_rate: 3.25,
          xtra_valid_until: new Date('2027-01-31T00:00:00Z'),
        },
      },
    ]);
  });

  it('never touches an imported shop an admin edited, even when the feed changed', () => {
    const result = plan(
      [xtra({ cashbackRate: 0.05 })],
      [imported({ cashback_rate: 4, admin_edited_at: new Date('2026-09-20') })],
    );

    expect(result.update).toEqual([]);
    expect(result.create).toEqual([]);
    expect(result.skip).toEqual([
      expect.objectContaining({ reason: 'admin_edited' }),
    ]);
  });

  it('never touches or duplicates a shop an admin added by hand', () => {
    const result = plan(
      [xtra()],
      [
        imported({
          source: 'admin',
          involve_shop_id: null,
          cashback_rate: 9,
        }),
      ],
    );

    expect(result.create).toEqual([]);
    expect(result.update).toEqual([]);
    expect(result.skip).toEqual([
      expect.objectContaining({ reason: 'admin_added' }),
    ]);
  });

  it('given two Xtra shops with the same shop link > imports the first and skips the second', () => {
    const result = plan([
      xtra({ shopId: 2002, shopName: 'Alpha copy' }),
      xtra({ shopId: 1001 }),
    ]);

    expect(result.create.map((r) => r.involve_shop_id)).toEqual([1001]);
    expect(result.skip).toEqual([
      expect.objectContaining({
        involve_shop_id: 2002,
        reason: 'duplicate_shop',
      }),
    ]);
  });

  it('given another imported shop already holds the link > skips as a duplicate', () => {
    const result = plan(
      [xtra({ shopId: 2002 })],
      [imported({ involve_shop_id: 1001 })],
    );

    expect(result.create).toEqual([]);
    expect(result.skip).toEqual([
      expect.objectContaining({
        involve_shop_id: 2002,
        reason: 'duplicate_shop',
      }),
    ]);
  });

  it.each([
    [
      'a product link',
      { shopLink: 'https://shopee.co.th/product/123/456' },
      'invalid_link',
    ],
    [
      'a link on another country site',
      { shopLink: 'https://shopee.sg/alpha' },
      'invalid_link',
    ],
    ['no programme', { offerId: null }, 'no_programme'],
    ['an unknown programme', { offerId: new Types.ObjectId() }, 'no_programme'],
    ['a disabled programme', { offerId: SHOPEE_TH_OFF }, 'programme_not_live'],
    [
      'a programme whose partner does not allow cashback (#2874)',
      { offerId: SHOPEE_TH_NO_CASHBACK },
      'programme_not_live',
    ],
    [
      'a programme without shopee.co.th in its merchant domains',
      { offerId: SHOPEE_TH_NO_DOMAINS },
      'programme_does_not_cover',
    ],
    [
      'a programme for another country',
      { offerId: SHOPEE_SG },
      'programme_does_not_cover',
    ],
    ['a rate above 100%', { cashbackRate: 1.5 }, 'invalid_rate'],
    ['a negative rate', { cashbackRate: -0.01 }, 'invalid_rate'],
    [
      'an end before the start',
      {
        periodStart: new Date('2026-12-01T00:00:00Z'),
        periodEnd: new Date('2026-11-01T00:00:00Z'),
      },
      'invalid_xtra_dates',
    ],
    [
      'an expired Xtra rate',
      { periodEnd: new Date('2026-09-01T00:00:00Z') },
      'xtra_expired',
    ],
  ])(
    'given %s > skips with a reason and writes nothing',
    (_name, patch, reason) => {
      const result = plan([xtra(patch as Partial<XtraShopSource>)]);

      expect(result.create).toEqual([]);
      expect(result.update).toEqual([]);
      expect(result.skip).toEqual([
        expect.objectContaining({
          involve_shop_id: 1001,
          reason,
          detail: expect.any(String),
        }),
      ]);
    },
  );

  it('given a programme the partner does not allow cashback on (#2879) > the skip says so in words', () => {
    const result = plan([xtra({ offerId: SHOPEE_TH_NO_CASHBACK })]);

    expect(result.skip[0].detail).toBe(
      'The partner does not allow cashback on this programme.',
    );
  });

  it('drops a logo that is not an https link rather than skipping the shop', () => {
    const result = plan([xtra({ shopImage: 'http://cf.shopee.co.th/file/x' })]);

    expect(result.create[0].logo_url).toBeNull();
  });

  it('gives the same plan the same hash, and a different plan a different hash', () => {
    const a = plan([xtra()]);
    const b = plan([xtra()]);
    const c = plan([xtra({ cashbackRate: 0.02 })]);

    expect(a.plan_hash).toBe(b.plan_hash);
    expect(c.plan_hash).not.toBe(a.plan_hash);
  });

  it('changes the hash when an admin edits a row after the preview', () => {
    const current = imported({ cashback_rate: 1 });
    const before = plan([xtra()], [current]);
    const after = plan(
      [xtra()],
      [{ ...current, admin_edited_at: new Date('2026-09-28') }],
    );

    expect(before.update).toHaveLength(1);
    expect(after.plan_hash).not.toBe(before.plan_hash);
  });
});
