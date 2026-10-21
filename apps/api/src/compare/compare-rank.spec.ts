import {
  applyWinner,
  buildCompetitorEstimates,
  estimateCashbackMinor,
  parseCustomerNetRatePercent,
  pickWinnerSlot,
  resolveOfferMaxCapMajor,
  type CompareRankedItem,
} from './compare-rank';

function item(
  overrides: Partial<CompareRankedItem> & Pick<CompareRankedItem, 'slot'>,
): CompareRankedItem {
  return {
    status: 'matched',
    brand_token: 'shopee',
    shop_id: 'shop-1',
    catalog_offer_id: 1,
    merchant_id: 1,
    source: 'involve',
    brand_name: 'Shopee',
    mintable: true,
    expected_cb_minor: 7000,
    sticker_minor: 100_000,
    net_pay_minor: 93_000,
    max_cap_minor: null,
    is_winner: false,
    rate_source: 'gogocash',
    competitor_estimates: [],
    canonical_merchant_url: null,
    ...overrides,
  };
}

describe('parseCustomerNetRatePercent', () => {
  it('uses commission_store as the already-net customer rate', () => {
    expect(
      parseCustomerNetRatePercent({
        commission_store: 7,
        commissions: [{ rate: '10%' }],
      }),
    ).toBe(7);
  });

  it('falls back to partner commission reduced by 30%', () => {
    expect(
      parseCustomerNetRatePercent({
        commission_store: 0,
        commissions: [{ rate: '10%' }],
      }),
    ).toBe(7);
  });

  it('ignores numeric commission fields that are not percents', () => {
    expect(
      parseCustomerNetRatePercent({
        commissions: [{ Id: 1844674407370955, Commission: '10%' }],
      }),
    ).toBe(7);
  });

  it('returns null when there is no customer-facing rate', () => {
    expect(parseCustomerNetRatePercent({})).toBeNull();
  });

  it('accepts commission_store with a trailing percent sign', () => {
    expect(parseCustomerNetRatePercent({ commission_store: '7%' })).toBe(7);
  });

  it('rejects commission_store values above 100 so inbound bps cannot win', () => {
    expect(parseCustomerNetRatePercent({ commission_store: 150 })).toBeNull();
    expect(parseCustomerNetRatePercent({ commission_store: '700' })).toBeNull();
  });
});

describe('estimateCashbackMinor', () => {
  it('matches cappedConversionNet after reversing the net store rate', () => {
    // ฿1,000 sticker, 7% net, 30% system fee → ฿70 cashback.
    expect(
      estimateCashbackMinor({
        stickerMinor: 100_000,
        netRatePercent: 7,
        feeSystemPercent: 30,
        maxCapMajor: null,
      }),
    ).toBe(7_000);
  });

  it('applies live offer Max cap, never a fake ฿20 platform-fee cap', () => {
    expect(
      estimateCashbackMinor({
        stickerMinor: 100_000,
        netRatePercent: 7,
        feeSystemPercent: 30,
        maxCapMajor: 50,
      }),
    ).toBe(5_000);
  });

  it('cuts the estimate to whole satang, never rounding up (#3106)', () => {
    // ฿1,234.56 at 7.77% net, 30% fee: ฿95.925312 shows ฿95.92, not ฿95.93.
    expect(
      estimateCashbackMinor({
        stickerMinor: 123_456,
        netRatePercent: 7.77,
        feeSystemPercent: 30,
        maxCapMajor: null,
      }),
    ).toBe(9_592);
  });

  it('returns 0 for a zero-commission rate', () => {
    expect(
      estimateCashbackMinor({
        stickerMinor: 100_000,
        netRatePercent: 0,
        feeSystemPercent: 30,
        maxCapMajor: null,
      }),
    ).toBe(0);
  });
});

describe('resolveOfferMaxCapMajor', () => {
  it('ignores leftover upsize_max_cap outside the window', () => {
    expect(
      resolveOfferMaxCapMajor({
        max_cap: 200,
        upsize_max_cap: 800,
        upsize_start_date: '2020-01-01',
        upsize_end_date: '2020-01-02',
      }),
    ).toBe(200);
  });

  it('treats HH:mm:ss upsize clocks as Asia/Bangkok, not the host timezone', () => {
    const offer = {
      max_cap: 200,
      upsize_max_cap: 800,
      upsize_start_date: '2026-08-27',
      upsize_end_date: '2026-08-27',
      upsize_start_time: '09:00:00',
      upsize_end_time: '10:00:00',
    };
    const beforeBangkokNine = Date.parse('2026-08-27T01:30:00.000Z');
    const duringBangkokNine = Date.parse('2026-08-27T02:30:00.000Z');
    expect(resolveOfferMaxCapMajor(offer, beforeBangkokNine)).toBe(200);
    expect(resolveOfferMaxCapMajor(offer, duringBangkokNine)).toBe(800);
  });
});

