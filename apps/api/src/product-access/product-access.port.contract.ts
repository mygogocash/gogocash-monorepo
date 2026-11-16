import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { ProductAccessPort } from './product-access.port';

/**
 * The contract every `ProductAccessPort` adapter keeps (#6396 Part 2). The
 * MongoDB adapter runs it now; a Postgres adapter runs the same suite.
 *
 * Member ids cross the port as hex strings. Stored rows are read outside
 * the port. `__v` and a generated `_id` are omitted there.
 */
export interface ProductAccessContractHarness {
  port(): ProductAccessPort;
  reset(): Promise<void>;
  storedAccess(): Promise<Array<Record<string, unknown>>>;
  storedGrants(): Promise<Array<Record<string, unknown>>>;
  brokenPort(): ProductAccessPort;
  seedAccess(row: {
    product: string;
    mode: string;
    updatedBy: string;
  }): Promise<void>;
  seedGrant(row: {
    product: string;
    userId: string;
    grantedBy: string;
    createdAt: Date;
  }): Promise<void>;
}

const USER_A = '507f1f77bcf86cd799439011';
const USER_B = '507f1f77bcf86cd799439012';
const T0 = new Date('2026-11-01T00:00:00.000Z');
const T1 = new Date('2026-11-02T00:00:00.000Z');
const T2 = new Date('2026-11-03T00:00:00.000Z');

function idOf(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'object' && value !== null) {
    const toHex = (value as { toHexString?: unknown }).toHexString;
    if (typeof toHex === 'function') {
      const hex = (toHex as () => unknown).call(value);
      if (typeof hex === 'string') return hex;
    }
  }
  return String(value);
}

