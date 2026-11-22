import type { ClientSession } from 'mongoose';

import { catalogueSyncActor } from './catalogue-visibility';
import type { AffiliateCataloguePort } from './affiliate-catalogue.port';

export interface AffiliateCatalogueContractHarness {
  port(): AffiliateCataloguePort;
  reset(): Promise<void>;
  seedBaseline(doc: Record<string, unknown>): Promise<void>;
  seedOffer(doc: Record<string, unknown>): Promise<void>;
  offers(): Promise<Record<string, unknown>[]>;
  baselines(): Promise<Record<string, unknown>[]>;
  session(): Promise<ClientSession>;
  brokenRead(): AffiliateCataloguePort;
}

const NOW = new Date('2026-11-22T05:00:00.000Z');
const ACTOR = catalogueSyncActor('involve');

export function describeAffiliateCataloguePortContract(
  label: string,
  harness: () => AffiliateCatalogueContractHarness,
): void {
  describe(label, () => {
    it('reads a missing baseline as undefined', async () => {
      const h = harness();
      await h.reset();
      await expect(h.port().readFeedBaseline('involve')).resolves.toBeUndefined();
    });

    it('records a good verdict on a missing baseline', async () => {
      const h = harness();
      await h.reset();
      await h.port().recordFeedVerdict(
        'involve',
        { hide: true, feedCount: 3, baselineCount: null },
        NOW,
      );
      const rows = await h.baselines();
      expect(rows).toEqual([
        expect.objectContaining({
          _id: 'involve',
          last_good_count: 3,
        }),
      ]);
    });

    it('rethrows a broken baseline read', async () => {
      const h = harness();
      await h.reset();
      await expect(h.brokenRead().readFeedBaseline('involve')).rejects.toThrow();
    });
  });
}