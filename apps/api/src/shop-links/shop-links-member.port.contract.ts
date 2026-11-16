import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { ShopLinksMemberPort } from './shop-links-member.port';

/**
 * The contract every `ShopLinksMemberPort` adapter keeps (#6397 Part 1).
 * The MongoDB adapter runs it now; a later store runs the same suite.
 *
 * Involve matches a missing `source` as well as `involve`. Another source
 * does not. Enabled shops come back by name, fifty at most. A store failure
 * is a thrown error, never an empty list standing in for the failure.
 */
export interface ShopLinksContractHarness {
  port(): ShopLinksMemberPort;
  reset(): Promise<void>;
  insertProgramme(doc: Record<string, unknown>): Promise<unknown>;
  insertShop(doc: Record<string, unknown>): Promise<void>;
  brokenOfferPort(): ShopLinksMemberPort;
  brokenShopPort(): ShopLinksMemberPort;
}

const SHOPEE = {
  source: 'involve' as const,
  offer_id: 5031,
  merchant_id: 103877,
};

export function describeShopLinksMemberPortContract(
  name: string,
  harness: () => ShopLinksContractHarness,
): void {
  describe(`ShopLinksMemberPort contract: ${name}`, () => {
    let h: ShopLinksContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('reads an involve programme as a plain row and drops an extra field', async () => {
      await h.insertProgramme({
        ...SHOPEE,
        offer_name: 'Shopee TH',
        countries_iso: ['TH'],
        is_global: false,
        leak: 'hidden',
      });
      const row = await h.port().findLiveProgramme(SHOPEE);
      expectPlainRow(row);
      expect(row?.offer_id).toBe(5031);
      expect(row?.merchant_id).toBe(103877);
      expect(row).not.toHaveProperty('leak');
    });

    it('treats a missing source as involve, and not as another network', async () => {
      await h.insertProgramme({
        offer_id: 11,
        merchant_id: 22,
        offer_name: 'Legacy',
      });
      const involve = await h.port().findLiveProgramme({
        source: 'involve',
        offer_id: 11,
        merchant_id: 22,
      });
      expect(involve?.offer_name).toBe('Legacy');
      await expect(
        h.port().findLiveProgramme({
          source: 'optimise',
          offer_id: 11,
          merchant_id: 22,
        }),
      ).resolves.toBeNull();
    });

    it('answers null when no programme matches', async () => {
      await expect(h.port().findLiveProgramme(SHOPEE)).resolves.toBeNull();
    });

    it('returns enabled shops in name order and drops an extra field', async () => {
      const programmeId = await h.insertProgramme({
        ...SHOPEE,
        offer_name: 'Shopee TH',
      });
      await h.insertShop({
        offer_id: programmeId,
        enabled: true,
        shop_name: 'Zebra',
        marketplace: 'shopee',
        country: 'TH',
        shop_url: 'https://shopee.co.th/zebra',
        leak: 'hidden',
      });
      await h.insertShop({
        offer_id: programmeId,
        enabled: true,
        shop_name: 'Apple',
        marketplace: 'shopee',
        country: 'TH',
        shop_url: 'https://shopee.co.th/apple',
      });
      await h.insertShop({
        offer_id: programmeId,
        enabled: false,
        shop_name: 'Aaa',
        marketplace: 'shopee',
        country: 'TH',
        shop_url: 'https://shopee.co.th/aaa',
      });
      const rows = await h.port().findEnabledShops(programmeId);
      expectPlainRow(rows);
      expect(rows.map((row) => row.shop_name)).toEqual(['Apple', 'Zebra']);
      expect(rows[0]).not.toHaveProperty('leak');
      expect(rows[1]).not.toHaveProperty('leak');
    });

    it('returns fifty shops and drops the fifty-first by name', async () => {
      const programmeId = await h.insertProgramme({
        ...SHOPEE,
        offer_name: 'Shopee TH',
      });
      for (let i = 0; i <= 50; i += 1) {
        const name = `shop-${String(i).padStart(2, '0')}`;
        await h.insertShop({
          offer_id: programmeId,
          enabled: true,
          shop_name: name,
          marketplace: 'shopee',
          country: 'TH',
          shop_url: `https://shopee.co.th/${name}`,
        });
      }
      const rows = await h.port().findEnabledShops(programmeId);
      expect(rows).toHaveLength(50);
      expect(rows[0]?.shop_name).toBe('shop-00');
      expect(rows[49]?.shop_name).toBe('shop-49');
      expect(rows.map((row) => row.shop_name)).not.toContain('shop-50');
    });

    it('throws when the programme store cannot be read', async () => {
      await expect(
        h.brokenOfferPort().findLiveProgramme(SHOPEE),
      ).rejects.toThrow();
    });

    it('throws when the shop store cannot be read', async () => {
      const programmeId = await h.insertProgramme({
        ...SHOPEE,
        offer_name: 'Shopee TH',
      });
      await expect(
        h.brokenShopPort().findEnabledShops(programmeId),
      ).rejects.toThrow();
    });
  });
}
