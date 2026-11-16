import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { SharePort } from './share.port';

/**
 * The contract every `SharePort` adapter keeps (#6397 Part 1). The MongoDB
 * adapter runs it now; a later store runs the same suite.
 *
 * The quest read names its fields. An extra stored field stays in the store.
 * A draft is not a card. A store failure is a thrown error, never a null.
 */
export interface ShareContractHarness {
  port(): SharePort;
  reset(): Promise<void>;
  insertQuest(doc: Record<string, unknown>): Promise<void>;
  freshId(): string;
  brokenPort(): SharePort;
}

export function describeSharePortContract(
  name: string,
  harness: () => ShareContractHarness,
): void {
  describe(`SharePort contract: ${name}`, () => {
    let h: ShareContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('reads a published quest as a plain row of the named fields', async () => {
      const id = h.freshId();
      await h.insertQuest({
        _id: id,
        quest_type: 'daily',
        description_en: 'Walk the shops',
        description_th: 'Walk the shops',
        end_date: new Date('2026-12-01T00:00:00.000Z'),
        rewards: [{ kind: 'point', amount: 1 }],
        publication_status: 'live',
        leak: 'hidden',
      });
      const row = await h.port().findPublishedQuest(id);
      expectPlainRow(row);
      expect(row).toEqual(
        expect.objectContaining({
          quest_type: 'daily',
          description_en: 'Walk the shops',
          description_th: 'Walk the shops',
        }),
      );
      expect(row).not.toHaveProperty('leak');
      expect(row).not.toHaveProperty('publication_status');
    });

    it('answers null for a draft', async () => {
      const id = h.freshId();
      await h.insertQuest({
        _id: id,
        quest_type: 'daily',
        publication_status: 'draft',
        description_en: 'Hidden',
      });
      await expect(h.port().findPublishedQuest(id)).resolves.toBeNull();
    });

    it('answers null when the quest id was never stored', async () => {
      await expect(
        h.port().findPublishedQuest(h.freshId()),
      ).resolves.toBeNull();
    });

    it('throws when the store cannot be read', async () => {
      await expect(
        h.brokenPort().findPublishedQuest(h.freshId()),
      ).rejects.toThrow();
    });
  });
}