describe('pickWinnerSlot', () => {
  it('picks the lowest จ่ายสุทธิ among mintable matched estimates', () => {
    expect(
      pickWinnerSlot([
        item({ slot: 0, net_pay_minor: 95_000 }),
        item({ slot: 1, brand_token: 'lazada', net_pay_minor: 90_000 }),
      ]),
    ).toBe(1);
  });

  it('does not let unmatched or zero-commission rows win', () => {
    expect(
      pickWinnerSlot([
        item({
          slot: 0,
          status: 'unmatched',
          mintable: false,
          expected_cb_minor: null,
          net_pay_minor: 1,
        }),
        item({
          slot: 1,
          status: 'zero_commission',
          mintable: false,
          expected_cb_minor: 0,
          net_pay_minor: 100_000,
        }),
        item({ slot: 2, net_pay_minor: 93_000 }),
      ]),
    ).toBe(2);
  });

  it('does not name a winner when estimates are hidden', () => {
    expect(
      pickWinnerSlot([
        item({
          slot: 0,
          expected_cb_minor: null,
          net_pay_minor: null,
        }),
      ]),
    ).toBeNull();
  });

  it('marks exactly one winner', () => {
    const ranked = applyWinner([
      item({ slot: 0, net_pay_minor: 95_000 }),
      item({ slot: 1, net_pay_minor: 90_000 }),
    ]);
    expect(ranked.map((row) => row.is_winner)).toEqual([false, true]);
  });

  it('does not let a cheaper Shopback slot win over a mintable GoGoCash row', () => {
    expect(
      pickWinnerSlot([
        item({
          slot: 0,
          rate_source: 'shopback',
          mintable: false,
          net_pay_minor: 80_000,
          expected_cb_minor: 20_000,
        }),
        item({ slot: 1, net_pay_minor: 93_000 }),
      ]),
    ).toBe(1);
  });
});

describe('buildCompetitorEstimates', () => {
  it('runs Shopback % through the same fee + Max cap path as GoGoCash', () => {
    expect(
      buildCompetitorEstimates({
        rates: [
          {
            platform: 'shopback',
            net_rate_percent: 7,
            as_of: '2026-08-31',
            caveat: 'in_app_only',
          },
        ],
        stickerMinor: 100_000,
        feeSystemPercent: 30,
        maxCapMajor: null,
        estimatesVisible: true,
      }),
    ).toEqual([
      {
        platform: 'shopback',
        rate_percent: 7,
        expected_cb_minor: 7_000,
        net_pay_minor: 93_000,
        as_of: '2026-08-31',
        caveat: 'in_app_only',
      },
    ]);
  });

  it('applies the live offer Max cap to competitor estimates too', () => {
    expect(
      buildCompetitorEstimates({
        rates: [
          {
            platform: 'shopback',
            net_rate_percent: 7,
            as_of: '2026-08-31',
            caveat: 'none',
          },
        ],
        stickerMinor: 100_000,
        feeSystemPercent: 30,
        maxCapMajor: 50,
        estimatesVisible: true,
      })[0].expected_cb_minor,
    ).toBe(5_000);
  });

  it('omits a missing or zero competitor rate so the column stays absent', () => {
    expect(
      buildCompetitorEstimates({
        rates: [],
        stickerMinor: 100_000,
        feeSystemPercent: 30,
        maxCapMajor: null,
        estimatesVisible: true,
      }),
    ).toEqual([]);
    expect(
      buildCompetitorEstimates({
        rates: [
          {
            platform: 'shopback',
            net_rate_percent: 0,
            as_of: '2026-08-31',
            caveat: 'none',
          },
        ],
        stickerMinor: 100_000,
        feeSystemPercent: 30,
        maxCapMajor: null,
        estimatesVisible: true,
      }),
    ).toEqual([]);
  });

  it('hides competitor estimates for guests so admin rates are not leaked', () => {
    expect(
      buildCompetitorEstimates({
        rates: [
          {
            platform: 'shopback',
            net_rate_percent: 8,
            as_of: '2026-08-31',
            caveat: 'in_app_only',
          },
        ],
        stickerMinor: 100_000,
        feeSystemPercent: null,
        maxCapMajor: null,
        estimatesVisible: false,
      }),
    ).toEqual([]);
  });
});
