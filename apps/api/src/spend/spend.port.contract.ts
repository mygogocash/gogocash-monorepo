import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { SpendPort } from './spend.port';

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
const userOid = () => new Types.ObjectId(USER);
const otherOid = () => new Types.ObjectId(OTHER);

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
      const mine = new Types.ObjectId();
      const theirs = new Types.ObjectId();
      await h.storeTx({
        _id: mine,
        user_id: userOid(),
        wallet_id: new Types.ObjectId(),
        category_id: new Types.ObjectId(),
        type: 'expense',
        amount_minor: 100,
        occurred_on: '2026-09-01',
        source: 'manual',
        fingerprint: 'manual:1',
      });
      await h.storeTx({
        _id: theirs,
        user_id: otherOid(),
        wallet_id: new Types.ObjectId(),
        category_id: new Types.ObjectId(),
        type: 'expense',
        amount_minor: 200,
        occurred_on: '2026-09-01',
        source: 'manual',
        fingerprint: 'manual:2',
      });
      const row = await h.port().findTxForMember(userOid(), mine);
      expectPlainRow(row);
      expect(String(row?._id)).toBe(String(mine));
      await expect(
        h.port().findTxForMember(userOid(), theirs),
      ).resolves.toBeNull();
    });

    it('listTxsInMonth excludes another member and another month', async () => {
      await h.storeTx({
        _id: new Types.ObjectId(),
        user_id: userOid(),
        wallet_id: new Types.ObjectId(),
        category_id: new Types.ObjectId(),
        type: 'expense',
        amount_minor: 100,
        occurred_on: '2026-09-15',
        source: 'manual',
        fingerprint: 'manual:3',
      });
      await h.storeTx({
        _id: new Types.ObjectId(),
        user_id: otherOid(),
        wallet_id: new Types.ObjectId(),
        category_id: new Types.ObjectId(),
        type: 'expense',
        amount_minor: 50,
        occurred_on: '2026-09-15',
        source: 'manual',
        fingerprint: 'manual:4',
      });
      await h.storeTx({
        _id: new Types.ObjectId(),
        user_id: userOid(),
        wallet_id: new Types.ObjectId(),
        category_id: new Types.ObjectId(),
        type: 'expense',
        amount_minor: 80,
        occurred_on: '2026-08-30',
        source: 'manual',
        fingerprint: 'manual:5',
      });
      const rows = await h
        .port()
        .listTxsInMonth(userOid(), '2026-09-01', '2026-09-30');
      expect(rows).toHaveLength(1);
      expect(rows[0].amount_minor).toBe(100);
    });

    it('deleteTxForMember removes one row and ignores another member', async () => {
      const id = new Types.ObjectId();
      await h.storeTx({
        _id: id,
        user_id: userOid(),
        wallet_id: new Types.ObjectId(),
        category_id: new Types.ObjectId(),
        type: 'expense',
        amount_minor: 1,
        occurred_on: '2026-09-01',
        source: 'manual',
        fingerprint: 'manual:6',
      });
      await h.storeTx({
        _id: new Types.ObjectId(),
        user_id: otherOid(),
        wallet_id: new Types.ObjectId(),
        category_id: new Types.ObjectId(),
        type: 'expense',
        amount_minor: 2,
        occurred_on: '2026-09-01',
        source: 'manual',
        fingerprint: 'manual:7',
      });
      await expect(h.port().deleteTxForMember(userOid(), id)).resolves.toBe(1);
      await expect(h.countTxs(USER)).resolves.toBe(0);
      await expect(h.countTxs(OTHER)).resolves.toBe(1);
    });

    it('two writers upserting the same wallet leave one row', async () => {
      await h.storeWallet({
        _id: new Types.ObjectId(),
        user_id: otherOid(),
        name: 'Cash',
      });
      const [a, b] = await Promise.all([
        h.port().upsertWalletOnAdd(userOid(), 'Cash'),
        h.port().upsertWalletOnAdd(userOid(), 'Cash'),
      ]);
      expect(String(a._id)).toBe(String(b._id));
      await expect(h.countWallets(USER)).resolves.toBe(1);
      await expect(h.countWallets(OTHER)).resolves.toBe(1);
    });

    it('two writers upserting the same category on add leave one row', async () => {
      await h.storeCategory({
        _id: new Types.ObjectId(),
        user_id: otherOid(),
        name: 'Food',
        type: 'expense',
      });
      const [a, b] = await Promise.all([
        h.port().upsertCategoryForTx(userOid(), 'Food', 'expense'),
        h.port().upsertCategoryForTx(userOid(), 'Food', 'expense'),
      ]);
      expect(String(a._id)).toBe(String(b._id));
      await expect(h.countCategories(USER)).resolves.toBe(1);
      await expect(h.countCategories(OTHER)).resolves.toBe(1);
    });

    it('two writers upserting the same category on update leave one row', async () => {
      const [a, b] = await Promise.all([
        h.port().upsertCategoryForTx(userOid(), 'Travel', 'expense'),
        h.port().upsertCategoryForTx(userOid(), 'Travel', 'expense'),
      ]);
      expect(String(a._id)).toBe(String(b._id));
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
        h.port().upsertCategoryManage(userOid(), 'Music', 'expense', fields),
        h.port().upsertCategoryManage(userOid(), 'Music', 'expense', fields),
      ]);
      expect(String(a._id)).toBe(String(b._id));
      await expect(h.countCategories(USER)).resolves.toBe(1);
    });

    it('broken port rejects reads', async () => {
      const broken = h.brokenPort();
      await expect(broken.listAllTxsForMember(userOid())).rejects.toThrow();
    });
  });
}
