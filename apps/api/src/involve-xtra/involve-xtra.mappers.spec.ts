import { mapCategoryKey } from './involve-xtra.category-map';
import {
  isServable,
  mapCampaignRow,
  mapShopeeXtraRow,
  orderXtraShopsByMemberRate,
  parseCashbackRate,
  presentXtraShopRate,
} from './involve-xtra.mappers';

describe('parseCashbackRate (REQ-DM-2)', () => {
  it('parses a fractional string', () => {
    expect(parseCashbackRate('0.0150')).toBe(0.015);
    expect(parseCashbackRate('0.0325')).toBe(0.0325);
    expect(parseCashbackRate(0.02)).toBe(0.02);
  });
  it('rejects empty/malformed/negative rather than storing NaN', () => {
    expect(parseCashbackRate('')).toBeNull();
    expect(parseCashbackRate('abc')).toBeNull();
    expect(parseCashbackRate(null)).toBeNull();
    expect(parseCashbackRate(undefined)).toBeNull();
    expect(parseCashbackRate('-0.1')).toBeNull();
  });
});

describe('presentXtraShopRate (#3129 item 4)', () => {
  it('cuts the partner fraction to the member rate and does not change the stored row', () => {
    const stored = {
      shopId: 1,
      cashbackRate: 0.0105,
      commissionRateRaw: '0.0105',
    };
    const shown = presentXtraShopRate(stored, 30);
    // 1.05% x 0.7 = 0.735, cut to 0.73, fraction 0.0073. Never 0.0074.
    expect(shown.cashbackRate).toBe(0.0073);
    expect(stored.cashbackRate).toBe(0.0105);
    expect(shown).not.toBe(stored);
  });

  it('orders highest and lowest by that member rate', () => {
    const rows = [
      { shopId: 1, cashbackRate: 0.015 },
      { shopId: 2, cashbackRate: 0.042 },
    ];
    expect(
      orderXtraShopsByMemberRate(rows, 'highest_cashback', 30).map(
        (row) => row.shopId,
      ),
    ).toEqual([2, 1]);
    expect(
      orderXtraShopsByMemberRate(rows, 'lowest_cashback', 30).map(
        (row) => row.shopId,
      ),
    ).toEqual([1, 2]);
    expect(rows[0].cashbackRate).toBe(0.015);
  });
});

describe('mapCategoryKey (REQ-DM-4)', () => {
  it('maps known categories', () => {
    expect(mapCategoryKey('Health & Beauty')).toBe('beauty');
    expect(mapCategoryKey('Marketplace')).toBe('shopping');
    expect(mapCategoryKey('Travel')).toBe('travel');
  });
  it('unknown present category -> default; null/empty -> null', () => {
    expect(mapCategoryKey('Nonsense')).toBe('default');
    expect(mapCategoryKey(null)).toBeNull();
    expect(mapCategoryKey('')).toBeNull();
    expect(mapCategoryKey(undefined)).toBeNull();
  });
});

describe('mapShopeeXtraRow (REQ-DM-1)', () => {
  const validRow = {
    shop_id: 1001,
    shop_name: 'Alpha Mall Store',
    shop_type: 'mall',
    shop_link: 'https://shopee.co.th/alpha',
    shop_image: 'https://cf/alpha',
    shop_banner: ['https://cf/alpha-banner'],
    offer_name: 'Shopee Thailand',
    country: 'Thailand',
    commission_rate: '0.0150',
    period_end_time: '2026-12-31 23:59:59',
    tracking_link: 'https://invl.me/alpha',
  };

  it('maps a valid row with cashbackRate + null categoryKey + a stable hash', () => {
    const mapped = mapShopeeXtraRow(validRow);
    expect(mapped).not.toBeNull();
    expect(mapped!.shopId).toBe(1001);
    expect(mapped!.cashbackRate).toBe(0.015);
    expect(mapped!.shopType).toBe('mall');
    expect(mapped!.categoryKey).toBeNull();
    expect(mapped!.source).toBe('involve_shopeextra');
    expect(mapped!.marketplace).toBe('shopee');
    expect(mapped!.commissionRateRaw).toBe('0.0150');
    expect(mapped!.periodEnd).toBeInstanceOf(Date);
    expect(mapped!.sourceHash).toMatch(/^[a-f0-9]{64}$/);
    // Hash is stable for identical input.
    expect(mapShopeeXtraRow(validRow)!.sourceHash).toBe(mapped!.sourceHash);
    // Hash changes when a display field changes.
    expect(
      mapShopeeXtraRow({ ...validRow, commission_rate: '0.0200' })!.sourceHash,
    ).not.toBe(mapped!.sourceHash);
  });

  it('rejects rows missing required fields or with a malformed rate', () => {
    expect(mapShopeeXtraRow({ ...validRow, commission_rate: '' })).toBeNull();
    expect(mapShopeeXtraRow({ ...validRow, shop_id: undefined })).toBeNull();
    expect(mapShopeeXtraRow({ ...validRow, tracking_link: '' })).toBeNull();
    expect(mapShopeeXtraRow({ ...validRow, shop_name: '  ' })).toBeNull();
  });

  it('drops an unrecognized shop_type instead of storing it', () => {
    expect(
      mapShopeeXtraRow({ ...validRow, shop_type: 'weird' })!.shopType,
    ).toBeUndefined();
  });
});