export function describeProductAccessPortContract(
  name: string,
  harness: () => ProductAccessContractHarness,
): void {
  describe(`ProductAccessPort contract: ${name}`, () => {
    let h: ProductAccessContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('finds no access row for a product that was never stored', async () => {
      await expect(h.port().findAccess('spend')).resolves.toBeNull();
    });

    it('reads a stored mode back as a plain row with mode only', async () => {
      await h.seedAccess({
        product: 'spend',
        mode: 'allowlist',
        updatedBy: 'seed',
      });
      const row = await h.port().findAccess('spend');
      expectPlainRow(row);
      expect(row).toEqual({ mode: 'allowlist' });
    });

    it('inserts a mode and replaces it on the same product, leaving one row', async () => {
      const port = h.port();
      await port.upsertMode('spend', 'off', 'admin-1');
      await port.upsertMode('spend', 'everyone', 'admin-2');
      const rows = await h.storedAccess();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toEqual(
        expect.objectContaining({
          product: 'spend',
          mode: 'everyone',
          updated_by: 'admin-2',
        }),
      );
      expect(await port.findAccess('compare')).toBeNull();
    });

    it('lists no grant ids when the product has none', async () => {
      await expect(h.port().listGrantUserIds('spend')).resolves.toEqual([]);
    });

    it('lists grant ids as strings and no other field', async () => {
      await h.seedGrant({
        product: 'spend',
        userId: USER_A,
        grantedBy: 'admin-1',
        createdAt: T0,
      });
      await h.seedGrant({
        product: 'compare',
        userId: USER_B,
        grantedBy: 'admin-1',
        createdAt: T0,
      });
      const ids = await h.port().listGrantUserIds('spend');
      expect(ids).toEqual([USER_A]);
      expect(ids.every((id) => typeof id === 'string')).toBe(true);
    });

    it('inserts a grant once and keeps the first granted_by', async () => {
      const port = h.port();
      await port.insertGrantIfAbsent('spend', USER_A, 'admin-1');
      await port.insertGrantIfAbsent('spend', USER_A, 'admin-2');
      const rows = await h.storedGrants();
      expect(rows).toHaveLength(1);
      expect(idOf(rows[0].user_id)).toBe(USER_A);
      expect(rows[0].granted_by).toBe('admin-1');
      expect(rows[0].product).toBe('spend');
    });

    it('returns the newest grants, plain, and stops at the limit', async () => {
      await h.seedGrant({
        product: 'spend',
        userId: USER_A,
        grantedBy: 'old',
        createdAt: T0,
      });
      await h.seedGrant({
        product: 'spend',
        userId: USER_B,
        grantedBy: 'new',
        createdAt: T2,
      });
      await h.seedGrant({
        product: 'compare',
        userId: USER_A,
        grantedBy: 'other',
        createdAt: T1,
      });
      const rows = await h.port().findNewestGrants({
        product: 'spend',
        limit: 1,
        maxTimeMS: 5_000,
      });
      expect(rows).toHaveLength(1);
      expectPlainRow(rows);
      expect(rows[0]).toEqual({
        user_id: USER_B,
        granted_by: 'new',
        createdAt: T2,
      });
    });

    it('limits the newest grants to the given members', async () => {
      await h.seedGrant({
        product: 'spend',
        userId: USER_A,
        grantedBy: 'a',
        createdAt: T0,
      });
      await h.seedGrant({
        product: 'spend',
        userId: USER_B,
        grantedBy: 'b',
        createdAt: T1,
      });
      const rows = await h.port().findNewestGrants({
        product: 'spend',
        userIds: [USER_A],
        limit: 200,
        maxTimeMS: 5_000,
      });
      expect(rows.map((row) => row.user_id)).toEqual([USER_A]);
    });

    it('orders the newest grants by createdAt descending', async () => {
      await h.seedGrant({
        product: 'spend',
        userId: USER_A,
        grantedBy: 'a',
        createdAt: T1,
      });
      await h.seedGrant({
        product: 'spend',
        userId: USER_B,
        grantedBy: 'b',
        createdAt: T2,
      });
      const rows = await h.port().findNewestGrants({
        product: 'spend',
        limit: 200,
        maxTimeMS: 5_000,
      });
      expect(rows.map((row) => row.user_id)).toEqual([USER_B, USER_A]);
    });

    it('deletes one grant and treats a missing grant as success', async () => {
      const port = h.port();
      await port.insertGrantIfAbsent('spend', USER_A, 'admin-1');
      await port.insertGrantIfAbsent('compare', USER_A, 'admin-1');
      await port.deleteGrant('spend', USER_A);
      await expect(port.deleteGrant('spend', USER_B)).resolves.toBeUndefined();
      const rows = await h.storedGrants();
      expect(rows).toHaveLength(1);
      expect(rows[0].product).toBe('compare');
    });

    it('deletes every product for one member and leaves the other member', async () => {
      const port = h.port();
      await port.insertGrantIfAbsent('spend', USER_A, 'admin-1');
      await port.insertGrantIfAbsent('compare', USER_A, 'admin-1');
      await port.insertGrantIfAbsent('spend', USER_B, 'admin-1');
      await port.deleteGrantsForUser(USER_A);
      const rows = await h.storedGrants();
      expect(rows).toHaveLength(1);
      expect(idOf(rows[0].user_id)).toBe(USER_B);
    });

    it('seeds Compare Off and does not replace a mode that is already stored', async () => {
      const port = h.port();
      await port.upsertCompareOff('seed:product-access');
      let rows = await h.storedAccess();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toEqual(
        expect.objectContaining({
          product: 'compare',
          mode: 'off',
          updated_by: 'seed:product-access',
        }),
      );
      await port.upsertMode('compare', 'everyone', 'admin-1');
      await port.upsertCompareOff('seed:product-access');
      rows = await h.storedAccess();
      expect(rows).toHaveLength(1);
      expect(rows[0].mode).toBe('everyone');
      expect(rows[0].updated_by).toBe('admin-1');
    });

    it('inserts an access row and throws when that product is already stored', async () => {
      const port = h.port();
      await port.insertAccess({
        product: 'spend',
        mode: 'off',
        updatedBy: 'seed:product-access',
      });
      await expect(
        port.insertAccess({
          product: 'spend',
          mode: 'allowlist',
          updatedBy: 'seed:spend-env-allowlist',
        }),
      ).rejects.toThrow();
      const rows = await h.storedAccess();
      expect(rows).toHaveLength(1);
      expect(rows[0].mode).toBe('off');
    });

    it('builds indexes twice without throwing', async () => {
      await h.port().ensureIndexes();
      await expect(h.port().ensureIndexes()).resolves.toBeUndefined();
    });

    it('throws from every method when the database fails, never an empty or success answer', async () => {
      const port = h.brokenPort();
      await expect(port.ensureIndexes()).rejects.toThrow();
      await expect(port.findAccess('spend')).rejects.toThrow();
      await expect(port.listGrantUserIds('spend')).rejects.toThrow();
      await expect(
        port.listGrantUserIdsBounded('spend', 5_000),
      ).rejects.toThrow();
      await expect(
        port.findNewestGrants({
          product: 'spend',
          limit: 200,
          maxTimeMS: 5_000,
        }),
      ).rejects.toThrow();
      await expect(
        port.upsertMode('spend', 'off', 'admin-1'),
      ).rejects.toThrow();
      await expect(
        port.insertGrantIfAbsent('spend', USER_A, 'admin-1'),
      ).rejects.toThrow();
      await expect(port.deleteGrant('spend', USER_A)).rejects.toThrow();
      await expect(port.deleteGrantsForUser(USER_A)).rejects.toThrow();
      await expect(port.upsertCompareOff('seed')).rejects.toThrow();
      await expect(
        port.insertAccess({
          product: 'spend',
          mode: 'off',
          updatedBy: 'seed',
        }),
      ).rejects.toThrow();
    });
  });
}
