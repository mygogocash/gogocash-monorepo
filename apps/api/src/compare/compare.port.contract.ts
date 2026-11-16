import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { ComparePort } from './compare.port';

/**
 * The contract every `ComparePort` adapter keeps (#6397 Part 1). The MongoDB
 * adapter runs it now; a later store runs the same suite.
 *
 * The fee read adds no projection, so an extra stored field comes back.
 * One fee row is the whole answer. A disabled offer is not a rank. A store
 * failure is a thrown error, never null or an empty rank.
 */
export interface CompareContractHarness {
  port(): ComparePort;
  reset(): Promise<void>;
  insertFee(doc: Record<string, unknown>): Promise<void>;
  insertOffer(doc: Record<string, unknown>): Promise<void>;
  freshId(): string;
  brokenFeePort(): ComparePort;
  brokenOfferPort(): ComparePort;
}

function liveTh(doc: Record<string, unknown>): Record<string, unknown> {
  return {
    countries_iso: ['TH'],
    is_global: false,
    source: 'involve',
    ...doc,
  };
}

export function describeComparePortContract(
  name: string,
  harness: () => CompareContractHarness,
): void {
  describe(`ComparePort contract: ${name}`, () => {
    let h: CompareContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('reads the one fee row, including a field rank does not use', async () => {
      await h.insertFee({ system: 30, max_cap: 500, note: 'kept' });
      const fee = await h.port().readFee();
      expectPlainRow(fee);
      expect(fee?.system).toBe(30);
      expect(fee?.max_cap).toBe(500);
      expect(fee?.note).toBe('kept');
    });

    it('answers null when no fee row is stored', async () => {
      await expect(h.port().readFee()).resolves.toBeNull();
    });

    it('reads a live offer by catalog id and drops an extra field', async () => {
      const id = h.freshId();
      await h.insertOffer(
        liveTh({
          _id: id,
          offer_name: 'Shopee',
          offer_name_display: 'Shopee',
          lookup_value: 'shopee',
          commission_store: 7,
          leak: 'hidden',
        }),
      );
      const row = await h.port().findOfferById(id);
      expectPlainRow(row);
      expect(row?.offer_name_display).toBe('Shopee');
      expect(String(row?._id)).toBe(id);
      expect(row).not.toHaveProperty('leak');
    });

    it('answers null for a disabled offer and for a missing id', async () => {
      const disabled = h.freshId();
      await h.insertOffer(
        liveTh({
          _id: disabled,
          disabled: true,
          offer_name: 'Shopee',
          offer_name_display: 'Shopee',
        }),
      );
      await expect(h.port().findOfferById(disabled)).resolves.toBeNull();
      await expect(h.port().findOfferById(h.freshId())).resolves.toBeNull();
    });

    it('picks the shortest display name for a brand token', async () => {
      await h.insertOffer(
        liveTh({
          offer_name: 'Shopee',
          offer_name_display: 'Shopee',
          lookup_value: 'shopee',
          offer_id: 1,
        }),
      );
      await h.insertOffer(
        liveTh({
          offer_name: 'Shopee Malaysia Campaign',
          offer_name_display: 'Shopee Malaysia Campaign',
          lookup_value: 'shopee-my',
          offer_id: 2,
        }),
      );
      const row = await h.port().findBrandTokenOffer('shopee', 'TH');
      expectPlainRow(row);
      expect(row?.offer_id).toBe(1);
      expect(row?.offer_name_display).toBe('Shopee');
    });

    it('throws when the fee store cannot be read', async () => {
      await expect(h.brokenFeePort().readFee()).rejects.toThrow();
    });

    it('throws when the offer store cannot be read', async () => {
      await expect(
        h.brokenOfferPort().findOfferById(h.freshId()),
      ).rejects.toThrow();
      await expect(
        h.brokenOfferPort().findBrandTokenOffer('shopee', 'TH'),
      ).rejects.toThrow();
    });
  });
}