describe('mapCampaignRow (REQ-DM-7)', () => {
  it('maps a voucher campaign and flags withBanner', () => {
    const mapped = mapCampaignRow(
      {
        campaign_banner_id: 55,
        offer_id: 900,
        offer_name: 'Shopee Thailand',
        campaign_name: 'Mid-month',
        voucher_code: 'SAVE20',
        categories: 'Fashion',
        banner_image_url: 'https://cf/banner',
        date_campaign_end: '2026-08-01 00:00:00',
        tracking_link: 'https://invl.me/deal',
      },
      'Thailand',
    );
    expect(mapped).not.toBeNull();
    expect(mapped!.campaignBannerId).toBe(55);
    expect(mapped!.voucherCode).toBe('SAVE20');
    expect(mapped!.categoryKey).toBe('fashion');
    expect(mapped!.withBanner).toBe(true);
  });
  it('rejects a campaign with no banner id or tracking link', () => {
    expect(
      mapCampaignRow(
        { campaign_banner_id: undefined, tracking_link: 'x' },
        'Thailand',
      ),
    ).toBeNull();
    expect(
      mapCampaignRow({ campaign_banner_id: 1, tracking_link: '' }, 'Thailand'),
    ).toBeNull();
  });

  // #1912 item 2 — `/campaigns/all` rows carry NO country of their own; the
  // market is the one the sync asked for in `filters[country]`. Stamping it is
  // a derivation, not a guess, and it is the only thing that keeps a VN voucher
  // out of the TH deal surface.
  it('stamps the requested market on the row (the payload carries none)', () => {
    const row = {
      campaign_banner_id: 77,
      offer_name: 'Shopee Vietnam',
      voucher_code: 'VN20',
      tracking_link: 'https://invl.me/vn-deal',
    };
    expect(mapCampaignRow(row, 'Vietnam')!.country).toBe('Vietnam');
    expect(mapCampaignRow(row, 'Thailand')!.country).toBe('Thailand');
  });

  // BOUNDARY GUARD, not a production path (#1919 review). The only caller,
  // `CommissionsXtraSyncService.syncCampaigns`, passes a value from
  // `resolveXtraMarketCountries`, which emits only XTRA_MARKET_COUNTRY labels
  // and never an empty list — so a blank market cannot reach here today. The
  // assertion pins the function's own contract for whoever calls it next.
  it('contract guard: rejects a blank market rather than defaulting one', () => {
    expect(
      mapCampaignRow(
        { campaign_banner_id: 1, tracking_link: 'https://invl.me/x' },
        '  ',
      ),
    ).toBeNull();
  });
});

describe('isServable (REQ-DM-6)', () => {
  const now = new Date('2026-07-24T00:00:00Z');
  it('serves active rows within the window; excludes past-end or inactive', () => {
    expect(isServable(true, new Date('2026-12-31T00:00:00Z'), now)).toBe(true);
    expect(isServable(true, null, now)).toBe(true);
    expect(isServable(true, new Date('2026-01-01T00:00:00Z'), now)).toBe(false);
    expect(isServable(false, new Date('2026-12-31T00:00:00Z'), now)).toBe(
      false,
    );
  });
});
