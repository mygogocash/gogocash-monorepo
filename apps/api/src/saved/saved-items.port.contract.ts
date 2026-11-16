import { expectExactPortRow } from 'src/test-support/mongo-port-contract';

import type { SavedItemsPort, SavedWriteResult } from './saved-items.port';

/**
 * The contract every SavedItemsPort adapter keeps (#6397 Part 2). The
 * MongoDB adapter runs it now; a later store runs the same suite.
 *
 * A shop that is not in the catalogue is false. A save the unique fence
 * already holds does not become a second row. Two writers of the same key
 * at once leave one row, and both calls answer 'inserted' or 'duplicate'.
 * Every member-keyed call is seeded with another member's matching row,
 * which stays untouched and is not returned. A page is newest first, and
 * each row is exactly ref and createdAt, with no bson value. A store
 * failure throws; it is never false, zero, or an empty page.
 */
export interface SavedItemsContractHarness {
  port(): SavedItemsPort;
  reset(): Promise<void>;
  insertShop(shopId: number, source?: string): Promise<void>;
  insertSaved(doc: {
    userId: string;
    kind: 'shop' | 'product';
    ref: string;
    createdAt: Date;
    id?: string;
  }): Promise<void>;
  countSaved(userId: string, kind: 'shop' | 'product'): Promise<number>;
  brokenSavedPort(): SavedItemsPort;
  brokenShopPort(): SavedItemsPort;
}

const USER = '639700000000000000000211';
const OTHER = '639700000000000000000212';

function isWrite(result: SavedWriteResult): boolean {
  return result === 'inserted' || result === 'duplicate';
}

