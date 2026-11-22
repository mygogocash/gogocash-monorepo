import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import { assertSpendPortPlainIds } from './spend.mapping';
import type { SpendPort, SpendTxRow } from './spend.port';

/**
 * Contract every `SpendPort` adapter keeps (#6404 Part 3). MongoDB runs on a
 * replica set; CI runs the same suite on `FakeSpendPort`.
 */
export interface SpendPortContractHarness {
  port(): SpendPort;
  reset(): Promise<void>;
  brokenPort(): SpendPort;
  storeWallet(row: Record<string, unknown>): Promise<void>;
  storeCategory(row: Record<string, unknown>): Promise<void>;
  storeTx(row: Record<string, unknown>): Promise<void>;
  countWallets(userId: string): Promise<number>;
  countCategories(userId: string): Promise<number>;
  countTxs(userId: string): Promise<number>;
}

const USER = '640403100000000000000001';
const OTHER = '640403100000000000000002';

const txSeed = (
  txId: string,
  userId: string,
  fingerprint: string,
  extra: Record<string, unknown> = {},
) => ({
  _id: txId,
  user_id: userId,
  wallet_id: new Types.ObjectId().toHexString(),
  category_id: new Types.ObjectId().toHexString(),
  type: 'expense',
  amount_minor: 100,
  occurred_on: '2026-09-01',
  source: 'manual',
  fingerprint,
  ...extra,
});

export function describeSpendPortContract(
  name: string,
  harness: () => SpendPortContractHarness,
): void {
  describe(`SpendPort contract: ${name}`, () => {
    let h: SpendPortContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('findTxForMember returns only the row for this member and id', async () => {
      const mine = '640403100000000000000010';
      const theirs = '640403100000000000000011';
      await h.storeTx(txSeed(mine, USER, 'manual:1'));
      await h.storeTx(txSeed(theirs, OTHER, 'manual:2'));
      const row = await h.port().findTxForMember(USER, mine);
      expectPlainRow(row);
      assertSpendPortPlainIds(row as Record<string, unknown>);
      expect(row?._id).toBe(mine);
      expect((row as SpendTxRow | null)?._id).toMatch(/^[a-f0-9]{24}$/);
      await expect(h.port().findTxForMember(USER, theirs)).resolves.toBeNull();
    });

    it('rejects rows that leak ObjectId instances through the port', async () => {
      const mine = '640403100000000000000012';
      const leaking = {
        _id: new Types.ObjectId(mine),
        user_id: USER,
        wallet_id: new Types.ObjectId().toHexString(),
        category_id: new Types.ObjectId().toHexString(),
        type: 'expense' as const,
        amount_minor: 1,
        occurred_on: '2026-09-01',
        source: 'manual',
        fingerprint: 'manual:leak',
      };
      expect(() =>
        assertSpendPortPlainIds(leaking as unknown as Record<string, unknown>),
      ).toThrow(/ObjectId/);
    });

    it('listTxsInMonth excludes another member and another month', async () => {
      await h.storeTx(
        txSeed('640403100000000000000013', USER, 'manual:3', {
          occurred_on: '2026-09-15',
          amount_minor: 100,
        }),
      );
      await h.storeTx(
        txSeed('640403100000000000000014', OTHER, 'manual:4', {
          occurred_on: '2026-09-15',
          amount_minor: 50,
        }),
      );
      await h.storeTx(
        txSeed('640403100000000000000015', USER, 'manual:5', {
          occurred_on: '2026-08-30',
          amount_minor: 80,
        }),
      );
      const rows = await h
        .port()
        .listTxsInMonth(USER, '2026-09-01', '2026-09-30');
      expect(rows).toHaveLength(1);
      expect(rows[0].amount_minor).toBe(100);
      rows.forEach((row) =>
        assertSpendPortPlainIds(row as Record<string, unknown>),
      );
    });

    it('deleteTxForMember removes one row and ignores another member', async () => {
      const id = '640403100000000000000016';
      await h.storeTx(txSeed(id, USER, 'manual:6', { amount_minor: 1 }));
      await h.storeTx(
        txSeed('640403100000000000000017', OTHER, 'manual:7', {
          amount_minor: 2,
        }),
      );
      await expect(h.port().deleteTxForMember(USER, id)).resolves.toBe(1);
      await expect(h.countTxs(USER)).resolves.toBe(0);
      await expect(h.countTxs(OTHER)).resolves.toBe(1);
    });

    it('two writers upserting the same wallet leave one row', async () => {
      await h.storeWallet({
        _id: new Types.ObjectId().toHexString(),
        user_id: OTHER,
        name: 'Cash',
      });
      const [a, b] = await Promise.all([
        h.port().upsertWalletOnAdd(USER, 'Cash'),
        h.port().upsertWalletOnAdd(USER, 'Cash'),
      ]);
      expect(a._id).toBe(b._id);
      await expect(h.countWallets(USER)).resolves.toBe(1);
      await expect(h.countWallets(OTHER)).resolves.toBe(1);
    });

    it('two writers upserting the same category on add leave one row', async () => {
      await h.storeCategory({
        _id: new Types.ObjectId().toHexString(),
        user_id: OTHER,
        name: 'Food',
        type: 'expense',
      });
      const [a, b] = await Promise.all([
        h.port().upsertCategoryForTx(USER, 'Food', 'expense'),
        h.port().upsertCategoryForTx(USER, 'Food', 'expense'),
      ]);
      expect(a._id).toBe(b._id);
      await expect(h.countCategories(USER)).resolves.toBe(1);
      await expect(h.countCategories(OTHER)).resolves.toBe(1);
    });

    it('two writers upserting the same category on update leave one row', async () => {
      const [a, b] = await Promise.all([
        h.port().upsertCategoryForTx(USER, 'Travel', 'expense'),
        h.port().upsertCategoryForTx(USER, 'Travel', 'expense'),
      ]);
      expect(a._id).toBe(b._id);
      await expect(h.countCategories(USER)).resolves.toBe(1);
    });

    it('two writers upserting the same managed category leave one row', async () => {
      const fields = {
        name: 'Music',
        type: 'expense' as const,
        source: 'manual',
        emoji: '🎵',
      };
      const [a, b] = await Promise.all([
        h.port().upsertCategoryManage(USER, 'Music', 'expense', fields),
        h.port().upsertCategoryManage(USER, 'Music', 'expense', fields),
      ]);
      expect(a._id).toBe(b._id);
      await expect(h.countCategories(USER)).resolves.toBe(1);
    });

    it('broken port rejects reads', async () => {
      const broken = h.brokenPort();
      await expect(broken.listAllTxsForMember(USER)).rejects.toThrow();
    });
  });
}
