import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { GolinkPort } from './golink.port';

/**
 * The contract every `GolinkPort` adapter keeps (#6397 Part 1). The MongoDB
 * adapter runs it now; a later store runs the same suite.
 *
 * Shortest display name wins. A dot in the token stays a dot. Two domain
 * rows are no match. A store failure is a thrown error, never null.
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

    it('does not treat a dot in the token as any character', async () => {
      await h.insertOffer(
        liveTh({
          offer_id: 7,
          offer_name: 'shopee',
          offer_name_display: 'shopee',
          lookup_value: 'shopee',
        }),
      );
      await expect(
        h.port().findBrandTokenOffer('s.pee', 'TH'),
      ).resolves.toBeNull();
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
