import { Types } from 'mongoose';

import type { AffiliateLifecyclePort } from './affiliate-lifecycle.port';

export interface AffiliateLifecycleContractHarness {
  port(): AffiliateLifecyclePort;
  reset(): Promise<void>;
  seedOffer(doc: Record<string, unknown>): Promise<void>;
  seedBrand(doc: Record<string, unknown>): Promise<void>;
  brokenPrimaryRead(): AffiliateLifecyclePort;
}

export function describeAffiliateLifecyclePortContract(
  label: string,
  harness: () => AffiliateLifecycleContractHarness,
): void {
  describe(label, () => {
    it('reads a missing primary backup row as null', async () => {
      const h = harness();
      await h.reset();
      await expect(
        h
          .port()
          .backupFindPrimaryRow(
            { source: 'involve', offer_id: 1, merchant_id: 1, deeplink: '' },
            500,
          ),
      ).resolves.toBeNull();
    });

    it('reads a seeded tracking offer by partner identity', async () => {
      const h = harness();
      await h.reset();
      const oid = new Types.ObjectId('65e400000000000000000001');
      await h.seedOffer({
        _id: oid,
        source: 'involve',
        offer_id: 501,
        merchant_id: 5010,
        offer_name: 'Contract row',
        status: 'approved',
        disabled: false,
        tracking_link: 'https://example.test/t',
      });
      await expect(
        h.port().trackingFindActiveOffer({
          source: 'involve',
          offer_id: 501,
          merchant_id: 5010,
        }),
      ).resolves.toEqual(
        expect.objectContaining({ offer_id: 501, merchant_id: 5010 }),
      );
    });

    it('rethrows a broken primary backup read', async () => {
      const h = harness();
      await h.reset();
      await expect(
        h
          .brokenPrimaryRead()
          .backupFindPrimaryRow(
            { source: 'involve', offer_id: 1, merchant_id: 1, deeplink: '' },
            500,
          ),
      ).rejects.toThrow();
    });
  });
}
