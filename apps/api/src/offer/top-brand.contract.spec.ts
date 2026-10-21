import {
  MAX_TOP_BRANDS,
  normalizeTopBrandEntries,
  resolveDeviceBrandEntries,
  resolveOfferCashbackLabel,
} from './top-brand.contract';
import type { MemberCashbackFields } from './member-cashback-rate';

/** The whole offer goes in, partner terms included: the rule ignores them. */
const label = (offer: object) =>
  resolveOfferCashbackLabel(offer as MemberCashbackFields);

describe('top brand contract', () => {
  it('caps the curated homepage rail at thirty entries', () => {
    expect(MAX_TOP_BRANDS).toBe(30);
  });

  it('prefers the current customer-facing offer commission over legacy saved copy', () => {
    expect(
      label({
        commission_store: 5.6,
        commissions: [{ Commission: '20%' }],
      }),
    ).toBe('5.6%');
  });

  // #3129 (founder decision, 2026-10-21): the label follows the app's member
  // rate rule. Without a member rate there is no figure at all, never the
  // partner's rate and never 70% of it.
  it('#3129 > given only the partner rate > then there is no label, not partner x 70%', () => {
    expect(
      label({
        commission_store: 0,
        commissions: [{ Commission: '8%' }, { Commission: '10%' }],
      }),
    ).toBe('');
    expect(label({ commissions: [{ Commission: '13.37%' }] })).toBe('');
  });

  it('#3129 > given a partner percent range and no member rate > then there is no label', () => {
    expect(
      label({
        commission_store: 0,
        commissions: [
          { 'Successful Sales (refer to offer description)': '0.49% - 1.47%' },
        ],
      }),
    ).toBe('');
  });

  it('#3129 > given member product-type rows under a 0 headline > then the highest row is the label', () => {
    expect(
      label({
        commission_store: 0,
        commissions: [{ Commission: '13.37%' }],
        product_type: [
          { name: 'Electronics', pay_in: 'cashback', commission_info: '4.44' },
          { name: 'Fashion', pay_in: 'cashback', commission_info: '6.66' },
        ],
      }),
    ).toBe('6.66%');
  });

  it('#3129 > given fixed-amount member rows only > then the highest THB/USD amount is the label', () => {
    expect(
      label({
        commission_store: 0,
        commissions: [{ Commission: 'USD 9.10' }],
        product_type: [
          { name: '1-month', pay_in: 'cash', amount: 6.37, currency: 'USD' },
          { name: '12-month', pay_in: 'cash', amount: 17.64, currency: 'USD' },
        ],
      }),
    ).toBe('USD 17.64');
  });

  it('#3106 > cuts a shown rate to 2 decimals without losing a hundredth to float noise', () => {
    // 6.37 x 100 is 636.9999999999999 in binary; a bare cut would show 6.36.
    expect(label({ commission_store: 6.37 })).toBe('6.37%');
    expect(label({ commission_store: 2.958 })).toBe('2.95%');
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
