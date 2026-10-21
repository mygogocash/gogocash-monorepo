import {
  MAX_TOP_BRANDS,
  normalizeTopBrandEntries,
  resolveDeviceBrandEntries,
  resolveOfferCashbackLabel,
} from './top-brand.contract';

describe('top brand contract', () => {
  it('caps the curated homepage rail at thirty entries', () => {
    expect(MAX_TOP_BRANDS).toBe(30);
  });

  it('prefers the current customer-facing offer commission over legacy saved copy', () => {
    expect(
      resolveOfferCashbackLabel({
        commission_store: 5.6,
        commissions: [{ Commission: '20%' }],
      }),
    ).toBe('5.6%');
  });

  it('falls back to the best partner rate minus the default platform fee', () => {
    expect(
      resolveOfferCashbackLabel({
        commission_store: 0,
        commissions: [{ Commission: '8%' }, { Commission: '10%' }],
      }),
    ).toBe('7%');
  });

  it('uses the upper bound when a partner commission row is a percent range', () => {
    expect(
      resolveOfferCashbackLabel({
        commission_store: 0,
        commissions: [
          { 'Successful Sales (refer to offer description)': '0.49% - 1.47%' },
        ],
      }),
      // #3106: 1.47 x 0.7 = 1.029 is cut to 1.02, never rounded up to 1.03.
    ).toBe('1.02%');
  });

  it('#3106 > cuts a shown rate to 2 decimals without losing a hundredth to float noise', () => {
    // 9.1 x 0.7 is 6.369999999999999 in binary; a bare cut would show 6.36.
    expect(
      resolveOfferCashbackLabel({
        commission_store: 0,
        commissions: [{ Commission: '9.1%' }],
      }),
    ).toBe('6.37%');
    expect(resolveOfferCashbackLabel({ commission_store: 2.958 })).toBe(
      '2.95%',
    );
  });

  it('#378 normalizeTopBrandEntries > drops empties/dupes and caps at MAX_TOP_BRANDS', () => {
    const ids = Array.from({ length: 35 }, (_, i) => ({
      offerId: `o${i}`,
      cashback: 'forged',
    }));
    expect(
      normalizeTopBrandEntries([
        { offerId: ' a ', cashback: 'x' },
        { offerId: 'a', cashback: 'y' },
        { offerId: '', cashback: 'z' },
        ...ids,
      ]),
    ).toEqual(
      [{ offerId: 'a', cashback: '' }].concat(
        ids.slice(0, MAX_TOP_BRANDS - 1).map((entry) => ({
          offerId: entry.offerId,
          cashback: '',
        })),
      ),
    );
  });

  it('#378 resolveDeviceBrandEntries > given only legacy brands > both devices use it', () => {
    const config = {
      brands: [{ offerId: 'legacy-1' }, { offerId: 'legacy-2' }],
    };
    expect(resolveDeviceBrandEntries(config, 'desktop')).toEqual([
      { offerId: 'legacy-1', cashback: '' },
      { offerId: 'legacy-2', cashback: '' },
    ]);
    expect(resolveDeviceBrandEntries(config, 'mobile')).toEqual([
      { offerId: 'legacy-1', cashback: '' },
      { offerId: 'legacy-2', cashback: '' },
    ]);
  });

  it('#378 resolveDeviceBrandEntries > given device lists > returns independent orders', () => {
    const config = {
      brands: [{ offerId: 'legacy' }],
      brandsDesktop: [{ offerId: 'd1' }, { offerId: 'd2' }],
      brandsMobile: [{ offerId: 'm1' }],
    };
    expect(
      resolveDeviceBrandEntries(config, 'desktop').map((e) => e.offerId),
    ).toEqual(['d1', 'd2']);
    expect(
      resolveDeviceBrandEntries(config, 'mobile').map((e) => e.offerId),
    ).toEqual(['m1']);
  });

  it('#378 resolveDeviceBrandEntries > given empty device list > does not fall back to legacy brands', () => {
    const config = {
      brands: [{ offerId: 'legacy' }],
      brandsDesktop: [],
      brandsMobile: [{ offerId: 'm1' }],
    };
    expect(resolveDeviceBrandEntries(config, 'desktop')).toEqual([]);
    expect(resolveDeviceBrandEntries(config, 'mobile')).toEqual([
      { offerId: 'm1', cashback: '' },
    ]);
  });
});
