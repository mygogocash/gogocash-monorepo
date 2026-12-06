import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { GolinkPort } from './golink.port';

/**
 * The contract every `GolinkPort` adapter keeps (#6397 Part 1). The MongoDB
 * adapter runs it now; a later store runs the same suite.
 *
 * Only a live offer sold in the asked market matches. A null country does
 * not narrow the market. A stored host matches as itself, and also through
 * its www form, upper case, a trailing dot and its registrable domain.
 * Shortest display name wins inside the 20-row read, and the offer name
 * stands in for a missing one. A dot in the token stays a dot. Two domain
 * rows are no match. A row's keys are the display fields only. A store
 * failure is a thrown error, never null.
 */
export interface GolinkContractHarness {
  port(): GolinkPort;
  reset(): Promise<void>;
  insertOffer(doc: Record<string, unknown>): Promise<void>;
  brokenPort(): GolinkPort;
}

function liveTh(doc: Record<string, unknown>): Record<string, unknown> {
  return {
    countries_iso: ['TH'],
    is_global: false,
    source: 'involve',
    ...doc,
  };
}

/** What the live rule refuses, one condition each (#2874 included). */
const REFUSED = [
  { disabled: true },
  { status: 'pending_review' },
  { status: 'rejected' },
  { partner_availability: 'unavailable' },
  { cashback_allowed: false },
];

/** Every field a row carries besides `_id`, with its stored value. */
const ROW_FIELDS = {
  offer_id: 31,
  merchant_id: 41,
  source: 'involve',
  offer_name: 'Shopee Thailand',
  offer_name_display: 'Shopee',
  lookup_value: 'shopee',
  commission_store: 5,
  product_type: [{ name: 'All', amount: '5' }],
  logo: 'https://cdn.example/logo.png',
  logo_circle: 'https://cdn.example/logo-circle.png',
  logo_mobile: 'https://cdn.example/logo-mobile.png',
  logo_desktop: 'https://cdn.example/logo-desktop.png',
  banner: 'https://cdn.example/banner.png',
  banner_mobile: 'https://cdn.example/banner-mobile.png',
};

/** The stored partner link and terms, which no row carries (#3129, #3130). */
const PARTNER_ONLY = {
  tracking_link: 'https://track.example/secret',
  preview_url: 'https://track.example/preview',
  commissions: [{ rate: '9%' }],
  special_commissions: [{ name: 'VIP', rate: '9%' }],
  validation_terms: 30,
  payment_terms: 45,
  description: 'private partner description',
};

