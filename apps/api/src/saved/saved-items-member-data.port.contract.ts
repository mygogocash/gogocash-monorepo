import { expectExactPortRow } from 'src/test-support/mongo-port-contract';

import type { SavedItemsMemberDataPort } from './saved-items-member-data.port';

/**
 * The contract every SavedItemsMemberDataPort adapter keeps (#6397 Part 2).
 *
 * Export is this member's rows, oldest first. Each row is exactly kind,
 * ref and createdAt, with no bson value. Another member's matching row is
 * not included. Erasure deletes every row of this member and reports the
 * count, or zero when there were none. A store failure throws; it is never
 * an empty export or a zero count standing in for a failure.
 */
export interface SavedItemsMemberDataContractHarness {
  port(): SavedItemsMemberDataPort;
  reset(): Promise<void>;
  insertSaved(doc: {
    userId: string;
    kind: 'shop' | 'product';
    ref: string;
    createdAt: Date;
  }): Promise<void>;
  countSaved(userId: string): Promise<number>;
  brokenPort(): SavedItemsMemberDataPort;
}

const USER = '639700000000000000000231';
const OTHER = '639700000000000000000232';

export function describeSavedItemsMemberDataPortContract(
  name: string,
  harness: () => SavedItemsMemberDataContractHarness,
): void {
  describe(`SavedItemsMemberDataPort contract: ${name}`, () => {
    let h: SavedItemsMemberDataContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('lists this member oldest first', async () => {
      const earlier = new Date('2026-11-01T00:00:00.000Z');
      const later = new Date('2026-11-02T00:00:00.000Z');
      await h.insertSaved({
        userId: USER,
        kind: 'shop',
        ref: '101',
        createdAt: later,
      });
      await h.insertSaved({
        userId: USER,
        kind: 'product',
        ref: 'kettle',
        createdAt: earlier,
      });
      await h.insertSaved({
        userId: OTHER,
        kind: 'shop',
        ref: '101',
        createdAt: earlier,
      });
      await h.insertSaved({
        userId: OTHER,
        kind: 'product',
        ref: 'kettle',
        createdAt: earlier,
      });
      await h.insertSaved({
        userId: OTHER,
        kind: 'shop',
        ref: '999',
        createdAt: earlier,
      });
      const rows = await h.port().listForExport(USER);
      expect(rows).toHaveLength(2);
      expect(rows.map((row) => row.ref)).toEqual(['kettle', '101']);
      expect(rows[0]?.createdAt).toEqual(earlier);
      expect(rows[1]?.kind).toBe('shop');
      for (const row of rows) {
        expectExactPortRow(row, ['createdAt', 'kind', 'ref']);
      }
      await expect(h.countSaved(OTHER)).resolves.toBe(3);
    });

    it('lists nothing for a member with no rows', async () => {
      await expect(h.port().listForExport(USER)).resolves.toEqual([]);
    });

    it('deletes every row of this member and leaves the other member', async () => {
      await h.insertSaved({
        userId: USER,
        kind: 'shop',
        ref: '101',
        createdAt: new Date('2026-11-01T00:00:00.000Z'),
      });
      await h.insertSaved({
        userId: USER,
        kind: 'product',
        ref: 'kettle',
        createdAt: new Date('2026-11-02T00:00:00.000Z'),
      });
      await h.insertSaved({
        userId: OTHER,
        kind: 'shop',
        ref: '999',
        createdAt: new Date('2026-11-01T00:00:00.000Z'),
      });
      await expect(h.port().purge(USER)).resolves.toBe(2);
      await expect(h.countSaved(USER)).resolves.toBe(0);
      await expect(h.countSaved(OTHER)).resolves.toBe(1);
    });

    it('reports zero when there is nothing to delete', async () => {
      await expect(h.port().purge(USER)).resolves.toBe(0);
    });

    it('throws when the store cannot be read or deleted', async () => {
      const broken = h.brokenPort();
      await expect(broken.listForExport(USER)).rejects.toThrow();
      await expect(broken.purge(USER)).rejects.toThrow();
    });
  });
}