export function describeSavedItemsPortContract(
  name: string,
  harness: () => SavedItemsContractHarness,
): void {
  describe(`SavedItemsPort contract: ${name}`, () => {
    let h: SavedItemsContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('says a catalogue shop exists and a missing shop does not', async () => {
      await h.insertShop(2422275);
      await h.insertShop(88, 'other_source');
      await expect(h.port().shopExists(2422275)).resolves.toBe(true);
      await expect(h.port().shopExists(88)).resolves.toBe(false);
      await expect(h.port().shopExists(77)).resolves.toBe(false);
    });

    it('says whether this member already saved this ref', async () => {
      const at = new Date('2026-11-01T00:00:00.000Z');
      await h.insertSaved({
        userId: USER,
        kind: 'shop',
        ref: '101',
        createdAt: at,
      });
      await h.insertSaved({
        userId: OTHER,
        kind: 'shop',
        ref: '101',
        createdAt: at,
      });
      await h.insertSaved({
        userId: OTHER,
        kind: 'shop',
        ref: '102',
        createdAt: at,
      });
      await h.insertSaved({
        userId: OTHER,
        kind: 'product',
        ref: '101',
        createdAt: at,
      });
      await expect(
        h.port().itemExists({ userId: USER, kind: 'shop', ref: '101' }),
      ).resolves.toBe(true);
      await expect(
        h.port().itemExists({ userId: OTHER, kind: 'shop', ref: '101' }),
      ).resolves.toBe(true);
      await expect(
        h.port().itemExists({ userId: USER, kind: 'shop', ref: '102' }),
      ).resolves.toBe(false);
      await expect(
        h.port().itemExists({ userId: USER, kind: 'product', ref: '101' }),
      ).resolves.toBe(false);
      await expect(h.countSaved(USER, 'shop')).resolves.toBe(1);
      await expect(h.countSaved(OTHER, 'shop')).resolves.toBe(2);
      await expect(h.countSaved(OTHER, 'product')).resolves.toBe(1);
    });

    it('counts one kind for one member', async () => {
      await h.insertSaved({
        userId: USER,
        kind: 'shop',
        ref: '1',
        createdAt: new Date('2026-11-01T00:00:00.000Z'),
      });
      await h.insertSaved({
        userId: USER,
        kind: 'product',
        ref: '1',
        createdAt: new Date('2026-11-01T00:00:00.000Z'),
      });
      await h.insertSaved({
        userId: OTHER,
        kind: 'shop',
        ref: '1',
        createdAt: new Date('2026-11-01T00:00:00.000Z'),
      });
      await expect(h.port().countKind(USER, 'shop')).resolves.toBe(1);
      await expect(h.port().countKind(USER, 'product')).resolves.toBe(1);
      await expect(h.port().countKind(OTHER, 'shop')).resolves.toBe(1);
      await expect(h.countSaved(USER, 'shop')).resolves.toBe(1);
      await expect(h.countSaved(OTHER, 'shop')).resolves.toBe(1);
    });

    it('inserts a new row once', async () => {
      const key = { userId: USER, kind: 'product' as const, ref: 'earbuds' };
      await h.insertSaved({
        userId: OTHER,
        kind: 'product',
        ref: 'earbuds',
        createdAt: new Date('2026-11-01T00:00:00.000Z'),
      });
      await expect(h.port().insertIfAbsent(key)).resolves.toBe('inserted');
      await expect(h.countSaved(USER, 'product')).resolves.toBe(1);
      await expect(h.countSaved(OTHER, 'product')).resolves.toBe(1);
      const again = await h.port().insertIfAbsent(key);
      expect(isWrite(again)).toBe(true);
      await expect(h.countSaved(USER, 'product')).resolves.toBe(1);
      await expect(h.countSaved(OTHER, 'product')).resolves.toBe(1);
    });

    it('leaves one row when two writers upsert the same key at once', async () => {
      const key = { userId: USER, kind: 'shop' as const, ref: '2422275' };
      await h.insertSaved({
        userId: OTHER,
        kind: 'shop',
        ref: '2422275',
        createdAt: new Date('2026-11-01T00:00:00.000Z'),
      });
      const [first, second] = await Promise.all([
        h.port().insertIfAbsent(key),
        h.port().insertIfAbsent(key),
      ]);
      expect(isWrite(first)).toBe(true);
      expect(isWrite(second)).toBe(true);
      await expect(h.countSaved(USER, 'shop')).resolves.toBe(1);
      await expect(h.countSaved(OTHER, 'shop')).resolves.toBe(1);
    });

    it('deletes one row and succeeds when the row is already gone', async () => {
      const key = { userId: USER, kind: 'shop' as const, ref: '101' };
      const at = new Date('2026-11-01T00:00:00.000Z');
      await h.insertSaved({
        ...key,
        createdAt: at,
      });
      await h.insertSaved({
        userId: OTHER,
        kind: 'shop',
        ref: '101',
        createdAt: at,
      });
      await h.port().deleteOne(key);
      await expect(h.countSaved(USER, 'shop')).resolves.toBe(0);
      await expect(h.countSaved(OTHER, 'shop')).resolves.toBe(1);
      await expect(h.port().deleteOne(key)).resolves.toBeUndefined();
      await expect(h.countSaved(OTHER, 'shop')).resolves.toBe(1);
    });

    it('pages newest first and does not return the member id', async () => {
      const same = new Date('2026-11-02T00:00:00.000Z');
      await h.insertSaved({
        userId: USER,
        kind: 'shop',
        ref: 'older-id',
        createdAt: same,
        id: '639700000000000000000221',
      });
      await h.insertSaved({
        userId: USER,
        kind: 'shop',
        ref: 'newer-id',
        createdAt: same,
        id: '639700000000000000000222',
      });
      await h.insertSaved({
        userId: USER,
        kind: 'shop',
        ref: 'older-time',
        createdAt: new Date('2026-11-01T00:00:00.000Z'),
        id: '639700000000000000000223',
      });
      await h.insertSaved({
        userId: OTHER,
        kind: 'shop',
        ref: 'older-id',
        createdAt: new Date('2026-11-03T00:00:00.000Z'),
      });
      await h.insertSaved({
        userId: OTHER,
        kind: 'shop',
        ref: 'other',
        createdAt: new Date('2026-11-03T00:00:00.000Z'),
      });
      const page = await h.port().page(USER, 'shop', 1, 1);
      expect(page.total).toBe(3);
      expect(page.rows).toHaveLength(1);
      expectExactPortRow(page.rows[0], ['createdAt', 'ref']);
      expect(page.rows[0]?.ref).toBe('older-id');
      expect(page.rows[0]?.createdAt).toEqual(same);
      const all = await h.port().page(USER, 'shop', 0, 10);
      expect(all.total).toBe(3);
      expect(all.rows.map((row) => row.ref)).toEqual([
        'newer-id',
        'older-id',
        'older-time',
      ]);
      for (const row of all.rows) {
        expectExactPortRow(row, ['createdAt', 'ref']);
      }
      await expect(h.countSaved(OTHER, 'shop')).resolves.toBe(2);
    });

    it('throws when the shop catalogue cannot be read', async () => {
      await expect(h.brokenShopPort().shopExists(1)).rejects.toThrow();
    });

    it('throws when the saved-item store cannot be read or written', async () => {
      const key = { userId: USER, kind: 'shop' as const, ref: '1' };
      const broken = h.brokenSavedPort();
      await expect(broken.itemExists(key)).rejects.toThrow();
      await expect(broken.countKind(USER, 'shop')).rejects.toThrow();
      await expect(broken.insertIfAbsent(key)).rejects.toThrow();
      await expect(broken.deleteOne(key)).rejects.toThrow();
      await expect(broken.page(USER, 'shop', 0, 10)).rejects.toThrow();
    });
  });
}