export function describeGolinkPortContract(
  name: string,
  harness: () => GolinkContractHarness,
): void {
  describe(`GolinkPort contract: ${name}`, () => {
    let h: GolinkContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('picks the shortest display name for a brand token', async () => {
      await h.insertOffer(
        liveTh({
          offer_id: 1,
          offer_name: 'Shopee',
          offer_name_display: 'Shopee',
          lookup_value: 'shopee',
        }),
      );
      await h.insertOffer(
        liveTh({
          offer_id: 2,
          offer_name: 'Shopee Malaysia Campaign',
          offer_name_display: 'Shopee Malaysia Campaign',
          lookup_value: 'shopee-my',
        }),
      );
      const row = await h.port().findBrandTokenOffer('shopee', 'TH');
      expectPlainRow(row);
      expect(row?.offer_id).toBe(1);
      expect(row?.offer_name_display).toBe('Shopee');
      expect(row).not.toHaveProperty('leak');
    });

    it('ranks an offer with no display name by its offer name', async () => {
      // Stored first, with only its long offer name to rank by.
      await h.insertOffer(
        liveTh({
          offer_id: 31,
          offer_name: 'Shopee Official Thailand Store',
          lookup_value: 'shopee-official',
        }),
      );
      await h.insertOffer(
        liveTh({
          offer_id: 32,
          offer_name: 'Shopee Mall Thailand Official Store',
          offer_name_display: 'Shopee Mall',
        }),
      );
      const row = await h.port().findBrandTokenOffer('shopee', 'TH');
      expect(row?.offer_id).toBe(32);
    });

    it('matches the token through the offer name, the display name or the lookup slug alone', async () => {
      await h.insertOffer(
        liveTh({
          offer_id: 41,
          offer_name: 'Kiwi Store',
          offer_name_display: 'Fruit Shop One',
          lookup_value: 'fruit-shop-one',
        }),
      );
      await h.insertOffer(
        liveTh({
          offer_id: 42,
          offer_name: 'Fruit Shop Two',
          offer_name_display: 'Mango',
          lookup_value: 'fruit-shop-two',
        }),
      );
      await h.insertOffer(
        liveTh({
          offer_id: 43,
          offer_name: 'Fruit Shop Three',
          offer_name_display: 'Fruit Shop Three',
          lookup_value: 'papaya',
        }),
      );
      const port = h.port();
      expect((await port.findBrandTokenOffer('kiwi', 'TH'))?.offer_id).toBe(41);
      expect((await port.findBrandTokenOffer('mango', 'TH'))?.offer_id).toBe(
        42,
      );
      expect((await port.findBrandTokenOffer('papaya', 'TH'))?.offer_id).toBe(
        43,
      );
    });

    it('skips an offer the live rule refuses, on both reads', async () => {
      // Each refused row has the shorter name and claims the same host, so
      // read, it would win the token and make the host ambiguous.
      for (const [index, refusal] of REFUSED.entries()) {
        await h.insertOffer(
          liveTh({
            offer_id: 90 + index,
            offer_name: 'Shopee',
            offer_name_display: 'Shopee',
            merchant_domains: ['shopee.co.th'],
            ...refusal,
          }),
        );
      }
      // A legacy row: no live-rule field, no global flag and no source.
      await h.insertOffer({
        offer_id: 8,
        offer_name: 'Shopee Thailand',
        offer_name_display: 'Shopee Thailand',
        merchant_domains: ['shopee.co.th'],
        countries_iso: ['TH'],
      });
      const port = h.port();
      expect((await port.findBrandTokenOffer('shopee', 'TH'))?.offer_id).toBe(
        8,
      );
      expect(
        (await port.findMerchantDomainOffer('shopee.co.th', 'TH'))?.offer_id,
      ).toBe(8);
    });

    it('returns the display and mint fields as stored, and never the partner link or terms', async () => {
      // Live by stored values here, not by missing fields.
      await h.insertOffer(
        liveTh({
          ...ROW_FIELDS,
          ...PARTNER_ONLY,
          merchant_domains: ['shopee.co.th'],
          disabled: false,
          status: 'approved',
          partner_availability: 'available',
          cashback_allowed: true,
        }),
      );
      const port = h.port();
      for (const row of [
        await port.findBrandTokenOffer('shopee', 'TH'),
        await port.findMerchantDomainOffer('shopee.co.th', 'TH'),
      ]) {
        expectPlainRow(row);
        expect(row).toMatchObject(ROW_FIELDS);
        expect(Object.keys(row ?? {}).sort()).toEqual(
          ['_id', ...Object.keys(ROW_FIELDS)].sort(),
        );
        for (const field of Object.keys(PARTNER_ONLY)) {
          expect(row).not.toHaveProperty(field);
        }
      }
    });

    it('matches an offer sold in every market on both reads, and none sold only elsewhere or nowhere', async () => {
      const market = (
        offerId: number,
        name: string,
        fields: Record<string, unknown>,
      ) =>
        h.insertOffer({
          offer_id: offerId,
          offer_name: name,
          offer_name_display: name,
          merchant_domains: [`${name}.co.th`],
          source: 'involve',
          ...fields,
        });
      await market(11, 'alpha', { is_global: true, countries_iso: ['VN'] });
      await market(12, 'bravo', {
        is_global: false,
        countries_iso: ['INTERNATIONAL'],
      });
      await market(13, 'charlie', {
        is_global: false,
        countries_iso: ['GLOBAL'],
      });
      await market(14, 'delta', { is_global: false, countries_iso: ['VN'] });
      await market(15, 'echo', {});
      const port = h.port();
      for (const [name, offerId] of [
        ['alpha', 11],
        ['bravo', 12],
        ['charlie', 13],
      ] as const) {
        expect((await port.findBrandTokenOffer(name, 'TH'))?.offer_id).toBe(
          offerId,
        );
        expect(
          (await port.findMerchantDomainOffer(`${name}.co.th`, 'TH'))?.offer_id,
        ).toBe(offerId);
      }
      for (const name of ['delta', 'echo']) {
        await expect(port.findBrandTokenOffer(name, 'TH')).resolves.toBeNull();
        await expect(
          port.findMerchantDomainOffer(`${name}.co.th`, 'TH'),
        ).resolves.toBeNull();
      }
    });

    it('answers null when the only name match is in another country', async () => {
      await h.insertOffer({
        offer_id: 3,
        offer_name: 'Shopee',
        offer_name_display: 'Shopee',
        lookup_value: 'shopee',
        countries_iso: ['VN'],
        is_global: false,
        source: 'involve',
      });
      await expect(
        h.port().findBrandTokenOffer('shopee', 'TH'),
      ).resolves.toBeNull();
    });

    it('answers null when no offer name contains the token', async () => {
      await expect(
        h.port().findBrandTokenOffer('shopee', 'TH'),
      ).resolves.toBeNull();
    });

    it('returns the one offer whose reviewed domain names the host', async () => {
      await h.insertOffer(
        liveTh({
          offer_id: 4,
          offer_name: 'Shopee',
          offer_name_display: 'Shopee',
          merchant_domains: ['shopee.co.th'],
          leak: 'hidden',
        }),
      );
      const row = await h.port().findMerchantDomainOffer('shopee.co.th', 'TH');
      expectPlainRow(row);
      expect(row?.offer_id).toBe(4);
      expect(row).not.toHaveProperty('leak');
      expect(row).not.toHaveProperty('merchant_domains');
    });

    it('answers null when two offers claim the same host', async () => {
      await h.insertOffer(
        liveTh({
          offer_id: 5,
          offer_name: 'Shopee A',
          offer_name_display: 'Shopee A',
          merchant_domains: ['shopee.co.th'],
        }),
      );
      await h.insertOffer(
        liveTh({
          offer_id: 6,
          offer_name: 'Shopee B',
          offer_name_display: 'Shopee B',
          merchant_domains: ['shopee.co.th'],
        }),
      );
      await expect(
        h.port().findMerchantDomainOffer('shopee.co.th', 'TH'),
      ).resolves.toBeNull();
    });

    it('matches a host through its registrable domain and its www form', async () => {
      await h.insertOffer(
        liveTh({
          offer_id: 21,
          offer_name: 'Oppo',
          offer_name_display: 'Oppo',
          merchant_domains: ['oppo.com'],
        }),
      );
      await h.insertOffer(
        liveTh({
          offer_id: 22,
          offer_name: 'Lazada',
          offer_name_display: 'Lazada',
          merchant_domains: ['www.lazada.co.th'],
        }),
      );
      const port = h.port();
      expect(
        (await port.findMerchantDomainOffer('shop.oppo.com', 'TH'))?.offer_id,
      ).toBe(21);
      expect(
        (await port.findMerchantDomainOffer('lazada.co.th', 'TH'))?.offer_id,
      ).toBe(22);
    });

    it('does not treat a dot in the token as any character', async () => {
      // Stored first: twenty names a wildcard dot would match. Read that
      // way, they fill the 20-row read, the name check after it drops them
      // all, and the real offer is never seen.
      for (let n = 1; n <= 20; n += 1) {
        await h.insertOffer(
          liveTh({
            offer_id: 100 + n,
            offer_name: `sxpee ${n}`,
            offer_name_display: `sxpee ${n}`,
          }),
        );
      }
      await h.insertOffer(
        liveTh({
          offer_id: 7,
          offer_name: 's.pee',
          offer_name_display: 's.pee',
        }),
      );
      const row = await h.port().findBrandTokenOffer('s.pee', 'TH');
      expect(row?.offer_id).toBe(7);
    });

    it('matches a stored subdomain through the host, its www form, upper case and a trailing dot', async () => {
      await h.insertOffer(
        liveTh({
          offer_id: 51,
          offer_name: 'Shopee',
          offer_name_display: 'Shopee',
          merchant_domains: ['m.shopee.co.th'],
        }),
      );
      const port = h.port();
      for (const hostname of [
        'm.shopee.co.th',
        'www.m.shopee.co.th',
        'M.SHOPEE.CO.TH',
        'm.shopee.co.th.',
      ]) {
        expect(
          (await port.findMerchantDomainOffer(hostname, 'TH'))?.offer_id,
        ).toBe(51);
      }
    });

    it('keeps the shorter name that sits inside the 20-row brand read', async () => {
      // Nineteen longer matches, then the shortest of that window, then a
      // still shorter name. The read keeps 20 rows in storage order, so the
      // last row never competes.
      for (let n = 1; n <= 19; n += 1) {
        const name = `Brandcap Campaign ${String(n).padStart(2, '0')}`;
        await h.insertOffer(
          liveTh({
            offer_id: 400 + n,
            offer_name: name,
            offer_name_display: name,
          }),
        );
      }
      await h.insertOffer(
        liveTh({
          offer_id: 420,
          offer_name: 'Brandcap Extra',
          offer_name_display: 'Brandcap Extra',
        }),
      );
      await h.insertOffer(
        liveTh({
          offer_id: 421,
          offer_name: 'Brandcap',
          offer_name_display: 'Brandcap',
        }),
      );
      const row = await h.port().findBrandTokenOffer('brandcap', 'TH');
      expect(row?.offer_id).toBe(420);
    });

    it('matches a country-specific offer when the country is null', async () => {
      await h.insertOffer(
        liveTh({
          offer_id: 61,
          offer_name: 'Shopee',
          offer_name_display: 'Shopee',
          merchant_domains: ['shopee.co.th'],
        }),
      );
      await h.insertOffer({
        offer_id: 62,
        offer_name: 'Shopee Worldwide',
        offer_name_display: 'Shopee Worldwide',
        merchant_domains: ['worldwide.example'],
        source: 'involve',
        is_global: true,
        countries_iso: ['VN'],
      });
      const port = h.port();
      expect((await port.findBrandTokenOffer('shopee', null))?.offer_id).toBe(
        61,
      );
      expect(
        (await port.findMerchantDomainOffer('shopee.co.th', null))?.offer_id,
      ).toBe(61);
    });

    it('throws when the store cannot be read', async () => {
      await expect(
        h.brokenPort().findBrandTokenOffer('shopee', 'TH'),
      ).rejects.toThrow();
      await expect(
        h.brokenPort().findMerchantDomainOffer('shopee.co.th', 'TH'),
      ).rejects.toThrow();
    });
  });
}
